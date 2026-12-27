import {
  createThatsWriteEditor,
  highlightPlugin,
  setLocale,
  type ThatsWriteEditorInstance,
  type ThatsWritePlugin,
} from "@thatswrite/core";
import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { contextMenuPlugin, CONTEXT_MENU_PLUGIN_NAME, type ContextMenuContext } from "../index.js";
import "./test-dom.js";

const editors: ThatsWriteEditorInstance[] = [];
afterEach(async () => {
  await act(async () => {
    for (const editor of editors.splice(0)) editor.destroy();
    setLocale("zh-CN");
  });
  vi.restoreAllMocks();
});

function mountEditor(plugin: ThatsWritePlugin = contextMenuPlugin()) {
  const editor = createThatsWriteEditor({
    parent: document.body,
    initialValue: "text",
    plugins: [highlightPlugin(), plugin],
  });
  editors.push(editor);
  const { view } = editor;
  view.dispatch({ selection: { anchor: 0, head: 4 } });
  vi.spyOn(view, "posAtCoords").mockReturnValue(2);
  vi.spyOn(view, "coordsAtPos").mockReturnValue({ top: 20, bottom: 40, left: 80, right: 80 });
  return editor;
}

const menu = () => document.querySelector<HTMLElement>('[role="menu"]');
const items = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
async function dispatch(node: EventTarget, event: Event) {
  await act(async () => {
    node.dispatchEvent(event);
  });
  return event.defaultPrevented;
}
async function open(editor: ThatsWriteEditorInstance) {
  await dispatch(
    editor.view.contentDOM,
    new PointerEvent("pointerdown", { pointerType: "mouse", button: 2, bubbles: true }),
  );
  return dispatch(
    editor.view.contentDOM,
    new MouseEvent("contextmenu", {
      button: 2,
      clientX: 40,
      clientY: 32,
      bubbles: true,
      cancelable: true,
    }),
  );
}
function key(target: EventTarget, name: string, shiftKey = false) {
  return dispatch(
    target,
    new KeyboardEvent("keydown", { key: name, shiftKey, bubbles: true, cancelable: true }),
  );
}

it("renders a keyboard menu at the head and returns focus on Escape", async () => {
  expect(CONTEXT_MENU_PLUGIN_NAME).toBe("context-menu");
  const itemsFor = vi.fn((defaults, _ctx: ContextMenuContext) => defaults);
  const editor = mountEditor(contextMenuPlugin({ items: itemsFor }));
  const { view } = editor;
  view.focus();
  for (const shortcut of ["ContextMenu", "F10"]) {
    expect(await key(view.contentDOM, shortcut, shortcut === "F10")).toBe(true);
    expect(itemsFor.mock.calls.at(-1)?.[1]).toMatchObject({
      trigger: "keyboard",
      offset: 4,
      coords: { x: 80, y: 40 },
    });
    expect(menu()?.getAttribute("aria-label")).toBe("编辑器右键菜单");
    expect(items().map((item) => item.textContent)).toEqual([
      "加粗",
      "斜体",
      "荧光笔",
      "删除线",
      "行内代码",
    ]);
    await vi.waitFor(() => expect(document.activeElement).toBe(items()[0]));
    await key(document.activeElement!, "ArrowDown");
    expect(document.activeElement).toBe(items()[1]);
    await key(document.activeElement!, "Escape");
    expect(menu()).toBeNull();
    expect(view.hasFocus).toBe(true);
    expect(view.state.selection.main).toMatchObject({ anchor: 0, head: 4 });
  }
  expect(view.posAtCoords).not.toHaveBeenCalled();
});

it("supports removing, reordering, disabling and replacing actions without leaking to other instances", async () => {
  const action = vi.fn();
  const plugin = contextMenuPlugin({
    items(defaults) {
      return [
        { ...defaults[1]!, disabled: true },
        { ...defaults[0]!, label: "Custom", action },
        { id: "extra", label: "Extra", action },
      ];
    },
  });
  const editor = mountEditor(plugin);
  const other = mountEditor(plugin);
  expect(await open(editor)).toBe(true);
  expect(items().map((item) => item.textContent)).toEqual(["斜体", "Custom", "Extra"]);
  expect(items()[0]?.getAttribute("aria-disabled")).toBe("true");
  await act(async () => {
    items()[0]!.click();
  });
  expect(action).not.toHaveBeenCalled();
  expect(await open(other)).toBe(true);
  expect(document.querySelectorAll('[role="menu"]')).toHaveLength(1);
  await act(async () => {
    items()[1]!.click();
  });
  expect(action).toHaveBeenCalledTimes(1);
  expect(action.mock.calls[0]![0].view).toBe(other.view);
  expect(menu()).toBeNull();
  expect(other.view.hasFocus).toBe(true);
  expect(other.getValue()).toBe("text");
  expect(editor.getValue()).toBe("text");
});

it("preserves the native menu for an empty result and runs a built-in item on Enter", async () => {
  const editor = mountEditor(contextMenuPlugin({ items: () => [] }));
  expect(await open(editor)).toBe(false);
  expect(menu()).toBeNull();
  const other = mountEditor();
  expect(await open(other)).toBe(true);
  await vi.waitFor(() => expect(document.activeElement).toBe(items()[0]));
  expect(await key(document.activeElement!, "Enter")).toBe(true);
  await dispatch(
    document.activeElement!,
    new KeyboardEvent("keyup", { key: "Enter", bubbles: true, cancelable: true }),
  );
  expect(other.getValue()).toBe("**text**");
  expect(menu()).toBeNull();
  expect(other.view.hasFocus).toBe(true);
});

it("respects focus explicitly moved by a custom action", async () => {
  const host = document.createElement("button");
  document.body.append(host);
  try {
    const editor = mountEditor(
      contextMenuPlugin({
        items: () => [{ id: "focus", label: "Focus", action: () => host.focus() }],
      }),
    );
    expect(await open(editor)).toBe(true);
    await act(async () => {
      items()[0]!.click();
    });
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(host);
  } finally {
    host.remove();
  }
});

it("allows menu scrolling and dismisses outside, on locale change and on teardown", async () => {
  const editor = mountEditor();
  await open(editor);
  await dispatch(menu()!, new Event("scroll"));
  expect(menu()).toBeTruthy();
  await dispatch(editor.view.scrollDOM, new Event("scroll"));
  expect(menu()).toBeNull();
  await open(editor);
  await dispatch(document.body, new PointerEvent("pointerdown", { bubbles: true }));
  expect(menu()).toBeNull();
  await open(editor);
  await act(async () => setLocale("en", { 加粗: "Bold", 编辑器右键菜单: "Editor menu" }));
  expect(menu()).toBeNull();
  await open(editor);
  expect(items()[0]?.textContent).toBe("Bold");
  expect(menu()?.getAttribute("aria-label")).toBe("Editor menu");
  await act(async () => editor.setPlugins([]));
  expect(menu()).toBeNull();
});
