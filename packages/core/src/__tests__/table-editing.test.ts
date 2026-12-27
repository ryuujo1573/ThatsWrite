import { redo, redoDepth, undo, undoDepth } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import { Transaction } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createThatsWriteEditor } from "../create-editor.js";
import { documentSnapshot } from "../markdown/document-snapshot.js";
import {
  insertTable,
  TABLE_EDITING_PLUGIN_NAME,
  tableEditingPlugin,
} from "../plugins/table-editing-plugin.js";
import type { ThatsWriteEditorInstance } from "../types.js";

const editors: ThatsWriteEditorInstance[] = [];
const basic = "| 字段 | 说明 |\n| :--- | ---: |\n| 值 | 备注 |";

function mount(initialValue: string, enabled = true) {
  const editor = createThatsWriteEditor({
    parent: document.body,
    initialValue,
    plugins: enabled ? [tableEditingPlugin()] : [],
  });
  editors.push(editor);
  return editor;
}

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
});

function press(view: EditorView, options: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", {
    key: "Tab",
    keyCode: 9,
    bubbles: true,
    cancelable: true,
    ...options,
  });
  view.contentDOM.dispatchEvent(event);
  return event.defaultPrevented;
}

function selected(view: EditorView) {
  const { from, to } = view.state.selection.main;
  return view.state.doc.sliceString(from, to);
}

describe("GFM table navigation", () => {
  it.each(["pure", "live"] as const)("moves both ways across alignment in %s", (mode) => {
    const source = "前言🌈\n\n城市 | 图标 | 说明\n:--- | :---: | ---:\n|  上海 | 🐱 | **好** |";
    const editor = mount(source);
    const { view } = editor;
    editor.setMode(mode);
    view.dispatch({ selection: { anchor: source.indexOf("城市") } });
    expect(press(view, { shiftKey: true })).toBe(false);
    for (const value of ["图标", "说明", "上海", "🐱", "**好**"]) {
      expect(press(view)).toBe(true);
      expect(selected(view)).toBe(value);
    }
    for (const value of ["🐱", "上海", "说明", "图标", "城市"]) {
      expect(press(view, { shiftKey: true })).toBe(true);
      expect(selected(view)).toBe(value);
    }
    expect(editor.getValue()).toBe(source);
    expect(undoDepth(view.state)).toBe(0);
  });

  it("keeps escaped pipes, even backslashes and empty slots at UTF-16 offsets", () => {
    const source = "甲|乙|丙|丁\n---|---|---|---\n|👋\\|你\\\\||   |尾巴|";
    const { view } = mount(source);
    view.dispatch({ selection: { anchor: source.indexOf("丁") } });
    expect(press(view)).toBe(true);
    expect(selected(view)).toBe("👋\\|你\\\\");
    expect(press(view)).toBe(true);
    expect(view.state.selection.main.head).toBe(source.indexOf("||") + 1);
    expect(press(view)).toBe(true);
    expect(view.state.selection.main.head).toBe(source.indexOf("   ") + 1);
    expect(press(view)).toBe(true);
    expect(selected(view)).toBe("尾巴");
    expect(press(view, { shiftKey: true })).toBe(true);
    view.dispatch(view.state.replaceSelection("填写"));
    expect(view.state.doc.toString()).toBe(source.replace("   ", " 填写  "));
  });

  it.each([
    ["a | b\n--- | ---\nx | y", ""],
    ["|a|b\n:---|---:\n|c|d", "\n"],
    ["a|b|\n---|---|\nx|y|", "\n\n后文"],
    ["|a|b|\n|:-:|--:|", "\n# 另一节"],
    ["|a|b|\n|---|---|\n|  |  |   ", "\n"],
  ])("appends at the actual table end in %j, preserving %j", (source, tail) => {
    const editor = mount(source + tail);
    const { view } = editor;
    const anchor = source.includes(":-:") ? source.indexOf("b") : source.length;
    view.dispatch({ selection: { anchor } });
    expect(press(view)).toBe(true);
    expect(editor.getValue()).toBe(source + "\n|  |  |" + tail);
    expect(view.state.selection.main.head).toBe(source.length + 3);
    expect(view.state.selection.main.empty).toBe(true);
    expect(press(view)).toBe(true);
    expect(view.state.selection.main.head).toBe(source.length + 6);
    expect(undoDepth(view.state)).toBe(1);
    editor.setMode("source");
    expect(undo(view)).toBe(true);
    expect(editor.getValue()).toBe(source + tail);
    expect(view.state.selection.main.head).toBe(anchor);
    expect(redo(view)).toBe(true);
    expect(editor.getValue()).toBe(source + "\n|  |  |" + tail);
  });

  it("retains both sides of a Tab append across mode and plugin changes", () => {
    const editor = mount(basic);
    const { view } = editor;
    const head = basic.indexOf("备注");
    view.dispatch({ selection: { anchor: head + 2, head } });
    const before = view.state.selection;
    expect(press(view)).toBe(true);
    const after = view.state.selection;
    expect(after.main.head).toBe(basic.length + 3);
    view.dispatch({ selection: { anchor: 0 } });
    editor.setPlugins([]);
    for (const mode of ["source", "live", "pure"] as const) {
      editor.setMode(mode);
      expect(undo(view)).toBe(true);
      expect(view.state.selection.eq(before)).toBe(true);
      expect(editor.getValue()).toBe(basic);
      expect(redoDepth(view.state)).toBe(1);
      expect(redo(view)).toBe(true);
      expect(view.state.selection.eq(after)).toBe(true);
      expect(editor.getValue()).toBe(basic + "\n|  |  |");
      expect(undoDepth(view.state)).toBe(1);
      expect(press(view)).toBe(false);
    }
    editor.setPlugins([tableEditingPlugin()]);
    expect(undo(view)).toBe(true);
    expect(view.state.selection.eq(before)).toBe(true);
    expect(redo(view)).toBe(true);
    expect(view.state.selection.eq(after)).toBe(true);
    expect(press(view)).toBe(true);
    expect(view.state.selection.main.head).toBe(basic.length + 6);
    expect(undoDepth(view.state)).toBe(1);
  });

  it("maps a table history event through unrecorded changes on both branches", () => {
    const editor = mount(basic);
    const { view } = editor;
    const head = basic.indexOf("备注");
    view.dispatch({ selection: { anchor: head + 2, head } });
    expect(press(view)).toBe(true);
    const prefix = "🌳前言\n\n";
    const prepend = () =>
      view.dispatch({
        changes: { from: 0, insert: prefix },
        annotations: Transaction.addToHistory.of(false),
      });
    prepend();
    expect(undo(view)).toBe(true);
    expect(view.state.selection.main.head).toBe(prefix.length + head);
    prepend();
    const shifted = prefix + prefix + basic;
    for (let i = 0; i < 3; i++) {
      expect(redo(view)).toBe(true);
      expect(editor.getValue()).toBe(shifted + "\n|  |  |");
      expect(view.state.selection.main.head).toBe(shifted.length + 3);
      expect(undo(view)).toBe(true);
      expect(editor.getValue()).toBe(shifted);
      expect(view.state.selection.main.head).toBe(prefix.length * 2 + head);
      expect(view.state.selection.main.anchor).toBe(prefix.length * 2 + head + 2);
    }
  });

  it("keeps three-column indentation and isolates each append from typing", () => {
    const source = "  | a | b | c |\n  | --- | --- | --- |\n  | x | y | z |";
    const { view } = mount(source);
    view.dispatch({ selection: { anchor: source.indexOf("z") } });
    view.dispatch({ ...view.state.replaceSelection("字"), userEvent: "input.type" });
    expect(press(view)).toBe(true);
    for (let i = 0; i < 3; i++) expect(press(view)).toBe(true);
    const row = "\n  |  |  |  |";
    const typed = source.replace("z", "字z");
    expect(view.state.doc.toString()).toBe(typed + row + row);
    expect(undoDepth(view.state)).toBe(3);
    expect(undo(view)).toBe(true);
    expect(view.state.doc.toString()).toBe(typed + row);
    expect(undo(view)).toBe(true);
    expect(view.state.doc.toString()).toBe(typed);
  });

  it("moves from an empty single-column header and appends a single empty cell", () => {
    const source = "|  |\n| :-- |\n|值|";
    const { view } = mount(source);
    expect(press(view)).toBe(true);
    expect(selected(view)).toBe("值");
    expect(press(view)).toBe(true);
    expect(view.state.doc.toString()).toBe(source + "\n|  |");
    expect(press(view, { shiftKey: true })).toBe(true);
    expect(selected(view)).toBe("值");
    expect(press(view, { shiftKey: true })).toBe(true);
    expect(view.state.selection.main.head).toBe(2);
  });

  it("invalidates navigation and highlighting if another row becomes ragged", () => {
    const { view } = mount(basic);
    const active = () =>
      view.dom.querySelector<HTMLInputElement>(".tw-table-active-cell input")?.value;
    expect(press(view)).toBe(true);
    expect(active()).toBe("说明");
    view.dispatch({ changes: { from: basic.length, insert: " 多余 |" } });
    expect(active()).toBeUndefined();
    expect(press(view)).toBe(false);
    expect(undo(view)).toBe(true);
    expect(press(view)).toBe(true);
    expect(selected(view)).toBe("值");
  });

  it("respects CodeMirror Escape then Tab, and persistent tab focus mode", () => {
    const { view } = mount(basic);
    view.dispatch({ selection: { anchor: 2 } });
    press(view, { key: "Escape", keyCode: 27 });
    expect(press(view)).toBe(false);
    expect(view.state.selection.main.head).toBe(2);
    view.setTabFocusMode(true);
    expect(press(view)).toBe(false);
    view.setTabFocusMode(false);
    expect(press(view)).toBe(true);
    expect(selected(view)).toBe("说明");
  });

  it.each([
    ["pure", "字段", "说明", false],
    ["live", "字段", "说明", true],
    ["pure", "值", "备注", false],
    ["live", "值", "备注", false],
  ] as const)(
    "lets one Escape release Tab in %s from %s → %s (shift %s)",
    (mode, start, target, shiftKey) => {
      const editor = mount(basic);
      const { view } = editor;
      editor.setMode(mode);
      view.dispatch({ selection: { anchor: basic.indexOf(start) } });
      expect(press(view)).toBe(true);
      expect(selected(view)).toBe(target);
      const { head } = view.state.selection.main;
      expect(press(view, { key: "Escape", keyCode: 27 })).toBe(true);
      expect(view.state.selection.main.empty).toBe(true);
      expect(view.state.selection.main.head).toBe(head);
      expect(press(view, { shiftKey })).toBe(false);
      expect(view.state.selection.main.head).toBe(head);
      expect(editor.getValue()).toBe(basic);
      expect(undoDepth(view.state)).toBe(0);
    },
  );

  it("restores table navigation after CM's temporary focus mode expires or another key is pressed", () => {
    const { view } = mount(basic);
    expect(press(view)).toBe(true);
    const clock = vi.spyOn(Date, "now").mockReturnValue(10000);
    try {
      press(view, { key: "Escape", keyCode: 27 });
      expect(press(view)).toBe(false);
      clock.mockReturnValue(12001);
      expect(press(view)).toBe(true);
      expect(selected(view)).toBe("值");
      press(view, { key: "Escape", keyCode: 27 });
      press(view, { key: "ArrowLeft", keyCode: 37 });
      expect(press(view)).toBe(true);
      expect(selected(view)).toBe("备注");
    } finally {
      clock.mockRestore();
    }
  });

  it("leaves IME, modified keys, alignment, and cross-cell selections alone", () => {
    const { view } = mount(basic);
    view.dispatch({ selection: { anchor: 2 } });
    for (const option of [
      { isComposing: true },
      { keyCode: 229 },
      { altKey: true },
      { ctrlKey: true },
      { metaKey: true },
    ]) {
      expect(press(view, option)).toBe(false);
      expect(view.state.selection.main.head).toBe(2);
    }
    for (const selection of [
      { anchor: basic.indexOf("---") },
      { anchor: basic.indexOf("说明"), head: 2 },
      { anchor: 2, head: basic.indexOf("值") },
    ]) {
      view.dispatch({ selection });
      const before = view.state.selection;
      expect(press(view)).toBe(false);
      expect(press(view, { shiftKey: true })).toBe(false);
      expect(view.state.selection.eq(before)).toBe(true);
    }
  });

  it("only requests temporary focus for plain Escape on an editable, selected cell", () => {
    const source = "正文\n\n" + basic;
    const editor = mount(source);
    const { view } = editor;
    const focus = vi.spyOn(view, "setTabFocusMode");
    const start = source.indexOf("字段");
    const escape = (anchor: number, head: number, options: KeyboardEventInit = {}) => {
      view.dispatch({ selection: { anchor, head } });
      press(view, { key: "Escape", keyCode: 27, ...options });
    };
    escape(0, 2);
    escape(start, source.indexOf("说明"));
    for (const options of [
      { isComposing: true },
      { keyCode: 229 },
      { ctrlKey: true },
      { altKey: true },
      { metaKey: true },
      { shiftKey: true },
    ])
      escape(start, start + 2, options);
    editor.setReadOnly(true);
    escape(start, start + 2);
    editor.setReadOnly(false);
    editor.setMode("source");
    escape(start, start + 2);
    expect(focus).not.toHaveBeenCalled();
    editor.setMode("live");
    escape(start + 2, start);
    expect(focus).toHaveBeenCalledExactlyOnceWith(2000);
    expect(view.state.selection.main.head).toBe(start);
    expect(press(view)).toBe(false);
    expect(editor.getValue()).toBe(source);
    focus.mockRestore();
  });

  it.each([
    "a|b\n不是表格",
    "a|b\n---|---|---\n1|2",
    "a|b\n---|---\n1|2|3",
    "a|b\n---|---\n1",
    "a|b\n---|---\n1|2\n纯文字",
    "```markdown\na|b\n---|---\n1|2\n```",
    "    a|b\n    ---|---\n    1|2",
    "> a|b\n> ---|---\n> 1|2",
    basic + "\n\na|b",
  ])("does not capture Tab on ambiguous or non-table text in %j", (source) => {
    const { view } = mount(source);
    view.dispatch({ selection: { anchor: source.lastIndexOf("b") } });
    expect(view.dom.querySelector(".tw-table-active-cell")).toBeNull();
    const before = view.state;
    expect(press(view)).toBe(false);
    expect(press(view, { shiftKey: true })).toBe(false);
    expect(view.state).toBe(before);
  });

  it("removes the keymap and editable mark on mode, access and plugin changes", () => {
    const editor = mount(basic, false);
    const { view } = editor;
    const active = () =>
      view.dom.querySelector<HTMLInputElement>(".tw-table-active-cell input")?.value;
    expect(tableEditingPlugin().name).toBe(TABLE_EDITING_PLUGIN_NAME);
    view.dispatch({ selection: { anchor: 2 } });
    expect(press(view)).toBe(false);
    expect(active()).toBeUndefined();
    editor.setPlugins([tableEditingPlugin()]);
    expect(active()).toBe("字段");
    editor.setReadOnly(true);
    expect(press(view)).toBe(false);
    expect(active()).toBeUndefined();
    editor.setReadOnly(false);
    editor.setMode("source");
    expect(press(view)).toBe(false);
    expect(active()).toBeUndefined();
    editor.setMode("live");
    expect(press(view)).toBe(true);
    expect(active()).toBe("说明");
    editor.setPlugins([]);
    expect(press(view, { shiftKey: true })).toBe(false);
    expect(active()).toBeUndefined();
    expect(selected(view)).toBe("说明");
    expect(editor.getValue()).toBe(basic);
  });
});

describe("insertTable", () => {
  const table = "| 字段 | 说明 |\n| --- | --- |\n|  |  |";

  describe.each(["pure", "live", "source"] as const)("neighboring blocks in %s", (mode) => {
    it.each([
      "正文示例：«»```ts\n\n## After\n\n- [ ] review\n\n正文",
      "prefix «»~~~js\ntext\n\n# After\n\n- [ ] task",
      "prefix «»<pre>\ntext\n\n# After\n\n- [ ] task",
      "prefix «替换»```ts\ntext\n\n# After\n\n- [ ] task",
      "prefix «替换»~~~js\ntext\n\n# After\n\n- [ ] task",
      "prefix «替换»<pre>\ntext\n\n# After\n\n- [ ] task",
      "---«替换»普通文字\n\n# After\n\n- [ ] task",
      "  «»  code\n\n# After\n\n- [ ] task",
    ])("rejects reinterpreting unselected text in %j without dispatch", (marked) => {
      const head = marked.indexOf("«");
      const anchor = marked.indexOf("»") - 1;
      const source = marked.replace("«", "").replace("»", "");
      const editor = mount(source);
      const { view } = editor;
      editor.setMode(mode);
      view.dispatch({ selection: { anchor, head } });
      view.dispatch(view.state.replaceSelection("临时"));
      expect(undo(view)).toBe(true);
      const before = view.state;
      expect(before.selection.main.anchor).toBe(anchor);
      expect(before.selection.main.head).toBe(head);
      const dispatch = vi.spyOn(view, "dispatch");
      expect(insertTable(view)).toBe(false);
      expect(dispatch).not.toHaveBeenCalled();
      dispatch.mockRestore();
      expect(view.state).toBe(before);
      expect(editor.getValue()).toBe(source);
      expect(undoDepth(view.state)).toBe(0);
      expect(redoDepth(view.state)).toBe(1);
      expect(redo(view)).toBe(true);
      expect(editor.getValue()).toBe(source.slice(0, head) + "临时" + source.slice(anchor));
    });

    it("splits ordinary prose without moving a heading or task into the table", () => {
      const left = "# 章节\n\n段落前";
      const right = "段落后\n\n- [ ] task";
      const source = left + "替换" + right;
      const editor = mount(source);
      const { view } = editor;
      editor.setMode(mode);
      view.dispatch({ selection: { anchor: left.length + 2, head: left.length } });
      const before = view.state.selection;
      expect(insertTable(view)).toBe(true);
      expect(editor.getValue()).toBe(left + "\n\n" + table + "\n\n" + right);
      expect(selected(view)).toBe("字段");
      const root = documentSnapshot(view.state).tree.topNode;
      expect(root.getChild("ATXHeading1")?.from).toBe(0);
      expect(root.getChild("BulletList")?.getChild("ListItem")?.getChild("Task")?.from).toBe(
        editor.getValue().indexOf("[ ] task"),
      );
      expect(undoDepth(view.state)).toBe(1);
      expect(undo(view)).toBe(true);
      expect(editor.getValue()).toBe(source);
      expect(view.state.selection.eq(before)).toBe(true);
    });
  });

  it("inserts on a blank line and navigates even if CM runs out of parse time", () => {
    // Advance the clock past both the incremental and synchronous parse budgets.
    let now = Date.now();
    const clock = vi.spyOn(Date, "now").mockImplementation(() => (now += 100));
    try {
      const { view } = mount("前面\n\n后面");
      view.dispatch({ selection: { anchor: 3 } });
      expect(insertTable(view)).toBe(true);
      expect(view.state.doc.toString()).toBe("前面\n\n" + table + "\n\n后面");
      expect(selected(view)).toBe("字段");
      expect(press(view)).toBe(true);
      expect(selected(view)).toBe("说明");
      expect(undo(view)).toBe(true);
      expect(view.state.doc.toString()).toBe("前面\n\n后面");
    } finally {
      clock.mockRestore();
    }
  });

  it.each([
    ["", 0, 0, table],
    ["# 标题\n\n- [ ] task", 5, 5, "# 标题\n\n" + table + "\n\n- [ ] task"],
    ["前面后面", 2, 2, "前面\n\n" + table + "\n\n后面"],
    ["前面\n\n后面", 3, 3, "前面\n\n" + table + "\n\n后面"],
    ["前面删除后面", 4, 2, "前面\n\n" + table + "\n\n后面"],
    ["后面", 0, 0, table + "\n\n后面"],
    ["前面", 2, 2, "前面\n\n" + table],
    ["尾行\n", 3, 3, "尾行\n\n" + table + "\n"],
  ] as const)(
    "inserts a stand-alone editable block in %j at %i–%i",
    (source, anchor, head, result) => {
      const editor = mount(source);
      const { view } = editor;
      view.dispatch({ selection: { anchor, head } });
      const before = view.state.selection;
      expect(insertTable(view)).toBe(true);
      expect(editor.getValue()).toBe(result);
      expect(selected(view)).toBe("字段");
      expect(syntaxTree(view.state).topNode.getChildren("Table")).toHaveLength(1);
      expect(press(view)).toBe(true);
      expect(selected(view)).toBe("说明");
      editor.setMode("source");
      expect(undoDepth(view.state)).toBe(1);
      expect(undo(view)).toBe(true);
      expect(editor.getValue()).toBe(source);
      expect(view.state.selection.eq(before)).toBe(true);
    },
  );

  it("requires an enabled plugin and a writable editor", () => {
    const editor = mount("", false);
    expect(insertTable(editor.view)).toBe(false);
    editor.setPlugins([tableEditingPlugin()]);
    editor.setReadOnly(true);
    expect(insertTable(editor.view)).toBe(false);
    expect(editor.getValue()).toBe("");
    editor.setReadOnly(false);
    editor.setMode("source");
    expect(insertTable(editor.view)).toBe(true);
    expect(selected(editor.view)).toBe("字段");
    expect(press(editor.view)).toBe(false);
  });

  it.each([basic, "```md\n字段\n```", "    字段", "**字段**", "`字段`", "<pre>\n字段\n</pre>"])(
    "declines unsafe insertion inside %j",
    (source) => {
      const { view } = mount(source);
      view.dispatch({ selection: { anchor: source.indexOf("字段") + 1 } });
      const before = view.state;
      expect(insertTable(view)).toBe(false);
      expect(view.state).toBe(before);
    },
  );
});

describe("table block previews", () => {
  const prefix = "表格上方\n\n";
  const source = prefix + basic + "\n\n表格下方";
  const preview = (view: EditorView) => view.contentDOM.querySelector(".tw-table-preview table");

  it("round trips an inserted table through a blank row, edits and undo", () => {
    const editor = mount("正文");
    const { view } = editor;
    view.dispatch({ selection: { anchor: 2 } });
    expect(insertTable(view)).toBe(true);
    const inserted = editor.getValue();
    expect(preview(view)).toBeNull();
    view.dispatch({ selection: { anchor: 0 } });
    const table = preview(view)!;
    expect(table.querySelectorAll("td")).toHaveLength(2);
    expect(table.querySelector("tbody")?.textContent).toBe("");
    table.querySelector<HTMLElement>("td")!.click();
    expect(view.state.selection.main.head).toBe(inserted.lastIndexOf("|  |  |") + 2);
    view.dispatch(view.state.replaceSelection("新字段"));
    expect(press(view)).toBe(true);
    view.dispatch(view.state.replaceSelection("新说明"));
    view.dispatch({ selection: { anchor: 0 } });
    expect(Array.from(preview(view)!.querySelectorAll("td"), (cell) => cell.textContent)).toEqual([
      "新字段",
      "新说明",
    ]);
    expect(undo(view)).toBe(true);
    expect(undo(view)).toBe(true);
    expect(editor.getValue()).toBe(inserted);
    expect(undo(view)).toBe(true);
    expect(editor.getValue()).toBe("正文");
    expect(preview(view)).toBeNull();
  });

  it.each(["pure", "live"] as const)(
    "edits a clicked cell in %s and restores the preview on exit",
    (mode) => {
      const editor = mount(source);
      const { view } = editor;
      editor.setMode(mode);
      const table = preview(view)!;
      expect(table.querySelectorAll("thead th[scope=col]")).toHaveLength(2);
      expect(table.querySelectorAll("tbody tr")).toHaveLength(1);
      const value = table.querySelector<HTMLElement>("td")!;
      expect(value.textContent).toBe("值");
      value.click();
      expect(preview(view)).toBeNull();
      expect(view.hasFocus).toBe(true);
      expect(selected(view)).toBe("值");
      expect(view.state.selection.main.from).toBe(source.indexOf("值"));
      expect(press(view)).toBe(true);
      expect(selected(view)).toBe("备注");
      expect(press(view)).toBe(true);
      expect(preview(view)).toBeNull();
      view.dispatch(view.state.replaceSelection("新增"));
      view.dispatch({ selection: { anchor: view.state.doc.length } });
      expect(preview(view)?.querySelector("tr:last-child td")?.textContent).toBe("新增");
      expect(undoDepth(view.state)).toBe(2);
      expect(undo(view)).toBe(true);
      expect(undo(view)).toBe(true);
      expect(editor.getValue()).toBe(source);
    },
  );

  it("preserves empty cells, alignment, escaped pipes and nested inline formatting", () => {
    const text =
      prefix +
      [
        "  左 | 中 | 右",
        "  :--- | :---: | ---:",
        "  | **粗 *斜*** || ~~旧~~ |",
        "  | `a\\|b` | 🐱\\|字 |    |",
      ].join("\n");
    const { view } = mount(text);
    const table = preview(view)!;
    for (const row of table.querySelectorAll("tr")) {
      expect(Array.from(row.cells, (c) => c.dataset.align)).toEqual(["left", "center", "right"]);
    }
    expect(table.querySelector("strong em")?.textContent).toBe("斜");
    expect(table.querySelector("del")?.textContent).toBe("旧");
    expect(table.querySelector("code")?.textContent).toBe("a|b");
    expect(Array.from(table.querySelectorAll("td"), (c) => c.textContent)).toEqual([
      "粗 斜",
      "",
      "旧",
      "a|b",
      "🐱|字",
      "",
    ]);
    table.querySelector<HTMLElement>("strong em")!.click();
    expect(selected(view)).toBe("**粗 *斜***");
    expect(press(view)).toBe(true);
    expect(view.state.selection.main.head).toBe(text.indexOf("||") + 1);
    view.dispatch({ selection: { anchor: 0 } });
    preview(view)!.querySelector<HTMLElement>("tbody tr:last-child td:last-child")!.click();
    expect(view.state.selection.main.head).toBe(text.lastIndexOf("    |") + 2);
    expect(view.state.doc.toString()).toBe(text);
    expect(undoDepth(view.state)).toBe(0);
  });

  it("keeps raw HTML, links and image sources inert and readable when entering and leaving", () => {
    const html = '<img src=x onerror="bad()">';
    const link = "[链接](javascript:bad)";
    const image = "![外部图片](https://example.invalid/test.png)";
    const text =
      prefix +
      "字段|说明\n---|---\n| " +
      html +
      " | " +
      image +
      " |\n| " +
      link +
      " | <script>bad()</script> |";
    const editor = mount(text);
    const { view } = editor;
    const table = preview(view)!;
    expect(Array.from(table.querySelectorAll("td"), (c) => c.textContent)).toEqual([
      html,
      image,
      link,
      "<script>bad()</script>",
    ]);
    const resources = "img, a, script, iframe, [src], [href], [onerror]";
    expect(view.contentDOM.querySelector(resources)).toBeNull();
    table.querySelector<HTMLElement>("td")!.click();
    expect(view.contentDOM.querySelector(resources)).toBeNull();
    expect(view.contentDOM.textContent).toContain(image);
    editor.setMode("live");
    expect(view.contentDOM.querySelector(resources)).toBeNull();
    expect(editor.getValue()).toBe(text);
  });

  it("reuses unchanged DOM across edits and resolves the current offsets on activation", () => {
    const text = source + "\n\n" + basic;
    const { view } = mount(text);
    const tables = () => Array.from(view.contentDOM.querySelectorAll("table"));
    const [first, second] = tables();
    expect(tables()).toHaveLength(2);
    view.dispatch({ selection: { anchor: 1 } });
    expect(tables()[0]).toBe(first);
    expect(tables()[1]).toBe(second);
    view.dispatch({ changes: { from: 0, insert: "改动🐈\n" } });
    expect(tables()[0]).toBe(first);
    expect(tables()[1]).toBe(second);
    second!.querySelector<HTMLElement>("tbody td:last-child")!.click();
    expect(selected(view)).toBe("备注");
    expect(view.state.selection.main.from).toBe(view.state.doc.toString().lastIndexOf("备注"));
    expect(tables()).toHaveLength(2);
    expect(tables()[1]).toBe(second);
    expect(second!.querySelector("input")?.value).toBe("备注");
    expect(tables()[0]).toBe(first);
    view.dispatch(view.state.replaceSelection("新内容"));
    expect(tables()[0]).toBe(first);
    view.dispatch({ selection: { anchor: 0 } });
    expect(tables()[1]?.textContent).toContain("新内容");
  });

  it("provides a native focusable edit button and keeps read-only previews inert even at the caret", () => {
    const editor = mount(source);
    const { view } = editor;
    const button = view.contentDOM.querySelector<HTMLButtonElement>(".tw-table-edit")!;
    expect(button.type).toBe("button");
    expect(button.textContent).toBe("编辑表格");
    expect(button.tabIndex).toBe(0);
    button.focus();
    expect(document.activeElement).toBe(button);
    button.click();
    expect(selected(view)).toBe("字段");
    expect(view.hasFocus).toBe(true);
    expect(preview(view)).toBeNull();
    editor.setReadOnly(true);
    const selection = view.state.selection;
    for (const mode of ["pure", "live"] as const) {
      editor.setMode(mode);
      expect(view.contentDOM.querySelector("button")).toBeNull();
      preview(view)!.querySelector<HTMLElement>("td")!.click();
      expect(view.state.selection.eq(selection)).toBe(true);
      expect(preview(view)).not.toBeNull();
    }
    editor.setMode("source");
    expect(preview(view)).toBeNull();
    editor.setMode("live");
    editor.setReadOnly(false);
    expect(preview(view)).toBeNull();
    expect(view.state.selection.eq(selection)).toBe(true);
    expect(editor.getValue()).toBe(source);
    expect(undoDepth(view.state)).toBe(0);
  });

  it("keeps the grid at its edges and reveals source for structural selections, Source and disabled plugins", () => {
    const editor = mount(source, false);
    const { view } = editor;
    expect(preview(view)).toBeNull();
    editor.setPlugins([tableEditingPlugin()]);
    expect(preview(view)).not.toBeNull();
    for (const anchor of [prefix.length, prefix.length + basic.length]) {
      view.dispatch({ selection: { anchor } });
      expect(view.contentDOM.querySelectorAll(".tw-table-grid td")).toHaveLength(2);
      expect(view.contentDOM.textContent).not.toContain("| 字段 | 说明 |");
      expect(view.state.selection.main.head).toBe(anchor);
    }
    view.dispatch({ selection: { anchor: source.indexOf("---") } });
    expect(preview(view)).not.toBeNull();
    expect(view.contentDOM.querySelector(".tw-table-input")).toBeNull();
    expect(view.state.selection.main.head).toBe(source.indexOf("---"));
    for (const selection of [
      { anchor: source.indexOf("---"), head: source.indexOf("---") + 2 },
      { anchor: source.length, head: 0 },
    ]) {
      view.dispatch({ selection });
      expect(preview(view)).toBeNull();
      expect(view.contentDOM.textContent).toContain("| 字段 | 说明 |");
    }
    view.dispatch({ selection: { anchor: source.length } });
    expect(preview(view)).not.toBeNull();
    editor.setMode("source");
    expect(preview(view)).toBeNull();
    editor.setMode("pure");
    expect(preview(view)).not.toBeNull();
    editor.setPlugins([]);
    expect(preview(view)).toBeNull();
    expect(view.state.selection.main.head).toBe(source.length);
    expect(editor.getValue()).toBe(source);
  });

  it.each([
    "|甲|\n|---|\n|一|",
    "甲|乙\n---|---\n只有一个",
    "甲|乙\n---|---\n一|二|三",
    "> 甲|乙\n> ---|---\n> 一|二",
    "- 甲|乙\n  ---|---\n  一|二",
    "```md\n" + basic + "\n```",
  ])("does not replace single-column, ambiguous or nested tables in %j", (sample) => {
    const editor = mount(prefix + sample);
    expect(preview(editor.view)).toBeNull();
    expect(editor.getValue()).toBe(prefix + sample);
  });
});
