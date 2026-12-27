import { useEffect, useState, useSyncExternalStore } from "react";
import { useMedia } from "./viewport.js";

interface InstallEvent extends Event {
  prompt(): Promise<unknown>;
  readonly userChoice?: Promise<unknown>;
}

// Chrome can make an offer while the language, drafts and plugin catalog are
// still loading. Start watching before bootstrap and keep the native UI intact.
export function observeInstallation() {
  let current: InstallEvent | "installed" | undefined;
  const listeners = new Set<() => void>();

  function update(value: typeof current) {
    current = value;
    for (const listener of listeners) listener();
  }

  function onOffer(event: Event) {
    const offer = event as InstallEvent;
    if (current === "installed" || typeof offer.prompt !== "function") return;
    update(offer);
    // An earlier choice can settle after the browser has issued a new offer.
    const clear = () => {
      if (current === offer) update(undefined);
    };
    void offer.userChoice?.then(clear, clear);
  }

  const complete = () => update("installed");
  window.addEventListener("beforeinstallprompt", onOffer, { passive: true });
  window.addEventListener("appinstalled", complete);
  return {
    getSnapshot: () => current,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async prompt(offer: InstallEvent) {
      if (current !== offer) return;
      update(undefined);
      await offer.prompt();
    },
    dispose() {
      window.removeEventListener("beforeinstallprompt", onOffer);
      window.removeEventListener("appinstalled", complete);
      current = undefined;
      listeners.clear();
    },
  };
}

export type Installation = ReturnType<typeof observeInstallation>;
export type Pwa = ReturnType<typeof usePwa>;

export function usePwa(installation: Installation) {
  const standalone = useMedia(
    "(display-mode: standalone), (display-mode: window-controls-overlay)",
  );
  const status = useSyncExternalStore(installation.subscribe, installation.getSnapshot);
  const [offline, setOffline] = useState(false);

  useEffect(() => {
    if (import.meta.env.PROD && "serviceWorker" in navigator) {
      void navigator.serviceWorker
        .register("/sw.js", { updateViaCache: "none" })
        .then(() => navigator.serviceWorker.ready)
        .then(() => setOffline(true))
        .catch(() => setOffline(false));
    }
  }, []);

  const android = /\bAndroid\b/i.test(navigator.userAgent);
  const installed = status === "installed" || standalone;
  return {
    installed,
    android,
    // Firefox for Android supports installation via its own menu, without
    // beforeinstallprompt. Never infer Firefox merely from a missing event.
    firefoxGuide:
      !installed &&
      !status &&
      android &&
      /\bFirefox\//i.test(navigator.userAgent) &&
      window.isSecureContext &&
      window.top === window,
    offline,
    install: !installed && status ? () => installation.prompt(status) : undefined,
  };
}
