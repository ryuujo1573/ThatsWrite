import { redo, undo, undoDepth } from "@codemirror/commands";
import { forceParsing, language, syntaxTree } from "@codemirror/language";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createThatsWriteEditor } from "../create-editor.js";
import { documentSnapshot } from "../markdown/document-snapshot.js";
import { insertTable, tableEditingPlugin } from "../plugins/table-editing-plugin.js";
import { setPointerSelectingEffect } from "../state/mode-compartment.js";
import type { EditorMode, ThatsWriteEditorInstance } from "../types.js";

const table = "城市 | 说明\n:--- | ---:\n| 杭州🐱 | 甲\\|乙 |";
const editors: ThatsWriteEditorInstance[] = [];

function mount(source = table, initialMode: EditorMode = "pure") {
  const onChange = vi.fn();
  const editor = createThatsWriteEditor({
    parent: document.body,
    initialMode,
    initialValue: source,
    plugins: [tableEditingPlugin()],
    onChange,
  });
  editors.push(editor);
  const { view } = editor;
  const panel = () => view.dom.querySelector<HTMLElement>(".cm-panels-top > .tw-table-controls");
  const button = (label: string) => {
    const target = [...panel()!.querySelectorAll("button")].find(
      (node) => node.textContent === label,
    );
    expect(target, label).toBeDefined();
    return target!;
  };
  const select = (anchor: number, head = anchor) => view.dispatch({ selection: { anchor, head } });
  const selected = () =>
    view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to);
  return { editor, view, panel, button, select, selected, onChange };
}

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  vi.restoreAllMocks();
});

function pointer(target: EventTarget, type: string, init: PointerEventInit = {}) {
  const event = new PointerEvent(type, {
    pointerId: 3,
    pointerType: "touch",
    isPrimary: true,
    bubbles: true,
    cancelable: true,
    detail: type === "click" ? 1 : 0,
    ...init,
  });
  target.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(false);
  return event;
}

function tap(target: HTMLElement) {
  for (const type of ["pointerdown", "pointerup", "click"]) pointer(target, type);
}

describe("table touch controls", () => {
  it.each(["pure", "live"] as const)(
    "navigates the editable grid and appends once in %s",
    (mode) => {
      const { editor, view, panel, button, selected, onChange } = mount(table, mode);
      const strip = panel()!;
      expect(strip.getAttribute("role")).toBe("group");
      expect(strip.getAttribute("aria-label")).toBe("表格操作");
      expect(view.contentDOM.contains(strip)).toBe(false);
      expect([...strip.querySelectorAll("button")].map((b) => b.type)).toEqual([
        "button",
        "button",
        "button",
      ]);
      expect(button("上格").disabled).toBe(true);
      const next = button("下格");
      tap(next);
      expect(selected()).toBe("说明");
      expect(view.hasFocus).toBe(true);
      tap(next);
      expect(selected()).toBe("杭州🐱");
      tap(button("上格"));
      expect(selected()).toBe("说明");
      tap(next);
      tap(next);
      expect(selected()).toBe("甲\\|乙");
      expect(panel()).toBe(strip);
      expect(button("加行")).toBe(next);
      expect(onChange).not.toHaveBeenCalled();
      const before = view.state.selection;
      tap(button("加行"));
      const result = table + "\n|  |  |";
      expect(editor.getValue()).toBe(result);
      expect(onChange).toHaveBeenCalledExactlyOnceWith(result);
      expect(view.state.selection.main.head).toBe(table.length + 3);
      expect(view.state.selection.main.empty).toBe(true);
      expect(undoDepth(view.state)).toBe(1);
      expect(button("下格")).toBe(next);
      expect(undo(view)).toBe(true);
      expect(view.state.selection.eq(before)).toBe(true);
      expect(editor.getValue()).toBe(table);
      expect(redo(view)).toBe(true);
      expect(editor.getValue()).toBe(result);
      expect(view.state.selection.main.head).toBe(table.length + 3);
      expect(onChange.mock.calls).toEqual([[result], [table], [result]]);
    },
  );

  describe.each(["pure", "live"] as const)("leaving a table in %s", (mode) => {
    it.each(["# 标题", "- [ ] 任务", "```js\nexample\n```\n\n# 标题"])(
      "keeps the typing position before %j through repeated undo and redo",
      (body) => {
        const grid = "a|b\n---|---\n1|2";
        const original = grid + "\n\n" + body;
        const { view, select, button, editor, onChange } = mount(original, mode);
        select(grid.length - 1);
        const cell = view.state.selection;
        tap(button("另起一段"));
        const paragraph = view.state.selection;
        const separated = grid + "\n\n\n\n" + body;
        expect(paragraph.main.head).toBe(grid.length + 2);
        for (let i = 0; i < 5; i++) {
          expect(undo(view)).toBe(true);
          expect(editor.getValue()).toBe(original);
          expect(view.state.selection.eq(cell)).toBe(true);
          expect(redo(view)).toBe(true);
          expect(editor.getValue()).toBe(separated);
          expect(view.state.selection.eq(paragraph)).toBe(true);
          expect(undoDepth(view.state)).toBe(1);
        }
        expect(onChange).toHaveBeenCalledTimes(11);
        view.dispatch({ ...view.state.replaceSelection("新"), userEvent: "input.type" });
        expect(editor.getValue()).toBe(grid + "\n\n新\n\n" + body);
        const root = documentSnapshot(view.state).tree.topNode;
        expect(root.getChild("Paragraph")?.to).toBe(grid.length + 3);
        if (body.includes("#")) expect(root.getChild("ATXHeading1")).not.toBeNull();
        if (body.includes("[ ]"))
          expect(
            root.getChild("BulletList")?.getChild("ListItem")?.getChild("Task"),
          ).not.toBeNull();
        if (body.includes("```"))
          expect(root.getChild("FencedCode")?.getChildren("CodeMark")).toHaveLength(2);
      },
    );

    it("keeps the add-row button focused and usable after repeated native shortcuts", () => {
      const grid = "a|b\n---|---\n1|2";
      const { view, select, button, editor, onChange } = mount(grid, mode);
      select(grid.length, grid.length - 1);
      const cell = view.state.selection;
      const next = button("加行");
      next.focus();
      next.click();
      const first = view.state.selection;
      expect(first.main.head).toBe(grid.length + 3);
      function key(key: string, shiftKey = false) {
        const event = new KeyboardEvent("keydown", {
          key,
          shiftKey,
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        });
        next.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(true);
        expect(document.activeElement).toBe(next);
      }
      for (let i = 0; i < 4; i++) {
        key("z");
        expect(view.state.selection.eq(cell)).toBe(true);
        expect(editor.getValue()).toBe(grid);
        if (i % 2) key("Z", true);
        else key("y");
        expect(view.state.selection.eq(first)).toBe(true);
        expect(button("下格")).toBe(next);
      }
      next.click();
      expect(view.state.selection.main.head).toBe(grid.length + 6);
      expect(editor.getValue()).toBe(grid + "\n|  |  |");
      expect(undoDepth(view.state)).toBe(1);
      expect(onChange).toHaveBeenCalledTimes(9);
    });

    it("restores each selection independently when append and exit share a history", () => {
      const { view, button, select, editor, onChange } = mount(table, mode);
      select(table.indexOf("乙") + 1, table.indexOf("甲"));
      const originalCell = view.state.selection;
      tap(button("加行"));
      const first = view.state.selection;
      tap(button("下格"));
      const second = view.state.selection;
      expect(second.main.head).toBe(first.main.head + 3);
      tap(button("另起一段"));
      const paragraph = view.state.selection;
      const appended = table + "\n|  |  |";
      expect(paragraph.main.head).toBe(appended.length + 2);
      editor.setPlugins([]);
      editor.setMode("source");
      for (let i = 0; i < 3; i++) {
        expect(undoDepth(view.state)).toBe(2);
        expect(undo(view)).toBe(true);
        expect(editor.getValue()).toBe(appended);
        expect(view.state.selection.eq(second)).toBe(true);
        expect(undo(view)).toBe(true);
        expect(editor.getValue()).toBe(table);
        expect(view.state.selection.eq(originalCell)).toBe(true);
        expect(redo(view)).toBe(true);
        expect(editor.getValue()).toBe(appended);
        expect(view.state.selection.eq(first)).toBe(true);
        expect(redo(view)).toBe(true);
        expect(editor.getValue()).toBe(appended + "\n\n");
        expect(view.state.selection.eq(paragraph)).toBe(true);
      }
      expect(onChange).toHaveBeenCalledTimes(14);
    });

    it("keeps both paragraphs separate after tapping back into an inserted table and typing", () => {
      const original = "前言\n\n后文";
      const { editor, view, select, button } = mount(original, mode);
      select(3);
      expect(insertTable(view)).toBe(true);
      const inserted = editor.getValue();
      select(0);
      tap(view.contentDOM.querySelector<HTMLElement>("tbody td")!);
      const before = view.state.selection;
      tap(button("另起一段"));
      view.dispatch({ ...view.state.replaceSelection("接"), userEvent: "input.type" });
      const root = documentSnapshot(view.state).tree.topNode;
      expect(root.getChild("Table")?.getChildren("TableRow")).toHaveLength(1);
      expect(root.getChildren("Paragraph").map((p) => view.state.sliceDoc(p.from, p.to))).toEqual([
        "前言",
        "接",
        "后文",
      ]);
      expect(undoDepth(view.state)).toBe(3);
      expect(undo(view)).toBe(true);
      expect(undo(view)).toBe(true);
      expect(editor.getValue()).toBe(inserted);
      expect(view.state.selection.eq(before)).toBe(true);
      expect(undo(view)).toBe(true);
      expect(editor.getValue()).toBe(original);
    });

    // A single separator or the start of a block used to count as a free
    // exit. Typing there consumes that separator or prefixes the block marker.
    it.each([
      ["", ""],
      ["\n", ""],
      ["\n\n", "正文"],
      ["\n\n\n", "正文"],
      ["\n", "# 后文"],
      ["\n", "```js\nexample\n```\n\n# 末尾"],
      ["\n", "- [ ] 任务"],
    ])("adds only missing separators for %j before %j and isolates history", (gap, body) => {
      const original = table + gap + body;
      const { editor, view, button, panel, select, onChange } = mount(original, mode);
      select(table.indexOf("乙") + 1, table.indexOf("甲"));
      const before = view.state.selection;
      const leave = button("另起一段");
      leave.focus();
      leave.click();
      const after = body ? "\n\n" + body : "";
      const separated = table + "\n\n" + after;
      const typed = table + "\n\n接" + after;
      expect(editor.getValue()).toBe(separated);
      expect(onChange).toHaveBeenCalledExactlyOnceWith(separated);
      expect(undoDepth(view.state)).toBe(1);
      expect(panel()).toBeNull();
      expect(view.hasFocus).toBe(true);
      expect(view.contentDOM.querySelector(".tw-table-preview")).toBeTruthy();
      const caret = view.state.selection;
      expect(caret.main.empty).toBe(true);
      expect(caret.main.head).toBe(table.length + 2);

      function checkBlocks() {
        expect(editor.getValue()).toBe(typed);
        const root = documentSnapshot(view.state).tree.topNode;
        const grid = root.getChild("Table")!;
        expect(grid.to).toBe(table.length);
        expect(grid.getChildren("TableRow")).toHaveLength(1);
        expect(root.getChildren("Paragraph").map((p) => view.state.sliceDoc(p.from, p.to))).toEqual(
          body === "正文" ? ["接", "正文"] : ["接"],
        );
        if (body.startsWith("#"))
          expect(root.getChild("ATXHeading1")?.from).toBe(typed.indexOf("#"));
        if (body.startsWith("```")) {
          expect(root.getChild("FencedCode")?.getChildren("CodeMark")).toHaveLength(2);
          expect(root.getChild("ATXHeading1")?.from).toBe(typed.indexOf("#"));
        }
        if (body.startsWith("-")) {
          expect(root.getChild("BulletList")?.getChild("ListItem")?.getChild("Task")?.from).toBe(
            typed.indexOf("[ ]"),
          );
        }
      }
      view.dispatch({ ...view.state.replaceSelection("接"), userEvent: "input.type" });
      checkBlocks();
      expect(undoDepth(view.state)).toBe(2);
      expect(undo(view)).toBe(true);
      expect(editor.getValue()).toBe(separated);
      expect(view.state.selection.eq(caret)).toBe(true);
      expect(undo(view)).toBe(true);
      expect(editor.getValue()).toBe(original);
      expect(view.state.selection.eq(before)).toBe(true);
      expect(redo(view)).toBe(true);
      expect(editor.getValue()).toBe(separated);
      expect(view.state.selection.eq(caret)).toBe(true);
      expect(redo(view)).toBe(true);
      checkBlocks();
      expect(onChange.mock.calls).toEqual([
        [separated],
        [typed],
        [separated],
        [original],
        [separated],
        [typed],
      ]);
    });

    it.each([
      ["\n\n", 2],
      ["\n\n\n", 2],
      ["\n\n\n\n正文", 2],
      ["\n\n\n\n# 后文", 2],
      ["\n \t\n    \n\t\n正文", 4],
    ] as const)("exits into existing space %j without a document change", (tail, offset) => {
      const { editor, view, button, panel, onChange } = mount(table + tail, mode);
      const exit = button("退出");
      exit.focus();
      exit.click();
      expect(panel()).toBeNull();
      expect(view.hasFocus).toBe(true);
      expect(view.state.selection.main.head).toBe(table.length + offset);
      expect(editor.getValue()).toBe(table + tail);
      expect(view.contentDOM.querySelector(".tw-table-preview")).toBeTruthy();
      expect(onChange).not.toHaveBeenCalled();
      expect(undoDepth(view.state)).toBe(0);
      view.dispatch({ ...view.state.replaceSelection("接"), userEvent: "input.type" });
      const root = documentSnapshot(view.state).tree.topNode;
      expect(root.getChild("Table")?.to).toBe(table.length);
      expect(root.getChild("Paragraph")?.from).toBe(table.length + offset);
      if (tail.endsWith("正文")) expect(root.getChildren("Paragraph")).toHaveLength(2);
      if (tail.endsWith("# 后文")) expect(root.getChild("ATXHeading1")).not.toBeNull();
      expect(undo(view)).toBe(true);
      expect(editor.getValue()).toBe(table + tail);
      expect(redo(view)).toBe(true);
      expect(editor.getValue()).toBe(table + tail.slice(0, offset) + "接" + tail.slice(offset));
    });
  });

  it("explicitly creates an independent paragraph at EOF and restores a reverse selection", () => {
    const { editor, view, panel, select, button, onChange } = mount();
    select(2, 0);
    const before = view.state.selection;
    tap(button("另起一段"));
    expect(onChange).toHaveBeenCalledExactlyOnceWith(table + "\n\n");
    expect(view.state.selection.main.head).toBe(table.length + 2);
    expect(panel()).toBeNull();
    expect(undoDepth(view.state)).toBe(1);
    expect(undo(view)).toBe(true);
    expect(view.state.selection.eq(before)).toBe(true);
    expect(editor.getValue()).toBe(table);
    expect(redo(view)).toBe(true);
    expect(view.state.selection.main.head).toBe(table.length + 2);
    view.dispatch({ ...view.state.replaceSelection("正文"), userEvent: "input.type" });
    expect(editor.getValue()).toBe(table + "\n\n正文");
    expect(forceParsing(view, view.state.doc.length)).toBe(true);
    expect(syntaxTree(view.state).topNode.getChild("Paragraph")?.from).toBe(table.length + 2);
    expect(undo(view)).toBe(true);
    expect(editor.getValue()).toBe(table + "\n\n");
  });

  it("does not turn a pending exit into a paragraph insertion when the gap changes", () => {
    const { view, button, onChange } = mount(table + "\n\n");
    const exit = button("退出");
    pointer(exit, "pointerdown");
    view.dispatch({ changes: { from: view.state.doc.length, insert: "后文" } });
    expect(button("另起一段")).toBe(exit);
    pointer(exit, "pointerup");
    pointer(exit, "click");
    expect(view.state.selection.main.head).toBe(0);
    expect(onChange).toHaveBeenCalledExactlyOnceWith(table + "\n\n后文");
    expect(undoDepth(view.state)).toBe(1);
  });

  it("tracks access, mode, plugin and selection changes and ignores detached controls", () => {
    const { editor, view, panel, button, select, onChange } = mount();
    select(table.indexOf("甲"));
    const add = button("加行");
    pointer(add, "pointerdown");
    editor.setReadOnly(true);
    expect(panel()).toBeNull();
    editor.setReadOnly(false);
    expect(panel()).not.toBeNull();
    pointer(add, "pointerup");
    pointer(add, "click");
    editor.setMode("source");
    expect(panel()).toBeNull();
    editor.setMode("live");
    const leave = button("另起一段");
    editor.setPlugins([]);
    expect(panel()).toBeNull();
    editor.setPlugins([tableEditingPlugin()]);
    leave.click();
    const current = button("加行");
    select(0, table.indexOf("说明"));
    expect(panel()).toBeNull();
    select(table.indexOf("---"));
    expect(panel()).toBeNull();
    select(0);
    current.click();
    expect(view.state.selection.main.head).toBe(0);
    expect(editor.getValue()).toBe(table);
    expect(onChange).not.toHaveBeenCalled();
  });

  it.each([
    "普通文字",
    "a|b\n---|---\nx",
    "a|b\n---|---\nx|y|z",
    "> a|b\n> ---|---\n> x|y",
    "```md\n" + table + "\n```",
  ])("keeps controls out of non-table or unreliable contexts %j", (text) => {
    const { panel, select } = mount(text);
    select(text.includes("城市") ? text.indexOf("城市") : text.indexOf("|") + 1);
    expect(panel()).toBeNull();
  });

  it("preserves keyboard focus on reusable buttons and keeps editor focus on pointer activation", () => {
    const { view, button, selected } = mount();
    const next = button("下格");
    next.focus();
    next.click();
    expect(document.activeElement).toBe(next);
    expect(selected()).toBe("说明");
    view.focus();
    const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    next.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    tap(next);
    expect(view.hasFocus).toBe(true);
    expect(selected()).toBe("杭州🐱");
  });

  it("rejects changed and just-started compositions, including gestures spanning compositionend", () => {
    const { view, select, button, onChange } = mount();
    select(table.indexOf("甲"));
    const add = button("加行");
    const focus = vi.spyOn(view, "focus");
    view.contentDOM.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    expect(view.compositionStarted).toBe(true);
    add.click();
    button("上格").click();
    button("另起一段").click();
    pointer(add, "pointerdown");
    view.contentDOM.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    pointer(add, "pointerup");
    pointer(add, "click");
    const composing = vi.spyOn(view, "composing", "get").mockReturnValue(true);
    tap(add);
    composing.mockRestore();
    expect(view.state.selection.main.head).toBe(table.indexOf("甲"));
    expect(onChange).not.toHaveBeenCalled();
    expect(focus).not.toHaveBeenCalled();
    tap(add);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("does not promote an old next gesture to an add after selection or document changes", () => {
    const { view, button, select, onChange } = mount();
    const next = button("下格");
    pointer(next, "pointerdown");
    select(table.indexOf("甲"));
    pointer(next, "pointerup");
    pointer(next, "click");
    expect(view.state.selection.main.head).toBe(table.indexOf("甲"));
    const append = button("加行");
    pointer(append, "pointerdown");
    pointer(append, "pointerup");
    view.dispatch({ changes: { from: 0, insert: "新" } });
    pointer(append, "click");
    expect(onChange).toHaveBeenCalledExactlyOnceWith("新" + table);
  });

  it("does not intercept pan, zoom, long presses, canceled or multi-pointer gestures", () => {
    const { view, button, onChange } = mount();
    const leave = button("另起一段");
    const focus = vi.spyOn(view, "focus");
    for (const interrupt of [
      () => pointer(leave, "pointercancel"),
      () => pointer(leave, "pointermove", { clientX: 36 }),
      () => pointer(document.body, "pointerdown", { pointerId: 4, isPrimary: false }),
      () => view.scrollDOM.dispatchEvent(new Event("scroll")),
      () => leave.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true })),
      () => window.dispatchEvent(new Event("blur")),
    ]) {
      pointer(leave, "pointerdown");
      interrupt();
      pointer(leave, "pointerup");
      pointer(leave, "click");
    }
    const down = pointer(leave, "pointerdown");
    const up = new PointerEvent("pointerup", { bubbles: true, pointerId: 3 });
    Object.defineProperty(up, "timeStamp", { value: down.timeStamp + 1000 });
    leave.dispatchEvent(up);
    pointer(leave, "click");
    expect(leave.dispatchEvent(new Event("touchmove", { bubbles: true, cancelable: true }))).toBe(
      true,
    );
    expect(
      leave.dispatchEvent(
        new WheelEvent("wheel", { ctrlKey: true, bubbles: true, cancelable: true }),
      ),
    ).toBe(true);
    expect(focus).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("holds panel geometry through a native drag and avoids command snapshots on typing", () => {
    const { view, panel, button, onChange } = mount(table + "\n\n" + "段落\n\n".repeat(5000));
    const strip = panel()!;
    expect(strip).toBeTruthy();
    const leave = button("另起一段");
    view.dispatch({ effects: setPointerSelectingEffect.of(true) });
    view.dispatch({
      selection: { anchor: 1, head: table.length + 3 },
      userEvent: "select.pointer",
    });
    expect(panel()).toBe(strip);
    leave.click();
    expect(view.state.selection.main.head).toBe(table.length + 3);
    view.dispatch({ effects: setPointerSelectingEffect.of(false) });
    expect(panel()).toBeNull();
    view.dispatch({ selection: { anchor: 1 } });
    const fullParse = vi.spyOn(view.state.facet(language)!.parser, "parse");
    for (const char of ["新", "文", "字"]) {
      view.dispatch({ ...view.state.replaceSelection(char), userEvent: "input.type" });
      expect(panel()).toBeTruthy();
      expect(syntaxTree(view.state).length).toBeLessThan(view.state.doc.length);
    }
    expect(onChange).toHaveBeenCalledTimes(3);
    expect(fullParse).not.toHaveBeenCalled();
  });
});
