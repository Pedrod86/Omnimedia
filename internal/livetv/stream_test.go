package livetv

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// fakeFFmpeg writes a playlist to its last argument and runs until killed.
func fakeFFmpeg(t *testing.T) func() string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "ffmpeg")
	script := "#!/bin/sh\nfor out; do :; done\nprintf '#EXTM3U\\nsegment_00000000.ts\\n' > \"$out\"\nexec sleep 60\n"
	if err := os.WriteFile(path, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	return func() string { return path }
}

func TestStreamLimitAndSharing(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	m := newStreamManager(ctx, fakeFFmpeg(t))
	p := &Provider{ID: 1, MaxStreams: 1}
	watch := func(channel int64, viewer string) error {
		_, err := m.playlist(ctx, channel, viewer, p, "http://tv.test/x")
		return err
	}
	if err := errors.Join(watch(1, "a"), watch(1, "b")); err != nil {
		t.Fatalf("two viewers of one channel must share it: %v", err)
	}
	if err := watch(2, "c"); !errors.Is(err, ErrBusy) {
		t.Fatalf("second channel err = %v, want ErrBusy", err)
	}
	// One of two viewers leaving must not take the channel from the other.
	m.leave(1, "a")
	if err := watch(2, "a"); !errors.Is(err, ErrBusy) {
		t.Fatalf("channel still watched, err = %v, want ErrBusy", err)
	}
	m.leave(1, "b")
	if err := watch(2, "a"); err != nil {
		t.Fatalf("an unwatched channel must give up its slot: %v", err)
	}
	if _, err := m.segment(1, "segment_00000000.ts"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("replaced channel still serves segments: %v", err)
	}
	m.mu.Lock()
	s := m.streams[2]
	m.mu.Unlock()
	m.stopProvider(1)
	select {
	case <-s.done:
	case <-time.After(10 * time.Second):
		t.Fatal("stream kept running after its provider stopped")
	}
	if _, err := os.Stat(s.dir); !os.IsNotExist(err) {
		t.Fatalf("segments left behind: %v", err)
	}
}

func TestSegmentNames(t *testing.T) {
	m := newStreamManager(t.Context(), fakeFFmpeg(t))
	for _, name := range []string{"../index.m3u8", "index.m3u8", "segment_1.ts/../x", "segment_.ts", ""} {
		if _, err := m.segment(1, name); !errors.Is(err, ErrNotFound) {
			t.Errorf("%q: err = %v", name, err)
		}
	}
}

func TestBrowserVideo(t *testing.T) {
	line := "Stream #0:0[0x100]: Video: h264 (High) ([27][0][0][0] / 0x001B), yuv420p(tv, bt709), 1920x1080"
	if match := inputVideo.FindStringSubmatch(line); match == nil || !browserVideo(match[1], match[2]) {
		t.Fatalf("h264 must be copied, match %v", match)
	}
	for _, codec := range []string{"hevc", "mpeg2video"} {
		if browserVideo(codec, " (Main), yuv420p") {
			t.Errorf("%s must be converted", codec)
		}
	}
	if browserVideo("h264", " (High 10), yuv420p10le") {
		t.Error("10-bit h264 must be converted")
	}
}

func TestTickets(t *testing.T) {
	s := &Service{key: []byte("k")}
	if _, err := s.verifyTicket("", 1); !errors.Is(err, ErrInvalidTicket) {
		t.Fatalf("empty token err = %v", err)
	}
	if _, err := s.verifyTicket("eyJhbGciOiJub25lIn0.eyJhdWQiOlsibGl2ZS10diJdLCJqdGkiOiIxIiwiZXhwIjo5OTk5OTk5OTk5fQ.", 1); !errors.Is(err, ErrInvalidTicket) {
		t.Fatalf("unsigned token err = %v", err)
	}
}
