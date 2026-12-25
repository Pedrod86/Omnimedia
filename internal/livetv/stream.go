package livetv

import (
	"bufio"
	"bytes"
	"context"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const (
	// A stream with no request for this long has no viewers.
	streamIdle = 40 * time.Second
	// A viewer quiet this long no longer holds a provider slot against someone
	// who wants another channel. Players ask for something every few seconds.
	viewerIdle        = 12 * time.Second
	streamStartWait   = 25 * time.Second
	streamMaxFailures = 4
	problemStopped    = "stopped"
	streamHealthy     = time.Minute
	// Providers count a closed connection for a moment after it ends.
	reconnectPause = time.Second
)

var (
	segmentName = regexp.MustCompile(`^segment_[0-9]{1,12}\.ts$`)
	inputVideo  = regexp.MustCompile(`Stream #0:\d+.*?: Video: (\w+)(.*)`)
)

// streamManager runs at most one ffmpeg per channel on this node and shares
// its output between viewers, so they cost the provider one connection.
type streamManager struct {
	ctx        context.Context
	ffmpegPath func() string

	mu      sync.Mutex
	streams map[int64]*stream
}

type stream struct {
	channelID, providerID int64
	dir                   string
	cancel                context.CancelFunc
	lastUsed              atomic.Int64
	viewers               map[string]time.Time // guarded by streamManager.mu
	done                  chan struct{}
	// problem is set before done closes.
	problem string
}

func newStreamManager(ctx context.Context, ffmpegPath func() string) *streamManager {
	m := &streamManager{ctx: ctx, ffmpegPath: ffmpegPath, streams: map[int64]*stream{}}
	go m.reap()
	return m
}

func (m *streamManager) reap() {
	ticker := time.NewTicker(5 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-m.ctx.Done():
			return
		case <-ticker.C:
			m.mu.Lock()
			for _, s := range m.streams {
				if s.idle() > streamIdle {
					s.cancel()
				}
			}
			m.mu.Unlock()
		}
	}
}

func (s *stream) touch()              { s.lastUsed.Store(time.Now().UnixNano()) }
func (s *stream) idle() time.Duration { return time.Since(time.Unix(0, s.lastUsed.Load())) }

func (m *streamManager) stopProvider(id int64) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, s := range m.streams {
		if s.providerID == id {
			s.cancel()
		}
	}
}

// watched reports whether any viewer used the stream recently. m.mu is held.
func (s *stream) watched() bool {
	for _, seen := range s.viewers {
		if time.Since(seen) < viewerIdle {
			return true
		}
	}
	return false
}

// leave forgets a viewer who moved on, so the slot frees at once when nobody
// else is watching that channel.
func (m *streamManager) leave(channelID int64, viewer string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if s := m.streams[channelID]; s != nil {
		delete(s.viewers, viewer)
	}
}

// open returns the channel's running stream or starts one within the
// provider's limit.
func (m *streamManager) open(ctx context.Context, channelID int64, viewer string, p *Provider, address string) (*stream, error) {
	for {
		m.mu.Lock()
		if s := m.streams[channelID]; s != nil {
			s.touch()
			s.viewers[viewer] = time.Now()
			m.mu.Unlock()
			return s, nil
		}
		active, unwatched := 0, (*stream)(nil)
		for _, s := range m.streams {
			if s.providerID != p.ID {
				continue
			}
			active++
			if !s.watched() {
				unwatched = s
			}
		}
		if p.MaxStreams == 0 || active < p.MaxStreams {
			s, err := m.start(channelID, p, address)
			if err == nil {
				s.viewers[viewer] = time.Now()
			}
			m.mu.Unlock()
			return s, err
		}
		m.mu.Unlock()
		if unwatched == nil {
			return nil, ErrBusy
		}
		// The provider counts the old connection until ffmpeg has exited.
		unwatched.cancel()
		select {
		case <-unwatched.done:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
}

// start runs with m.mu held.
func (m *streamManager) start(channelID int64, p *Provider, address string) (*stream, error) {
	dir, err := os.MkdirTemp("", "silo-livetv-")
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithCancel(m.ctx)
	s := &stream{channelID: channelID, providerID: p.ID, dir: dir, cancel: cancel, viewers: map[string]time.Time{}, done: make(chan struct{})}
	s.touch()
	m.streams[channelID] = s
	agent := userAgent(p)
	go func() {
		s.problem = m.run(ctx, s, address, agent)
		cancel()
		m.mu.Lock()
		delete(m.streams, channelID)
		m.mu.Unlock()
		_ = os.RemoveAll(dir)
		close(s.done)
	}()
	return s, nil
}

// run keeps ffmpeg going while the stream has viewers. Live sources drop
// often, so an exit is retried and the playlist continues where it stopped.
func (m *streamManager) run(ctx context.Context, s *stream, address, agent string) string {
	convert, failures := false, 0
	for {
		started := time.Now()
		needsConvert, detail := m.runOnce(ctx, s.dir, address, agent, convert)
		if ctx.Err() != nil {
			return problemStopped
		}
		if needsConvert {
			convert = true
			select {
			case <-ctx.Done():
				return problemStopped
			case <-time.After(reconnectPause):
			}
			continue
		}
		if time.Since(started) > streamHealthy {
			failures = 0
		}
		failures++
		detail = scrubAddress(detail, address)
		slog.WarnContext(ctx, "live tv: stream ended", "channel_id", s.channelID, "attempt", failures, "detail", detail)
		if failures >= streamMaxFailures {
			return detail
		}
		select {
		case <-ctx.Done():
			return problemStopped
		case <-time.After(time.Duration(failures) * time.Second):
		}
	}
}

// runOnce runs ffmpeg until it exits. With convert false it copies the video,
// and reports needsConvert when ffmpeg names a codec browsers cannot play.
// Reading the codec from the one real connection matters: a separate probe
// would use up a second connection on the subscription.
func (m *streamManager) runOnce(ctx context.Context, dir, address, agent string, convert bool) (needsConvert bool, detail string) {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	cmd := exec.CommandContext(ctx, m.ffmpegPath(), ffmpegArgs(dir, address, agent, convert)...) //nolint:gosec // configured binary; the URL is one argument and never an option
	cmd.WaitDelay = 5 * time.Second
	stderr, err := cmd.StderrPipe()
	if err != nil {
		return false, err.Error()
	}
	if err := cmd.Start(); err != nil {
		return false, err.Error()
	}
	inputs, last := true, ""
	lines := bufio.NewScanner(stderr)
	lines.Buffer(make([]byte, 16<<10), 1<<20)
	for lines.Scan() {
		line := strings.TrimSpace(lines.Text())
		if line == "" {
			continue
		}
		last = line
		if strings.HasPrefix(line, "Output #") {
			inputs = false
		}
		if inputs && !convert {
			if match := inputVideo.FindStringSubmatch(line); match != nil && !browserVideo(match[1], match[2]) {
				needsConvert = true
				cancel()
			}
		}
	}
	_, _ = io.Copy(io.Discard, stderr)
	if err := cmd.Wait(); err != nil && last == "" {
		last = err.Error()
	}
	return needsConvert, last
}

func browserVideo(codec, details string) bool {
	return codec == "h264" && !strings.Contains(details, "10le") && !strings.Contains(details, "yuv422") && !strings.Contains(details, "yuv444")
}

func ffmpegArgs(dir, address, agent string, convert bool) []string {
	args := []string{
		"-hide_banner", "-nostdin", "-nostats", "-loglevel", "info",
		// A provider's playlist must not make ffmpeg open local files.
		"-protocol_whitelist", "http,https,tcp,tls,crypto",
		"-user_agent", agent, "-rw_timeout", "15000000",
		"-fflags", "+genpts+discardcorrupt", "-i", address,
		"-map", "0:v:0?", "-map", "0:a:0?", "-sn", "-dn",
	}
	if convert {
		args = append(args, "-vf", "yadif=deint=interlaced", "-c:v", "libx264", "-preset", "veryfast", "-crf", "22",
			"-maxrate", "8M", "-bufsize", "16M", "-pix_fmt", "yuv420p", "-force_key_frames", "expr:gte(t,n_forced*4)")
	} else {
		args = append(args, "-c:v", "copy")
	}
	return append(args, "-c:a", "aac", "-ac", "2", "-b:a", "160k", "-af", "aresample=async=1000",
		"-max_muxing_queue_size", "2048",
		"-f", "hls", "-hls_time", "4", "-hls_list_size", "8", "-hls_delete_threshold", "4",
		// append_list continues the playlist after a reconnect.
		"-hls_flags", "delete_segments+append_list+omit_endlist+temp_file",
		"-hls_segment_filename", filepath.Join(dir, "segment_%08d.ts"), filepath.Join(dir, "index.m3u8"))
}

// scrubAddress keeps subscription credentials out of logs.
func scrubAddress(text, address string) string {
	return strings.ReplaceAll(text, address, "[stream address]")
}

func (m *streamManager) playlist(ctx context.Context, channelID int64, viewer string, p *Provider, address string) ([]byte, error) {
	s, err := m.open(ctx, channelID, viewer, p, address)
	if err != nil {
		return nil, err
	}
	deadline := time.NewTimer(streamStartWait)
	defer deadline.Stop()
	poll := time.NewTicker(150 * time.Millisecond)
	defer poll.Stop()
	for {
		if data, err := os.ReadFile(filepath.Join(s.dir, "index.m3u8")); err == nil && bytes.Contains(data, []byte("segment_")) {
			s.touch()
			return data, nil
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-s.done:
			return nil, fmt.Errorf("%w: %s", ErrStreamFailed, s.problem)
		case <-deadline.C:
			return nil, fmt.Errorf("%w: no video after %s", ErrStreamFailed, strconv.Itoa(int(streamStartWait.Seconds()))+"s")
		case <-poll.C:
		}
	}
}

func (m *streamManager) segment(channelID int64, name string) (string, error) {
	if !segmentName.MatchString(name) {
		return "", ErrNotFound
	}
	m.mu.Lock()
	s := m.streams[channelID]
	m.mu.Unlock()
	if s == nil {
		return "", ErrNotFound
	}
	s.touch()
	return filepath.Join(s.dir, name), nil
}
