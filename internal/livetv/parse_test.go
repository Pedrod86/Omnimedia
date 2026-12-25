package livetv

import (
	"errors"
	"strings"
	"testing"
	"time"
)

func TestParseM3U(t *testing.T) {
	list, err := parseM3U(strings.NewReader("\ufeff#EXTM3U url-tvg=\"http://tv.test/a.xml,http://tv.test/b.xml\"\r\n" +
		"#EXTINF:-1 tvg-id=\"One.UK\" tvg-chno=\"101\" tvg-logo=\"javascript:x\" group-title=\"News, UK\",One, HD\r\nhttp://tv.test/live/1.ts\r\n" +
		"#EXTINF:-1,Two\n#EXTGRP:Sport\n#EXTVLCOPT:x=y\nhttps://tv.test/2.m3u8\n" +
		"#EXTINF:-1,Two\n#EXTGRP:Sport\nhttps://tv.test/2-backup.m3u8\n" +
		"#EXTINF:-1,Film\nhttp://tv.test/movie/u/p/9.mkv\n" +
		"#EXTINF:-1,Local\nfile:///etc/passwd\n" +
		"#EXTINF:-1,Multicast\nudp://239.0.0.1:1234\n"))
	if err != nil {
		t.Fatal(err)
	}
	if list.epgURL != "http://tv.test/a.xml" || len(list.channels) != 3 {
		t.Fatalf("guide %q, channels %+v", list.epgURL, list.channels)
	}
	one, two, backup := list.channels[0], list.channels[1], list.channels[2]
	if one.name != "One, HD" || one.group != "News, UK" || one.epgID != "one.uk" || one.number != "101" || one.logo != "" {
		t.Fatalf("first channel %+v", one)
	}
	if two.group != "Sport" || two.key == backup.key {
		t.Fatalf("duplicate names must stay distinct: %+v %+v", two, backup)
	}
}

// Favorites hang off channel ids, so a provider rotating the login inside its
// URLs must not change a channel's key.
func TestM3UKeyIgnoresURL(t *testing.T) {
	key := func(address string) string {
		list, err := parseM3U(strings.NewReader("#EXTM3U\n#EXTINF:-1 group-title=\"News\",One\n" + address + "\n"))
		if err != nil {
			t.Fatal(err)
		}
		return list.channels[0].key
	}
	if key("http://a.test/live/u/old/1.ts") != key("http://b.test/live/u/new/1.ts") {
		t.Fatal("key changed with the URL")
	}
}

func TestParseM3URejectsOtherDocuments(t *testing.T) {
	for _, body := range []string{"", "<html>login</html>", "{\"error\":1}"} {
		if _, err := parseM3U(strings.NewReader(body)); !errors.Is(err, ErrInvalid) {
			t.Errorf("%q: err = %v", body, err)
		}
	}
}

func TestParseXMLTV(t *testing.T) {
	now := time.Date(2026, 1, 2, 12, 0, 0, 0, time.UTC)
	channels := []importedChannel{{name: "One", epgID: "one.uk"}, {name: "Two", epgID: "wrong"}, {name: "Three"}}
	//nolint:misspell // XMLTV spells its element "programme"
	guide, err := parseXMLTV(strings.NewReader(`<?xml version="1.0" encoding="ISO-8859-1"?><tv>
		<channel id="One.UK"><display-name>1</display-name></channel>
		<channel id="two.x"><display-name>TWO</display-name></channel>
		<programme channel="One.UK" start="20260102130000 +0100" stop="20260102140000 +0100"><title>News &amp; weather</title><desc>All of it</desc></programme>
		<programme channel="two.x" start="20260102123000" stop="20260102130000"><title>Match</title></programme>
		<programme channel="other" start="20260102123000" stop="20260102130000"><title>Unlisted</title></programme>
		<programme channel="One.UK" start="20250101000000" stop="20250101010000"><title>Old</title></programme>
		<programme channel="One.UK" start="bad" stop="bad"><title>Broken</title></programme></tv>`), channels, now)
	if err != nil {
		t.Fatal(err)
	}
	if len(guide) != 2 || guide[0].Title != "News & weather" || !guide[0].StartsAt.Equal(now) || guide[1].Title != "Match" {
		t.Fatalf("guide %+v", guide)
	}
	if channels[1].epgID != "two.x" {
		t.Fatalf("name match left epgID %q", channels[1].epgID)
	}
	if _, err := parseXMLTV(strings.NewReader("<html></html>"), nil, now); err == nil {
		t.Fatal("a page that is not a guide was accepted")
	}
}

func TestProviderValidate(t *testing.T) {
	p := &Provider{Name: "x", Kind: KindXtream, URL: "http://tv.test:8080/get.php?username=u&password=p", Username: "u", Password: "p"}
	if err := p.validate(); err != nil || p.URL != "http://tv.test:8080" {
		t.Fatalf("url %q, err %v", p.URL, err)
	}
	for name, bad := range map[string]Provider{
		"scheme":   {Name: "x", Kind: KindM3U, URL: "file:///etc/passwd"},
		"login":    {Name: "x", Kind: KindXtream, URL: "http://tv.test"},
		"kind":     {Name: "x", Kind: "other", URL: "http://tv.test"},
		"guide":    {Name: "x", Kind: KindM3U, URL: "http://tv.test", EPGURL: "ftp://tv.test"},
		"new line": {Name: "x", Kind: KindM3U, URL: "http://tv.test", UserAgent: "a\r\nX: y"},
	} {
		if err := bad.validate(); !errors.Is(err, ErrInvalid) {
			t.Errorf("%s: err = %v", name, err)
		}
	}
}
