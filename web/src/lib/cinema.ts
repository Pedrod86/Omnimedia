import { tmdbImageURL } from "@/lib/mediaRequests";

/**
 * Films in cinemas now and coming soon, for the banner on Home. They come
 * straight from TMDB, not from the library, so the banner also works when this
 * site is a pass-through to a server that has no such list.
 */
export interface CinemaMovie {
  id: number;
  title: string;
  overview: string;
  backdropUrl: string;
  releaseDate: string;
  inCinemas: boolean;
}

interface TMDBMovie {
  id: number;
  title?: string;
  overview?: string;
  backdrop_path?: string | null;
  release_date?: string;
  popularity?: number;
}

const API = "https://api.themoviedb.org/3";
// The public project key the server uses too (internal/metadata/tmdb).
const PROJECT_KEY = "4ef0d7355d9ffb5151e987764708ce96";
const PER_LIST = 6;
// Cinemas re-run old films; those are not news.
const MAX_AGE_DAYS = 120;
const MIN_POPULARITY = 5;

async function tmdb<T>(path: string, params: Record<string, string>, signal?: AbortSignal) {
  const query = new URLSearchParams({ api_key: PROJECT_KEY, ...params });
  const response = await fetch(`${API}${path}?${query}`, { signal, credentials: "omit" });
  if (!response.ok) throw new Error(`TMDB answered ${response.status}`);
  return (await response.json()) as T;
}

export function cinemaRegion(language = navigator.language): string {
  try {
    return new Intl.Locale(language).region ?? "GB";
  } catch {
    return "GB";
  }
}

function isoDay(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Alternates what is out with what is coming, most popular first. */
export function pickCinemaMovies(
  nowPlaying: TMDBMovie[],
  upcoming: TMDBMovie[],
  now = new Date(),
): CinemaMovie[] {
  const today = isoDay(now);
  const oldest = isoDay(new Date(now.getTime() - MAX_AGE_DAYS * 86_400_000));
  const seen = new Set<number>();
  const pick = (movies: TMDBMovie[], wanted: (day: string) => boolean) =>
    [...movies]
      .sort((a, b) => (b.popularity ?? 0) - (a.popularity ?? 0))
      .flatMap((movie): CinemaMovie[] => {
        const backdropUrl = tmdbImageURL(movie.backdrop_path ?? undefined, "w1280");
        const day = movie.release_date ?? "";
        if (!backdropUrl || !movie.title || !wanted(day) || seen.has(movie.id)) return [];
        if ((movie.popularity ?? 0) < MIN_POPULARITY) return [];
        seen.add(movie.id);
        return [
          {
            id: movie.id,
            title: movie.title,
            overview: movie.overview ?? "",
            backdropUrl,
            releaseDate: day,
            inCinemas: day <= today,
          },
        ];
      })
      .slice(0, PER_LIST);
  const out = pick(nowPlaying, (day) => day >= oldest && day <= today);
  const soon = pick(upcoming, (day) => day > today);
  return Array.from({ length: Math.max(out.length, soon.length) }).flatMap((_, i) =>
    [out[i], soon[i]].filter((movie): movie is CinemaMovie => movie !== undefined),
  );
}

export async function fetchCinemaMovies(signal?: AbortSignal): Promise<CinemaMovie[]> {
  const params = { region: cinemaRegion(), language: navigator.language || "en-GB", page: "1" };
  const [playing, upcoming] = await Promise.all([
    tmdb<{ results: TMDBMovie[] }>("/movie/now_playing", params, signal),
    tmdb<{ results: TMDBMovie[] }>("/movie/upcoming", params, signal),
  ]);
  return pickCinemaMovies(playing.results, upcoming.results);
}

interface TMDBVideo {
  key: string;
  site: string;
  type: string;
  official?: boolean;
}

export function pickTrailer(videos: TMDBVideo[]): string | null {
  const youtube = videos.filter((video) => video.site === "YouTube");
  const best =
    youtube.find((video) => video.type === "Trailer" && video.official) ??
    youtube.find((video) => video.type === "Trailer") ??
    youtube.find((video) => video.type === "Teaser");
  return best?.key ?? null;
}

/** The YouTube id of a film's trailer, or null when it has none yet. */
export async function fetchTrailer(movieId: number): Promise<string | null> {
  const { results } = await tmdb<{ results: TMDBVideo[] }>(`/movie/${movieId}/videos`, {
    include_video_language: "en,null",
  });
  return pickTrailer(results);
}
