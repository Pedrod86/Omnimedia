package tasks

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"

	"github.com/Silo-Server/silo-server/internal/config"
	"github.com/Silo-Server/silo-server/internal/downloadprepare"
	"github.com/Silo-Server/silo-server/internal/playback"
	"github.com/Silo-Server/silo-server/internal/taskmanager"
)

// CleanCacheFilesTask empties this server's temporary folders when an admin
// asks: finished transcodes, extracted subtitles and converted ebooks. All of
// it is made again when needed. It never runs by itself.
type CleanCacheFilesTask struct {
	currentConfig func() *config.Config
}

func NewCleanCacheFilesTask(currentConfig func() *config.Config) *CleanCacheFilesTask {
	return &CleanCacheFilesTask{currentConfig: currentConfig}
}

func (t *CleanCacheFilesTask) Key() string  { return "clean_cache_files" }
func (t *CleanCacheFilesTask) Name() string { return "Clean Cache Files and Folders" }
func (t *CleanCacheFilesTask) Description() string {
	return "Deletes leftover transcodes, extracted subtitles and converted ebooks that have not been used for 6 hours. Media, artwork and prepared downloads are kept."
}
func (t *CleanCacheFilesTask) Category() taskmanager.TaskCategory {
	return taskmanager.TaskCategorySystem
}
func (t *CleanCacheFilesTask) IsHidden() bool                               { return false }
func (t *CleanCacheFilesTask) DefaultTriggers() []taskmanager.TriggerConfig { return nil }

func (t *CleanCacheFilesTask) Execute(ctx context.Context, progress taskmanager.ProgressReporter) error {
	progress.Report(0, "Cleaning cache files and folders")
	roots, keep := cacheRoots(t.currentConfig())
	result, err := playback.CleanCacheRoots(ctx, roots, keep, playback.CacheCleanMinIdle)
	if data, marshalErr := json.Marshal(result); marshalErr == nil {
		progress.SetResultData(data)
	}
	slog.InfoContext(ctx, "cache clean finished", "component", "taskmanager", "task", t.Key(),
		"files", result.Files, "folders", result.Folders, "bytes_freed", result.BytesFreed, "kept_in_use", result.Kept, "error", err)
	if err != nil {
		return fmt.Errorf("cleaning cache files: %w", err)
	}
	progress.Report(100, fmt.Sprintf("Removed %d files and %d folders, freeing %s", result.Files, result.Folders, formatCacheBytes(result.BytesFreed)))
	return nil
}

// cacheRoots lists the folders to empty and the names inside them to leave
// alone. Prepared downloads have their own expiry and can live in the
// transcode folder.
func cacheRoots(cfg *config.Config) ([]string, map[string]bool) {
	transcode, artifacts := config.DefaultTranscodeDir, ""
	if cfg != nil {
		if dir := strings.TrimSpace(cfg.Playback.TranscodeDir); dir != "" {
			transcode = dir
		}
		artifacts = cfg.Download.ArtifactDir
	}
	transcode = filepath.Clean(transcode)
	keep := map[string]bool{downloadprepare.ArtifactDirectoryName: true}
	artifacts = config.EffectiveDownloadArtifactDir(artifacts, transcode)
	if rel, err := filepath.Rel(transcode, artifacts); err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		if rel == "." {
			return nil, keep
		}
		keep[strings.Split(rel, string(filepath.Separator))[0]] = true
	}
	roots := []string{transcode, filepath.Join(filepath.Dir(transcode), "silo-ebook-epub")}
	if fallback := filepath.Join(os.TempDir(), "silo-transcode"); fallback != transcode {
		roots = append(roots, fallback)
	}
	return roots, keep
}

func formatCacheBytes(n int64) string {
	switch {
	case n >= 1<<30:
		return fmt.Sprintf("%.1f GB", float64(n)/(1<<30))
	case n >= 1<<20:
		return fmt.Sprintf("%.0f MB", float64(n)/(1<<20))
	default:
		return fmt.Sprintf("%d KB", (n+1023)/1024)
	}
}
