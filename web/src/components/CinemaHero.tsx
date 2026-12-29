import { useCallback, useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Info, Play } from "lucide-react";
import { toast } from "sonner";
import type { ItemVideo } from "@/api/types";
import { Skeleton } from "@/components/ui/skeleton";
import { fetchCinemaMovies, fetchTrailer, type CinemaMovie } from "@/lib/cinema";
import { HERO_BANNER_SIZE } from "@/lib/design-system";
import { cn } from "@/lib/utils";
import TrailerModal from "@/pages/ItemDetail/components/TrailerModal";

const SLIDE_MS = 8_000;

function releaseLabel(movie: CinemaMovie): string {
  if (movie.inCinemas) return "In cinemas now";
  const day = new Date(`${movie.releaseDate}T00:00:00`);
  return `In cinemas ${day.toLocaleDateString(undefined, { day: "numeric", month: "long" })}`;
}

export function useCinemaMovies(enabled: boolean) {
  return useQuery({
    queryKey: ["cinema-movies"],
    queryFn: ({ signal }) => fetchCinemaMovies(signal),
    enabled,
    staleTime: 6 * 60 * 60 * 1000,
    gcTime: 24 * 60 * 60 * 1000,
    retry: 1,
  });
}

export function CinemaHeroSkeleton() {
  return <Skeleton className={`${HERO_BANNER_SIZE} w-full rounded-[1.8rem]`} />;
}

/** The banner on Home: films in cinemas now and coming soon, with trailers. */
export default function CinemaHero({ movies }: { movies: CinemaMovie[] }) {
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [trailer, setTrailer] = useState<ItemVideo | null>(null);
  const [finding, setFinding] = useState(false);
  const count = movies.length;
  const active = index % Math.max(count, 1);
  const move = useCallback((by: number) => setIndex((i) => (i + by + count) % count), [count]);

  const holding = paused || trailer !== null;
  useEffect(() => {
    if (count <= 1 || holding) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const timer = window.setInterval(() => move(1), SLIDE_MS);
    return () => window.clearInterval(timer);
  }, [active, count, holding, move]);

  const movie = movies[active];
  if (!movie) return null;

  async function playTrailer(film: CinemaMovie) {
    setFinding(true);
    try {
      const key = await fetchTrailer(film.id);
      if (!key) {
        toast.info(`There is no trailer for ${film.title} yet.`);
        return;
      }
      setTrailer({
        site: "YouTube",
        site_key: key,
        kind: "trailer",
        name: `${film.title} trailer`,
        is_official: true,
      } as ItemVideo);
    } catch {
      toast.error("The trailer could not be loaded. Try again in a moment.");
    } finally {
      setFinding(false);
    }
  }

  return (
    <section
      className={cn(
        "home-hero group border-border/60 relative mb-10 w-full overflow-hidden border-b",
        HERO_BANNER_SIZE,
      )}
      aria-roledescription="carousel"
      aria-label="In cinemas and coming soon"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setPaused(false);
      }}
    >
      {movies.map((film, i) => {
        const near =
          i === active || i === (active + 1) % count || i === (active - 1 + count) % count;
        return (
          <div
            key={film.id}
            className={cn(
              "bg-muted absolute inset-0 transition-opacity duration-1000 ease-in-out",
              i === active ? "opacity-100" : "opacity-0",
            )}
          >
            {near && (
              <img
                src={film.backdropUrl}
                alt=""
                className="h-full w-full object-cover object-[center_20%]"
                style={{
                  filter:
                    "brightness(var(--hero-backdrop-brightness, 0.78)) saturate(var(--hero-backdrop-saturate, 0.95))",
                }}
              />
            )}
          </div>
        );
      })}
      <div className="hero-gradient" />
      <div className="hero-gradient-left" />
      <div className="hero-vignette" />

      <div className="relative z-10 flex h-full min-h-0 items-end px-4 pb-10 sm:px-6 sm:pb-12 lg:px-10 lg:pb-16 xl:px-12">
        <div className="max-w-3xl">
          <p className="hero-eyebrow mb-4">
            <span className="hero-eyebrow-strong">{releaseLabel(movie)}</span>
          </p>
          <h2
            className="font-display mb-4 max-w-4xl text-4xl font-extrabold tracking-[-0.04em] text-balance sm:text-5xl lg:text-6xl"
            style={{ textShadow: "var(--hero-text-shadow, none)" }}
          >
            {movie.title}
          </h2>
          {movie.overview && (
            <p className="text-foreground/72 mb-7 line-clamp-2 max-w-2xl text-sm leading-7 sm:line-clamp-3 sm:text-base">
              {movie.overview}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={finding}
              onClick={() => void playTrailer(movie)}
              className="pill pill-primary transition-colors duration-(--duration-fast)"
            >
              <Play className="h-4 w-4 fill-current" />
              Watch trailer
            </button>
            <a
              href={`https://www.themoviedb.org/movie/${movie.id}`}
              target="_blank"
              rel="noreferrer"
              className="pill pill-glass transition-colors duration-(--duration-fast)"
            >
              <Info className="h-4 w-4" />
              More Info
            </a>
          </div>
        </div>
      </div>

      {count > 1 && (
        <>
          <button
            type="button"
            onClick={() => move(-1)}
            aria-label="Previous film"
            className="glass-subtle absolute top-1/2 left-3 z-20 -translate-y-1/2 rounded-full p-1.5 opacity-60 transition-opacity duration-(--duration-fast) hover:opacity-100 focus-visible:opacity-100 sm:left-5 sm:p-2 lg:opacity-0 lg:group-hover:opacity-90"
          >
            <ChevronLeft className="size-4 sm:size-5" />
          </button>
          <button
            type="button"
            onClick={() => move(1)}
            aria-label="Next film"
            className="glass-subtle absolute top-1/2 right-3 z-20 -translate-y-1/2 rounded-full p-1.5 opacity-60 transition-opacity duration-(--duration-fast) hover:opacity-100 focus-visible:opacity-100 sm:right-5 sm:p-2 lg:opacity-0 lg:group-hover:opacity-90"
          >
            <ChevronRight className="size-4 sm:size-5" />
          </button>
        </>
      )}
      <TrailerModal video={trailer} onOpenChange={(open) => !open && setTrailer(null)} />
    </section>
  );
}
