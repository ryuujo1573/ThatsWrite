import { redo, undo, undoDepth } from "@codemirror/commands";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createThatsWriteEditor } from "../create-editor.js";
import { mathBlockPlugin } from "../plugins/math-block-plugin.js";
import { tableEditingPlugin } from "../plugins/table-editing-plugin.js";
import type { EditorMode, ThatsWriteEditorInstance } from "../types.js";

const cell = "**上海🐈**";
const source = [
  "正文",
  "",
  "| 城市 | 备注 |",
  "| --- | --- |",
  `| ${cell} | 说明 |`,
  "|    | 空 |",
  "",
  "```math",
  "x^2",
  "```",
  "",
  "结尾",
].join("\n");
const editors: ThatsWriteEditorInstance[] = [];

function mount(initialMode: EditorMode = "pure") {
  const onChange = vi.fn();
  const editor = createThatsWriteEditor({
    parent: document.body,
    initialValue: source,
    initialMode,
    plugins: [tableEditingPlugin(), mathBlockPlugin()],
    onChange,
  });
  editors.push(editor);
  const { view } = editor;
  const find = (selector: string) => view.contentDOM.querySelector<HTMLElement>(selector)!;
  return { editor, view, find, onChange };
}

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  document.getSelection()?.removeAllRanges();
  vi.restoreAllMocks();
});

function pointer(target: EventTarget, type: string, init: PointerEventInit = {}) {
  const event = new PointerEvent(type, {
    pointerId: 7,
    pointerType: "touch",
    isPrimary: true,
    bubbles: true,
    cancelable: true,
    detail: type === "click" ? 1 : 0,
    clientX: 12,
    clientY: 24,
    ...init,
  });
  target.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(false);
  return event;
}

function tap(target: HTMLElement, pointerType = "touch") {
  for (const type of ["pointerdown", "pointerup", "click"]) pointer(target, type, { pointerType });
}

describe("table and formula preview activation", () => {
  it.each(["pure", "live"] as const)(
    "taps inside a cell without replacing its contents in %s",
    (mode) => {
      const { editor, view, find, onChange } = mount(mode);
      tap(find("td strong"));
      const pos = source.indexOf(cell) + cell.length;
      expect(view.state.selection.main).toMatchObject({ anchor: pos, head: pos });
      expect(view.hasFocus).toBe(true);
      expect(onChange).not.toHaveBeenCalled();
      expect(undoDepth(view.state)).toBe(0);
      view.dispatch(view.state.replaceSelection("新"));
      const updated = source.replace(cell, cell + "新");
      expect(editor.getValue()).toBe(updated);
      expect(onChange).toHaveBeenCalledExactlyOnceWith(updated);
      expect(undo(view)).toBe(true);
      expect(editor.getValue()).toBe(source);
      expect(view.state.selection.main).toMatchObject({ anchor: pos, head: pos });
      expect(redo(view)).toBe(true);
      expect(editor.getValue()).toBe(updated);
      expect(onChange.mock.calls).toEqual([[updated], [source], [updated]]);
    },
  );

  it("keeps mouse, Tab and Shift+Tab whole-cell selection even on a touch device", () => {
    const { view, find, onChange } = mount();
    const selected = () =>
      view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to);
    tap(find("td"));
    for (const shiftKey of [false, true]) {
      const tab = new KeyboardEvent("keydown", {
        key: "Tab",
        keyCode: 9,
        shiftKey,
        bubbles: true,
        cancelable: true,
      });
      view.contentDOM.dispatchEvent(tab);
      expect(tab.defaultPrevented).toBe(true);
      expect(selected()).toBe(shiftKey ? cell : "说明");
    }
    view.dispatch({ selection: { anchor: 0 } });
    tap(find("td strong"), "mouse");
    expect(selected()).toBe(cell);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("uses current positions after preceding edits and keeps an empty cell centered", () => {
    const { view, find } = mount();
    const empty = find("tbody tr:last-child td");
    view.dispatch({ changes: { from: 0, insert: "前缀\n" } });
    pointer(empty, "pointerdown");
    pointer(empty, "pointerup", { clientX: 14 });
    expect(
      empty.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true })),
    ).toBe(true);
    empty.dispatchEvent(new MouseEvent("click", { detail: 1, bubbles: true }));
    const pos = view.state.sliceDoc().indexOf("|    |") + 3;
    expect(view.state.selection.main).toMatchObject({ anchor: pos, head: pos });
  });

  it("leaves formula content to touch scrolling and enters only from the button", () => {
    const { view, find, onChange } = mount();
    const focus = vi.spyOn(view, "focus");
    const body = find(".tw-math-content");
    tap(body);
    pointer(body, "pointerdown");
    pointer(body, "pointerup");
    body.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    expect(view.state.selection.main.head).toBe(0);
    expect(focus).not.toHaveBeenCalled();
    const button = find(".tw-math-edit");
    expect(button.tabIndex).toBe(0);
    expect(button.getAttribute("aria-label")).toContain("编辑");
    tap(button);
    expect(view.state.selection.main.head).toBe(source.indexOf("x^2"));
    expect(focus).toHaveBeenCalledOnce();
    expect(onChange).not.toHaveBeenCalled();
    expect(undoDepth(view.state)).toBe(0);
  });

  it("leaves native selection, pan, wheel and zoom alone, even before scroll events arrive", () => {
    const { view, find } = mount();
    const strong = find("td strong");
    const scroll = find(".tw-table-scroll");
    const focus = vi.spyOn(view, "focus");
    pointer(strong, "pointerdown");
    pointer(strong, "pointerup");
    scroll.scrollLeft = 60;
    strong.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    expect(view.state.selection.main.head).toBe(0);
    document.getSelection()!.selectAllChildren(strong);
    tap(strong, "mouse");
    expect(document.getSelection()!.toString()).toBe("上海🐈");
    expect(focus).not.toHaveBeenCalled();
    document.getSelection()!.removeAllRanges();
    for (const content of [scroll, find(".tw-math-content")]) {
      expect(
        content.dispatchEvent(new Event("touchmove", { bubbles: true, cancelable: true })),
      ).toBe(true);
      expect(
        content.dispatchEvent(
          new WheelEvent("wheel", { bubbles: true, cancelable: true, ctrlKey: true }),
        ),
      ).toBe(true);
    }
    tap(strong);
    expect(view.state.selection.main.head).toBe(source.indexOf(cell) + cell.length);
  });

  it("preserves mouse clicks on formulas and pointer-free control activation after a canceled touch", () => {
    const { view, find } = mount();
    tap(find(".tw-math-content"), "mouse");
    expect(view.state.selection.main.head).toBe(source.indexOf("x^2"));
    for (const selector of [".tw-table-edit", ".tw-math-edit"]) {
      view.dispatch({ selection: { anchor: 0 } });
      const button = find(selector);
      pointer(button, "pointerdown");
      pointer(button, "pointercancel");
      button.focus();
      button.click();
      expect(view.hasFocus).toBe(true);
      expect(view.state.selection.main.from).toBe(
        source.indexOf(selector === ".tw-table-edit" ? "城市" : "x^2"),
      );
    }
  });

  it.each(["td", ".tw-math-edit"])(
    "rejects canceled or non-tap gestures on %s without blocking defaults",
    (selector) => {
      const { view, find, onChange } = mount();
      const target = find(selector);
      const focus = vi.spyOn(view, "focus");
      const before = view.state.selection;
      for (const interrupt of [
        () => pointer(target, "pointermove", { clientX: 65 }),
        () => pointer(target, "pointermove", { clientY: 110 }),
        () => pointer(target, "pointercancel"),
        () => pointer(document.body, "pointerdown", { isPrimary: false, pointerId: 8 }),
        () => target.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true })),
        () => view.scrollDOM.dispatchEvent(new Event("scroll")),
        () => window.dispatchEvent(new Event("blur")),
      ]) {
        pointer(target, "pointerdown");
        interrupt();
        pointer(target, "pointerup");
        pointer(target, "click");
        expect(view.state.selection.eq(before)).toBe(true);
      }
      const down = pointer(target, "pointerdown");
      const up = new PointerEvent("pointerup", {
        pointerType: "touch",
        pointerId: 7,
        clientX: 12,
        clientY: 24,
        bubbles: true,
      });
      Object.defineProperty(up, "timeStamp", { value: down.timeStamp + 1000 });
      target.dispatchEvent(up);
      pointer(target, "click");
      pointer(target, "click", { button: 2 });
      pointer(target, "click", { shiftKey: true });
      expect(focus).not.toHaveBeenCalled();
      expect(view.state.selection.eq(before)).toBe(true);
      expect(onChange).not.toHaveBeenCalled();
      tap(target);
      expect(focus).toHaveBeenCalledOnce();
    },
  );

  it.each(["td", ".tw-table-edit", ".tw-math-edit", ".tw-math-content"])(
    "leaves IME untouched on %s until a fresh activation",
    (selector) => {
      const { view, find, onChange } = mount();
      const target = find(selector);
      const focus = vi.spyOn(view, "focus");
      view.contentDOM.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      expect(view.compositionStarted).toBe(true);
      expect(view.composing).toBe(false);
      target.click();
      pointer(target, "pointerdown", { pointerType: "mouse" });
      view.contentDOM.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
      pointer(target, "pointerup", { pointerType: "mouse" });
      pointer(target, "click", { pointerType: "mouse" });
      expect(focus).not.toHaveBeenCalled();
      expect(view.state.selection.main.head).toBe(0);
      tap(target, "mouse");
      expect(focus).toHaveBeenCalledOnce();
      expect(onChange).not.toHaveBeenCalled();
    },
  );

  it("keeps read-only and Source inert, and discards detached press targets", () => {
    const { editor, view, find, onChange } = mount();
    const old = find("td");
    pointer(old, "pointerdown");
    editor.setReadOnly(true);
    pointer(old, "pointerup");
    pointer(old, "click");
    tap(find("td"));
    tap(find(".tw-math-content"), "mouse");
    expect(find(".tw-table-edit, .tw-math-edit")).toBeNull();
    editor.setMode("source");
    editor.setReadOnly(false);
    expect(find(".tw-table-preview, .tw-math-block")).toBeNull();
    old.click();
    expect(view.state.selection.main.head).toBe(0);
    expect(editor.getValue()).toBe(source);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("keeps focus on a changed composition and never replays a blocked edit", () => {
    const { view, find, onChange } = mount();
    view.focus();
    const composing = vi.spyOn(view, "composing", "get").mockReturnValue(true);
    const button = find(".tw-math-edit");
    const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    button.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    tap(button);
    composing.mockRestore();
    expect(view.hasFocus).toBe(true);
    expect(view.state.selection.main.head).toBe(0);
    expect(onChange).not.toHaveBeenCalled();
    tap(button);
    expect(view.state.selection.main.head).toBe(source.indexOf("x^2"));
  });
});
