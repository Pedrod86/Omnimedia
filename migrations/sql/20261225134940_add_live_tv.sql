-- +goose Up
-- +goose StatementBegin
CREATE TABLE livetv_providers (
    id bigserial PRIMARY KEY,
    name text NOT NULL,
    kind text NOT NULL CHECK (kind IN ('m3u', 'xtream')),
    -- url, username, password and epg_url are encrypted: playlist and guide
    -- addresses usually carry the subscription credentials in their query.
    url text NOT NULL,
    username text NOT NULL DEFAULT '',
    password text NOT NULL DEFAULT '',
    epg_url text NOT NULL DEFAULT '',
    user_agent text NOT NULL DEFAULT '',
    enabled boolean NOT NULL DEFAULT true,
    max_streams integer NOT NULL DEFAULT 1 CHECK (max_streams >= 0),
    refresh_hours integer NOT NULL DEFAULT 12 CHECK (refresh_hours BETWEEN 1 AND 168),
    hidden_groups text[] NOT NULL DEFAULT '{}',
    refresh_started_at timestamp with time zone,
    last_attempt_at timestamp with time zone,
    last_success_at timestamp with time zone,
    last_error text NOT NULL DEFAULT '',
    created_at timestamp with time zone NOT NULL DEFAULT now(),
    updated_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE TABLE livetv_channels (
    id bigserial PRIMARY KEY,
    provider_id bigint NOT NULL REFERENCES livetv_providers(id) ON DELETE CASCADE,
    -- Stable across refreshes, so favorites and links survive them.
    channel_key text NOT NULL,
    name text NOT NULL,
    number text NOT NULL DEFAULT '',
    group_name text NOT NULL DEFAULT '',
    logo_url text NOT NULL DEFAULT '',
    epg_id text NOT NULL DEFAULT '',
    -- Encrypted for playlists; an Xtream stream id otherwise.
    source text NOT NULL,
    position integer NOT NULL,
    UNIQUE (provider_id, channel_key)
);
CREATE INDEX idx_livetv_channels_order ON livetv_channels (provider_id, position, id);

CREATE TABLE livetv_programs (
    provider_id bigint NOT NULL REFERENCES livetv_providers(id) ON DELETE CASCADE,
    epg_id text NOT NULL,
    starts_at timestamp with time zone NOT NULL,
    ends_at timestamp with time zone NOT NULL,
    title text NOT NULL,
    description text NOT NULL DEFAULT ''
);
CREATE INDEX idx_livetv_programs_lookup ON livetv_programs (provider_id, epg_id, ends_at);

CREATE TABLE livetv_favorites (
    user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    profile_id text NOT NULL,
    channel_id bigint NOT NULL REFERENCES livetv_channels(id) ON DELETE CASCADE,
    PRIMARY KEY (user_id, profile_id, channel_id)
);
CREATE INDEX idx_livetv_favorites_channel ON livetv_favorites (channel_id);
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP TABLE IF EXISTS livetv_favorites;
DROP TABLE IF EXISTS livetv_programs;
DROP TABLE IF EXISTS livetv_channels;
DROP TABLE IF EXISTS livetv_providers;
-- +goose StatementEnd
