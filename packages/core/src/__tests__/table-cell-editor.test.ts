import { redo, undo, undoDepth } from "@codemirror/commands";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createThatsWriteEditor } from "../create-editor.js";
import { tableEditingPlugin } from "../plugins/table-editing-plugin.js";
import type { EditorMode, ThatsWriteEditorInstance } from "../types.js";

const source = "序言\n\n| A | B |\n| :--- | ---: |\n| **粗 *斜*** | 甲\\|乙 |\n||  |\n\n结尾";
const editors: ThatsWriteEditorInstance[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  document.getSelection()?.removeAllRanges();
});

async function open(value = source, mode: EditorMode = "live", selector = "td") {
  const onChange = vi.fn();
  const editor = createThatsWriteEditor({
    parent: document.body,
    initialMode: mode,
    initialValue: value,
    plugins: [tableEditingPlugin()],
    onChange,
  });
  editors.push(editor);
  const { view } = editor;
  const input = () => view.contentDOM.querySelector<HTMLInputElement>(".tw-table-input")!;
  const table = view.contentDOM.querySelector("table")!;
  table.querySelector<HTMLElement>(selector)!.click();
  await Promise.resolve();
  const key = async (key: string, options: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key,
      ...options,
    });
    input().dispatchEvent(event);
    await Promise.resolve();
    await Promise.resolve();
    return event.defaultPrevented;
  };
  const edit = (value: string, cursor = value.length, inputType = "insertText") => {
    const element = input();
    element.value = value;
    element.setSelectionRange(cursor, cursor);
    element.dispatchEvent(new InputEvent("input", { bubbles: true, inputType }));
  };
  return { view, editor, input, table, key, edit, onChange };
}

describe.each(["pure", "live"] as const)("native table cell in %s", (mode) => {
  it("keeps the grid mounted, writes to CM immediately and restores through mode and access changes", async () => {
    const { view, editor, input, table, edit, onChange } = await open(source, mode, "td em");
    const original = input();
    const sibling = table.querySelector("td:last-child")!;
    expect(document.activeElement).toBe(original);
    expect(original.getAttribute("aria-label")).toBe("第 2 行第 1 列");
    expect([original.value, original.selectionStart, original.selectionEnd]).toEqual([
      "**粗 *斜***",
      0,
      "**粗 *斜***".length,
    ]);
    expect(sibling.textContent).toBe("甲|乙");
    expect(sibling.getAttribute("data-align")).toBe("right");
    expect(view.contentDOM.textContent).not.toContain("---");
    const before = view.state.selection;
    edit("🐈|z", 3);
    expect(input()).toBe(original);
    expect(input().selectionStart).toBe(4);
    expect(view.contentDOM.querySelector("table")).toBe(table);
    expect(table.querySelector("td:last-child")).toBe(sibling);
    const result = source.replace("**粗 *斜***", "🐈\\|z");
    expect(onChange).toHaveBeenCalledExactlyOnceWith(result);
    const after = view.state.selection;
    expect(after.main.head).toBe(result.indexOf("z"));
    editor.setMode("source");
    expect(input()).toBeNull();
    expect(view.contentDOM.textContent).toContain("| 🐈\\|z | 甲\\|乙 |");
    expect(view.state.selection.eq(after)).toBe(true);
    editor.setMode(mode);
    expect(input().value).toBe("🐈\\|z");
    editor.setReadOnly(true);
    expect(input()).toBeNull();
    expect(view.contentDOM.querySelector("td")?.textContent).toBe("🐈|z");
    original.value = "stale";
    original.dispatchEvent(new InputEvent("input", { bubbles: true }));
    expect(editor.getValue()).toBe(result);
    editor.setReadOnly(false);
    for (let i = 0; i < 3; i++) {
      expect(undo(view)).toBe(true);
      expect(view.state.selection.eq(before)).toBe(true);
      expect(editor.getValue()).toBe(source);
      expect(redo(view)).toBe(true);
      expect(view.state.selection.eq(after)).toBe(true);
      expect(editor.getValue()).toBe(result);
    }
  });

  it("routes Tab, vertical movement, append, history and paragraph exit through the outer editor", async () => {
    const { view, editor, input, table, key, edit } = await open(source, mode);
    expect(await key("Tab")).toBe(true);
    expect(input().value).toBe("甲\\|乙");
    expect(table.querySelector("strong em")?.textContent).toBe("斜");
    expect(await key("Tab", { shiftKey: true })).toBe(true);
    expect(input().value).toBe("**粗 *斜***");
    expect(await key("Enter")).toBe(true);
    expect(input().value).toBe("");
    expect(document.activeElement).toBe(input());
    edit("新");
    edit("新 ");
    edit("新 值");
    expect(editor.getValue()).toBe(source.replace("||", "|新 值|"));
    expect(undoDepth(view.state)).toBe(1);
    await key("Tab");
    const last = view.state.selection;
    await key("Enter");
    const appended = view.state.selection;
    expect(editor.getValue()).toContain("|新 值|  |\n|  |  |\n\n结尾");
    expect(input().closest("td")?.cellIndex).toBe(1);
    for (let i = 0; i < 3; i++) {
      expect(await key("z", { metaKey: true })).toBe(true);
      expect(view.state.selection.eq(last)).toBe(true);
      expect(await key("Z", { ctrlKey: true, shiftKey: true })).toBe(true);
      expect(view.state.selection.eq(appended)).toBe(true);
      expect(document.activeElement).toBe(input());
    }
    await key("Enter", { ctrlKey: true });
    expect(editor.getValue()).toContain("|  |  |\n\n\n\n结尾");
    expect(input()).toBeNull();
    expect(view.hasFocus).toBe(true);
    expect(undo(view)).toBe(true);
    expect(view.state.selection.eq(appended)).toBe(true);
    const text = editor.getValue();
    await key("Escape");
    expect(input()).toBeNull();
    expect(document.activeElement).toBe(view.contentDOM.querySelector(".tw-table-edit"));
    expect(view.state.selection.eq(appended)).toBe(true);
    expect(editor.getValue()).toBe(text);
  });

  it("keeps native reverse selection and copy, isolates multiline plain paste and cut", async () => {
    const { input, view, editor, key, edit } = await open(source, mode, "td:last-child");
    const field = input();
    field.setSelectionRange(1, 3, "backward");
    field.dispatchEvent(new Event("select", { bubbles: true }));
    const before = view.state.selection;
    expect(before.main.head).toBe(source.indexOf("甲") + 1);
    expect(before.main.anchor).toBe(source.indexOf("乙"));
    expect(field.dispatchEvent(new Event("copy", { cancelable: true, bubbles: true }))).toBe(true);
    const paste = new Event("paste", { cancelable: true, bubbles: true });
    Object.defineProperty(paste, "clipboardData", { value: { getData: () => "a|b\r\nc\\|d" } });
    expect(field.dispatchEvent(paste)).toBe(false);
    expect(field.value).toBe("甲a\\|b c\\|d乙");
    expect(editor.getValue()).toBe(source.replace("甲\\|乙", field.value));
    await key("z", { ctrlKey: true });
    expect(view.state.selection.eq(before)).toBe(true);
    expect(field.selectionDirection).toBe("backward");
    edit("甲乙", 1, "deleteByCut");
    expect(editor.getValue()).toBe(source.replace("甲\\|乙", "甲乙"));
    expect(undo(view)).toBe(true);
    expect(view.state.selection.eq(before)).toBe(true);
  });

  it("does not interrupt composition or consume native touch gestures", async () => {
    const { input, view, editor, key, edit } = await open(source, mode);
    const field = input();
    field.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    edit("zhong", 5, "insertCompositionText");
    expect(await key("Tab")).toBe(false);
    expect(await key("Enter", { isComposing: true })).toBe(false);
    expect(await key("z", { ctrlKey: true, keyCode: 229 })).toBe(false);
    view.dom.querySelector<HTMLButtonElement>(".tw-table-next")!.click();
    expect(input()).toBe(field);
    edit("中", 1, "insertCompositionText");
    expect(editor.getValue()).toBe(source.replace("**粗 *斜***", "中"));
    field.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "中" }));
    expect(input()).toBe(field);
    for (const name of ["mousedown", "touchmove", "wheel", "pointerdown", "pointercancel"])
      expect(field.dispatchEvent(new Event(name, { bubbles: true, cancelable: true }))).toBe(true);
    await key("z", { ctrlKey: true });
    expect(editor.getValue()).toBe(source);
  });
});

it.each([
  ["td", "", "||y"],
  ["td:last-child", "", "x||"],
  ["td", "# 标题", "|# 标题|y"],
  ["td", "a\\\\|b", "a\\\\\\|b|y"],
  ["td", "a\\", "a\\ |y"],
])("guards optional edge delimiters while changing %s to %j", async (selector, value, result) => {
  const prefix = "前\n\na|b\n---|---\n";
  const { editor, view, edit, input, key } = await open(prefix + "x|y", "live", selector);
  edit(value);
  expect(editor.getValue()).toBe(prefix + result);
  expect(input()).toBeTruthy();
  expect(view.contentDOM.querySelectorAll("td")).toHaveLength(2);
  if (selector === "td") {
    await key("Tab");
    expect(input().value).toBe("y");
  }
  expect(undo(view)).toBe(true);
  expect(editor.getValue()).toBe(prefix + "x|y");
});

it("releases the keyboard on a standalone table and reopens it without a history event", async () => {
  const text = "| A | B |\n| --- | --- |\n| a | b |";
  const { editor, view, input, key } = await open(text);
  expect(input().value).toBe("a");
  expect(await key("Escape")).toBe(true);
  expect(input()).toBeNull();
  const button = view.contentDOM.querySelector<HTMLButtonElement>(".tw-table-edit")!;
  expect(document.activeElement).toBe(button);
  button.click();
  await Promise.resolve();
  expect(input().value).toBe("A");
  expect(document.activeElement).toBe(input());
  expect(undoDepth(view.state)).toBe(0);
  expect(editor.getValue()).toBe(text);
});

it("restores the alignment caret across modes and never inserts into the hidden rule", async () => {
  const { editor, view, input } = await open();
  editor.setMode("source");
  const anchor = source.indexOf("---") + 1;
  view.dispatch({ selection: { anchor } });
  view.focus();
  editor.setMode("live");
  await Promise.resolve();
  expect(document.activeElement).toBe(view.contentDOM.querySelector(".tw-table-edit"));
  expect(input()).toBeNull();
  expect(view.contentDOM.textContent).not.toContain("---");
  editor.setMode("source");
  expect(view.state.selection.main.head).toBe(anchor);
  expect(editor.getValue()).toBe(source);
});

it("discards a late IME commit after the host replaces the cell", async () => {
  const { view, input, editor, edit } = await open();
  const old = input();
  old.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  edit("pinyin");
  const start = editor.getValue().indexOf("pinyin");
  view.dispatch({
    changes: { from: start, to: start + 6, insert: "外部" },
    selection: { anchor: start + 2 },
  });
  old.value = "拼音";
  old.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
  expect(editor.getValue()).toBe(source.replace("**粗 *斜***", "外部"));
  expect(input().value).toBe("外部");
  expect(input().isConnected).toBe(true);
  expect(input()).not.toBe(old);
});

it("runs the outer inline formatting keymap and restores a selected cell via native history events", async () => {
  const { view, input, editor, key } = await open(source, "live", "th");
  expect(await key("b", { ctrlKey: true })).toBe(true);
  expect(input().value).toBe("**A**");
  expect(editor.getValue()).toBe(source.replace("| A |", "| **A** |"));
  expect([input().selectionStart, input().selectionEnd]).toEqual([2, 3]);
  const historyUndo = new InputEvent("beforeinput", {
    inputType: "historyUndo",
    cancelable: true,
    bubbles: true,
  });
  expect(input().dispatchEvent(historyUndo)).toBe(false);
  expect(editor.getValue()).toBe(source);
  expect(view.state.selection.main.from).toBe(source.indexOf("A"));
  expect([input().selectionStart, input().selectionEnd]).toEqual([0, 1]);
});

it("lets Shift+Tab leave from the first cell and keeps keyboard history after Escape", async () => {
  const { view, editor, input, key, edit } = await open(source, "live", "th");
  expect(await key("Tab", { shiftKey: true })).toBe(false);
  expect(view.hasFocus).toBe(true);
  input().focus();
  edit("改");
  await key("Escape");
  const button = view.contentDOM.querySelector<HTMLButtonElement>(".tw-table-edit")!;
  expect(document.activeElement).toBe(button);
  const undoKey = new KeyboardEvent("keydown", {
    key: "z",
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  });
  expect(button.dispatchEvent(undoKey)).toBe(false);
  expect(editor.getValue()).toBe(source);
  expect(input().value).toBe("A");
});

it("uses the existing paragraph on Escape without editing the separator", async () => {
  const text = source.replace("\n\n结尾", "\n\n\n\n结尾");
  const { view, editor, input, key } = await open(text);
  await key("Escape");
  expect(input()).toBeNull();
  expect(view.hasFocus).toBe(true);
  expect(view.state.selection.main.head).toBe(text.indexOf("\n\n结尾"));
  expect(editor.getValue()).toBe(text);
  expect(undoDepth(view.state)).toBe(0);
});
