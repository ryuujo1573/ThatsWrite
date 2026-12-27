import { getLocale, subscribeLocale } from "@thatswrite/core";
import { useSyncExternalStore } from "react";

// A host can replace the message catalog without changing the language.
let revision = 0;
const listeners = new Set<() => void>();
let unsubscribe: (() => void) | undefined;

function subscribe(listener: () => void) {
  listeners.add(listener);
  unsubscribe ??= subscribeLocale(() => {
    revision++;
    for (const notify of listeners) notify();
  });
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      unsubscribe?.();
      unsubscribe = undefined;
    }
  };
}

function snapshot() {
  return getLocale() + ":" + revision;
}

export function useLocale() {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
