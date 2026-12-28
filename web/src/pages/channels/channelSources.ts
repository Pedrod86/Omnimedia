import { createEmptyQueryDefinition, type BrowseItem, type QueryDefinition } from "@/api/types";
import { searchPeople } from "@/api/v2/people";
import {
  createCatalogSearchState,
  fetchCatalogFacetSearch,
  fetchCatalogPage,
} from "@/hooks/queries/catalog";
import {
  fetchCatalogItemDetail,
  fetchCatalogSeasonEpisodes,
  fetchCatalogSeriesSeasons,
} from "@/hooks/queries/catalogRead";
import { arrange, type ChannelKind, type ChannelProgramme } from "@/lib/channels";
import { getHiddenTitles, withoutHidden } from "@/lib/notInterested";
import type { CatalogSearchState } from "@/pages/catalogSearchParams";

const PAGE = 100;
const MAX_PAGES = 5;
const MAX_SERIES = 25;
const EPISODE_MINUTES = 40;
const MOVIE_MINUTES = 105;

export interface ChannelChoice {
  kind: ChannelKind;
  ref: string;
  name: string;
  label: string;
}

async function allItems(state: CatalogSearchState): Promise<BrowseItem[]> {
  const out: BrowseItem[] = [];
  let snapshot: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const result = await fetchCatalogPage(state, PAGE, page * PAGE, undefined, false, snapshot);
    out.push(...result.items);
    if (!result.has_more) break;
    snapshot = result.snapshot;
  }
  return out;
}

/** Every episode of a series that can play, in order, without specials. */
async function episodes(seriesId: string): Promise<ChannelProgramme[]> {
  const [detail, { seasons }] = await Promise.all([
    fetchCatalogItemDetail(seriesId),
    fetchCatalogSeriesSeasons(seriesId),
  ]);
  const out: ChannelProgramme[] = [];
  const regular = seasons
    .filter((season) => !season.is_specials)
    .sort((a, b) => a.season_number - b.season_number);
  for (const season of regular) {
    const { episodes: list } = await fetchCatalogSeasonEpisodes(seriesId, season.season_number);
    for (const ep of list) {
      if (!ep.files?.length) continue;
      out.push({
        contentId: ep.content_id,
        title: ep.title ?? "",
        seconds: (ep.runtime > 0 ? ep.runtime : EPISODE_MINUTES) * 60,
        seriesTitle: detail.title,
        season: ep.season_number,
        episode: ep.episode_number,
        overview: ep.overview?.slice(0, 240),
      });
    }
  }
  return out;
}

function programme(item: BrowseItem): ChannelProgramme {
  const episode = item.type === "episode";
  const minutes = item.runtime && item.runtime > 0 ? item.runtime : null;
  return {
    contentId: item.content_id,
    title: item.title,
    seconds: (minutes ?? (episode ? EPISODE_MINUTES : MOVIE_MINUTES)) * 60,
    ...(episode
      ? {
          seriesTitle: item.series_title || "Episode",
          season: item.season_number ?? 0,
          episode: item.episode_number ?? 0,
        }
      : {}),
    overview: item.overview?.slice(0, 240),
  };
}

function sourceState(kind: ChannelKind, ref: string): CatalogSearchState {
  if (kind === "collection") {
    return createCatalogSearchState("user_collection", { collection_id: ref });
  }
  if (kind === "person") return createCatalogSearchState("person", { person_id: ref });
  const query_definition: QueryDefinition = {
    ...createEmptyQueryDefinition(),
    groups: [{ match: "all", rules: [{ field: kind, op: "is", value: ref }] }],
    sort: { field: "title", order: "asc" },
  };
  return createCatalogSearchState("query", { query_definition, explicit_sort: true });
}

/** The programmes of a channel. Throws when the library can't be read. */
export async function loadProgrammes(
  kind: ChannelKind,
  ref: string,
  seed: string,
): Promise<ChannelProgramme[]> {
  if (kind === "series") return arrange([await episodes(ref)], seed);
  const items = withoutHidden(await allItems(sourceState(kind, ref)), getHiddenTitles());
  const sources = items
    .filter((item) => item.type === "movie" || item.type === "episode")
    .map((item) => [programme(item)]);
  const series = items.filter((item) => item.type === "series").slice(0, MAX_SERIES);
  // Four at a time: a studio can have dozens of shows.
  for (let i = 0; i < series.length; i += 4) {
    const batch = series.slice(i, i + 4);
    sources.push(...(await Promise.all(batch.map((item) => episodes(item.content_id)))));
  }
  return arrange(
    sources.filter((source) => source.length > 0),
    seed,
  );
}

export async function searchChoices(
  kind: "series" | "studio" | "person",
  text: string,
): Promise<ChannelChoice[]> {
  if (kind === "person") {
    const people = await searchPeople(text, 20);
    return people.map((person) => ({
      kind,
      ref: String(person.id),
      name: person.name,
      label: person.name,
    }));
  }
  if (kind === "series") {
    const page = await fetchCatalogPage(
      createCatalogSearchState("query", { q: text, type_override: "series" }),
      20,
      0,
      undefined,
      false,
    );
    return page.items.map((item) => ({
      kind,
      ref: item.content_id,
      name: item.title,
      label: item.year ? `${item.title} (${item.year})` : item.title,
    }));
  }
  // The BBC and Netflix are networks to the library, but people look for them here too.
  const state = createCatalogSearchState("query");
  const [studios, networks] = await Promise.all([
    fetchCatalogFacetSearch(state, "studio", text, 15),
    fetchCatalogFacetSearch(state, "network", text, 15),
  ]);
  return [
    ...studios.matches.map((name) => ({ kind: "studio" as const, ref: name, name, label: name })),
    ...networks.matches.map((name) => ({
      kind: "network" as const,
      ref: name,
      name,
      label: `${name} (TV network)`,
    })),
  ];
}
