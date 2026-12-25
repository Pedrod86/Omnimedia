import { useState, type FormEvent, type ReactNode } from "react";
import { AlertTriangle, Loader2, Pencil, Plus, RefreshCw, Trash2 } from "lucide-react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { SettingsPageHeader } from "@/components/settings/SettingsPageHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import {
  useCreateLiveTVProvider,
  useDeleteLiveTVProvider,
  useLiveTVProviderGroups,
  useLiveTVProviders,
  useRefreshLiveTVProvider,
  useTestLiveTVProvider,
  useUpdateLiveTVProvider,
  type LiveTVProvider,
  type LiveTVProviderCreate,
  type LiveTVProviderUpdate,
} from "@/hooks/queries/admin/liveTV";
import { formatDate, formatDateTime } from "@/lib/datetime";
import { FieldGroup } from "./FieldGroup";

const KIND_LABELS = { m3u: "M3U playlist", xtream: "Xtream Codes" } as const;

export default function LiveTVSettings() {
  const providers = useLiveTVProviders();
  const update = useUpdateLiveTVProvider();
  const remove = useDeleteLiveTVProvider();
  const refresh = useRefreshLiveTVProvider();
  const [editing, setEditing] = useState<LiveTVProvider | "new" | null>(null);
  const [choosingGroups, setChoosingGroups] = useState<LiveTVProvider | null>(null);
  const [deleting, setDeleting] = useState<LiveTVProvider | null>(null);
  const items = providers.data?.items ?? [];

  return (
    <div className="space-y-6">
      <SettingsPageHeader
        title="Live TV"
        actions={
          <Button size="sm" onClick={() => setEditing("new")}>
            <Plus className="mr-1 h-4 w-4" aria-hidden="true" />
            Add provider
          </Button>
        }
      />

      <FieldGroup
        label="Providers"
        description="Channels and TV guides from your providers. Everyone on this server can watch them, except profiles with a content limit."
      >
        {providers.isPending ? (
          <Skeleton className="m-4 h-20" />
        ) : providers.isError ? (
          <div role="alert" className="space-y-3 p-4 text-sm">
            <p>Providers couldn't be loaded.</p>
            <Button size="sm" onClick={() => void providers.refetch()}>
              Try again
            </Button>
          </div>
        ) : items.length === 0 ? (
          <p className="text-muted-foreground p-4 text-sm">
            No providers yet. Add an M3U playlist address or an Xtream Codes login.
          </p>
        ) : (
          items.map((provider) => (
            <div key={provider.id} className="border-border space-y-3 border-b p-4 last:border-b-0">
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="truncate text-sm font-semibold">{provider.name}</h3>
                    <Badge variant="secondary">{KIND_LABELS[provider.kind]}</Badge>
                  </div>
                  <p className="text-muted-foreground truncate text-xs">{provider.host}</p>
                  <ProviderStatus provider={provider} />
                </div>
                <Switch
                  checked={provider.enabled}
                  disabled={update.isPending}
                  aria-label={`${provider.name} enabled`}
                  onCheckedChange={(enabled) =>
                    update.mutate({ id: provider.id, body: { enabled } })
                  }
                />
              </div>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={() => setEditing(provider)}>
                  <Pencil className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                  Edit
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={provider.channel_count === 0}
                  onClick={() => setChoosingGroups(provider)}
                >
                  Channel groups
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={provider.refreshing || !provider.enabled}
                  onClick={() => refresh.mutate(provider.id)}
                >
                  <RefreshCw className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                  Refresh now
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`Delete ${provider.name}`}
                  onClick={() => setDeleting(provider)}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            </div>
          ))
        )}
      </FieldGroup>

      <p className="text-muted-foreground text-xs">
        Only add services you're allowed to use and share with the people on this server.
      </p>

      <Dialog open={editing !== null} onOpenChange={(open) => !open && setEditing(null)}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          {editing && (
            <ProviderForm
              provider={editing === "new" ? null : editing}
              onClose={() => setEditing(null)}
            />
          )}
        </DialogContent>
      </Dialog>

      <Dialog
        open={choosingGroups !== null}
        onOpenChange={(open) => !open && setChoosingGroups(null)}
      >
        <DialogContent>
          {choosingGroups && (
            <GroupPicker provider={choosingGroups} onClose={() => setChoosingGroups(null)} />
          )}
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={`Delete ${deleting?.name}?`}
        description="Its channels, TV guide, and everyone's favorites from it are removed. This can't be undone."
        confirmLabel="Delete provider"
        variant="destructive"
        onConfirm={() => {
          if (deleting) remove.mutate(deleting.id);
          setDeleting(null);
        }}
      />
    </div>
  );
}

function ProviderStatus({ provider }: { provider: LiveTVProvider }) {
  return (
    <div className="space-y-1 text-xs">
      {provider.refreshing ? (
        <p role="status" className="flex items-center gap-1.5">
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          Importing channels and guide…
        </p>
      ) : (
        <p className="text-muted-foreground">
          {provider.channel_count.toLocaleString()} channels
          {" · "}
          {provider.program_count > 0
            ? `${provider.program_count.toLocaleString()} guide entries`
            : "no TV guide"}
          {provider.last_success_at && ` · updated ${formatDateTime(provider.last_success_at)}`}
        </p>
      )}
      {provider.last_error && !provider.refreshing && (
        <p className="flex items-start gap-1.5 text-amber-500">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">{provider.last_error}</span>
        </p>
      )}
    </div>
  );
}

function Field({
  id,
  label,
  hint,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint && <p className="text-muted-foreground text-xs">{hint}</p>}
    </div>
  );
}

function ProviderForm({
  provider,
  onClose,
}: {
  provider: LiveTVProvider | null;
  onClose: () => void;
}) {
  const create = useCreateLiveTVProvider();
  const update = useUpdateLiveTVProvider();
  const test = useTestLiveTVProvider();
  const [form, setForm] = useState({
    name: provider?.name ?? "",
    kind: provider?.kind ?? ("m3u" as "m3u" | "xtream"),
    url: "",
    username: "",
    password: "",
    guideUrl: "",
    removeGuide: false,
    userAgent: provider?.user_agent ?? "",
    maxStreams: String(provider?.max_streams ?? 1),
    refreshHours: String(provider?.refresh_hours ?? 12),
  });
  const xtream = form.kind === "xtream";
  const pending = create.isPending || update.isPending;

  function set<K extends keyof typeof form>(key: K, value: (typeof form)[K]) {
    setForm((previous) => ({ ...previous, [key]: value }));
    test.reset();
  }

  function createBody(): LiveTVProviderCreate {
    return {
      name: form.name.trim() || "Provider",
      kind: form.kind,
      url: form.url.trim(),
      ...(xtream && { username: form.username.trim(), password: form.password }),
      ...(form.guideUrl.trim() && { guide_url: form.guideUrl.trim() }),
      ...(form.userAgent.trim() && { user_agent: form.userAgent.trim() }),
      max_streams: Number(form.maxStreams),
      refresh_hours: Number(form.refreshHours),
    };
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!provider) {
      create.mutate(createBody(), { onSuccess: onClose });
      return;
    }
    // Saved addresses and logins are never sent back to the browser, so a
    // blank field means "keep what is saved".
    const body: LiveTVProviderUpdate = {
      name: form.name.trim(),
      user_agent: form.userAgent.trim(),
      max_streams: Number(form.maxStreams),
      refresh_hours: Number(form.refreshHours),
      ...(form.url.trim() && { url: form.url.trim() }),
      ...(form.username.trim() && { username: form.username.trim() }),
      ...(form.password && { password: form.password }),
      ...(form.removeGuide
        ? { guide_url: "" }
        : form.guideUrl.trim() && { guide_url: form.guideUrl.trim() }),
    };
    update.mutate({ id: provider.id, body }, { onSuccess: onClose });
  }

  const keep = provider ? "Leave blank to keep the saved one" : undefined;
  const canTest = !provider && form.url.trim() && (!xtream || (form.username && form.password));

  return (
    <form onSubmit={submit} className="space-y-5" autoComplete="off">
      <DialogHeader>
        <DialogTitle>{provider ? `Edit ${provider.name}` : "Add a live TV provider"}</DialogTitle>
        <DialogDescription>
          Addresses and logins are stored encrypted and aren't shown again.
        </DialogDescription>
      </DialogHeader>

      {!provider && (
        <Field id="livetv-kind" label="Type">
          <Select
            value={form.kind}
            onValueChange={(value) => set("kind", value as "m3u" | "xtream")}
          >
            <SelectTrigger id="livetv-kind" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="m3u">M3U playlist (also Dispatcharr)</SelectItem>
              <SelectItem value="xtream">Xtream Codes login</SelectItem>
            </SelectContent>
          </Select>
        </Field>
      )}

      <Field id="livetv-name" label="Name">
        <Input
          id="livetv-name"
          required
          maxLength={100}
          value={form.name}
          placeholder="My provider"
          onChange={(event) => set("name", event.target.value)}
        />
      </Field>

      <Field id="livetv-url" label={xtream ? "Server address" : "Playlist address"} hint={keep}>
        <Input
          id="livetv-url"
          type="url"
          required={!provider}
          value={form.url}
          placeholder={xtream ? "http://example.com:8080" : "https://example.com/playlist.m3u"}
          onChange={(event) => set("url", event.target.value)}
        />
      </Field>

      {xtream && (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="livetv-username" label="Username" hint={keep}>
            <Input
              id="livetv-username"
              required={!provider}
              autoComplete="off"
              value={form.username}
              onChange={(event) => set("username", event.target.value)}
            />
          </Field>
          <Field id="livetv-password" label="Password" hint={keep}>
            <Input
              id="livetv-password"
              type="password"
              required={!provider}
              autoComplete="new-password"
              value={form.password}
              onChange={(event) => set("password", event.target.value)}
            />
          </Field>
        </div>
      )}

      <Field
        id="livetv-guide"
        label="TV guide address (optional)"
        hint={
          provider?.has_guide_url
            ? "Leave blank to keep the saved one."
            : "XMLTV. Leave blank to use the guide your provider supplies."
        }
      >
        <Input
          id="livetv-guide"
          type="url"
          disabled={form.removeGuide}
          value={form.guideUrl}
          placeholder="https://example.com/guide.xml"
          onChange={(event) => set("guideUrl", event.target.value)}
        />
      </Field>
      {provider?.has_guide_url && (
        <div className="flex items-center gap-2">
          <Switch
            id="livetv-remove-guide"
            checked={form.removeGuide}
            onCheckedChange={(checked) => set("removeGuide", checked)}
          />
          <Label htmlFor="livetv-remove-guide">
            Remove it and use the provider&apos;s own guide
          </Label>
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          id="livetv-streams"
          label="Channels at once"
          hint="How many streams your plan allows. 0 means no limit. People on the same channel share one."
        >
          <Input
            id="livetv-streams"
            type="number"
            required
            min={0}
            max={1000}
            value={form.maxStreams}
            onChange={(event) => set("maxStreams", event.target.value)}
          />
        </Field>
        <Field
          id="livetv-refresh"
          label="Refresh every (hours)"
          hint="Updates the channel list and the guide."
        >
          <Input
            id="livetv-refresh"
            type="number"
            required
            min={1}
            max={168}
            value={form.refreshHours}
            onChange={(event) => set("refreshHours", event.target.value)}
          />
        </Field>
      </div>

      <Field
        id="livetv-agent"
        label="User agent (optional)"
        hint="Only needed if your provider asks for a specific app."
      >
        <Input
          id="livetv-agent"
          maxLength={512}
          value={form.userAgent}
          onChange={(event) => set("userAgent", event.target.value)}
        />
      </Field>

      {test.isSuccess && (
        <p role="status" className="text-sm text-emerald-500">
          Connected: {test.data.channel_count.toLocaleString()} channels
          {test.data.max_connections ? `, ${test.data.max_connections} at once on your plan` : ""}
          {test.data.expires_at ? `, renews or ends ${formatDate(test.data.expires_at)}` : ""}.
        </p>
      )}
      {test.isError && (
        <p role="alert" className="text-destructive text-sm">
          {test.error instanceof Error ? test.error.message : "The provider couldn't be reached."}
        </p>
      )}

      <div className="flex flex-wrap justify-end gap-2">
        {!provider && (
          <Button
            type="button"
            variant="outline"
            disabled={!canTest || test.isPending}
            onClick={() =>
              test.mutate(createBody(), {
                onSuccess: (result) => {
                  if (result.max_connections) {
                    setForm((previous) => ({
                      ...previous,
                      maxStreams: String(Math.min(1000, result.max_connections ?? 1)),
                    }));
                  }
                },
              })
            }
          >
            {test.isPending ? "Testing…" : "Test connection"}
          </Button>
        )}
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : provider ? "Save changes" : "Add provider"}
        </Button>
      </div>
    </form>
  );
}

function GroupPicker({ provider, onClose }: { provider: LiveTVProvider; onClose: () => void }) {
  const groups = useLiveTVProviderGroups(provider.id);
  const update = useUpdateLiveTVProvider();
  const [search, setSearch] = useState("");
  // Null until the first edit, so a list that loads late is not overwritten.
  const [edited, setEdited] = useState<Set<string> | null>(null);
  const hidden = edited ?? new Set(provider.hidden_groups);
  const shown =
    groups.data?.items.filter((group) =>
      group.name.toLowerCase().includes(search.trim().toLowerCase()),
    ) ?? [];

  function hide(names: string[], hide: boolean) {
    const next = new Set(hidden);
    for (const name of names) {
      if (hide) next.add(name);
      else next.delete(name);
    }
    setEdited(next);
  }

  return (
    <div className="space-y-4">
      <DialogHeader>
        <DialogTitle>Channel groups</DialogTitle>
        <DialogDescription>
          Groups you turn off are hidden from everyone and can&apos;t be played.
        </DialogDescription>
      </DialogHeader>
      <Input
        type="search"
        value={search}
        aria-label="Search groups"
        placeholder="Search groups"
        onChange={(event) => setSearch(event.target.value)}
      />
      <div className="flex gap-2">
        <Button
          size="sm"
          variant="outline"
          onClick={() =>
            hide(
              shown.map((group) => group.name),
              false,
            )
          }
        >
          Show all
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={() =>
            hide(
              shown.map((group) => group.name),
              true,
            )
          }
        >
          Hide all
        </Button>
      </div>
      {groups.isPending ? (
        <Skeleton className="h-48" />
      ) : groups.isError ? (
        <p role="alert" className="text-sm">
          Groups couldn&apos;t be loaded.
        </p>
      ) : (
        <ul className="divide-border border-border max-h-[45dvh] divide-y overflow-y-auto rounded-lg border">
          {shown.map((group) => (
            <li key={group.name}>
              <label className="flex cursor-pointer items-center justify-between gap-3 px-3 py-2.5 text-sm">
                <span className="min-w-0 truncate">
                  {group.name || "No group"}{" "}
                  <span className="text-muted-foreground text-xs">
                    {group.channel_count.toLocaleString()}
                  </span>
                </span>
                <Switch
                  checked={!hidden.has(group.name)}
                  aria-label={`Show ${group.name || "channels without a group"}`}
                  onCheckedChange={(checked) => hide([group.name], !checked)}
                />
              </label>
            </li>
          ))}
        </ul>
      )}
      <div className="flex justify-end">
        <Button
          disabled={edited === null || update.isPending}
          onClick={() =>
            update.mutate(
              { id: provider.id, body: { hidden_groups: [...hidden] } },
              { onSuccess: onClose },
            )
          }
        >
          {update.isPending ? "Saving…" : "Save groups"}
        </Button>
      </div>
    </div>
  );
}
