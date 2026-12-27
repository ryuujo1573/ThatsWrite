import { useEffect, useMemo, useRef, useState } from "react";
import type { ThatsWritePlugin } from "@thatswrite/core";
import {
  DOWNLOAD_THRESHOLD,
  loadPluginStorage,
  installedPackages,
  installPackage,
  removePackage,
  type PluginStorage,
} from "./plugin-storage.js";

export interface PluginEntry {
  plugin: ThatsWritePlugin;
  download?: boolean;
  optIn?: boolean;
}

const preferenceKey = "thatswrite:plugins:v1";
const channelName = "thatswrite:plugin-files:v1";

function readPreferences(fallback: string[]): string[] {
  try {
    const saved = JSON.parse(localStorage.getItem(preferenceKey) ?? "null");
    if (Array.isArray(saved) && saved.every((id) => typeof id === "string")) return saved;
  } catch {
    // Private windows can still use the editor and in-memory settings.
  }
  return fallback;
}

export function usePluginLibrary(entries: readonly PluginEntry[], startup: PluginStorage) {
  const [initial, setStorage] = useState(startup);
  // Apply the size policy even if a future package omits its explicit flag.
  // Explicit entries stay gated while the catalog is unavailable.
  const downloads = useMemo(
    () =>
      new Set([
        ...entries.filter((entry) => entry.download).map((entry) => entry.plugin.name),
        ...initial.packages
          .filter((item) => item.bytes > DOWNLOAD_THRESHOLD)
          .map((item) => item.id),
      ]),
    [entries, initial.packages],
  );
  const defaults = useMemo(
    () =>
      entries
        .filter((entry) => !downloads.has(entry.plugin.name) && !entry.optIn)
        .map((entry) => entry.plugin.name),
    [entries, downloads],
  );
  const [wanted, setWanted] = useState(() => readPreferences(defaults));
  const latest = useRef(wanted);
  const [installed, setInstalled] = useState(initial.installed);
  const [busy, setBusy] = useState<string>();
  const [problem, setProblem] = useState<"download" | "remove" | "settings" | "storage">();
  const busyRef = useRef(false);
  const revision = useRef(0);
  const refreshAfterWrite = useRef<(() => void) | null>(null);
  const channel = useRef<BroadcastChannel | null>(null);
  const packages = useMemo(
    () => new Map(initial.packages.map((item) => [item.id, item])),
    [initial.packages],
  );

  const plugins = useMemo(
    () =>
      entries
        .filter(
          ({ plugin }) =>
            wanted.includes(plugin.name) &&
            (!downloads.has(plugin.name) || installed.includes(plugin.name)),
        )
        .map(({ plugin }) => plugin),
    [entries, installed, wanted, downloads],
  );

  function choose(names: string[]) {
    latest.current = names;
    setWanted(names);
    try {
      localStorage.setItem(preferenceKey, JSON.stringify(names));
    } catch {
      setProblem("settings");
    }
  }

  function toggle(id: string) {
    const enabled = wanted.includes(id);
    choose(enabled ? wanted.filter((name) => name !== id) : [...wanted, id]);
  }

  useEffect(() => {
    if (initial.development || initial.unavailable) return;
    let live = true;
    const refresh = () => {
      if (busyRef.current) {
        refreshAfterWrite.current = refresh;
        return;
      }
      const check = ++revision.current;
      void installedPackages(initial.packages)
        .then((result) => {
          if (live && check === revision.current) {
            setInstalled((prev) =>
              prev.length === result.length && prev.every((id) => result.includes(id))
                ? prev
                : result,
            );
          }
        })
        .catch(() => {
          if (live && check === revision.current) setProblem("storage");
        });
    };
    const visible = () => {
      if (!document.hidden) refresh();
    };
    const preferences = (event: StorageEvent) => {
      if (event.key !== preferenceKey && event.key !== null) return;
      latest.current = readPreferences(defaults);
      setWanted(latest.current);
    };
    if (typeof BroadcastChannel !== "undefined") {
      try {
        channel.current = new BroadcastChannel(channelName);
        channel.current.onmessage = refresh;
      } catch {
        // Some embedded contexts only permit refreshing on visibilitychange.
      }
    }
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("storage", preferences);
    return () => {
      live = false;
      refreshAfterWrite.current = null;
      channel.current?.close();
      channel.current = null;
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("storage", preferences);
    };
  }, [initial, defaults]);

  async function retryStorage() {
    if (busyRef.current) return;
    busyRef.current = true;
    revision.current++;
    setBusy("catalog");
    try {
      const next = await loadPluginStorage();
      if (next.unavailable) {
        setProblem("storage");
        return;
      }
      setStorage(next);
      setInstalled(next.installed);
      setProblem(undefined);
    } finally {
      busyRef.current = false;
      setBusy(undefined);
    }
  }

  async function change(ids: string[], action: "install" | "all" | "remove") {
    if (busyRef.current || !ids.length) return;
    busyRef.current = true;
    revision.current++;
    setProblem(undefined);
    const removing = action === "remove";
    let failed = false;
    try {
      for (const id of ids) {
        setBusy(id);
        try {
          if (!initial.development) {
            const item = packages.get(id);
            if (!item) throw new Error("Package missing");
            if (removing) await removePackage(item);
            else await installPackage(item);
          }
          setInstalled((prev) =>
            removing ? prev.filter((i) => i !== id) : [...new Set([...prev, id])],
          );
          // Installing the whole catalog is for offline use. It must not
          // override preferences or enable diagnostics behind the user's back.
          if (removing) choose(latest.current.filter((name) => name !== id));
          if (action === "install" && !latest.current.includes(id)) choose([...latest.current, id]);
          if (channel.current) {
            try {
              channel.current.postMessage(id);
            } catch {
              // Storage already committed. Other windows recheck on focus.
            }
          }
        } catch {
          failed = true;
        }
      }
      if (failed) setProblem(removing ? "remove" : "download");
    } finally {
      busyRef.current = false;
      setBusy(undefined);
      refreshAfterWrite.current?.();
      refreshAfterWrite.current = null;
    }
  }

  const missing = entries
    .filter(({ plugin }) => downloads.has(plugin.name) && !installed.includes(plugin.name))
    .map(({ plugin }) => plugin.name);
  return {
    plugins,
    installed,
    busy,
    problem,
    packages,
    downloads,
    missing,
    unavailable: !!initial.unavailable,
    retryStorage,
    toggle,
    clear: () => choose([]),
    reset: () => choose(defaults),
    install: (id: string) => change([id], "install"),
    installAll: () => change(missing, "all"),
    remove: (id: string) => change([id], "remove"),
  };
}
