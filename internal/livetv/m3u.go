package livetv

import (
	"bufio"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"net/url"
	"path"
	"regexp"
	"strings"
)

const maxPlaylistLine = 1 << 20

var m3uAttribute = regexp.MustCompile(`([A-Za-z0-9_-]+)="([^"]*)"`)

type playlist struct {
	epgURL   string
	channels []importedChannel
}

// parseM3U reads an extended M3U. It keeps http(s) entries and drops movies
// and series, which many providers put in the same playlist.
func parseM3U(r io.Reader) (*playlist, error) {
	scanner := bufio.NewScanner(r)
	scanner.Buffer(make([]byte, 64<<10), maxPlaylistLine)
	out := &playlist{}
	seen := map[string]int{}
	var pending *importedChannel
	group, header := "", false
	for scanner.Scan() {
		line := strings.TrimSpace(strings.TrimPrefix(scanner.Text(), "\ufeff"))
		switch {
		case line == "":
		case strings.HasPrefix(line, "#EXTM3U"):
			header = true
			attrs := m3uAttributes(line)
			// Some playlists list several guides; the first is used.
			for _, name := range []string{"url-tvg", "x-tvg-url"} {
				if value, _, _ := strings.Cut(attrs[name], ","); value != "" && out.epgURL == "" {
					out.epgURL = strings.TrimSpace(value)
				}
			}
		case strings.HasPrefix(line, "#EXTINF"):
			header = true
			pending = parseEXTINF(line)
			group = ""
		case strings.HasPrefix(line, "#EXTGRP:"):
			group = strings.TrimSpace(strings.TrimPrefix(line, "#EXTGRP:"))
		case strings.HasPrefix(line, "#"):
		default:
			if !header {
				return nil, fmt.Errorf("%w: the address did not return an M3U playlist", ErrInvalid)
			}
			entry := pending
			pending = nil
			if entry == nil || !isLiveURL(line) {
				continue
			}
			if entry.group == "" {
				entry.group = group
			}
			if entry.name == "" {
				entry.name = "Channel"
			}
			// Identity comes from the listing, not the URL: providers rotate
			// credentials and hosts inside URLs.
			identity := strings.ToLower(entry.epgID + "\x00" + entry.name + "\x00" + entry.group)
			seen[identity]++
			sum := sha256.Sum256(fmt.Appendf(nil, "%s\x00%d", identity, seen[identity]))
			entry.key = hex.EncodeToString(sum[:16])
			entry.source = line
			out.channels = append(out.channels, *entry)
		}
	}
	if err := scanner.Err(); err != nil {
		return nil, err
	}
	if !header {
		return nil, fmt.Errorf("%w: the address did not return an M3U playlist", ErrInvalid)
	}
	return out, nil
}

func parseEXTINF(line string) *importedChannel {
	attrs := m3uAttributes(line)
	// The title follows the first comma outside quotes.
	name, quoted := "", false
	for i, c := range line {
		if c == '"' {
			quoted = !quoted
		} else if c == ',' && !quoted {
			name = strings.TrimSpace(line[i+1:])
			break
		}
	}
	if name == "" {
		name = attrs["tvg-name"]
	}
	return &importedChannel{
		name: name, number: attrs["tvg-chno"], group: strings.TrimSpace(attrs["group-title"]),
		logo: webURL(attrs["tvg-logo"]), epgID: strings.ToLower(strings.TrimSpace(attrs["tvg-id"])),
	}
}

func m3uAttributes(line string) map[string]string {
	attrs := map[string]string{}
	for _, match := range m3uAttribute.FindAllStringSubmatch(line, -1) {
		attrs[strings.ToLower(match[1])] = match[2]
	}
	return attrs
}

func isLiveURL(raw string) bool {
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Host == "" || (parsed.Scheme != "http" && parsed.Scheme != "https") {
		return false
	}
	if strings.HasPrefix(parsed.Path, "/movie/") || strings.HasPrefix(parsed.Path, "/series/") {
		return false
	}
	switch strings.ToLower(path.Ext(parsed.Path)) {
	case ".mp4", ".mkv", ".avi", ".mov", ".m4v", ".wmv":
		return false
	}
	return true
}

// webURL returns raw when a browser may load it, and "" otherwise.
func webURL(raw string) string {
	raw = strings.TrimSpace(raw)
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Host == "" || (parsed.Scheme != "http" && parsed.Scheme != "https") {
		return ""
	}
	return raw
}
