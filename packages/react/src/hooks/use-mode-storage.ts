import { EDITOR_MODES, type EditorMode } from "@thatswrite/core";
import { useCallback, useEffect, useState } from "react";

export const DEFAULT_MODE_STORAGE_KEY = "thatswrite:editor-mode";

const MODE_SYNC_EVENT = "thatswrite:mode-sync";

interface ModeSyncDetail {
  key: string;
  mode: EditorMode;
}

function isValidMode(value: string | null): value is EditorMode {
  return value !== null && (EDITOR_MODES as readonly string[]).includes(value);
}

function readStoredMode(storageKey: string, fallback: EditorMode): EditorMode {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(storageKey);
    return isValidMode(raw) ? raw : fallback;
  } catch {
    return fallback;
  }
}

function writeStoredMode(storageKey: string, mode: EditorMode): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(storageKey, mode);
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

export interface UseModeStorageOptions {
  storageKey?: string;
  defaultMode?: EditorMode;
  controlledMode?: EditorMode;
  onModeChange?: (mode: EditorMode) => void;
}

/**
 * Persists the active ThatsWrite editor mode (`pure` | `live` | `source`) in `localStorage`
 * and synchronizes changes across all editor instances in the same page and across tabs.
 */
export function useModeStorage(
  options: UseModeStorageOptions = {},
): [EditorMode, (mode: EditorMode) => void] {
  const {
    storageKey = DEFAULT_MODE_STORAGE_KEY,
    defaultMode = "pure",
    controlledMode,
    onModeChange,
  } = options;

  // Render the same initial mode on the server and the hydrating client.
  const [uncontrolledMode, setUncontrolledMode] = useState<EditorMode>(defaultMode);

  // Re-read if storageKey changes
  useEffect(() => {
    if (controlledMode !== undefined) return;
    setUncontrolledMode(readStoredMode(storageKey, defaultMode));
  }, [storageKey, defaultMode, controlledMode]);

  // Listen to cross-tab `storage` events and same-page custom sync events
  useEffect(() => {
    if (typeof window === "undefined") return;

    const handleStorage = (event: StorageEvent) => {
      if (event.key !== storageKey) return;
      if (!isValidMode(event.newValue)) return;
      const next = event.newValue;
      if (controlledMode === undefined) {
        setUncontrolledMode(next);
      }
      onModeChange?.(next);
    };

    const handleSamePageSync = (event: Event) => {
      const detail = (event as CustomEvent<ModeSyncDetail>).detail;
      if (!detail || detail.key !== storageKey) return;
      if (!isValidMode(detail.mode)) return;
      if (controlledMode === undefined) {
        setUncontrolledMode(detail.mode);
      }
    };

    window.addEventListener("storage", handleStorage);
    window.addEventListener(MODE_SYNC_EVENT, handleSamePageSync);
    return () => {
      window.removeEventListener("storage", handleStorage);
      window.removeEventListener(MODE_SYNC_EVENT, handleSamePageSync);
    };
  }, [storageKey, controlledMode, onModeChange]);

  const setMode = useCallback(
    (nextMode: EditorMode) => {
      if (!isValidMode(nextMode)) return;
      if (controlledMode !== undefined) {
        onModeChange?.(nextMode);
        return;
      }
      setUncontrolledMode(nextMode);
      writeStoredMode(storageKey, nextMode);
      if (typeof window !== "undefined") {
        window.dispatchEvent(
          new CustomEvent<ModeSyncDetail>(MODE_SYNC_EVENT, {
            detail: { key: storageKey, mode: nextMode },
          }),
        );
      }
      onModeChange?.(nextMode);
    },
    [storageKey, controlledMode, onModeChange],
  );

  return [controlledMode ?? uncontrolledMode, setMode];
}
