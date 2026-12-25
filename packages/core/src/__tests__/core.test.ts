import { redo, undo } from "@codemirror/commands";
import { forceParsing, syntaxTree } from "@codemirror/language";
import { Transaction } from "@codemirror/state";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CJK_EMPHASIS_PLUGIN_NAME,
  cjkEmphasisPlugin,
  codeBlockPlugin,
  createThatsWriteEditor,
  flattenTreeNodes,
  getEditorHeadings,
  getPluginMarkdownExtensions,
  goToHeading,
  hasPlugin,
  HIGHLIGHT_COLORS,
  HIGHLIGHT_PLUGIN_NAME,
  highlightPlugin,
  insertCodeBlock,
  insertHorizontalRule,
  insertImage,
  insertLink,
  mathBlockPlugin,
  isSafeUrl,
  outlinePlugin,
  parseHighlightColorAttr,
  parseImageMarkdown,
  parseLinkMarkdown,
  parseMarkdown,
  parseTreeBlock,
  recommendedPlugins,
  resolveHighlightColor,
  setHeading,
  setHighlight,
  tableEditingPlugin,
  TREE_BLOCK_PLUGIN_NAME,
  treeBlockPlugin,
  type ThatsWriteEditorInstance,
  type ThatsWritePlugin,
  toggleBlockquote,
  toggleBold,
  toggleBulletList,
  toggleInlineCode,
  toggleItalic,
  toggleOrderedList,
  toggleStrikethrough,
  toggleTaskList,
} from "../index.js";

const mountedEditors: Array<{ editor: ThatsWriteEditorInstance; host: HTMLElement }> = [];

function createTestEditor(
  initialValue = "",
  options: Partial<Parameters<typeof createThatsWriteEditor>[0]> = {},
) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const editor = createThatsWriteEditor({
    parent: host,
    initialValue,
    ...options,
  });
  mountedEditors.push({ editor, host });
  return editor;
}

function collectNodeNames(source: string, plugins?: readonly ThatsWritePlugin[]): string[] {
  const tree = parseMarkdown(source, getPluginMarkdownExtensions(plugins));
  const names: string[] = [];
  tree.iterate({
    enter(node) {
      names.push(node.name);
    },
  });
  return names;
}

function collectTypedSlices(
  source: string,
  nodeName: string,
  plugins?: readonly ThatsWritePlugin[],
): string[] {
  const tree = parseMarkdown(source, getPluginMarkdownExtensions(plugins));
  const slices: string[] = [];
  tree.iterate({
    enter(node) {
      if (node.name === nodeName) {
        slices.push(source.slice(node.from, node.to));
      }
    },
  });
  return slices;
}

afterEach(() => {
  while (mountedEditors.length > 0) {
    const entry = mountedEditors.pop()!;
    entry.editor.destroy();
    entry.host.remove();
  }
});

describe("Pure GFM default (no plugins)", () => {
  it("keeps standard CommonMark + GFM only when no plugins are passed", () => {
    // Non-GFM highlight syntax must remain literal text
    expect(collectTypedSlices("==default== and ==pink=={.pink}", "Highlight")).toEqual([]);
    expect(collectTypedSlices("==pink=={.pink}", "HighlightAttr")).toEqual([]);

    // Non-GFM CJK punctuation-adjacent emphasis must not activate without cjkEmphasisPlugin
    expect(collectTypedSlices("中文**“加粗”**中文", "StrongEmphasis")).toEqual([]);

    // Standard GFM still works
    expect(collectTypedSlices("**bold** ~~strike~~", "StrongEmphasis")).toEqual(["**bold**"]);
    expect(collectTypedSlices("**bold** ~~strike~~", "Strikethrough")).toEqual(["~~strike~~"]);
  });

  it("does not report highlight format state or escape `=` in Pure Edit without highlightPlugin", () => {
    const editor = createTestEditor("==text=={.pink}", { initialMode: "pure" });
    editor.view.dispatch({ selection: { anchor: 4 } });
    expect(editor.getFormatState().highlight).toBeNull();

    // Typing `=` in Pure Edit without highlightPlugin must NOT escape `=`
    const eqEditor = createTestEditor("==foo=", { initialMode: "pure" });
    eqEditor.view.dispatch({
      changes: { from: 6, to: 6, insert: "=" },
      annotations: Transaction.userEvent.of("input.type"),
    });
    expect(eqEditor.getValue()).toBe("==foo==");
  });

  it("exposes hasPlugin and recommendedPlugins helpers", () => {
    expect(hasPlugin(undefined, HIGHLIGHT_PLUGIN_NAME)).toBe(false);
    expect(hasPlugin([], HIGHLIGHT_PLUGIN_NAME)).toBe(false);
    expect(hasPlugin([highlightPlugin()], HIGHLIGHT_PLUGIN_NAME)).toBe(true);
    expect(hasPlugin([highlightPlugin()], CJK_EMPHASIS_PLUGIN_NAME)).toBe(false);
    expect(hasPlugin(recommendedPlugins, HIGHLIGHT_PLUGIN_NAME)).toBe(true);
    expect(hasPlugin(recommendedPlugins, CJK_EMPHASIS_PLUGIN_NAME)).toBe(true);
    expect(hasPlugin(recommendedPlugins, TREE_BLOCK_PLUGIN_NAME)).toBe(true);
  });
});

describe("Replacing plugins in a running editor", () => {
  it("preserves a backwards selection, undo/redo, and the live document while replacing syntax", () => {
    const onChange = vi.fn();
    const onFormatStateChange = vi.fn();
    const editor = createTestEditor("==abc=={.pink}", {
      initialMode: "live",
      onChange,
      onFormatStateChange,
    });
    const { view } = editor;
    const originalDOM = view.contentDOM;
    view.dispatch({ changes: { from: 3, insert: "中" }, selection: { anchor: 5, head: 2 } });
    const before = view.state;
    editor.setPlugins([highlightPlugin()]);
    expect(editor.getFormatState().highlight).toBe("pink");
    expect(onFormatStateChange.mock.lastCall?.[0].highlight).toBe("pink");
    editor.setMode("source");
    editor.setPlugins([]);
    expect(editor.getFormatState().highlight).toBeNull();
    expect(onFormatStateChange.mock.lastCall?.[0].highlight).toBeNull();
    expect(view.contentDOM).toBe(originalDOM);
    expect(view.state.doc).toBe(before.doc);
    expect(view.state.selection.eq(before.selection)).toBe(true);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(undo(view)).toBe(true);
    expect(editor.getValue()).toBe("==abc=={.pink}");
    editor.setPlugins(recommendedPlugins);
    expect(redo(view)).toBe(true);
    expect(editor.getValue()).toBe("==a中bc=={.pink}");
    expect(editor.getMode()).toBe("source");
  });

  it("refreshes toolbar state once a changed grammar catches up with a distant cursor", () => {
    const prefix = "正文 words **abc**.\n\n".repeat(5000);
    const onFormatStateChange = vi.fn();
    const editor = createTestEditor(prefix + "==尾巴=={.pink}", { onFormatStateChange });
    const { view } = editor;
    view.dispatch({ selection: { anchor: prefix.length + 3 }, scrollIntoView: true });
    forceParsing(view, view.state.doc.length, 1000);
    expect(onFormatStateChange.mock.lastCall?.[0].highlight).toBeNull();
    editor.setPlugins([highlightPlugin()]);
    forceParsing(view, view.state.doc.length, 1000);
    expect(editor.getFormatState().highlight).toBe("pink");
    expect(onFormatStateChange.mock.lastCall?.[0].highlight).toBe("pink");
  });

  it.each(["pure", "live", "source"] as const)(
    "does not let Markdown keyboard handlers edit a focused read-only %s document",
    (initialMode) => {
      const onChange = vi.fn();
      const editor = createTestEditor("> # Inside", {
        plugins: [outlinePlugin()],
        initialMode,
        onChange,
        readOnly: true,
      });
      const { view } = editor;
      function press(key: string) {
        document.activeElement!.dispatchEvent(
          new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
        );
      }
      expect(goToHeading(view, getEditorHeadings(view)[0]!)).toBe(true);
      expect(document.activeElement).toBe(view.contentDOM);
      press("Enter");
      press("Backspace");
      expect(editor.getValue()).toBe("> # Inside");
      expect(view.state.selection.main.head).toBe(2);
      editor.setValue("- [ ] TODO");
      view.dispatch({ selection: { anchor: view.state.doc.length } });
      editor.setReadOnly(false);
      editor.setReadOnly(true);
      press("Enter");
      expect(editor.getValue()).toBe("- [ ] TODO");
      expect(onChange).not.toHaveBeenCalled();
      editor.setReadOnly(false);
      press("Enter");
      expect(editor.getValue()).toBe("- [ ] TODO\n- [ ] ");
      expect(onChange).toHaveBeenCalledExactlyOnceWith(editor.getValue());
    },
  );

  it("lets Tab move between embedded controls after leaving the last cell without editing the table", () => {
    const doc = [
      "- [ ] task",
      "~~~tree\nroot/\n~~~",
      "~~~math\nx\n~~~",
      "~~~ts\nlet x\n~~~",
      "| A | B |\n| --- | --- |\n|  |  |",
    ].join("\n\n");
    const editor = createTestEditor(doc, {
      plugins: [tableEditingPlugin(), treeBlockPlugin(), mathBlockPlugin(), codeBlockPlugin()],
    });
    const { view } = editor;
    const last = doc.lastIndexOf("|") - 1;
    view.dispatch({ selection: { anchor: last } });
    const press = (node: Element, key: string) => {
      const event = new KeyboardEvent("keydown", {
        key,
        keyCode: key === "Tab" ? 9 : 27,
        bubbles: true,
        cancelable: true,
      });
      node.dispatchEvent(event);
      return event.defaultPrevented;
    };
    press(view.contentDOM, "Escape");
    expect(press(view.contentDOM, "Tab")).toBe(false);
    // Keep focus on the controls after CM's temporary Tab focus mode expires.
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 3000);
    try {
      for (const selector of [
        ".tw-task-checkbox",
        ".tw-tree-edit-btn",
        ".tw-math-edit",
        ".tw-code-copy",
      ]) {
        const control = view.dom.querySelector<HTMLElement>(selector)!;
        control.focus();
        expect(press(control, "Tab"), selector).toBe(false);
        expect(editor.getValue()).toBe(doc);
        expect(view.state.selection.main.head).toBe(last);
      }
    } finally {
      clock.mockRestore();
    }
    expect(undo(view)).toBe(false);
  });

  it("keeps the latest plugins, mode and access after an explicit history reset", () => {
    const editor = createTestEditor();
    editor.setPlugins([highlightPlugin()]);
    editor.setMode("live");
    editor.setReadOnly(true);
    editor.setValue("==new==", { resetHistory: true });
    expect(editor.view.state.readOnly).toBe(true);
    expect(editor.getMode()).toBe("live");
    expect(editor.getFormatState().highlight).toBe("yellow");
    editor.setReadOnly(false);
    expect(undo(editor.view)).toBe(false);
  });

  it("updates checkbox and tree controls with readOnly, including already rendered widgets", () => {
    const markdown = "title\n\n- [ ] task\n\n```tree\nroot/\n  child\n```";
    const editor = createTestEditor(markdown, { plugins: [treeBlockPlugin()] });
    const checkbox = () => editor.view.dom.querySelector<HTMLInputElement>(".tw-task-checkbox")!;
    const old = checkbox();
    expect(old.disabled).toBe(false);
    expect(editor.view.dom.querySelector(".tw-tree-edit-btn")).not.toBeNull();
    editor.setReadOnly(true);
    expect(checkbox().disabled).toBe(true);
    expect(editor.view.dom.querySelector(".tw-tree-edit-btn")).toBeNull();
    old.dispatchEvent(new Event("change"));
    expect(toggleBold(editor.view)).toBe(false);
    expect(toggleTaskList(editor.view)).toBe(false);
    expect(insertCodeBlock(editor.view)).toBe(false);
    expect(editor.getValue()).toBe(markdown);
    editor.setReadOnly(false);
    expect(checkbox().disabled).toBe(false);
    checkbox().click();
    expect(editor.getValue()).toContain("- [x] task");
  });

  it("wraps embedded Markdown fences as a single block and refuses multiline code info", () => {
    const markdown = "```ts\nconst x = 42;\n```";
    const editor = createTestEditor(markdown);
    editor.view.dispatch({ selection: { anchor: 0, head: markdown.length } });
    expect(insertCodeBlock(editor.view, "md\n# invalid")).toBe(false);
    expect(insertCodeBlock(editor.view, "md")).toBe(true);
    expect(editor.getValue()).toBe("````md\n" + markdown + "\n````\n");
    expect(collectTypedSlices(editor.getValue(), "FencedCode")).toHaveLength(1);
    expect(undo(editor.view)).toBe(true);
    expect(editor.getValue()).toBe(markdown);
  });

  it("keeps decoration active while a fence is unfinished, even at a blank EOF", () => {
    const editor = createTestEditor("```ts\n");
    expect(editor.view.dom.querySelector(".tw-codeblock-first")).not.toBeNull();
    editor.setValue("```ts\nvalue");
    expect(editor.view.dom.querySelector(".tw-codeblock-last")?.textContent).toBe("value");
    expect(editor.view.dom.querySelector(".tw-codeblock-last .tw-codeblock-fence-dim")).toBeNull();
  });
});

describe("cjkEmphasisPlugin & shared parser", () => {
  const cjkPlugins = [cjkEmphasisPlugin()];

  it("parses strong and italic emphasis adjacent to CJK punctuation when enabled", () => {
    expect(collectTypedSlices("中文**“加粗”**中文", "StrongEmphasis", cjkPlugins)).toEqual([
      "**“加粗”**",
    ]);
    expect(collectTypedSlices("中文*“斜体”*中文", "Emphasis", cjkPlugins)).toEqual(["*“斜体”*"]);
    expect(collectTypedSlices("**“加粗”**中文", "StrongEmphasis", cjkPlugins)).toEqual([
      "**“加粗”**",
    ]);
    expect(collectTypedSlices("中文**（重点）**中文", "StrongEmphasis", cjkPlugins)).toEqual([
      "**（重点）**",
    ]);
    expect(
      collectTypedSlices("中文**《书名》**与**「引用」**", "StrongEmphasis", cjkPlugins),
    ).toEqual(["**《书名》**", "**「引用」**"]);
  });

  it("supports triple-asterisk bold+italic and standard English emphasis without false positives", () => {
    const triple = "中文***“粗斜体”***中文";
    expect(collectTypedSlices(triple, "StrongEmphasis", cjkPlugins)).toEqual(["***“粗斜体”***"]);
    expect(collectTypedSlices(triple, "Emphasis", cjkPlugins)).toEqual(["*“粗斜体”*"]);

    expect(
      collectTypedSlices("Hello **world** and *italic*", "StrongEmphasis", cjkPlugins),
    ).toEqual(["**world**"]);
    expect(collectTypedSlices("Hello **world** and *italic*", "Emphasis", cjkPlugins)).toEqual([
      "*italic*",
    ]);

    // Spaced asterisks and escaped asterisks must not become emphasis
    expect(collectTypedSlices("a * b * c", "Emphasis", cjkPlugins)).toEqual([]);
    expect(collectTypedSlices("中文 * 中文 * 结束", "Emphasis", cjkPlugins)).toEqual([]);
    expect(collectTypedSlices("\\*literal\\*", "Emphasis", cjkPlugins)).toEqual([]);
  });

  it("uses the exact same syntax tree in the editor and standalone parseMarkdown", () => {
    const sample = "中文**“加粗”**与==重点=={.cyan}";
    const editor = createTestEditor(sample, {
      initialMode: "pure",
      plugins: recommendedPlugins,
    });
    const editorNodes: string[] = [];
    syntaxTree(editor.view.state).iterate({
      enter(node) {
        editorNodes.push(node.name);
      },
    });
    expect(editorNodes).toEqual(collectNodeNames(sample, recommendedPlugins));
  });

  it("parses link and image markdown helpers consistently", () => {
    expect(parseLinkMarkdown('[Docs](https://example.com "Title")')).toEqual({
      text: "Docs",
      textLen: 4,
      url: "https://example.com",
    });
    expect(parseImageMarkdown('![Cover](https://example.com/a.png "Cap")')).toEqual({
      alt: "Cover",
      url: "https://example.com/a.png",
    });
    expect(parseLinkMarkdown("not a link")).toBeNull();
    expect(parseImageMarkdown("not an image")).toBeNull();
  });
});

describe("Three-mode switching & state preservation", () => {
  it("preserves document, selection, and undo/redo history across pure -> live -> source -> pure", () => {
    const onModeChange = vi.fn();
    const editor = createTestEditor("Hello world", {
      initialMode: "pure",
      onModeChange,
    });

    // Make an edit in pure mode
    editor.view.dispatch({
      changes: { from: 11, to: 11, insert: "!" },
      selection: { anchor: 6, head: 11 },
      userEvent: "input.type",
    });
    expect(editor.getValue()).toBe("Hello world!");
    expect(editor.view.state.selection.main.from).toBe(6);
    expect(editor.view.state.selection.main.to).toBe(11);

    // Switch pure -> live -> source -> pure
    editor.setMode("live");
    expect(editor.getMode()).toBe("live");
    expect(editor.getValue()).toBe("Hello world!");
    expect(editor.view.state.selection.main.from).toBe(6);
    expect(editor.view.state.selection.main.to).toBe(11);

    editor.setMode("source");
    expect(editor.getMode()).toBe("source");
    expect(editor.getValue()).toBe("Hello world!");
    expect(editor.view.state.selection.main.from).toBe(6);
    expect(editor.view.state.selection.main.to).toBe(11);

    editor.setMode("pure");
    expect(editor.getMode()).toBe("pure");
    expect(onModeChange).toHaveBeenCalledTimes(3);
    expect(onModeChange.mock.calls.map((c) => c[0])).toEqual(["live", "source", "pure"]);

    // Undo and redo still work after mode switches
    expect(undo(editor.view)).toBe(true);
    expect(editor.getValue()).toBe("Hello world");
    expect(redo(editor.view)).toBe(true);
    expect(editor.getValue()).toBe("Hello world!");
  });
});

describe("highlightPlugin (7-color highlighter & attribute whitelist)", () => {
  const hlPlugins = [highlightPlugin()];

  it("accepts all 7 whitelisted colors and default yellow", () => {
    expect(resolveHighlightColor("")).toEqual({ color: "yellow", attrLength: 0 });
    expect(collectTypedSlices("==default==", "Highlight", hlPlugins)).toEqual(["==default=="]);

    for (const color of HIGHLIGHT_COLORS) {
      const md = `==text=={.${color}}`;
      expect(parseHighlightColorAttr(`{.${color}}`)).toEqual({
        color,
        length: color.length + 3,
      });
      expect(collectTypedSlices(md, "Highlight", hlPlugins)).toEqual(["==text=="]);
      expect(collectTypedSlices(md, "HighlightAttr", hlPlugins)).toEqual([`{.${color}}`]);
    }
  });

  it("rejects non-whitelisted attributes and leaves them as literal text", () => {
    const invalidCases = ["{.custom}", "{.evil-class}", "{.PINK}", "{.}", "{.yellow1}"];
    for (const attr of invalidCases) {
      expect(parseHighlightColorAttr(attr)).toBeNull();
      const md = `==text==${attr}`;
      expect(collectTypedSlices(md, "Highlight", hlPlugins)).toEqual(["==text=="]);
      expect(collectTypedSlices(md, "HighlightAttr", hlPlugins)).toEqual([]);
      expect(resolveHighlightColor(attr)).toEqual({ color: "yellow", attrLength: 0 });
    }
  });

  it("does not parse triple equals as Highlight", () => {
    expect(collectTypedSlices("===not highlight===", "Highlight", hlPlugins)).toEqual([]);
  });

  it("cannot write highlight markup when the plugin is absent or unloaded", () => {
    const editor = createTestEditor("测试");
    const { view } = editor;
    view.dispatch({ selection: { anchor: 2, head: 0 } });
    const original = view.state.selection;
    expect(setHighlight(view, "pink")).toBe(false);
    editor.setPlugins(hlPlugins);
    expect(setHighlight(view, "bad" as "pink")).toBe(false);
    editor.setPlugins([]);
    expect(setHighlight(view, "cyan")).toBe(false);
    expect(editor.getValue()).toBe("测试");
    expect(view.state.selection.eq(original)).toBe(true);
    expect(undo(view)).toBe(false);
  });

  it("recolors a distant highlight immediately after a grammar change without duplicating its marks", () => {
    const prefix = "正文 words **abc**.\n\n".repeat(5000);
    const source = prefix + "==尾巴=={.pink}";
    const editor = createTestEditor(source, { plugins: hlPlugins });
    const { view } = editor;
    view.dispatch({ selection: { anchor: prefix.length + 4, head: prefix.length + 2 } });
    const before = view.state.selection;
    forceParsing(view, source.length, 1000);
    editor.setPlugins([...hlPlugins, codeBlockPlugin()]);
    expect(setHighlight(view, "cyan")).toBe(true);
    expect(editor.getValue().slice(prefix.length)).toBe("==尾巴=={.cyan}");
    forceParsing(view, view.state.doc.length, 1000);
    expect(editor.getFormatState().highlight).toBe("cyan");
    expect(undo(view)).toBe(true);
    expect(editor.getValue()).toBe(source);
    expect(view.state.selection.eq(before)).toBe(true);
  });

  it("applies, switches, and clears highlights via setHighlight command when highlightPlugin is enabled", () => {
    const editor = createTestEditor("focus text", {
      initialMode: "pure",
      plugins: hlPlugins,
    });
    editor.view.dispatch({ selection: { anchor: 0, head: 5 } });

    expect(setHighlight(editor.view, "yellow")).toBe(true);
    expect(editor.getValue()).toBe("==focus== text");
    expect(editor.getFormatState().highlight).toBe("yellow");

    // Switch color atomically
    expect(setHighlight(editor.view, "pink")).toBe(true);
    expect(editor.getValue()).toBe("==focus=={.pink} text");
    expect(editor.getFormatState().highlight).toBe("pink");

    // Clicking the same color clears highlight
    expect(setHighlight(editor.view, "pink")).toBe(true);
    expect(editor.getValue()).toBe("focus text");
    expect(editor.getFormatState().highlight).toBeNull();

    // Apply purple then clear with null
    editor.view.dispatch({ selection: { anchor: 0, head: 5 } });
    expect(setHighlight(editor.view, "purple")).toBe(true);
    expect(editor.getValue()).toBe("==focus=={.purple} text");
    expect(setHighlight(editor.view, null)).toBe(true);
    expect(editor.getValue()).toBe("focus text");
  });
});

describe("Pure Edit AST self-healing & minimal escaping", () => {
  it("removes block prefix atomically on Backspace at block content start", () => {
    const cases: Array<[string, number, string]> = [
      ["## Heading", 3, "Heading"],
      ["> Quote", 2, "Quote"],
      ["- Bullet", 2, "Bullet"],
      ["1. Ordered", 3, "Ordered"],
      ["- [ ] Task", 6, "Task"],
    ];

    for (const [doc, cursor, expected] of cases) {
      const editor = createTestEditor(doc, { initialMode: "pure" });
      editor.view.dispatch({ selection: { anchor: cursor } });
      editor.view.dispatch({
        changes: { from: cursor - 1, to: cursor, insert: "" },
        annotations: Transaction.userEvent.of("delete.backward"),
      });
      expect(editor.getValue()).toBe(expected);
      expect(editor.view.state.selection.main.from).toBe(0);
    }
  });

  it("does not trigger block-start Backspace healing inside fenced code blocks", () => {
    const doc = "```python\n# comment\n```";
    const editor = createTestEditor(doc, { initialMode: "pure" });
    const cursorAfterHashSpace = "```python\n# ".length;
    editor.view.dispatch({ selection: { anchor: cursorAfterHashSpace } });
    editor.view.dispatch({
      changes: { from: cursorAfterHashSpace - 1, to: cursorAfterHashSpace, insert: "" },
      annotations: Transaction.userEvent.of("delete.backward"),
    });
    expect(editor.getValue()).toBe("```python\n#comment\n```");
  });

  it("cleans up empty inline wrappers (core GFM + plugin highlight + nested bold+italic)", () => {
    const boldEditor = createTestEditor("**a**", { initialMode: "pure" });
    boldEditor.view.dispatch({ selection: { anchor: 3 } });
    boldEditor.view.dispatch({
      changes: { from: 2, to: 3, insert: "" },
      annotations: Transaction.userEvent.of("delete.backward"),
    });
    expect(boldEditor.getValue()).toBe("");

    const hlEditor = createTestEditor("==a=={.pink}", {
      initialMode: "pure",
      plugins: [highlightPlugin()],
    });
    hlEditor.view.dispatch({ selection: { anchor: 3 } });
    hlEditor.view.dispatch({
      changes: { from: 2, to: 3, insert: "" },
      annotations: Transaction.userEvent.of("delete.backward"),
    });
    expect(hlEditor.getValue()).toBe("");

    const nestedEditor = createTestEditor("***a***", { initialMode: "pure" });
    nestedEditor.view.dispatch({ selection: { anchor: 4 } });
    nestedEditor.view.dispatch({
      changes: { from: 3, to: 4, insert: "" },
      annotations: Transaction.userEvent.of("delete.backward"),
    });
    expect(nestedEditor.getValue()).toBe("");
  });

  it("heals cross-boundary selections without leaving orphaned markers", () => {
    // Selection clips opening marker
    const openClip = createTestEditor("hello **abc** world", { initialMode: "pure" });
    openClip.view.dispatch({
      changes: { from: 4, to: 9, insert: "" }, // deletes `o **a`
      annotations: Transaction.userEvent.of("delete.selection"),
    });
    expect(openClip.getValue()).toBe("hellbc world");

    // Selection clips closing marker
    const closeClip = createTestEditor("hello **abc** world", { initialMode: "pure" });
    closeClip.view.dispatch({
      changes: { from: 10, to: 15, insert: "" }, // deletes `c** w`
      annotations: Transaction.userEvent.of("delete.selection"),
    });
    expect(closeClip.getValue()).toBe("hello aborld");

    // Selection empties an inline node AND deletes surrounding text
    const emptyPlus = createTestEditor("hello **a** world", { initialMode: "pure" });
    emptyPlus.view.dispatch({
      changes: { from: 4, to: 9, insert: "" }, // deletes `o **a`
      annotations: Transaction.userEvent.of("delete.selection"),
    });
    expect(emptyPlus.getValue()).toBe("hell world");

    // Selection spans across two separate inline wrappers (core + highlight plugin)
    const dualClip = createTestEditor("**abc** and ==def=={.pink}", {
      initialMode: "pure",
      plugins: [highlightPlugin()],
    });
    dualClip.view.dispatch({
      changes: { from: 3, to: 16, insert: "" }, // deletes `bc** and ==de`
      annotations: Transaction.userEvent.of("delete.selection"),
    });
    expect(dualClip.getValue()).toBe("af");
  });

  it("minimally escapes manual typing triggers in Pure Edit without escaping paste, code, or commands", () => {
    // Block trigger `# ` -> `\# `
    const headingEscape = createTestEditor("#", { initialMode: "pure" });
    headingEscape.view.dispatch({
      changes: { from: 1, to: 1, insert: " " },
      annotations: Transaction.userEvent.of("input.type"),
    });
    expect(headingEscape.getValue()).toBe("\\# ");

    // Ordered list trigger `1. ` -> `1\. ` (valid CommonMark escape)
    const orderedEscape = createTestEditor("1.", { initialMode: "pure" });
    orderedEscape.view.dispatch({
      changes: { from: 2, to: 2, insert: " " },
      annotations: Transaction.userEvent.of("input.type"),
    });
    expect(orderedEscape.getValue()).toBe("1\\. ");

    // Inline closing trigger `*` -> `\*`
    const inlineEscape = createTestEditor("*foo", { initialMode: "pure" });
    inlineEscape.view.dispatch({
      changes: { from: 4, to: 4, insert: "*" },
      annotations: Transaction.userEvent.of("input.type"),
    });
    expect(inlineEscape.getValue()).toBe("*foo\\*");

    // Plugin inline closing trigger `=` -> `\=` when highlightPlugin is active
    const hlEscape = createTestEditor("==foo=", {
      initialMode: "pure",
      plugins: [highlightPlugin()],
    });
    hlEscape.view.dispatch({
      changes: { from: 6, to: 6, insert: "=" },
      annotations: Transaction.userEvent.of("input.type"),
    });
    expect(hlEscape.getValue()).toBe("==foo=\\=");

    // Paste must NOT be escaped
    const pasteEditor = createTestEditor("", { initialMode: "pure" });
    pasteEditor.view.dispatch({
      changes: { from: 0, to: 0, insert: "# Title\n**bold**" },
      annotations: Transaction.userEvent.of("input.paste"),
    });
    expect(pasteEditor.getValue()).toBe("# Title\n**bold**");

    // Inside code block must NOT be escaped
    const codeEditor = createTestEditor("```\n#\n```", { initialMode: "pure" });
    codeEditor.view.dispatch({
      changes: { from: 5, to: 5, insert: " " },
      annotations: Transaction.userEvent.of("input.type"),
    });
    expect(codeEditor.getValue()).toBe("```\n# \n```");

    // Live mode must NOT escape manual typing
    const liveEditor = createTestEditor("#", { initialMode: "live" });
    liveEditor.view.dispatch({
      changes: { from: 1, to: 1, insert: " " },
      annotations: Transaction.userEvent.of("input.type"),
    });
    expect(liveEditor.getValue()).toBe("# ");
  });
});

describe("Formatting commands & format state", () => {
  it("toggles inline and block formatting and computes format state", () => {
    const editor = createTestEditor("hello", { initialMode: "pure" });
    editor.view.dispatch({ selection: { anchor: 0, head: 5 } });

    toggleBold(editor.view);
    expect(editor.getValue()).toBe("**hello**");
    expect(editor.getFormatState().bold).toBe(true);
    toggleBold(editor.view);
    expect(editor.getValue()).toBe("hello");

    toggleItalic(editor.view);
    expect(editor.getValue()).toBe("*hello*");
    expect(editor.getFormatState().italic).toBe(true);
    toggleItalic(editor.view);
    expect(editor.getValue()).toBe("hello");

    toggleStrikethrough(editor.view);
    expect(editor.getValue()).toBe("~~hello~~");
    expect(editor.getFormatState().strikethrough).toBe(true);
    toggleStrikethrough(editor.view);
    expect(editor.getValue()).toBe("hello");

    toggleInlineCode(editor.view);
    expect(editor.getValue()).toBe("`hello`");
    expect(editor.getFormatState().inlineCode).toBe(true);
    toggleInlineCode(editor.view);
    expect(editor.getValue()).toBe("hello");

    setHeading(editor.view, 2);
    expect(editor.getValue()).toBe("## hello");
    expect(editor.getFormatState().heading).toBe(2);
    setHeading(editor.view, 0);
    expect(editor.getValue()).toBe("hello");

    toggleBulletList(editor.view);
    expect(editor.getValue()).toBe("- hello");
    expect(editor.getFormatState().list).toBe("bullet");
    toggleBulletList(editor.view);
    expect(editor.getValue()).toBe("hello");

    toggleOrderedList(editor.view);
    expect(editor.getValue()).toBe("1. hello");
    expect(editor.getFormatState().list).toBe("ordered");
    toggleOrderedList(editor.view);
    expect(editor.getValue()).toBe("hello");

    toggleTaskList(editor.view);
    expect(editor.getValue()).toBe("- [ ] hello");
    expect(editor.getFormatState().list).toBe("task");
    toggleTaskList(editor.view);
    expect(editor.getValue()).toBe("hello");

    toggleBlockquote(editor.view);
    expect(editor.getValue()).toBe("> hello");
    expect(editor.getFormatState().blockquote).toBe(true);
    toggleBlockquote(editor.view);
    expect(editor.getValue()).toBe("hello");

    insertCodeBlock(editor.view, "ts");
    expect(editor.getValue()).toContain("```ts\n");
    expect(editor.getFormatState().codeBlock).toBe(true);

    insertHorizontalRule(editor.view);
    expect(editor.getValue()).toContain("---\n");
  });
});

describe("Safe URL validation & link/image commands", () => {
  it("allows safe protocols and relative paths, and blocks dangerous schemes", () => {
    expect(isSafeUrl("https://example.com")).toBe(true);
    expect(isSafeUrl("http://example.com/path?q=1")).toBe(true);
    expect(isSafeUrl("mailto:hi@example.com")).toBe(true);
    expect(isSafeUrl("tel:+123456789")).toBe(true);
    expect(isSafeUrl("/docs/intro")).toBe(true);
    expect(isSafeUrl("./image.png")).toBe(true);
    expect(isSafeUrl("../notes.md")).toBe(true);
    expect(isSafeUrl("#section-1")).toBe(true);

    expect(isSafeUrl("")).toBe(false);
    expect(isSafeUrl("   ")).toBe(false);
    expect(isSafeUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeUrl("JAVASCRIPT:alert(1)")).toBe(false);
    expect(isSafeUrl("vbscript:msgbox(1)")).toBe(false);
    expect(isSafeUrl("data:text/html,<script>alert(1)</script>")).toBe(false);
    expect(isSafeUrl("file:///etc/passwd")).toBe(false);

    expect(isSafeUrl("data:image/png;base64,iVBORw0KGgo=", { allowDataImage: false })).toBe(false);
    expect(isSafeUrl("data:image/png;base64,iVBORw0KGgo=", { allowDataImage: true })).toBe(true);
    expect(isSafeUrl("data:text/html;base64,PHNjcmlwdD4=", { allowDataImage: true })).toBe(false);
  });

  it("blocks unsafe URLs in insertLink and insertImage while allowing safe ones", () => {
    const editor = createTestEditor("click", { initialMode: "pure" });
    editor.view.dispatch({ selection: { anchor: 0, head: 5 } });

    expect(insertLink(editor.view, "javascript:alert(1)", "bad")).toBe(false);
    expect(editor.getValue()).toBe("click");

    expect(insertLink(editor.view, "https://example.com", "Example")).toBe(true);
    expect(editor.getValue()).toBe("[Example](https://example.com)");

    expect(insertImage(editor.view, "javascript:alert(1)", "xss")).toBe(false);
    expect(insertImage(editor.view, "https://example.com/pic.png", "Pic")).toBe(true);
    expect(editor.getValue()).toContain("![Pic](https://example.com/pic.png)");
  });
});

describe("treeBlockPlugin & parseTreeBlock", () => {
  it("only replaces complete top-level tree fences and looks up the current position on re-entry", () => {
    const source = [
      "开头",
      "  ~~~~TREE  \nroot/\n  child\n  ~~~~",
      "~~~tree extra\nraw\n~~~",
      "> ~~~tree\n> nested\n> ~~~",
      "~~~tree\nunfinished",
    ].join("\n\n");
    const editor = createTestEditor(source, { plugins: [treeBlockPlugin()] });
    const { view } = editor;
    expect(view.dom.querySelectorAll(".tw-tree-block")).toHaveLength(1);
    const edit = view.dom.querySelector<HTMLButtonElement>(".tw-tree-edit-btn")!;
    view.dispatch({ changes: { from: 0, insert: "前言\n\n" } });
    expect(view.dom.querySelector(".tw-tree-edit-btn")).toBe(edit);
    edit.click();
    expect(view.state.selection.main.head).toBe(editor.getValue().indexOf("root/"));
    expect(view.dom.querySelector(".tw-tree-block")).toBeNull();
    editor.setMode("live");
    expect(view.dom.querySelectorAll(".tw-tree-block-preview")).toHaveLength(1);
    editor.setMode("source");
    expect(view.dom.querySelector(".tw-tree-block")).toBeNull();
  });

  it("parses multi-level repeated dash syntax with tab comments (user example)", () => {
    const source = [
      "viking://resources/",
      "  - INDEX.md\t# L0: 索引规则",
      "  - architecture/\t# L1: 整体架构",
      "  - - dome\t# L2: 平台细节",
      "  - - ota",
      "  - - ...",
    ].join("\n");

    const roots = parseTreeBlock(source);
    expect(roots).toHaveLength(1);
    const root = roots[0]!;
    expect(root.label).toBe("viking://resources/");
    expect(root.kind).toBe("root");
    expect(root.children).toHaveLength(2);

    const [indexNode, archNode] = root.children;
    expect(indexNode?.label).toBe("INDEX.md");
    expect(indexNode?.kind).toBe("file");
    expect(indexNode?.comment).toBe("L0: 索引规则");

    expect(archNode?.label).toBe("architecture/");
    expect(archNode?.kind).toBe("folder");
    expect(archNode?.comment).toBe("L1: 整体架构");
    expect(archNode?.children.map((c) => c.label)).toEqual(["dome", "ota", "..."]);
    expect(archNode?.children[0]?.comment).toBe("L2: 平台细节");
    expect(archNode?.children[2]?.kind).toBe("ellipsis");

    const rows = flattenTreeNodes(roots);
    expect(rows.map((r) => `${r.prefix}${r.node.label}`)).toEqual([
      "viking://resources/",
      "├── INDEX.md",
      "└── architecture/",
      "    ├── dome",
      "    ├── ota",
      "    └── ...",
    ]);
  });

  it("parses standard indented Markdown bullet lists (-, *, +)", () => {
    const source = ["- src/", "  * components/", "    + Editor.tsx", "  - index.ts"].join("\n");
    const roots = parseTreeBlock(source);
    expect(roots).toHaveLength(1);
    expect(roots[0]?.children.map((c) => c.label)).toEqual(["components/", "index.ts"]);
    expect(roots[0]?.children[0]?.children[0]?.label).toBe("Editor.tsx");

    const rows = flattenTreeNodes(roots);
    expect(rows.map((r) => `${r.prefix}${r.node.label}`)).toEqual([
      "src/",
      "├── components/",
      "│   └── Editor.tsx",
      "└── index.ts",
    ]);
  });

  it("parses pure indentation with tabs or auto-inferred spaces (4-space)", () => {
    const tabSource = ["workspace/", "\tpackages/", "\t\tcore/", "\t\treact/", "\tapps/"].join(
      "\n",
    );
    const tabRows = flattenTreeNodes(parseTreeBlock(tabSource));
    expect(tabRows.map((r) => `${r.prefix}${r.node.label}`)).toEqual([
      "workspace/",
      "├── packages/",
      "│   ├── core/",
      "│   └── react/",
      "└── apps/",
    ]);

    const space4Source = ["project/", "    docs/", "        guide.md", "    README.md"].join("\n");
    const space4Rows = flattenTreeNodes(parseTreeBlock(space4Source));
    expect(space4Rows.map((r) => `${r.prefix}${r.node.label}`)).toEqual([
      "project/",
      "├── docs/",
      "│   └── guide.md",
      "└── README.md",
    ]);
  });

  it("parses YAML object + list trees and preserves URL fragments while extracting comments", () => {
    const yamlSource = [
      "deploy:",
      "  name: thatswrite # Worker 名称",
      "  url: https://thatswrite.zako.tv#docs # 自定义域名",
      "  routes:",
      "    - pattern: thatswrite.zako.tv",
      "      custom_domain: true",
    ].join("\n");

    const roots = parseTreeBlock(yamlSource);
    expect(roots).toHaveLength(1);
    const deploy = roots[0]!;
    expect(deploy.label).toBe("deploy");
    expect(deploy.kind).toBe("folder");
    expect(deploy.children).toHaveLength(3);

    expect(deploy.children[0]).toMatchObject({
      label: "name",
      value: "thatswrite",
      comment: "Worker 名称",
      kind: "pair",
    });
    expect(deploy.children[1]).toMatchObject({
      label: "url",
      value: "https://thatswrite.zako.tv#docs",
      comment: "自定义域名",
      kind: "pair",
    });
    const routes = deploy.children[2]!;
    expect(routes.label).toBe("routes");
    expect(routes.children[0]).toMatchObject({
      label: "pattern",
      value: "thatswrite.zako.tv",
      kind: "pair",
    });
    expect(routes.children[0]?.children[0]).toMatchObject({
      label: "custom_domain",
      value: "true",
      kind: "pair",
    });
  });

  it("renders tree block widget in Pure/Live via StateField when enabled, and stays plain GFM when disabled", () => {
    const doc = [
      "Intro paragraph",
      "",
      "```tree",
      "viking://resources/",
      "  - INDEX.md\t# L0: 索引规则",
      "  - architecture/\t# L1: 整体架构",
      "  - - dome\t# L2: 平台细节",
      "```",
    ].join("\n");

    // Without treeBlockPlugin: strictly plain GFM code block, no tree widget
    const plainEditor = createTestEditor(doc, { initialMode: "pure" });
    expect(plainEditor.view.dom.querySelector(".tw-tree-block")).toBeNull();

    // With treeBlockPlugin: cursor at 0 (outside tree block) renders tree table widget
    const treeEditor = createTestEditor(doc, {
      initialMode: "pure",
      plugins: [treeBlockPlugin()],
    });
    const widgetEl = treeEditor.view.dom.querySelector(".tw-tree-block");
    expect(widgetEl).not.toBeNull();
    expect(widgetEl?.querySelectorAll(".tw-tree-row").length).toBe(4);
    expect(widgetEl?.textContent).toContain("L0: 索引规则");

    // Source mode always renders raw markdown source without tree widget
    treeEditor.setMode("source");
    expect(treeEditor.view.dom.querySelector(".tw-tree-block")).toBeNull();

    // Live mode with cursor inside the block shows live preview below source
    treeEditor.setMode("live");
    const insidePos = doc.indexOf("INDEX.md");
    treeEditor.view.dispatch({ selection: { anchor: insidePos } });
    expect(treeEditor.view.dom.querySelector(".tw-tree-block-preview")).not.toBeNull();
  });
});
