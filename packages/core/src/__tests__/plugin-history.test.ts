import { historyField, redo, undo, undoDepth } from "@codemirror/commands";
import { Transaction } from "@codemirror/state";
import { EditorView, keymap, runScopeHandlers } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createThatsWriteEditor } from "../create-editor.js";
import { tableEditingPlugin } from "../plugins/table-editing-plugin.js";
import type { ThatsWriteEditorInstance, ThatsWritePlugin } from "../types.js";

let editor: ThatsWriteEditorInstance;
afterEach(() => {
  editor?.destroy();
  document.getSelection()?.removeAllRanges();
});

function mount(initialValue: string, plugins: ThatsWritePlugin[] = []) {
  editor = createThatsWriteEditor({ parent: document.body, initialValue, plugins });
  return editor.view;
}

function custom() {
  const history = {
    undo: vi.fn((_view: EditorView) => false),
    redo: vi.fn((_view: EditorView) => false),
  };
  return { name: "custom-history", history };
}

function shortcut(key: string) {
  return new KeyboardEvent("keydown", { key, ctrlKey: true, bubbles: true, cancelable: true });
}

function native(target: HTMLElement, inputType: "historyUndo" | "historyRedo") {
  const event = new InputEvent("beforeinput", { inputType, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

describe("history provider boundaries", () => {
  it("preserves local undo and redo across unrelated changes but never revives pre-provider edits", () => {
    const view = mount("a");
    view.dispatch({ changes: { from: 1, insert: "b" }, selection: { anchor: 2 } });
    editor.setPlugins([tableEditingPlugin()]);
    expect(undo(view)).toBe(true);
    editor.setPlugins([]);
    expect(redo(view)).toBe(true);
    expect(editor.getValue()).toBe("ab");
    const selection = view.state.selection;
    const plugin = custom();
    editor.setPlugins([plugin]);
    expect(view.state.selection.eq(selection)).toBe(true);
    expect(view.state.field(historyField, false)).toBeUndefined();
    view.dispatch({ changes: { from: 2, insert: "c" } });
    expect(undo(view)).toBe(false);
    expect(redo(view)).toBe(false);
    editor.setPlugins([tableEditingPlugin(), plugin]);
    expect(runScopeHandlers(view, shortcut("z"), "editor")).toBe(true);
    expect(plugin.history.undo).toHaveBeenCalledExactlyOnceWith(view);
    editor.setPlugins([]);
    expect(undoDepth(view.state)).toBe(0);
    expect(undo(view)).toBe(false);
    view.dispatch({ changes: { from: 3, insert: "d" } });
    expect(native(view.contentDOM, "historyUndo")).toBe(true);
    expect(editor.getValue()).toBe("abc");
    expect(undo(view)).toBe(false);
    view.contentDOM.dispatchEvent(shortcut("y"));
    expect(editor.getValue()).toBe("abcd");
    expect(plugin.history.undo).toHaveBeenCalledTimes(1);
    expect(plugin.history.redo).not.toHaveBeenCalled();
  });

  it("routes once to the active provider even on an empty stack and suppresses fallback handlers", () => {
    const first = custom(),
      next = custom();
    const fallback = vi.fn(() => true);
    const other = { name: "keymap", cmExtensions: [keymap.of([{ key: "Mod-z", run: fallback }])] };
    const view = mount("text", [other, first, next]);
    view.contentDOM.dispatchEvent(shortcut("z"));
    expect(first.history.undo).toHaveBeenCalledExactlyOnceWith(view);
    expect(fallback).not.toHaveBeenCalled();
    expect(next.history.undo).not.toHaveBeenCalled();
    editor.setPlugins([other, next]);
    expect(native(view.contentDOM, "historyRedo")).toBe(true);
    expect(next.history.redo).toHaveBeenCalledExactlyOnceWith(view);
    expect(first.history.redo).not.toHaveBeenCalled();
    editor.setReadOnly(true);
    view.contentDOM.dispatchEvent(shortcut("z"));
    native(view.contentDOM, "historyRedo");
    expect(next.history.undo).not.toHaveBeenCalled();
    expect(next.history.redo).toHaveBeenCalledTimes(1);
    editor.setReadOnly(false);
    editor.setPlugins([next, { name: "locked", cmExtensions: [EditorView.editable.of(false)] }]);
    native(view.contentDOM, "historyUndo");
    expect(next.history.undo).not.toHaveBeenCalled();
    expect(fallback).not.toHaveBeenCalled();
  });

  it("keeps remote typed Markdown literal in Pure Edit, including when read-only", () => {
    const view = mount("#", [custom()]);
    editor.setReadOnly(true);
    view.dispatch({ changes: { from: 1, insert: " " }, userEvent: "input.type" });
    expect(editor.getValue()).toBe("#");
    view.dispatch({
      changes: { from: 1, insert: " " },
      userEvent: "input.type",
      annotations: Transaction.remote.of(true),
    });
    expect(editor.getValue()).toBe("# ");
    editor.setReadOnly(false);
    view.dispatch({ changes: { from: 2, insert: "x" } });
    expect(undo(view)).toBe(false);
    expect(editor.getValue()).toBe("# x");
  });

  it("routes table input, paused table and panel history to the current provider", async () => {
    const plugin = custom();
    const view = mount("a|b\n---|---\n1|2", [tableEditingPlugin(), plugin]);
    view.contentDOM.querySelector<HTMLElement>("td")!.click();
    await Promise.resolve();
    const input = view.contentDOM.querySelector<HTMLInputElement>(".tw-table-input")!;
    expect(document.activeElement).toBe(input);
    input.dispatchEvent(shortcut("z"));
    expect(plugin.history.undo).toHaveBeenCalledExactlyOnceWith(view);
    expect(native(input, "historyRedo")).toBe(true);
    expect(plugin.history.redo).toHaveBeenCalledExactlyOnceWith(view);
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    await Promise.resolve();
    await Promise.resolve();
    const button = view.contentDOM.querySelector<HTMLButtonElement>(".tw-table-edit")!;
    expect(document.activeElement).toBe(button);
    button.dispatchEvent(shortcut("z"));
    expect(plugin.history.undo).toHaveBeenCalledTimes(2);
    expect(native(button, "historyUndo")).toBe(true);
    expect(plugin.history.undo).toHaveBeenCalledTimes(3);
    button.click();
    await Promise.resolve();
    const panel = view.dom.querySelector<HTMLButtonElement>(".cm-panels .tw-table-next")!;
    panel.focus();
    panel.dispatchEvent(shortcut("y"));
    expect(plugin.history.redo).toHaveBeenCalledTimes(2);
    expect(editor.getValue()).toBe("a|b\n---|---\n1|2");
  });
});
