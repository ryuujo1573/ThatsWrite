import { redo, undo, undoDepth } from "@codemirror/commands";
import { EditorSelection, EditorState } from "@codemirror/state";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createThatsWriteEditor } from "../create-editor.js";
import {
  createContextMenuExtension,
  type ContextMenuOptions,
  type ContextMenuSession,
} from "../plugins/context-menu.js";
import { highlightPlugin } from "../plugins/highlight-plugin.js";
import type { ThatsWriteEditorInstance } from "../types.js";

const editors: ThatsWriteEditorInstance[] = [];
afterEach(() => {
  editors.splice(0).forEach((editor) => editor.destroy());
  vi.restoreAllMocks();
});

function setup(initialValue: string, options: ContextMenuOptions = {}, highlight = true) {
  const dispose = vi.fn();
  const present = vi.fn((_session: ContextMenuSession) => dispose);
  const plugin = {
    name: "context-menu",
    cmExtensions: [
      createContextMenuExtension(options, present),
      EditorState.allowMultipleSelections.of(true),
    ],
  };
  const editor = createThatsWriteEditor({
    parent: document.body,
    initialValue,
    plugins: highlight ? [plugin, highlightPlugin()] : [plugin],
  });
  editors.push(editor);
  const { view } = editor;
  const pos = vi.spyOn(view, "posAtCoords");
  const select = (anchor: number, head: number) => view.dispatch({ selection: { anchor, head } });
  const open = (offset: number, pointerType = "mouse") => {
    pos.mockReturnValue(offset);
    const event = new PointerEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      pointerType,
      button: 2,
      clientX: 37,
      clientY: 54,
    });
    view.contentDOM.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const latest = () => present.mock.calls.at(-1)![0];
  return { editor, view, open, select, pos, latest, present, dispose, plugin };
}

describe("context menu extension", () => {
  it.each([
    ["bold", "**文字**"],
    ["italic", "*文字*"],
    ["highlight", "==文字=="],
    ["strikethrough", "~~文字~~"],
    ["inlineCode", "`文字`"],
  ])("replays %s and both reverse selections through mode and plugin changes", (id, formatted) => {
    const { editor, view, select, open, latest } = setup("文字", { items: (defaults) => defaults });
    select(2, 0);
    const before = view.state.selection;
    expect(open(1)).toBe(true);
    expect(latest().items.map((item) => item.id)).toEqual([
      "bold",
      "italic",
      "highlight",
      "strikethrough",
      "inlineCode",
    ]);
    latest().choose(id);
    expect(editor.getValue()).toBe(formatted);
    const after = view.state.selection;
    expect(after.main.anchor).toBeGreaterThan(after.main.head);
    expect(view.state.sliceDoc(after.main.from, after.main.to)).toBe("文字");
    expect(undoDepth(view.state)).toBe(1);
    editor.setPlugins([]);
    select(0, 0);
    for (const mode of ["source", "live", "pure"] as const) {
      editor.setMode(mode);
      expect(undo(view)).toBe(true);
      expect(editor.getValue()).toBe("文字");
      expect(view.state.selection.eq(before)).toBe(true);
      expect(redo(view)).toBe(true);
      expect(editor.getValue()).toBe(formatted);
      expect(view.state.selection.eq(after)).toBe(true);
    }
  });

  it("separates the hit from the selection, preserving Markdown offsets and AST ancestry", () => {
    const action = vi.fn();
    const { view, select, open, latest, pos } = setup("第一行\n# 🐈**bold**", {
      items(defaults, ctx) {
        expect(defaults).toEqual([]);
        expect(ctx.isCurrent()).toBe(true);
        return [{ id: "inspect", label: "Inspect", action }];
      },
    });
    select(3, 0);
    expect(open(11)).toBe(true);
    expect(pos).toHaveBeenCalledWith({ x: 37, y: 54 });
    const ctx = latest().context;
    expect(ctx.view).toBe(view);
    expect(ctx).toMatchObject({
      offset: 11,
      line: 2,
      column: 8,
      range: { from: 8, to: 16 },
      trigger: "pointer",
      selectedText: "第一行",
      mode: "pure",
      coords: { x: 37, y: 54 },
    });
    expect(ctx.path.map((node) => node.name)).toEqual([
      "Document",
      "ATXHeading1",
      "StrongEmphasis",
    ]);
    expect(ctx.path.at(-1)).toBe(ctx.node);
    latest().choose("inspect");
    expect(action).toHaveBeenCalledExactlyOnceWith(ctx);
    expect(ctx.isCurrent()).toBe(false);
  });

  it.each([
    ["abc", 0, 0, 0],
    ["a\nb", 0, 3, 1],
    ["   ", 0, 3, 1],
    ["# title", 0, 5, 2],
    ["abc", 0, 1, 3],
    ["```js\nabc\n```", 6, 9, 7],
    ["    indented", 4, 8, 5],
    ["[x](url)", 4, 7, 5],
    ["![x](url)", 2, 3, 2],
    ["**abc** def", 3, 10, 5],
    ["x `code`", 4, 6, 5],
    ["a **bold**", 3, 4, 3],
    ["> [!TIP]\n> text", 3, 7, 5],
    ["==red=={.red}", 7, 12, 9],
  ] as const)("keeps native for unsafe %s (%i..%i)", (source, from, to, offset) => {
    const { select, open, present } = setup(source);
    select(from, to);
    expect(open(offset)).toBe(false);
    expect(present).not.toHaveBeenCalled();
  });

  it("avoids destructive toggles of partial styles and preserves complete inner spans", () => {
    const { editor, select, open, latest } = setup("one **two**");
    select(0, 11);
    expect(open(1)).toBe(true);
    expect(latest().items.map((item) => item.id)).not.toContain("bold");
    expect(latest().items.map((item) => item.id)).not.toContain("inlineCode");
    latest().choose("strikethrough");
    expect(editor.getValue()).toBe("~~one **two**~~");
    editor.setValue("**word**");
    select(2, 6);
    expect(open(3)).toBe(true);
    expect(latest().items.map((item) => item.id)).not.toContain("italic");
    latest().choose("bold");
    expect(editor.getValue()).toBe("word");
    editor.setValue("==word=={.red}");
    select(3, 5);
    expect(open(4)).toBe(true);
    expect(latest().items.map((item) => item.id)).not.toContain("highlight");
    select(2, 6);
    expect(open(4)).toBe(true);
    latest().choose("highlight");
    expect(editor.getValue()).toBe("word");
  });

  it("does not detach or swallow an adjacent highlight color attribute", () => {
    const { editor, select, open, latest } = setup("==word=={.pink}");
    select(0, 8);
    expect(open(3)).toBe(true);
    expect(latest().items.map((item) => item.id)).toEqual(["highlight"]);
    latest().choose("highlight");
    expect(editor.getValue()).toBe("word");
    editor.setValue("word{.red}");
    select(0, 4);
    expect(open(2)).toBe(true);
    expect(latest().items.map((item) => item.id)).not.toContain("highlight");
  });

  it("supports non-format actions at the caret and rejects a stale custom action", () => {
    const action = vi.fn();
    const { editor, select, open, latest } = setup("hello", {
      items(defaults) {
        expect(defaults).toEqual([]);
        return [{ id: "inspect", label: "Inspect", action }];
      },
    });
    select(0, 0);
    expect(open(3)).toBe(true);
    const session = latest();
    expect(session.context).toMatchObject({ offset: 3, selectedText: "" });
    editor.setValue("bye");
    session.choose("inspect");
    expect(action).not.toHaveBeenCalled();
  });

  it("leaves keyboard requests native if the caret cannot be located or IME is active", () => {
    const { view, select, present, pos } = setup("word");
    select(0, 4);
    const rect = vi.spyOn(view, "coordsAtPos").mockReturnValue(null);
    for (const isComposing of [true, false]) {
      const event = new KeyboardEvent("keydown", {
        key: "ContextMenu",
        isComposing,
        bubbles: true,
        cancelable: true,
      });
      view.contentDOM.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    }
    expect(rect).toHaveBeenCalledTimes(1);
    expect(pos).not.toHaveBeenCalled();
    expect(present).not.toHaveBeenCalled();
  });

  it("does not intercept a touch long press reported as a MouseEvent", () => {
    const { view, select, pos } = setup("abc");
    select(0, 3);
    pos.mockReturnValue(1);
    for (const pointerType of ["touch", "mouse"]) {
      view.contentDOM.dispatchEvent(
        new PointerEvent("pointerdown", { pointerType, bubbles: true }),
      );
      const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
      view.contentDOM.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(pointerType === "mouse");
    }
  });

  it("honors the enabled grammar and supplies a new array per opening", () => {
    const { editor, plugin, select, open, latest } = setup("abc", {}, false);
    select(0, 3);
    expect(open(2)).toBe(true);
    expect(latest().items.map((item) => item.id)).not.toContain("highlight");
    editor.setPlugins([plugin, highlightPlugin()]);
    expect(open(2)).toBe(true);
    expect(latest().items.map((item) => item.id)).toContain("highlight");
  });

  it("leaves touch, IME, read-only, multiple ranges and unmapped hits alone", () => {
    const { editor, view, select, open, pos, present } = setup("one two");
    select(0, 3);
    expect(open(2, "touch")).toBe(false);
    expect(open(2, "pen")).toBe(false);
    editor.setReadOnly(true);
    expect(open(2)).toBe(false);
    editor.setReadOnly(false);
    const composition = vi.spyOn(view, "compositionStarted", "get").mockReturnValue(true);
    expect(open(2)).toBe(false);
    composition.mockRestore();
    pos.mockReturnValue(null);
    expect(
      view.contentDOM.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
      ),
    ).toBe(true);
    view.dispatch({
      selection: EditorSelection.create([EditorSelection.range(0, 3), EditorSelection.range(4, 7)]),
    });
    expect(open(2)).toBe(false);
    expect(present).not.toHaveBeenCalled();
  });

  it.each([
    "edit",
    "selection",
    "readOnly",
    "mode",
    "remove",
    "reset",
    "destroy",
    "composition",
    "reopen",
  ])("invalidates old callbacks on %s, including when text or selection returns", (reason) => {
    const { editor, view, select, open, latest, dispose } = setup("abc");
    select(0, 3);
    expect(open(1)).toBe(true);
    const old = latest();
    switch (reason) {
      case "edit":
        editor.setValue("xyz");
        editor.setValue("abc");
        break;
      case "selection":
        select(0, 0);
        select(0, 3);
        break;
      case "readOnly":
        editor.setReadOnly(true);
        editor.setReadOnly(false);
        break;
      case "mode":
        editor.setMode("source");
        break;
      case "remove":
        editor.setPlugins([]);
        break;
      case "reset":
        editor.setValue("abc", { resetHistory: true });
        break;
      case "destroy":
        editor.destroy();
        break;
      case "composition":
        view.contentDOM.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
        break;
      case "reopen":
        open(1);
        break;
    }
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(old.context.isCurrent()).toBe(false);
    old.choose("bold");
    old.items[0]!.action(old.context);
    expect(editor.getValue()).toBe("abc");
  });
});
