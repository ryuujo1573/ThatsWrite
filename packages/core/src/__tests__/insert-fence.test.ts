import { redo, redoDepth, undo, undoDepth } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createThatsWriteEditor } from "../create-editor.js";
import { documentSnapshot } from "../markdown/document-snapshot.js";
import { highlightPlugin } from "../plugins/highlight-plugin.js";
import { insertCodeBlock } from "../plugins/keymap-and-commands.js";
import type { EditorMode, ThatsWriteEditorInstance } from "../types.js";

let editor: ThatsWriteEditorInstance;

// Delimit a backwards selection, or a caret when the delimiters are adjacent.
function mount(marked: string, initialMode: EditorMode = "pure") {
  const head = marked.indexOf("«");
  const anchor = marked.indexOf("»") - 1;
  const initialValue = marked.replace("«", "").replace("»", "");
  const onChange = vi.fn();
  editor = createThatsWriteEditor({ parent: document.body, initialMode, initialValue, onChange });
  const { view } = editor;
  view.dispatch({ selection: { anchor, head } });
  return { view, initialValue, onChange };
}

afterEach(() => {
  editor?.destroy();
  vi.restoreAllMocks();
});

function expectRejected(language = "math") {
  const { view } = editor;
  const before = view.state;
  const dispatch = vi.spyOn(view, "dispatch");
  expect(insertCodeBlock(view, language)).toBe(false);
  expect(dispatch).not.toHaveBeenCalled();
  expect(view.state).toBe(before);
  dispatch.mockRestore();
}

describe("insertCodeBlock boundaries", () => {
  it.each(["pure", "live", "source"] as const)(
    "protects JS and following sections in %s",
    (mode) => {
      const { view, initialValue, onChange } = mount(
        "```js\nconst x = «1»\nconst y = 2\n```\n\n# 后文\n\n- [ ] 发布",
        mode,
      );
      const selection = view.state.selection;
      view.dispatch(view.state.replaceSelection("42"));
      expect(undo(view)).toBe(true);
      expect(view.state.selection.eq(selection)).toBe(true);
      onChange.mockClear();
      expectRejected();
      expectRejected("");
      expect(onChange).not.toHaveBeenCalled();
      expect(editor.getValue()).toBe(initialValue);
      expect(undoDepth(view.state)).toBe(0);
      expect(redoDepth(view.state)).toBe(1);
      expect(redo(view)).toBe(true);
      expect(editor.getValue()).toBe(initialValue.replace("x = 1", "x = 42"));
    },
  );

  it.each([
    "```«ts»\nbody\n```",
    "~~~~js\n«»body\n~~~~",
    "before\n\n«```js\nabc»\ndef\n```",
    "```ts\na«bc\n```\n\naft»er",
    "    «»code\n    rest",
    "    abc\n    d«e»f",
    "a|b\n---|---\n«1»|2\n3|4",
    "| A | B |\n|---|---|\n«»| 1 | 2 |",
    "«intro\n\na|b\n---|---\n1»|2",
    "- [ ] parent\n  «- [ ] child»\n  - [ ] next",
    "1. first\n\n   second «paragraph»\n2. next",
    "> first\n> «quoted»\n> last",
    "<pre>\n«secret»\n</pre>",
    "Title\n«=»==",
    "a **across\nli«ne»s** and text",
    "a `across\n«lines` and» text",
    "a [«link»](https://example.com)",
    "before\n\n```js\nunfinished«»",
    "<pre>\nunfinished«»",
    "prefix «»~~~js\ntext\n\n# After",
    "prefix «»<pre>\ntext\n\n# After",
  ])("does not split or expose structured content in %j", (marked) => {
    mount(marked);
    expectRejected();
  });

  it("guards read-only and invalid language labels without writing", () => {
    mount("a«b»c");
    expectRejected("js\n# new heading");
    expectRejected("js\rclose");
    expectRejected("js`");
    editor.setReadOnly(true);
    expectRejected("ts");
  });

  it("uses the complete active grammar at the unparsed end of a long document", () => {
    const intro = "正文 words **abc**.\n\n".repeat(5000);
    const { view, initialValue } = mount(intro + "~~~ts\n«code»\n~~~\n\n==text==\n\nend");
    editor.setPlugins([highlightPlugin()]);
    expect(syntaxTree(view.state).length).toBeLessThan(intro.length);
    expectRejected();
    view.dispatch({ selection: { anchor: initialValue.lastIndexOf("text") + 1 } });
    expectRejected();
    view.dispatch({ selection: { anchor: initialValue.length } });
    expect(insertCodeBlock(view, "math")).toBe(true);
    expect(editor.getValue()).toBe(initialValue + "\n```math\n\n```\n");
    expect(undo(view)).toBe(true);
    expect(editor.getValue()).toBe(initialValue);
  });
});

describe("insertCodeBlock success", () => {
  it.each([
    ["«»", "flowchart LR\n  A --> B"],
    ["«graph TD\nA-->C»", "graph TD\nA-->C"],
  ])("uses a normalized starter only for an empty selection in %j", (marked, body) => {
    const { view, initialValue } = mount(marked);
    const before = view.state.selection;
    expect(insertCodeBlock(view, "mermaid", "flowchart LR\r\n  A --> B")).toBe(true);
    const expected = "```mermaid\n" + body + "\n```\n";
    expect(editor.getValue()).toBe(expected);
    expect(view.state.selection.main.head).toBe(expected.lastIndexOf("\n```"));
    expect(undoDepth(view.state)).toBe(1);
    expect(undo(view)).toBe(true);
    expect(view.state.selection.eq(before)).toBe(true);
    expect(editor.getValue()).toBe(initialValue);
    expect(redo(view)).toBe(true);
    expect(editor.getValue()).toBe(expected);
  });

  it("appends a second independent fence after an existing closing marker", () => {
    const { view, initialValue } = mount("~~~ts\nx\n~~~«»");
    expect(insertCodeBlock(view, "math")).toBe(true);
    expect(editor.getValue()).toBe(initialValue + "\n```math\n\n```\n");
    const blocks = documentSnapshot(view.state).tree.topNode.getChildren("FencedCode");
    expect(blocks).toHaveLength(2);
    expect(blocks[0]!.to).toBe(initialValue.length);
    expect(blocks[1]!.from).toBe(initialValue.length + 1);
    expect(blocks[1]!.getChildren("CodeMark")).toHaveLength(2);
    expect(view.state.selection.main.head).toBe(blocks[1]!.lastChild!.from - 1);
    expect(undo(view)).toBe(true);
    expect(editor.getValue()).toBe(initialValue);
  });

  it("isolates the new fence from typing and keeps neighboring blocks intact", () => {
    const before = "```ts\nx\n```\n\n";
    const after = "\n\na|b\n---|---\n1|2";
    const { view, initialValue } = mount(before + "«»" + after);
    view.dispatch({ ...view.state.replaceSelection("甲"), userEvent: "input.type" });
    const typed = view.state.selection;
    expect(insertCodeBlock(view, "math")).toBe(true);
    expect(editor.getValue()).toBe(before + "甲\n```math\n\n```\n" + after);
    const root = documentSnapshot(view.state).tree.topNode;
    expect(root.getChildren("FencedCode")).toHaveLength(2);
    expect(root.getChildren("Table")).toHaveLength(1);
    expect(undoDepth(view.state)).toBe(2);
    expectRejected();
    expect(undo(view)).toBe(true);
    expect(view.state.selection.eq(typed)).toBe(true);
    expect(editor.getValue()).toBe(before + "甲" + after);
    expect(undo(view)).toBe(true);
    expect(editor.getValue()).toBe(initialValue);
  });

  it.each([
    ["«»", "math", "```math\n\n```\n"],
    ["«»# 后文", "", "```\n\n```\n# 后文"],
    ["前«»后", "ts", "前\n```ts\n\n```\n后"],
    ["前«甲\n乙»后", "math", "前\n```math\n甲\n乙\n```\n后"],
    ["开头\n\n«»\n后文", "", "开头\n\n```\n\n```\n\n后文"],
    ["«**整段**»", "md", "```md\n**整段**\n```\n"],
    ["«a|b\n---|---\n1|2»", "md", "```md\na|b\n---|---\n1|2\n```\n"],
    ["«~~~~js\nx\n~~~~»", "md", "```md\n~~~~js\nx\n~~~~\n```\n"],
  ])("wraps %j once, preserving the selected body and undo direction", (marked, lang, expected) => {
    const { view, initialValue, onChange } = mount(marked);
    const before = view.state.selection;
    const dispatch = vi.spyOn(view, "dispatch");
    expect(insertCodeBlock(view, lang)).toBe(true);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledExactlyOnceWith(expected);
    expect(editor.getValue()).toBe(expected);
    const blocks = documentSnapshot(view.state).tree.topNode.getChildren("FencedCode");
    expect(blocks).toHaveLength(1);
    const marks = blocks[0]!.getChildren("CodeMark");
    expect(marks).toHaveLength(2);
    expect(view.state.selection.main.head).toBe(marks[1]!.from - 1);
    expect(undoDepth(view.state)).toBe(1);
    editor.setMode("source");
    expect(undo(view)).toBe(true);
    expect(editor.getValue()).toBe(initialValue);
    expect(view.state.selection.eq(before)).toBe(true);
    expect(redo(view)).toBe(true);
    expect(editor.getValue()).toBe(expected);
  });

  it("nests an entire longer fence without swallowing the following heading or task", () => {
    const inner = "````ts\n  value\n```\n\n`````";
    const after = "\n\n# 后文\n\n- [ ] 发布";
    const { view, initialValue } = mount("前文\n\n«" + inner + "»" + after);
    expect(insertCodeBlock(view, "md")).toBe(true);
    expect(editor.getValue()).toBe("前文\n\n``````md\n" + inner + "\n``````\n" + after);
    const root = documentSnapshot(view.state).tree.topNode;
    expect(root.getChildren("FencedCode")).toHaveLength(1);
    expect(root.getChild("ATXHeading1")).not.toBeNull();
    expect(root.getChild("BulletList")?.getChild("ListItem")?.getChild("Task")?.name).toBe("Task");
    expect(undo(view)).toBe(true);
    expect(editor.getValue()).toBe(initialValue);
  });
});
