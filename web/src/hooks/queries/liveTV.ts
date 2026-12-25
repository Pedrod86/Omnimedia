import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { v2, type V2Result } from "@/api/v2/request";
import { useCurrentProfile } from "@/hooks/useCurrentProfile";

export type LiveTVChannel = V2Result<"GET /api/v2/live-tv/channels">["items"][number];
export type LiveTVProgram = V2Result<"GET /api/v2/live-tv/channels/{id}/guide">["items"][number];

export interface LiveTVChannelFilter {
  group: string;
  search: string;
  favorites: boolean;
}

const root = ["liveTV"] as const;
export const liveTVKeys = {
  all: root,
  capabilities: (profileId?: string) => [...root, "capabilities", profileId] as const,
  groups: (profileId?: string) => [...root, "groups", profileId] as const,
  channels: (profileId: string | undefined, filter: LiveTVChannelFilter) =>
    [...root, "channels", profileId, filter] as const,
  guide: (channelId: string) => [...root, "guide", channelId] as const,
};

export function useLiveTVCapabilities() {
  const { profile } = useCurrentProfile();
  return useQuery({
    queryKey: liveTVKeys.capabilities(profile?.id),
    queryFn: () => v2("GET /api/v2/live-tv/capabilities"),
    enabled: Boolean(profile),
    staleTime: 60_000,
  });
}

export function useLiveTVGroups(enabled: boolean) {
  const { profile } = useCurrentProfile();
  return useQuery({
    queryKey: liveTVKeys.groups(profile?.id),
    queryFn: () => v2("GET /api/v2/live-tv/groups"),
    enabled,
    staleTime: 5 * 60_000,
  });
}

export function useLiveTVChannels(filter: LiveTVChannelFilter, enabled: boolean) {
  const { profile } = useCurrentProfile();
  const query = useInfiniteQuery({
    queryKey: liveTVKeys.channels(profile?.id, filter),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      v2("GET /api/v2/live-tv/channels", {
        query: {
          limit: 100,
          cursor: pageParam,
          group: filter.group || undefined,
          search: filter.search || undefined,
          favorites: filter.favorites || undefined,
        },
      }),
    getNextPageParam: (page) => (page.page?.has_more ? page.page.next_cursor : undefined),
    enabled,
    // What is on now moves with the clock.
    refetchInterval: 2 * 60_000,
  });
  return { ...query, channels: query.data?.pages.flatMap((page) => page.items) ?? [] };
}

export function useLiveTVGuide(channelId: string) {
  return useQuery({
    queryKey: liveTVKeys.guide(channelId),
    queryFn: () => v2("GET /api/v2/live-tv/channels/{id}/guide", { path: { id: channelId } }),
    refetchInterval: 5 * 60_000,
  });
}

export function useToggleLiveTVFavorite() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, favorite }: { id: string; favorite: boolean }) =>
      favorite
        ? v2("PUT /api/v2/live-tv/channels/{id}/favorite", { path: { id } })
        : v2("DELETE /api/v2/live-tv/channels/{id}/favorite", { path: { id } }),
    onError: () => toast.error("Couldn't update your favorites"),
    onSettled: () => queryClient.invalidateQueries({ queryKey: [...liveTVKeys.all, "channels"] }),
  });
}

// This tab plays one channel at a time. Naming the one it left lets the server
// reuse that provider connection straight away.
let previousStream: string | undefined;

export async function openLiveTVStream(channelId: string): Promise<string> {
  const stream = await v2("POST /api/v2/live-tv/channels/{id}/stream", {
    path: { id: channelId },
    body: { replaces: previousStream },
  });
  previousStream = stream.url;
  return stream.url;
}
