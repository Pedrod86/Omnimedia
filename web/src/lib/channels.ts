/**
 * My Channels: always-on channels made from the viewer's own library.
 *
 * A channel is a loop of programmes that has been running since `anchor`, so
 * what is on now follows from the clock alone and nothing has to keep running.
 * The same rules as the OmniPlay apps' LocalChannel. Kept in this browser, per
 * profile.
 */
import { useSyncExternalStore } from "react";

export interface ChannelProgramme {
  contentId: string;
  title: string;
  /** How long the guide gives it. */
  seconds: number;
  seriesTitle?: string;
  season?: number;
  episode?: number;
  overview?: string;
}

export type ChannelKind = "collection" | "series" | "studio" | "network" | "person";

export interface Channel {
  id: string;
  name: string;
  kind: ChannelKind;
  /** The collection, series or person id, or the studio's name. */
  ref: string;
  /** Epoch seconds. */
  anchor: number;
  programmes: ChannelProgramme[];
  checkedAt: number;
}

export interface Airing {
  index: number;
  programme: ChannelProgramme;
  start: number;
  stop: number;
}

export const MAX_CHANNELS = 10;
const MAX_PROGRAMMES = 400;

export function programmeLabel(p: ChannelProgramme): string {
  if (!p.seriesTitle) return p.title;
  return `${p.seriesTitle} · S${p.season ?? 0} E${p.episode ?? 0}${p.title ? ` · ${p.title}` : ""}`;
}

/** Everything on air at some point from `from` until `to`, in epoch seconds. */
export function airings(channel: Channel, from: number, to: number): Airing[] {
  const total = channel.programmes.reduce((sum, p) => sum + p.seconds, 0);
  if (total <= 0 || to <= from) return [];
  const into = (((from - channel.anchor) % total) + total) % total;
  let start = from - into;
  const out: Airing[] = [];
  while (start < to) {
    channel.programmes.forEach((programme, index) => {
      const stop = start + programme.seconds;
      if (stop > from && start < to) out.push({ index, programme, start, stop });
      start = stop;
    });
  }
  return out;
}

export function airingAt(channel: Channel, time: number): Airing | undefined {
  return airings(channel, time, time + 1)[0];
}

/** `channel` with fresh programmes; what is on now stays on at the same point. */
export function refreshed(channel: Channel, fresh: ChannelProgramme[], now: number): Channel {
  const ids = (list: ChannelProgramme[]) =>
    list
      .map((p) => p.contentId)
      .sort()
      .join("\n");
  if (fresh.length === 0 || ids(fresh) === ids(channel.programmes)) {
    return { ...channel, checkedAt: now };
  }
  const on = airingAt(channel, now);
  const index = fresh.findIndex((p) => p.contentId === on?.programme.contentId);
  const anchor =
    on && index >= 0
      ? on.start - fresh.slice(0, index).reduce((sum, p) => sum + p.seconds, 0)
      : now;
  return { ...channel, programmes: fresh, anchor, checkedAt: now };
}

/** A small seeded generator, so a channel keeps its running order. */
function seeded(seed: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  return () => {
    h = (h + 0x6d2b79f5) | 0;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * One running order out of `sources`: each movie on its own, each series as
 * its episodes. They are mixed at random, but every series keeps its episodes
 * in order; a lone series just plays through.
 */
export function arrange(sources: ChannelProgramme[][], seed: string): ChannelProgramme[] {
  if (sources.length === 0) return [];
  const random = seeded(seed);
  const share = Math.max(10, Math.floor(MAX_PROGRAMMES / sources.length));
  const parts =
    sources.length === 1
      ? sources
      : sources.map((source) => {
          if (source.length <= share) return source;
          // A long series gives a stretch of episodes, not always its first ones.
          const from = Math.floor(random() * (source.length - share + 1));
          return source.slice(from, from + share);
        });
  const turns = parts.flatMap((part, i) => part.map(() => i));
  if (parts.length > 1) {
    for (let i = turns.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [turns[i], turns[j]] = [turns[j]!, turns[i]!];
    }
  }
  const next = parts.map(() => 0);
  const seen = new Set<string>();
  return turns
    .map((i) => parts[i]![next[i]!++]!)
    .filter((p) => !seen.has(p.contentId) && seen.add(p.contentId))
    .slice(0, MAX_PROGRAMMES);
}

// ── What the player is told ──────────────────────────────────

/** Names a place in a channel for the player: "<channel id>:<programme index>". */
export function channelPlace(channel: Channel, index: number): string {
  return `${channel.id}:${index}`;
}

/** The programme after `place`, or null when the channel is gone. */
export function nextOnChannel(
  channels: Channel[],
  place: string,
): { contentId: string; place: string } | null {
  const cut = place.lastIndexOf(":");
  const channel = channels.find((c) => c.id === place.slice(0, cut));
  const index = Number(place.slice(cut + 1));
  if (!channel || channel.programmes.length === 0 || !Number.isInteger(index)) return null;
  const next = (index + 1) % channel.programmes.length;
  return { contentId: channel.programmes[next]!.contentId, place: channelPlace(channel, next) };
}

// ── Saved per profile in this browser ────────────────────────

export interface ChannelStore {
  enabled: boolean;
  channels: Channel[];
}

const EMPTY: ChannelStore = { enabled: false, channels: [] };
const cache = new Map<string, ChannelStore>();
const listeners = new Set<() => void>();
const keyFor = (profileId: string) => `omnimedia.channels.${profileId}`;

export function readChannels(profileId: string | null | undefined): ChannelStore {
  if (!profileId) return EMPTY;
  const cached = cache.get(profileId);
  if (cached) return cached;
  let store = EMPTY;
  try {
    const raw = window.localStorage.getItem(keyFor(profileId));
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<ChannelStore>;
      store = {
        enabled: parsed.enabled === true,
        channels: Array.isArray(parsed.channels) ? parsed.channels : [],
      };
    }
  } catch {
    // Unreadable or blocked storage: start with none.
  }
  cache.set(profileId, store);
  return store;
}

/** Returns false when the browser would not keep them past this visit. */
export function writeChannels(profileId: string, store: ChannelStore): boolean {
  cache.set(profileId, store);
  listeners.forEach((listener) => listener());
  try {
    window.localStorage.setItem(keyFor(profileId), JSON.stringify(store));
    return true;
  } catch {
    return false;
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useChannels(profileId: string | null | undefined): ChannelStore {
  const read = () => readChannels(profileId);
  return useSyncExternalStore(subscribe, read, read);
}
