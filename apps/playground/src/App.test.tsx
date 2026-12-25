import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import { DUAL_SECONDARY_DOC, SAMPLE_DOCS } from "./sample-docs.js";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLElement;
let root: Root;
const originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
beforeAll(() => {
  // DOM ranges in jsdom have no dimensions. CM measures them after focus.
  if (typeof Range.prototype.getClientRects === "function") return;
  Range.prototype.getClientRects = () => document.body.getClientRects();
  return () => {
    Reflect.deleteProperty(Range.prototype, "getClientRects");
  };
});

// Test desktop docking and compact sheets at explicit widths instead of
// relying on the DOM implementation's fixed 1024px CSS viewport.
let width = 1440;
let height = 900;
const nativeMatchMedia = window.matchMedia.bind(window);
beforeEach(() => {
  width = 1440;
  height = 900;
  vi.spyOn(window, "matchMedia").mockImplementation((query) => {
    const media = nativeMatchMedia(query);
    if (!query.includes("px")) return media;
    Object.defineProperty(media, "matches", {
      get() {
        return query.split(",").some((part) => {
          const limits = [...part.matchAll(/(min|max)-(width|height):\s*(\d+)px/g)];
          return (
            limits.length > 0 &&
            limits.every(([, kind, dimension, pixels]) => {
              const size = dimension === "width" ? width : height;
              return kind === "min" ? size >= Number(pixels) : size <= Number(pixels);
            })
          );
        });
      },
    });
    return media;
  });
  localStorage.clear();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  if (originalClipboard) Object.defineProperty(navigator, "clipboard", originalClipboard);
  else Reflect.deleteProperty(navigator, "clipboard");
  host.remove();
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.classList.remove("dark");
  window.history.replaceState({}, "", "/");
});

function load(doc?: string) {
  if (doc) window.history.replaceState({}, "", "/?doc=" + doc);
  act(() =>
    root.render(
      <StrictMode>
        <App />
      </StrictMode>,
    ),
  );
}

function click(selector: string) {
  const el = host.querySelector<HTMLElement>(selector);
  expect(el, selector).toBeTruthy();
  act(() => el!.click());
}

function choose(value: string) {
  const select = host.querySelector<HTMLSelectElement>("select#sample-doc-select")!;
  act(() => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

function showLibrary() {
  if (!host.querySelector("#plugin-library")) click(".pg-plugins");
}

const content = () => host.querySelector<HTMLElement>(".pg-primary .cm-content")!;
const raw = () => host.querySelector(".playground-ssot-pre")?.textContent;
const toggleRaw = () => click(".pg-status button[aria-expanded]");
const main = SAMPLE_DOCS[0]!.content;

function chooseDual() {
  const select = host.querySelector<HTMLSelectElement>(".pg-layout-picker select")!;
  act(() => {
    select.value = "dual";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

describe("Plugin workbench", () => {
  it.each([
    [".tw-tools-trigger", ".pg-plugins"],
    [".tw-outline-trigger", 'button[aria-label="工作台选项"]'],
    ['button[aria-label="插入链接"]', ".pg-status button[aria-expanded]"],
    [".tw-toolbar-btn-hl", ".pg-plugins"],
  ])(
    "dismisses %s before opening the host sheet and does not reopen it on return",
    (trigger, sheet) => {
      width = 390;
      height = 844;
      load();
      const original = content();
      click(trigger);
      expect(document.querySelector(".tw-popover")).toBeTruthy();
      click(sheet);
      expect(document.querySelector(".pg-sheet")).toBeTruthy();
      expect(document.querySelector(".tw-popover")).toBeNull();
      expect(host.querySelector(trigger)?.getAttribute("aria-expanded")).toBe("false");
      act(() =>
        document
          .querySelector<HTMLButtonElement>(
            '.pg-sheet [aria-label="关闭"], .pg-sheet [aria-label="收起插件库"]',
          )!
          .click(),
      );
      expect(document.querySelector(".pg-sheet, .tw-popover")).toBeNull();
      expect(content()).toBe(original);
      click(trigger);
      expect(document.querySelector(".tw-popover")).toBeTruthy();
    },
  );

  it("backs up the visible notes from all mobile actions, ignoring late results on the main pane", async () => {
    width = 390;
    height = 844;
    const requests: Array<() => void> = [];
    const writeText = vi.fn(() => new Promise<void>((resolve) => requests.push(resolve)));
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    load("blank");
    chooseDual();
    const dialog = () => document.querySelector<HTMLElement>(".pg-sheet-content")!;
    const copy = ".pg-status .pg-button";
    click(copy);
    expect(writeText).toHaveBeenLastCalledWith(DUAL_SECONDARY_DOC);
    expect(host.querySelector(".pg-facts")?.textContent).toContain(
      `${DUAL_SECONDARY_DOC.split("\n").length} 行`,
    );
    click('button[aria-label="工作台选项"]');
    act(() =>
      dialog().querySelector<HTMLButtonElement>('button[aria-label="复制侧边速记源码"]')!.click(),
    );
    act(() => dialog().querySelector<HTMLButtonElement>("button[aria-expanded]")!.click());
    expect(dialog().querySelector("pre")?.textContent).toBe(DUAL_SECONDARY_DOC);
    act(() =>
      dialog().querySelector<HTMLButtonElement>('button[aria-label="复制侧边速记源码"]')!.click(),
    );
    expect(writeText.mock.calls).toEqual(Array(3).fill([DUAL_SECONDARY_DOC]));
    act(() => dialog().querySelector<HTMLButtonElement>('button[aria-label="关闭"]')!.click());
    click(".pg-pane-picker button");
    await act(async () => requests.forEach((resolve) => resolve()));
    expect(host.querySelector(copy)?.textContent).toBe("复制主稿");
    click(copy);
    expect(writeText).toHaveBeenLastCalledWith("");
    await act(async () => requests[3]!());
    expect(host.querySelector(copy)?.textContent).toBe("已复制");
    click(".pg-pane-picker button:last-child");
    expect(host.querySelector(copy)?.textContent).toBe("复制速记");
  });

  it("never offers to reset a hidden main draft while viewing notes", () => {
    width = 320;
    load();
    click(".tw-task-checkbox:not(:checked)");
    chooseDual();
    const showOptions = () => click('button[aria-label="工作台选项"]');
    const menu = () => document.querySelector(".pg-options")!;
    showOptions();
    expect(menu().textContent).not.toContain("重置");
    act(() =>
      document.querySelector<HTMLButtonElement>('.pg-sheet button[aria-label="关闭"]')!.click(),
    );
    click(".pg-pane-picker button");
    showOptions();
    expect(menu().textContent).toContain("重置主稿示例");
    act(() => menu().querySelector<HTMLButtonElement>("button[aria-expanded]")!.click());
    expect(document.querySelector(".pg-raw pre")?.textContent).toBe(main.replace("- [ ]", "- [x]"));
  });

  it("keeps the most recently focused pane selected for narrowing, source and copy", () => {
    load();
    toggleRaw();
    click('button[aria-label="双实例联动"]');
    const selected = () => host.querySelector(".pg-panes")?.getAttribute("data-secondary");
    expect(selected()).toBe("false");
    act(() => host.querySelector<HTMLElement>(".pg-secondary .cm-content")!.focus());
    expect(selected()).toBe("true");
    expect(raw()).toBe(DUAL_SECONDARY_DOC);
    expect(host.querySelector(".pg-status .pg-button")?.textContent).toBe("复制速记");
    act(() => content().focus());
    expect(selected()).toBe("false");
    expect(raw()).toBe(main);
    act(() => host.querySelector<HTMLElement>(".pg-secondary .cm-content")!.focus());
    choose("blank");
    expect(selected()).toBe("false");
    expect(raw()).toBe("");
  });

  it("uses the actual workspace width to choose a starting pane in a shallow window", () => {
    width = 844;
    height = 390;
    load("blank");
    Object.defineProperty(host.querySelector(".pg-workspace"), "clientWidth", { value: 828 });
    chooseDual();
    expect(host.querySelector(".pg-panes")?.getAttribute("data-secondary")).toBe("false");
  });

  it("tracks keyboard height without overriding a pinch-zoomed viewport", async () => {
    const viewport = Object.assign(new EventTarget(), { height: 844, scale: 1 });
    vi.stubGlobal("visualViewport", viewport);
    load("blank");
    const visible = () =>
      host.querySelector<HTMLElement>(".playground")!.style.getPropertyValue("--pg-visible-height");
    expect(visible()).toBe("844px");
    for (const [height, scale, value] of [
      [383.7, 1, "384px"],
      [244, 1.5, ""],
      [844, 1, "844px"],
    ] as const) {
      Object.assign(viewport, { height, scale });
      viewport.dispatchEvent(new Event("resize"));
      await vi.waitFor(() => expect(visible()).toBe(value));
    }
  });

  it("keeps a single editor across small-screen pane switches and modal overlays", () => {
    width = 390;
    height = 844;
    load();
    const original = content();
    click(".tw-task-checkbox:not(:checked)");
    click(".pg-plugins");
    const dialog = () => document.querySelector<HTMLElement>(".pg-sheet-content")!;
    expect(dialog().querySelectorAll(".library-item")).toHaveLength(11);
    expect(host.querySelector(".pg-main .plugin-library")).toBeNull();
    act(() =>
      dialog().querySelector<HTMLButtonElement>('button[aria-label="收起插件库"]')!.click(),
    );
    expect(dialog()).toBeNull();
    const select = host.querySelector<HTMLSelectElement>(".pg-layout-picker select")!;
    act(() => {
      select.value = "split";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(host.querySelector(".pg-panes")?.getAttribute("data-secondary")).toBe("true");
    expect(host.querySelectorAll(".tw-view input:checked")).toHaveLength(3);
    click(".pg-pane-picker button");
    expect(host.querySelector(".pg-panes")?.getAttribute("data-secondary")).toBe("false");
    toggleRaw();
    expect(dialog().querySelector("pre")?.textContent).toBe(main.replace("- [ ]", "- [x]"));
    act(() => dialog().querySelector<HTMLButtonElement>('button[aria-label="关闭"]')!.click());
    expect(content()).toBe(original);
  });

  it("keeps source and read-only actions reachable from the landscape menu", () => {
    width = 844;
    height = 390;
    load("blank");
    click('button[aria-label="工作台选项"]');
    const menu = document.querySelector(".pg-options")!;
    expect(menu?.textContent).toContain("刷新或关闭前请复制源码");
    act(() => menu.querySelector<HTMLButtonElement>('button[aria-label="切换只读模式"]')!.click());
    expect(content().getAttribute("contenteditable")).toBe("false");
    act(() => menu.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click());
    expect(document.querySelector(".pg-sheet .pg-raw pre")?.textContent).toBe("");
    expect(document.querySelector(".pg-options")).toBeNull();
  });

  it("ignores late copy results after a sample change, edit, or newer copy", async () => {
    const requests: { resolve: () => void; reject: () => void }[] = [];
    const writeText = vi.fn(
      () => new Promise<void>((resolve, reject) => requests.push({ resolve, reject })),
    );
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    load();
    const copy = ".pg-status .pg-button";
    const label = () => host.querySelector(copy)?.textContent;
    click(copy);
    expect(writeText).toHaveBeenLastCalledWith(main);
    choose("blank");
    await act(async () => requests[0]!.resolve());
    expect(label()).toBe("复制源码");
    click(copy);
    click(".tw-tools-trigger");
    act(() => document.querySelector<HTMLButtonElement>('button[data-callout="NOTE"]')!.click());
    await act(async () => requests[1]!.resolve());
    expect(label()).toBe("复制源码");
    click(copy);
    click(copy);
    await act(async () => requests[3]!.resolve());
    expect(label()).toBe("已复制");
    await act(async () => requests[2]!.reject());
    expect(label()).toBe("已复制");
  });

  it("offers an empty page for writing without replacing another sample", () => {
    load("blank");
    toggleRaw();
    expect(raw()).toBe("");
    click(".tw-tools-trigger");
    const insert = document.querySelector<HTMLButtonElement>('button[data-callout="NOTE"]')!;
    act(() => insert.click());
    expect(raw()).toBe("> [!NOTE]\n> ");
    expect(host.querySelector(".pg-caption button")).toBeNull();
    choose("field-notes");
    expect(raw()).toBe(main);
    choose("blank");
    expect(raw()).toBe("> [!NOTE]\n> ");
  });

  it("keeps changes and real undo/redo in the same editor through layout and plugin switches", () => {
    load();
    toggleRaw();
    const original = content();
    expect(raw()).toBe(main);
    click(".pg-primary .tw-task-checkbox:not(:checked)");
    const changed = main.replace("- [ ]", "- [x]");
    expect(raw()).toBe(changed);
    showLibrary();
    expect(host.querySelectorAll(".library-item input:checked")).toHaveLength(10);
    click('.library-footer button[title="关闭全部插件"]');
    expect(
      host.querySelector(
        ".tw-tools-trigger, .tw-outline-trigger, .tw-writing-stats, .tw-table-preview",
      ),
    ).toBeNull();
    expect(host.querySelectorAll(".library-item input:checked")).toHaveLength(0);
    click('button[aria-label="分屏对比"]');
    expect(content()).toBe(original);
    expect(raw()).toBe(changed);
    const shortcut = (key: "z" | "y") => {
      act(() => {
        original.focus();
        original.dispatchEvent(
          new KeyboardEvent("keydown", { key, ctrlKey: true, bubbles: true, cancelable: true }),
        );
      });
    };
    shortcut("z");
    expect(raw()).toBe(main);
    shortcut("y");
    expect(raw()).toBe(changed);
    click(".library-footer .accent");
    expect(content()).toBe(original);
    expect(host.querySelector(".tw-view .tw-writing-stats")?.textContent).toContain("任务 3/4");
    expect(host.querySelectorAll(".tw-view .tw-callout")).toHaveLength(2);
    expect(host.querySelector(".tw-view table thead")?.textContent).toContain("参数");
    click('button[aria-label="双实例联动"]');
    expect(content()).toBe(original);
    expect(host.querySelectorAll(".cm-content")).toHaveLength(2);
    click('.pg-secondary button[data-mode="source"]');
    expect(host.querySelectorAll('.tw-editor[data-mode="source"]')).toHaveLength(2);
    expect(host.querySelector(".pg-mode")?.textContent).toBe("源代码");
    expect(raw()).toBe(DUAL_SECONDARY_DOC);
    act(() => original.focus());
    expect(raw()).toBe(changed);
    click('button[aria-label="编辑"]');
    expect(content()).toBe(original);
  });

  it("keeps drafts isolated and protects them while both editors are read-only", () => {
    load();
    toggleRaw();
    click(".tw-task-checkbox:not(:checked)");
    const changed = main.replace("- [ ]", "- [x]");
    expect(raw()).toBe(changed);
    expect(host.querySelector(".pg-caption button")).toBeTruthy();
    click('button[aria-label="切换只读模式"]');
    click('button[aria-label="双实例联动"]');
    expect(host.querySelectorAll('.cm-content[contenteditable="false"]')).toHaveLength(2);
    expect(
      host.querySelector(
        ".pg-caption button, .tw-task-checkbox:enabled, .tw-table-edit, .tw-math-edit, .tw-tree-edit-btn",
      ),
    ).toBeNull();
    choose("guide");
    expect(raw()).toBe(SAMPLE_DOCS.find((doc) => doc.id === "guide")!.content);
    choose("field-notes");
    expect(raw()).toBe(changed);
    click('button[aria-label="切换只读模式"]');
    click(".pg-caption button");
    expect(raw()).toBe(main);
  });

  it("can opt into focus, switch themes, and disable an individual renderer without rewriting source", async () => {
    load("guide");
    toggleRaw();
    const source = raw();
    expect(source).toBe(SAMPLE_DOCS.find((doc) => doc.id === "guide")!.content);
    showLibrary();
    click('input[aria-label="切换段落专注插件"]');
    expect(host.querySelectorAll(".library-item input:checked")).toHaveLength(11);
    act(() => content().focus());
    await vi.waitFor(() => expect(host.querySelector(".tw-focus-line")).toBeTruthy());
    // The guide's tree is below the virtualized CM viewport. The read-only
    // pane renders its entire document regardless of jsdom dimensions.
    click('button[aria-label="分屏对比"]');
    expect(host.querySelector(".tw-view .tw-tree-block")).toBeTruthy();
    click('input[aria-label="切换树状图插件"]');
    expect(host.querySelector(".tw-tree-block")).toBeNull();
    expect(host.querySelector(".tw-outline-trigger")).toBeTruthy();
    click('button[aria-label="切换到暗色主题"]');
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(raw()).toBe(source);
  });
});
