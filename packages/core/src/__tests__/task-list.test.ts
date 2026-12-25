import { redo, undo, undoDepth } from "@codemirror/commands";
import { syntaxTreeAvailable } from "@codemirror/language";
import { EditorSelection, EditorState } from "@codemirror/state";
import { parseCode } from "@lezer/markdown";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createThatsWriteEditor } from "../create-editor.js";
import { createMarkdownParser, parseMarkdown } from "../markdown/markdown-language.js";
import {
  getEditorTaskProgress,
  getTaskProgress,
  setTaskCompletion,
  TASK_LIST_PLUGIN_NAME,
  taskListPlugin,
} from "../plugins/task-list-plugin.js";
import type { ThatsWriteEditorInstance, ThatsWriteEditorOptions } from "../types.js";

const editors: ThatsWriteEditorInstance[] = [];

function mount(initialValue: string, options: Partial<ThatsWriteEditorOptions> = {}) {
  const editor = createThatsWriteEditor({
    parent: document.body,
    initialValue,
    plugins: [taskListPlugin()],
    ...options,
  });
  editors.push(editor);
  return editor;
}

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
});

describe("GFM task progress", () => {
  it("ignores lookalikes, indented code and Markdown mounted inside fences", () => {
    const source = [
      "    - [x] indented",
      "```md\n- [ ] example\n```",
      "[x] paragraph\n\n`- [ ] inline`",
      "- [x]no space\n- [~] invalid\n- \\[ ] escaped",
      "> - [ ] real\n>   + [X] nested",
    ].join("\n\n");
    const parser = createMarkdownParser();
    const tree = parser.configure(parseCode({ codeParser: () => parser })).parse(source);
    expect(tree.resolveInner(source.indexOf("[ ]") + 1).name).toBe("TaskMarker");
    expect(getTaskProgress(source, tree)).toEqual({ done: 1, total: 2 });
    expect(getTaskProgress("", parseMarkdown(""))).toEqual({ done: 0, total: 0 });
  });

  it("counts and edits past the initial parse, then refreshes on external replacement", () => {
    const source = "- [x] start\n\n" + "paragraph\n\n".repeat(3000) + "- [ ] end";
    const editor = mount(source);
    const { view } = editor;
    expect(syntaxTreeAvailable(view.state)).toBe(false);
    expect(getEditorTaskProgress(view)).toEqual({ done: 1, total: 2 });
    view.dispatch({ selection: { anchor: source.length } });
    expect(setTaskCompletion(view, true)).toBe(true);
    expect(editor.getValue()).toBe(source.replace("[ ] end", "[x] end"));
    expect(getEditorTaskProgress(view)).toEqual({ done: 2, total: 2 });
    editor.setValue("- [ ] replacement", { resetHistory: true });
    expect(getEditorTaskProgress(view)).toEqual({ done: 0, total: 1 });
  });
});

describe("Task completion", () => {
  it.each(["pure", "live", "source"] as const)(
    "changes only selected markers in %s and preserves the backward selection across modes and history",
    (initialMode) => {
      const source = [
        "1) [ ] **准备** [ ]",
        "   * [X] already",
        "   * [ ]\t`[x]`",
        "2) [x] done",
        "",
        "~~~md",
        "- [ ] example",
        "~~~",
        "",
        "> + [ ] 🚀",
        "",
        "- [ ] excluded",
      ].join("\n");
      const expected = source
        .replace("1) [ ]", "1) [x]")
        .replace("   * [ ]", "   * [x]")
        .replace("+ [ ]", "+ [x]");
      const onChange = vi.fn();
      const editor = mount(source, { initialMode, onChange });
      const { view } = editor;
      const selection = { anchor: source.indexOf("- [ ] excluded"), head: source.indexOf("准备") };
      view.dispatch({ selection });
      expect(getEditorTaskProgress(view)).toEqual({ done: 2, total: 6 });
      expect(setTaskCompletion(view, true)).toBe(true);
      expect(editor.getValue()).toBe(expected);
      expect(view.state.selection.main).toMatchObject(selection);
      expect(getEditorTaskProgress(view)).toEqual({ done: 5, total: 6 });
      expect(setTaskCompletion(view, true)).toBe(false);
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(undoDepth(view.state)).toBe(1);

      editor.setMode("live");
      editor.setMode("source");
      expect(view.contentDOM.querySelector(".tw-task-checkbox")).toBeNull();
      expect(view.state.selection.main).toMatchObject(selection);
      expect(undo(view)).toBe(true);
      expect(editor.getValue()).toBe(source);
      expect(view.state.selection.main).toMatchObject(selection);
      editor.setMode("pure");
      expect(redo(view)).toBe(true);
      expect(editor.getValue()).toBe(expected);
      expect(view.state.selection.main).toMatchObject(selection);
      expect(setTaskCompletion(view, false)).toBe(true);
      expect(editor.getValue()).toBe(source.replace("* [X]", "* [ ]").replace("2) [x]", "2) [ ]"));
      expect(undoDepth(view.state)).toBe(2);
    },
  );

  it("targets only the caret line, including inside a marker, and skips continuation lines", () => {
    const source = "- [ ] parent\n  continuation [ ]\n  - [ ] child";
    const editor = mount(source);
    const { view } = editor;
    view.dispatch({ selection: { anchor: source.indexOf("continuation") } });
    expect(setTaskCompletion(view, true)).toBe(false);
    expect(undoDepth(view.state)).toBe(0);
    const anchor = source.lastIndexOf("[ ]") + 1;
    view.dispatch({ selection: { anchor } });
    expect(setTaskCompletion(view, true)).toBe(true);
    expect(editor.getValue()).toBe(source.replace("[ ] child", "[x] child"));
    expect(view.state.selection.main.head).toBe(anchor);
  });

  it("preserves secondary ranges without editing their lines", () => {
    const source = "- [ ] one\n- [ ] two";
    const { view } = mount(source, {
      plugins: [
        taskListPlugin(),
        { name: "multi", cmExtensions: [EditorState.allowMultipleSelections.of(true)] },
      ],
    });
    const selection = EditorSelection.create(
      [EditorSelection.cursor(0), EditorSelection.range(source.length, source.indexOf("two"))],
      1,
    );
    view.dispatch({ selection });
    expect(setTaskCompletion(view, true)).toBe(true);
    expect(view.state.doc.toString()).toBe("- [ ] one\n- [x] two");
    expect(view.state.selection.eq(selection)).toBe(true);
  });

  it("gates writes on hot plugin and read-only changes while keeping native checkboxes", () => {
    const source = "- [ ] item";
    const editor = mount(source, { plugins: [] });
    const { view } = editor;
    const checkbox = () => view.contentDOM.querySelector<HTMLInputElement>(".tw-task-checkbox")!;
    expect(taskListPlugin().name).toBe(TASK_LIST_PLUGIN_NAME);
    expect(setTaskCompletion(view, true)).toBe(false);
    expect(checkbox().checked).toBe(false);
    editor.setReadOnly(true);
    editor.setPlugins([taskListPlugin()]);
    expect(checkbox().disabled).toBe(true);
    expect(setTaskCompletion(view, true)).toBe(false);
    expect(getEditorTaskProgress(view)).toEqual({ done: 0, total: 1 });
    expect(undoDepth(view.state)).toBe(0);
    editor.setReadOnly(false);
    expect(setTaskCompletion(view, true)).toBe(true);
    editor.setPlugins([]);
    expect(setTaskCompletion(view, false)).toBe(false);
    expect(checkbox().checked).toBe(true);
    expect(undo(view)).toBe(true);
    expect(editor.getValue()).toBe(source);
    checkbox().click();
    expect(editor.getValue()).toBe("- [x] item");
    expect(getEditorTaskProgress(view)).toEqual({ done: 1, total: 1 });
  });
});
