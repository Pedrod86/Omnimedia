package livetv

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/Silo-Server/silo-server/internal/secret"
)

// refreshLease is how long a node may hold a refresh. A node that died
// mid-refresh loses its claim after this.
const refreshLease = 20 * time.Minute

type repository struct {
	db     *pgxpool.Pool
	cipher *secret.Cipher
}

func providerAAD(column string, id int64) string {
	return secret.RowAAD("livetv_providers", column, strconv.FormatInt(id, 10))
}

func sourceAAD(providerID int64, key string) string {
	return secret.RowAAD("livetv_channels", "source", strconv.FormatInt(providerID, 10)+":"+key)
}

const providerColumns = `p.id, p.name, p.kind, p.url, p.username, p.password, p.epg_url, p.user_agent, p.enabled,
	p.max_streams, p.refresh_hours, p.hidden_groups,
	coalesce(p.refresh_started_at > now() - make_interval(secs => $1), false), p.last_success_at, p.last_error`

func (r *repository) scanProvider(row pgx.Row, extra ...any) (*Provider, error) {
	p := &Provider{}
	err := row.Scan(append([]any{&p.ID, &p.Name, &p.Kind, &p.URL, &p.Username, &p.Password, &p.EPGURL, &p.UserAgent, &p.Enabled,
		&p.MaxStreams, &p.RefreshHours, &p.HiddenGroups, &p.Refreshing, &p.LastSuccessAt, &p.LastError}, extra...)...)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	for column, value := range p.secrets() {
		if *value == "" {
			continue // Encrypt leaves an empty value unwrapped
		}
		if *value, err = r.cipher.Decrypt(*value, providerAAD(column, p.ID)); err != nil {
			return nil, fmt.Errorf("decrypt live tv provider %d: %w", p.ID, err)
		}
	}
	return p, nil
}

func (p *Provider) secrets() map[string]*string {
	return map[string]*string{"url": &p.URL, "username": &p.Username, "password": &p.Password, "epg_url": &p.EPGURL}
}

func (r *repository) sealed(p *Provider) (map[string]string, error) {
	out := map[string]string{}
	for column, value := range p.secrets() {
		encrypted, err := r.cipher.Encrypt(*value, providerAAD(column, p.ID))
		if err != nil {
			return nil, err
		}
		out[column] = encrypted
	}
	return out, nil
}

func (r *repository) provider(ctx context.Context, id int64) (*Provider, error) {
	return r.scanProvider(r.db.QueryRow(ctx, `SELECT `+providerColumns+` FROM livetv_providers p WHERE p.id = $2`, refreshLease.Seconds(), id))
}

func (r *repository) providers(ctx context.Context) ([]Provider, error) {
	rows, err := r.db.Query(ctx, `SELECT `+providerColumns+`,
		(SELECT count(*) FROM livetv_channels c WHERE c.provider_id = p.id),
		(SELECT count(*) FROM livetv_programs g WHERE g.provider_id = p.id)
		FROM livetv_providers p ORDER BY p.id`, refreshLease.Seconds())
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Provider{}
	for rows.Next() {
		var channels, guide int
		p, err := r.scanProvider(rows, &channels, &guide)
		if err != nil {
			return nil, err
		}
		p.ChannelCount, p.GuideCount = channels, guide
		out = append(out, *p)
	}
	return out, rows.Err()
}

// create assigns the id first: the encrypted columns are bound to it.
func (r *repository) create(ctx context.Context, p *Provider) error {
	if err := r.db.QueryRow(ctx, `SELECT nextval(pg_get_serial_sequence('livetv_providers', 'id'))`).Scan(&p.ID); err != nil {
		return err
	}
	sealed, err := r.sealed(p)
	if err != nil {
		return err
	}
	_, err = r.db.Exec(ctx, `INSERT INTO livetv_providers
		(id, name, kind, url, username, password, epg_url, user_agent, enabled, max_streams, refresh_hours, hidden_groups)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
		p.ID, p.Name, p.Kind, sealed["url"], sealed["username"], sealed["password"], sealed["epg_url"], p.UserAgent, p.Enabled, p.MaxStreams, p.RefreshHours, p.HiddenGroups)
	return err
}

func (r *repository) update(ctx context.Context, p *Provider) error {
	sealed, err := r.sealed(p)
	if err != nil {
		return err
	}
	tag, err := r.db.Exec(ctx, `UPDATE livetv_providers SET name=$2, url=$3, username=$4, password=$5, epg_url=$6, user_agent=$7,
		enabled=$8, max_streams=$9, refresh_hours=$10, hidden_groups=$11, updated_at=now() WHERE id=$1`,
		p.ID, p.Name, sealed["url"], sealed["username"], sealed["password"], sealed["epg_url"], p.UserAgent, p.Enabled, p.MaxStreams, p.RefreshHours, p.HiddenGroups)
	if err == nil && tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return err
}

func (r *repository) delete(ctx context.Context, id int64) error {
	tag, err := r.db.Exec(ctx, `DELETE FROM livetv_providers WHERE id=$1`, id)
	if err == nil && tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return err
}

func (r *repository) due(ctx context.Context) ([]int64, error) {
	rows, err := r.db.Query(ctx, `SELECT id FROM livetv_providers WHERE enabled
		AND (last_attempt_at IS NULL OR last_attempt_at < now() - make_interval(hours => refresh_hours)
			-- A failed import is retried sooner than the schedule.
			OR (last_error <> '' AND last_attempt_at < now() - interval '30 minutes'))
		ORDER BY id`)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[int64])
}

// claim reports whether this node won the refresh.
func (r *repository) claim(ctx context.Context, id int64) (bool, error) {
	tag, err := r.db.Exec(ctx, `UPDATE livetv_providers SET refresh_started_at=now(), last_attempt_at=now()
		WHERE id=$1 AND (refresh_started_at IS NULL OR refresh_started_at < now() - make_interval(secs => $2))`, id, refreshLease.Seconds())
	return err == nil && tag.RowsAffected() == 1, err
}

func (r *repository) finish(ctx context.Context, id int64, imported bool, message string) error {
	_, err := r.db.Exec(ctx, `UPDATE livetv_providers SET refresh_started_at=NULL, last_error=$2,
		last_success_at = CASE WHEN $3 THEN now() ELSE last_success_at END WHERE id=$1`, id, message, imported)
	return err
}

// store replaces a provider's channels, keeping the ids of ones that remain.
// A nil guide keeps the stored programs.
func (r *repository) store(ctx context.Context, p *Provider, channels []importedChannel, guide []Program) error {
	rows := make([][]any, 0, len(channels))
	for i, c := range channels {
		source := c.source
		if p.Kind == KindM3U {
			var err error
			if source, err = r.cipher.Encrypt(source, sourceAAD(p.ID, c.key)); err != nil {
				return err
			}
		}
		rows = append(rows, []any{clean(c.key), clean(c.name), clean(c.number), clean(c.group), clean(c.logo), clean(c.epgID), source, i})
	}
	return pgx.BeginFunc(ctx, r.db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `CREATE TEMP TABLE livetv_import (channel_key text, name text, number text, group_name text,
			logo_url text, epg_id text, source text, position integer) ON COMMIT DROP`); err != nil {
			return err
		}
		columns := []string{"channel_key", "name", "number", "group_name", "logo_url", "epg_id", "source", "position"}
		if _, err := tx.CopyFrom(ctx, pgx.Identifier{"livetv_import"}, columns, pgx.CopyFromRows(rows)); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO livetv_channels (provider_id, channel_key, name, number, group_name, logo_url, epg_id, source, position)
			SELECT $1, channel_key, name, number, group_name, logo_url, epg_id, source, position FROM livetv_import
			ON CONFLICT (provider_id, channel_key) DO UPDATE SET name=excluded.name, number=excluded.number, group_name=excluded.group_name,
				logo_url=excluded.logo_url, epg_id=excluded.epg_id, source=excluded.source, position=excluded.position`, p.ID); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM livetv_channels c WHERE provider_id=$1
			AND NOT EXISTS (SELECT 1 FROM livetv_import i WHERE i.channel_key = c.channel_key)`, p.ID); err != nil {
			return err
		}
		if guide == nil {
			return nil
		}
		if _, err := tx.Exec(ctx, `DELETE FROM livetv_programs WHERE provider_id=$1`, p.ID); err != nil {
			return err
		}
		_, err := tx.CopyFrom(ctx, pgx.Identifier{"livetv_programs"}, []string{"provider_id", "epg_id", "starts_at", "ends_at", "title", "description"},
			pgx.CopyFromSlice(len(guide), func(i int) ([]any, error) {
				g := guide[i]
				return []any{p.ID, clean(g.EPGID), g.StartsAt, g.EndsAt, clean(g.Title), clean(g.Description)}, nil
			}))
		return err
	})
}

// clean makes provider text storable: Postgres refuses NUL and invalid UTF-8.
func clean(s string) string {
	return strings.ReplaceAll(strings.ToValidUTF8(s, "\uFFFD"), "\x00", "")
}

const visibleChannel = `p.enabled AND NOT (c.group_name = ANY(p.hidden_groups))`

func (r *repository) channels(ctx context.Context, q ChannelQuery) ([]Channel, bool, error) {
	after := q.After
	if after == nil {
		after = &ChannelCursor{Position: -1}
	}
	pattern := ""
	if q.Search != "" {
		pattern = "%" + strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(q.Search) + "%"
	}
	rows, err := r.db.Query(ctx, `SELECT c.id, c.provider_id, c.name, c.number, c.group_name, c.logo_url, c.position,
			f.channel_id IS NOT NULL, coalesce(g.guide, '{}'::text[]), coalesce(g.times, '{}'::timestamptz[])
		FROM livetv_channels c JOIN livetv_providers p ON p.id = c.provider_id
		LEFT JOIN livetv_favorites f ON f.channel_id = c.id AND f.user_id = $1 AND f.profile_id = $2
		LEFT JOIN LATERAL (
			SELECT array_agg(t.title ORDER BY t.starts_at) AS guide,
				array_agg(t.starts_at ORDER BY t.starts_at) || array_agg(t.ends_at ORDER BY t.starts_at) AS times
			FROM (SELECT title, starts_at, ends_at FROM livetv_programs
				WHERE provider_id = c.provider_id AND epg_id = c.epg_id AND ends_at > now() ORDER BY ends_at LIMIT 2) t
		) g ON c.epg_id <> ''
		WHERE `+visibleChannel+`
			AND ($3 = '' OR c.group_name = $3) AND ($4 = '' OR c.name ILIKE $4) AND (NOT $5 OR f.channel_id IS NOT NULL)
			AND (c.provider_id, c.position, c.id) > ($6, $7, $8)
		ORDER BY c.provider_id, c.position, c.id LIMIT $9`,
		q.UserID, q.ProfileID, q.Group, pattern, q.FavoritesOnly, after.ProviderID, after.Position, after.ID, q.Limit+1)
	if err != nil {
		return nil, false, err
	}
	defer rows.Close()
	now := time.Now()
	out := []Channel{}
	for rows.Next() {
		var c Channel
		var titles []string
		var times []time.Time
		if err := rows.Scan(&c.ID, &c.ProviderID, &c.Name, &c.Number, &c.Group, &c.LogoURL, &c.Position, &c.Favorite, &titles, &times); err != nil {
			return nil, false, err
		}
		for i, title := range titles {
			program := &Program{Title: title, StartsAt: times[i], EndsAt: times[len(titles)+i]}
			if c.Now == nil && !program.StartsAt.After(now) {
				c.Now = program
			} else if c.Next == nil {
				c.Next = program
			}
		}
		out = append(out, c)
	}
	if err := rows.Err(); err != nil {
		return nil, false, err
	}
	if len(out) > q.Limit {
		return out[:q.Limit], true, nil
	}
	return out, false, nil
}

func (r *repository) groups(ctx context.Context) ([]Group, error) {
	return r.scanGroups(ctx, `SELECT c.group_name, count(*), false FROM livetv_channels c JOIN livetv_providers p ON p.id = c.provider_id
		WHERE `+visibleChannel+` GROUP BY c.group_name ORDER BY min(c.provider_id), min(c.position)`)
}

func (r *repository) providerGroups(ctx context.Context, id int64) ([]Group, error) {
	return r.scanGroups(ctx, `SELECT c.group_name, count(*), c.group_name = ANY(p.hidden_groups) FROM livetv_channels c
		JOIN livetv_providers p ON p.id = c.provider_id WHERE p.id = $1 GROUP BY c.group_name, p.hidden_groups ORDER BY min(c.position)`, id)
}

func (r *repository) scanGroups(ctx context.Context, sql string, args ...any) ([]Group, error) {
	rows, err := r.db.Query(ctx, sql, args...)
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, pgx.RowToStructByPos[Group])
	if out == nil {
		out = []Group{}
	}
	return out, err
}

func (r *repository) hasChannels(ctx context.Context) (bool, error) {
	var exists bool
	err := r.db.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM livetv_channels c JOIN livetv_providers p ON p.id = c.provider_id WHERE `+visibleChannel+`)`).Scan(&exists)
	return exists, err
}

func (r *repository) guide(ctx context.Context, channelID int64, until time.Time) ([]Program, error) {
	if _, _, err := r.source(ctx, channelID); err != nil {
		return nil, err
	}
	rows, err := r.db.Query(ctx, `SELECT g.epg_id, g.starts_at, g.ends_at, g.title, g.description
		FROM livetv_programs g JOIN livetv_channels c ON c.provider_id = g.provider_id AND c.epg_id = g.epg_id
		WHERE c.id = $1 AND g.ends_at > now() AND g.starts_at < $2 ORDER BY g.starts_at LIMIT 200`, channelID, until)
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, pgx.RowToStructByPos[Program])
	if out == nil {
		out = []Program{}
	}
	return out, err
}

// source returns a visible channel's provider and playable URL.
func (r *repository) source(ctx context.Context, channelID int64) (*Provider, string, error) {
	var providerID int64
	var key, source string
	err := r.db.QueryRow(ctx, `SELECT c.provider_id, c.channel_key, c.source FROM livetv_channels c
		JOIN livetv_providers p ON p.id = c.provider_id WHERE c.id = $1 AND `+visibleChannel, channelID).Scan(&providerID, &key, &source)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, "", ErrNotFound
	}
	if err != nil {
		return nil, "", err
	}
	p, err := r.provider(ctx, providerID)
	if err != nil {
		return nil, "", err
	}
	if p.Kind == KindXtream {
		return p, xtreamStreamURL(p, source), nil
	}
	address, err := r.cipher.Decrypt(source, sourceAAD(providerID, key))
	return p, address, err
}

func (r *repository) setFavorite(ctx context.Context, userID int, profileID string, channelID int64, favorite bool) error {
	if !favorite {
		_, err := r.db.Exec(ctx, `DELETE FROM livetv_favorites WHERE user_id=$1 AND profile_id=$2 AND channel_id=$3`, userID, profileID, channelID)
		return err
	}
	var exists bool
	if err := r.db.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM livetv_channels WHERE id=$1)`, channelID).Scan(&exists); err != nil {
		return err
	}
	if !exists {
		return ErrNotFound
	}
	_, err := r.db.Exec(ctx, `INSERT INTO livetv_favorites (user_id, profile_id, channel_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, userID, profileID, channelID)
	return err
}
