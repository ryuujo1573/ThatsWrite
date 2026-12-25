import { redo, undo, undoDepth } from "@codemirror/commands";
import { forceParsing, syntaxTree } from "@codemirror/language";
import { EditorSelection } from "@codemirror/state";
import { Decoration, EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createThatsWriteEditor } from "../create-editor.js";
import { createBlockPreviewField } from "../plugins/block-preview.js";
import { mathBlockPlugin } from "../plugins/math-block-plugin.js";
import { tableEditingPlugin } from "../plugins/table-editing-plugin.js";
import { treeBlockPlugin } from "../plugins/tree-block-plugin.js";
import { pointerSelectingField, setPointerSelectingEffect } from "../state/mode-compartment.js";
import type { EditorMode, ThatsWriteEditorInstance, ThatsWritePlugin } from "../types.js";

const source = [
  "# 开始",
  "",
  "**加粗** 和 [链接](https://a.test)",
  "",
  "甲|乙",
  "---|---",
  "丙|丁",
  "",
  "```math",
  "x^2",
  "```",
  "",
  "```tree",
  "- root",
  "  - leaf",
  "```",
  "",
  "最后",
].join("\n");
const end = source.length;
const cell = source.indexOf("丙");
const formula = source.indexOf("x^2");
const tree = source.indexOf("leaf");
const plugins = [tableEditingPlugin(), mathBlockPlugin(), treeBlockPlugin()];
const mounted = new Set<ThatsWriteEditorInstance>();

function mount(initialMode: EditorMode = "live", extra: ThatsWritePlugin[] = [], doc = document) {
  const onChange = vi.fn();
  const editor = createThatsWriteEditor({
    parent: doc.body,
    initialMode,
    initialValue: source,
    plugins: [...plugins, ...extra],
    onChange,
  });
  mounted.add(editor);
  const { view } = editor;
  const find = (selector: string) => view.contentDOM.querySelector<HTMLElement>(selector);
  const select = (anchor: number, head: number, userEvent = "select.pointer") =>
    view.dispatch({ selection: { anchor, head }, userEvent });
  return { editor, view, find, select, onChange };
}

function pointer(
  target: EventTarget,
  type: string,
  pointerType = "touch",
  pointerId = 1,
  isPrimary = true,
) {
  const event = new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    pointerType,
    pointerId,
    isPrimary,
    button: 0,
  });
  target.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(false);
}

function frozen(view: EditorView) {
  return view.state.field(pointerSelectingField);
}

afterEach(() => {
  for (const editor of mounted) editor.destroy();
  mounted.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("Pointer selection across Markdown previews", () => {
  it("holds all three blocks and inline marks until the release effect, even without a new selection", () => {
    const { view, select, find, onChange } = mount();
    const table = find(".tw-table-preview")!;
    const math = find(".tw-math-edit")!;
    const directory = find(".tw-tree-edit-btn")!;
    expect(find(".tw-h1 .tw-syntax-mark")).toBeTruthy();
    view.dispatch({ effects: setPointerSelectingEffect.of(true) });
    select(end, cell);
    expect(find(".tw-table-preview")).toBe(table);
    expect(find(".tw-math-edit")).toBe(math);
    expect(find(".tw-tree-edit-btn")).toBe(directory);
    expect(find(".tw-h1 .tw-syntax-mark")).toBeTruthy();
    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe(
      source.slice(cell),
    );
    select(end, formula);
    view.dispatch({ effects: setPointerSelectingEffect.of(false) });
    expect(find(".tw-table-preview")).toBe(table);
    expect(find(".tw-math-preview")).toBeTruthy();
    expect(find(".tw-tree-block-preview")).toBeTruthy();
    expect(find(".tw-h1 .tw-syntax-mark")).toBeNull();
    expect(view.state.selection.main.anchor).toBe(end);
    expect(view.state.selection.main.head).toBe(formula);
    expect(onChange).not.toHaveBeenCalled();
    expect(undoDepth(view.state)).toBe(0);
  });

  it.each(["touch", "pen", "mouse"])(
    "holds the initial rendering during a primary %s drag in Pure",
    (kind) => {
      const { view, select, find } = mount("pure");
      view.dispatch({ selection: { anchor: cell } });
      expect(find(".tw-table-preview")).toBeNull();
      pointer(view.contentDOM, "pointerdown", kind);
      select(end, formula);
      expect(frozen(view)).toBe(true);
      expect(find(".tw-table-preview")).toBeNull();
      expect(find(".tw-math-edit")).toBeTruthy();
      pointer(window, "pointerup", kind, 2, false);
      expect(frozen(view)).toBe(true);
      select(end, end);
      select(0, tree);
      expect(find(".tw-tree-edit-btn")).toBeTruthy();
      pointer(window, "pointerup", kind);
      expect(frozen(view)).toBe(false);
      expect(find(".tw-table-preview, .tw-math-block, .tw-tree-block")).toBeNull();
      expect(view.state.selection.main.head).toBe(tree);
    },
  );

  it("does not change the rendering or consume events on touch scrolling or multi-touch", () => {
    const { view, find, onChange } = mount();
    const heading = find(".tw-h1 .tw-syntax-mark");
    const table = find(".tw-table-preview");
    pointer(view.contentDOM, "pointerdown");
    pointer(view.contentDOM, "pointerdown", "touch", 2, false);
    pointer(view.contentDOM, "pointermove");
    expect(frozen(view)).toBe(false);
    pointer(window, "pointercancel");
    expect(find(".tw-h1 .tw-syntax-mark")).toBe(heading);
    expect(find(".tw-table-preview")).toBe(table);
    expect(view.state.selection.main.head).toBe(0);
    expect(onChange).not.toHaveBeenCalled();
  });

  it.each(["pointercancel", "blur", "editor blur"])(
    "releases the final selection on %s",
    (event) => {
      const { view, select, find } = mount();
      pointer(view.contentDOM, "pointerdown");
      select(0, formula);
      expect(frozen(view)).toBe(true);
      if (event === "pointercancel") pointer(window, event);
      else (event === "blur" ? window : view.contentDOM).dispatchEvent(new FocusEvent("blur"));
      expect(frozen(view)).toBe(false);
      expect(find(".tw-table-preview")).toBeNull();
      expect(find(".tw-math-preview")).toBeTruthy();
      expect(find(".tw-tree-edit-btn")).toBeTruthy();
    },
  );

  it("settles native handle changes without a pointer sequence and skips keyboard motion", () => {
    vi.useFakeTimers();
    const { view, select, find } = mount();
    select(0, cell, "select");
    expect(find(".tw-table-preview")).toBeTruthy();
    vi.advanceTimersByTime(100);
    select(0, formula, "select");
    vi.advanceTimersByTime(100);
    expect(find(".tw-math-edit")).toBeTruthy();
    vi.advanceTimersByTime(500);
    expect(frozen(view)).toBe(false);
    expect(find(".tw-math-preview")).toBeTruthy();
    view.dispatch({ selection: { anchor: 0, head: 2 }, userEvent: "select", scrollIntoView: true });
    expect(frozen(view)).toBe(false);
    expect(find(".tw-math-edit")).toBeTruthy();
  });

  it("keeps a mouse anchor stable through the legacy mousedown/mouseup sequence", () => {
    const { view, find, select } = mount("live", [
      {
        name: "fixed-mouse-hit",
        cmExtensions: [
          EditorView.mouseSelectionStyle.of(() => ({
            get: () => EditorSelection.single(end),
            update: () => false,
          })),
        ],
      },
    ]);
    const heading = find(".tw-h1 .tw-syntax-mark");
    view.contentDOM.dispatchEvent(
      new MouseEvent("mousedown", { bubbles: true, button: 0, buttons: 1 }),
    );
    expect(view.state.selection.main.head).toBe(end);
    expect(find(".tw-h1 .tw-syntax-mark")).toBe(heading);
    select(end, cell);
    expect(find(".tw-table-preview")).toBeTruthy();
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }));
    expect(frozen(view)).toBe(false);
    expect(find(".tw-h1 .tw-syntax-mark, .tw-table-preview")).toBeNull();
  });

  it("listens for pointer release in the editor's own window", () => {
    const frame = document.body.appendChild(document.createElement("iframe"));
    const { view, select, editor } = mount("live", [], frame.contentDocument!);
    try {
      pointer(view.contentDOM, "pointerdown");
      select(0, formula);
      pointer(window, "pointerup");
      expect(frozen(view)).toBe(true);
      pointer(frame.contentWindow!, "pointerup");
      expect(frozen(view)).toBe(false);
    } finally {
      editor.destroy();
      mounted.delete(editor);
      frame.remove();
    }
  });

  it("does not rebuild block indexes on drag, release or a single tap", () => {
    vi.useFakeTimers();
    const collect = vi.fn(() => Decoration.none);
    const { view, find, select } = mount("live", [
      {
        name: "count-collections",
        cmExtensions: [createBlockPreviewField(collect)],
      },
    ]);
    expect(collect).toHaveBeenCalledTimes(1);
    pointer(view.contentDOM, "pointerdown", "pen");
    for (let i = 1; i < end; i++) select(0, i);
    vi.advanceTimersByTime(500);
    expect(frozen(view)).toBe(true);
    expect(find(".tw-table-preview")).toBeTruthy();
    pointer(window, "pointerup", "pen");
    expect(find(".tw-table-preview")).toBeNull();
    pointer(view.contentDOM, "pointerdown");
    select(0, 0);
    pointer(window, "pointerup");
    expect(find(".tw-table-preview")).toBeTruthy();
    expect(collect).toHaveBeenCalledTimes(1);
  });

  it("cancels a pending handle timer when a primary pointer takes over", () => {
    vi.useFakeTimers();
    const { view, select, find } = mount();
    select(0, cell, "select");
    pointer(view.contentDOM, "pointerdown");
    vi.advanceTimersByTime(500);
    expect(find(".tw-table-preview")).toBeTruthy();
    pointer(window, "pointerup");
    expect(find(".tw-table-preview")).toBeNull();
    expect(frozen(view)).toBe(false);
  });

  it("collects a background parse that progressed mid-drag only on release", () => {
    const collect = vi.fn(() => Decoration.none);
    const { view, editor, select } = mount("live", [
      {
        name: "count-collections",
        cmExtensions: [createBlockPreviewField(collect)],
      },
    ]);
    const long = "正文 **文字**\n\n".repeat(3000) + source;
    editor.setValue(long, { resetHistory: true });
    expect(syntaxTree(view.state).length).toBeLessThan(long.length);
    collect.mockClear();
    pointer(view.contentDOM, "pointerdown");
    select(0, 2);
    expect(forceParsing(view, long.length, 1000)).toBe(true);
    expect(syntaxTree(view.state).length).toBe(long.length);
    expect(collect).not.toHaveBeenCalled();
    pointer(window, "pointerup");
    expect(collect).toHaveBeenCalledTimes(1);
  });

  it.each(["touch", "pen", "mouse"])(
    "allows a %s activation to enter formula source immediately",
    (kind) => {
      const { view, find, onChange } = mount();
      const edit = find(".tw-math-edit")!;
      pointer(edit, "pointerdown", kind);
      pointer(edit, "pointerup", kind);
      pointer(edit, "click", kind);
      expect(view.state.selection.main.head).toBe(formula);
      expect(frozen(view)).toBe(false);
      expect(find(".tw-math-preview")).toBeTruthy();
      expect(onChange).not.toHaveBeenCalled();
    },
  );

  it("invalidates a held preview on mode, access and plugin changes", () => {
    const { view, editor, select, find, onChange } = mount();
    pointer(view.contentDOM, "pointerdown");
    select(0, formula);
    editor.setMode("source");
    expect(frozen(view)).toBe(false);
    expect(find(".tw-table-preview, .tw-tree-block, .tw-math-block")).toBeNull();
    editor.setMode("live");
    expect(find(".tw-math-preview")).toBeTruthy();
    pointer(view.contentDOM, "pointerdown");
    select(end, formula);
    editor.setReadOnly(true);
    expect(frozen(view)).toBe(false);
    expect(find(".tw-math-edit, .tw-tree-edit-btn, .tw-table-edit")).toBeNull();
    expect(find(".tw-table-preview")).toBeTruthy();
    editor.setReadOnly(false);
    pointer(view.contentDOM, "pointerdown");
    select(0, cell);
    editor.setPlugins([]);
    expect(frozen(view)).toBe(false);
    editor.setPlugins(plugins);
    expect(find(".tw-table-preview")).toBeNull();
    expect(find(".tw-math-edit")).toBeTruthy();
    expect(view.state.selection.main.head).toBe(cell);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("does not keep stale ranges through edits or add history entries", () => {
    const { view, find, editor, select, onChange } = mount();
    pointer(view.contentDOM, "pointerdown");
    select(end, cell);
    const selection = view.state.selection;
    view.dispatch({ changes: { from: 0, to: end, insert: "新内容" }, selection: { anchor: 3 } });
    expect(frozen(view)).toBe(false);
    expect(find(".tw-table-preview, .tw-tree-block, .tw-math-block")).toBeNull();
    expect(onChange).toHaveBeenCalledExactlyOnceWith("新内容");
    expect(undoDepth(view.state)).toBe(1);
    expect(undo(view)).toBe(true);
    expect(view.state.selection.eq(selection)).toBe(true);
    expect(editor.getValue()).toBe(source);
    expect(redo(view)).toBe(true);
    expect(editor.getValue()).toBe("新内容");
    expect(onChange).toHaveBeenCalledTimes(3);
  });

  it("cancels pending settlement and window listeners on destroy", () => {
    vi.useFakeTimers();
    const { editor, view, select } = mount();
    select(0, cell, "select");
    expect(frozen(view)).toBe(true);
    editor.destroy();
    mounted.delete(editor);
    const dispatch = vi.spyOn(view, "dispatch");
    pointer(window, "pointerup");
    window.dispatchEvent(new FocusEvent("blur"));
    vi.advanceTimersByTime(500);
    expect(dispatch).not.toHaveBeenCalled();
  });
});
