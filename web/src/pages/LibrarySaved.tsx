import { useCallback, useMemo, useState } from "react";
import { Bookmark, Heart } from "lucide-react";
import { createEmptyQueryDefinition } from "@/api/types";
import ItemGrid from "@/components/ItemGrid";
import ViewTransitionLink from "@/components/ViewTransitionLink";
import { useCatalogWindow } from "@/hooks/queries/catalog";
import { buildPersonalCatalogHref, type CatalogSearchState } from "@/pages/catalogSearchParams";

const LIMIT = 60;

/** The Watchlist or Favorites tab of a Movies or TV library: only that kind of title. */
export default function LibrarySaved({
  source,
  libraryType,
}: {
  source: "watchlist" | "favorites";
  libraryType: string;
}) {
  const type = libraryType.startsWith("movie") ? "movie" : "series";
  const [visibleRange, setVisibleRange] = useState<[number, number]>([0, LIMIT - 1]);
  const state = useMemo<CatalogSearchState>(
    () => ({
      source,
      type_override: type,
      uses_source_order: true,
      query_definition: createEmptyQueryDefinition(),
    }),
    [source, type],
  );
  const { data, isLoading, isError, refetch } = useCatalogWindow(state, {
    limit: LIMIT,
    visibleRange,
  });
  const onVisibleRangeChange = useCallback(
    (start: number, end: number) => setVisibleRange([start, end]),
    [],
  );
  const name = source === "watchlist" ? "Watchlist" : "Favorites";
  const kind = type === "movie" ? "movies" : "TV shows";
  const Icon = source === "watchlist" ? Bookmark : Heart;
  const total = data?.totalItems ?? 0;

  if (isError) {
    return (
      <div className="py-16 text-center">
        <p className="text-lg font-semibold">Couldn&apos;t load your {name}</p>
        <button
          type="button"
          onClick={() => void refetch()}
          className="border-border hover:bg-muted/40 mt-4 rounded-lg border px-4 py-2 text-sm font-medium"
        >
          Retry
        </button>
      </div>
    );
  }
  if (!isLoading && total === 0) {
    return (
      <div className="text-muted-foreground flex flex-col items-center gap-3 py-16 text-center">
        <Icon className="h-10 w-10" />
        <p className="text-foreground text-lg font-semibold">
          No {kind} in your {name}
        </p>
        <p className="text-sm">Add some from the menu on any title and they show up here.</p>
      </div>
    );
  }
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-4">
        <p className="text-muted-foreground text-sm">
          {isLoading ? "Loading…" : `${total} ${total === 1 ? kind.replace(/s$/, "") : kind}`}
        </p>
        <ViewTransitionLink
          to={buildPersonalCatalogHref(source)}
          className="text-primary text-sm font-medium hover:underline"
        >
          Sort and filter
        </ViewTransitionLink>
      </div>
      <ItemGrid
        totalItems={total}
        pages={data?.pages ?? new Map()}
        pageSize={LIMIT}
        loading={isLoading}
        onVisibleRangeChange={onVisibleRangeChange}
        narrowPosterActions
      />
    </div>
  );
}
