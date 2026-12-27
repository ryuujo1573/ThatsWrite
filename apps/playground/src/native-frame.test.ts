import { readFileSync } from "node:fs";
import { act, createElement, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { revealTheme, useNativeFrame } from "./native-frame.js";

const html = document.documentElement;

function override(object: object, key: string, value: unknown) {
  const previous = Object.getOwnPropertyDescriptor(object, key);
  Object.defineProperty(object, key, { configurable: true, value });
  return () => {
    if (previous) Object.defineProperty(object, key, previous);
    else Reflect.deleteProperty(object, key);
  };
}

function mockTransition() {
  let update!: () => void;
  let finish!: () => void;
  let reject!: (error: Error) => void;
  const finished = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const ready = new Promise<void>((_, fail) => {
    reject = fail;
  });
  const skipTransition = vi.fn(() => reject(new Error("Skipped")));
  const start = vi.fn((callback: () => void) => {
    update = callback;
    return { finished, ready, skipTransition };
  });
  return { start, skipTransition, update: () => update(), finish: () => finish() };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("theme reveal", () => {
  function support() {
    vi.stubGlobal("CSS", { registerProperty: vi.fn(), supports: () => true });
    vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  }

  it("uses the button center and farthest viewport corner, leaving focus and selection alone", async () => {
    support();
    const transition = mockTransition();
    const restore = override(document, "startViewTransition", transition.start);
    const trigger = document.createElement("button");
    trigger.getBoundingClientRect = () => new DOMRect(innerWidth - 48, 12, 32, 40);
    const field = document.body.appendChild(document.createElement("textarea"));
    field.value = "Markdown";
    field.focus();
    field.setSelectionRange(2, 6, "backward");
    field.scrollTop = 40;
    try {
      const change = vi.fn();
      revealTheme(trigger, change);
      expect(change).not.toHaveBeenCalled();
      expect(html.style.getPropertyValue("--pg-reveal-x")).toBe(innerWidth - 32 + "px");
      expect(html.style.getPropertyValue("--pg-reveal-y")).toBe("32px");
      expect(html.style.getPropertyValue("--pg-reveal-end")).toBe(
        Math.ceil(Math.hypot(innerWidth - 32, innerHeight - 32)) + "px",
      );
      transition.update();
      expect(change).toHaveBeenCalledTimes(1);
      transition.finish();
      await Promise.resolve();
      expect(html.style.getPropertyValue("--pg-reveal-x")).toBe("");
      expect(html.classList.contains("pg-revealing")).toBe(false);
      expect(document.activeElement).toBe(field);
      expect([
        field.selectionStart,
        field.selectionEnd,
        field.selectionDirection,
        field.scrollTop,
      ]).toEqual([2, 6, "backward", 40]);
    } finally {
      field.remove();
      restore();
    }
  });

  it("commits pending toggles in order and ignores a skipped snapshot's late callback and cleanup", async () => {
    support();
    const first = mockTransition();
    const second = mockTransition();
    const restore = override(document, "startViewTransition", first.start);
    const trigger = document.createElement("button");
    const order: number[] = [];
    try {
      revealTheme(trigger, () => order.push(1));
      override(document, "startViewTransition", second.start);
      revealTheme(trigger, () => order.push(2));
      expect(first.skipTransition).toHaveBeenCalledOnce();
      expect(order).toEqual([1]);
      second.update();
      first.update();
      first.finish();
      await Promise.resolve();
      expect(html.classList.contains("pg-revealing")).toBe(true);
      second.finish();
      await Promise.resolve();
      expect(order).toEqual([1, 2]);
      expect(html.classList.contains("pg-revealing")).toBe(false);
    } finally {
      restore();
    }
  });

  it.each(["missing API", "missing mask", "reduced motion", "hidden", "throws"])(
    "applies the theme synchronously without leaving a mask for %s",
    (reason) => {
      support();
      const start = vi.fn(() => {
        throw new Error("Capture unavailable");
      });
      const restore = override(
        document,
        "startViewTransition",
        reason === "missing API" ? undefined : start,
      );
      if (reason === "missing mask")
        vi.stubGlobal("CSS", { registerProperty: vi.fn(), supports: () => false });
      if (reason === "reduced motion")
        vi.stubGlobal("matchMedia", (query: string) => ({
          matches: query === "(prefers-reduced-motion: reduce)",
        }));
      if (reason === "hidden") vi.spyOn(document, "hidden", "get").mockReturnValue(true);
      try {
        const change = vi.fn();
        revealTheme(document.createElement("button"), change);
        expect(start).toHaveBeenCalledTimes(reason === "throws" ? 1 : 0);
        expect(change).toHaveBeenCalledOnce();
        expect(html.classList.contains("pg-revealing")).toBe(false);
        expect(html.style.getPropertyValue("--pg-reveal-end")).toBe("");
      } finally {
        restore();
      }
    },
  );
});

it("follows the usable title bar, restores standalone mode and disconnects on unmount", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const overlay = Object.assign(new EventTarget(), {
    visible: true,
    getTitlebarAreaRect: vi.fn(() => new DOMRect(100, 0, 960, 32)),
  });
  const restore = override(navigator, "windowControlsOverlay", overlay);
  const meta = document.head.appendChild(document.createElement("meta"));
  meta.name = "theme-color";
  meta.content = "initial";
  const root = createRoot(document.createElement("div"));
  function Frame({ theme }: { theme: "light" | "dark" }) {
    useNativeFrame(theme);
    return null;
  }
  const render = (theme: "light" | "dark") =>
    act(() => root.render(createElement(StrictMode, null, createElement(Frame, { theme }))));
  try {
    html.style.setProperty("--tw-surface-elevated", "Canvas");
    render("dark");
    expect(meta.content).toBe("Canvas");
    expect(html.dataset.theme).toBe("dark");
    expect(html.classList.contains("dark")).toBe(true);
    expect(html.dataset.pgFrame).toBe("inline");
    overlay.getTitlebarAreaRect.mockReturnValue(new DOMRect(0, 0, 580, 32));
    overlay.dispatchEvent(new Event("geometrychange"));
    expect(html.dataset.pgFrame).toBe("stacked");
    overlay.getTitlebarAreaRect.mockReturnValue(new DOMRect(80, 0, 120, 32));
    overlay.dispatchEvent(new Event("geometrychange"));
    expect(html.dataset.pgFrame).toBe("compact");
    overlay.visible = false;
    overlay.dispatchEvent(new Event("geometrychange"));
    expect(html.dataset.pgFrame).toBeUndefined();
    render("light");
    expect(html.classList.contains("dark")).toBe(false);
  } finally {
    act(() => root.unmount());
    restore();
    html.style.removeProperty("--tw-surface-elevated");
    delete html.dataset.theme;
    html.classList.remove("dark");
    meta.remove();
  }
  expect(meta.content).toBe("initial");
  overlay.visible = true;
  overlay.dispatchEvent(new Event("geometrychange"));
  expect(html.dataset.pgFrame).toBeUndefined();
});

it("retains file and protocol launches and declares four localized, in-scope shortcuts", () => {
  const manifest = JSON.parse(
    readFileSync(import.meta.dirname + "/../public/manifest.webmanifest", "utf8"),
  );
  expect(manifest.display_override).toEqual(["window-controls-overlay", "standalone"]);
  expect(manifest.display).toBe("standalone");
  expect(manifest.launch_handler.client_mode).toBe("navigate-new");
  expect(manifest.protocol_handlers).toContainEqual({
    protocol: "web+thatswrite",
    url: "/#protocol=%s",
  });
  expect(manifest.file_handlers[0].accept["text/markdown"]).toEqual([
    ".md",
    ".markdown",
    ".mdown",
    ".mkd",
  ]);
  expect(manifest.shortcuts.map(({ url }: { url: string }) => url)).toEqual([
    "/?doc=blank",
    "/#open",
    "/?doc=blank&library=recent",
    "/?doc=blank&library=drafts",
  ]);
  for (const item of manifest.shortcuts) {
    expect(item.name).toMatch(/\p{Script=Han}/u);
    expect(item.name_localized.ar).toMatchObject({ dir: "rtl", value: expect.any(String) });
    for (const locale of ["en", "zh-TW", "es", "it", "fr", "ja", "ko", "km", "zh-x-dave"]) {
      expect(item.name_localized[locale]).toMatch(/\S/);
    }
  }
});
