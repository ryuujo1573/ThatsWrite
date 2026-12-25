import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import { SAMPLE_DOCS } from "./sample-docs.js";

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

beforeEach(() => {
  localStorage.clear();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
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

describe("Plugin workbench", () => {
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
