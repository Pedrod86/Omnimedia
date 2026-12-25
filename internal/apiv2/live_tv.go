package apiv2

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"os"
	"reflect"
	"strconv"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/go-chi/chi/v5"

	"github.com/Silo-Server/silo-server/internal/livetv"
)

const (
	liveTVTag          = "live-tv"
	liveTVPath         = Prefix + "/live-tv"
	liveTVPlaylistMIME = "application/vnd.apple.mpegurl"
	liveTVSegmentMIME  = "video/mp2t"
	liveTVIDPattern    = "^[1-9][0-9]*$"
	liveTVStreamRoute  = "/channels/{id}/hls"
)

// LiveTVService is the live TV seam (*livetv.Service).
type LiveTVService interface {
	Providers(context.Context) ([]livetv.Provider, error)
	ProviderGroups(context.Context, int64) ([]livetv.Group, error)
	Create(context.Context, livetv.ProviderInput) (*livetv.Provider, error)
	Update(context.Context, int64, livetv.ProviderInput) (*livetv.Provider, error)
	Delete(context.Context, int64) error
	Refresh(context.Context, int64) error
	Test(context.Context, livetv.ProviderInput) (*livetv.TestResult, error)
	HasChannels(context.Context) (bool, error)
	Groups(context.Context) ([]livetv.Group, error)
	Channels(context.Context, livetv.ChannelQuery) ([]livetv.Channel, bool, error)
	Guide(context.Context, int64) ([]livetv.Program, error)
	SetFavorite(context.Context, int, string, int64, bool) error
	Ticket(context.Context, int, int64, string) (string, time.Time, error)
	Playlist(context.Context, int64, string) ([]byte, error)
	SegmentPath(int64, string, string) (string, error)
}

type LiveTVCapabilities struct {
	Capability
	HasChannels bool `json:"has_channels" doc:"At least one channel is visible to viewers"`
	Restricted  bool `json:"restricted" doc:"This profile has a content limit, which excludes live TV"`
}
type LiveTVCapabilitiesOutput struct {
	Status       int
	ETag         string `header:"ETag"`
	CacheControl string `header:"Cache-Control"`
	Body         LiveTVCapabilities
}
type LiveTVProgram struct {
	Title       string  `json:"title" example:"Evening News"`
	Description string  `json:"description,omitempty"`
	StartsAt    Instant `json:"starts_at"`
	EndsAt      Instant `json:"ends_at"`
}
type LiveTVChannel struct {
	ID       ID             `json:"id" example:"42"`
	Name     string         `json:"name" example:"News One"`
	Number   string         `json:"number,omitempty" doc:"The provider's channel number, when it has one" example:"101"`
	Group    string         `json:"group,omitempty" example:"News"`
	LogoURL  string         `json:"logo_url,omitempty" doc:"Absolute URL on the provider's host"`
	Favorite bool           `json:"favorite" doc:"A favorite of the current profile"`
	Now      *LiveTVProgram `json:"now,omitempty" doc:"What is on; omitted when the guide does not say"`
	Next     *LiveTVProgram `json:"next,omitempty"`
}
type LiveTVGroup struct {
	Name         string `json:"name" doc:"Empty for channels without a group" example:"News"`
	ChannelCount int    `json:"channel_count" example:"12"`
}
type LiveTVChannelsInput struct {
	CursorListInput
	Group     string `query:"group" maxLength:"512" doc:"Only channels in this exact group"`
	Search    string `query:"search" maxLength:"200" doc:"Case-insensitive match on the channel name"`
	Favorites bool   `query:"favorites" doc:"Only the current profile's favorites"`
}
type LiveTVChannelsOutput struct{ Body Collection[LiveTVChannel] }
type LiveTVGroupsOutput struct{ Body Collection[LiveTVGroup] }
type LiveTVGuideOutput struct{ Body Collection[LiveTVProgram] }
type LiveTVIDInput struct {
	ID ID `path:"id" pattern:"^[1-9][0-9]*$"`
}
type LiveTVStreamRequest struct {
	Replaces string `json:"replaces,omitempty" maxLength:"4096" doc:"The url of the stream this player is leaving; frees its provider slot at once"`
}
type LiveTVStreamInput struct {
	ID   ID `path:"id" pattern:"^[1-9][0-9]*$"`
	Body *LiveTVStreamRequest
}
type LiveTVStream struct {
	URL       string  `json:"url" doc:"HLS playlist path on this server; carries its own short-lived authorization"`
	ExpiresAt Instant `json:"expires_at"`
}
type LiveTVStreamOutput struct {
	CacheControl string `header:"Cache-Control"`
	Body         LiveTVStream
}

// AdminLiveTVProvider omits every address and login that could expose the
// subscription; host names the server without them.
type AdminLiveTVProvider struct {
	ID            ID       `json:"id"`
	Name          string   `json:"name"`
	Kind          string   `json:"kind" enum:"m3u,xtream"`
	Host          string   `json:"host" doc:"The provider's host, without credentials" example:"tv.example.com"`
	HasGuideURL   bool     `json:"has_guide_url" doc:"A separate guide address is saved"`
	UserAgent     string   `json:"user_agent"`
	Enabled       bool     `json:"enabled"`
	MaxStreams    int      `json:"max_streams" doc:"Channels played at once from this provider on one server; 0 is unlimited"`
	RefreshHours  int      `json:"refresh_hours"`
	HiddenGroups  []string `json:"hidden_groups"`
	Refreshing    bool     `json:"refreshing"`
	LastSuccessAt *Instant `json:"last_success_at,omitempty"`
	LastError     string   `json:"last_error,omitempty"`
	ChannelCount  int      `json:"channel_count"`
	ProgramCount  int      `json:"program_count"`
}
type AdminLiveTVProvidersOutput struct {
	Body Collection[AdminLiveTVProvider]
}
type AdminLiveTVProviderOutput struct{ Body AdminLiveTVProvider }
type AdminLiveTVProviderGroup struct {
	Name         string `json:"name"`
	ChannelCount int    `json:"channel_count"`
	Hidden       bool   `json:"hidden"`
}
type AdminLiveTVProviderGroupsOutput struct {
	Body Collection[AdminLiveTVProviderGroup]
}
type AdminLiveTVProviderCreate struct {
	Name         string `json:"name" minLength:"1" maxLength:"100"`
	Kind         string `json:"kind" enum:"m3u,xtream"`
	URL          string `json:"url" minLength:"1" maxLength:"4096" doc:"Playlist address, or the Xtream Codes server address"`
	Username     string `json:"username,omitempty" maxLength:"512"`
	Password     string `json:"password,omitempty" maxLength:"512"`
	GuideURL     string `json:"guide_url,omitempty" maxLength:"4096" doc:"XMLTV address; omitted uses the one the provider announces"`
	UserAgent    string `json:"user_agent,omitempty" maxLength:"512"`
	Enabled      *bool  `json:"enabled,omitempty" nullable:"false"`
	MaxStreams   *int   `json:"max_streams,omitempty" nullable:"false" minimum:"0" maximum:"1000"`
	RefreshHours *int   `json:"refresh_hours,omitempty" nullable:"false" minimum:"1" maximum:"168"`
}
type AdminLiveTVProviderCreateInput struct {
	RawBody []byte
	Body    AdminLiveTVProviderCreate
}
type AdminLiveTVProviderUpdate struct {
	Name         *string   `json:"name,omitempty" nullable:"false" minLength:"1" maxLength:"100"`
	URL          *string   `json:"url,omitempty" nullable:"false" minLength:"1" maxLength:"4096"`
	Username     *string   `json:"username,omitempty" nullable:"false" minLength:"1" maxLength:"512"`
	Password     *string   `json:"password,omitempty" nullable:"false" minLength:"1" maxLength:"512"`
	GuideURL     *string   `json:"guide_url,omitempty" nullable:"false" maxLength:"4096" doc:"Empty returns to the guide the provider announces"`
	UserAgent    *string   `json:"user_agent,omitempty" nullable:"false" maxLength:"512"`
	Enabled      *bool     `json:"enabled,omitempty" nullable:"false"`
	MaxStreams   *int      `json:"max_streams,omitempty" nullable:"false" minimum:"0" maximum:"1000"`
	RefreshHours *int      `json:"refresh_hours,omitempty" nullable:"false" minimum:"1" maximum:"168"`
	HiddenGroups *[]string `json:"hidden_groups,omitempty" nullable:"false" maxItems:"10000" doc:"Replaces the groups hidden from viewers"`
}
type AdminLiveTVProviderUpdateInput struct {
	ID      ID `path:"id" pattern:"^[1-9][0-9]*$"`
	RawBody []byte
	Body    AdminLiveTVProviderUpdate
}
type AdminLiveTVProviderTest struct {
	ChannelCount   int      `json:"channel_count"`
	MaxConnections int      `json:"max_connections,omitempty" doc:"Simultaneous streams the subscription allows, when the provider says"`
	ExpiresAt      *Instant `json:"expires_at,omitempty" doc:"When the subscription ends, when the provider says"`
}
type AdminLiveTVProviderTestOutput struct{ Body AdminLiveTVProviderTest }

func (c LiveTVCapabilities) capabilityState() string { return c.State }

func liveTVProblem(err error) *Problem {
	switch {
	case errors.Is(err, livetv.ErrNotFound):
		return NewProblem(TypeNotFound, "Live TV channel or provider not found.")
	case errors.Is(err, livetv.ErrInvalid):
		message := strings.TrimPrefix(err.Error(), livetv.ErrInvalid.Error()+": ")
		return NewProblem(TypeValidationFailed, strings.ToUpper(message[:1])+message[1:]+".")
	case errors.Is(err, livetv.ErrBusy):
		return NewProblem(TypeConflict, "Every stream this provider allows is in use. Try again when someone stops watching.")
	case errors.Is(err, livetv.ErrInvalidTicket):
		return NewProblem(TypeInvalidToken, "The stream link is invalid or has expired.")
	case errors.Is(err, livetv.ErrStreamFailed):
		// The cause can quote the provider, so it goes to the log only.
		return NewProblem(TypeDependencyUnavailable, "This channel is not sending video right now.")
	default:
		return serviceProblem(err)
	}
}

func liveTVID(id ID) (int64, *Problem) {
	n, err := strconv.ParseInt(string(id), 10, 64)
	if err != nil || n < 1 {
		return 0, NewProblem(TypeValidationFailed, "Invalid live TV ID.")
	}
	return n, nil
}

// liveTVAllowed refuses profiles with a maturity limit. Channels and guides
// carry no dependable ratings, so nothing could be filtered for them.
func liveTVAllowed(ctx context.Context) bool {
	scope, ok := scopeFrom(ctx)
	return ok && !scope.Active()
}

func (reg *Registry) liveTVViewer(ctx context.Context) (LiveTVService, *Problem) {
	if reg.deps.LiveTV == nil {
		return nil, unavailable("live TV")
	}
	if !liveTVAllowed(ctx) {
		return nil, NewProblem(TypePermissionDenied, "Live TV is not available to profiles with a content limit.")
	}
	return reg.deps.LiveTV, nil
}

func liveTVProgramOf(p *livetv.Program) *LiveTVProgram {
	if p == nil {
		return nil
	}
	return &LiveTVProgram{Title: p.Title, Description: p.Description, StartsAt: NewInstant(p.StartsAt), EndsAt: NewInstant(p.EndsAt)}
}

func adminLiveTVProviderOf(p *livetv.Provider) AdminLiveTVProvider {
	out := AdminLiveTVProvider{
		ID: ID(strconv.FormatInt(p.ID, 10)), Name: p.Name, Kind: p.Kind, HasGuideURL: p.EPGURL != "", UserAgent: p.UserAgent, Enabled: p.Enabled,
		MaxStreams: p.MaxStreams, RefreshHours: p.RefreshHours, HiddenGroups: append([]string{}, p.HiddenGroups...), Refreshing: p.Refreshing,
		LastError: p.LastError, ChannelCount: p.ChannelCount, ProgramCount: p.GuideCount,
	}
	if parsed, err := url.Parse(p.URL); err == nil {
		out.Host = parsed.Host
	}
	if p.LastSuccessAt != nil {
		at := NewInstant(*p.LastSuccessAt)
		out.LastSuccessAt = &at
	}
	return out
}

func liveTVCreateInput(b *AdminLiveTVProviderCreate) livetv.ProviderInput {
	return livetv.ProviderInput{Name: &b.Name, Kind: &b.Kind, URL: &b.URL, Username: &b.Username, Password: &b.Password, EPGURL: &b.GuideURL,
		UserAgent: &b.UserAgent, Enabled: b.Enabled, MaxStreams: b.MaxStreams, RefreshHours: b.RefreshHours}
}

func registerLiveTV(reg *Registry) {
	registerLiveTVViewer(reg)
	registerLiveTVStream(reg)
	registerAdminLiveTV(reg)
}

func registerLiveTVViewer(reg *Registry) {
	op := func(method, path, id, summary string) Operation {
		return Operation{Operation: humaOp(method, liveTVPath+path, id, liveTVTag, summary), Class: ClassProfileScoped, ServiceBacked: true}
	}
	Register(reg, op(http.MethodGet, "/capabilities", "getLiveTVCapabilities", "Whether live TV is set up and open to this profile."),
		func(ctx context.Context, _ *CapabilityInput) (*LiveTVCapabilitiesOutput, error) {
			body := LiveTVCapabilities{Capability: Capability{State: StateNotConfigured, Allowed: new(liveTVAllowed(ctx))}, Restricted: !liveTVAllowed(ctx)}
			if reg.deps.LiveTV != nil {
				has, err := reg.deps.LiveTV.HasChannels(ctx)
				if err != nil {
					return nil, liveTVProblem(err)
				}
				body.HasChannels, body.State = has, configuredCapabilityState(has)
			}
			return &LiveTVCapabilitiesOutput{Body: body}, nil
		})
	Register(reg, op(http.MethodGet, "/groups", "listLiveTVGroups", "List channel groups in provider order."),
		func(ctx context.Context, _ *struct{}) (*LiveTVGroupsOutput, error) {
			service, p := reg.liveTVViewer(ctx)
			if p != nil {
				return nil, p
			}
			groups, err := service.Groups(ctx)
			if err != nil {
				return nil, liveTVProblem(err)
			}
			items := make([]LiveTVGroup, 0, len(groups))
			for _, g := range groups {
				items = append(items, LiveTVGroup{Name: g.Name, ChannelCount: g.ChannelCount})
			}
			return &LiveTVGroupsOutput{Body: NewCollection(items)}, nil
		})
	cursors := NewCursors(reg.deps.CursorSecret)
	Register(reg, op(http.MethodGet, "/channels", "listLiveTVChannels", "List channels with what is on now and next."),
		func(ctx context.Context, in *LiveTVChannelsInput) (*LiveTVChannelsOutput, error) {
			service, p := reg.liveTVViewer(ctx)
			if p != nil {
				return nil, p
			}
			filter := url.Values{"limit": {strconv.Itoa(in.Limit)}, "group": {in.Group}, "search": {in.Search}, "favorites": {strconv.FormatBool(in.Favorites)}}.Encode()
			scope := CursorScope{OperationID: "listLiveTVChannels", Security: strconv.Itoa(claimsFrom(ctx).UserID) + "/" + profileFrom(ctx), Filter: filter, Sort: "provider,position", Tiebreaker: "id"}
			query := livetv.ChannelQuery{UserID: claimsFrom(ctx).UserID, ProfileID: profileFrom(ctx), Group: in.Group, Search: strings.TrimSpace(in.Search), FavoritesOnly: in.Favorites, Limit: in.Limit}
			if in.Cursor != "" {
				query.After = new(livetv.ChannelCursor)
				if p := cursors.Decode(scope, in.Cursor, query.After); p != nil {
					return nil, p
				}
			}
			rows, more, err := service.Channels(ctx, query)
			if err != nil {
				return nil, liveTVProblem(err)
			}
			items := make([]LiveTVChannel, 0, len(rows))
			for _, c := range rows {
				items = append(items, LiveTVChannel{ID: ID(strconv.FormatInt(c.ID, 10)), Name: c.Name, Number: c.Number, Group: c.Group, LogoURL: c.LogoURL,
					Favorite: c.Favorite, Now: liveTVProgramOf(c.Now), Next: liveTVProgramOf(c.Next)})
			}
			next := ""
			if more && len(rows) > 0 {
				last := rows[len(rows)-1]
				if next, err = cursors.Encode(scope, livetv.ChannelCursor{ProviderID: last.ProviderID, Position: last.Position, ID: last.ID}); err != nil {
					return nil, serviceProblem(err)
				}
			}
			return &LiveTVChannelsOutput{Body: Paginated(items, next)}, nil
		})
	Register(reg, op(http.MethodGet, "/channels/{id}/guide", "getLiveTVChannelGuide", "List a channel's programs for the next 24 hours."),
		func(ctx context.Context, in *LiveTVIDInput) (*LiveTVGuideOutput, error) {
			service, p := reg.liveTVViewer(ctx)
			if p != nil {
				return nil, p
			}
			id, p := liveTVID(in.ID)
			if p != nil {
				return nil, p
			}
			rows, err := service.Guide(ctx, id)
			if err != nil {
				return nil, liveTVProblem(err)
			}
			items := make([]LiveTVProgram, 0, len(rows))
			for i := range rows {
				items = append(items, *liveTVProgramOf(&rows[i]))
			}
			return &LiveTVGuideOutput{Body: NewCollection(items)}, nil
		})
	for _, favorite := range []struct {
		method, id, summary string
		value               bool
	}{
		{http.MethodPut, "addLiveTVFavorite", "Add a channel to the profile's favorites.", true},
		{http.MethodDelete, "removeLiveTVFavorite", "Remove a channel from the profile's favorites.", false},
	} {
		o := op(favorite.method, "/channels/{id}/favorite", favorite.id, favorite.summary)
		o.RetrySafety, o.DefaultStatus, o.DemoRestricted = RetrySafetyNaturalIdempotent, http.StatusNoContent, true
		Register(reg, o, func(ctx context.Context, in *LiveTVIDInput) (*struct{}, error) {
			service, p := reg.liveTVViewer(ctx)
			if p != nil {
				return nil, p
			}
			id, p := liveTVID(in.ID)
			if p != nil {
				return nil, p
			}
			if err := service.SetFavorite(ctx, claimsFrom(ctx).UserID, profileFrom(ctx), id, favorite.value); err != nil {
				return nil, liveTVProblem(err)
			}
			return nil, nil
		})
	}
	stream := op(http.MethodPost, "/channels/{id}/stream", "createLiveTVStream", "Authorize this profile to play a channel.")
	stream.RetrySafety = RetrySafetyNaturalIdempotent
	Register(reg, stream, func(ctx context.Context, in *LiveTVStreamInput) (*LiveTVStreamOutput, error) {
		service, p := reg.liveTVViewer(ctx)
		if p != nil {
			return nil, p
		}
		id, p := liveTVID(in.ID)
		if p != nil {
			return nil, p
		}
		replaces := ""
		if in.Body != nil {
			if previous, err := url.Parse(in.Body.Replaces); err == nil {
				replaces = previous.Query().Get(directAccountToken)
			}
		}
		token, expires, err := service.Ticket(ctx, claimsFrom(ctx).UserID, id, replaces)
		if err != nil {
			return nil, liveTVProblem(err)
		}
		location := liveTVPath + "/channels/" + string(in.ID) + "/hls/index.m3u8?token=" + url.QueryEscape(token)
		return &LiveTVStreamOutput{CacheControl: playbackCacheControl, Body: LiveTVStream{URL: location, ExpiresAt: NewInstant(expires)}}, nil
	})
}

func registerLiveTVStream(reg *Registry) {
	register := func(path, id, media, description string, params []*huma.Param, serve func(LiveTVService, http.ResponseWriter, *http.Request, int64, string) error) {
		text := &huma.Schema{Type: huma.TypeString}
		params = append([]*huma.Param{{Name: "id", In: paramInPath, Required: true, Schema: &huma.Schema{Type: huma.TypeString, Pattern: liveTVIDPattern}}}, params...)
		params = append(params, &huma.Param{Name: directAccountToken, In: directParamQuery, Required: true, Schema: text, Description: "Stream authorization from createLiveTVStream"})
		schema := text
		if media == liveTVSegmentMIME {
			schema = &huma.Schema{Type: huma.TypeString, Format: directBinaryFormat}
		}
		responses := map[string]*huma.Response{"200": {Description: description, Content: map[string]*huma.MediaType{media: {Schema: schema}}}}
		for _, status := range []int{401, 404, 409, 422, 500, 503} {
			responses[strconv.Itoa(status)] = &huma.Response{Description: http.StatusText(status), Content: map[string]*huma.MediaType{problemContentType: {Schema: reg.api.OpenAPI().Components.Schemas.Schema(reflect.TypeFor[Problem](), true, "")}}}
		}
		raw := RawOperation{
			Operation: Operation{Operation: huma.Operation{Method: http.MethodGet, Path: liveTVPath + liveTVStreamRoute + path, OperationID: id, Tags: []string{liveTVTag}, Parameters: params, Responses: responses}, Class: ClassPublic, ServiceBacked: true},
			Protocol:  "live-tv-hls", Reason: "Media players fetch HLS without session headers; a short-lived ticket bound to one channel authorizes each request.",
		}
		RegisterRaw(reg, raw, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if reg.deps.LiveTV == nil {
				writeProblem(w, r, unavailable("live TV"))
				return
			}
			channelID, p := liveTVID(ID(chi.URLParam(r, "id")))
			if p != nil {
				writeProblem(w, r, p)
				return
			}
			w.Header().Set(directCacheControl, "no-store")
			w.Header().Set(directContentType, media)
			if err := serve(reg.deps.LiveTV, w, r, channelID, r.URL.Query().Get(directAccountToken)); err != nil {
				w.Header().Del(directContentType)
				writeProblem(w, r, liveTVProblem(err))
			}
		}))
	}
	register("/index.m3u8", "getLiveTVPlaylist", liveTVPlaylistMIME, "Live HLS playlist; the first request starts the channel", nil,
		func(service LiveTVService, w http.ResponseWriter, r *http.Request, id int64, token string) error {
			body, err := service.Playlist(r.Context(), id, token)
			if err == nil {
				_, _ = w.Write(body)
			}
			return err
		})
	register("/segments/{segment}", "getLiveTVSegment", liveTVSegmentMIME, "One MPEG-TS media segment",
		[]*huma.Param{{Name: "segment", In: paramInPath, Required: true, Schema: &huma.Schema{Type: huma.TypeString}}},
		func(service LiveTVService, w http.ResponseWriter, r *http.Request, id int64, token string) error {
			path, err := service.SegmentPath(id, chi.URLParam(r, "segment"), token)
			if err != nil {
				return err
			}
			file, err := os.Open(path) //nolint:gosec // SegmentPath accepts only names this server generated
			if err != nil {
				return livetv.ErrNotFound // already rotated out of the playlist
			}
			defer func() { _ = file.Close() }()
			http.ServeContent(w, r, "", time.Time{}, file)
			return nil
		})
}

func registerAdminLiveTV(reg *Registry) {
	op := func(method, path, id, summary string, safety RetrySafety) Operation {
		return Operation{Operation: humaOp(method, Prefix+"/admin/live-tv/providers"+path, id, "admin", summary), Class: ClassActingAdmin, DemoRestricted: isMutatingMethod(method), ServiceBacked: true, RetrySafety: safety}
	}
	Register(reg, op(http.MethodGet, "", "listAdminLiveTVProviders", "List live TV providers and their import state.", ""), func(ctx context.Context, _ *struct{}) (*AdminLiveTVProvidersOutput, error) {
		if reg.deps.LiveTV == nil {
			return nil, unavailable("live TV")
		}
		rows, err := reg.deps.LiveTV.Providers(ctx)
		if err != nil {
			return nil, liveTVProblem(err)
		}
		items := make([]AdminLiveTVProvider, 0, len(rows))
		for i := range rows {
			items = append(items, adminLiveTVProviderOf(&rows[i]))
		}
		return &AdminLiveTVProvidersOutput{Body: NewCollection(items)}, nil
	})
	create := op(http.MethodPost, "", "createAdminLiveTVProvider", "Add a live TV provider and start importing it.", RetrySafetyNonRetryable)
	create.DefaultStatus = http.StatusCreated
	Register(reg, create, func(ctx context.Context, in *AdminLiveTVProviderCreateInput) (*AdminLiveTVProviderOutput, error) {
		if p := rejectNonNullableNulls(in.RawBody, nil); p != nil {
			return nil, p
		}
		if reg.deps.LiveTV == nil {
			return nil, unavailable("live TV")
		}
		row, err := reg.deps.LiveTV.Create(ctx, liveTVCreateInput(&in.Body))
		if err != nil {
			return nil, liveTVProblem(err)
		}
		return &AdminLiveTVProviderOutput{Body: adminLiveTVProviderOf(row)}, nil
	})
	Register(reg, op(http.MethodPost, "/test", "testAdminLiveTVProvider", "Contact a provider without saving it.", RetrySafetyNaturalIdempotent), func(ctx context.Context, in *AdminLiveTVProviderCreateInput) (*AdminLiveTVProviderTestOutput, error) {
		if p := rejectNonNullableNulls(in.RawBody, nil); p != nil {
			return nil, p
		}
		if reg.deps.LiveTV == nil {
			return nil, unavailable("live TV")
		}
		result, err := reg.deps.LiveTV.Test(ctx, liveTVCreateInput(&in.Body))
		if err != nil {
			return nil, liveTVProblem(err)
		}
		out := &AdminLiveTVProviderTestOutput{Body: AdminLiveTVProviderTest{ChannelCount: result.ChannelCount, MaxConnections: result.MaxConnections}}
		if result.ExpiresAt != nil {
			at := NewInstant(*result.ExpiresAt)
			out.Body.ExpiresAt = &at
		}
		return out, nil
	})
	Register(reg, op(http.MethodPatch, "/{id}", "updateAdminLiveTVProvider", "Change a provider; omitted members keep their value.", RetrySafetyNaturalIdempotent), func(ctx context.Context, in *AdminLiveTVProviderUpdateInput) (*AdminLiveTVProviderOutput, error) {
		if p := rejectNonNullableNulls(in.RawBody, nil); p != nil {
			return nil, p
		}
		id, p := reg.adminLiveTVID(in.ID)
		if p != nil {
			return nil, p
		}
		b := in.Body
		row, err := reg.deps.LiveTV.Update(ctx, id, livetv.ProviderInput{Name: b.Name, URL: b.URL, Username: b.Username, Password: b.Password, EPGURL: b.GuideURL,
			UserAgent: b.UserAgent, Enabled: b.Enabled, MaxStreams: b.MaxStreams, RefreshHours: b.RefreshHours, HiddenGroups: b.HiddenGroups})
		if err != nil {
			return nil, liveTVProblem(err)
		}
		return &AdminLiveTVProviderOutput{Body: adminLiveTVProviderOf(row)}, nil
	})
	remove := op(http.MethodDelete, "/{id}", "deleteAdminLiveTVProvider", "Delete a provider with its channels, guide and favorites.", RetrySafetyNaturalIdempotent)
	remove.DefaultStatus = http.StatusNoContent
	Register(reg, remove, func(ctx context.Context, in *LiveTVIDInput) (*struct{}, error) {
		id, p := reg.adminLiveTVID(in.ID)
		if p != nil {
			return nil, p
		}
		if err := reg.deps.LiveTV.Delete(ctx, id); err != nil {
			return nil, liveTVProblem(err)
		}
		return nil, nil
	})
	refresh := op(http.MethodPost, "/{id}/refresh", "refreshAdminLiveTVProvider", "Start importing channels and guide; poll the provider list for the result.", RetrySafetyCoalescing)
	refresh.DefaultStatus = http.StatusAccepted
	Register(reg, refresh, func(ctx context.Context, in *LiveTVIDInput) (*struct{}, error) {
		id, p := reg.adminLiveTVID(in.ID)
		if p != nil {
			return nil, p
		}
		if err := reg.deps.LiveTV.Refresh(ctx, id); err != nil {
			return nil, liveTVProblem(err)
		}
		return nil, nil
	})
	Register(reg, op(http.MethodGet, "/{id}/groups", "listAdminLiveTVProviderGroups", "List a provider's channel groups and which are hidden.", ""), func(ctx context.Context, in *LiveTVIDInput) (*AdminLiveTVProviderGroupsOutput, error) {
		id, p := reg.adminLiveTVID(in.ID)
		if p != nil {
			return nil, p
		}
		rows, err := reg.deps.LiveTV.ProviderGroups(ctx, id)
		if err != nil {
			return nil, liveTVProblem(err)
		}
		items := make([]AdminLiveTVProviderGroup, 0, len(rows))
		for _, g := range rows {
			items = append(items, AdminLiveTVProviderGroup(g))
		}
		return &AdminLiveTVProviderGroupsOutput{Body: NewCollection(items)}, nil
	})
}

func (reg *Registry) adminLiveTVID(raw ID) (int64, *Problem) {
	if reg.deps.LiveTV == nil {
		return 0, unavailable("live TV")
	}
	return liveTVID(raw)
}
