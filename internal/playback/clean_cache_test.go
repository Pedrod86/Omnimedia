package playback

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestCleanCacheRootsRemovesOnlyIdleEntries(t *testing.T) {
	root := filepath.Join(t.TempDir(), "transcode")
	old := time.Now().Add(-24 * time.Hour)
	write := func(name string, idle bool) string {
		t.Helper()
		path := filepath.Join(root, name)
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte("12345"), 0o644); err != nil {
			t.Fatal(err)
		}
		if idle {
			for _, p := range []string{path, filepath.Dir(path)} {
				if err := os.Chtimes(p, old, old); err != nil {
					t.Fatal(err)
				}
			}
		}
		return path
	}
	finished := write("finished/seg0.ts", true)
	oldSubtitle := write("subtitle-cache/a.vtt", true)
	kept := write("downloads/film.mkv", true)
	watching := write("watching/seg9.ts", false)
	// A long-running stream's folder can look old while its newest file is not.
	if err := os.Chtimes(filepath.Dir(watching), old, old); err != nil {
		t.Fatal(err)
	}
	outside := filepath.Join(t.TempDir(), "library")
	if err := os.MkdirAll(outside, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(root, "link")); err != nil {
		t.Fatal(err)
	}

	result, err := CleanCacheRoots(context.Background(), []string{root, filepath.Join(root, "missing")}, map[string]bool{"downloads": true}, CacheCleanMinIdle)
	if err != nil {
		t.Fatal(err)
	}
	if want := (CacheCleanResult{Files: 2, Folders: 1, BytesFreed: 10, Kept: 1}); result != want {
		t.Fatalf("result = %+v, want %+v", result, want)
	}
	for _, gone := range []string{filepath.Dir(finished), oldSubtitle} {
		if _, err := os.Lstat(gone); !os.IsNotExist(err) {
			t.Errorf("%s was not removed", gone)
		}
	}
	for _, stays := range []string{filepath.Dir(oldSubtitle), kept, watching, outside, filepath.Join(root, "link")} {
		if _, err := os.Lstat(stays); err != nil {
			t.Errorf("%s was removed: %v", stays, err)
		}
	}
}

func TestSafeCacheRootRefusesBroadFolders(t *testing.T) {
	for _, root := range []string{"", " ", ".", "cache", "/", "/media", "/tmp", "/data/.."} {
		if safeCacheRoot(root) {
			t.Errorf("%q was accepted", root)
		}
	}
	if !safeCacheRoot("/tmp/silo-transcode") {
		t.Error("the default transcode folder was refused")
	}
}
