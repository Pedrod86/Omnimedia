import { createContext, useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ItemDetail } from "@/api/types";
import { useCatalogItemDetail } from "@/hooks/queries/catalogRead";
import { fetchOnlineTheme, type OnlineThemeKind } from "@/lib/onlineTheme";
import { THEME_MUSIC_INTERRUPT_EVENT } from "@/lib/themeMusic";
import { hasOwnTheme, useThemeMusicState } from "./useThemeMusic";

const DAY = 24 * 60 * 60 * 1000;

/** A theme on YouTube, for the title page's banner to play. */
export interface OnlineTheme {
  videoId: string;
  name: string;
  loop: boolean;
  /** How far it has played, so a season's page carries on where its show's was. */
  progress: { seconds: number };
  /** Ends it: it finished, YouTube refused it, or the viewer stopped it. */
  stop: () => void;
}

/** The theme the banner should play; null on pages without one. */
export const OnlineThemeContext = createContext<OnlineTheme | null>(null);

function kindOf(item: ItemDetail | undefined): OnlineThemeKind | null {
  if (item?.type === "movie") return "movies";
  return item?.type === "series" ? "tv_shows" : null;
}

/**
 * Finds a film's or show's theme on YouTube when the title has no theme of its
 * own. Gone once the theme ends, other media starts, or the viewer stops it.
 */
export function useOnlineTheme(
  shown: ItemDetail | undefined,
  loading: boolean,
  libraryId: number | undefined,
): OnlineTheme | null {
  // While the next page loads, the last one still decides.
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

  // The theme that was stopped, ended or interrupted; it stays away until
  // another title's theme has taken its place.
  const [dismissed, setDismissed] = useState<string | null>(null);
  if (dismissed !== null && videoId && videoId !== dismissed) setDismissed(null);

  const active = wanted && videoId && videoId !== dismissed ? videoId : null;
  const name = title?.title ?? "";
  const progress = useMemo(() => ({ videoId: active, seconds: 0 }), [active]);
  const theme = useMemo<OnlineTheme | null>(
    () =>
      active ? { videoId: active, name, loop, progress, stop: () => setDismissed(active) } : null,
    [active, name, loop, progress],
  );

  useEffect(() => {
    if (!theme) return;
    document.addEventListener("play", theme.stop, true);
    document.addEventListener(THEME_MUSIC_INTERRUPT_EVENT, theme.stop);
    return () => {
      document.removeEventListener("play", theme.stop, true);
      document.removeEventListener(THEME_MUSIC_INTERRUPT_EVENT, theme.stop);
    };
  }, [theme]);

  return theme;
}
