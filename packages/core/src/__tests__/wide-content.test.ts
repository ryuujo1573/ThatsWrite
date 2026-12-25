import { redo, undo, undoDepth } from "@codemirror/commands";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { createThatsWriteEditor, treeBlockPlugin } from "../index.js";

const source = "前文\n\n~~~tree\nroot/\n  deeply-nested-name.txt # 注释\n~~~\n\n后文";

function mount() {
  const parent = document.body.appendChild(document.createElement("div"));
  const onChange = vi.fn();
  const editor = createThatsWriteEditor({
    parent,
    initialValue: source,
    plugins: [treeBlockPlugin()],
    onChange,
  });
  function unmount() {
    if (!parent.isConnected) return;
    editor.destroy();
    parent.remove();
  }
  onTestFinished(unmount);
  return { editor, onChange, parent, unmount };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it("tracks overflow on the tree body only and disconnects the observer on replacement and destroy", () => {
  const sizes = new Map<Element, () => void>();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private notify: () => void) {}
      observe(node: Element) {
        sizes.set(node, this.notify);
      }
      disconnect() {
        for (const [node, callback] of sizes) {
          if (callback === this.notify) sizes.delete(node);
        }
      }
    },
  );
  const { parent, editor, onChange, unmount } = mount();
  const { view } = editor;
  const scroll = parent.querySelector<HTMLElement>(".tw-tree-block > .tw-table-scroll")!;
  const table = scroll.querySelector("table.tw-tree-table")!;
  const edit = parent.querySelector<HTMLButtonElement>(".tw-tree-header > .tw-tree-edit-btn")!;
  expect(scroll.previousElementSibling).toBe(edit.parentElement);
  expect(table.querySelector("tr:last-child .tw-tree-cell-comment")?.textContent).toBe("注释");
  expect(sizes.has(scroll)).toBe(true);
  expect(sizes.get(table)).toBe(sizes.get(scroll));
  let width = 240;
  Object.defineProperties(scroll, {
    clientWidth: { get: () => width },
    scrollWidth: { value: 240 },
  });
  sizes.get(table)!();
  expect(scroll.hasAttribute("tabindex")).toBe(false);
  width = 160;
  sizes.get(scroll)!();
  expect(scroll.tabIndex).toBe(0);
  expect(scroll.getAttribute("role")).toBe("region");
  expect(scroll.getAttribute("aria-label")).toContain("目录树");
  scroll.focus();
  expect(document.activeElement).toBe(scroll);
  for (const key of ["ArrowRight", "ArrowDown", "Tab"]) {
    expect(
      scroll.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })),
    ).toBe(true);
  }
  expect(view.state.selection.main.head).toBe(0);
  width = 240;
  sizes.get(scroll)!();
  expect(scroll.hasAttribute("tabindex")).toBe(false);
  expect(scroll.hasAttribute("role")).toBe(false);
  edit.click();
  expect(view.state.selection.main.head).toBe(source.indexOf("root/"));
  expect(sizes.has(scroll)).toBe(false);
  expect(sizes.has(table)).toBe(false);
  editor.setMode("live");
  const preview = parent.querySelector(".tw-tree-block-preview > .tw-table-scroll")!;
  expect(sizes.has(preview)).toBe(true);
  expect(parent.querySelector(".tw-tree-edit-btn")).toBeNull();
  editor.setMode("source");
  expect(sizes.has(preview)).toBe(false);
  expect(parent.querySelector(".tw-tree-block")).toBeNull();
  editor.setReadOnly(true);
  editor.setMode("pure");
  const readOnly = parent.querySelector<HTMLElement>(".tw-tree-block > .tw-table-scroll")!;
  expect(sizes.has(readOnly)).toBe(true);
  expect(parent.querySelector(".tw-tree-edit-btn")).toBeNull();
  view.dispatch({ selection: { anchor: 0 } });
  readOnly.querySelector("tr")!.click();
  expect(view.state.selection.main.head).toBe(0);
  expect(editor.getValue()).toBe(source);
  expect(onChange).not.toHaveBeenCalled();
  expect(undoDepth(view.state)).toBe(0);
  unmount();
  expect(sizes.has(readOnly)).toBe(false);
});

it("preserves native scrolling and selected text while keeping a single row click editable", () => {
  const { parent, editor, onChange } = mount();
  const { view } = editor;
  const scroll = parent.querySelector<HTMLElement>(".tw-table-scroll")!;
  const row = scroll.querySelector("tr")!;
  const down = () => row.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  down();
  scroll.scrollLeft = 80;
  row.click();
  expect(view.state.selection.main.head).toBe(0);
  down();
  row.dispatchEvent(new Event("pointercancel", { bubbles: true }));
  row.click();
  expect(view.state.selection.main.head).toBe(0);
  const selection = document.getSelection()!;
  selection.selectAllChildren(row.querySelector(".tw-tree-label")!);
  row.click();
  expect(view.state.selection.main.head).toBe(0);
  selection.removeAllRanges();
  expect(
    row.dispatchEvent(new WheelEvent("wheel", { deltaY: 10, bubbles: true, cancelable: true })),
  ).toBe(true);
  expect(row.dispatchEvent(new Event("touchmove", { bubbles: true, cancelable: true }))).toBe(true);
  down();
  row.click();
  expect(view.state.selection.main.head).toBe(source.indexOf("root/"));
  expect(parent.querySelector(".tw-tree-block")).toBeNull();
  expect(onChange).not.toHaveBeenCalled();
  view.dispatch(view.state.replaceSelection("new-"));
  expect(onChange).toHaveBeenCalledExactlyOnceWith(source.replace("root/", "new-root/"));
  expect(undo(view)).toBe(true);
  expect(editor.getValue()).toBe(source);
  expect(redo(view)).toBe(true);
  expect(editor.getValue()).toBe(source.replace("root/", "new-root/"));
});
