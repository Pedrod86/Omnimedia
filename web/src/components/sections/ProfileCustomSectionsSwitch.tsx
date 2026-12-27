import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { isNotFoundProblem, v2 } from "@/api/v2/request";
import { adminSectionMutationMessage } from "@/api/adminSections";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";

const SETTINGS_KEY = ["admin-section-settings"] as const;

async function fetchSettings() {
  let etag: string | null = null;
  const settings = await v2("GET /api/v2/admin/settings/sections", {
    onResponse: (response) => {
      etag = response.headers.get("ETag");
    },
  });
  return { allowed: settings.allow_profile_custom_sections, etag: etag as string | null };
}

/** Lets an administrator allow every profile to save its own filtered Home rows. */
export default function ProfileCustomSectionsSwitch() {
  const queryClient = useQueryClient();
  const { data, error } = useQuery({
    queryKey: SETTINGS_KEY,
    queryFn: fetchSettings,
    retry: (count, err) => !isNotFoundProblem(err) && count < 3,
  });
  const save = useMutation({
    mutationFn: async (allowed: boolean) => {
      if (!data?.etag) throw new Error("Reload this page before changing the setting.");
      await v2("PUT /api/v2/admin/settings/sections", {
        headers: { "If-Match": data.etag },
        body: { allow_profile_custom_sections: allowed },
      });
    },
    onError: (error) =>
      toast.error(adminSectionMutationMessage(error, "Could not change the setting")),
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: SETTINGS_KEY }),
        queryClient.invalidateQueries({ queryKey: ["profile-section-flags"] }),
      ]),
  });

  // Newer Silo servers dropped the setting: there, every profile may save rows.
  if (isNotFoundProblem(error)) return null;

  return (
    <div className="flex items-center justify-between gap-4 rounded-lg border p-4">
      <div className="space-y-0.5">
        <Label htmlFor="allow-profile-custom-sections">Let everyone save rows to Home</Label>
        <p className="text-muted-foreground text-sm">
          Profiles can save a filtered library view as their own Home row. Administrators always
          can.
        </p>
      </div>
      <Switch
        id="allow-profile-custom-sections"
        checked={data?.allowed ?? false}
        disabled={!data || save.isPending}
        onCheckedChange={(allowed) => save.mutate(allowed)}
      />
    </div>
  );
}
