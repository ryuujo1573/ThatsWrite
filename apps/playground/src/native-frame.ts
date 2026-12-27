import { useLayoutEffect } from "react";
import { flushSync } from "react-dom";

let interrupt: (() => void) | undefined;

/** The caller should toggle with a functional state update. A skipped transition
 * can still invoke its DOM update callback after the next click. */
export function revealTheme(trigger: HTMLElement, change: () => void): void {
  interrupt?.();
  if (
    typeof document.startViewTransition !== "function" ||
    document.hidden ||
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ||
    typeof window.CSS?.registerProperty !== "function" ||
    !window.CSS.supports?.("mask-image", "radial-gradient(circle, currentColor, transparent)")
  ) {
    flushSync(change);
    return;
  }

  const { left, top, width, height } = trigger.getBoundingClientRect();
  const x = left + width / 2;
  const y = top + height / 2;
  const radius = Math.ceil(Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y)));
  const root = document.documentElement;
  root.style.setProperty("--pg-reveal-x", x + "px");
  root.style.setProperty("--pg-reveal-y", y + "px");
  root.style.setProperty("--pg-reveal-end", radius + "px");
  root.classList.add("pg-revealing");

  let applied = false;
  const commit = () => {
    if (applied) return;
    applied = true;
    flushSync(change);
  };
  const clean = () => {
    if (interrupt !== stop) return;
    interrupt = undefined;
    root.classList.remove("pg-revealing");
    for (const prop of ["x", "y", "end"]) root.style.removeProperty("--pg-reveal-" + prop);
  };
  let transition: ViewTransition | undefined;
  const stop = () => {
    transition?.skipTransition();
    clean();
    commit();
  };
  interrupt = stop;
  try {
    transition = document.startViewTransition(commit);
  } catch {
    stop();
    return;
  }
  // Skipping rejects ready, but finished still waits for the DOM update.
  void transition.ready.catch(() => {});
  void transition.finished.then(clean, clean);
}

interface WindowControls extends EventTarget {
  readonly visible: boolean;
  getTitlebarAreaRect(): DOMRect;
}

export function useNativeFrame(theme: "light" | "dark"): void {
  // Restore the host only on unmount. Reverting the browser tint between two
  // theme updates can briefly expose the initial chrome color.
  useLayoutEffect(() => {
    const root = document.documentElement;
    const originalTheme = root.dataset.theme;
    const dark = root.classList.contains("dark");
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    const originalColor = meta?.content;
    return () => {
      if (originalTheme === undefined) delete root.dataset.theme;
      else root.dataset.theme = originalTheme;
      root.classList.toggle("dark", dark);
      if (meta && originalColor !== undefined) meta.content = originalColor;
    };
  }, []);

  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.classList.toggle("dark", theme === "dark");
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    const surface = getComputedStyle(root).getPropertyValue("--tw-surface-elevated").trim();
    if (meta && surface) meta.content = surface;
  }, [theme]);

  useLayoutEffect(() => {
    const overlay = (navigator as Navigator & { windowControlsOverlay?: WindowControls })
      .windowControlsOverlay;
    if (!overlay) return;
    const root = document.documentElement;
    const measure = () => {
      if (!overlay.visible) {
        delete root.dataset.pgFrame;
        return;
      }
      // The physical area already excludes controls on either side, even in RTL.
      const { width, height } = overlay.getTitlebarAreaRect();
      root.dataset.pgFrame =
        width >= 840 ? "inline" : width >= 200 && height >= 28 ? "stacked" : "compact";
    };
    measure();
    overlay.addEventListener("geometrychange", measure);
    return () => {
      overlay.removeEventListener("geometrychange", measure);
      delete root.dataset.pgFrame;
    };
  }, []);
}
