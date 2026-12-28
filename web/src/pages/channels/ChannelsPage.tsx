import { useEffect, useMemo, useRef, useState } from "react";
import { Loader2, Pencil, Play, Plus, Power, RotateCcw, Trash2 } from "lucide-react";
import { toast } from "sonner";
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
import { fetchCatalogItemVersions } from "@/hooks/queries/catalogRead";
import { useCollections } from "@/hooks/queries/collections";
import { useCurrentProfile } from "@/hooks/useCurrentProfile";
import { useDocumentTitle } from "@/hooks/useDocumentTitle";
import {
  airings,
  channelPlace,
  MAX_CHANNELS,
  programmeLabel,
  readChannels,
  refreshed,
  useChannels,
  writeChannels,
  type Airing,
  type Channel,
} from "@/lib/channels";
import { NOT_INTERESTED_FOLDER } from "@/lib/notInterested";
import { cn } from "@/lib/utils";
import { useWatchPlaybackController } from "@/playback/watchPlaybackContext";
import { loadProgrammes, searchChoices, type ChannelChoice } from "./channelSources";

const HOUR = 3600;
const PAST_HOURS = 1;
const AHEAD_HOURS = 12;
const HOUR_WIDTH = 320;
const DAY = 24 * HOUR;

const epoch = () => Math.floor(Date.now() / 1000);
const clock = (time: number) =>
  new Date(time * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

export default function ChannelsPage() {
  useDocumentTitle("My Channels");
  const { profile } = useCurrentProfile();
  const profileId = profile?.id;
  const { enabled, channels } = useChannels(profileId);
  const [now, setNow] = useState(epoch);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Channel | null>(null);
  const [picked, setPicked] = useState<{ channel: Channel; airing: Airing } | null>(null);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(epoch()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  function save(next: { enabled?: boolean; channels?: Channel[] }) {
    if (!profileId) return;
    if (!writeChannels(profileId, { ...readChannels(profileId), ...next })) {
      toast.error("This browser isn't saving your channels, so they'll go when you close it.");
    }
  }

  // Picks up new episodes and films once a day, quietly.
  const checkedRef = useRef(new Set<string>());
  useEffect(() => {
    if (!enabled || !profileId) return;
    const stale = channels.filter(
      (c) => epoch() - c.checkedAt > DAY && !checkedRef.current.has(c.id),
    );
    stale.forEach((c) => checkedRef.current.add(c.id));
    void (async () => {
      for (const c of stale) {
        try {
          const fresh = await loadProgrammes(c.kind, c.ref, c.id);
          const store = readChannels(profileId);
          writeChannels(profileId, {
            ...store,
            channels: store.channels.map((x) => (x.id === c.id ? refreshed(x, fresh, epoch()) : x)),
          });
        } catch {
          // The channel keeps running on what it has.
        }
      }
    })();
  }, [channels, enabled, profileId]);

  if (!enabled) {
    return (
      <div className="page-shell py-8">
        <h1 className="page-title text-[clamp(2rem,4vw,3rem)]">My Channels</h1>
        <div className="surface-panel mt-6 max-w-2xl space-y-4 rounded-[1.8rem] border-0 p-6 shadow-none">
          <p>
            Turn your own library into channels that are always on. Pick a folder, a TV series, a
            studio or an actor, and press play to drop straight into the middle of something. You
            can start it over, or jump to anything coming up.
          </p>
          <p className="text-muted-foreground text-sm">
            Watching a channel leaves Continue Watching and your history alone. You can have up to{" "}
            {MAX_CHANNELS} channels, kept in this browser.
          </p>
          <Button
            disabled={!profileId}
            onClick={() => {
              save({ enabled: true });
              if (channels.length === 0) setAdding(true);
            }}
          >
            <Power className="h-4 w-4" /> Turn on My Channels
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="page-shell space-y-5 py-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <h1 className="page-title text-[clamp(2rem,4vw,3rem)]">My Channels</h1>
        <div className="flex gap-2">
          <Button
            onClick={() => {
              if (channels.length >= MAX_CHANNELS) {
                toast.error(`You can have up to ${MAX_CHANNELS} channels. Remove one first.`);
              } else setAdding(true);
            }}
          >
            <Plus className="h-4 w-4" /> Add channel
          </Button>
          <Button variant="outline" onClick={() => save({ enabled: false })}>
            <Power className="h-4 w-4" /> Turn off
          </Button>
        </div>
      </div>

      {channels.length === 0 ? (
        <p className="text-muted-foreground py-10 text-center">
          No channels yet. Add one from a folder, a TV series, a studio or an actor.
        </p>
      ) : (
        <Guide
          channels={channels}
          now={now}
          onPick={(channel, airing) => setPicked({ channel, airing })}
          onEdit={setEditing}
        />
      )}

      {picked && (
        <AiringDialog picked={picked} onClose={() => setPicked(null)} channels={channels} />
      )}
      {adding && (
        <AddChannelDialog
          channels={channels}
          onClose={() => setAdding(false)}
          onMade={(channel) => {
            save({ channels: [...readChannels(profileId).channels, channel] });
            setAdding(false);
          }}
        />
      )}
      {editing && (
        <EditChannelDialog
          channel={editing}
          onClose={() => setEditing(null)}
          onRename={(name) => {
            save({ channels: channels.map((c) => (c.id === editing.id ? { ...c, name } : c)) });
            setEditing(null);
          }}
          onRemove={() => {
            save({ channels: channels.filter((c) => c.id !== editing.id) });
            setEditing(null);
          }}
        />
      )}
    </div>
  );
}

function Guide({
  channels,
  now,
  onPick,
  onEdit,
}: {
  channels: Channel[];
  now: number;
  onPick: (channel: Channel, airing: Airing) => void;
  onEdit: (channel: Channel) => void;
}) {
  const from = Math.floor((now - PAST_HOURS * HOUR) / 1800) * 1800;
  const to = from + (PAST_HOURS + AHEAD_HOURS) * HOUR;
  const px = (seconds: number) => (seconds / HOUR) * HOUR_WIDTH;
  const width = px(to - from);
  const slots = Array.from({ length: (to - from) / 1800 }, (_, i) => from + i * 1800);
  const scroller = useRef<HTMLDivElement>(null);

  // Opens with what's on now at the left, and a little of what came before it.
  useEffect(() => {
    if (scroller.current) scroller.current.scrollLeft = px(epoch() - from) - 80;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only on opening
  }, []);

  const rows = useMemo(
    () => channels.map((channel) => ({ channel, list: airings(channel, from, to) })),
    [channels, from, to],
  );

  return (
    <div
      ref={scroller}
      className="surface-panel relative overflow-x-auto rounded-2xl border-0 shadow-none [--channel-col:7.5rem] sm:[--channel-col:11rem]"
    >
      <div className="relative" style={{ width: `calc(${width}px + var(--channel-col))` }}>
        <div className="border-border/50 flex border-b text-xs">
          <div className="bg-background sticky left-0 z-20 w-[var(--channel-col)] shrink-0 px-3 py-2 font-medium">
            {new Date(now * 1000).toLocaleDateString([], {
              weekday: "short",
              day: "numeric",
              month: "short",
            })}
          </div>
          {slots.map((time) => (
            <div
              key={time}
              className="text-muted-foreground border-border/40 shrink-0 border-l px-2 py-2"
              style={{ width: px(1800) }}
            >
              {clock(time)}
            </div>
          ))}
        </div>
        {rows.map(({ channel, list }, number) => (
          <div key={channel.id} className="border-border/40 flex h-16 border-b last:border-b-0">
            <button
              type="button"
              onClick={() => onEdit(channel)}
              aria-label={`Edit ${channel.name}`}
              className="bg-background group sticky left-0 z-20 flex w-[var(--channel-col)] shrink-0 items-center gap-2 px-3 text-left"
            >
              <span className="text-muted-foreground w-5 text-xs">{number + 1}</span>
              <span className="line-clamp-2 flex-1 text-sm font-semibold">{channel.name}</span>
              <Pencil className="text-muted-foreground h-3.5 w-3.5 shrink-0 opacity-60 group-hover:opacity-100" />
            </button>
            <div className="relative shrink-0" style={{ width }}>
              {list.map((airing) => {
                const start = Math.max(airing.start, from);
                const stop = Math.min(airing.stop, to);
                const live = airing.start <= now && airing.stop > now;
                const label = programmeLabel(airing.programme);
                return (
                  <button
                    key={`${airing.index}-${airing.start}`}
                    type="button"
                    onClick={() => onPick(channel, airing)}
                    title={label}
                    aria-label={`${label}, ${clock(airing.start)} to ${clock(airing.stop)}${live ? ", on now" : ""}`}
                    className={cn(
                      "focus-visible:ring-ring absolute inset-y-1 overflow-clip rounded-lg px-2.5 text-left transition-colors focus-visible:ring-2 focus-visible:outline-none",
                      live
                        ? "bg-primary text-primary-foreground hover:bg-primary/90"
                        : "bg-muted/60 hover:bg-muted",
                      airing.stop <= now && "opacity-60",
                    )}
                    style={{ left: px(start - from) + 1, width: Math.max(px(stop - start) - 2, 2) }}
                  >
                    {/* Keeps the title in view when the programme began off to the left. */}
                    <span className="sticky left-[calc(var(--channel-col)+0.625rem)] block w-fit max-w-full">
                      <span className="block truncate text-sm font-medium">{label}</span>
                      <span className="block truncate text-xs opacity-75">
                        {clock(airing.start)} – {clock(airing.stop)}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        ))}
        <div
          aria-hidden="true"
          className="bg-primary pointer-events-none absolute inset-y-0 z-10 w-0.5"
          style={{ left: `calc(var(--channel-col) + ${px(now - from)}px)` }}
        />
      </div>
    </div>
  );
}

function AiringDialog({
  picked: { channel, airing },
  channels,
  onClose,
}: {
  picked: { channel: Channel; airing: Airing };
  channels: Channel[];
  onClose: () => void;
}) {
  const controller = useWatchPlaybackController();
  const [starting, setStarting] = useState(false);
  const now = epoch();
  const live = airing.start <= now && airing.stop > now;
  // Uses the channel as it is now, in case it picked up new titles meanwhile.
  const current = channels.find((c) => c.id === channel.id) ?? channel;

  async function play(fromStart: boolean) {
    if (starting) return;
    setStarting(true);
    let index = current.programmes.findIndex((p) => p.contentId === airing.programme.contentId);
    if (index < 0) index = airing.index % current.programmes.length;
    let startAt = fromStart ? 0 : Math.max(0, epoch() - airing.start);
    if (startAt > 0) {
      // The guide goes by the listed running time; a shorter file may already be over.
      try {
        const versions = await fetchCatalogItemVersions(airing.programme.contentId);
        const length = Math.max(0, ...versions.map((version) => version.duration ?? 0));
        if (length > 0 && startAt > length - 30) {
          index = (index + 1) % current.programmes.length;
          startAt = 0;
        }
      } catch {
        // Without the length, trust the guide.
      }
    }
    onClose();
    controller.startPlayback(
      {
        contentId: current.programmes[index]!.contentId,
        channel: channelPlace(current, index),
        startAt,
        returnHref: "/channels",
      },
      "viewer",
    );
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{programmeLabel(airing.programme)}</DialogTitle>
          <DialogDescription>
            {channel.name} · {clock(airing.start)} – {clock(airing.stop)}
          </DialogDescription>
        </DialogHeader>
        {airing.programme.overview && (
          <p className="text-muted-foreground text-sm">{airing.programme.overview}</p>
        )}
        <DialogFooter>
          {live ? (
            <>
              <Button variant="outline" disabled={starting} onClick={() => void play(true)}>
                <RotateCcw className="h-4 w-4" /> Start over
              </Button>
              <Button disabled={starting} onClick={() => void play(false)}>
                <Play className="h-4 w-4" /> Watch now
              </Button>
            </>
          ) : (
            <Button disabled={starting} onClick={() => void play(true)}>
              <Play className="h-4 w-4" /> {airing.start > now ? "Jump to this" : "Play this"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const SOURCES = [
  { kind: "collection", label: "Folder", placeholder: "" },
  { kind: "series", label: "TV series", placeholder: "Friends" },
  { kind: "studio", label: "Studio or network", placeholder: "Pixar" },
  { kind: "person", label: "Actor or director", placeholder: "Tom Hanks" },
] as const;

function AddChannelDialog({
  channels,
  onClose,
  onMade,
}: {
  channels: Channel[];
  onClose: () => void;
  onMade: (channel: Channel) => void;
}) {
  const { data: collections, isLoading: collectionsLoading } = useCollections();
  const [source, setSource] = useState<(typeof SOURCES)[number]>(SOURCES[0]);
  const [text, setText] = useState("");
  const [found, setFound] = useState<ChannelChoice[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const folders = useMemo<ChannelChoice[]>(
    () =>
      (collections ?? [])
        .filter((c) => c.name !== NOT_INTERESTED_FOLDER)
        .map((c) => ({
          kind: "collection",
          ref: c.id,
          name: c.name,
          label: c.item_count != null ? `${c.name} (${c.item_count})` : c.name,
        })),
    [collections],
  );
  const choices = source.kind === "collection" ? folders : found;

  async function search() {
    const words = text.trim();
    if (!words || busy || source.kind === "collection") return;
    setBusy("Searching…");
    try {
      setFound(await searchChoices(source.kind, words));
    } catch {
      toast.error("Couldn't search. Try again.");
    } finally {
      setBusy(null);
    }
  }

  async function make(choice: ChannelChoice) {
    if (busy) return;
    if (channels.some((c) => c.kind === choice.kind && c.ref === choice.ref)) {
      toast.error("You already have that channel.");
      return;
    }
    setBusy(`Making ${choice.name}…`);
    const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    try {
      const programmes = await loadProgrammes(choice.kind, choice.ref, id);
      if (programmes.length === 0) {
        toast.error(`${choice.name} has nothing in your library to play.`);
        return;
      }
      const total = programmes.reduce((sum, p) => sum + p.seconds, 0);
      onMade({
        id,
        name: choice.name,
        kind: choice.kind,
        ref: choice.ref,
        // Starts part-way through its loop, so it is already on when first opened.
        anchor: epoch() - Math.floor(Math.random() * total),
        programmes,
        checkedAt: epoch(),
      });
    } catch {
      toast.error(`Couldn't make ${choice.name}. Try again.`);
    } finally {
      setBusy(null);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Add channel</DialogTitle>
          <DialogDescription>What should it play?</DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap gap-2">
          {SOURCES.map((option) => (
            <Button
              key={option.kind}
              type="button"
              size="sm"
              variant={option.kind === source.kind ? "default" : "outline"}
              aria-pressed={option.kind === source.kind}
              onClick={() => {
                setSource(option);
                setFound(null);
                setText("");
              }}
            >
              {option.label}
            </Button>
          ))}
        </div>
        {source.kind !== "collection" && (
          <form
            className="flex gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void search();
            }}
          >
            <Input
              value={text}
              onChange={(event) => setText(event.target.value)}
              placeholder={source.placeholder}
              aria-label={source.label}
              autoFocus
            />
            <Button type="submit" variant="outline" disabled={!text.trim() || busy !== null}>
              Search
            </Button>
          </form>
        )}
        <div className="max-h-72 overflow-y-auto rounded-md border" aria-live="polite">
          {busy || (source.kind === "collection" && collectionsLoading) ? (
            <p className="text-muted-foreground flex items-center justify-center gap-2 py-10 text-sm">
              <Loader2 className="h-4 w-4 animate-spin" /> {busy ?? "Loading…"}
            </p>
          ) : choices === null ? (
            <p className="text-muted-foreground py-10 text-center text-sm">Search to find one.</p>
          ) : choices.length === 0 ? (
            <p className="text-muted-foreground px-4 py-10 text-center text-sm">
              {source.kind === "collection"
                ? "You have no folders yet. Use Add to Folder on any title to make one."
                : "Nothing found."}
            </p>
          ) : (
            <ul className="divide-border divide-y">
              {choices.map((choice) => (
                <li key={`${choice.kind}-${choice.ref}`}>
                  <button
                    type="button"
                    className="hover:bg-muted/50 w-full px-3 py-2.5 text-left text-sm"
                    onClick={() => void make(choice)}
                  >
                    {choice.label}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function EditChannelDialog({
  channel,
  onClose,
  onRename,
  onRemove,
}: {
  channel: Channel;
  onClose: () => void;
  onRename: (name: string) => void;
  onRemove: () => void;
}) {
  const [name, setName] = useState(channel.name);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{channel.name}</DialogTitle>
          <DialogDescription>Rename or remove this channel.</DialogDescription>
        </DialogHeader>
        <Input
          value={name}
          onChange={(event) => setName(event.target.value)}
          aria-label="Channel name"
          maxLength={60}
        />
        <DialogFooter>
          <Button variant="outline" onClick={onRemove}>
            <Trash2 className="h-4 w-4" /> Remove
          </Button>
          <Button disabled={!name.trim()} onClick={() => onRename(name.trim())}>
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
