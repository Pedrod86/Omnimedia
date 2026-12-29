/**
 * A viewer's own Tofa server, played inside Omnimedia. The browser talks to
 * Tofa directly through its public API (docs.tofa.tv): the sign-in stays in
 * this browser and never reaches the Omnimedia server.
 *
 * Kept per Omnimedia profile, so people sharing a browser don't share a
 * sign-in.
 */

export const TOFA_CLOUD = "https://api.tofa.tv";
const TICKS_PER_SECOND = 10_000_000;
const DAY_MS = 86_400_000;

export interface TofaProfile {
  id: string;
  name: string;
  is_locked: boolean;
}

export interface TofaServer {
  id: string;
  name?: string | null;
  connect_url?: string | null;
  connection?: { local_ip?: string | null; port?: number | null } | null;
}

export interface TofaSession {
  serverId: string;
  serverName: string;
  /** The address in use, and every address, best first. */
  base: string;
  urls: string[];
  access: string;
  refresh: string;
  expiresAt: number;
  lifeMs: number;
  profile?: TofaProfile;
  /** Proof of a locked profile's PIN; the server ends it after a few hours. */
  pin?: { token: string; expiresAt: number };
}

export interface TofaCode {
  device_code: string;
  user_code: string;
  verification_uri: string;
  verification_uri_complete?: string;
  expires_in: number;
  interval: number;
}

export interface TofaLibrary {
  id: string;
  name: string;
}

export interface TofaSummary {
  id: string;
  media_type: "movie" | "tv" | "other";
  title: string;
  release_date?: string | null;
  poster_path?: string | null;
  watched?: boolean | null;
}

export interface TofaContinue {
  media_file_id: string;
  media_id: string;
  title: string;
  kind: "resume" | "next_up";
  position_ms: number;
  duration_ms?: number | null;
  poster_path?: string | null;
  episode_id?: string | null;
  episode_title?: string | null;
  season_number?: number | null;
  episode_number?: number | null;
}

export interface TofaFile {
  id: string;
  available?: boolean;
  duration_ms?: number | null;
  part_number?: number | null;
}

export interface TofaEpisode {
  id: string;
  episode_number: number;
  title?: string | null;
  overview?: string | null;
  play_media_file_id?: string | null;
  files?: TofaFile[];
}

export interface TofaSeason {
  id: string;
  season_number: number;
  title?: string | null;
  episodes?: TofaEpisode[];
}

export interface TofaDetail extends TofaSummary {
  overview?: string | null;
  genres?: string[];
  content_rating?: string | null;
  runtime_minutes?: number | null;
  play_media_file_id?: string | null;
  files?: TofaFile[];
  seasons?: TofaSeason[];
}

export interface TofaProgress {
  media_file_id: string;
  position_ms: number;
  completed?: boolean | null;
}

export interface TofaTrack {
  index: number;
  language?: string | null;
  title?: string | null;
  codec: string;
  render?: "text" | "bitmap";
}

interface StreamInfo {
  play_method: "DirectPlay" | "DirectStream" | "Transcode";
  stream_url: string;
  session_id: string;
  session_token: string;
  start_position_ticks: number;
  duration_ms?: number | null;
  audio_tracks?: TofaTrack[];
  subtitle_tracks?: TofaTrack[];
  selected_audio_stream_index?: number | null;
  generation?: Generation | null;
}

interface Generation {
  player_clock_basis: "content" | "stream_local";
  stream_start_content_ticks: number;
  initial_player_seek_ticks: number;
}

export interface TofaStream {
  url: string;
  hls: boolean;
  sessionId: string;
  sessionToken: string;
  /** Seconds of the title before the stream's own zero. */
  offset: number;
  /** Where playback begins, in seconds of the title. */
  start: number;
  duration: number;
  audio: TofaTrack[];
  subtitles: TofaTrack[];
  audioIndex: number | null;
}

export class TofaError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code = "",
  ) {
    super(message);
  }
}

/** The sign-in was ended, here or by Tofa. */
export const isSignedOut = (error: unknown) =>
  error instanceof TofaError && error.code === "signed_out";

// ── The saved sign-in ────────────────────────────────────────

const storageKey = (owner: string) => `omnimedia_tofa_${owner}`;

export function readTofaSession(owner: string): TofaSession | null {
  try {
    const raw = localStorage.getItem(storageKey(owner));
    return raw ? (JSON.parse(raw) as TofaSession) : null;
  } catch {
    return null;
  }
}

function writeSession(owner: string, session: TofaSession | null) {
  if (session) localStorage.setItem(storageKey(owner), JSON.stringify(session));
  else localStorage.removeItem(storageKey(owner));
}

// ── Requests ─────────────────────────────────────────────────

async function request<T>(url: string, init: RequestInit = {}, timeoutMs = 30_000): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      credentials: "omit",
      referrerPolicy: "no-referrer",
      signal: AbortSignal.timeout(timeoutMs),
      ...init,
    });
  } catch {
    throw new TofaError("Tofa couldn't be reached.", 0, "unreachable");
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: string; message?: string };
    throw new TofaError(
      body.message || `Tofa answered with an error (${response.status}).`,
      response.status,
      body.error,
    );
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

const json = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

// ── Signing in ───────────────────────────────────────────────

export const newTofaCode = () =>
  request<TofaCode>(
    `${TOFA_CLOUD}/device/code`,
    json({ client_name: "Omnimedia web", client_type: "web" }),
  );

/** The account's short-lived token once the code is approved, otherwise null. */
export async function checkTofaCode(code: TofaCode): Promise<string | null> {
  try {
    const granted = await request<{ access_token: string }>(`${TOFA_CLOUD}/device/token`, {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        device_code: code.device_code,
      }),
    });
    return granted.access_token;
  } catch (error) {
    if (!(error instanceof TofaError)) throw error;
    const waiting = ["authorization_pending", "slow_down", "unreachable"].includes(error.code);
    if (waiting || error.status === 429 || error.status >= 500) return null;
    throw error;
  }
}

export async function listTofaServers(accountToken: string): Promise<TofaServer[]> {
  const body = await request<{ items?: TofaServer[] } | TofaServer[]>(`${TOFA_CLOUD}/servers`, {
    headers: bearer(accountToken),
  });
  return Array.isArray(body) ? body : (body.items ?? []);
}

interface Granted {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
}

const tokens = (granted: Granted) => ({
  access: granted.access_token,
  ...(granted.refresh_token ? { refresh: granted.refresh_token } : {}),
  lifeMs: granted.expires_in * 1000,
  expiresAt: Date.now() + granted.expires_in * 1000,
});

/** Addresses this page may call: a secure page can't use one without encryption. */
function usableUrls(urls: string[]): string[] {
  const secure = window.location.protocol === "https:";
  return [...new Set(urls.map((url) => url.replace(/\/+$/, "")))].filter(
    (url) => url.startsWith("https://") || (!secure && url.startsWith("http://")),
  );
}

/**
 * Whether [url] is this very server and takes calls from this page. A home
 * address can belong to another device on another network, so the server's id
 * is checked before the sign-in is sent there.
 */
async function answers(url: string, serverId: string, access: string): Promise<boolean> {
  try {
    const status = await request<{ server_id?: string | null }>(
      `${url}/api/v1/auth/status`,
      {},
      5_000,
    );
    const same = status.server_id === serverId || (url.startsWith("https://") && !status.server_id);
    if (!same) return false;
    await request(`${url}/api/v1/profiles`, { headers: bearer(access) }, 8_000);
    return true;
  } catch {
    return false;
  }
}

async function bestAddress(urls: string[], serverId: string, access: string) {
  const works = await Promise.all(urls.map((url) => answers(url, serverId, access)));
  return urls.find((_, index) => works[index]);
}

export async function connectTofa(
  owner: string,
  server: TofaServer,
  accountToken: string,
): Promise<TofaProfile[]> {
  const local = server.connection;
  const info = await request<{ candidates?: { type: string; url: string; available?: boolean }[] }>(
    `${TOFA_CLOUD}/servers/${server.id}/connection-info`,
    { headers: bearer(accountToken) },
  ).catch(() => null);
  const order = ["lan-direct", "wan-direct", "relay"];
  const relay = `${TOFA_CLOUD}/servers/${server.id}/relay`;
  const urls = usableUrls([
    ...(local?.local_ip && local.port ? [`http://${local.local_ip}:${local.port}`] : []),
    ...(info?.candidates ?? [])
      .filter((c) => order.includes(c.type) && c.available !== false && c.url !== relay)
      .sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type))
      .map((c) => c.url),
    ...(server.connect_url ? [server.connect_url] : []),
    relay,
  ]);
  const granted = await request<Granted>(`${TOFA_CLOUD}/servers/${server.id}/server-session`, {
    method: "POST",
    headers: bearer(accountToken),
  });
  const base = await bestAddress(urls, server.id, granted.access_token);
  const name = server.name || "Tofa";
  if (!base) {
    throw new TofaError(`${name} couldn't be reached. Check it's switched on and online.`, 0);
  }
  writeSession(owner, {
    serverId: server.id,
    serverName: name,
    base,
    urls,
    refresh: "",
    ...tokens(granted),
  });
  return new TofaClient(owner).profiles();
}

// ── The server ───────────────────────────────────────────────

const unreachable = (error: unknown) =>
  error instanceof TofaError &&
  (error.code === "unreachable" ||
    error.status === 502 ||
    error.status === 504 ||
    ["server_relay_not_connected", "server_offline"].includes(error.code));

export class TofaClient {
  private image: { token: string; until: number; for: string } | null = null;

  constructor(private readonly owner: string) {}

  private session(): TofaSession {
    const session = readTofaSession(this.owner);
    if (!session) throw new TofaError("Sign in to Tofa again.", 401, "signed_out");
    return session;
  }

  private update(change: Partial<TofaSession>) {
    writeSession(this.owner, { ...this.session(), ...change });
  }

  signOut() {
    writeSession(this.owner, null);
  }

  /** The active profile still needs its PIN. */
  locked(): boolean {
    const { profile, pin } = this.session();
    return profile?.is_locked === true && !(pin && pin.expiresAt > Date.now() + 30_000);
  }

  private headers(session: TofaSession, asProfile: boolean): Record<string, string> {
    const headers: Record<string, string> = bearer(session.access);
    if (!asProfile || !session.profile) return headers;
    if (session.pin && session.pin.expiresAt > Date.now()) {
      headers["X-Profile-Token"] = session.pin.token;
    } else {
      headers["X-Profile-Id"] = session.profile.id;
    }
    return headers;
  }

  /**
   * Renews the sign-in. Tofa replaces the refresh token as it is used and ends
   * the sign-in if an old one comes back, so tabs take turns and the new one
   * is saved first.
   */
  private async renew(seen: string) {
    const run = async () => {
      const session = this.session();
      if (session.access !== seen) return;
      try {
        const granted = await request<Granted>(
          `${TOFA_CLOUD}/servers/${session.serverId}/device-token/refresh`,
          json({ refresh_token: session.refresh }),
        );
        this.update(tokens(granted));
      } catch (error) {
        if (error instanceof TofaError && [400, 401, 403].includes(error.status)) {
          this.signOut();
          throw new TofaError("Your Tofa sign-in has ended. Sign in again.", 401, "signed_out");
        }
        throw error;
      }
    };
    if (navigator.locks) await navigator.locks.request(storageKey(this.owner), run);
    else await run();
  }

  private async call<T>(path: string, init: RequestInit = {}, asProfile = true): Promise<T> {
    const first = this.session();
    if (Date.now() > first.expiresAt - Math.min(7 * DAY_MS, first.lifeMs / 2)) {
      await this.renew(first.access).catch((error: unknown) => {
        // Tofa's own service being unreachable doesn't end a sign-in that still works.
        if (isSignedOut(error) || first.expiresAt < Date.now()) throw error;
      });
    }
    const send = () => {
      const session = this.session();
      const headers = {
        ...(init.headers as Record<string, string> | undefined),
        ...this.headers(session, asProfile),
      };
      return request<T>(session.base + path, { ...init, headers });
    };
    const sent = this.session();
    try {
      return await send();
    } catch (error) {
      if (!(error instanceof TofaError)) throw error;
      if ([401, 403].includes(error.status) && asProfile && this.locked()) {
        throw new TofaError("This profile is locked.", error.status, "profile_locked");
      }
      if (error.status === 401) {
        await this.renew(sent.access);
        return send();
      }
      if (unreachable(error)) {
        const others = sent.urls.filter((url) => url !== sent.base);
        const base = await bestAddress(others, sent.serverId, this.session().access);
        if (base) {
          this.update({ base });
          return send();
        }
      }
      throw error;
    }
  }

  // ── Profiles ──

  profiles() {
    return this.call<TofaProfile[]>("/api/v1/profiles", {}, false);
  }

  useProfile(profile: TofaProfile) {
    const { id, name, is_locked } = profile;
    this.image = null;
    this.update({ profile: { id, name, is_locked }, pin: undefined });
  }

  async unlock(pin: string) {
    const { profile } = this.session();
    const granted = await this.call<{ profile_token: string; expires_at: string }>(
      `/api/v1/profiles/${profile?.id}/verify-pin`,
      json({ pin }),
      false,
    );
    const expiresAt = Date.parse(granted.expires_at) || Date.now() + 3_600_000;
    this.update({ pin: { token: granted.profile_token, expiresAt } });
  }

  // ── Library ──

  libraries() {
    return this.call<TofaLibrary[]>("/api/v1/libraries");
  }

  continueWatching() {
    return this.call<TofaContinue[]>("/api/v1/users/me/continue");
  }

  browse(libraryId: string, sort: string, page: number) {
    const query = new URLSearchParams({
      library_id: libraryId,
      sort,
      order: sort === "title" ? "asc" : "desc",
      page: String(page),
      per_page: "48",
    });
    return this.call<{ items: TofaSummary[]; page: number; total_pages: number }>(
      `/api/v1/media?${query}`,
    );
  }

  async search(q: string) {
    const query = new URLSearchParams({ q, movie_limit: "48", local_images: "true" });
    return (await this.call<{ movies: TofaSummary[] }>(`/api/v1/search?${query}`)).movies;
  }

  detail(id: string) {
    return this.call<TofaDetail>(`/api/v1/media/${encodeURIComponent(id)}?local_images=true`);
  }

  async progress(fileIds: string[]): Promise<Map<string, TofaProgress>> {
    const found = new Map<string, TofaProgress>();
    for (let i = 0; i < fileIds.length; i += 400) {
      const { items } = await this.call<{ items: TofaProgress[] }>(
        "/api/v1/media/progress/batch",
        json({ media_file_ids: fileIds.slice(i, i + 400) }),
      );
      for (const item of items) found.set(item.media_file_id, item);
    }
    return found;
  }

  setWatched(fileId: string, watched: boolean) {
    return this.call(`/api/v1/media/${fileId}/watched`, { ...json({ watched }), method: "PUT" });
  }

  /** Turns a poster path into an address an <img> can load. */
  async artwork(): Promise<(path?: string | null) => string | undefined> {
    const { base, profile } = this.session();
    const who = profile?.id ?? "";
    if (!this.image || this.image.for !== who || this.image.until < Date.now() + 60_000) {
      const granted = await this.call<{ token: string; expires_in: number }>(
        "/api/v1/auth/image-token",
      );
      this.image = {
        token: granted.token,
        until: Date.now() + granted.expires_in * 1000,
        for: who,
      };
    }
    const st = encodeURIComponent(this.image.token);
    return (path) => {
      if (!path) return undefined;
      // Tofa's public artwork needs no token, and must not be sent one.
      if (path.startsWith("http") && !path.startsWith(`${base}/`)) return path;
      const url = path.startsWith("http")
        ? path
        : `${base}/${path.startsWith("/cache/") ? path.slice(1) : `cache/${path.replace(/^\/+/, "")}`}`;
      return `${url}?st=${st}${path.includes("images/posters/") ? "&w=480" : ""}`;
    };
  }

  // ── Playback ──

  private absolute(url: string) {
    return /^https?:\/\//.test(url) ? url : `${this.session().base}/${url.replace(/^\/+/, "")}`;
  }

  async openStream(fileId: string, startSeconds: number, audioIndex?: number): Promise<TofaStream> {
    const query = new URLSearchParams({
      ...browserSupport(),
      dry_run: "false",
      include_text_subtitles: "true",
      resume_ticks: String(Math.round(startSeconds * TICKS_PER_SECOND)),
    });
    if (audioIndex !== undefined) query.set("audio_stream_index", String(audioIndex));
    const info = await this.call<StreamInfo>(`/api/v1/stream/${fileId}/info?${query}`);
    const hls = info.play_method !== "DirectPlay";
    return {
      url: this.absolute(info.stream_url),
      hls,
      sessionId: info.session_id,
      sessionToken: info.session_token,
      ...(hls
        ? streamClock(info.start_position_ticks, info.generation)
        : { offset: 0, start: startSeconds }),
      duration: (info.duration_ms ?? 0) / 1000,
      audio: info.audio_tracks ?? [],
      subtitles: (info.subtitle_tracks ?? []).filter((track) => track.render !== "bitmap"),
      audioIndex: info.selected_audio_stream_index ?? null,
    };
  }

  private sessionPath(stream: TofaStream, action: string) {
    const st = encodeURIComponent(stream.sessionToken);
    return `/api/v1/stream/s/${stream.sessionId}/${action}?st=${st}`;
  }

  /** A converted stream only holds what was converted so far: asks for it again from [seconds]. */
  async seekStream(stream: TofaStream, seconds: number): Promise<TofaStream> {
    const body = json({ position_ticks: Math.round(seconds * TICKS_PER_SECOND) });
    const moved = await this.call<{
      stream_url: string;
      start_position_ticks: number;
      generation?: Generation | null;
    }>(this.sessionPath(stream, "seek"), body);
    return {
      ...stream,
      url: this.absolute(moved.stream_url),
      ...streamClock(moved.start_position_ticks, moved.generation),
    };
  }

  async subtitle(stream: TofaStream, index: number): Promise<TofaCue[]> {
    const response = await fetch(
      this.absolute(this.sessionPath(stream, `subtitles/${index}/full.vtt`)),
      { credentials: "omit", referrerPolicy: "no-referrer" },
    );
    if (!response.ok) throw new TofaError("Those subtitles couldn't be loaded.", response.status);
    const cues = parseVtt(await response.text());
    // Times are the title's own unless the server says they follow the stream.
    const basis = response.headers.get("X-Tofa-Subtitle-Time-Basis") ?? "content";
    if (basis.toLowerCase() === "content") return cues;
    return cues.map((cue) => ({
      ...cue,
      start: cue.start + stream.offset,
      end: cue.end + stream.offset,
    }));
  }

  /** Saves the place on the server. [last] also ends the stream, and outlives the page. */
  report(
    fileId: string,
    stream: TofaStream,
    seconds: number,
    { paused = false, ended = false, last = false } = {},
  ) {
    const keepalive = last;
    const at = Math.max(0, seconds);
    const position = { position_ms: Math.round(at * 1000), ended };
    const ticks = Math.round(at * TICKS_PER_SECOND);
    const quiet = (sent: Promise<unknown>) => void sent.catch(() => undefined);
    quiet(
      this.call(`/api/v1/media/${fileId}/progress`, {
        ...json(position),
        method: "PUT",
        keepalive,
      }),
    );
    if (last) {
      quiet(this.call(this.sessionPath(stream, "stopped"), { method: "POST", keepalive }));
    } else {
      const report = json({ position_ticks: ticks, is_paused: paused, ended });
      quiet(this.call(this.sessionPath(stream, "progress"), report));
    }
  }
}

/** How a converted stream's own clock maps onto the title. */
export function streamClock(startTicks: number, generation?: Generation | null) {
  if (generation?.player_clock_basis === "content") {
    return { offset: 0, start: generation.initial_player_seek_ticks / TICKS_PER_SECOND };
  }
  const cut = generation?.stream_start_content_ticks ?? startTicks;
  const offset = cut / TICKS_PER_SECOND;
  return {
    offset,
    start: offset + (generation?.initial_player_seek_ticks ?? 0) / TICKS_PER_SECOND,
  };
}

/** What this browser plays, in the names Tofa uses. */
function browserSupport(): Record<string, string> {
  const video = document.createElement("video");
  const can = (type: string) => video.canPlayType(type) !== "";
  const mse = (type: string) =>
    typeof MediaSource !== "undefined" && MediaSource.isTypeSupported(type);
  const names = (list: [string, boolean][]) =>
    list
      .filter(([, ok]) => ok)
      .map(([name]) => name)
      .join(",");
  const hevc = 'video/mp4; codecs="hvc1.2.4.L153.B0"';
  const av1 = 'video/mp4; codecs="av01.0.08M.08"';
  const vp9 = 'video/mp4; codecs="vp09.00.10.08"';
  const ac3 = 'audio/mp4; codecs="ac-3"';
  const eac3 = 'audio/mp4; codecs="ec-3"';
  return {
    direct_play_containers: names([
      ["mp4", true],
      ["mov", true],
      ["webm", can("video/webm")],
    ]),
    direct_play_video_codecs: names([
      ["h264", true],
      ["hevc", can(hevc)],
      ["av1", can(av1)],
      ["vp9", can(vp9)],
    ]),
    direct_play_audio_codecs: names([
      ["aac", true],
      ["mp3", true],
      ["opus", can('audio/mp4; codecs="opus"')],
      ["flac", can('audio/mp4; codecs="flac"')],
      ["ac3", can(ac3)],
      ["eac3", can(eac3)],
    ]),
    hls_video_codecs: names([
      ["h264", true],
      ["hevc", mse(hevc)],
    ]),
    hls_audio_codecs: names([
      ["aac", true],
      ["ac3", mse(ac3)],
      ["eac3", mse(eac3)],
    ]),
    transcode_video_codecs: "h264",
    hdr_supported: String(window.matchMedia?.("(dynamic-range: high)").matches ?? false),
    h264_10bit_supported: "false",
    hevc_10bit_supported: String(can(hevc)),
    dolby_vision_supported: "false",
  };
}

// ── Subtitles ────────────────────────────────────────────────

export interface TofaCue {
  start: number;
  end: number;
  text: string;
}

const cueTime = (value: string) =>
  value.split(":").reduce((total, part) => total * 60 + Number(part.replace(",", ".")), 0);

/** The cues of a WebVTT file as plain text; styling and positions are dropped. */
export function parseVtt(vtt: string): TofaCue[] {
  const cues: TofaCue[] = [];
  for (const block of vtt.replace(/\r/g, "").split(/\n{2,}/)) {
    const lines = block.split("\n");
    const timing = lines.findIndex((line) => line.includes("-->"));
    const match = lines[timing]?.match(/^\s*([\d:.,]+)\s+-->\s+([\d:.,]+)/);
    if (!match) continue;
    const text = lines
      .slice(timing + 1)
      .join("\n")
      .replace(/<[^>]*>/g, "")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&")
      .trim();
    if (text) cues.push({ start: cueTime(match[1]!), end: cueTime(match[2]!), text });
  }
  return cues;
}

/** What can be played of a film or episode, the server's own choice first. */
export function playableFile(item: Pick<TofaEpisode, "files" | "play_media_file_id">) {
  const files = (item.files ?? []).filter(
    (file) => file.available !== false && (file.part_number ?? 1) <= 1,
  );
  return files.find((file) => file.id === item.play_media_file_id) ?? files[0];
}
