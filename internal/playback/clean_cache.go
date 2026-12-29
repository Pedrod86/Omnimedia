package playback

import (
	"context"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// CacheCleanMinIdle spares anything written to this recently, so cleaning the
// cache never takes files from under someone who is watching.
const CacheCleanMinIdle = 6 * time.Hour

// CacheCleanResult counts what a cache clean removed.
type CacheCleanResult struct {
	Files      int   `json:"files"`
	Folders    int   `json:"folders"`
	BytesFreed int64 `json:"bytes_freed"`
	Kept       int   `json:"kept_in_use"`
}

// CleanCacheRoots removes idle entries directly under each root. The roots must
// be directories this server fills with files it can make again. An entry is
// idle when nothing inside it changed for minIdle. Names in keep are never
// touched. Symbolic links are skipped, so nothing outside a root is reached.
func CleanCacheRoots(ctx context.Context, roots []string, keep map[string]bool, minIdle time.Duration) (CacheCleanResult, error) {
	var result CacheCleanResult
	var errs []error
	cutoff := time.Now().Add(-minIdle)
	for _, root := range roots {
		if !safeCacheRoot(root) {
			continue
		}
		cleanCacheRoot(ctx, root, keep, cutoff, &result, &errs)
	}
	return result, errors.Join(append(errs, ctx.Err())...)
}

func cleanCacheRoot(ctx context.Context, root string, keep map[string]bool, cutoff time.Time, result *CacheCleanResult, errs *[]error) {
	entries, err := os.ReadDir(root)
	if errors.Is(err, fs.ErrNotExist) {
		return
	}
	if err != nil {
		*errs = append(*errs, err)
		return
	}
	for _, entry := range entries {
		if ctx.Err() != nil {
			return
		}
		if keep[entry.Name()] || entry.Type()&fs.ModeSymlink != 0 {
			continue
		}
		path := filepath.Join(root, entry.Name())
		if entry.Name() == subtitleCacheDirName {
			// The cache expects its folder to stay; only its files go.
			cleanCacheRoot(ctx, path, nil, cutoff, result, errs)
			continue
		}
		size, files, newest, err := measureCacheEntry(path)
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err != nil {
			*errs = append(*errs, err)
			continue
		}
		if newest.After(cutoff) {
			result.Kept++
			continue
		}
		if err := os.RemoveAll(path); err != nil {
			*errs = append(*errs, err)
			continue
		}
		if entry.IsDir() {
			result.Folders++
		}
		result.Files += files
		result.BytesFreed += size
	}
}

func measureCacheEntry(path string) (size int64, files int, newest time.Time, err error) {
	err = filepath.WalkDir(path, func(_ string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		info, err := entry.Info()
		if err != nil {
			return err
		}
		if info.ModTime().After(newest) {
			newest = info.ModTime()
		}
		if !entry.IsDir() {
			files++
			size += info.Size()
		}
		return nil
	})
	return size, files, newest, err
}

// safeCacheRoot refuses roots a wrong setting could turn into a disaster: a
// relative path, the disk root, or a folder directly under it such as /media.
func safeCacheRoot(root string) bool {
	if strings.TrimSpace(root) == "" || !filepath.IsAbs(root) {
		return false
	}
	clean := filepath.Clean(root)
	return filepath.Dir(clean) != string(filepath.Separator)
}
