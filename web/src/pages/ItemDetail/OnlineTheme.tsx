import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Music, X } from "lucide-react";
import type { ItemDetail } from "@/api/types";
import { useCatalogItemDetail } from "@/hooks/queries/catalogRead";
import {
  fetchOnlineTheme,
  ONLINE_THEME_VOLUME,
  themePlayerUrl,
  YOUTUBE_PLAYER_ORIGIN,
  type OnlineThemeKind,
} from "@/lib/onlineTheme";
import { THEME_MUSIC_INTERRUPT_EVENT } from "@/lib/themeMusic";
import { hasOwnTheme, useThemeMusicState } from "./useThemeMusic";

const DAY = 24 * 60 * 60 * 1000;
const ENDED = 0;

function kindOf(item: ItemDetail | undefined): OnlineThemeKind | null {
  if (item?.type === "movie") return "movies";
  return item?.type === "series" ? "tv_shows" : null;
}

/**
 * Plays a film's or show's theme from YouTube when the title has no theme of
 * its own. The player stays in view, as YouTube requires, and goes away when
 * the theme ends, when other media starts, or when the viewer closes it.
 */
export default function OnlineTheme({
  item: shown,
  loading,
  libraryId,
}: {
  item: ItemDetail | undefined;
  loading: boolean;
  libraryId: number | undefined;
}) {
  // While the next page loads, the last one still decides: a show's theme then
  // carries on into its season instead of starting over.
  const [last, setLast] = useState(shown);
  if (shown && shown !== last) setLast(shown);
  const item = shown ?? (loading ? last : undefined);

  const { enabled, loop, playing } = useThemeMusicState();
  // A season or an episode plays its show's theme.
  const partOfShow = item?.type === "season" || item?.type === "episode";
  const wanted = enabled && !playing && item !== undefined && !hasOwnTheme(item);
  const series = useCatalogItemDetail(
    wanted && partOfShow ? item.series_id : undefined,
    libraryId,
  ).data;
  const title = partOfShow ? series : item;
  const kind = kindOf(title);
  const tmdbId = /^\d+$/.test(title?.tmdb_id ?? "") ? title!.tmdb_id : undefined;

  const { data: videoId } = useQuery({
    queryKey: ["online-theme", kind, tmdbId],
    queryFn: ({ signal }) => fetchOnlineTheme(kind!, tmdbId!, signal),
    enabled: wanted && kind !== null && tmdbId !== undefined,
    staleTime: DAY,
    gcTime: DAY,
    retry: 1,
  });

  // The theme that was closed, ended or interrupted; it stays away until
  // another title's theme has taken its place.
  const [dismissed, setDismissed] = useState<string | null>(null);
  if (dismissed !== null && videoId && videoId !== dismissed) setDismissed(null);

  const active = wanted && videoId && videoId !== dismissed ? videoId : null;

  useEffect(() => {
    if (!active) return;
    const stop = () => setDismissed(active);
    document.addEventListener("play", stop, true);
    document.addEventListener(THEME_MUSIC_INTERRUPT_EVENT, stop);
    return () => {
      document.removeEventListener("play", stop, true);
      document.removeEventListener(THEME_MUSIC_INTERRUPT_EVENT, stop);
    };
  }, [active]);

  if (!active) return null;
  return (
    <ThemePlayer
      key={active}
      videoId={active}
      name={title?.title ?? ""}
      loop={loop}
      onDone={() => setDismissed(active)}
    />
  );
}

function ThemePlayer({
  videoId,
  name,
  loop,
  onDone,
}: {
  videoId: string;
  name: string;
  loop: boolean;
  onDone: () => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const done = useRef(onDone);
  useEffect(() => {
    done.current = onDone;
  }, [onDone]);

  const send = (message: object) =>
    frame.current?.contentWindow?.postMessage(JSON.stringify(message), YOUTUBE_PLAYER_ORIGIN);

  useEffect(() => {
    const receive = (event: MessageEvent) => {
      if (event.origin !== YOUTUBE_PLAYER_ORIGIN) return;
      if (event.source !== frame.current?.contentWindow || typeof event.data !== "string") return;
      let message: { event?: string; info?: unknown };
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      if (message.event === "onReady") {
        send({ event: "command", func: "setVolume", args: [ONLINE_THEME_VOLUME] });
      } else if (message.event === "onStateChange" && message.info === ENDED && !loop) {
        done.current();
      } else if (message.event === "onError") {
        // Removed, private, or blocked in this country: themes are optional.
        done.current();
      }
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [loop]);

  return (
    <aside
      aria-label={`Theme music: ${name}`}
      className="bg-background fixed right-3 bottom-3 z-30 w-[min(356px,calc(100vw-1.5rem))] overflow-hidden rounded-xl border shadow-2xl"
    >
      <div className="flex h-10 items-center gap-2 pl-3">
        <Music className="text-muted-foreground h-4 w-4 shrink-0" aria-hidden />
        <span className="min-w-0 flex-1 truncate text-xs font-medium">{name} theme</span>
        <button
          type="button"
          onClick={onDone}
          className="text-muted-foreground hover:text-foreground flex h-10 w-10 shrink-0 items-center justify-center"
          aria-label="Stop theme music"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
      <iframe
        ref={frame}
        src={themePlayerUrl(videoId, loop, window.location.origin)}
        title={`${name} theme`}
        allow="autoplay; encrypted-media"
        referrerPolicy="strict-origin-when-cross-origin"
        className="block h-[200px] w-full"
        onLoad={() => {
          // YouTube's player starts reporting once it is told someone listens.
          send({ event: "listening", id: videoId, channel: "widget" });
          for (const name of ["onReady", "onStateChange", "onError"]) {
            send({ event: "command", func: "addEventListener", args: [name] });
          }
        }}
      />
    </aside>
  );
}
