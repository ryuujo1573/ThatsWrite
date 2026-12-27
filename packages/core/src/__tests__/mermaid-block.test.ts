import { redo, undo, undoDepth } from "@codemirror/commands";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createThatsWriteEditor } from "../create-editor.js";
import { codeBlockPlugin } from "../plugins/code-block-plugin.js";
import {
  MERMAID_BLOCK_PLUGIN_NAME,
  mermaidBlockPlugin,
  mountMermaidBlock,
} from "../plugins/mermaid-block-plugin.js";
import { renderMermaid } from "../plugins/mermaid-renderer.js";
import type { ThatsWriteEditorInstance, ThatsWriteEditorOptions } from "../types.js";

vi.mock("../plugins/mermaid-renderer.js", () => ({ renderMermaid: vi.fn() }));

const render = vi.mocked(renderMermaid);
const url = "data:image/svg+xml;charset=utf-8,%3Csvg%2F%3E";
const diagram = "flowchart LR\n  A --> B";
const fence = (body: string) => "~~~mermaid\n" + body + "\n~~~";
const markdown = "前言\n\n" + fence(diagram) + "\n\n结尾";
const editors: ThatsWriteEditorInstance[] = [];

function mount(options: Partial<ThatsWriteEditorOptions> = {}) {
  const onChange = vi.fn();
  const editor = createThatsWriteEditor({
    parent: document.body,
    initialValue: markdown,
    plugins: [mermaidBlockPlugin()],
    onChange,
    ...options,
  });
  editors.push(editor);
  const { view } = editor;
  const find = (selector: string) => view.contentDOM.querySelector<HTMLElement>(selector)!;
  return { editor, view, find, onChange };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

// jsdom has neither image decoding nor Range geometry for CM's animation frames.
const decode = vi.fn(() => Promise.resolve());
beforeAll(() => {
  HTMLImageElement.prototype.decode = decode;
  Range.prototype.getClientRects = () => document.body.getClientRects();
  return () => {
    Reflect.deleteProperty(HTMLImageElement.prototype, "decode");
    Reflect.deleteProperty(Range.prototype, "getClientRects");
  };
});

beforeEach(() => {
  vi.useFakeTimers();
  render.mockReset().mockResolvedValue(url);
  decode.mockReset();
});

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  document.getSelection()?.removeAllRanges();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("mountMermaidBlock", () => {
  it("accepts exactly 16384 UTF-16 units and preserves empty or oversized input without rendering", async () => {
    const content = document.createElement("div");
    const limit = (diagram + "\n%% ").padEnd(16_382, "x") + "🌱";
    for (const source of ["", " \t\n", limit + "x"]) {
      const cleanup = mountMermaidBlock(content, source);
      await vi.advanceTimersByTimeAsync(200);
      expect(content.querySelector("span")?.textContent).toBe(source);
      expect(content.querySelector('[role="status"]')?.textContent).toContain(
        source.trim() ? "16384" : "为空",
      );
      cleanup();
    }
    expect(render).not.toHaveBeenCalled();
    const cleanup = mountMermaidBlock(content, limit);
    expect(content.textContent).toBe(limit);
    await vi.advanceTimersByTimeAsync(200);
    expect(render).toHaveBeenCalledExactlyOnceWith(limit, document, false, expect.any(AbortSignal));
    expect(content.querySelector("img.tw-mermaid-image")?.getAttribute("src")).toBe(url);
    cleanup();
    cleanup();
    expect(content.childNodes).toHaveLength(0);
  });

  it("ignores late results and stale cleanups when the same host is reused", async () => {
    const content = document.createElement("div");
    const pending = deferred<string>();
    render.mockReturnValueOnce(pending.promise);
    const old = mountMermaidBlock(content, "old");
    await vi.advanceTimersByTimeAsync(200);
    const current = mountMermaidBlock(content, diagram);
    expect(render.mock.calls[0]![3]?.aborted).toBe(true);
    old();
    await vi.advanceTimersByTimeAsync(200);
    pending.resolve(url + "stale");
    await vi.advanceTimersByTimeAsync(0);
    expect(content.querySelector("img")?.src).toBe(url);
    current();
    mountMermaidBlock(content, "removed")();
    await vi.advanceTimersByTimeAsync(200);
    expect(render).toHaveBeenCalledTimes(2);
    expect(content.childNodes).toHaveLength(0);
  });

  it("releases the old image controls when re-rendering for a theme fails", async () => {
    const block = document.createElement("div");
    const content = block.appendChild(document.createElement("div"));
    vi.spyOn(content, "clientWidth", "get").mockReturnValue(360);
    vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(900);
    const cleanup = mountMermaidBlock(content, diagram);
    await vi.advanceTimersByTimeAsync(200);
    const button = block.querySelector<HTMLButtonElement>(".tw-mermaid-fit")!;
    button.click();
    expect(content.dataset.fit).toBe("true");
    render.mockRejectedValueOnce(new Error("offline"));
    block.dataset.theme = "dark";
    await vi.advanceTimersByTimeAsync(200);
    expect(block.querySelector("img, button")).toBeNull();
    expect(content.querySelector("span")?.textContent).toBe(diagram);
    button.click();
    expect(content.matches("[data-fit], [tabindex], [role], [aria-label]")).toBe(false);
    cleanup();
  });

  it("defers offscreen work, cancels it on exit and observes the current theme on reentry", async () => {
    let intersect!: (visible: boolean) => void;
    const disconnect = vi.fn();
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
          intersect = (isIntersecting) => callback([{ isIntersecting }]);
        }
        observe = vi.fn();
        disconnect = disconnect;
      },
    );
    const content = document.createElement("div");
    const pending = deferred<string>();
    render.mockReturnValueOnce(pending.promise);
    const cleanup = mountMermaidBlock(content, diagram);
    intersect(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(render).not.toHaveBeenCalled();
    intersect(true);
    await vi.advanceTimersByTimeAsync(200);
    intersect(false);
    expect(render.mock.calls[0]![3]?.aborted).toBe(true);
    pending.resolve(url);
    content.dataset.theme = "dark";
    await vi.advanceTimersByTimeAsync(200);
    expect(content.querySelector("img")).toBeNull();
    intersect(true);
    await vi.advanceTimersByTimeAsync(200);
    expect(render.mock.calls.map((call) => call[2])).toEqual([false, true]);
    expect(content.querySelector("img")).toBeTruthy();
    cleanup();
    expect(disconnect).toHaveBeenCalledOnce();
    intersect(true);
    await vi.advanceTimersByTimeAsync(200);
    expect(render).toHaveBeenCalledTimes(2);
  });
});

describe("Mermaid fences", () => {
  it("keeps an oversized nonempty fence readable and editable without queueing it", async () => {
    const body = diagram + "\n%% " + "流".repeat(16_384);
    const initialValue = "前言\n\n" + fence(body);
    const { editor, view, find } = mount({ initialValue });
    await vi.advanceTimersByTimeAsync(0);
    expect(render).not.toHaveBeenCalled();
    expect(find(".tw-mermaid-content span").textContent).toBe(body);
    expect(find('[role="status"]').textContent).toContain("16384");
    find(".tw-mermaid-edit").click();
    expect(view.state.selection.main.head).toBe(initialValue.indexOf(body));
    expect(editor.getValue()).toBe(initialValue);
    expect(undoDepth(view.state)).toBe(0);
  });

  it("renders only exact, nonempty, closed top-level fences and retains whitespace", async () => {
    const initialValue = [
      "前言",
      "  ~~~~ MeRmAiD  \n\n  A-->B\n\n ~~~~~ ",
      "```MERMAID\n" + diagram + "\n```",
      fence(" \n\t"),
      "~~~mermaid\n~~~",
      "> ~~~mermaid\n> quote\n> ~~~",
      "- ~~~mermaid\n  list\n  ~~~",
      "~~~mermaid title\nmetadata\n~~~",
      "````js\n" + fence("example") + "\n````",
      "~~~~mermaid\nunfinished\n~~~",
    ].join("\n\n");
    const { editor, find, view } = mount({
      initialValue,
      plugins: [codeBlockPlugin(), mermaidBlockPlugin()],
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(render.mock.calls.map(([source]) => source)).toEqual(["\n  A-->B\n", diagram]);
    expect(view.contentDOM.querySelectorAll(".tw-mermaid-image")).toHaveLength(2);
    expect(find(".tw-code-copy")).toBeTruthy();
    expect(view.contentDOM.textContent).toContain("~~~mermaid");
    expect(view.contentDOM.textContent).toContain("unfinished");
    expect(editor.getValue()).toBe(initialValue);
  });

  it("preserves reverse selections, Markdown and history across mode and plugin switches", async () => {
    expect(mermaidBlockPlugin().name).toBe(MERMAID_BLOCK_PLUGIN_NAME);
    const { editor, view, find, onChange } = mount({ plugins: [] });
    view.dispatch({ changes: { from: 0, insert: "!" }, selection: { anchor: 2, head: 1 } });
    const selection = view.state.selection;
    editor.setMode("source");
    editor.setPlugins([mermaidBlockPlugin()]);
    await vi.advanceTimersByTimeAsync(0);
    expect(render).not.toHaveBeenCalled();
    for (const mode of ["pure", "live", "source"] as const) {
      editor.setMode(mode);
      await vi.advanceTimersByTimeAsync(0);
      expect(!!find(".tw-mermaid-edit")).toBe(mode !== "source");
      expect(view.state.selection.eq(selection)).toBe(true);
      expect(undoDepth(view.state)).toBe(1);
      expect(editor.getValue()).toBe("!" + markdown);
    }
    expect(view.contentDOM.textContent).toContain("~~~mermaid");
    editor.setMode("pure");
    editor.setPlugins([]);
    expect(find(".tw-mermaid-block")).toBeNull();
    expect(onChange).toHaveBeenCalledExactlyOnceWith("!" + markdown);
    expect(undo(view)).toBe(true);
    expect(editor.getValue()).toBe(markdown);
    editor.setPlugins([mermaidBlockPlugin()]);
    expect(redo(view)).toBe(true);
    expect(editor.getValue()).toBe("!" + markdown);
  });

  it("renders read-only Pure and Live at the cursor and honors access changes immediately", async () => {
    const { editor, view, find } = mount({ initialValue: fence(diagram), readOnly: true });
    for (const mode of ["pure", "live"] as const) {
      editor.setMode(mode);
      await vi.advanceTimersByTimeAsync(0);
      expect(find(".tw-mermaid-edit, .tw-mermaid-preview")).toBeNull();
      find(".tw-mermaid-image").click();
      expect(view.state.selection.main.head).toBe(0);
    }
    expect(render).toHaveBeenCalledOnce();
    editor.setMode("source");
    expect(find(".tw-mermaid-block")).toBeNull();
    editor.setMode("pure");
    editor.setReadOnly(false);
    expect(find(".tw-mermaid-block")).toBeNull();
    editor.setReadOnly(true);
    expect(find(".tw-mermaid-content")).toBeTruthy();
  });

  it("opens at the mapped body on mouse or edit-button taps, leaving touch and IME alone", async () => {
    const { view, find, onChange } = mount();
    await vi.advanceTimersByTimeAsync(0);
    const image = find(".tw-mermaid-image");
    view.dispatch({ changes: { from: 0, insert: "新" }, selection: { anchor: 1 } });
    const selection = view.state.selection;
    const anchor = view.state.doc.toString().indexOf(diagram);
    expect(find(".tw-mermaid-image")).toBe(image);
    function tap(target: HTMLElement) {
      for (const type of ["pointerdown", "pointerup", "click"]) {
        const event = new PointerEvent(type, {
          pointerType: "touch",
          isPrimary: true,
          bubbles: true,
          cancelable: true,
        });
        expect(target.dispatchEvent(event)).toBe(true);
      }
    }
    tap(image);
    expect(view.state.selection.eq(selection)).toBe(true);
    const button = find(".tw-mermaid-edit");
    expect(button.tabIndex).toBe(0);
    const composing = vi.spyOn(view, "compositionStarted", "get").mockReturnValue(true);
    button.click();
    expect(view.state.selection.eq(selection)).toBe(true);
    composing.mockRestore();
    tap(button);
    expect(view.state.selection.main.head).toBe(anchor);
    expect(view.hasFocus).toBe(true);
    expect(find(".tw-mermaid-block")).toBeNull();
    view.dispatch({ selection: { anchor: 0 } });
    find(".tw-mermaid-content").click();
    expect(view.state.selection.main.head).toBe(anchor);
    expect(onChange).toHaveBeenCalledOnce();
  });

  it("debounces Live edits, reuses the preview on cursor moves and aborts on removal", async () => {
    const { editor, view, find } = mount({ initialMode: "live" });
    const anchor = markdown.indexOf(diagram);
    view.dispatch({ selection: { anchor } });
    expect(find(".tw-mermaid-preview button")).toBeNull();
    expect(view.contentDOM.textContent).toContain("~~~mermaid");
    view.dispatch({ changes: { from: anchor, insert: "a" } });
    await vi.advanceTimersByTimeAsync(100);
    view.dispatch({ changes: { from: anchor, to: anchor + 1, insert: "b" } });
    await vi.advanceTimersByTimeAsync(100);
    expect(render).not.toHaveBeenCalled();
    const pending = deferred<string>();
    render.mockReturnValueOnce(pending.promise);
    await vi.advanceTimersByTimeAsync(100);
    expect(render).toHaveBeenCalledExactlyOnceWith(
      "b" + diagram,
      document,
      false,
      expect.any(AbortSignal),
    );
    const content = find(".tw-mermaid-content");
    view.dispatch({ selection: { anchor: anchor + 1 } });
    expect(find(".tw-mermaid-content")).toBe(content);
    editor.setPlugins([]);
    expect(render.mock.calls[0]![3]?.aborted).toBe(true);
    pending.resolve(url);
    await vi.advanceTimersByTimeAsync(0);
    expect(content.childNodes).toHaveLength(0);
    expect(editor.getValue()).toBe(markdown.replace(diagram, "b" + diagram));
  });

  it("measures only after decode and ignores obsolete themes, including a late decode", async () => {
    const parent = document.createElement("div");
    parent.classList.add("dark");
    const { editor, view, find } = mount({ parent });
    const measure = vi.spyOn(view, "requestMeasure");
    const first = deferred<void>();
    decode.mockReturnValueOnce(first.promise);
    render.mockResolvedValueOnce(url + "dark");
    await vi.advanceTimersByTimeAsync(0);
    expect(decode).toHaveBeenCalledOnce();
    expect(measure).not.toHaveBeenCalled();
    expect(find(".tw-mermaid-content").textContent).toBe(diagram);
    view.dom.dataset.theme = "light";
    await vi.advanceTimersByTimeAsync(0);
    expect(render.mock.calls[0]![3]?.aborted).toBe(true);
    expect(measure).toHaveBeenCalled();
    first.resolve();
    parent.classList.add("unrelated");
    await vi.advanceTimersByTimeAsync(0);
    const image = find("img.tw-mermaid-image");
    expect(image.getAttribute("src")).toBe(url);
    expect(image.draggable).toBe(false);
    expect(image.getAttribute("alt")).toContain("图表");
    expect(find("svg, script, [onload], [onerror]")).toBeNull();
    expect(render.mock.calls.map((call) => call[2])).toEqual([true, false]);
    editor.setMode("source");
    view.dom.dataset.theme = "dark";
    await vi.advanceTimersByTimeAsync(0);
    expect(render).toHaveBeenCalledTimes(2);
  });

  it.each(["render", "url", "decode"])(
    "falls back to literal, editable source on %s failure",
    async (failure) => {
      const body = 'invalid <img src="x" onerror="bad()">\n  <script>bad()</script>';
      if (failure === "render") render.mockRejectedValueOnce(new Error("private diagnostic"));
      if (failure === "url") render.mockResolvedValueOnce("https://example.invalid/image.svg");
      if (failure === "decode") decode.mockRejectedValueOnce(new Error("broken image"));
      const { editor, view, find } = mount({ initialValue: "前言\n\n" + fence(body) });
      await vi.advanceTimersByTimeAsync(0);
      expect(find(".tw-mermaid-content span").textContent).toBe(body);
      expect(find('[role="status"]').textContent).toContain("失败");
      expect(find("img, svg, script, .tw-mermaid-fit")).toBeNull();
      find(".tw-mermaid-edit").click();
      expect(view.state.selection.main.head).toBe(editor.getValue().indexOf(body));
      expect(undoDepth(view.state)).toBe(0);
    },
  );

  it.each([false, true])(
    "fits only wide diagrams without entering edit mode (readOnly=%s)",
    async (readOnly) => {
      const { editor, view, find, onChange } = mount({ readOnly });
      const content = find(".tw-mermaid-content");
      let width = 320;
      vi.spyOn(content, "clientWidth", "get").mockImplementation(() => width);
      vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(950);
      let resize!: () => void;
      const disconnect = vi.fn();
      vi.stubGlobal(
        "ResizeObserver",
        class {
          constructor(callback: () => void) {
            resize = callback;
          }
          observe = vi.fn();
          disconnect = disconnect;
        },
      );
      await vi.advanceTimersByTimeAsync(0);
      const button = find(".tw-mermaid-fit");
      expect(button.parentElement).toBe(content.parentElement);
      expect(button.textContent).toBe("适应宽度");
      expect(button.getAttribute("aria-pressed")).toBe("false");
      expect(content.getAttribute("role")).toBe("region");
      expect(content.getAttribute("aria-label")).toContain("横向滚动");
      expect(content.tabIndex).toBe(0);
      button.focus();
      const measure = vi.spyOn(view, "requestMeasure");
      button.click();
      expect(document.activeElement).toBe(button);
      expect(measure).toHaveBeenCalled();
      expect(button.textContent).toBe("原始尺寸");
      expect(button.getAttribute("aria-pressed")).toBe("true");
      expect(content.dataset.fit).toBe("true");
      expect(content.matches("[tabindex], [role], [aria-label]")).toBe(false);
      button.click();
      expect(content.hasAttribute("data-fit")).toBe(false);
      expect(content.tabIndex).toBe(0);
      button.click();
      width = 950;
      measure.mockClear();
      resize();
      expect(measure).toHaveBeenCalled();
      expect(find(".tw-mermaid-fit")).toBeNull();
      expect(content.matches("[data-fit], [role], [tabindex]")).toBe(false);
      width = 500;
      resize();
      expect(find(".tw-mermaid-fit").getAttribute("aria-pressed")).toBe("false");
      width = 850;
      resize();
      expect(content.dataset.fit).toBe("true");
      find(".tw-mermaid-fit").click();
      width = 880;
      resize();
      expect(content.dataset.fit).toBeUndefined();
      expect(view.state.selection.main.head).toBe(0);
      expect(onChange).not.toHaveBeenCalled();
      expect(undoDepth(view.state)).toBe(0);
      const current = find(".tw-mermaid-fit");
      editor.setPlugins([]);
      expect(disconnect).toHaveBeenCalledOnce();
      measure.mockClear();
      current.click();
      resize();
      expect(measure).not.toHaveBeenCalled();
      expect(content.matches("[data-fit], [role], [tabindex]")).toBe(false);
    },
  );
});
