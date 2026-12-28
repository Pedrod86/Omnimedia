import { useMemo, useState } from "react";
import { FolderPlus, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NOT_INTERESTED_FOLDER } from "@/lib/notInterested";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  useAddItemToCollection,
  useCollections,
  useCreateCollection,
} from "@/hooks/queries/collections";
import { useUserLibraries } from "@/hooks/queries/libraries";
import { useQueries } from "@tanstack/react-query";
import {
  getLibraryCollectionList,
  libraryCollectionsQueryOptions,
} from "@/hooks/queries/libraryCollections";
import { useIsActingAdmin } from "@/hooks/useIsActingAdmin";

interface AddToCollectionDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mediaItemId: string;
  /** Optional label shown so the user knows what they're adding. */
  itemTitle?: string;
}

interface CollectionPick {
  id: string;
  title: string;
  source: "user" | "library";
  group: string;
}

/**
 * Add-to-collection picker. Lists the caller's manual user collections
 * plus — for admins — every manual library collection grouped by library.
 * Synced/smart collections are excluded since they overwrite manual edits
 * on the next sync. Selecting a row commits the add via the existing
 * PUT collections/{id}/items/{itemId} endpoint (or the /admin variant).
 */
export default function AddToCollectionDialog({
  open,
  onOpenChange,
  mediaItemId,
  itemTitle,
}: AddToCollectionDialogProps) {
  const isAdmin = useIsActingAdmin();
  const { data: userCollections, isLoading: userLoading } = useCollections();
  const { data: libraries } = useUserLibraries();
  const addItem = useAddItemToCollection();
  const createCollection = useCreateCollection();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [newName, setNewName] = useState("");

  // Admins fetch each library's collections so we can offer adding to admin
  // manual collections too. Non-admins skip these queries entirely.
  const libraryQueries = useQueries({
    queries: (isAdmin ? (libraries ?? []) : []).map((lib) => ({
      ...libraryCollectionsQueryOptions(lib.id),
      select: getLibraryCollectionList,
    })),
  });
  const libraryLoading = isAdmin && libraryQueries.some((q) => q.isLoading);

  const picks = useMemo<CollectionPick[]>(() => {
    const out: CollectionPick[] = [];
    for (const c of userCollections ?? []) {
      if (c.collection_type === "manual" && c.name !== NOT_INTERESTED_FOLDER) {
        out.push({ id: c.id, title: c.name, source: "user", group: "My Collections" });
      }
    }
    if (isAdmin && libraries) {
      for (let i = 0; i < libraries.length; i++) {
        const lib = libraries[i]!;
        const res = libraryQueries[i];
        const collections = Array.isArray(res?.data) ? res.data : [];
        for (const c of collections) {
          if (c.collection_type === "manual") {
            out.push({ id: c.id, title: c.title, source: "library", group: lib.name });
          }
        }
      }
    }
    return out;
  }, [userCollections, libraries, libraryQueries, isAdmin]);

  const groups = useMemo(() => {
    const m = new Map<string, CollectionPick[]>();
    for (const p of picks) {
      if (!m.has(p.group)) m.set(p.group, []);
      m.get(p.group)!.push(p);
    }
    return Array.from(m.entries());
  }, [picks]);

  const isLoading = userLoading || libraryLoading;

  function handleConfirm() {
    if (!selectedId) return;
    const pick = picks.find((p) => p.id === selectedId);
    if (!pick) return;
    addItem.mutate(
      { collectionId: pick.id, mediaItemId, source: pick.source },
      {
        onSuccess: () => {
          setSelectedId(null);
          onOpenChange(false);
        },
      },
    );
  }

  const isSaving = addItem.isPending || createCollection.isPending;

  // Makes a folder and puts the title straight in it.
  async function handleCreate() {
    const name = newName.trim();
    if (!name || isSaving) return;
    const existing = picks.find(
      (p) => p.source === "user" && p.title.toLowerCase() === name.toLowerCase(),
    );
    try {
      const id =
        existing?.id ??
        (await createCollection.mutateAsync({ body: { name, collection_type: "manual" } }))
          .collection.id;
      await addItem.mutateAsync({ collectionId: id, mediaItemId, source: "user" });
      setNewName("");
      onOpenChange(false);
    } catch {
      // The mutations show their own errors.
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Add to Folder</DialogTitle>
          <DialogDescription>
            {itemTitle
              ? `Pick a folder for "${itemTitle}", or make a new one.`
              : "Pick a folder, or make a new one."}
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-80 overflow-y-auto rounded-md border">
          {isLoading ? (
            <div className="text-muted-foreground flex items-center justify-center gap-2 py-10 text-sm">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading collections…
            </div>
          ) : groups.length === 0 ? (
            <div className="text-muted-foreground px-4 py-10 text-center text-sm">
              No folders yet. Name your first one below, like Christmas movies.
            </div>
          ) : (
            <ul className="divide-border divide-y">
              {groups.map(([group, list]) => (
                <li key={group}>
                  <div className="bg-muted/50 text-muted-foreground px-3 py-1.5 text-[11px] font-semibold tracking-[0.12em] uppercase">
                    {group}
                  </div>
                  {list.map((p) => {
                    const isSelected = p.id === selectedId;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => setSelectedId(p.id)}
                        data-selected={isSelected ? "true" : undefined}
                        className={`hover:bg-muted/50 flex w-full items-center gap-3 px-3 py-2.5 text-left text-sm transition-colors ${
                          isSelected ? "bg-muted/60" : ""
                        }`}
                      >
                        <FolderPlus className="text-muted-foreground h-4 w-4 shrink-0" />
                        <span className="flex-1 truncate">{p.title}</span>
                        {p.source === "library" && (
                          <span className="text-muted-foreground text-[10px] tracking-[0.1em] uppercase">
                            Library
                          </span>
                        )}
                      </button>
                    );
                  })}
                </li>
              ))}
            </ul>
          )}
        </div>

        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void handleCreate();
          }}
        >
          <Input
            value={newName}
            onChange={(event) => setNewName(event.target.value)}
            placeholder="New folder, like Christmas movies"
            aria-label="New folder name"
            maxLength={100}
          />
          <Button type="submit" variant="outline" disabled={!newName.trim() || isSaving}>
            Create
          </Button>
        </form>

        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={addItem.isPending}>
            Cancel
          </Button>
          <Button
            onClick={handleConfirm}
            disabled={!selectedId || addItem.isPending}
            className="gap-2"
          >
            {addItem.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
            Add
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
