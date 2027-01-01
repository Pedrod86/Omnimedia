/**
 * Omnimedia: theme music for titles that have none of their own.
 *
 * ThemerrDB (https://github.com/LizardByte/ThemerrDB) is a community list that
 * maps TMDB IDs to the title's theme on YouTube. It needs no key and allows
 * requests from any site. YouTube's embedded player plays the theme; its terms
 * require that player to stay visible and at least 200 by 200 pixels.
 */
const THEMERR_DB = "https://themerr.lizardbyte.dev/ThemerrDB";

export const YOUTUBE_PLAYER_ORIGIN = "https://www.youtube-nocookie.com";

/** Quiet enough to browse over, like the volume of a title's own theme. */
export const ONLINE_THEME_VOLUME = 35;

export type OnlineThemeKind = "movies" | "tv_shows";

interface ThemerrEntry {
  youtube_theme_url?: unknown;
  youtube_theme_availability?: { status?: unknown; embeddable?: unknown } | null;
}

/** The YouTube video ID in a link, or null when it is not one. */
export function youtubeVideoId(link: unknown): string | null {
  if (typeof link !== "string") return null;
  const id = /(?:[?&]v=|youtu\.be\/|\/embed\/)([\w-]{11})(?![\w-])/.exec(link)?.[1];
  return id ?? null;
}

/** The video to play for an entry; null when it has none or YouTube would refuse it. */
export function themeVideoId(entry: ThemerrEntry): string | null {
  const availability = entry.youtube_theme_availability;
  if (availability?.embeddable === false) return null;
  if (typeof availability?.status === "string" && availability.status !== "available") return null;
  return youtubeVideoId(entry.youtube_theme_url);
}

/** Looks up a title's theme. Null means the list has none for it. */
export async function fetchOnlineTheme(
  kind: OnlineThemeKind,
  tmdbId: string,
  signal?: AbortSignal,
): Promise<string | null> {
  const response = await fetch(`${THEMERR_DB}/${kind}/themoviedb/${tmdbId}.json`, {
    signal,
    credentials: "omit",
    referrerPolicy: "no-referrer",
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Theme lookup failed (${response.status})`);
  return themeVideoId((await response.json()) as ThemerrEntry);
}

/** The embedded player's address for one theme. */
export function themePlayerUrl(
  videoId: string,
  loop: boolean,
  origin: string,
  startSeconds = 0,
): string {
  const params = new URLSearchParams({
    autoplay: "1",
    playsinline: "1",
    enablejsapi: "1",
    // The banner shows the picture alone; a click still pauses and resumes it.
    controls: "0",
    disablekb: "1",
    iv_load_policy: "3",
    rel: "0",
    origin,
  });
  if (startSeconds >= 1) params.set("start", String(Math.floor(startSeconds)));
  if (loop) {
    // YouTube repeats a single video only when it is also the playlist.
    params.set("loop", "1");
    params.set("playlist", videoId);
  }
  return `${YOUTUBE_PLAYER_ORIGIN}/embed/${videoId}?${params}`;
}
