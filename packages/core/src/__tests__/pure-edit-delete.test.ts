import { redo, undo, undoDepth } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import { Transaction } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createThatsWriteEditor } from "../create-editor.js";
import { highlightPlugin } from "../plugins/highlight-plugin.js";
import type { ThatsWriteEditorInstance } from "../types.js";

let editor: ThatsWriteEditorInstance;

afterEach(() => editor.destroy());

function open(initialValue: string, anchor: number, head = anchor) {
  const onChange = vi.fn();
  editor = createThatsWriteEditor({
    parent: document.body,
    initialValue,
    plugins: [highlightPlugin()],
    onChange,
  });
  const { view } = editor;
  view.dispatch({ selection: { anchor, head } });
  return { view, onChange };
}

function press(view: EditorView, key: "Backspace" | "Delete") {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  view.contentDOM.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
}

describe("Pure Edit deletion", () => {
  it.each([
    ["**甲乙**", 4, "Backspace", "**甲**", 3],
    ["**甲乙**", 3, "Delete", "**甲**", 3],
    ["**甲乙**", 2, "Delete", "**乙**", 2],
    ["**甲乙**", 6, "Backspace", "甲乙", 2],
    ["**甲乙**", 0, "Delete", "甲乙", 0],
    ["**甲乙**", 2, "Backspace", "甲乙", 0],
    ["**甲乙**", 4, "Delete", "甲乙", 2],
    ["***甲乙***", 5, "Backspace", "***甲***", 4],
    ["**甲🙂**", 5, "Backspace", "**甲**", 3],
    ["**🙂**", 2, "Delete", "", 0],
    ["``甲``", 3, "Backspace", "", 0],
    ["==**甲**=={.pink}", 5, "Backspace", "", 0],
    ["**==甲=={.pink}**", 4, "Delete", "", 0],
    ["==甲乙=={.purple}", 15, "Backspace", "甲乙", 2],
  ] as const)("handles %s at %i with %s", (doc, pos, key, expected, caret) => {
    const { view, onChange } = open(doc, pos);
    press(view, key);
    expect(editor.getValue()).toBe(expected);
    expect(view.state.selection.main).toMatchObject({ anchor: caret, head: caret });
    expect(onChange).toHaveBeenCalledExactlyOnceWith(expected);
    expect(undoDepth(view.state)).toBe(1);
    expect(undo(view)).toBe(true);
    expect(editor.getValue()).toBe(doc);
    expect(view.state.selection.main.head).toBe(pos);
    expect(redo(view)).toBe(true);
    expect(editor.getValue()).toBe(expected);
  });

  it.each([
    ["**甲乙**", 4, 3, "**甲**", 3],
    ["**甲乙**", 3, 2, "**乙**", 2],
    ["**甲乙**", 4, 2, "", 0],
    ["==**甲乙**=={.pink}", 6, 5, "==**甲**=={.pink}", 5],
    ["**甲乙** 和 ==丙丁=={.pink}", 12, 3, "甲丁", 1],
    ["前 **甲 ~~乙丙~~ 丁**", 9, 0, "丙 丁", 0],
    ["**甲 ~~乙丙~~ 丁** 后", 16, 7, "甲 乙", 3],
  ] as const)(
    "maps a reverse selection in %s from %i to %i",
    (doc, anchor, head, expected, caret) => {
      const { view } = open(doc, anchor, head);
      press(view, "Backspace");
      expect(editor.getValue()).toBe(expected);
      expect(view.state.selection.main).toMatchObject({ anchor: caret, head: caret });
      expect(undo(view)).toBe(true);
      expect(editor.getValue()).toBe(doc);
      expect(view.state.selection.main).toMatchObject({ anchor, head });
    },
  );

  it.each([
    ["**甲乙**", 3, 4, 4, "**甲**"],
    ["**甲乙**", 5, 6, 6, "甲乙"],
    ["**甲乙**", 0, 1, 0, "甲乙"],
    ["**甲**", 2, 3, 2, ""],
    ["==🙂=={.pink}", 2, 4, 4, ""],
    ["- [ ] 甲", 5, 6, 6, "甲"],
    ["- [ ] 甲", 6, 7, 6, "- [ ] "],
    ["```\n**甲**\n```", 6, 7, 7, "```\n****\n```"],
  ] as const)("handles input.type in %s removing [%i, %i)", (doc, from, to, anchor, expected) => {
    const { view, onChange } = open(doc, anchor);
    view.dispatch({
      changes: { from, to, insert: "" },
      selection: { anchor: from },
      userEvent: "input.type",
    });
    expect(editor.getValue()).toBe(expected);
    expect(onChange).toHaveBeenCalledExactlyOnceWith(expected);
    expect(undo(view)).toBe(true);
    expect(editor.getValue()).toBe(doc);
    expect(redo(view)).toBe(true);
    expect(editor.getValue()).toBe(expected);
  });

  it.each(["delete.selection", "delete.cut", "input.type"])(
    "preserves %s metadata and history",
    (userEvent) => {
      const { view } = open("**甲**", 3, 2);
      const effect = EditorView.announce.of("Removed");
      const tr = view.state.update({
        ...view.state.replaceSelection(""),
        effects: effect,
        scrollIntoView: true,
        userEvent,
        annotations: Transaction.addToHistory.of(false),
      });
      expect(tr.newDoc.toString()).toBe("");
      expect(tr.annotation(Transaction.userEvent)).toBe(userEvent);
      expect(tr.scrollIntoView).toBe(true);
      expect(tr.effects).toContain(effect);
      view.dispatch(tr);
      expect(undoDepth(view.state)).toBe(0);
    },
  );

  it("does not drop another edit when removing multiple ranges", () => {
    const { view } = open("**甲** 和 ~~乙~~", 3);
    view.dispatch({
      changes: [
        { from: 2, to: 3 },
        { from: 10, to: 11 },
      ],
      userEvent: "delete.selection",
    });
    expect(editor.getValue()).toBe(" 和 ");
  });

  it.each(["input.type.compose", "input.type.compose.start", "input.paste"])(
    "leaves %s alone",
    (userEvent) => {
      const { view } = open("**甲**", 3, 2);
      view.dispatch({ ...view.state.replaceSelection(""), userEvent });
      expect(editor.getValue()).toBe("****");
    },
  );

  it("does not heal a DOM deletion during an active composition", () => {
    const { view } = open("**甲**", 3);
    view.contentDOM.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    expect(view.compositionStarted).toBe(true);
    view.dispatch({ changes: { from: 2, to: 3 }, userEvent: "input.type" });
    expect(editor.getValue()).toBe("****");
    view.contentDOM.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    editor.setValue("**甲**");
    view.dispatch({ selection: { anchor: 3 } });
    view.dispatch({ changes: { from: 2, to: 3 }, userEvent: "input.type" });
    expect(editor.getValue()).toBe("");
  });

  it("does not treat replacement input as deletion", () => {
    const { view } = open("**甲丙**", 4, 2);
    view.dispatch({ ...view.state.replaceSelection("乙"), userEvent: "input.type" });
    expect(editor.getValue()).toBe("**乙**");
  });

  it("leaves a mixed input.type correction intact even when the document shrinks", () => {
    const { view } = open("**甲乙** 丙", 4);
    view.dispatch({
      changes: [
        { from: 2, to: 4 },
        { from: 7, to: 8, insert: "丁" },
      ],
      userEvent: "input.type",
    });
    expect(editor.getValue()).toBe("**** 丁");
  });

  it.each(["live", "source"] as const)("keeps a literal deletion in %s", (mode) => {
    const { view } = open("**甲**", 3);
    editor.setMode(mode);
    view.dispatch({ changes: { from: 2, to: 3 }, userEvent: "input.type" });
    expect(editor.getValue()).toBe("****");
  });

  it("respects read-only protection for both deletion paths", () => {
    const { view, onChange } = open("**甲**", 3);
    editor.setReadOnly(true);
    for (const userEvent of ["input.type", "delete.backward"]) {
      view.dispatch({ changes: { from: 2, to: 3 }, userEvent });
    }
    expect(editor.getValue()).toBe("**甲**");
    expect(onChange).not.toHaveBeenCalled();
    expect(undoDepth(view.state)).toBe(0);
  });

  it("undoes the final cleanup separately from its neighboring edits across modes", () => {
    const { view } = open("**甲乙**", 4);
    press(view, "Backspace");
    press(view, "Backspace");
    expect(editor.getValue()).toBe("");
    view.dispatch({ ...view.state.replaceSelection("丙"), userEvent: "input.type" });
    editor.setMode("source");
    expect(undo(view)).toBe(true);
    expect(editor.getValue()).toBe("");
    expect(undo(view)).toBe(true);
    expect(editor.getValue()).toBe("**甲**");
    expect(view.state.selection.main.head).toBe(3);
    editor.setMode("pure");
    expect(redo(view)).toBe(true);
    expect(editor.getValue()).toBe("");
  });

  it("keeps an unparsed reverse input.type deletion literal", () => {
    const doc = "**甲乙**\n\n" + "正文 words **abc**.\n\n".repeat(5000) + "**丙丁**";
    const anchor = doc.length - 3;
    const { view } = open(doc, anchor, 3);
    expect(syntaxTree(view.state).length).toBeLessThan(anchor);
    view.dispatch({ ...view.state.replaceSelection(""), userEvent: "input.type" });
    expect(editor.getValue()).toBe("**甲丁**");
    expect(undo(view)).toBe(true);
    expect(editor.getValue()).toBe(doc);
    expect(view.state.selection.main).toMatchObject({ anchor, head: 3 });
  });
});
