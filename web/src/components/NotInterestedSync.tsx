import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { v2 } from "@/api/v2/request";
import { createCatalogSearchState, fetchCatalogPage } from "@/hooks/queries/catalog";
import { useCollections } from "@/hooks/queries/collections";
import { invalidateUserCollectionQueries } from "@/hooks/queries/collectionSurfaceRefresh";
import { useCurrentProfile } from "@/hooks/useCurrentProfile";
import {
  getHiddenTitles,
  NOT_INTERESTED_FOLDER,
  saveHiddenTitles,
  setHiddenTitleHandler,
  setHiddenTitles,
} from "@/lib/notInterested";

const PAGE = 100;
const MAX_PAGES = 20;

async function loadFolder(collectionId: string, signal: AbortSignal): Promise<string[]> {
  const state = createCatalogSearchState("user_collection", { collection_id: collectionId });
  const out: string[] = [];
  let snapshot: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const result = await fetchCatalogPage(state, PAGE, page * PAGE, { signal }, false, snapshot);
    out.push(...result.items.map((item) => item.content_id));
    if (!result.has_more) break;
    snapshot = result.snapshot;
  }
  return out;
}

/** Keeps the "Not interested" list in step with the server for the active profile. */
export default function NotInterestedSync() {
  const queryClient = useQueryClient();
  const { profile } = useCurrentProfile();
  const { data: collections } = useCollections();
  const profileId = profile?.id;
  const folder = collections?.find(
    (c) =>
      c.name === NOT_INTERESTED_FOLDER &&
      c.collection_type === "manual" &&
      (!profileId || !c.creator_profile_id || c.creator_profile_id === profileId),
  );
  const folderId = folder?.id;
  const { data } = useQuery({
    queryKey: ["not-interested", profileId, folderId, folder?.item_count],
    queryFn: ({ signal }) => loadFolder(folderId!, signal),
    enabled: Boolean(folderId),
    staleTime: 60_000,
  });

  useEffect(() => {
    if (collections && !folderId) setHiddenTitles(new Set());
    else if (data) setHiddenTitles(new Set(data));
    else return;
    if (profileId) saveHiddenTitles(profileId);
  }, [collections, data, folderId, profileId]);

  useEffect(() => {
    setHiddenTitleHandler((contentId, title, hidden) => {
      const next = new Set(getHiddenTitles());
      if (hidden) next.add(contentId);
      else next.delete(contentId);
      setHiddenTitles(next);
      if (profileId) saveHiddenTitles(profileId);
      void (async () => {
        try {
          if (hidden) {
            const id =
              folderId ??
              (
                await v2("POST /api/v2/collections", {
                  body: { name: NOT_INTERESTED_FOLDER, collection_type: "manual" },
                })
              ).id;
            await v2("PUT /api/v2/collections/{id}/items/{item_id}", {
              path: { id, item_id: contentId },
              body: { position: 0 },
            });
          } else if (folderId) {
            await v2("DELETE /api/v2/collections/{id}/items/{item_id}", {
              path: { id: folderId, item_id: contentId },
            });
          }
          toast.success(
            hidden ? `${title} won't be suggested again` : `${title} can be suggested again`,
            hidden
              ? { description: "To undo, take it out of Not interested under Collections." }
              : undefined,
          );
        } catch {
          const undo = new Set(getHiddenTitles());
          if (hidden) undo.delete(contentId);
          else undo.add(contentId);
          setHiddenTitles(undo);
          if (profileId) saveHiddenTitles(profileId);
          toast.error("Couldn't save that. Try again.");
          return;
        }
        await invalidateUserCollectionQueries(queryClient, folderId);
        await queryClient.invalidateQueries({ queryKey: ["not-interested"] });
      })();
    });
    return () => setHiddenTitleHandler(null);
  }, [folderId, profileId, queryClient]);

  return null;
}
