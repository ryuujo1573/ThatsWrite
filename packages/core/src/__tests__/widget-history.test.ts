import { redoDepth, undoDepth } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createThatsWriteEditor } from "../create-editor.js";
import { tableEditingPlugin } from "../plugins/table-editing-plugin.js";
import type { ThatsWriteEditorInstance, ThatsWriteEditorOptions } from "../types.js";

const editors: ThatsWriteEditorInstance[] = [];
const task = "- [ ] 任务";
const table = "a|b\n---|---\n1|2";

function mount(initialValue = task, options: Partial<ThatsWriteEditorOptions> = {}) {
  const onChange = vi.fn();
  const editor = createThatsWriteEditor({
    parent: document.body,
    initialValue,
    onChange,
    ...options,
  });
  editors.push(editor);
  const { view } = editor;
  const checkbox = () => view.contentDOM.querySelector<HTMLInputElement>(".tw-task-checkbox")!;
  return { editor, view, checkbox, onChange };
}

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  vi.restoreAllMocks();
});

function press(target: HTMLElement, key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

describe("History shortcuts on focused editor controls", () => {
  it("scrolls to the focused checkbox on replay even with the text caret at the top", () => {
    const source = "开头\n\n" + task;
    const { view, checkbox } = mount(source);
    const input = checkbox();
    input.focus();
    input.click();
    const scroll = vi.spyOn(EditorView, "scrollIntoView");
    for (const key of ["z", "y"]) {
      scroll.mockClear();
      expect(press(input, key, { ctrlKey: true })).toBe(true);
      expect(scroll).toHaveBeenCalledWith(source.indexOf("["));
      expect(document.activeElement).toBe(input);
      expect(view.state.selection.main.head).toBe(0);
    }
    input.blur();
    scroll.mockClear();
    expect(press(view.contentDOM, "z", { ctrlKey: true })).toBe(true);
    expect(scroll).not.toHaveBeenCalled();
  });

  it.each(["pure", "live"] as const)(
    "undoes and redoes a task in %s without moving focus",
    (initialMode) => {
      const { editor, view, checkbox, onChange } = mount(task, { initialMode });
      const input = checkbox();
      input.focus();
      expect(press(input, "z", { ctrlKey: true })).toBe(false);
      input.click();
      expect(press(input, "y", { ctrlKey: true })).toBe(false);
      expect(press(input, "z", { ctrlKey: true })).toBe(true);
      expect(editor.getValue()).toBe(task);
      expect(document.activeElement).toBe(input);
      expect(input.checked).toBe(false);
      expect(undoDepth(view.state)).toBe(0);
      expect(redoDepth(view.state)).toBe(1);
      expect(press(input, "z", { ctrlKey: true })).toBe(false);
      expect(press(input, "y", { ctrlKey: true })).toBe(true);
      expect(input.checked).toBe(true);
      expect(document.activeElement).toBe(input);
      expect(onChange.mock.calls).toEqual([["- [x] 任务"], [task], ["- [x] 任务"]]);
    },
  );

  it.each(["pure", "live"] as const)(
    "routes the panel outside contentDOM in %s and restores the selected cell",
    (initialMode) => {
      const { editor, view, onChange } = mount(table, {
        initialMode,
        plugins: [tableEditingPlugin()],
      });
      view.dispatch({ selection: { anchor: table.length, head: table.length - 1 } });
      const selection = view.state.selection;
      const button = view.dom.querySelector<HTMLButtonElement>(".cm-panels .tw-table-next")!;
      expect(view.contentDOM.contains(button)).toBe(false);
      expect(button.textContent).toBe("加行");
      button.focus();
      button.click();
      const appended = table + "\n|  |  |";
      expect(editor.getValue()).toBe(appended);
      expect(document.activeElement).toBe(button);
      expect(press(button, " ")).toBe(false);
      expect(press(button, "Tab", { shiftKey: true })).toBe(false);
      expect(press(button, "z", { ctrlKey: true })).toBe(true);
      expect(editor.getValue()).toBe(table);
      expect(view.state.selection.eq(selection)).toBe(true);
      expect(button.textContent).toBe("加行");
      expect(document.activeElement).toBe(button);
      expect(press(button, "Z", { ctrlKey: true, shiftKey: true })).toBe(true);
      expect(view.state.selection.main.head).toBe(table.length + 3);
      expect(document.activeElement).toBe(button);
      expect(onChange.mock.calls).toEqual([[appended], [table], [appended]]);
    },
  );

  it.each(["MacIntel", "iPad"])("uses Command on %s and leaves Control alone", (platform) => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
    const { checkbox, editor } = mount();
    const input = checkbox();
    input.focus();
    input.click();
    expect(press(input, "z", { ctrlKey: true })).toBe(false);
    expect(press(input, "z", { metaKey: true })).toBe(true);
    expect(editor.getValue()).toBe(task);
    expect(press(input, "y", { metaKey: true })).toBe(false);
    expect(press(input, "z", { metaKey: true, shiftKey: true })).toBe(true);
    expect(editor.getValue()).toBe("- [x] 任务");
  });

  it("leaves native keys, other shortcuts, cancelled events and IME input untouched", () => {
    const { view, checkbox, onChange } = mount();
    const input = checkbox();
    input.focus();
    input.click();
    for (const key of [" ", "Tab", "Enter", "z", "y"]) expect(press(input, key)).toBe(false);
    for (const key of ["b", "u", "a"]) expect(press(input, key, { ctrlKey: true })).toBe(false);
    for (const extra of [
      { altKey: true },
      { metaKey: true },
      { keyCode: 229 },
      { isComposing: true },
    ]) {
      expect(press(input, "z", { ctrlKey: true, ...extra })).toBe(false);
    }
    input.addEventListener("keydown", (event) => event.preventDefault(), { once: true });
    expect(press(input, "z", { ctrlKey: true })).toBe(true);
    view.contentDOM.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    expect(view.compositionStarted).toBe(true);
    expect(press(input, "z", { ctrlKey: true })).toBe(false);
    view.contentDOM.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    const composing = vi.spyOn(view, "composing", "get").mockReturnValue(true);
    expect(press(input, "z", { ctrlKey: true })).toBe(false);
    composing.mockRestore();
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(press(input, "z", { ctrlKey: true })).toBe(true);
  });

  it("ignores unrelated, unfocused and read-only controls, even with history", () => {
    const { view, editor, checkbox } = mount();
    const input = checkbox();
    input.click();
    const other = view.dom.appendChild(document.createElement("button"));
    other.focus();
    expect(press(input, "z", { ctrlKey: true })).toBe(false);
    expect(press(other, "z", { ctrlKey: true })).toBe(false);
    editor.setReadOnly(true);
    const locked = checkbox();
    locked.disabled = false;
    locked.focus();
    expect(document.activeElement).toBe(locked);
    expect(press(locked, "z", { ctrlKey: true })).toBe(false);
    expect(editor.getValue()).toBe("- [x] 任务");
    expect(undoDepth(view.state)).toBe(1);
  });

  it("does not fall through to an enclosing editor when the inner history is empty", () => {
    const outer = mount();
    outer.checkbox().click();
    const inner = mount(task, { parent: outer.view.dom });
    const input = inner.checkbox();
    input.focus();
    input.click();
    expect(press(input, "z", { ctrlKey: true })).toBe(true);
    expect(press(input, "z", { ctrlKey: true })).toBe(false);
    expect(inner.editor.getValue()).toBe(task);
    expect(outer.editor.getValue()).toBe("- [x] 任务");
    expect(outer.onChange).toHaveBeenCalledTimes(1);
  });

  it("leaves source mode to the editor and handles a fresh state once", () => {
    const { editor, view, checkbox } = mount();
    const original = checkbox();
    original.focus();
    original.click();
    editor.setMode("source");
    expect(press(original, "z", { ctrlKey: true })).toBe(false);
    expect(editor.getValue()).toBe("- [x] 任务");
    view.focus();
    expect(press(view.contentDOM, "z", { ctrlKey: true })).toBe(true);
    expect(editor.getValue()).toBe(task);
    editor.setMode("pure");
    editor.setValue(task, { resetHistory: true });
    const current = checkbox();
    current.focus();
    expect(press(current, "y", { ctrlKey: true })).toBe(false);
    current.click();
    current.click();
    expect(press(current, "z", { ctrlKey: true })).toBe(true);
    expect(undoDepth(view.state)).toBe(1);
    expect(editor.getValue()).toBe("- [x] 任务");
  });

  it("checks focus inside the view's own shadow root", () => {
    const host = document.body.appendChild(document.createElement("div"));
    try {
      const root = host.attachShadow({ mode: "open" });
      const parent = root.appendChild(document.createElement("div"));
      const { editor, checkbox } = mount(task, { parent });
      const current = checkbox();
      current.focus();
      expect(root.activeElement).toBe(current);
      current.click();
      expect(press(current, "z", { ctrlKey: true })).toBe(true);
      expect(editor.getValue()).toBe(task);
      expect(press(current, "y", { ctrlKey: true })).toBe(true);
      expect(editor.getValue()).toBe("- [x] 任务");
    } finally {
      host.remove();
    }
  });
});
