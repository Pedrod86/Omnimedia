import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { v2, type V2Result } from "@/api/v2/request";
import type { components } from "@/api/v2/schema";
import { liveTVKeys } from "@/hooks/queries/liveTV";

export type LiveTVProvider = V2Result<"GET /api/v2/admin/live-tv/providers">["items"][number];
export type LiveTVProviderCreate = components["schemas"]["AdminLiveTVProviderCreate"];
export type LiveTVProviderUpdate = components["schemas"]["AdminLiveTVProviderUpdate"];

const providersKey = ["admin", "liveTV", "providers"] as const;
const groupsKey = (id: string) => ["admin", "liveTV", "groups", id] as const;

function message(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

export function useLiveTVProviders() {
  return useQuery({
    queryKey: providersKey,
    queryFn: () => v2("GET /api/v2/admin/live-tv/providers"),
    refetchInterval: (query) =>
      query.state.data?.items.some((provider) => provider.refreshing) ? 2_000 : 60_000,
  });
}

export function useLiveTVProviderGroups(id: string) {
  return useQuery({
    queryKey: groupsKey(id),
    queryFn: () => v2("GET /api/v2/admin/live-tv/providers/{id}/groups", { path: { id } }),
  });
}

/** Every provider change can alter what viewers see, so both caches reset. */
function useProviderInvalidation() {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: ["admin", "liveTV"] });
    void queryClient.invalidateQueries({ queryKey: liveTVKeys.all });
  };
}

export function useCreateLiveTVProvider() {
  const invalidate = useProviderInvalidation();
  return useMutation({
    retry: false,
    mutationFn: (body: LiveTVProviderCreate) =>
      v2("POST /api/v2/admin/live-tv/providers", { body, retryAuthentication: false }),
    onSuccess: () => toast.success("Provider added. Importing channels…"),
    onError: (error) => toast.error(message(error, "Couldn't add the provider")),
    onSettled: invalidate,
  });
}

export function useUpdateLiveTVProvider() {
  const invalidate = useProviderInvalidation();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: LiveTVProviderUpdate }) =>
      v2("PATCH /api/v2/admin/live-tv/providers/{id}", { path: { id }, body }),
    onError: (error) => toast.error(message(error, "Couldn't save the provider")),
    onSettled: invalidate,
  });
}

export function useDeleteLiveTVProvider() {
  const invalidate = useProviderInvalidation();
  return useMutation({
    mutationFn: (id: string) => v2("DELETE /api/v2/admin/live-tv/providers/{id}", { path: { id } }),
    onSuccess: () => toast.success("Provider deleted"),
    onError: (error) => toast.error(message(error, "Couldn't delete the provider")),
    onSettled: invalidate,
  });
}

export function useRefreshLiveTVProvider() {
  const invalidate = useProviderInvalidation();
  return useMutation({
    mutationFn: (id: string) =>
      v2("POST /api/v2/admin/live-tv/providers/{id}/refresh", { path: { id } }),
    onError: (error) => toast.error(message(error, "Couldn't start the refresh")),
    onSettled: invalidate,
  });
}

export function useTestLiveTVProvider() {
  return useMutation({
    retry: false,
    mutationFn: (body: LiveTVProviderCreate) =>
      v2("POST /api/v2/admin/live-tv/providers/test", { body }),
  });
}
