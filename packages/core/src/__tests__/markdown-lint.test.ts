import { redo, undo, undoDepth } from "@codemirror/commands";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { createThatsWriteEditor } from "../create-editor.js";
import { setLocale } from "../i18n.js";
import { highlightPlugin } from "../plugins/highlight-plugin.js";
import { markdownLintPlugin, type MarkdownLintOptions } from "../plugins/markdown-lint-plugin.js";
import type { LintRequest, LintResponse } from "../plugins/markdown-lint-worker.js";
import type { ThatsWriteEditorInstance } from "../types.js";

// Only the message transport is simulated. Exercise the actual worker handler,
// official markdownlint engine, editor grammar, panel and history together.
const port = {
  onmessage: undefined as undefined | ((event: { data: LintRequest }) => void),
  postMessage: vi.fn<(response: LintResponse) => void>(),
};

class TestWorker {
  static workers: TestWorker[] = [];
  requests: LintRequest[] = [];
  onmessage?: (message: { data: LintResponse }) => void;
  onerror?: () => void;
  terminate = vi.fn();

  constructor() {
    TestWorker.workers.push(this);
  }

  postMessage(data: LintRequest) {
    this.requests.push(data);
  }

  finish(index = this.requests.length - 1) {
    port.postMessage.mockClear();
    vi.stubGlobal("self", port);
    try {
      port.onmessage!({ data: this.requests[index]! });
    } finally {
      vi.stubGlobal("self", window);
    }
    expect(port.postMessage).toHaveBeenCalledOnce();
    const response = port.postMessage.mock.calls[0]![0];
    this.onmessage!({ data: response });
    return response;
  }
}

let editor: ThatsWriteEditorInstance;
const panel = () => editor.view.dom.querySelector<HTMLElement>(".tw-markdown-lint")!;
const toggle = () => panel().querySelector("button")!;
const button = (text: string) =>
  Array.from(panel().querySelectorAll("button")).find((item) => item.textContent!.includes(text));
function mount(source: string, options: MarkdownLintOptions = {}, readOnly = false) {
  editor = createThatsWriteEditor({
    parent: document.body,
    initialValue: source,
    plugins: [highlightPlugin(), markdownLintPlugin({ delay: 10, ...options })],
    readOnly,
  });
  toggle().click();
  vi.advanceTimersByTime(10);
  return TestWorker.workers[0]!;
}

beforeAll(async () => {
  vi.stubGlobal("self", port);
  await import("../plugins/markdown-lint-worker.js");
  vi.unstubAllGlobals();
  Range.prototype.getClientRects = () => document.body.getClientRects();
  return () => {
    Reflect.deleteProperty(Range.prototype, "getClientRects");
  };
});

beforeEach(() => {
  vi.useFakeTimers();
  TestWorker.workers = [];
  vi.stubGlobal("Worker", TestWorker);
});

afterEach(() => {
  editor.destroy();
  document.getSelection()?.removeAllRanges();
  setLocale("zh-CN");
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("is opt-in and cancels pending work when removed before the debounce", () => {
  editor = createThatsWriteEditor({ parent: document.body, initialValue: "#Title" });
  expect(panel()).toBeNull();
  const plugin = markdownLintPlugin();
  expect(plugin.name).toBe("markdown-lint");
  editor.setPlugins([plugin]);
  expect(toggle().getAttribute("aria-expanded")).toBe("false");
  editor.setPlugins([]);
  vi.advanceTimersByTime(500);
  expect(panel()).toBeNull();
  expect(TestWorker.workers).toHaveLength(0);
});

it("uses local rule settings, keeps raw text private and translates live without relinting", () => {
  const source = "<!-- markdownlint-disable MD013 -->\n\n私密文档 🌱 " + "abc ".repeat(12);
  const worker = mount(source, { config: { default: false, MD013: { line_length: 40 } } });
  const { issues } = worker.finish();
  expect(issues?.map((issue) => issue.rule)).toEqual(["MD013"]);
  expect(JSON.stringify(issues)).not.toContain("私密文档");
  expect(button("此行过长")).toBeDefined();
  setLocale("en", {
    此行过长: "Line too long",
    "第 {n} 行，第 {column} 列": "Line {n}, column {column}",
    "定位到{issue}": "Go to {issue}",
    "Markdown 有 {n} 个问题": "{n} issue",
  });
  expect(toggle().textContent).toBe("1 issue");
  expect(button("Line too long")?.getAttribute("aria-label")).toContain("Go to Line 3");
  setLocale("ja", { 此行过长: "行が長すぎます" });
  expect(button("行が長すぎます")?.textContent).toContain("MD013");
  expect(worker.requests).toHaveLength(1);
  expect(undoDepth(editor.view.state)).toBe(0);
});

it.each(["pure", "live", "source"] as const)(
  "maps reversed selections and replays one rule batch in %s",
  (mode) => {
    const source = "#   标题\n\n中🌱文 \n\n后文 \n";
    const worker = mount(source);
    const { view } = editor;
    editor.setMode(mode);
    view.dispatch({
      selection: { anchor: source.indexOf("后文") + 2, head: source.indexOf("中") },
    });
    const before = view.state.selection;
    worker.finish();
    button("修复全部 MD009（2 处）")!.click();
    const expected = "#   标题\n\n中🌱文\n\n后文\n";
    expect(editor.getValue()).toBe(expected);
    expect(undoDepth(view.state)).toBe(1);
    const after = view.state.selection;
    expect(after.main.anchor).toBe(before.main.anchor - 1);
    expect(after.main.head).toBe(before.main.head);
    editor.setMode(mode === "pure" ? "source" : "pure");
    editor.setPlugins([]);
    expect(worker.terminate).toHaveBeenCalledOnce();
    for (let i = 0; i < 3; i++) {
      expect(undo(view)).toBe(true);
      expect(editor.getValue()).toBe(source);
      expect(view.state.selection.eq(before)).toBe(true);
      expect(redo(view)).toBe(true);
      expect(editor.getValue()).toBe(expected);
      expect(view.state.selection.eq(after)).toBe(true);
    }
  },
);

it("locates a UTF-16 range in read-only mode and rechecks edit access on click", () => {
  const source = "# 标题\n\n🚲中文 \n";
  const worker = mount(source, {}, true);
  worker.finish();
  expect(button("修复此处")).toBeUndefined();
  button("第 3 行，第 5 列")!.click();
  expect(editor.view.state.selection.main.from).toBe(source.length - 2);
  expect(editor.view.state.selection.main.to).toBe(source.length - 1);
  editor.setReadOnly(false);
  const stale = button("修复此处")!;
  editor.setReadOnly(true);
  stale.click();
  expect(editor.getValue()).toBe(source);
  editor.setReadOnly(false);
  button("修复此处")!.click();
  expect(editor.getValue()).toBe("# 标题\n\n🚲中文\n");
});

it("honors official edits for heading spacing and the final newline one at a time", () => {
  const worker = mount("#Title\n\n##   Next\n\nText");
  for (const [rule, expected] of [
    ["MD018", "# Title\n\n##   Next\n\nText"],
    ["MD019", "# Title\n\n## Next\n\nText"],
    ["MD047", "# Title\n\n## Next\n\nText\n"],
  ] as const) {
    worker.finish();
    button(rule)!.parentElement!.querySelectorAll("button")[1]!.click();
    expect(editor.getValue()).toBe(expected);
    vi.advanceTimersByTime(10);
  }
  worker.finish();
  expect(toggle().textContent).toContain("未发现问题");
  expect(undoDepth(editor.view.state)).toBe(3);
});

it("leaves fenced code, tables, callouts, highlights, hard breaks and inline code untouched", () => {
  const protectedText = [
    "~~~mermaid",
    "A --> B ",
    "~~~",
    "",
    "| a | b | ",
    "| --- | --- |",
    "| c | d | ",
    "",
    "> [!NOTE] ",
    "> abc ",
    "",
    "==hi=={.red} ",
    "",
    "abc   ",
    "def",
    "",
    "abc\\ ",
    "",
    "`start ",
    "end`",
    "",
    "~~~",
    "#Embedded ",
    "~~~",
  ].join("\n");
  const worker = mount("top \n\n" + protectedText + "\n\nend \n", {
    config: { default: false, MD009: { code_blocks: true, strict: true } },
  });
  expect(worker.finish().issues!.length).toBeGreaterThan(8);
  expect(panel().querySelectorAll("li button:nth-child(2)")).toHaveLength(2);
  button("修复全部 MD009（2 处）")!.click();
  expect(editor.getValue()).toBe("top\n\n" + protectedText + "\n\nend\n");
});

it("ignores late replies and detached actions after edits, document reset and shutdown", () => {
  const worker = mount("#Old");
  worker.finish();
  const fix = button("修复此处")!;
  editor.setValue("New\n");
  fix.click();
  worker.finish(0);
  expect(button("MD018")).toBeUndefined();
  vi.advanceTimersByTime(10);
  worker.finish(1);
  worker.finish(0);
  expect(editor.getValue()).toBe("New\n");
  expect(button("MD018")).toBeUndefined();
  editor.setValue("# Fresh\n", { resetHistory: true });
  expect(worker.terminate).toHaveBeenCalledOnce();
  worker.finish(0);
  vi.advanceTimersByTime(10);
  const fresh = TestWorker.workers.at(-1)!;
  fresh.finish();
  expect(toggle().textContent).toContain("未发现问题");
  editor.setPlugins([]);
  fresh.finish();
  expect(panel()).toBeNull();
  expect(editor.getValue()).toBe("# Fresh\n");
});

it("defers checks and rejects old actions during composition", () => {
  const worker = mount("#Title");
  worker.finish();
  const fix = button("修复此处")!;
  const { contentDOM } = editor.view;
  contentDOM.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  fix.click();
  editor.view.dispatch({ changes: { from: 6, insert: "中" }, userEvent: "input.type.compose" });
  vi.advanceTimersByTime(100);
  expect(editor.getValue()).toBe("#Title中");
  expect(worker.requests).toHaveLength(1);
  contentDOM.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
  vi.advanceTimersByTime(100);
  expect(worker.requests).toHaveLength(2);
  worker.finish();
  expect(button("MD018")).toBeDefined();
});

it("recovers from a worker error and limits the initial list without dropping batch fixes", () => {
  const worker = mount("word \n\n".repeat(30), { config: { default: false, MD009: true } });
  worker.onerror!();
  expect(worker.terminate).toHaveBeenCalledOnce();
  button("重新检查")!.click();
  vi.advanceTimersByTime(10);
  TestWorker.workers.at(-1)!.finish();
  expect(panel().querySelectorAll("li")).toHaveLength(25);
  button("显示更多问题")!.click();
  expect(panel().querySelectorAll("li")).toHaveLength(30);
  button("修复全部 MD009（30 处）")!.click();
  expect(editor.getValue()).toBe("word\n\n".repeat(30));
});

it("locates complete emoji clusters even when the engine points inside a surrogate pair", () => {
  const worker = mount("#🌱");
  worker.finish();
  button("MD047")!.click();
  const { state } = editor.view;
  expect(state.sliceDoc(state.selection.main.from, state.selection.main.to)).toBe("🌱");
  button("MD018")!.click();
  const range = editor.view.state.selection.main;
  expect(editor.view.state.sliceDoc(range.from, range.to)).toBe("#🌱");
});

it("accounts for a BOM in engine columns without rewriting the first line", () => {
  const worker = mount("\uFEFF#Title ");
  worker.finish();
  button("MD009")!.click();
  expect(editor.view.state.selection.main.from).toBe(7);
  expect(button("修复此处")).toBeUndefined();
});

it("cancels in-flight work without letting late errors or timeouts replace newer results", () => {
  const worker = mount("#Old");
  editor.setValue("# New\n");
  expect(worker.terminate).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(10);
  const next = TestWorker.workers.at(-1)!;
  expect(next).not.toBe(worker);
  next.finish();
  worker.finish();
  worker.onerror!();
  expect(toggle().textContent).toContain("未发现问题");
  expect(next.terminate).not.toHaveBeenCalled();
  editor.setValue("#Third");
  vi.advanceTimersByTime(30_010);
  expect(next.terminate).toHaveBeenCalledOnce();
  expect(toggle().textContent).toContain("检查失败");
  next.finish();
  expect(button("MD018")).toBeUndefined();
});

function preview(worker: TestWorker) {
  button("格式化文档")!.click();
  expect(worker.requests.at(-1)?.format).toBeDefined();
  return worker.finish().preview!;
}

it.each(["pure", "live", "source"] as const)(
  "previews a multi-rule document batch and maps selection through a single history event in %s",
  (mode) => {
    const source =
      "#Heading\n正文 \n\n\n##   Next\n-   alpha\n-  beta\n\n1.   one\n9.  two\n\n尾段 ";
    const expected = "# Heading\n\n正文\n\n## Next\n\n- alpha\n- beta\n\n1. one\n2. two\n\n尾段\n";
    const worker = mount(source);
    const { view } = editor;
    editor.setMode(mode);
    view.dispatch({
      selection: { anchor: source.indexOf("two") + 3, head: source.indexOf("alpha") },
    });
    const before = view.state.selection;
    worker.finish();
    toggle().click();
    const { edits } = preview(worker);
    expect(new Set(edits.map((edit) => edit.rule))).toEqual(
      new Set(["MD009", "MD012", "MD018", "MD019", "MD022", "MD029", "MD030", "MD047"]),
    );
    expect(panel().querySelector("pre")!.textContent).toContain("− #Heading\n+ #␠Heading");
    expect(panel().querySelector("pre")!.textContent).toContain("− 9.␠␠two\n+ 2.␠two");
    expect(panel().querySelector("pre")!.textContent).toContain("− ↵\n+ ∅");
    expect(editor.getValue()).toBe(source);
    expect(undoDepth(view.state)).toBe(0);
    const stale = button("确认格式化")!;
    button("取消")!.click();
    stale.click();
    expect(editor.getValue()).toBe(source);
    expect(view.state.selection.eq(before)).toBe(true);
    preview(worker);
    const confirm = button("确认格式化")!;
    confirm.click();
    confirm.click();
    expect(editor.getValue()).toBe(expected);
    expect(undoDepth(view.state)).toBe(1);
    const after = view.state.selection;
    expect(after.main.anchor).toBe(expected.indexOf("two") + 3);
    expect(after.main.head).toBe(expected.indexOf("alpha"));
    editor.setPlugins([]);
    for (let i = 0; i < 3; i++) {
      expect(undo(view)).toBe(true);
      expect(editor.getValue()).toBe(source);
      expect(view.state.selection.eq(before)).toBe(true);
      expect(redo(view)).toBe(true);
      expect(editor.getValue()).toBe(expected);
      expect(view.state.selection.eq(after)).toBe(true);
    }
  },
);

it("preserves front matter, fenced languages, tables, task markers, hard breaks and nested content byte for byte", () => {
  const header = "---\ntitle: Test   \n\n\nlist: [one, two]\n---\n";
  const blocks = [
    ...["mermaid", "tree", "math", "js"].map(
      (lang) => "```" + lang + "\n#Inside   \n-   code\n\n\nline  \n```",
    ),
    "| a | b |  \n| --- | --- |\n| x | y |   ",
    "title   \nnext  \nend\\\nmore",
    "==highlight=={.red}   ",
    "> [!NOTE] \n> body  ",
    "- [x] task  \n  -   nested",
    "    #code  \n    -   code",
  ].join("\n\n");
  const worker = mount(header + "#   Heading\n\n" + blocks + "\n\nlast ", {
    config: {
      MD009: { code_blocks: true, strict: true, br_spaces: 0 },
      MD048: { style: "tilde" },
      MD055: { style: "no_leading_or_trailing" },
    },
  });
  worker.finish();
  const result = preview(worker);
  expect(result.skipped).toBeGreaterThan(5);
  expect(panel().textContent).toContain("受保护或不兼容");
  button("确认格式化")!.click();
  expect(editor.getValue()).toBe(header + "# Heading\n\n" + blocks + "\n\nlast\n");
});

it("uses the configured rules and inserts blank lines only at top-level boundaries", () => {
  const source = "#  H\ntext \n-   item\n\ntext\n~~~tree\n#Heading  \n~~~\nend ";
  const worker = mount(source, {
    config: { default: false, MD030: { ul_single: 2 }, MD031: true, MD032: true },
  });
  worker.finish();
  preview(worker);
  button("确认格式化")!.click();
  expect(editor.getValue()).toBe(
    "#  H\ntext \n\n-  item\n\ntext\n\n~~~tree\n#Heading  \n~~~\n\nend ",
  );
});

it("explains skipped changes and offers no confirmation when the only fixes are protected", () => {
  const source = "~~~math\na   \n~~~\n";
  const worker = mount(source, { config: { default: false, MD009: { code_blocks: true } } });
  worker.finish();
  expect(preview(worker)).toEqual({ edits: [], skipped: 1 });
  expect(button("确认格式化")).toBeUndefined();
  expect(panel().textContent).toContain("没有可安全应用");
  button("取消")!.click();
  expect(editor.getValue()).toBe(source);
});

it("invalidates async previews and detached confirmations across edits, read-only, IME and shutdown", () => {
  const worker = mount("#Old");
  worker.finish();
  button("格式化文档")!.click();
  editor.setValue("#New");
  worker.finish();
  expect(button("确认格式化")).toBeUndefined();
  vi.advanceTimersByTime(10);
  const fresh = TestWorker.workers.at(-1)!;
  fresh.finish();
  preview(fresh);
  const stale = button("确认格式化")!;
  editor.setReadOnly(true);
  expect(button("格式化文档")!.hidden).toBe(true);
  editor.setReadOnly(false);
  stale.click();
  expect(editor.getValue()).toBe("#New");
  preview(fresh);
  const ime = button("确认格式化")!;
  editor.view.contentDOM.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  ime.click();
  editor.view.contentDOM.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
  vi.advanceTimersByTime(100);
  fresh.finish();
  preview(fresh);
  const detached = button("确认格式化")!;
  editor.setPlugins([]);
  detached.click();
  expect(editor.getValue()).toBe("#New");
  expect(undoDepth(editor.view.state)).toBe(1);
  expect(undo(editor.view)).toBe(true);
  expect(editor.getValue()).toBe("#Old");
  expect(undoDepth(editor.view.state)).toBe(0);
});

it("preserves ambiguous front matter and avoids changing mixed indentation or merging paragraphs", () => {
  const worker = mount("---\ntitle:  Example \n#NotAHeading\n-   item\n", {
    config: { MD012: { maximum: 0 } },
  });
  worker.finish();
  expect(preview(worker).edits).toHaveLength(0);
  const nested = "-   parent\n  -   child";
  editor.setValue(nested + "\n\ntext \n\n\nend\n");
  vi.advanceTimersByTime(10);
  worker.finish();
  preview(worker);
  button("确认格式化")!.click();
  expect(editor.getValue()).toBe(nested + "\n\ntext\n\nend\n");
});

it("updates a pending preview with the locale and discards it on plugin replacement", () => {
  const worker = mount("#  Local");
  worker.finish();
  preview(worker);
  setLocale("en", {
    格式化文档: "Format document",
    确认格式化: "Apply formatting",
    "第 {n} 行": "Line {n}",
    取消: "Cancel",
  });
  expect(panel().querySelector("pre")!.textContent).toContain("Line 1 · MD019");
  expect(button("Cancel")).toBeDefined();
  const old = button("Apply formatting")!;
  editor.setPlugins([markdownLintPlugin({ delay: 10, config: { default: false } })]);
  old.click();
  vi.advanceTimersByTime(10);
  const replacement = TestWorker.workers.at(-1)!;
  replacement.finish();
  button("Format document")!.click();
  expect(replacement.finish().preview!.edits).toEqual([]);
  expect(button("Apply formatting")).toBeUndefined();
  expect(editor.getValue()).toBe("#  Local");
  expect(undoDepth(editor.view.state)).toBe(0);
});

it.each([
  ["start", 4, 5],
  ["end", 8, 9],
] as const)("keeps a caret at the %s of prose across inserted separators", (_, before, after) => {
  const worker = mount("# H\ntext");
  worker.finish();
  preview(worker);
  editor.view.dispatch({ selection: { anchor: before } });
  button("确认格式化")!.click();
  expect(editor.getValue()).toBe("# H\n\ntext\n");
  expect(editor.view.state.selection.main.head).toBe(after);
  expect(undo(editor.view)).toBe(true);
  expect(editor.view.state.selection.main.head).toBe(before);
});
