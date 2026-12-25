import { redo, undo, undoDepth } from "@codemirror/commands";
import { afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { createThatsWriteEditor } from "../create-editor.js";
import { codeBlockPlugin } from "../plugins/code-block-plugin.js";
import {
  MATH_BLOCK_PLUGIN_NAME,
  mathBlockPlugin,
  mountMathBlock,
} from "../plugins/math-block-plugin.js";
import { treeBlockPlugin } from "../plugins/tree-block-plugin.js";
import type { ThatsWriteEditorInstance, ThatsWriteEditorOptions } from "../types.js";

const mounted: ThatsWriteEditorInstance[] = [];
// jsdom lacks Range geometry. CM may measure a line while a lazy import settles.
beforeAll(() => {
  if (typeof Range.prototype.getClientRects === "function") return;
  Range.prototype.getClientRects = () => document.body.getClientRects();
  return () => {
    Reflect.deleteProperty(Range.prototype, "getClientRects");
  };
});

const formula = String.raw`\frac{1}{2} + x^2`;
const doc = "before\n\n```math\n" + formula + "\n```\n\nafter";

function mount(initialValue = doc, options: Partial<ThatsWriteEditorOptions> = {}) {
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  const editor = createThatsWriteEditor({
    parent,
    initialValue,
    plugins: [mathBlockPlugin()],
    ...options,
  });
  mounted.push(editor);
  return editor;
}

// Module resolution can finish before the widget replaces its source text.
// Observe the actual MathML insertion, including the already-rendered case on mode changes.
async function waitForMath(root: HTMLElement, count = 1) {
  const ready = () => root.querySelectorAll("math").length >= count;
  if (ready()) return;
  await new Promise<void>((resolve) => {
    const observer = new MutationObserver(() => {
      if (!ready()) return;
      observer.disconnect();
      resolve();
    });
    observer.observe(root, { childList: true, subtree: true });
    onTestFinished(() => observer.disconnect());
  });
}

afterEach(() => {
  for (const editor of mounted.splice(0)) {
    const parent = editor.view.dom.parentElement;
    editor.destroy();
    parent?.remove();
  }
  vi.restoreAllMocks();
});

describe("mountMathBlock", () => {
  it("shows the literal body immediately, then native display MathML, and cleans up", async () => {
    const content = document.createElement("div");
    const cleanup = mountMathBlock(content, formula);
    expect(content.textContent).toBe(formula);
    expect(content.querySelector("math")).toBeNull();
    await waitForMath(content);
    const math = content.querySelector("math");
    expect(math?.namespaceURI).toBe("http://www.w3.org/1998/Math/MathML");
    expect(math?.getAttribute("display")).toBe("block");
    expect(math?.querySelector("mfrac")).toBeTruthy();
    expect(math?.querySelector("msup")).toBeTruthy();
    expect(math?.querySelector("annotation")?.textContent).toBe(formula);
    expect(content.querySelector(".katex-html, style, link")).toBeNull();
    cleanup();
    cleanup();
    expect(content.childNodes).toHaveLength(0);
  });

  it("ignores canceled imports and stale cleanups on a reused container", async () => {
    const content = document.createElement("div");
    const old = mountMathBlock(content, "a");
    const current = mountMathBlock(content, "b");
    old();
    await waitForMath(content);
    expect(content.querySelector("annotation")?.textContent).toBe("b");
    current();
    const cancel = mountMathBlock(content, "c");
    cancel();
    await vi.dynamicImportSettled();
    expect(content.childNodes).toHaveLength(0);
  });

  it.each([
    String.raw`\frac{1}{`,
    String.raw`\def\loop{\loop}\loop`,
    String.raw`\href{javascript:alert(1)}{x}`,
    String.raw`\url{https://example.invalid}`,
    String.raw`\htmlClass{evil}{x}`,
    String.raw`\htmlStyle{background:url(https://example.invalid)}{x}`,
    String.raw`\includegraphics{https://example.invalid/x.jpg}`,
    String.raw`\unknown{<img src=x onerror=alert(1)>}`,
  ])("retains exact text for invalid or denied TeX %s", async (source) => {
    const content = document.createElement("div");
    const cleanup = mountMathBlock(content, source);
    await vi.dynamicImportSettled();
    expect(content.textContent).toBe(source);
    expect(content.querySelector("math, img, script, a, [href], [src], [style]")).toBeNull();
    cleanup();
  });

  it("loads nothing for oversized input, plain or Source editors, and survives chunk failure", async () => {
    const loader = vi.fn(() => {
      throw new Error("offline");
    });
    vi.doMock("katex", loader);
    onTestFinished(() => {
      vi.doUnmock("katex");
    });
    const content = document.createElement("div");
    const large = "x".repeat(4097);
    const cleanup = mountMathBlock(content, large);
    mount(doc, { plugins: [] });
    const editor = mount(doc, { initialMode: "source" });
    await vi.dynamicImportSettled();
    expect(loader).not.toHaveBeenCalled();
    expect(content.textContent).toBe(large);
    cleanup();
    editor.setMode("pure");
    await vi.dynamicImportSettled();
    expect(loader).toHaveBeenCalledOnce();
    expect(editor.view.dom.querySelector(".tw-math-content")?.textContent).toBe(formula);
  });
});

describe("math fences", () => {
  it("accepts only closed top-level math fences alongside tree and code plugins", async () => {
    const source = [
      "$x$ $$y$$",
      "",
      "  ~~~~ MaTh  ",
      "x^2",
      " ~~~~~ ",
      "",
      "````MATH",
      "y^3",
      "````",
      "",
      "> ```math",
      "> quoted",
      "> ```",
      "",
      "- ~~~math",
      "  item",
      "  ~~~",
      "",
      "```tree",
      "- root",
      "```",
      "",
      "```math extra",
      "meta",
      "```",
      "",
      "```math{1}",
      "attribute",
      "```",
      "",
      "````js",
      "```math",
      "nested",
      "```",
      "````",
      "",
      "~~~mathematica",
      "ordinary",
      "~~~",
      "",
      "~~~~math",
      "unfinished",
      "~~~",
      "```",
    ].join("\n");
    const { view } = mount(source, {
      plugins: [mathBlockPlugin(), treeBlockPlugin(), codeBlockPlugin()],
    });
    await waitForMath(view.dom, 2);
    expect(
      Array.from(view.dom.querySelectorAll(".tw-math-block annotation"), (n) => n.textContent),
    ).toEqual(["x^2", "y^3"]);
    expect(view.dom.querySelectorAll(".tw-tree-block")).toHaveLength(1);
    expect(view.dom.querySelectorAll(".tw-code-copy")).toHaveLength(2);
    expect(view.contentDOM.textContent).toContain("$x$ $$y$$");
    expect(view.contentDOM.textContent).toContain("unfinished");
    expect(view.state.doc.toString()).toBe(source);
  });

  it("switches modes and plugins without changing a selection, undo or redo", async () => {
    expect(mathBlockPlugin().name).toBe(MATH_BLOCK_PLUGIN_NAME);
    const editor = mount(doc, { plugins: [] });
    const { view } = editor;
    expect(view.dom.querySelector(".tw-math-block")).toBeNull();
    view.dispatch({ changes: { from: 0, insert: "!" }, selection: { anchor: 4, head: 1 } });
    const selection = view.state.selection;
    editor.setPlugins([mathBlockPlugin()]);
    for (const mode of ["pure", "live", "source", "pure"] as const) {
      editor.setMode(mode);
      expect(view.state.selection.eq(selection)).toBe(true);
      expect(editor.getValue()).toBe("!" + doc);
      expect(undoDepth(view.state)).toBe(1);
      expect(view.dom.querySelectorAll(".tw-math-block")).toHaveLength(mode === "source" ? 0 : 1);
      if (mode === "source") expect(view.contentDOM.textContent).toContain("```math");
    }
    editor.setPlugins([]);
    await vi.dynamicImportSettled();
    expect(view.dom.querySelector(".tw-math-block")).toBeNull();
    expect(view.state.selection.eq(selection)).toBe(true);
    expect(undo(view)).toBe(true);
    expect(editor.getValue()).toBe(doc);
    editor.setPlugins([mathBlockPlugin()]);
    expect(redo(view)).toBe(true);
    expect(editor.getValue()).toBe("!" + doc);
    await waitForMath(view.dom);
    expect(view.dom.querySelector("mfrac")).toBeTruthy();
  });

  it("opens at the current body position by click or button and restores on exit", async () => {
    const { view } = mount();
    await waitForMath(view.dom);
    const math = view.dom.querySelector("math");
    view.dispatch({ selection: { anchor: 2 } });
    view.dispatch({ selection: { anchor: 3 } });
    expect(view.dom.querySelector("math")).toBe(math);
    view.dispatch({ changes: { from: 0, insert: "longer " } });
    const anchor = view.state.doc.toString().indexOf(formula);
    view.dom.querySelector<HTMLElement>(".tw-math-content")!.click();
    expect(view.state.selection.main.head).toBe(anchor);
    expect(view.dom.querySelector(".tw-math-block")).toBeNull();
    expect(view.contentDOM.textContent).toContain(formula);
    view.dispatch({ selection: { anchor: 0 } });
    const button = view.dom.querySelector<HTMLButtonElement>(".tw-math-block button")!;
    expect(button.type).toBe("button");
    expect(button.tabIndex).toBe(0);
    expect(button.getAttribute("aria-label")).toContain("编辑");
    button.focus();
    button.click();
    expect(view.state.selection.main.head).toBe(anchor);
    expect(view.dom.querySelector(".tw-math-block")).toBeNull();
    view.dispatch({ selection: { anchor: 0 } });
    await waitForMath(view.dom);
    expect(view.dom.querySelector("math")).toBeTruthy();
  });

  it("reuses unaffected formulas and cancels the pending preview when detached", async () => {
    const editor = mount(doc + "\n\n~~~math\ny^2\n~~~", { initialMode: "live" });
    const { view } = editor;
    await waitForMath(view.dom, 2);
    const second = view.dom.querySelectorAll("math")[1];
    expect(second).toBeTruthy();
    const anchor = doc.indexOf(formula);
    view.dispatch({ selection: { anchor } });
    await waitForMath(view.dom, 2);
    const preview = view.dom.querySelector(".tw-math-preview math");
    expect(preview).toBeTruthy();
    view.dispatch({ selection: { anchor: anchor + 1 } });
    expect(view.dom.querySelector(".tw-math-preview math")).toBe(preview);
    expect(view.dom.querySelectorAll("math")[1]).toBe(second);
    view.dispatch({ changes: { from: anchor, insert: "2+" } });
    expect(view.dom.querySelector("math")).toBe(second);
    const pending = view.dom.querySelector(".tw-math-preview .tw-math-content")!;
    expect(pending.textContent).toBe("2+" + formula);
    editor.setPlugins([]);
    await vi.dynamicImportSettled();
    expect(pending.childNodes).toHaveLength(0);
    expect(view.dom.querySelector(".tw-math-block")).toBeNull();
  });

  it("keeps Live source editable with a current preview below it and cancels old renders", async () => {
    const editor = mount(doc, { initialMode: "live" });
    const { view } = editor;
    const anchor = doc.indexOf(formula);
    const head = anchor + formula.length;
    view.dispatch({ selection: { anchor, head } });
    expect(view.dom.querySelector(".tw-math-preview button")).toBeNull();
    expect(view.contentDOM.textContent).toContain("```math");
    view.dispatch(view.state.replaceSelection("a^2"));
    view.dispatch({ changes: { from: anchor, to: anchor + 3, insert: "b^3" } });
    await waitForMath(view.dom);
    expect(view.dom.querySelector(".tw-math-preview annotation")?.textContent).toBe("b^3");
    expect(view.dom.querySelector(".tw-math-preview")?.previousElementSibling?.textContent).toBe(
      "```",
    );
    expect(editor.getValue()).toBe(doc.replace(formula, "b^3"));
    editor.setMode("pure");
    expect(view.dom.querySelector(".tw-math-block")).toBeNull();
    editor.setMode("live");
    view.dispatch({ selection: { anchor: 0 } });
    expect(view.dom.querySelector(".tw-math-preview")).toBeNull();
    expect(view.dom.querySelector(".tw-math-edit")).toBeTruthy();
  });

  it("renders in read-only Pure and Live even with a cursor inside, never in Source", async () => {
    const editor = mount(doc.slice(doc.indexOf("```")), { readOnly: true });
    const { view } = editor;
    for (const mode of ["pure", "live"] as const) {
      editor.setMode(mode);
      await waitForMath(view.dom);
      expect(view.dom.querySelector("math"), mode + " " + view.contentDOM.innerHTML).toBeTruthy();
      expect(view.dom.querySelector(".tw-math-edit, .tw-math-preview")).toBeNull();
      view.dom.querySelector<HTMLElement>(".tw-math-block")!.click();
      expect(view.state.selection.main.head).toBe(0);
    }
    editor.setMode("source");
    expect(view.dom.querySelector(".tw-math-block")).toBeNull();
    editor.setMode("pure");
    editor.setReadOnly(false);
    expect(view.dom.querySelector(".tw-math-block")).toBeNull();
    editor.setReadOnly(true);
    expect(view.dom.querySelector(".tw-math-block")).toBeTruthy();
  });

  it("renders the same read-only block when KaTeX arrives after the first frame", async () => {
    const katex = await import("katex");
    let release!: () => void;
    const pending = new Promise<typeof katex>((resolve) => {
      release = () => resolve(katex);
    });
    const started = new Promise<void>((resolve) => {
      vi.doMock("katex", () => {
        resolve();
        return pending;
      });
    });
    onTestFinished(() => {
      release();
      vi.doUnmock("katex");
    });

    const editor = mount(doc.slice(doc.indexOf("```")), { readOnly: true });
    const { view } = editor;
    const block = view.dom.querySelector(".tw-math-block")!;
    await started;
    const onRendered = vi.fn();
    const rendered = waitForMath(view.dom).then(onRendered);
    await new Promise((resolve) => window.requestAnimationFrame(resolve));
    expect(onRendered).not.toHaveBeenCalled();
    expect(block.querySelector(".tw-math-content")?.textContent).toBe(formula);
    expect(view.dom.querySelector("math")).toBeNull();
    editor.setMode("live");
    expect(view.dom.querySelector(".tw-math-block")).toBe(block);

    release();
    await rendered;
    expect(onRendered).toHaveBeenCalledOnce();
    expect(view.dom.querySelector(".tw-math-block")).toBe(block);
    expect(block.querySelector("math mfrac")).toBeTruthy();
    expect(block.querySelector("annotation")?.textContent).toBe(formula);
    expect(view.state.selection.main.head).toBe(0);
    expect(undoDepth(view.state)).toBe(0);
  });
});
