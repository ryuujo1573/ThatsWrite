import { redo, undo, undoDepth } from "@codemirror/commands";
import { syntaxTreeAvailable } from "@codemirror/language";
import { parseCode, parser } from "@lezer/markdown";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createThatsWriteEditor } from "../create-editor.js";
import { parseMarkdown } from "../markdown/markdown-language.js";
import { highlightPlugin } from "../plugins/highlight-plugin.js";
import {
  collectHeadings,
  getEditorHeadings,
  getLinkDestination,
  goToHeading,
  insertHeadingLink,
  OUTLINE_PLUGIN_NAME,
  outlinePlugin,
  resolveHeading,
} from "../plugins/outline-plugin.js";
import type { ThatsWriteEditorInstance, ThatsWriteEditorOptions } from "../types.js";

const editors: ThatsWriteEditorInstance[] = [];

function mount(initialValue: string, options: Partial<ThatsWriteEditorOptions> = {}) {
  const editor = createThatsWriteEditor({
    parent: document.body,
    initialValue,
    plugins: [outlinePlugin()],
    ...options,
  });
  editors.push(editor);
  return editor;
}

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  vi.restoreAllMocks();
});

describe("Safe heading link insertion", () => {
  it("uses the full document for distant code fences and headings after grammar changes", () => {
    const source = "# ==标题=={.pink}\n\n" + "正文\n\n".repeat(3000) + "```\n代码\n```\n\n";
    const { view, setPlugins } = mount(source);
    view.dispatch({ selection: { anchor: source.indexOf("代码") } });
    setPlugins([outlinePlugin(), highlightPlugin()]);
    expect(syntaxTreeAvailable(view.state)).toBe(false);
    const heading = getEditorHeadings(view)[0]!;
    expect(insertHeadingLink(view, heading)).toBe(false);
    view.dispatch({ selection: { anchor: source.length } });
    expect(insertHeadingLink(view, heading)).toBe(true);
    expect(view.state.doc.toString()).toBe(source + "[标题](#标题)");
    expect(undo(view)).toBe(true);
    expect(view.state.doc.toString()).toBe(source);
  });

  it("escapes Markdown punctuation from inline code in the generated label", () => {
    const source = "# `[v2] *x* C:\\path`\n\n";
    const { view } = mount(source);
    view.dispatch({ selection: { anchor: source.length } });
    expect(insertHeadingLink(view, getEditorHeadings(view)[0]!)).toBe(true);
    expect(view.state.doc.toString()).toBe(source + "[\\[v2\\] \\*x\\* C:\\\\path](#v2-x-cpath)");
    expect(view.contentDOM.querySelectorAll(".cm-line")[2]?.textContent).toBe("[v2] *x* C:\\path");
  });

  it.each(["pure", "live", "source"] as const)(
    "inserts and follows escaped labels in %s",
    (mode) => {
      const source = "# 说明 \\[v2\\]\n\n";
      const editor = mount(source, { initialMode: mode });
      const { view } = editor;
      view.dispatch({ selection: { anchor: source.length } });
      expect(insertHeadingLink(view, getEditorHeadings(view)[0]!)).toBe(true);
      const result = source + "[说明 \\[v2\\]](#说明-v2)";
      expect(editor.getValue()).toBe(result);
      expect(view.state.selection.main.head).toBe(result.length);
      expect(clickLink(editor, { metaKey: true })).toBe(true);
      expect(view.state.selection.main.head).toBe(0);
      expect(followByKeyboard(editor, source.length + 5)).toBe(true);
      expect(view.state.selection.main.head).toBe(0);
      expect(editor.getValue()).toBe(result);
    },
  );

  it("preserves a reverse selection on undo and targets the second same-named heading", () => {
    const source = "阅读章节]名称。\n\n## 标题\n\n# 标题";
    const onChange = vi.fn();
    const editor = mount(source, { onChange });
    const { view } = editor;
    const selection = { anchor: 7, head: 2 };
    view.dispatch({ selection });
    expect(insertHeadingLink(view, getEditorHeadings(view)[1]!)).toBe(true);
    const result = "阅读[章节\\]名称](#标题-1)。\n\n## 标题\n\n# 标题";
    expect(editor.getValue()).toBe(result);
    expect(getEditorHeadings(view).map((heading) => heading.slug)).toEqual(["标题", "标题-1"]);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(undoDepth(view.state)).toBe(1);
    expect(undo(view)).toBe(true);
    expect(editor.getValue()).toBe(source);
    expect(view.state.selection.main).toMatchObject(selection);
    expect(redo(view)).toBe(true);
    expect(editor.getValue()).toBe(result);
  });

  it("rejects stale, disabled and read-only commands without dispatching a transaction", () => {
    const editor = mount("# Old\n\n");
    const { view } = editor;
    const old = getEditorHeadings(view)[0]!;
    editor.setValue("# New\n\n");
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    const fresh = getEditorHeadings(view)[0]!;
    const state = view.state;
    expect(insertHeadingLink(view, old)).toBe(false);
    expect(view.state).toBe(state);
    editor.setReadOnly(true);
    const locked = view.state;
    expect(insertHeadingLink(view, fresh)).toBe(false);
    expect(view.state).toBe(locked);
    editor.setReadOnly(false);
    editor.setPlugins([]);
    const disabled = view.state;
    expect(insertHeadingLink(view, fresh)).toBe(false);
    expect(view.state).toBe(disabled);
    editor.setPlugins([outlinePlugin()]);
    expect(insertHeadingLink(view, fresh)).toBe(true);
  });

  it.each([
    ["# First\n\n[back](#first)", 0, 0],
    ["# First\n\n# Second", 14, 14],
    ["# First\n\nSecond\n---", 16, 16],
    ["# First\n\nSecond\n---", 8, 8],
    ["# First\n\n---", 8, 8],
    ["# First\n\nplain\nnext", 10, 16],
    ["# First\n\ntext **bold** end", 10, 22],
    ["# First\n\n`code`", 11, 11],
    ["# First\n\n```md\nbody\n```", 16, 16],
    ["# First\n\n    code", 14, 14],
    ["# First\n\n[a](#first)", 10, 10],
    ["# First\n\na|b\n---|---\n1|2", 10, 10],
    ["# First\n\n<pre>\ntext\n</pre>", 17, 17],
    ["# First\n\n!", 10, 10],
    ["# First\n\n\\", 10, 10],
  ] as const)(
    "rejects unsafe context %j at %i..%i without altering state",
    (source, anchor, head) => {
      const onChange = vi.fn();
      const { view } = mount(source, { onChange });
      view.dispatch({ selection: { anchor, head } });
      const before = view.state;
      expect(insertHeadingLink(view, getEditorHeadings(view)[0]!)).toBe(false);
      expect(view.state).toBe(before);
      expect(undoDepth(view.state)).toBe(0);
      expect(onChange).not.toHaveBeenCalled();
    },
  );
});

describe("AST link destinations", () => {
  it.each(["pure", "live", "source"] as const)(
    "uses the same destination for mouse and keyboard in %s",
    (mode) => {
      const open = vi.spyOn(window, "open").mockReturnValue(null);
      for (const raw of [
        "[jump](#hello 'title')",
        "[jump](<#hello>)",
        "[jump](<#hello> (title))",
        "[jump](\\#hello)",
        "[www.example.org](#hello)",
        '[jump](#hello "two\nlines")',
        "[a\\]b](<#hello> 'title')",
      ]) {
        const source = "前文\n\n" + raw + "\n\n# Hello";
        const link = parseMarkdown(source).resolve(4, 1).parent!;
        expect(getLinkDestination(link, source)).toBe("#hello");
        const editor = mount(source, { initialMode: mode });
        const { view } = editor;
        expect(clickLink(editor, { ctrlKey: true })).toBe(true);
        expect(view.state.selection.main.head).toBe(source.indexOf("# Hello"));
        expect(followByKeyboard(editor, 5)).toBe(true);
        expect(view.state.selection.main.head).toBe(source.indexOf("# Hello"));
        expect(editor.getValue()).toBe(source);
      }
      expect(open).not.toHaveBeenCalled();
    },
  );

  it("does not use a label URL as a destination or enable unsafe protocols", () => {
    const source = "[https://safe.test](<javascript:alert(1)> 'title')";
    const { view } = mount(source);
    expect(view.contentDOM.querySelector("[data-tw-href]")).toBeNull();
    expect(view.contentDOM.querySelector(".tw-link-unsafe")).toBeTruthy();
    for (const raw of ["[www.example.org]", "[label][ref]", "![label](#image)"]) {
      const node = parseMarkdown(raw).topNode.firstChild!.firstChild!;
      expect(getLinkDestination(node, raw)).toBeUndefined();
    }
  });
});

describe("Heading decoration across modes", () => {
  it("styles multiline Setext text, hides both ATX marks and reveals only the active Live heading", () => {
    const source = "## Title ##  \n\n第一行\n第二行\n===\n\n小节\n---\n\n# 保留#";
    const editor = mount(source);
    const { view } = editor;
    const lines = () =>
      Array.from(view.contentDOM.querySelectorAll(".cm-line"), (line) => line.textContent);
    expect(lines()).toEqual(["Title", "", "第一行", "第二行", "", "", "小节", "", "", "保留#"]);
    expect(view.contentDOM.querySelectorAll(".tw-h1")).toHaveLength(3);
    expect(view.contentDOM.querySelectorAll(".tw-h2")).toHaveLength(2);
    editor.setMode("live");
    expect(lines()[0]).toBe("## Title ##  ");
    expect(lines()[4]).toBe("");
    view.dispatch({ selection: { anchor: source.indexOf("第二行") } });
    expect(lines()[0]).toBe("Title");
    expect(lines()[4]).toBe("===");
    view.dispatch({ selection: { anchor: source.indexOf("---") } });
    expect(lines()[4]).toBe("");
    expect(lines()[7]).toBe("---");
    editor.setMode("source");
    expect(lines().join("\n")).toBe(source);
    expect(view.contentDOM.querySelectorAll(".tw-source-heading")).toHaveLength(5);
    expect(editor.getValue()).toBe(source);
    expect(undoDepth(view.state)).toBe(0);
  });
});

function clickLink(editor: ThatsWriteEditorInstance, init: MouseEventInit) {
  const link = editor.view.contentDOM.querySelector("[data-tw-href]");
  expect(link).toBeTruthy();
  const event = new MouseEvent("click", { bubbles: true, cancelable: true, ...init });
  link!.dispatchEvent(event);
  return event.defaultPrevented;
}

function followByKeyboard(editor: ThatsWriteEditorInstance, anchor: number) {
  editor.view.dispatch({ selection: { anchor } });
  const event = new KeyboardEvent("keydown", {
    key: "Enter",
    altKey: true,
    bubbles: true,
    cancelable: true,
  });
  editor.view.contentDOM.dispatchEvent(event);
  return event.defaultPrevented;
}

describe("Document outline", () => {
  it("collects formatted ATX and multiline Setext headings with their original ranges", () => {
    const atx = "### **中文** [*Guide*](https://example.org) `v2` ~~old~~ ![图](pic) ###";
    const setext = "第一行\n第二行\n===";
    const source = [atx, setext, "> 引用\n> ---", "###### 末尾"].join("\n\n");
    const headings = collectHeadings(source, parseMarkdown(source));
    expect(headings.map(({ level, text }) => [level, text])).toEqual([
      [3, "中文 Guide v2 old 图"],
      [1, "第一行 第二行"],
      [2, "引用"],
      [6, "末尾"],
    ]);
    expect(headings[0]).toMatchObject({ from: 0, to: atx.length, slug: "中文-guide-v2-old-图" });
    expect(source.slice(headings[1]!.from, headings[1]!.to)).toBe(setext);
  });

  it("ignores indented code, fences, and Markdown parsed inside a mounted language", () => {
    const source = "    # indented\n\n```md\n## internal\n```\n\n# visible";
    const tree = parser.configure(parseCode({ codeParser: () => parser })).parse(source);
    expect(tree.resolveInner(source.indexOf("internal")).name).toBe("ATXHeading2");
    expect(collectHeadings(source, tree).map((h) => h.text)).toEqual(["visible"]);
  });

  it("avoids collisions with both literal and previously generated numeric suffixes", () => {
    const source = "# 计划\n## 计划-1\n# 计划\n# 计划-2\n# 计划\n# !!!\n# ???";
    const headings = collectHeadings(source, parseMarkdown(source));
    expect(headings.map((h) => h.slug)).toEqual([
      "计划",
      "计划-1",
      "计划-2",
      "计划-2-1",
      "计划-3",
      "section",
      "section-1",
    ]);
  });

  it("decodes local fragments once and rejects broken encodings and other URLs", () => {
    const source = "# 示例 Café";
    const headings = collectHeadings(source, parseMarkdown(source));
    expect(resolveHeading(headings, "#示例-café")).toBe(headings[0]);
    expect(resolveHeading(headings, "#" + encodeURIComponent("示例 CAFE\u0301"))).toBe(headings[0]);
    for (const href of ["#", "#%FF", "#%", "#missing", "./doc#示例-café", "#%25E4%25B8%25AD"]) {
      expect(resolveHeading(headings, href)).toBeUndefined();
    }
  });
});

describe("Editor outline navigation", () => {
  it("reuses the index across selection and mode changes and invalidates on document replacement", () => {
    const editor = mount("# ==标题=={.pink}", { plugins: [outlinePlugin(), highlightPlugin()] });
    const { view } = editor;
    const initial = getEditorHeadings(view);
    expect(initial[0]?.text).toBe("标题");
    view.dispatch({ selection: { anchor: 3, head: 5 } });
    editor.setMode("source");
    expect(getEditorHeadings(view)).toBe(initial);
    expect(view.state.selection.main).toMatchObject({ anchor: 3, head: 5 });
    editor.setValue("# 新标题");
    expect(getEditorHeadings(view)[0]?.text).toBe("新标题");
    expect(goToHeading(view, initial[0]!)).toBe(false);
    editor.setValue("# 再次替换", { resetHistory: true });
    expect(getEditorHeadings(view)[0]?.text).toBe("再次替换");
  });

  it("can jump past the initial parser viewport with the active plugin grammar", () => {
    const source = "[尾](#末尾)\n\n" + "正文段落\n\n".repeat(3000) + "## ==末尾=={.pink}";
    const editor = mount(source, { plugins: [outlinePlugin(), highlightPlugin()] });
    expect(syntaxTreeAvailable(editor.view.state)).toBe(false);
    expect(followByKeyboard(editor, 1)).toBe(true);
    expect(editor.view.state.selection.main.head).toBe(source.indexOf("##"));
    expect(editor.getValue()).toBe(source);
  });

  it.each(["pure", "live", "source"] as const)("jumps in %s only on modified clicks", (mode) => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const source = "[见结论](#中文标题)\n\n## 中文标题";
    const editor = mount(source, { initialMode: mode });
    const other = mount(source);
    if (mode === "source") {
      expect(editor.view.contentDOM.querySelector(".cm-line")?.textContent).toBe(
        "[见结论](#中文标题)",
      );
    }
    expect(clickLink(editor, {})).toBe(false);
    expect(editor.view.state.selection.main.head).toBe(0);
    expect(clickLink(editor, { ctrlKey: true })).toBe(true);
    expect(editor.view.state.selection.main.head).toBe(source.indexOf("##"));
    editor.view.dispatch({ selection: { anchor: 0 } });
    expect(clickLink(editor, { metaKey: true })).toBe(true);
    expect(editor.view.state.selection.main.head).toBe(source.indexOf("##"));
    expect(other.view.state.selection.main.head).toBe(0);
    expect(editor.getValue()).toBe(source);
    expect(open).not.toHaveBeenCalled();
  });

  it.each(["#无此标题", "#%E4%ZZ", "#"])(
    "consumes broken fragment %s before window.open",
    (href) => {
      const open = vi.spyOn(window, "open").mockReturnValue(null);
      const editor = mount(`[跳转](${href})\n\n# 标题`);
      expect(clickLink(editor, { ctrlKey: true })).toBe(true);
      expect(editor.view.state.selection.main.head).toBe(0);
      expect(open).not.toHaveBeenCalled();
    },
  );

  it.each(["目标", "失效"])(
    "keeps the Live selection stable until the click on #%s",
    (fragment) => {
      const source = `开头\n\n[跳转](#${fragment})\n\n# 目标`;
      const { view } = mount(source, { initialMode: "live" });
      view.dispatch({ selection: { anchor: 0, head: 2 } });
      const link = view.contentDOM.querySelector("[data-tw-href]")!;
      const init = { bubbles: true, cancelable: true, metaKey: true };
      const down = new MouseEvent("mousedown", init);
      link.dispatchEvent(down);
      expect(down.defaultPrevented).toBe(true);
      link.dispatchEvent(new MouseEvent("mouseup", init));
      expect(view.state.selection.main).toMatchObject({ anchor: 0, head: 2 });
      link.dispatchEvent(new MouseEvent("click", init));
      expect(view.state.selection.main.head).toBe(
        fragment === "目标" ? source.indexOf("# 目标") : 2,
      );
    },
  );

  it("leaves external links and the plugin-free editor under the existing link handler", () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    expect(outlinePlugin().name).toBe(OUTLINE_PLUGIN_NAME);
    clickLink(mount("[外部](https://example.org/#a)"), { ctrlKey: true });
    expect(open).toHaveBeenCalledWith("https://example.org/#a", "_blank", "noopener,noreferrer");
    const plain = mount("[读](#a)\n\n# A", { plugins: [] });
    clickLink(plain, { metaKey: true });
    expect(open).toHaveBeenCalledWith("#a", "_blank", "noopener,noreferrer");
    expect(followByKeyboard(plain, 1)).toBe(false);
  });

  it("supports read-only focus and Alt+Enter without treating code as a link", () => {
    const source = "[读](#%E7%94%B2)\n\n`[读](#甲)`\n\n甲\n===";
    const editor = mount(source, { readOnly: true, initialMode: "source" });
    expect(followByKeyboard(editor, source.lastIndexOf("读"))).toBe(false);
    expect(followByKeyboard(editor, 1)).toBe(true);
    expect(editor.view.state.selection.main.head).toBe(source.lastIndexOf("甲"));
    expect(editor.view.contentDOM.tabIndex).toBe(0);
    expect(clickLink(editor, { ctrlKey: true })).toBe(true);
    expect(editor.getValue()).toBe(source);
  });

  it("preserves edit history, selection on mode switches, and onChange boundaries", () => {
    const onChange = vi.fn();
    const source = "[读](#正文)\n\n# 正文";
    const editor = mount(source, { onChange });
    const { view } = editor;
    view.dispatch({ changes: { from: source.length, insert: "\n内容" } });
    expect(goToHeading(view, getEditorHeadings(view)[0]!)).toBe(true);
    editor.setMode("live");
    editor.setMode("source");
    expect(view.state.selection.main.head).toBe(source.indexOf("# 正文"));
    expect(undoDepth(view.state)).toBe(1);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(undo(view)).toBe(true);
    expect(editor.getValue()).toBe(source);
    expect(redo(view)).toBe(true);
    expect(editor.getValue()).toBe(source + "\n内容");
  });
});
