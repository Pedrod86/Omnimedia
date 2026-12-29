import { useEffect, useState } from "react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Check, Film, Play, Search } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useDebounce } from "@/hooks/useDebounce";
import {
  isSignedOut,
  playableFile,
  TofaError,
  type TofaClient,
  type TofaContinue,
  type TofaDetail,
  type TofaEpisode,
  type TofaProfile,
  type TofaProgress,
  type TofaSummary,
} from "@/lib/tofa";
import TofaPlayer, { type TofaPlaying } from "./TofaPlayer";

const SORTS = [
  ["added_at", "Recently added"],
  ["title", "Title"],
  ["release_date", "Release date"],
  ["rating", "Rating"],
] as const;

const GRID =
  "grid grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))] gap-4 sm:grid-cols-[repeat(auto-fill,minmax(10rem,1fr))]";

type Artwork = (path?: string | null) => string | undefined;

export default function TofaLibraries({
  client,
  serverName,
  profile,
  onSwitchProfile,
  onSignOut,
  onSignedOut,
  onLocked,
}: {
  client: TofaClient;
  serverName: string;
  profile: TofaProfile;
  onSwitchProfile: () => void;
  onSignOut: () => void;
  onSignedOut: () => void;
  onLocked: () => void;
}) {
  const queryClient = useQueryClient();
  const scope = ["tofa", profile.id] as const;
  const [search, setSearch] = useState("");
  const query = useDebounce(search.trim(), 300);
  const [library, setLibrary] = useState<string | null>(null);
  const [sort, setSort] = useState<string>("added_at");
  const [open, setOpen] = useState<string | null>(null);
  const [playing, setPlaying] = useState<TofaPlaying | null>(null);

  const art = useQuery({
    queryKey: [...scope, "artwork"],
    queryFn: async () => ({ url: await client.artwork() }),
    // The addresses carry a token that lasts an hour.
    staleTime: 30 * 60_000,
    refetchInterval: 30 * 60_000,
  });
  const artwork: Artwork = (path) => art.data?.url(path);
  const libraries = useQuery({
    queryKey: [...scope, "libraries"],
    queryFn: () => client.libraries(),
  });
  const resume = useQuery({
    queryKey: [...scope, "continue"],
    queryFn: () => client.continueWatching(),
    staleTime: 0,
  });
  const libraryId = library ?? libraries.data?.[0]?.id ?? "";
  const titles = useInfiniteQuery({
    queryKey: [...scope, "browse", libraryId, sort],
    queryFn: ({ pageParam }) => client.browse(libraryId, sort, pageParam),
    initialPageParam: 1,
    getNextPageParam: (last) => (last.page < last.total_pages ? last.page + 1 : undefined),
    enabled: libraryId !== "" && query === "",
  });
  const found = useQuery({
    queryKey: [...scope, "search", query],
    queryFn: () => client.search(query),
    enabled: query !== "",
  });

  const failure = libraries.error ?? resume.error ?? titles.error ?? found.error;
  useEffect(() => {
    if (isSignedOut(failure)) onSignedOut();
    else if (failure instanceof TofaError && failure.code === "profile_locked") onLocked();
  }, [failure, onSignedOut, onLocked]);

  function play(next: TofaPlaying) {
    setPlaying(next);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function refresh() {
    // The last place is sent as the player closes; give it a moment to land.
    setTimeout(() => {
      void queryClient.invalidateQueries({ queryKey: [...scope, "continue"] });
      void queryClient.invalidateQueries({ queryKey: [...scope, "detail"] });
    }, 800);
  }

  function stop() {
    setPlaying(null);
    refresh();
  }

  const items = query
    ? (found.data ?? [])
    : (titles.data?.pages.flatMap((page) => page.items) ?? []);
  const list = query ? found : titles;

  return (
    <div className="space-y-6 p-4 sm:p-8">
      <header className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-2xl font-semibold tracking-tight sm:text-3xl">
            {serverName}
          </h1>
          <p className="text-muted-foreground text-sm">Tofa · {profile.name}</p>
        </div>
        <Button variant="outline" size="sm" onClick={onSwitchProfile}>
          Switch profile
        </Button>
        <Button variant="ghost" size="sm" onClick={onSignOut}>
          Sign out
        </Button>
      </header>

      {playing && (
        <TofaPlayer
          key={playing.fileId}
          client={client}
          playing={playing}
          onClose={stop}
          onEnded={stop}
        />
      )}

      {open ? (
        <Title
          client={client}
          scope={scope}
          id={open}
          artwork={artwork}
          onBack={() => setOpen(null)}
          onPlay={play}
          onChanged={refresh}
        />
      ) : (
        <>
          {!query && resume.data && resume.data.length > 0 && (
            <section aria-label="Continue watching" className="space-y-3">
              <h2 className="text-lg font-semibold">Continue watching</h2>
              <ul className="flex gap-4 overflow-x-auto pb-2">
                {resume.data.map((item) => (
                  <li key={item.media_file_id} className="w-32 shrink-0 sm:w-36">
                    <ContinueCard
                      item={item}
                      poster={artwork(item.poster_path)}
                      onPlay={() =>
                        play({
                          fileId: item.media_file_id,
                          title: continueTitle(item),
                          start: item.position_ms / 1000,
                        })
                      }
                    />
                  </li>
                ))}
              </ul>
            </section>
          )}

          <div className="flex flex-wrap gap-2">
            <div className="relative min-w-48 flex-1 sm:max-w-sm">
              <Search
                className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2"
                aria-hidden="true"
              />
              <Input
                type="search"
                value={search}
                maxLength={200}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search Tofa"
                aria-label="Search Tofa"
                className="pl-9"
              />
            </div>
            {!query &&
              libraries.data?.map((item) => (
                <Button
                  key={item.id}
                  variant={item.id === libraryId ? "default" : "outline"}
                  aria-pressed={item.id === libraryId}
                  onClick={() => setLibrary(item.id)}
                >
                  {item.name}
                </Button>
              ))}
            {!query && (
              <Select value={sort} onValueChange={setSort}>
                <SelectTrigger className="w-44" aria-label="Sort by">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SORTS.map(([value, label]) => (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>

          {failure ? (
            <div role="alert" className="space-y-3 text-sm">
              <p>{failure.message}</p>
              <Button onClick={() => void queryClient.invalidateQueries({ queryKey: [...scope] })}>
                Try again
              </Button>
            </div>
          ) : libraries.data?.length === 0 ? (
            <p className="text-muted-foreground py-12 text-center text-sm">
              This Tofa profile has no libraries.
            </p>
          ) : list.isPending ? (
            <Skeleton className="h-96 w-full" />
          ) : items.length === 0 ? (
            <p className="text-muted-foreground py-12 text-center text-sm">
              {query ? "Nothing on Tofa matches." : "Nothing here yet."}
            </p>
          ) : (
            <ul className={GRID}>
              {items.map((item) => (
                <li key={item.id}>
                  <TitleCard
                    item={item}
                    poster={artwork(item.poster_path)}
                    onOpen={() => setOpen(item.id)}
                  />
                </li>
              ))}
            </ul>
          )}
          {!query && titles.hasNextPage && (
            <div className="flex justify-center">
              <Button
                variant="outline"
                disabled={titles.isFetchingNextPage}
                onClick={() => void titles.fetchNextPage()}
              >
                {titles.isFetchingNextPage ? "Loading…" : "Show more"}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function continueTitle(item: TofaContinue): string {
  if (!item.episode_id) return item.title;
  return `${item.title} · S${item.season_number ?? "?"}:E${item.episode_number ?? "?"}`;
}

function Poster({ url }: { url?: string }) {
  const [failedUrl, setFailedUrl] = useState<string>();
  return (
    <span className="bg-muted flex aspect-[2/3] w-full items-center justify-center overflow-hidden rounded-lg">
      {url && failedUrl !== url ? (
        <img
          src={url}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailedUrl(url)}
          className="h-full w-full object-cover"
        />
      ) : (
        <Film className="text-muted-foreground h-8 w-8" aria-hidden="true" />
      )}
    </span>
  );
}

const CARD =
  "focus-visible:ring-ring block w-full space-y-2 rounded-lg text-left focus-visible:ring-2 focus-visible:outline-none";

function ContinueCard({
  item,
  poster,
  onPlay,
}: {
  item: TofaContinue;
  poster?: string;
  onPlay: () => void;
}) {
  const share = item.duration_ms ? Math.min(100, (item.position_ms / item.duration_ms) * 100) : 0;
  return (
    <button
      type="button"
      onClick={onPlay}
      aria-label={`Play ${continueTitle(item)}`}
      className={CARD}
    >
      <Poster url={poster} />
      {share > 0 && (
        <span className="bg-muted block h-1 overflow-hidden rounded-full">
          <span className="bg-primary block h-full" style={{ width: `${share}%` }} />
        </span>
      )}
      <span className="block truncate text-sm font-medium">{item.title}</span>
      {item.episode_id && (
        <span className="text-muted-foreground block truncate text-xs">
          S{item.season_number}:E{item.episode_number} {item.episode_title}
        </span>
      )}
    </button>
  );
}

function TitleCard({
  item,
  poster,
  onOpen,
}: {
  item: TofaSummary;
  poster?: string;
  onOpen: () => void;
}) {
  return (
    <button type="button" onClick={onOpen} className={CARD}>
      <Poster url={poster} />
      <span className="block truncate text-sm font-medium">{item.title}</span>
      <span className="text-muted-foreground flex items-center gap-1 text-xs">
        {item.release_date?.slice(0, 4)}
        {item.watched && <Check className="h-3.5 w-3.5" aria-label="Watched" />}
      </span>
    </button>
  );
}

async function loadTitle(client: TofaClient, id: string) {
  const detail = await client.detail(id);
  const playable =
    detail.media_type === "tv"
      ? (detail.seasons ?? []).flatMap((season) => season.episodes ?? [])
      : [detail];
  const ids = playable.flatMap((item) => playableFile(item)?.id ?? []);
  return { detail, progress: await client.progress(ids) };
}

function Title({
  client,
  scope,
  id,
  artwork,
  onBack,
  onPlay,
  onChanged,
}: {
  client: TofaClient;
  scope: readonly string[];
  id: string;
  artwork: Artwork;
  onBack: () => void;
  onPlay: (playing: TofaPlaying) => void;
  onChanged: () => void;
}) {
  const title = useQuery({
    queryKey: [...scope, "detail", id],
    queryFn: () => loadTitle(client, id),
    staleTime: 0,
  });

  async function mark(fileId: string, watched: boolean) {
    try {
      await client.setWatched(fileId, watched);
      onChanged();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "That couldn't be saved to Tofa.");
    }
  }

  const back = (
    <Button variant="ghost" size="sm" onClick={onBack}>
      <ArrowLeft className="mr-1 h-4 w-4" aria-hidden="true" />
      Back
    </Button>
  );
  if (title.isPending) {
    return (
      <div className="space-y-4">
        {back}
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }
  if (title.isError) {
    return (
      <div role="alert" className="space-y-4 text-sm">
        {back}
        <p>{title.error.message}</p>
        <Button onClick={() => void title.refetch()}>Try again</Button>
      </div>
    );
  }
  const { detail, progress } = title.data;
  const facts = [
    detail.release_date?.slice(0, 4),
    detail.content_rating,
    detail.runtime_minutes ? `${detail.runtime_minutes} min` : null,
    ...(detail.genres ?? []).slice(0, 3),
  ].filter(Boolean);
  return (
    <article className="space-y-6">
      {back}
      <div className="flex flex-col gap-6 sm:flex-row">
        <div className="w-36 shrink-0 sm:w-48">
          <Poster url={artwork(detail.poster_path)} />
        </div>
        <div className="space-y-3">
          <h2 className="text-2xl font-semibold">{detail.title}</h2>
          <p className="text-muted-foreground text-sm">{facts.join(" · ")}</p>
          <p className="max-w-prose text-sm">{detail.overview}</p>
          {detail.media_type !== "tv" && (
            <PlayButtons
              name={detail.title}
              item={detail}
              progress={progress}
              onPlay={onPlay}
              onMark={mark}
            />
          )}
        </div>
      </div>
      {detail.media_type === "tv" && (
        <Episodes detail={detail} progress={progress} onPlay={onPlay} onMark={mark} />
      )}
    </article>
  );
}

function PlayButtons({
  name,
  item,
  progress,
  onPlay,
  onMark,
}: {
  name: string;
  item: Pick<TofaEpisode, "files" | "play_media_file_id">;
  progress: Map<string, TofaProgress>;
  onPlay: (playing: TofaPlaying) => void;
  onMark: (fileId: string, watched: boolean) => void;
}) {
  const file = playableFile(item);
  if (!file) return <p className="text-muted-foreground text-sm">Tofa has no file for this.</p>;
  const seen = progress.get(file.id);
  const watched = seen?.completed === true;
  const at = watched ? 0 : (seen?.position_ms ?? 0) / 1000;
  return (
    <div className="flex flex-wrap gap-2">
      <Button
        size="sm"
        aria-label={`${at > 0 ? "Resume" : "Play"} ${name}`}
        onClick={() => onPlay({ fileId: file.id, title: name, start: at })}
      >
        <Play className="mr-1 h-4 w-4" aria-hidden="true" />
        {at > 0 ? "Resume" : "Play"}
      </Button>
      {at > 0 && (
        <Button
          size="sm"
          variant="outline"
          aria-label={`Play ${name} from the start`}
          onClick={() => onPlay({ fileId: file.id, title: name, start: 0 })}
        >
          From the start
        </Button>
      )}
      <Button
        size="sm"
        variant="ghost"
        aria-pressed={watched}
        aria-label={`Mark ${name} as ${watched ? "unwatched" : "watched"}`}
        onClick={() => onMark(file.id, !watched)}
      >
        <Check className="mr-1 h-4 w-4" aria-hidden="true" />
        {watched ? "Watched" : "Mark watched"}
      </Button>
    </div>
  );
}

function Episodes({
  detail,
  progress,
  onPlay,
  onMark,
}: {
  detail: TofaDetail;
  progress: Map<string, TofaProgress>;
  onPlay: (playing: TofaPlaying) => void;
  onMark: (fileId: string, watched: boolean) => void;
}) {
  const seasons = (detail.seasons ?? [])
    .map((season) => ({ ...season, episodes: (season.episodes ?? []).filter(playableFile) }))
    .filter((season) => season.episodes.length > 0);
  const [chosen, setChosen] = useState<string | null>(null);
  // Opens on the season being watched: the first with something left, specials last.
  const unfinished = seasons.filter((season) =>
    season.episodes.some((episode) => !progress.get(playableFile(episode)!.id)?.completed),
  );
  const season =
    seasons.find((item) => item.id === chosen) ??
    unfinished.find((item) => item.season_number > 0) ??
    seasons.find((item) => item.season_number > 0) ??
    seasons[0];
  if (!season) {
    return <p className="text-muted-foreground text-sm">Tofa has no episodes to play yet.</p>;
  }
  return (
    <section aria-label="Episodes" className="space-y-4">
      <div className="flex flex-wrap gap-2">
        {seasons.map((item) => (
          <Button
            key={item.id}
            size="sm"
            variant={item.id === season.id ? "default" : "outline"}
            aria-pressed={item.id === season.id}
            onClick={() => setChosen(item.id)}
          >
            {item.title || (item.season_number === 0 ? "Specials" : `Season ${item.season_number}`)}
          </Button>
        ))}
      </div>
      <ul className="border-border divide-border divide-y rounded-xl border">
        {season.episodes.map((episode) => (
          <li key={episode.id} className="space-y-2 p-4">
            <h3 className="text-sm font-medium">
              {episode.episode_number}. {episode.title || `Episode ${episode.episode_number}`}
            </h3>
            {episode.overview && (
              <p className="text-muted-foreground line-clamp-3 max-w-prose text-sm">
                {episode.overview}
              </p>
            )}
            <PlayButtons
              name={`${detail.title} · S${season.season_number}:E${episode.episode_number}`}
              item={episode}
              progress={progress}
              onPlay={onPlay}
              onMark={onMark}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}
