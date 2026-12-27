import { redo, redoDepth, undo, undoDepth } from "@codemirror/commands";
import { afterEach, expect, it, vi } from "vitest";
import {
  calloutPlugin,
  createThatsWriteEditor,
  mathBlockPlugin,
  mermaidBlockPlugin,
  mountMermaidBlock,
  setLocale,
  taskListPlugin,
  treeBlockPlugin,
  writingStatsPlugin,
  type ThatsWriteEditorInstance,
} from "../index.js";

const editors: ThatsWriteEditorInstance[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  setLocale("zh-CN");
});

const english = {
  "Markdown 富文本编辑器": "Markdown editor",
  "任务 {text}": "{text} (task)",
  "全文 {stats}": "Total {stats}",
  "选区 {stats}": "Selected {stats}",
  "{han} 汉字 · {words} 词 · {characters} 字符": "{characters} chars",
  "{href}（按住 ⌘/Ctrl 点击打开）": "Open {href}",
  提示: "Tip",
};

it("changes mounted viewport labels without losing focused tasks, reverse selections or history", () => {
  const source = "abc\n\n> [!TIP]\n> 提示\n\n- [ ] {text} $&\n\n[site](https://example.org)";
  const onChange = vi.fn();
  const editor = createThatsWriteEditor({
    parent: document.body,
    initialValue: source,
    plugins: [calloutPlugin(), taskListPlugin(), writingStatsPlugin()],
    onChange,
  });
  editors.push(editor);
  const { view } = editor;
  const content = view.contentDOM;
  view.dispatch({ selection: { anchor: 3, head: 0 } });
  const selection = view.state.selection;
  const task = content.querySelector<HTMLInputElement>(".tw-task-checkbox")!;
  task.focus();
  task.click();
  const checked = source.replace("[ ]", "[x]");
  expect(editor.getValue()).toBe(checked);
  setLocale("en", english);
  expect(view.contentDOM).toBe(content);
  expect(content.getAttribute("aria-label")).toBe("Markdown editor");
  expect(content.querySelector(".tw-callout-title")?.textContent).toBe("Tip");
  expect(content.querySelector("[data-tw-href]")?.getAttribute("title")).toBe(
    "Open https://example.org",
  );
  expect(document.activeElement).toBe(task);
  expect(task.getAttribute("aria-label")).toBe("{text} $& (task)");
  expect(view.dom.querySelector(".tw-writing-stats")?.textContent).toMatch(
    /^Total \d+ charsSelected 3 chars$/,
  );
  expect(onChange).toHaveBeenCalledTimes(1);
  expect(view.state.selection.eq(selection)).toBe(true);
  for (const mode of ["live", "source", "pure"] as const) {
    editor.setMode(mode);
    setLocale("zh-CN");
    expect(editor.getMode()).toBe(mode);
    expect(undoDepth(view.state)).toBe(1);
    expect(undo(view)).toBe(true);
    expect(editor.getValue()).toBe(source);
    setLocale("en", english);
    expect(redoDepth(view.state)).toBe(1);
    expect(redo(view)).toBe(true);
    expect(editor.getValue()).toBe(checked);
    expect(view.state.selection.eq(selection)).toBe(true);
  }
  editor.setReadOnly(true);
  setLocale("en", { ...english, 提示: "Hint" });
  expect(content.querySelector(".tw-callout-title")?.textContent).toBe("Hint");
  expect(content.querySelector<HTMLInputElement>(".tw-task-checkbox")?.disabled).toBe(true);
  expect(editor.getValue()).toBe(checked);
});

it("keeps block previews and image failures mounted, and unsubscribes on destroy", () => {
  const source = [
    "intro",
    "~~~tree\nroot/\n  a\n~~~",
    "~~~math\nx\n~~~",
    "~~~mermaid\ngraph LR\n~~~",
    "![标题](https://example.org/broken.png)",
  ].join("\n\n");
  const editor = createThatsWriteEditor({
    parent: document.body,
    initialValue: source,
    ariaLabel: "专用",
    plugins: [treeBlockPlugin(), mathBlockPlugin(), mermaidBlockPlugin()],
  });
  const content = editor.view.contentDOM;
  const buttons = [...content.querySelectorAll("button")];
  try {
    expect(buttons).toHaveLength(3);
    content.querySelector("img.tw-image-el")!.dispatchEvent(new Event("error"));
    setLocale("en", {
      编辑: "Edit",
      编辑公式源码: "Edit math",
      "编辑 tree 代码块源码": "Edit tree",
      "编辑 Mermaid 图表源码": "Edit diagram",
      "图片加载失败：{alt}": "Failed: {alt}",
    });
    expect(content.getAttribute("aria-label")).toBe("专用");
    expect(buttons.map((button) => button.getAttribute("aria-label"))).toEqual([
      "Edit tree",
      "Edit math",
      "Edit diagram",
    ]);
    expect(buttons.every((button) => button.isConnected && button.textContent === "Edit")).toBe(
      true,
    );
    expect(content.querySelector(".tw-image-fallback")?.textContent).toBe("Failed: 标题");
    expect(editor.getValue()).toBe(source);
  } finally {
    editor.destroy();
  }
  setLocale("zh-CN");
  expect(buttons.map((button) => button.textContent)).toEqual(["Edit", "Edit", "Edit"]);
});

it("updates an existing Mermaid error without interpreting or rewriting its source", () => {
  const host = document.createElement("div");
  const source = "字".repeat(16385);
  const cleanup = mountMermaidBlock(host, source);
  try {
    setLocale("en", { "图表源码超过 {n} 个 UTF-16 码元": "Limit {n}" });
    expect(host.querySelector('[role="status"]')?.textContent).toBe("Limit 16384");
    expect(host.querySelector("span")?.textContent).toBe(source);
  } finally {
    cleanup();
  }
});

it("localizes a pending Mermaid render and keeps the loaded image and manual zoom", async () => {
  vi.useFakeTimers();
  const parent = document.createElement("div");
  const host = parent.appendChild(document.createElement("div"));
  Object.defineProperty(host, "clientWidth", { value: 360 });
  const width = vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(1000);
  const renderer = await import("../plugins/mermaid-renderer.js");
  const render = vi
    .spyOn(renderer, "renderMermaid")
    .mockResolvedValue("data:image/svg+xml,%3Csvg%2F%3E");
  const cleanup = mountMermaidBlock(host, "graph LR\n  A --> B");
  try {
    setLocale("en", {
      "Mermaid 图表": "Diagram",
      "Mermaid 图表，横向滚动": "Scrollable diagram",
      适应宽度: "Fit",
    });
    await vi.runAllTimersAsync();
    const image = host.querySelector("img")!;
    const fit = parent.querySelector("button")!;
    expect(image.alt).toBe("Diagram");
    expect(fit.textContent).toBe("Fit");
    expect(host.getAttribute("aria-label")).toBe("Scrollable diagram");
    fit.click();
    setLocale("fr", { "Mermaid 图表": "Diagramme", 原始尺寸: "Taille réelle" });
    expect(host.querySelector("img")).toBe(image);
    expect(image.alt).toBe("Diagramme");
    expect(parent.querySelector("button")).toBe(fit);
    expect(fit.textContent).toBe("Taille réelle");
    expect(host.dataset.fit).toBe("true");
    expect(host.hasAttribute("aria-label")).toBe(false);
    expect(render).toHaveBeenCalledTimes(1);
  } finally {
    cleanup();
    width.mockRestore();
    render.mockRestore();
    vi.useRealTimers();
  }
});
