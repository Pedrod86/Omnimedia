import { useSyncExternalStore } from "react";

/** Whether this browser's player shows the time. Kept on the device. */
const KEY = "player-clock";
const listeners = new Set<() => void>();
let fallback = false;

export function playerClockEnabled(): boolean {
  try {
    return localStorage.getItem(KEY) === "on";
  } catch {
    return fallback;
  }
}

export function setPlayerClockEnabled(on: boolean): void {
  fallback = on;
  try {
    localStorage.setItem(KEY, on ? "on" : "off");
  } catch {
    // Storage is unavailable; the choice lasts until the page closes.
  }
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

export function usePlayerClock() {
  return useSyncExternalStore(subscribe, playerClockEnabled, () => false);
}
