import { deleteCharBackward, redo, undo, undoDepth } from "@codemirror/commands";
import { forceParsing, syntaxTree } from "@codemirror/language";
import { afterEach, describe, expect, it } from "vitest";
import { createThatsWriteEditor } from "../create-editor.js";
import { highlightPlugin } from "../plugins/highlight-plugin.js";
import type { ThatsWriteEditorInstance } from "../types.js";

const intro = "正文 words **abc**.\n\n".repeat(5000);
let editor: ThatsWriteEditorInstance;

afterEach(() => {
  editor?.destroy();
});

function switchGrammar(source: string, anchor: number, head = anchor) {
  editor = createThatsWriteEditor({
    parent: document.body,
    initialValue: source,
    initialMode: "pure",
  });
  const { view } = editor;
  view.dispatch({ selection: { anchor, head }, scrollIntoView: true });
  forceParsing(view, source.length, 1000);
  expect(syntaxTree(view.state).length).toBe(source.length);

  editor.setPlugins([highlightPlugin()]);
  // Reproduce the very first edit before the background parser reaches the caret.
  expect(syntaxTree(view.state).length).toBeLessThan(Math.max(anchor, head));
  expect(editor.getValue()).toBe(source);
  expect(view.state.selection.main.anchor).toBe(anchor);
  expect(view.state.selection.main.head).toBe(head);
  expect(undoDepth(view.state)).toBe(0);
  return view;
}

describe("Pure Edit after a Markdown grammar switch", () => {
  it.each([
    ["js", "- [ ] ", "literal"],
    ["tree", "- ", "branch"],
  ])("keeps literal prefixes on the first Backspace inside a %s fence", (lang, prefix, text) => {
    const start = intro + "```" + lang + "\n";
    const source = start + prefix + text + "\n```";
    const pos = start.length + prefix.length;
    const view = switchGrammar(source, pos);
    const event = new KeyboardEvent("keydown", {
      key: "Backspace",
      bubbles: true,
      cancelable: true,
    });
    view.contentDOM.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);

    const expected = source.slice(0, pos - 1) + source.slice(pos);
    expect(editor.getValue().slice(start.length)).toBe(expected.slice(start.length));
    expect(editor.getValue()).toBe(expected);
    expect(view.state.selection.main.head).toBe(pos - 1);
    expect(undoDepth(view.state)).toBe(1);
    expect(undo(view)).toBe(true);
    expect(editor.getValue()).toBe(source);
    expect(view.state.selection.main.head).toBe(pos);
    expect(redo(view)).toBe(true);
    expect(editor.getValue()).toBe(expected);
  });

  it.each([
    ["#", " "],
    ["==x=", "="],
  ])("does not escape input after %s in an unparsed math fence", (line, insert) => {
    const start = intro + "```math\n" + line;
    const source = start + "\n```";
    const view = switchGrammar(source, start.length);
    view.dispatch({ ...view.state.replaceSelection(insert), userEvent: "input.type" });
    expect(editor.getValue().slice(intro.length)).toBe("```math\n" + line + insert + "\n```");
    expect(view.state.selection.main.head).toBe(start.length + 1);
    expect(undo(view)).toBe(true);
    expect(editor.getValue()).toBe(source);
    expect(view.state.selection.main.head).toBe(start.length);
  });

  it("keeps a reverse deletion literal if only the first wrapper has been parsed", () => {
    const source = "**abc**\n\n" + intro + "**xyz**";
    const anchor = source.length - 3;
    const head = 3;
    const view = switchGrammar(source, anchor, head);
    expect(deleteCharBackward(view)).toBe(true);
    expect(editor.getValue()).toBe(source.slice(0, head) + source.slice(anchor));
    expect(view.state.selection.main.head).toBe(head);
    expect(undo(view)).toBe(true);
    expect(editor.getValue()).toBe(source);
    expect(view.state.selection.main.anchor).toBe(anchor);
    expect(view.state.selection.main.head).toBe(head);
  });

  it("resumes normal Pure Edit healing after parsing reaches a real task", () => {
    const source = intro + "- [ ] task";
    const view = switchGrammar(source, intro.length + 6);
    expect(forceParsing(view, source.length, 1000)).toBe(true);
    expect(deleteCharBackward(view)).toBe(true);
    expect(editor.getValue()).toBe(intro + "task");
    expect(view.state.selection.main.head).toBe(intro.length);
  });

  it("still escapes parsed text near the start while the end is pending", () => {
    const source = "#\n\n" + intro;
    const view = switchGrammar(source, source.length);
    view.dispatch({ selection: { anchor: 1 } });
    expect(syntaxTree(view.state).length).toBeLessThan(source.length);
    view.dispatch({ ...view.state.replaceSelection(" "), userEvent: "input.type" });
    expect(editor.getValue()).toBe("\\# \n\n" + intro);
    expect(view.state.selection.main.head).toBe(3);
  });

  it("checks the changed ranges even when the primary caret is in parsed text", () => {
    const start = intro + "```math\n#";
    const source = start + "\n```";
    const view = switchGrammar(source, start.length);
    view.dispatch({ selection: { anchor: 0 } });
    view.dispatch({ changes: { from: start.length, insert: " " }, userEvent: "input.type" });
    expect(editor.getValue()).toBe(start + " \n```");
    expect(view.state.selection.main.head).toBe(0);
  });
});
