import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import { observeInstallation, type Installation } from "./use-pwa.js";
import { loadWorkspace } from "./document-session.js";
import { DUAL_SECONDARY_DOC, SAMPLE_DOCS } from "./sample-docs.js";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLElement;
let root: Root;
let installation: Installation;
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
  sessionStorage.clear();
  host = document.body.appendChild(document.createElement("div"));
  installation = observeInstallation();
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  installation.dispose();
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
        <App installation={installation} />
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

describe("PWA installation", () => {
  const firefox = "Mozilla/5.0 (Android 15; Mobile; rv:140.0) Gecko/140.0 Firefox/140.0";
  const chrome =
    "Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36";
  const banner = () => host.querySelector(".playground > .pg-install-guide");
  const installButton = () =>
    [...document.querySelectorAll<HTMLButtonElement>(".pg-file-action")].find(
      (button) => button.textContent === "安装 ThatsWrite",
    );

  function visit(agent: string, secure = true) {
    width = 390;
    height = 844;
    vi.stubGlobal("isSecureContext", secure);
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(agent);
    load("blank");
  }

  function offer() {
    let settle!: () => void;
    const userChoice = new Promise<void>((resolve) => {
      settle = resolve;
    });
    const event = Object.assign(new Event("beforeinstallprompt", { cancelable: true }), {
      prompt: vi.fn(async () => {}),
      userChoice,
    });
    const prevent = vi.spyOn(event, "preventDefault");
    act(() => {
      window.dispatchEvent(event);
    });
    expect(prevent).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
    expect(event.prompt).not.toHaveBeenCalled();
    return { prompt: event.prompt, settle };
  }

  it("leaves the browser promotion intact and only prompts on a deliberate File menu click", async () => {
    visit(chrome);
    click(".pg-files");
    expect(installButton()).toBeUndefined();
    expect(document.querySelector(".pg-file-body")!.textContent).not.toContain("桌面 Chrome");
    const { prompt } = offer();
    expect(banner()).toBeNull();
    await act(async () => installButton()!.click());
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(installButton()).toBeUndefined();
  });

  it("retains offers made before the workspace mounts and consumes each at most once", async () => {
    const { prompt } = offer();
    visit(chrome);
    click(".pg-files");
    expect(installButton()).toBeTruthy();
    const event = installation.getSnapshot();
    if (!event || event === "installed") throw new Error("Missing installation event");
    await act(async () => {
      installButton()!.click();
      await installation.prompt(event);
    });
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(installButton()).toBeUndefined();
  });

  it("retires completed native offers without clearing a newer offer", async () => {
    visit(chrome);
    const older = offer();
    const newer = offer();
    click(".pg-files");
    await act(async () => older.settle());
    expect(installButton()).toBeTruthy();
    await act(async () => newer.settle());
    expect(installButton()).toBeUndefined();
    offer();
    act(() => {
      window.dispatchEvent(new Event("appinstalled"));
    });
    expect(installButton()).toBeUndefined();
    expect(document.querySelector(".pg-file-body")!.textContent).not.toContain("安装应用");
  });

  it("remembers dismissal in Android Firefox and keeps instructions in the File menu", () => {
    visit(firefox);
    const original = content();
    expect(banner()?.textContent).toContain("Firefox 的 ⋮ 菜单");
    click('[aria-label="关闭安装提示"]');
    expect(banner()).toBeNull();
    expect(content()).toBe(original);
    act(() => root.render(null));
    load("blank");
    expect(banner()).toBeNull();
    click(".pg-files");
    expect(document.querySelector(".pg-file-body .pg-install-guide")?.textContent).toContain(
      "主屏幕",
    );
    expect(document.querySelector(".pg-file-body")!.textContent).not.toContain("桌面 Chrome");
    expect(installButton()).toBeUndefined();
  });

  it("allows dismissing the guide with storage disabled", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    visit(firefox);
    click('[aria-label="关闭安装提示"]');
    expect(banner()).toBeNull();
  });

  it("hides both Firefox hints once the app is installed", () => {
    visit(firefox);
    expect(banner()).toBeTruthy();
    act(() => {
      window.dispatchEvent(new Event("appinstalled"));
    });
    click(".pg-files");
    expect(document.querySelector(".pg-install-guide")).toBeNull();
  });

  it.each([
    [
      "desktop Firefox",
      "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0",
      true,
    ],
    ["iOS Firefox", "Mozilla/5.0 (iPhone) FxiOS/140.0 Mobile/15E148", true],
    ["Chrome without an offer", chrome, true],
    ["insecure context", firefox, false],
  ] as const)("avoids Firefox guidance in %s", (_, agent, secure) => {
    visit(agent, secure);
    click(".pg-files");
    expect(document.querySelector(".pg-install-guide")).toBeNull();
  });

  it("hides the guide in standalone mode even before an appinstalled event", () => {
    vi.spyOn(window, "matchMedia").mockImplementation((query) => {
      const media = nativeMatchMedia(query);
      if (query.includes("display-mode: standalone"))
        Object.defineProperty(media, "matches", { value: true });
      return media;
    });
    visit(firefox);
    click(".pg-files");
    expect(document.querySelector(".pg-install-guide")).toBeNull();
    expect(document.querySelector(".pg-file-body")!.textContent).not.toContain("安装应用");
  });
});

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
    expect(dialog().querySelectorAll(".library-item")).toHaveLength(16);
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

  it("installs Mermaid on demand, inserts a diagram and keeps its history when disabled", () => {
    load("blank");
    toggleRaw();
    const original = content();
    const insert = () =>
      document.querySelector<HTMLButtonElement>('button[aria-label="插入 Mermaid 图表"]');
    showLibrary();
    expect(host.querySelector('input[aria-label="切换Mermaid 图表插件"]')).toBeNull();
    click('.library-item[data-plugin="mermaid-block"] .library-add');
    click(".tw-tools-trigger");
    act(() => insert()!.click());
    const source = "```mermaid\nflowchart LR\n  A[开始] --> B[完成]\n```\n";
    expect(raw()).toBe(source);
    click('button[aria-label="分屏对比"]');
    expect(host.querySelector(".tw-view .tw-mermaid-block")).toBeTruthy();
    showLibrary();
    click('input[aria-label="切换Mermaid 图表插件"]');
    expect(host.querySelector(".tw-mermaid-block")).toBeNull();
    expect(raw()).toBe(source);
    expect(content()).toBe(original);
    act(() => {
      original.focus();
      original.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "z",
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(raw()).toBe("");
    click(".tw-tools-trigger");
    expect(insert()).toBeNull();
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
    expect(host.querySelectorAll(".library-item input:checked")).toHaveLength(11);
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
        ".pg-caption button, .tw-task-checkbox:enabled, .tw-table-edit, .tw-math-edit, .tw-mermaid-edit, .tw-tree-edit-btn",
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
    expect(host.querySelectorAll(".library-item input:checked")).toHaveLength(12);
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

describe("Local file workbench", () => {
  it("accepts a file launch, blocks remote images and saves the active snapshot without remounting", async () => {
    const initial = "- [ ] 开始\n\n![远程](https://image.invalid/private.png)\n";
    let disk = initial;
    let staged = "";
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const handle = {
      kind: "file",
      name: "local.md",
      getFile: async () => new File([disk], "local.md"),
      createWritable: vi.fn(async () => ({
        write: async (text: string) => {
          staged = text;
          await pending;
        },
        close: async () => {
          disk = staged;
        },
      })),
    };
    let launch!: (args: { files: unknown[] }) => void;
    vi.stubGlobal("launchQueue", {
      setConsumer: (fn: typeof launch) => {
        launch = fn;
      },
    });
    load("blank");
    await act(async () => launch({ files: [handle] }));
    toggleRaw();
    const editor = content();
    expect(raw()).toBe(initial);
    click('button[aria-label="分屏对比"]');
    expect(host.querySelector('img[src*="image.invalid"]')).toBeNull();
    click(".pg-primary .tw-task-checkbox");
    await act(async () => {
      editor.dispatchEvent(
        new KeyboardEvent("keydown", { key: "s", metaKey: true, bubbles: true }),
      );
    });
    expect(staged).toBe(initial.replace("[ ]", "[x]"));
    click(".pg-primary .tw-task-checkbox");
    await act(async () => finish());
    expect(disk).toBe(staged);
    expect(raw()).toBe(initial);
    expect(document.title).toContain("• local.md");
    expect(content()).toBe(editor);
    const warn = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(warn);
    expect(warn.defaultPrevented).toBe(true);
    click('button[aria-label="切换只读模式"]');
    expect(host.querySelector(".pg-save")).toBeNull();
    await act(async () => {
      editor.dispatchEvent(
        new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true }),
      );
    });
    expect(handle.createWritable).toHaveBeenCalledOnce();
  });

  it("restores unsaved Markdown and the recent file menu after a fresh mount", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    history.replaceState({}, "", "/?doc=blank");
    const mount = async () => {
      const startup = await loadWorkspace();
      act(() =>
        root.render(
          <StrictMode>
            <App installation={installation} startup={startup} />
          </StrictMode>,
        ),
      );
      return startup.recovery!;
    };
    const recovery = await mount();
    const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    const file = new File(["# 计划\n\n- [ ] 审阅"], "计划.md");
    Object.defineProperty(input, "files", { value: [file] });
    await act(async () => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
      await vi.waitFor(async () => expect(await recovery.store.recents()).toHaveLength(1));
    });
    toggleRaw();
    expect(raw()).toBe("# 计划\n\n- [ ] 审阅");
    click(".pg-primary .tw-task-checkbox");
    await act(async () => {
      await vi.waitFor(() => expect(recovery.status).toBe("ready"));
    });
    expect(raw()).toBe("# 计划\n\n- [x] 审阅");
    expect(host.querySelector(".pg-backup")?.textContent).toBe("草稿已备份");
    const tab = history.state.thatsWriteTab;
    history.pushState({ section: 1 }, "", "#review");
    act(() => {
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    expect(history.state).toEqual({ section: 1, thatsWriteTab: tab });
    expect(location.hash).toBe("#review");
    const warn = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(warn);
    expect(warn.defaultPrevented).toBe(false);

    act(() => root.unmount());
    root = createRoot(host);
    await mount();
    toggleRaw();
    expect(raw()).toBe("# 计划\n\n- [x] 审阅");
    expect(document.title).toContain("• 计划.md");
    click(".pg-files");
    expect(document.querySelector('[aria-label="最近打开"] bdi')?.textContent).toBe("计划.md");
    expect((await recovery.store.recents())[0]?.raw).toBe("# 计划\n\n- [ ] 审阅");
  });

  it("preserves a draft on picker cancellation and only offers a download for an imported copy", async () => {
    const picker = vi.fn().mockRejectedValue(new DOMException("cancel", "AbortError"));
    vi.stubGlobal("showOpenFilePicker", picker);
    load();
    toggleRaw();
    click(".pg-primary .tw-task-checkbox:not(:checked)");
    const draft = raw();
    await act(async () => {
      content().dispatchEvent(
        new KeyboardEvent("keydown", { key: "o", ctrlKey: true, bubbles: true }),
      );
    });
    expect(picker).toHaveBeenCalledOnce();
    expect(raw()).toBe(draft);
    expect(document.querySelector(".pg-file-notice")).toBeNull();
    const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, "files", { value: [new File(["# local"], "a.md")] });
    await act(async () => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(raw()).toBe("# local");
    expect(host.querySelector(".pg-save")?.getAttribute("aria-label")).toBe("下载");
    choose("field-notes");
    expect(raw()).toBe(draft);
  });
});
