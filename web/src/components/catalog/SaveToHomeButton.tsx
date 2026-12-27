import { useMemo, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { House } from "lucide-react";
import { toast } from "sonner";

import type { QueryDefinition } from "@/api/types";
import { v2, V2ProblemError } from "@/api/v2/request";
import { queryDefinitionToGuidedState } from "@/components/collections/CollectionGuidedRulesEditor";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { sectionKeys } from "@/hooks/queries/keys";
import { useOptionalAuth } from "@/hooks/useAuth";
import { saveQueryToHome } from "@/lib/saveToHome";

import { getActiveFilterBadges } from "./catalogFilterBadges";

interface SaveToHomeButtonProps {
  queryDefinition: QueryDefinition;
}

/** Saves the current library filters and sort as a row on the profile's Home screen. */
export default function SaveToHomeButton({ queryDefinition }: SaveToHomeButtonProps) {
  const queryClient = useQueryClient();
  const isAdmin = useOptionalAuth()?.user?.role === "admin";
  const { data: flags } = useQuery({
    queryKey: ["profile-section-flags"],
    queryFn: () => v2("GET /api/v2/profile/sections/flags"),
    staleTime: 5 * 60 * 1000,
  });
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const badges = useMemo(
    () => getActiveFilterBadges(queryDefinitionToGuidedState(queryDefinition)),
    [queryDefinition],
  );
  const save = useMutation({
    mutationFn: saveQueryToHome,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: sectionKeys.all });
      setOpen(false);
      setTitle("");
      toast.success("Added to your Home screen");
    },
    onError: (error) => {
      const detail = error instanceof V2ProblemError ? error.problem.detail?.trim() : undefined;
      toast.error(detail ? `Could not save to Home: ${detail}` : "Could not save to Home");
    },
  });

  // The server refuses custom rows from other accounts unless an administrator allows them.
  if (!isAdmin && !flags?.allow_profile_custom_sections) return null;

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!title.trim() || save.isPending) return;
    save.mutate({ title, query: queryDefinition });
  }

  return (
    <>
      <Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)}>
        <House className="mr-1 h-4 w-4" /> Save to Home
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <form onSubmit={handleSubmit} className="space-y-4">
            <DialogHeader>
              <DialogTitle>Save to Home</DialogTitle>
              <DialogDescription>
                Adds this view as a row on your Home screen. It updates as your library changes.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-2">
              <Label htmlFor="save-to-home-title">Row name</Label>
              <Input
                id="save-to-home-title"
                value={title}
                maxLength={200}
                autoFocus
                placeholder="Sci-Fi Night"
                onChange={(event) => setTitle(event.target.value)}
              />
            </div>
            <div className="flex flex-wrap gap-1">
              {badges.length > 0 ? (
                badges.map((badge) => (
                  <Badge key={badge.key} variant="secondary">
                    {badge.label}
                  </Badge>
                ))
              ) : (
                <p className="text-muted-foreground text-sm">
                  No filters selected, so the row shows the whole library.
                </p>
              )}
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={!title.trim() || save.isPending}>
                Save
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
