package livetv

import (
	"bufio"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/Silo-Server/silo-server/internal/netguard"
)

const (
	maxPlaylistBytes = 256 << 20
	maxGuideBytes    = 2 << 30 // decompressed; the guide is parsed as a stream
	defaultUserAgent = "VLC/3.0.20 LibVLC/3.0.20"
)

var errTooLarge = errors.New("the provider's response is too large")

// trustsPrivate reports whether a provider lives on the server's own network.
// Only then may its playlist point at private addresses: an administrator
// chose that host, but an internet provider must not steer the server at it.
func trustsPrivate(ctx context.Context, p *Provider) bool {
	return errors.Is(netguard.CheckURL(ctx, p.URL, false), netguard.ErrPrivateDestination)
}

func userAgent(p *Provider) string {
	if p.UserAgent != "" {
		return p.UserAgent
	}
	return defaultUserAgent
}

// scrubError drops the URL from transport errors, which otherwise repeats the
// subscription credentials in logs and in the admin page.
func scrubError(err error) error {
	var transport *url.Error
	if errors.As(err, &transport) {
		return transport.Err
	}
	return err
}

type limitedReader struct {
	r io.Reader
	n int64
}

func (l *limitedReader) Read(p []byte) (int, error) {
	n, err := l.r.Read(p)
	if l.n -= int64(n); l.n < 0 {
		return 0, errTooLarge
	}
	return n, err
}

// get opens a provider document, decompressing it when it is gzip data
// whatever its name or headers say.
func (s *Service) get(ctx context.Context, p *Provider, address string, private bool, limit int64) (io.ReadCloser, error) {
	if private {
		ctx = netguard.WithPrivateAccess(ctx)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return nil, errors.New("invalid address")
	}
	req.Header.Set("User-Agent", userAgent(p))
	res, err := s.client.Do(req)
	if err != nil {
		return nil, scrubError(err)
	}
	if res.StatusCode != http.StatusOK {
		_ = res.Body.Close()
		if res.StatusCode == http.StatusUnauthorized || res.StatusCode == http.StatusForbidden {
			return nil, fmt.Errorf("the provider refused the login (HTTP %d)", res.StatusCode)
		}
		return nil, fmt.Errorf("the provider answered HTTP %d", res.StatusCode)
	}
	buffered := bufio.NewReaderSize(res.Body, 64<<10)
	var reader io.Reader = buffered
	if magic, _ := buffered.Peek(2); len(magic) == 2 && magic[0] == 0x1f && magic[1] == 0x8b {
		unzipped, err := gzip.NewReader(buffered)
		if err != nil {
			_ = res.Body.Close()
			return nil, err
		}
		reader = unzipped
	}
	return struct {
		io.Reader
		io.Closer
	}{&limitedReader{r: reader, n: limit}, res.Body}, nil
}

// loose accepts the mix of strings, numbers and nulls Xtream panels emit.
type loose string

func (l *loose) UnmarshalJSON(data []byte) error {
	var text string
	if json.Unmarshal(data, &text) == nil {
		*l = loose(text)
	} else if raw := string(data); raw != "null" {
		*l = loose(raw)
	}
	return nil
}

func (l loose) int() int {
	n, _ := strconv.Atoi(string(l))
	return n
}

type xtreamAccount struct {
	UserInfo struct {
		Auth           loose `json:"auth"`
		Status         loose `json:"status"`
		ExpDate        loose `json:"exp_date"`
		MaxConnections loose `json:"max_connections"`
	} `json:"user_info"`
}

func xtreamURL(p *Provider, script, action string) string {
	query := url.Values{"username": {p.Username}, "password": {p.Password}}
	if action != "" {
		query.Set("action", action)
	}
	return strings.TrimRight(p.URL, "/") + "/" + script + "?" + query.Encode()
}

func xtreamStreamURL(p *Provider, streamID string) string {
	return strings.TrimRight(p.URL, "/") + "/live/" + url.PathEscape(p.Username) + "/" + url.PathEscape(p.Password) + "/" + url.PathEscape(streamID) + ".ts"
}

func (s *Service) xtreamJSON(ctx context.Context, p *Provider, action string, private bool, out any) error {
	body, err := s.get(ctx, p, xtreamURL(p, "player_api.php", action), private, maxPlaylistBytes)
	if err != nil {
		return err
	}
	defer func() { _ = body.Close() }()
	if err := json.NewDecoder(body).Decode(out); err != nil {
		if errors.Is(err, errTooLarge) || ctx.Err() != nil {
			return err
		}
		return errors.New("the server did not answer like an Xtream Codes panel")
	}
	return nil
}

func (s *Service) xtreamLogin(ctx context.Context, p *Provider, private bool) (*TestResult, error) {
	var account xtreamAccount
	if err := s.xtreamJSON(ctx, p, "", private, &account); err != nil {
		return nil, err
	}
	info := account.UserInfo
	if info.Auth.int() != 1 {
		return nil, errors.New("the provider refused the username or password")
	}
	if status := string(info.Status); status != "" && !strings.EqualFold(status, "active") && !strings.EqualFold(status, "trial") {
		return nil, fmt.Errorf("the subscription is not active (%s)", status)
	}
	result := &TestResult{MaxConnections: info.MaxConnections.int()}
	if seconds, err := strconv.ParseInt(string(info.ExpDate), 10, 64); err == nil && seconds > 0 {
		expires := time.Unix(seconds, 0).UTC()
		result.ExpiresAt = &expires
	}
	return result, nil
}

// fetchChannels reads a provider's channel list and the guide address to use.
func (s *Service) fetchChannels(ctx context.Context, p *Provider, private bool) (*playlist, *TestResult, error) {
	if p.Kind == KindM3U {
		body, err := s.get(ctx, p, p.URL, private, maxPlaylistBytes)
		if err != nil {
			return nil, nil, err
		}
		defer func() { _ = body.Close() }()
		list, err := parseM3U(body)
		if err != nil {
			return nil, nil, err
		}
		if p.EPGURL != "" {
			list.epgURL = p.EPGURL
		}
		return list, &TestResult{ChannelCount: len(list.channels)}, nil
	}
	result, err := s.xtreamLogin(ctx, p, private)
	if err != nil {
		return nil, nil, err
	}
	var categories []struct {
		ID   loose `json:"category_id"`
		Name loose `json:"category_name"`
	}
	if err := s.xtreamJSON(ctx, p, "get_live_categories", private, &categories); err != nil {
		return nil, nil, err
	}
	names := map[loose]string{}
	for _, category := range categories {
		names[category.ID] = strings.TrimSpace(string(category.Name))
	}
	var streams []struct {
		Num      loose `json:"num"`
		Name     loose `json:"name"`
		ID       loose `json:"stream_id"`
		Icon     loose `json:"stream_icon"`
		EPG      loose `json:"epg_channel_id"`
		Category loose `json:"category_id"`
	}
	if err := s.xtreamJSON(ctx, p, "get_live_streams", private, &streams); err != nil {
		return nil, nil, err
	}
	list := &playlist{epgURL: p.EPGURL}
	if list.epgURL == "" {
		list.epgURL = xtreamURL(p, "xmltv.php", "")
	}
	seen := map[loose]bool{}
	for _, stream := range streams {
		if stream.ID == "" || seen[stream.ID] {
			continue
		}
		seen[stream.ID] = true
		list.channels = append(list.channels, importedChannel{
			key: string(stream.ID), source: string(stream.ID), name: strings.TrimSpace(string(stream.Name)), number: string(stream.Num),
			group: names[stream.Category], logo: webURL(string(stream.Icon)), epgID: strings.ToLower(strings.TrimSpace(string(stream.EPG))),
		})
	}
	result.ChannelCount = len(list.channels)
	return list, result, nil
}
