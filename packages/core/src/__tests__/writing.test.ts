import { redo, undo } from "@codemirror/commands";
import { language } from "@codemirror/language";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createThatsWriteEditor } from "../create-editor.js";
import { parseMarkdown } from "../markdown/markdown-language.js";
import { FOCUS_PLUGIN_NAME, focusPlugin } from "../plugins/focus-plugin.js";
import { highlightPlugin } from "../plugins/highlight-plugin.js";
import { getPluginMarkdownExtensions } from "../plugins/plugin-helpers.js";
import {
  computeWritingStats,
  formatWritingStats,
  WRITING_STATS_PLUGIN_NAME,
  writingStatsPlugin,
} from "../plugins/writing-stats-plugin.js";
import type { ThatsWriteEditorInstance, ThatsWritePlugin } from "../types.js";

const mounted: ThatsWriteEditorInstance[] = [];

function mount(
  initialValue: string,
  plugins: ThatsWritePlugin[] = [focusPlugin(), writingStatsPlugin()],
) {
  const parent = document.body.appendChild(document.createElement("div"));
  const editor = createThatsWriteEditor({ parent, initialValue, plugins });
  mounted.push(editor);
  return editor;
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const editor of mounted.splice(0)) {
    const parent = editor.view.dom.parentElement;
    editor.destroy();
    parent?.remove();
  }
});

function stats(source: string) {
  return computeWritingStats(source, parseMarkdown(source));
}

function focusedLines({ view }: ThatsWriteEditorInstance) {
  return Array.from(
    view.contentDOM.querySelectorAll(".tw-focus-line"),
    (line) => view.state.doc.lineAt(view.posAtDOM(line)).number,
  );
}

describe("Writing statistics", () => {
  it("can segment non-Latin prose without counting markup, destinations or code blocks", () => {
    const text = "أهلاً **بك** [هنا](https://example.com)\n\n~~~ts\nfoo bar\n~~~";
    const tree = parseMarkdown(text);
    expect(computeWritingStats(text, tree, undefined, { wordLocale: "ar" }).words).toBe(3);
    expect(
      computeWritingStats(text, tree, { from: 0, to: text.indexOf("[") }, { wordLocale: "ar" })
        .words,
    ).toBe(2);
    for (const [wordLocale, prose] of [
      ["km", "សួស្ដី ពិភពលោក"],
      ["ko", "안녕하세요 세계"],
      ["ja", "東京 大阪"],
    ] as const) {
      expect(
        computeWritingStats(prose, parseMarkdown(prose), undefined, { wordLocale }).words,
      ).toBeGreaterThanOrEqual(2);
    }
    expect(computeWritingStats(text, tree)).toEqual(stats(text));
  });

  it("counts Han, Latin/digit runs and non-space Unicode code points independently", () => {
    expect(stats("**中文** [API](url) 2026！")).toEqual({ han: 2, words: 2, characters: 10 });
    expect(stats("𠀀🙂 ÀéB42，かな")).toEqual({ han: 1, words: 1, characters: 10 });
    expect(stats("a**bc**d")).toEqual({ han: 0, words: 1, characters: 4 });
    expect(stats("")).toEqual({ han: 0, words: 0, characters: 0 });
  });

  it("skips image data, URLs, reference ids and titles but counts formatted labels", () => {
    const source = [
      '![alt](data:image/png;base64,QUJD) [**读**](<https://a.org> "title")',
      "[more][id] <mailto:user@example.org> www.example.org https://a.org/a",
      "",
      "[id]: https://b.org",
    ].join("\n");
    expect(stats(source)).toEqual({ han: 1, words: 1, characters: 5 });
  });

  it("excludes block code, HTML markup, list, heading, quote and table syntax", () => {
    const source = [
      "# 章 ###",
      "",
      "Title",
      "===",
      "",
      "> 引",
      "",
      "1. [x] 写",
      "",
      "| a | b |",
      "| --- | --- |",
      "| c | d |",
      "",
      "~~~tree",
      "# 隐藏",
      "~~~",
      "",
      "    ignore",
      "",
      "---",
      "",
      "<b>词</b> ~~删~~ `a1` \\*",
      "",
      "<!-- secret -->",
    ].join("\n");
    expect(stats(source)).toEqual({ han: 5, words: 6, characters: 17 });
  });

  it("respects enabled syntax and leaves literal GFM input alone", () => {
    const source = "==注=={.pink}";
    expect(stats(source)).toEqual({ han: 1, words: 1, characters: 12 });
    const tree = parseMarkdown(source, getPluginMarkdownExtensions([highlightPlugin()]));
    expect(computeWritingStats(source, tree)).toEqual({ han: 1, words: 0, characters: 1 });
  });

  it("recomputes both counts on grammar changes without editing or moving the selection", () => {
    const source = "==注=={.pink}";
    const plugin = writingStatsPlugin();
    const editor = mount(source, [plugin]);
    const { view } = editor;
    view.dispatch({ selection: { anchor: 5, head: source.length } });
    const panel = view.dom.querySelector(".tw-writing-stats")!;
    const before = panel.textContent;
    expect(before).toContain("全文 " + formatWritingStats(stats(source)));
    expect(before).toContain("选区 0 汉字 · 1 词 · 7 字符");
    editor.setPlugins([plugin, highlightPlugin()]);
    expect(panel.textContent).toContain("全文 1 汉字 · 0 词 · 1 字符");
    expect(panel.textContent).toContain("选区 0 汉字 · 0 词 · 0 字符");
    editor.setPlugins([plugin]);
    expect(panel.textContent).toBe(before);
    expect(view.state.selection.main.from).toBe(5);
    expect(editor.getValue()).toBe(source);
  });

  it("excludes only GFM table delimiters, alignment rows and task markers", () => {
    const source = "|甲|乙|\n|:---|---:|\n|A|B|\n\n- [x] 已写\n- [ ] 待写";
    const tree = parseMarkdown(source);
    expect(computeWritingStats(source, tree)).toEqual({ han: 6, words: 2, characters: 8 });
    for (const marker of ["|:---|---:|", "[x]", "[ ]"]) {
      const from = source.indexOf(marker);
      expect(computeWritingStats(source, tree, { from, to: from + marker.length })).toEqual({
        han: 0,
        words: 0,
        characters: 0,
      });
    }
  });

  it("clips the original tree to UTF-16 selection offsets, even inside excluded nodes", () => {
    const source = "𠀀[read中文](https://example.org)\n\n~~~\n隐藏\n~~~";
    const tree = parseMarkdown(source);
    const select = (from: number, to: number) => computeWritingStats(source, tree, { from, to });
    expect(select(4, 20)).toEqual({ han: 2, words: 1, characters: 5 });
    expect(select(11, 25)).toEqual({ han: 0, words: 0, characters: 0 });
    expect(select(source.indexOf("隐"), source.length)).toEqual({
      han: 0,
      words: 0,
      characters: 0,
    });
    expect(select(1, 2).characters).toBe(0);
    expect(select(4, 4).characters).toBe(0);
    expect(select(-1, 999)).toEqual(stats(source));
  });

  it("shows a quiet, synchronized total and selection, including reversed selections", () => {
    const editor = mount("**中文** [API](url)", [writingStatsPlugin()]);
    const panel = editor.view.dom.querySelector(".tw-writing-stats")!;
    expect(panel.getAttribute("aria-live")).toBe("off");
    expect(panel.textContent).toBe("全文 2 汉字 · 1 词 · 5 字符");
    editor.view.dispatch({ selection: { anchor: 11, head: 8 } });
    expect(panel.textContent).toContain("选区 0 汉字 · 1 词 · 3 字符");
    editor.view.dispatch({ selection: { anchor: 3 } });
    expect(panel.textContent).not.toContain("选区");
    editor.setValue("新");
    expect(panel.textContent).toBe("全文 1 汉字 · 0 词 · 1 字符");
  });

  it("counts past the viewport and reuses the snapshot across cursor and range changes", async () => {
    const source = "写\n\n".repeat(7000) + "~~~\n藏\n~~~\n\n[尾](url)";
    const { view } = mount(source, [writingStatsPlugin()]);
    const panel = view.dom.querySelector(".tw-writing-stats")!;
    expect(panel.textContent).toBe("全文 7001 汉字 · 0 词 · 7001 字符");
    const parse = vi.spyOn(view.state.facet(language)!.parser, "parse");
    const serialize = vi.spyOn(view.state.doc, "toString");
    view.dispatch({ selection: { anchor: 2 } });
    view.dispatch({ selection: { anchor: 0, head: 6 } });
    expect(panel.textContent).toContain("选区 2 汉字");
    expect(parse).not.toHaveBeenCalled();
    expect(serialize).not.toHaveBeenCalled();
    view.dispatch({ changes: { from: 0, insert: "文" } });
    view.dispatch({ changes: { from: 0, insert: "新" }, selection: { anchor: 0, head: 2 } });
    await vi.waitFor(() => expect(panel.textContent).toContain("全文 7003 汉字"));
    expect(panel.textContent).toContain("选区 2 汉字");
  });
});

describe("Paragraph focus", () => {
  it("only decorates visible lines of a long paragraph without forcing a scroll", () => {
    const editor = mount("长文\n".repeat(2500), [focusPlugin()]);
    const { view } = editor;
    editor.focus();
    const start = view.scrollDOM.scrollTop;
    view.dispatch({ selection: { anchor: 1 } });
    const lines = focusedLines(editor);
    expect(lines).toContain(1);
    expect(
      lines.every((n) =>
        view.visibleRanges.some(
          ({ from, to }) => view.state.doc.line(n).to >= from && view.state.doc.line(n).from <= to,
        ),
      ),
    ).toBe(true);
    expect(view.scrollDOM.scrollTop).toBe(start);
  });

  it("removes both plugins without discarding selection or undo history", () => {
    const editor = mount("中文", []);
    const { view } = editor;
    editor.focus();
    view.dispatch({ changes: { from: 2, insert: "A" }, selection: { anchor: 1, head: 3 } });
    const before = view.state.selection;
    editor.setPlugins([focusPlugin(), writingStatsPlugin()]);
    expect(focusedLines(editor)).toEqual([1]);
    expect(view.dom.querySelector(".tw-writing-stats")?.textContent).toContain(
      "选区 1 汉字 · 1 词",
    );
    editor.setPlugins([]);
    expect(focusedLines(editor)).toEqual([]);
    expect(view.dom.querySelector(".tw-writing-stats")).toBeNull();
    expect(view.state.selection.eq(before)).toBe(true);
    expect(undo(view)).toBe(true);
    expect(editor.getValue()).toBe("中文");
  });

  it("is opt-in and leaves the document and syntax untouched", () => {
    expect(focusPlugin().name).toBe(FOCUS_PLUGIN_NAME);
    expect(writingStatsPlugin().name).toBe(WRITING_STATS_PLUGIN_NAME);
    const editor = mount("==中文==", []);
    editor.focus();
    editor.view.dispatch({ selection: { anchor: 2 } });
    expect(focusedLines(editor)).toEqual([]);
    expect(editor.view.dom.querySelector(".tw-writing-stats")).toBeNull();
    expect(editor.getValue()).toBe("==中文==");
  });

  it("follows a whole paragraph, pauses across blocks, and clears on blur or read-only", async () => {
    const editor = mount("第一行\n第二行\n\n下一段");
    const { view } = editor;
    expect(focusedLines(editor)).toEqual([]);
    editor.focus();
    view.dispatch({ selection: { anchor: 1, head: 6 } });
    expect(focusedLines(editor)).toEqual([1, 2]);
    view.dispatch({ selection: { anchor: 10, head: 1 } });
    expect(focusedLines(editor)).toEqual([]);
    view.dispatch({ selection: { anchor: 10 } });
    expect(focusedLines(editor)).toEqual([4]);
    editor.setReadOnly(true);
    expect(focusedLines(editor)).toEqual([]);
    editor.setReadOnly(false);
    editor.focus();
    view.dispatch({ selection: { anchor: 0 } });
    expect(focusedLines(editor)).toEqual([1, 2]);
    view.contentDOM.blur();
    await vi.waitFor(() => expect(focusedLines(editor)).toEqual([]));
  });

  it("isolates nested items, blank lines, and code blocks without changing Source", () => {
    const doc = "- parent\n  more\n  - nested\n- [x] task\n\n~~~\n代码\n~~~";
    const editor = mount(doc);
    editor.setMode("source");
    editor.focus();
    const at = (n: number) => {
      editor.view.dispatch({ selection: { anchor: editor.view.state.doc.line(n).from } });
      return focusedLines(editor);
    };
    expect(at(1)).toEqual([1, 2]);
    expect(at(3)).toEqual([3]);
    expect(at(4)).toEqual([4]);
    expect(at(5)).toEqual([5]);
    expect(at(7)).toEqual([6, 7, 8]);
    expect(editor.getValue()).toBe(doc);
  });

  it("preserves composing text, selection and history across all three modes", () => {
    const editor = mount("首\n\n末");
    const { view } = editor;
    editor.focus();
    view.contentDOM.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    view.dispatch({
      changes: { from: 1, insert: "段" },
      selection: { anchor: 2 },
      userEvent: "input.type.compose",
    });
    view.contentDOM.dispatchEvent(
      new CompositionEvent("compositionend", { bubbles: true, data: "段" }),
    );
    for (const mode of ["live", "source", "pure"] as const) {
      editor.setMode(mode);
      expect(focusedLines(editor)).toEqual([1]);
      expect(view.state.selection.main.head).toBe(2);
      expect(editor.getValue()).toBe("首段\n\n末");
    }
    expect(undo(view)).toBe(true);
    expect(editor.getValue()).toBe("首\n\n末");
    expect(redo(view)).toBe(true);
    expect(editor.getValue()).toBe("首段\n\n末");
  });
});
