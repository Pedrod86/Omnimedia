package livetv

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/Silo-Server/silo-server/internal/netguard"
	"github.com/Silo-Server/silo-server/internal/secret"
)

const (
	refreshTimeout = 15 * time.Minute
	guideWindow    = 24 * time.Hour
	// TicketLifetime bounds how long a copied stream URL works.
	TicketLifetime = 4 * time.Hour
	ticketAudience = "live-tv"
)

// Service owns live TV providers, their imports and their streams.
type Service struct {
	repo    *repository
	client  *http.Client
	streams *streamManager
	key     []byte
	ctx     context.Context
}

// NewService builds the service and starts scheduled imports, which stop with
// ctx along with every running stream.
func NewService(ctx context.Context, db *pgxpool.Pool, cipher *secret.Cipher, signingSecret string, ffmpegPath func() string) *Service {
	key := sha256.Sum256([]byte("live-tv-ticket\x00" + signingSecret))
	s := &Service{
		repo:    &repository{db: db, cipher: cipher},
		client:  netguard.NewClient(0), // each caller sets a deadline
		streams: newStreamManager(ctx, ffmpegPath),
		key:     key[:], ctx: ctx,
	}
	go s.schedule()
	return s
}

func (s *Service) schedule() {
	ticker := time.NewTicker(time.Minute)
	defer ticker.Stop()
	for {
		ids, err := s.repo.due(s.ctx)
		if err != nil && s.ctx.Err() == nil {
			slog.WarnContext(s.ctx, "live tv: list due providers", "error", err)
		}
		for _, id := range ids {
			if claimed, err := s.repo.claim(s.ctx, id); err == nil && claimed {
				s.refresh(id)
			}
		}
		select {
		case <-s.ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (s *Service) Providers(ctx context.Context) ([]Provider, error) { return s.repo.providers(ctx) }

func (s *Service) Groups(ctx context.Context) ([]Group, error) { return s.repo.groups(ctx) }

func (s *Service) ProviderGroups(ctx context.Context, id int64) ([]Group, error) {
	if _, err := s.repo.provider(ctx, id); err != nil {
		return nil, err
	}
	return s.repo.providerGroups(ctx, id)
}

func (s *Service) HasChannels(ctx context.Context) (bool, error) { return s.repo.hasChannels(ctx) }

func (s *Service) Channels(ctx context.Context, q ChannelQuery) ([]Channel, bool, error) {
	return s.repo.channels(ctx, q)
}

func (s *Service) Guide(ctx context.Context, channelID int64) ([]Program, error) {
	return s.repo.guide(ctx, channelID, time.Now().Add(guideWindow))
}

func (s *Service) SetFavorite(ctx context.Context, userID int, profileID string, channelID int64, favorite bool) error {
	return s.repo.setFavorite(ctx, userID, profileID, channelID, favorite)
}

// Create saves a provider and starts its first import.
func (s *Service) Create(ctx context.Context, in ProviderInput) (*Provider, error) {
	p := newProvider(in)
	if err := p.validate(); err != nil {
		return nil, err
	}
	if err := s.repo.create(ctx, p); err != nil {
		return nil, err
	}
	if p.Enabled {
		if err := s.Refresh(ctx, p.ID); err != nil {
			slog.WarnContext(ctx, "live tv: start first import", "provider_id", p.ID, "error", err)
		}
	}
	return s.repo.provider(ctx, p.ID)
}

// Update saves changes, stops the provider's streams when they no longer
// apply, and imports again when the source changed.
func (s *Service) Update(ctx context.Context, id int64, in ProviderInput) (*Provider, error) {
	before, err := s.repo.provider(ctx, id)
	if err != nil {
		return nil, err
	}
	if in.Kind != nil && *in.Kind != before.Kind {
		return nil, fmt.Errorf("%w: a provider's type cannot change", ErrInvalid)
	}
	after := *before
	after.apply(in)
	if err := after.validate(); err != nil {
		return nil, err
	}
	if err := s.repo.update(ctx, &after); err != nil {
		return nil, err
	}
	moved := before.URL != after.URL || before.Username != after.Username || before.Password != after.Password || before.EPGURL != after.EPGURL
	if moved || !after.Enabled || in.HiddenGroups != nil {
		s.streams.stopProvider(id)
	}
	if after.Enabled && (moved || !before.Enabled) {
		if err := s.Refresh(ctx, id); err != nil {
			return nil, err
		}
	}
	return s.repo.provider(ctx, id)
}

func (s *Service) Delete(ctx context.Context, id int64) error {
	if err := s.repo.delete(ctx, id); err != nil {
		return err
	}
	s.streams.stopProvider(id)
	return nil
}

// Refresh starts an import in the background. A running one is left alone.
func (s *Service) Refresh(ctx context.Context, id int64) error {
	if _, err := s.repo.provider(ctx, id); err != nil {
		return err
	}
	claimed, err := s.repo.claim(ctx, id)
	if err != nil {
		return err
	}
	if claimed {
		go s.refresh(id)
	}
	return nil
}

// Test contacts a provider without saving it.
func (s *Service) Test(ctx context.Context, in ProviderInput) (*TestResult, error) {
	p := newProvider(in)
	if err := p.validate(); err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	_, result, err := s.fetchChannels(ctx, p, trustsPrivate(ctx, p))
	if err != nil {
		if errors.Is(err, ErrInvalid) {
			return nil, err
		}
		return nil, fmt.Errorf("%w: %s", ErrInvalid, describe(err))
	}
	return result, nil
}

// refresh runs a claimed import. The caller holds the claim.
func (s *Service) refresh(id int64) {
	ctx, cancel := context.WithTimeout(s.ctx, refreshTimeout)
	defer cancel()
	imported, message := s.importProvider(ctx, id)
	if message != "" {
		slog.WarnContext(ctx, "live tv: import", "provider_id", id, "imported", imported, "problem", message)
	}
	// Release the claim even when the import used up its deadline.
	done, release := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer release()
	if err := s.repo.finish(done, id, imported, message); err != nil {
		slog.WarnContext(ctx, "live tv: record import", "provider_id", id, "error", err)
	}
}

func (s *Service) importProvider(ctx context.Context, id int64) (bool, string) {
	p, err := s.repo.provider(ctx, id)
	if err != nil {
		return false, describe(err)
	}
	private := trustsPrivate(ctx, p)
	list, _, err := s.fetchChannels(ctx, p, private)
	if err != nil {
		return false, describe(err)
	}
	// An empty answer is far more often a provider fault than a real change,
	// and storing it would delete every channel and favorite.
	if len(list.channels) == 0 {
		return false, "The provider returned no live channels, so the existing list was kept."
	}
	var guide []Program
	message := ""
	if list.epgURL != "" {
		if guide, err = s.fetchGuide(ctx, p, list, private || p.EPGURL != ""); err != nil {
			guide, message = nil, "Channels imported, but the TV guide failed: "+describe(err)
		}
	}
	if err := s.repo.store(ctx, p, list.channels, guide); err != nil {
		slog.ErrorContext(ctx, "live tv: store import", "provider_id", id, "error", err)
		return false, "The channels could not be saved."
	}
	return true, message
}

func (s *Service) fetchGuide(ctx context.Context, p *Provider, list *playlist, private bool) ([]Program, error) {
	body, err := s.get(ctx, p, list.epgURL, private, maxGuideBytes)
	if err != nil {
		return nil, err
	}
	defer func() { _ = body.Close() }()
	guide, err := parseXMLTV(body, list.channels, time.Now())
	if err == nil && guide == nil {
		guide = []Program{}
	}
	return guide, err
}

func describe(err error) string {
	switch {
	case errors.Is(err, context.DeadlineExceeded):
		return "the provider took too long to answer"
	case errors.Is(err, netguard.ErrPrivateDestination), errors.Is(err, netguard.ErrBlockedDestination):
		return "the provider pointed at an address this server may not contact"
	}
	return strings.TrimPrefix(err.Error(), ErrInvalid.Error()+": ")
}

func newProvider(in ProviderInput) *Provider {
	p := &Provider{Enabled: true, MaxStreams: 1, RefreshHours: 12, HiddenGroups: []string{}}
	if in.Kind != nil {
		p.Kind = *in.Kind
	}
	p.apply(in)
	return p
}

func (p *Provider) apply(in ProviderInput) {
	for target, value := range map[*string]*string{&p.Name: in.Name, &p.URL: in.URL, &p.Username: in.Username, &p.EPGURL: in.EPGURL, &p.UserAgent: in.UserAgent} {
		if value != nil {
			*target = strings.TrimSpace(*value)
		}
	}
	if in.Password != nil {
		p.Password = *in.Password
	}
	if in.Enabled != nil {
		p.Enabled = *in.Enabled
	}
	if in.MaxStreams != nil {
		p.MaxStreams = *in.MaxStreams
	}
	if in.RefreshHours != nil {
		p.RefreshHours = *in.RefreshHours
	}
	if in.HiddenGroups != nil {
		p.HiddenGroups = append([]string{}, *in.HiddenGroups...)
	}
}

func (p *Provider) validate() error {
	invalid := func(message string) error { return fmt.Errorf("%w: %s", ErrInvalid, message) }
	if p.Name == "" {
		return invalid("enter a name")
	}
	if webURL(p.URL) == "" {
		return invalid("enter an address that starts with http:// or https://")
	}
	if p.EPGURL != "" && webURL(p.EPGURL) == "" {
		return invalid("the TV guide address must start with http:// or https://")
	}
	if strings.ContainsAny(p.UserAgent, "\r\n") {
		return invalid("the user agent must be one line")
	}
	switch p.Kind {
	case KindM3U:
		p.Username, p.Password = "", ""
	case KindXtream:
		if p.Username == "" || p.Password == "" {
			return invalid("enter the username and password")
		}
		// People paste the full portal link; only the server part is needed.
		parsed, err := url.Parse(p.URL)
		if err != nil {
			return invalid("enter a valid server address")
		}
		parsed.RawQuery, parsed.Fragment, parsed.User = "", "", nil
		for _, page := range []string{"/get.php", "/player_api.php", "/xmltv.php"} {
			parsed.Path = strings.TrimSuffix(parsed.Path, page)
		}
		p.URL = strings.TrimRight(parsed.String(), "/")
	default:
		return invalid("choose M3U or Xtream Codes")
	}
	return nil
}

// Ticket authorizes one player to stream one channel. The caller has already
// checked that the viewer may watch live TV. replaces is the token of the
// stream the same player is leaving, or "".
func (s *Service) Ticket(ctx context.Context, userID int, channelID int64, replaces string) (string, time.Time, error) {
	if _, _, err := s.repo.source(ctx, channelID); err != nil {
		return "", time.Time{}, err
	}
	if previous, viewer, err := s.parseTicket(replaces); err == nil {
		s.streams.leave(previous, viewer)
	}
	expires := time.Now().Add(TicketLifetime)
	token, err := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.RegisteredClaims{
		Audience: jwt.ClaimStrings{ticketAudience}, Subject: strconv.Itoa(userID) + ":" + rand.Text(), ID: strconv.FormatInt(channelID, 10), ExpiresAt: jwt.NewNumericDate(expires),
	}).SignedString(s.key)
	return token, expires, err
}

// parseTicket returns the channel a token allows and the player it names.
func (s *Service) parseTicket(token string) (int64, string, error) {
	var claims jwt.RegisteredClaims
	_, err := jwt.ParseWithClaims(token, &claims, func(*jwt.Token) (any, error) { return s.key, nil },
		jwt.WithValidMethods([]string{jwt.SigningMethodHS256.Alg()}), jwt.WithAudience(ticketAudience), jwt.WithExpirationRequired())
	if err != nil {
		return 0, "", ErrInvalidTicket
	}
	channelID, err := strconv.ParseInt(claims.ID, 10, 64)
	if err != nil {
		return 0, "", ErrInvalidTicket
	}
	return channelID, claims.Subject, nil
}

func (s *Service) verifyTicket(token string, channelID int64) (string, error) {
	allowed, viewer, err := s.parseTicket(token)
	if err != nil || allowed != channelID {
		return "", ErrInvalidTicket
	}
	return viewer, nil
}

// Playlist returns the channel's HLS playlist, starting the relay if needed.
// Segment names carry the ticket, since players do not forward the query.
func (s *Service) Playlist(ctx context.Context, channelID int64, token string) ([]byte, error) {
	viewer, err := s.verifyTicket(token, channelID)
	if err != nil {
		return nil, err
	}
	// Loading the source every time makes disabling, hiding or deleting a
	// channel take effect for people already watching it.
	p, address, err := s.repo.source(ctx, channelID)
	if err != nil {
		return nil, err
	}
	if err := netguard.CheckURL(ctx, address, trustsPrivate(ctx, p)); err != nil {
		return nil, fmt.Errorf("%w: %s", ErrStreamFailed, describe(err))
	}
	raw, err := s.streams.playlist(ctx, channelID, viewer, p, address)
	if err != nil {
		return nil, err
	}
	lines := strings.Split(string(raw), "\n")
	for i, line := range lines {
		if strings.HasPrefix(line, "segment_") {
			lines[i] = "segments/" + strings.TrimSpace(line) + "?token=" + url.QueryEscape(token)
		}
	}
	return []byte(strings.Join(lines, "\n")), nil
}

// SegmentPath returns the file for one segment named by a playlist.
func (s *Service) SegmentPath(channelID int64, name, token string) (string, error) {
	if _, err := s.verifyTicket(token, channelID); err != nil {
		return "", err
	}
	return s.streams.segment(channelID, name)
}
