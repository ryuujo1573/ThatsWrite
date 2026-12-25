import { redo, redoDepth, undo, undoDepth } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { describe, expect, it, vi } from "vitest";
import { createThatsWriteEditor } from "../create-editor.js";
import { calloutPlugin, insertCallout } from "../plugins/callout-plugin.js";
import { insertCodeBlock } from "../plugins/keymap-and-commands.js";
import { getEditorHeadings, insertHeadingLink, outlinePlugin } from "../plugins/outline-plugin.js";
import { insertTable, tableEditingPlugin } from "../plugins/table-editing-plugin.js";

const actions: [string, (view: EditorView) => boolean][] = [
  ["table", insertTable],
  ["math", (view) => insertCodeBlock(view, "math")],
  ["callout", (view) => insertCallout(view, "TIP")],
  ["section link", (view) => insertHeadingLink(view, getEditorHeadings(view)[0]!)],
];

describe("selection on history replay", () => {
  it.each(actions)("restores both selections for %s even after removing the plugin", (_, run) => {
    const onChange = vi.fn();
    const updates = vi.fn();
    const editor = createThatsWriteEditor({
      parent: document.body,
      initialValue: "正文\n\n# 后续章节",
      plugins: [calloutPlugin(), tableEditingPlugin(), outlinePlugin()],
      onChange,
    });
    try {
      const { view } = editor;
      const original = editor.getValue();
      view.dispatch({ selection: { anchor: 2, head: 0 } });
      const before = view.state.selection;
      expect(run(view)).toBe(true);
      const after = view.state.selection;
      const result = editor.getValue();
      expect(result).toContain("# 后续章节");
      view.dispatch({ selection: { anchor: view.state.doc.length } });
      editor.setPlugins([
        { name: "observe", cmExtensions: [EditorView.updateListener.of(updates)] },
      ]);
      for (const mode of ["source", "live", "pure"] as const) {
        editor.setMode(mode);
        updates.mockClear();
        onChange.mockClear();
        expect(undo(view)).toBe(true);
        expect(editor.getValue()).toBe(original);
        expect(view.state.selection.eq(before)).toBe(true);
        expect(undoDepth(view.state)).toBe(0);
        expect(redoDepth(view.state)).toBe(1);
        expect(redo(view)).toBe(true);
        expect(editor.getValue()).toBe(result);
        expect(view.state.selection.eq(after)).toBe(true);
        expect(undoDepth(view.state)).toBe(1);
        expect(redoDepth(view.state)).toBe(0);
        expect(onChange.mock.calls).toEqual([[original], [result]]);
        expect(updates).toHaveBeenCalledTimes(2);
      }
    } finally {
      editor.destroy();
    }
  });

  it("resumes inside a formula after redo and keeps the following title intact", () => {
    const editor = createThatsWriteEditor({ parent: document.body, initialValue: "# 下文" });
    try {
      const { view } = editor;
      expect(insertCodeBlock(view, "math")).toBe(true);
      expect(undo(view)).toBe(true);
      expect(redo(view)).toBe(true);
      view.dispatch({ ...view.state.replaceSelection("x"), userEvent: "input.type" });
      expect(editor.getValue()).toBe("```math\nx\n```\n# 下文");
    } finally {
      editor.destroy();
    }
  });
});
