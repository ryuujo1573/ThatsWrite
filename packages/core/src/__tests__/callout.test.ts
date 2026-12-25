import { redo, redoDepth, undo, undoDepth } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import { afterEach, describe, expect, it } from "vitest";
import { createThatsWriteEditor } from "../create-editor.js";
import { documentSnapshot } from "../markdown/document-snapshot.js";
import {
  CALLOUT_LABELS,
  CALLOUT_PLUGIN_NAME,
  calloutPlugin,
  getCalloutHeader,
  insertCallout,
  parseCalloutHeader,
} from "../plugins/callout-plugin.js";
import { highlightPlugin } from "../plugins/highlight-plugin.js";
import type { ThatsWriteEditorInstance, ThatsWritePlugin } from "../types.js";

const editors: ThatsWriteEditorInstance[] = [];

function mount(initialValue: string, plugins: ThatsWritePlugin[] = [calloutPlugin()]) {
  const parent = document.body.appendChild(document.createElement("div"));
  const editor = createThatsWriteEditor({ parent, initialValue, plugins });
  editors.push(editor);
  return editor;
}

afterEach(() => {
  for (const editor of editors.splice(0)) {
    const parent = editor.view.dom.parentElement;
    editor.destroy();
    parent?.remove();
  }
});

describe("callout headers", () => {
  it.each(["NOTE", "TIP", "IMPORTANT", "WARNING", "CAUTION"] as const)(
    "returns exact offsets and a Chinese label for %s",
    (kind) => {
      const marker = `[!${kind.toLowerCase()}]`;
      const line = `  >  ${marker} \t`;
      expect(parseCalloutHeader(line)).toEqual({ kind, from: 5, to: 5 + marker.length });
      const { view } = mount(line);
      const title = view.dom.querySelector(`[data-callout="${kind}"] .tw-callout-title`);
      expect(title?.textContent).toBe(CALLOUT_LABELS[kind]);
      expect(title?.textContent).toMatch(/\p{Script=Han}/u);
    },
  );

  it.each([
    "[!NOTE]",
    "> [!foo]",
    "> [!NOTE] Title",
    "> [!tip]-",
    ">> [!TIP]",
    "> > [!TIP]",
    "> [!TIP](url)",
    "> `[!TIP]`",
    "    > [!TIP]",
    ">     [!TIP]",
    ">\t [!TIP]",
    "> [!NOTE]\n> body",
  ])("rejects %j", (line) => {
    expect(parseCalloutHeader(line)).toBeNull();
  });
});

describe("callout decorations", () => {
  it("leaves the default GFM editor and command inert without the plugin", () => {
    const source = "> [!TIP]\n> body";
    const editor = mount(source, []);
    expect(calloutPlugin().name).toBe(CALLOUT_PLUGIN_NAME);
    expect(editor.view.dom.querySelector(".tw-blockquote-line")?.textContent).toContain("[!TIP]");
    expect(editor.view.dom.querySelector("[data-callout]")).toBeNull();
    expect(insertCallout(editor.view, "NOTE")).toBe(false);
    expect(editor.getValue()).toBe(source);
  });

  it("keeps formatting, links and lists in the same AST as the header Link", () => {
    const { view } = mount(
      "> [!nOtE]\n> **重点** [文档](https://example.com)\n> - ==标记==\n\n> 引用",
      [calloutPlugin(), highlightPlugin()],
    );
    const lines = view.dom.querySelectorAll(".tw-callout-line");
    expect(lines).toHaveLength(3);
    expect(lines[0]?.classList.contains("tw-callout-first")).toBe(true);
    expect(lines[0]?.textContent).toBe(CALLOUT_LABELS.NOTE);
    expect(lines[1]?.querySelector(".tw-strong")?.textContent).toBe("重点");
    expect(lines[1]?.querySelector(".tw-link")?.textContent).toBe("文档");
    expect(lines[2]?.classList.contains("tw-callout-last")).toBe(true);
    expect(lines[2]?.querySelector(".tw-bullet-dot")).not.toBeNull();
    expect(lines[2]?.querySelector(".tw-highlight")?.textContent).toBe("标记");
    expect(view.dom.querySelectorAll(".tw-blockquote-line")).toHaveLength(1);
  });

  it.each([
    "> 普通引用\n> [!NOTE]",
    "> [!NOTE] 标题",
    "> [!unknown]",
    "> > [!NOTE]",
    "- 列表\n  > [!TIP]",
    "```md\n> [!NOTE]\n```",
    "    > [!NOTE]",
    ">     [!TIP]",
  ])("does not reinterpret %j", (source) => {
    const editor = mount(source);
    expect(editor.view.dom.querySelector("[data-callout]")).toBeNull();
    expect(editor.getValue()).toBe(source);
  });

  it("reveals only the active Live header and leaves source and selection intact", () => {
    const source = "> [!Tip]\n> 内容";
    const editor = mount(source);
    const { view } = editor;
    const first = () => view.dom.querySelector(".cm-line")?.textContent;
    expect(first()).toBe(CALLOUT_LABELS.TIP);
    editor.setMode("live");
    expect(first()).toBe("> [!Tip]");
    view.dispatch({ selection: { anchor: source.length } });
    expect(first()).toBe(CALLOUT_LABELS.TIP);
    const selection = view.state.selection;
    editor.setMode("source");
    expect(first()).toBe("> [!Tip]");
    expect(view.dom.querySelector("[data-callout]")).toBeNull();
    editor.setMode("pure");
    expect(first()).toBe(CALLOUT_LABELS.TIP);
    expect(view.state.selection.eq(selection)).toBe(true);
    expect(editor.getValue()).toBe(source);
    expect(undo(view)).toBe(false);
  });

  it("falls back to a normal quote immediately when the Live header becomes invalid", () => {
    const editor = mount("> [!NOTE]\n> **正文**");
    const { view } = editor;
    editor.setMode("live");
    const end = view.state.doc.line(1).to;
    view.dispatch({ changes: { from: end, insert: " 标题" } });
    expect(view.dom.querySelector("[data-callout]")).toBeNull();
    expect(view.dom.querySelectorAll(".tw-blockquote-line")).toHaveLength(2);
    expect(view.dom.querySelector(".tw-strong")?.textContent).toBe("正文");
    expect(undo(view)).toBe(true);
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    expect(view.dom.querySelector(".tw-callout-title")?.textContent).toBe(CALLOUT_LABELS.NOTE);
    expect(view.dom.querySelector(".tw-blockquote-line")).toBeNull();
  });
});

describe("insertCallout", () => {
  it.each([
    ["table body", "a|b\n---|---\n1|2\n3|4", 3],
    ["nested task", "- [ ] parent\n  - [ ] child\n  - [ ] next", 2],
    ["ambiguous thematic break", "---", 1],
    ["HTML block", "<pre>\nsecret\n</pre>", 2],
    ["Setext underline", "Title\n===", 2],
    ["multiline emphasis", "**first\nsecond**", 1],
    ["multiline link", "[first\nsecond](https://example.com)", 2],
    ["multiline highlight", "==first\nsecond==", 2],
    ["quote continuation", "> first\n> second", 2],
    ["new HTML block swallowing untouched siblings", "text\n<widget>\n# next\n- [ ] task", 1],
  ] as const)("rejects %s without dispatching a transaction", (_name, source, line) => {
    const editor = mount(source, [calloutPlugin(), highlightPlugin()]);
    const { view } = editor;
    view.dispatch({ selection: { anchor: view.state.doc.line(line).from } });
    const original = view.state;
    expect(insertCallout(view, "NOTE")).toBe(false);
    expect(view.state).toBe(original);
    expect(editor.getValue()).toBe(source);
    expect(undoDepth(view.state)).toBe(0);
  });

  it("preserves an existing undo and redo branch on a rejected reverse selection", () => {
    const editor = mount("a|b\n---|---\n1|2\n3|4");
    const { view } = editor;
    view.dispatch({ changes: { from: 0, insert: "x" } });
    view.dispatch({ changes: { from: view.state.doc.length, insert: "y" } });
    expect(undo(view)).toBe(true);
    const row = view.state.doc.line(3);
    view.dispatch({ selection: { anchor: row.to, head: row.from } });
    const original = view.state;
    expect(undoDepth(original)).toBe(1);
    expect(redoDepth(original)).toBe(1);
    expect(insertCallout(view, "TIP")).toBe(false);
    expect(view.state).toBe(original);
    expect(redo(view)).toBe(true);
    expect(editor.getValue()).toBe("xa|b\n---|---\n1|2\n3|4y");
  });

  it("protects a table beyond the viewport immediately after a grammar change", () => {
    const intro = "前文 **内容**\n\n".repeat(1500);
    const editor = mount(intro + "a|b\n---|---\n1|2\n3|4");
    const { view } = editor;
    view.dispatch({ selection: { anchor: editor.getValue().indexOf("1|2") } });
    editor.setPlugins([calloutPlugin(), highlightPlugin()]);
    const original = view.state;
    expect(insertCallout(view, "WARNING")).toBe(false);
    expect(view.state).toBe(original);
  });

  it.each([
    ["a|b\n---|---\n1|2\n3|4", "Table", "TableRow", 2],
    ["- [ ] parent\n  - [ ] child\n  - [ ] next", "BulletList", "ListItem", 1],
  ] as const)(
    "wraps the entire %s and keeps adjacent blocks intact",
    (body, type, child, count) => {
      const source = "# Before\n\n" + body + "\n\n# After";
      const editor = mount(source);
      const { view } = editor;
      const from = source.indexOf(body);
      view.dispatch({ selection: { anchor: from + body.length, head: from } });
      const original = view.state.selection;
      expect(insertCallout(view, "TIP")).toBe(true);
      const snapshot = documentSnapshot(view.state);
      const quote = snapshot.tree.topNode.getChild("Blockquote")!;
      expect(getCalloutHeader(quote, snapshot.source)?.kind).toBe("TIP");
      expect(quote.getChild(type)?.getChildren(child)).toHaveLength(count);
      if (type === "BulletList") {
        const parent = quote.getChild(type)?.getChild("ListItem");
        expect(parent?.getChild("BulletList")?.getChildren("ListItem")).toHaveLength(2);
      }
      expect(quote.prevSibling?.name).toBe("ATXHeading1");
      expect(quote.nextSibling?.name).toBe("ATXHeading1");
      expect(snapshot.source).toBe(
        source.replace(body, "> [!TIP]\n> " + body.replaceAll("\n", "\n> ")),
      );
      expect(undo(view)).toBe(true);
      expect(editor.getValue()).toBe(source);
      expect(view.state.selection.eq(original)).toBe(true);
    },
  );

  it("creates an empty, immediately writable body separated from adjacent quotes", () => {
    const editor = mount("> 上\n\n> 下");
    const { view } = editor;
    view.dispatch({ selection: { anchor: view.state.doc.line(2).from } });
    expect(insertCallout(view, "TIP")).toBe(true);
    expect(editor.getValue()).toBe("> 上\n\n> [!TIP]\n> \n\n> 下");
    expect(view.state.selection.main.head).toBe(view.state.doc.line(4).to);
    view.dispatch(view.state.replaceSelection("正文"));
    expect(editor.getValue()).toBe("> 上\n\n> [!TIP]\n> 正文\n\n> 下");
    expect(syntaxTree(view.state).topNode.getChildren("Blockquote")).toHaveLength(3);
    expect(view.dom.querySelectorAll(".tw-callout-line")).toHaveLength(2);
  });

  it("wraps complete lines, maps a reverse selection, and undoes in one step after switching", () => {
    const source = "前文\n第一行\n第二行\n后文";
    const editor = mount(source);
    const { view } = editor;
    view.dispatch({ selection: { anchor: source.indexOf("二"), head: source.indexOf("一") } });
    const original = view.state.selection;
    expect(insertCallout(view, "WARNING")).toBe(true);
    const wrapped = "前文\n\n> [!WARNING]\n> 第一行\n> 第二行\n\n后文";
    expect(editor.getValue()).toBe(wrapped);
    expect(view.state.selection.main.anchor).toBe(wrapped.indexOf("二"));
    expect(view.state.selection.main.head).toBe(wrapped.indexOf("一"));
    editor.setMode("live");
    editor.setMode("source");
    expect(undo(view)).toBe(true);
    expect(editor.getValue()).toBe(source);
    expect(view.state.selection.eq(original)).toBe(true);
    expect(redo(view)).toBe(true);
    expect(editor.getValue()).toBe(wrapped);
  });

  it("excludes an end at column zero and preserves inner blank lines and inline code", () => {
    const source = "`x`\n\n正文\n下一行";
    const editor = mount(source);
    editor.view.dispatch({ selection: { anchor: 0, head: source.indexOf("下") } });
    expect(insertCallout(editor.view, "NOTE")).toBe(true);
    expect(editor.getValue()).toBe("> [!NOTE]\n> `x`\n> \n> 正文\n\n下一行");
  });

  it.each([
    ["```js\nfoo\n```", 7, 7],
    ["~~~\n\n", 5, 5],
    ["    code", 0, 0],
    ["前\n~~~\nfoo\n~~~\n后", 0, 15],
    ["`一\n二`", 3, 3],
  ] as const)("protects code in %j", (source, anchor, head) => {
    const editor = mount(source);
    editor.view.dispatch({ selection: { anchor, head } });
    expect(insertCallout(editor.view, "NOTE")).toBe(false);
    expect(editor.getValue()).toBe(source);
    expect(undo(editor.view)).toBe(false);
  });

  it("respects read-only reconfiguration even in Source", () => {
    const editor = mount("");
    editor.setReadOnly(true);
    editor.setMode("source");
    expect(insertCallout(editor.view, "NOTE")).toBe(false);
    expect(editor.getValue()).toBe("");
    editor.setReadOnly(false);
    expect(insertCallout(editor.view, "NOTE")).toBe(true);
    expect(editor.getValue()).toBe("> [!NOTE]\n> ");
  });
});
