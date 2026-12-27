import { queryDefinitionToSectionConfig, type QueryDefinition } from "@/api/types";
import type { components } from "@/api/v2/schema";
import { v2 } from "@/api/v2/request";
import { randomUUID } from "@/lib/uuid";

type StoredOverride = components["schemas"]["SectionOverride"];
type OverrideWrite = components["schemas"]["SectionOverrideWrite"];

export const HOME_ROW_ITEM_LIMIT = 20;

/**
 * Narrows a stored override to the members PUT /api/v2/profile/sections
 * accepts; the store timestamps are read-only.
 */
export function sectionOverrideToWrite(o: StoredOverride): OverrideWrite {
  return {
    id: o.id || undefined,
    section_id: o.section_id,
    position: o.position,
    hidden: o.hidden,
    removed: o.removed,
    section_type: o.section_type,
    title: o.title,
    featured: o.featured,
    item_limit: o.item_limit,
    config: o.config,
    is_user_added: o.is_user_added,
    user_section_type: o.user_section_type,
    user_config: o.user_config,
    user_title: o.user_title,
  };
}

export interface HomeRowDraft {
  title: string;
  query: QueryDefinition;
}

/**
 * Adds a filtered library view to the bottom of the profile's Home screen.
 * The PUT replaces the whole override set, so the saved rows are read
 * immediately before it and written back unchanged.
 */
export async function saveQueryToHome({ title, query }: HomeRowDraft): Promise<void> {
  const scope = { scope: "home" } as const;
  const [settings, stored] = await Promise.all([
    v2("GET /api/v2/profile/sections/settings", { query: scope }),
    v2("GET /api/v2/profile/sections", { query: scope }),
  ]);
  const position = settings.items.reduce((next, s) => Math.max(next, s.position + 1), 0);
  await v2("PUT /api/v2/profile/sections", {
    query: scope,
    body: {
      overrides: [
        ...stored.items.map(sectionOverrideToWrite),
        {
          id: randomUUID(),
          is_user_added: true,
          user_section_type: "custom_filter",
          user_title: title.trim(),
          user_config: queryDefinitionToSectionConfig(query),
          item_limit: HOME_ROW_ITEM_LIMIT,
          position,
        },
      ],
    },
  });
}
