package livetv

import (
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"strings"
	"time"

	"golang.org/x/net/html/charset"
)

// Guide retention around the refresh that imported it.
const (
	guidePast   = 3 * time.Hour
	guideFuture = 72 * time.Hour
	// maxGuideRows bounds one provider's guide in memory and in the database.
	maxGuideRows = 1_000_000
)

type xmltvChannel struct {
	ID    string   `xml:"id,attr"`
	Names []string `xml:"display-name"`
}

type xmltvProgram struct {
	Channel string   `xml:"channel,attr"`
	Start   string   `xml:"start,attr"`
	Stop    string   `xml:"stop,attr"`
	Titles  []string `xml:"title"`
	Descs   []string `xml:"desc"`
}

// parseXMLTV streams a guide, keeping programs for the given channels near
// now. Channels whose guide id is unknown to the document are matched to it
// by display name; epgID is updated in place for those.
func parseXMLTV(r io.Reader, channels []importedChannel, now time.Time) ([]Program, error) {
	decoder := xml.NewDecoder(r)
	decoder.Strict = false
	decoder.CharsetReader = charset.NewReaderLabel
	byName, ids := map[string]string{}, map[string]bool{}
	var wanted map[string]bool
	var out []Program
	root := false
	for {
		token, err := decoder.Token()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, fmt.Errorf("read guide: %w", err)
		}
		start, ok := token.(xml.StartElement)
		if !ok {
			continue
		}
		switch start.Name.Local {
		case "tv":
			root = true
		case "channel":
			var c xmltvChannel
			if err := decoder.DecodeElement(&c, &start); err != nil {
				return nil, fmt.Errorf("read guide: %w", err)
			}
			id := strings.ToLower(strings.TrimSpace(c.ID))
			ids[id] = true
			for _, name := range c.Names {
				if key := strings.ToLower(strings.TrimSpace(name)); key != "" && byName[key] == "" {
					byName[key] = id
				}
			}
		case "programme": //nolint:misspell // the XMLTV element name
			// XMLTV lists every channel before the first program.
			if wanted == nil {
				wanted = matchGuide(channels, ids, byName)
			}
			var p xmltvProgram
			if err := decoder.DecodeElement(&p, &start); err != nil {
				return nil, fmt.Errorf("read guide: %w", err)
			}
			id := strings.ToLower(strings.TrimSpace(p.Channel))
			if !wanted[id] || len(p.Titles) == 0 {
				continue
			}
			from, errFrom := parseXMLTVTime(p.Start)
			to, errTo := parseXMLTVTime(p.Stop)
			if errFrom != nil || errTo != nil || !to.After(from) || to.Before(now.Add(-guidePast)) || from.After(now.Add(guideFuture)) {
				continue
			}
			if len(out) >= maxGuideRows {
				return out, nil
			}
			program := Program{EPGID: id, StartsAt: from, EndsAt: to, Title: strings.TrimSpace(p.Titles[0])}
			if len(p.Descs) > 0 {
				program.Description = strings.TrimSpace(p.Descs[0])
			}
			out = append(out, program)
		}
	}
	if !root {
		return nil, errors.New("the guide address did not return XMLTV")
	}
	return out, nil
}

func matchGuide(channels []importedChannel, ids map[string]bool, byName map[string]string) map[string]bool {
	wanted := map[string]bool{}
	for i := range channels {
		if !ids[channels[i].epgID] {
			if id := byName[strings.ToLower(channels[i].name)]; id != "" {
				channels[i].epgID = id
			}
		}
		if channels[i].epgID != "" {
			wanted[channels[i].epgID] = true
		}
	}
	return wanted
}

func parseXMLTVTime(value string) (time.Time, error) {
	value = strings.TrimSpace(value)
	for _, layout := range []string{"20060102150405 -0700", "20060102150405 -07:00", "20060102150405", "200601021504 -0700", "200601021504"} {
		if parsed, err := time.Parse(layout, value); err == nil {
			return parsed.UTC(), nil
		}
	}
	return time.Time{}, fmt.Errorf("invalid guide time %q", value)
}
