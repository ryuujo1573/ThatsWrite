import { useEffect, useState } from "react";
import { useMedia } from "./viewport.js";

interface InstallEvent extends Event {
  prompt(): Promise<unknown>;
}

export function usePwa() {
  const standalone = useMedia(
    "(display-mode: standalone), (display-mode: window-controls-overlay)",
  );
  const [installed, setInstalled] = useState(false);
  const [prompt, setPrompt] = useState<InstallEvent>();
  const [offline, setOffline] = useState(false);

  useEffect(() => {
    function offer(event: Event) {
      event.preventDefault();
      setPrompt(event as InstallEvent);
    }
    function complete() {
      setInstalled(true);
      setPrompt(undefined);
    }
    window.addEventListener("beforeinstallprompt", offer);
    window.addEventListener("appinstalled", complete);
    if (import.meta.env.PROD && "serviceWorker" in navigator) {
      void navigator.serviceWorker
        .register("/sw.js", { updateViaCache: "none" })
        .then(() => navigator.serviceWorker.ready)
        .then(() => setOffline(true))
        .catch(() => setOffline(false));
    }
    return () => {
      window.removeEventListener("beforeinstallprompt", offer);
      window.removeEventListener("appinstalled", complete);
    };
  }, []);

  return {
    installed: installed || standalone,
    offline,
    install:
      prompt &&
      (async () => {
        setPrompt(undefined);
        await prompt.prompt();
      }),
  };
}
