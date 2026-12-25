// Package livetv imports channel lists and program guides from M3U and
// Xtream Codes providers and relays their channels to viewers as HLS.
package livetv

import (
	"errors"
	"time"
)

// Provider kinds.
const (
	KindM3U    = "m3u"
	KindXtream = "xtream"
)

var (
	ErrNotFound      = errors.New("live tv: not found")
	ErrInvalid       = errors.New("live tv: invalid provider")
	ErrBusy          = errors.New("live tv: provider stream limit reached")
	ErrStreamFailed  = errors.New("live tv: channel did not start")
	ErrInvalidTicket = errors.New("live tv: invalid stream ticket")
)

// Provider is one configured source. URL, Username, Password and EPGURL are
// plaintext here and encrypted at rest; API responses must not carry them.
type Provider struct {
	ID            int64
	Name          string
	Kind          string
	URL           string
	Username      string
	Password      string
	EPGURL        string
	UserAgent     string
	Enabled       bool
	MaxStreams    int
	RefreshHours  int
	HiddenGroups  []string
	Refreshing    bool
	LastSuccessAt *time.Time
	LastError     string
	ChannelCount  int
	GuideCount    int
}

// ProviderInput creates or updates a provider. On update, nil leaves a
// member unchanged.
type ProviderInput struct {
	Name         *string
	Kind         *string
	URL          *string
	Username     *string
	Password     *string
	EPGURL       *string
	UserAgent    *string
	Enabled      *bool
	MaxStreams   *int
	RefreshHours *int
	HiddenGroups *[]string
}

type Program struct {
	EPGID       string
	StartsAt    time.Time
	EndsAt      time.Time
	Title       string
	Description string
}

type Channel struct {
	ID         int64
	ProviderID int64
	Name       string
	Number     string
	Group      string
	LogoURL    string
	Position   int
	Favorite   bool
	Now        *Program
	Next       *Program
}

type Group struct {
	Name         string
	ChannelCount int
	Hidden       bool
}

// ChannelCursor is the keyset position after a returned channel.
type ChannelCursor struct {
	ProviderID int64 `json:"p"`
	Position   int   `json:"o"`
	ID         int64 `json:"i"`
}

type ChannelQuery struct {
	UserID        int
	ProfileID     string
	Group         string
	Search        string
	FavoritesOnly bool
	Limit         int
	After         *ChannelCursor
}

// TestResult reports what a provider answered before it is saved.
type TestResult struct {
	ChannelCount   int
	MaxConnections int
	ExpiresAt      *time.Time
}

// importedChannel is a parsed channel before storage. source is a stream URL
// for playlists and a stream id for Xtream.
type importedChannel struct {
	key, name, number, group, logo, epgID, source string
}
