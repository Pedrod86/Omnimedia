/**
 * Titles the active profile never wants suggested ("Not interested").
 *
 * They live in a hand-picked collection called {@link NOT_INTERESTED_FOLDER},
 * the same one the OmniPlay apps use, so hiding a title in one place hides it
 * everywhere. This store holds the ids for the many cards on a page; the
 * NotInterestedSync component loads them and carries out changes.
 */
import { useSyncExternalStore } from "react";

export const NOT_INTERESTED_FOLDER = "Not interested";

type Change = (contentId: string, title: string, hidden: boolean) => void;

let ids: ReadonlySet<string> = new Set();
let change: Change | null = null;
/** Asked for before NotInterestedSync had loaded; carried out when it has. */
let waiting: Parameters<Change>[] = [];
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function setHiddenTitles(next: ReadonlySet<string>) {
  if (next.size === ids.size && [...next].every((id) => ids.has(id))) return;
  ids = next;
  listeners.forEach((listener) => listener());
}

export function getHiddenTitles(): ReadonlySet<string> {
  return ids;
}

export function useHiddenTitles(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, getHiddenTitles, getHiddenTitles);
}

/** Set by NotInterestedSync while it is mounted. */
export function setHiddenTitleHandler(handler: Change | null) {
  change = handler;
  if (!handler) return;
  const due = waiting;
  waiting = [];
  due.forEach((args) => handler(...args));
}

export function changeHiddenTitle(contentId: string, title: string, hidden: boolean) {
  if (change) change(contentId, title, hidden);
  else waiting.push([contentId, title, hidden]);
}

const savedKey = (profileId: string) => `omnimedia.notInterested.${profileId}`;

/** The profile's last known list, so a hidden title doesn't flash up while the page opens. */
export function readSavedHiddenTitles(profileId: string): string[] {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(savedKey(profileId)) ?? "[]");
    return Array.isArray(saved) ? saved.filter((id) => typeof id === "string") : [];
  } catch {
    return [];
  }
}

export function saveHiddenTitles(profileId: string) {
  try {
    window.localStorage.setItem(savedKey(profileId), JSON.stringify([...ids]));
  } catch {
    // Only a head start for the next visit.
  }
}

/** `items` without hidden titles or a hidden series' episodes. */
export function withoutHidden<T extends { content_id: string; series_id?: string }>(
  items: T[],
  hidden: ReadonlySet<string>,
): T[] {
  if (hidden.size === 0) return items;
  const kept = items.filter(
    (item) => !hidden.has(item.content_id) && !(item.series_id && hidden.has(item.series_id)),
  );
  return kept.length === items.length ? items : kept;
}
