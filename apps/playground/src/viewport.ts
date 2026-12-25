import { useEffect, useRef, useState } from "react";

export function useMedia(query: string) {
  const [matches, setMatches] = useState(() => window.matchMedia?.(query).matches ?? false);
  useEffect(() => {
    const media = window.matchMedia?.(query);
    if (!media) return;
    const update = () => setMatches(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [query]);
  return matches;
}

// Some keyboards shrink only the visual viewport. Never resize the page for
// pinch zoom, and never subtract the keyboard height twice.
export function useWritingViewport() {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = root.current;
    const viewport = window.visualViewport;
    if (!node || !viewport) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      if (Math.abs(viewport.scale - 1) > 0.01 || viewport.height <= 0) {
        node.style.removeProperty("--pg-visible-height");
        return;
      }
      node.style.setProperty("--pg-visible-height", `${Math.round(viewport.height)}px`);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    measure();
    viewport.addEventListener("resize", schedule);
    return () => {
      viewport.removeEventListener("resize", schedule);
      cancelAnimationFrame(frame);
    };
  }, []);
  return root;
}
