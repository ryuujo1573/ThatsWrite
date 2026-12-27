import { redo, undo, undoDepth } from "@codemirror/commands";
import { forceParsing, LanguageDescription, syntaxTree } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createThatsWriteEditor } from "../create-editor.js";
import { setLocale } from "../i18n.js";
import { highlightCodeBlock } from "../plugins/code-block-highlight.js";
import {
  CODE_BLOCK_PLUGIN_NAME,
  codeBlockPlugin,
  copyCodeText,
  getCodeBlockLanguage,
  isCodeBlockSupported,
  parseCodeInfo,
  setCodeBlockLanguage,
} from "../plugins/code-block-plugin.js";
import { treeBlockPlugin } from "../plugins/tree-block-plugin.js";
import type { ThatsWriteEditorInstance, ThatsWriteEditorOptions } from "../types.js";

const mounted: ThatsWriteEditorInstance[] = [];
const originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");

function mount(initialValue: string, options: Partial<ThatsWriteEditorOptions> = {}) {
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  const editor = createThatsWriteEditor({
    parent,
    initialValue,
    plugins: [codeBlockPlugin()],
    ...options,
  });
  mounted.push(editor);
  return editor;
}

function clipboard(writeText = vi.fn(async (_text: string) => {})) {
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  return writeText;
}

it.each(["normal", "interrupted"])(
  "loads the embedded language for annotated fences only when the plugin is active (%s parse)",
  async (scenario) => {
    const source = "~~~ts{1}\nconst answer: number = 42\n~~~";
    const pos = source.indexOf("answer") + 1;
    await LanguageDescription.matchLanguageName(languages, "ts")!.load();
    const editor = mount(source, { plugins: [] });
    const { view } = editor;
    const embedded = () => {
      // Loading TypeScript does not finish the new mixed Markdown tree after reconfiguration.
      expect(forceParsing(view, source.length)).toBe(true);
      return syntaxTree(view.state).resolveInner(pos).name;
    };
    expect(embedded()).toBe("CodeText");
    if (scenario === "interrupted") {
      // Simulate a busy host exhausting CM's initial parse slice inside the fence.
      let now = Date.now();
      const clock = vi.spyOn(Date, "now").mockImplementation(() => (now += 15));
      try {
        editor.setPlugins([codeBlockPlugin()]);
      } finally {
        clock.mockRestore();
      }
    } else {
      editor.setPlugins([codeBlockPlugin()]);
    }
    expect(embedded()).toBe("VariableDefinition");
    expect(view.dom.querySelector(".tw-code-emphasis")?.textContent).toContain("const answer");
    editor.setPlugins([]);
    expect(embedded()).toBe("CodeText");
    expect(editor.getValue()).toBe(source);
  },
);

function copyButton(editor: ThatsWriteEditorInstance) {
  const buttons = editor.view.dom.querySelectorAll<HTMLButtonElement>("button.tw-code-copy");
  expect(buttons).toHaveLength(1);
  return buttons[0]!;
}

afterEach(() => {
  for (const editor of mounted.splice(0)) {
    const parent = editor.view.dom.parentElement;
    editor.destroy();
    parent?.remove();
  }
  if (originalClipboard) Object.defineProperty(navigator, "clipboard", originalClipboard);
  else Reflect.deleteProperty(navigator, "clipboard");
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("code info", () => {
  it("accepts one-based inclusive ranges, overlaps and common language identifiers", () => {
    expect(parseCodeInfo("js{1,3-4}", 4)).toEqual({
      language: "js",
      highlighted: new Set([1, 3, 4]),
    });
    expect(parseCodeInfo("c++{2,1-3,2}", 3)).toEqual({
      language: "c++",
      highlighted: new Set([1, 2, 3]),
    });
    expect(parseCodeInfo("c#{1}", 1).language).toBe("c#");
  });

  it("rejects the whole annotation on syntax errors, unsafe integers or excessive expansion", () => {
    for (const info of [
      "",
      "js",
      "js{}",
      "js {1, 2}",
      "js {1,0}",
      "js {2-1}",
      "js {1,9007199254740992}",
      "js {1} {2}",
      "js\n{1}",
      "js" + " ".repeat(4096) + "{1}",
      "tree {1}",
      "mermaid{1}",
      "Math {1}",
      "js{0}",
      "js{01}",
      "js{1,}",
      "js{2-1}",
      "js{1,3-5}",
      "js{1,,3}",
      "js{1.5}",
      "js{+1}",
      "js{1e2}",
      "js{1-2-3}",
      "js{1} meta",
      "js{1,9007199254740992}",
      "js{1-99999999999999999999999999}",
      "<img>{1}",
    ]) {
      expect(parseCodeInfo(info, 4)).toEqual({ language: info, highlighted: new Set() });
    }
    for (const count of [0, -1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      expect(parseCodeInfo("js{1}", count)).toEqual({ language: "js{1}", highlighted: new Set() });
    }
    expect(parseCodeInfo("ts {1-60000,1-60000}", 60000).highlighted.size).toBe(0);
    const huge = "js{1-9007199254740991}";
    expect(parseCodeInfo(huge, Number.MAX_SAFE_INTEGER)).toEqual({
      language: huge,
      highlighted: new Set(),
    });
  });

  it("reserves special fences for their own renderers", () => {
    for (const info of ["tree", "MaTh", "mermaid title", " TREE{1}", "math\tmeta"]) {
      expect(isCodeBlockSupported(info)).toBe(false);
    }
    for (const info of ["", "tree-sitter", "mathematica", "js{1}"]) {
      expect(isCodeBlockSupported(info)).toBe(true);
    }
  });
});

describe("fence language commands", () => {
  it.each(["pure", "live", "source"] as const)(
    "changes just the token and maps a backwards body selection in %s",
    (initialMode) => {
      const source = "序\n\n  ~~~~ \tjs{2-3,1}  \n  first\n\n\tthird 🐈\n  ~~~~~  \n\n# 后文";
      const onChange = vi.fn();
      const editor = mount(source, { initialMode, onChange });
      const { view } = editor;
      const anchor = source.indexOf("🐈") + 2;
      const head = source.indexOf("first");
      view.dispatch({ selection: { anchor, head } });
      const before = view.state.selection;
      expect(getCodeBlockLanguage(view)).toBe("js");
      expect(setCodeBlockLanguage(view, "typescript")).toBe(true);
      const expected = source.replace("js", "typescript");
      expect(onChange).toHaveBeenCalledExactlyOnceWith(expected);
      expect(editor.getValue()).toBe(expected);
      expect(getCodeBlockLanguage(view)).toBe("typescript");
      const after = view.state.selection;
      expect(after.main).toMatchObject({ anchor: anchor + 8, head: head + 8 });
      expect(undoDepth(view.state)).toBe(1);
      editor.setMode(initialMode === "source" ? "pure" : "source");
      expect(undo(view)).toBe(true);
      expect(editor.getValue()).toBe(source);
      expect(view.state.selection.eq(before)).toBe(true);
      expect(redo(view)).toBe(true);
      expect(editor.getValue()).toBe(expected);
      expect(view.state.selection.eq(after)).toBe(true);
    },
  );

  it.each(["```", "  ````` \t ", "~~~  "])(
    "adds and clears a label in an empty %j fence",
    (open) => {
      const source = open + "\n" + open.trim();
      const editor = mount(source);
      const { view } = editor;
      expect(getCodeBlockLanguage(view)).toBe("");
      expect(setCodeBlockLanguage(view, "c++")).toBe(true);
      expect(editor.getValue()).toBe(open + "c++\n" + open.trim());
      view.dispatch({ selection: { anchor: view.state.doc.length } });
      expect(getCodeBlockLanguage(view)).toBe("c++");
      expect(setCodeBlockLanguage(view, "")).toBe(true);
      expect(editor.getValue()).toBe(source);
      expect(view.state.selection.main.head).toBe(source.length);
      expect(getCodeBlockLanguage(view)).toBe("");
      expect(undoDepth(view.state)).toBe(2);
    },
  );

  it("targets just the selected block and isolates language changes from typing", () => {
    const source = "```js\nfirst\n```\n\n```  js  \nsecond\n```";
    const editor = mount(source);
    const { view } = editor;
    view.dispatch({ selection: { anchor: source.indexOf("second") } });
    view.dispatch({ ...view.state.replaceSelection("新"), userEvent: "input.type" });
    const typed = editor.getValue();
    expect(setCodeBlockLanguage(view, "c#")).toBe(true);
    expect(editor.getValue()).toBe(typed.replace("  js  ", "  c#  "));
    expect(undoDepth(view.state)).toBe(2);
    expect(undo(view)).toBe(true);
    expect(editor.getValue()).toBe(typed);
    expect(undo(view)).toBe(true);
    expect(editor.getValue()).toBe(source);
  });

  it("clears a fully selected block's language without removing either side's whitespace", () => {
    const source = "  ````  ts\t \n  one\n```\n  `````  ";
    const editor = mount(source);
    const { view } = editor;
    view.dispatch({ selection: { anchor: source.length, head: 0 } });
    expect(getCodeBlockLanguage(view)).toBe("ts");
    expect(setCodeBlockLanguage(view, "")).toBe(true);
    expect(editor.getValue()).toBe(source.replace("ts", ""));
    expect(view.state.selection.main).toMatchObject({ anchor: source.length - 2, head: 0 });
    expect(getCodeBlockLanguage(view)).toBe("");
    expect(undo(view)).toBe(true);
    expect(view.state.selection.main).toMatchObject({ anchor: source.length, head: 0 });
  });

  it("rejects unsafe input, metadata loss and no-op writes without dispatch", () => {
    const editor = mount("```js{1}\nx\n```");
    const { view } = editor;
    const before = view.state;
    const dispatch = vi.spyOn(view, "dispatch");
    for (const input of [
      "",
      "js",
      " tree",
      "js ",
      "cpp\t",
      " js",
      "js\n",
      "js\rfoo",
      "ts\u2028",
      "foo bar",
      "tree",
      "Math",
      "MERMAID",
      "js{1}",
      "```",
      "~~~",
      "<script>",
      "x".repeat(4094),
    ]) {
      expect(setCodeBlockLanguage(view, input), input).toBe(false);
    }
    expect(dispatch).not.toHaveBeenCalled();
    expect(view.state).toBe(before);
    expect(undoDepth(view.state)).toBe(0);
  });

  it.each([
    "ordinary text",
    "    text",
    "~~~js\ntext",
    "```\ntext\n~~~",
    "````js\ntext\n```",
    "> ~~~js\n> text\n> ~~~",
    "- ```js\n  text\n  ```",
    "~~~tree\ntext\n~~~",
    "~~~MaTh\ntext\n~~~",
    "~~~mermaid{1}\ntext\n~~~",
    "~~~ts title=example\ntext\n~~~",
    "~~~{1}\ntext\n~~~",
    "~~~ts{2}\ntext\n~~~",
    "~~~ts{0,1}\ntext\n~~~",
    "~~~ts {1} extra\ntext\n~~~",
    "~~~ts {1,2}\ntext\n~~~",
  ])("leaves unsupported source alone in %j", (source) => {
    const editor = mount(source);
    const { view } = editor;
    view.dispatch({ selection: { anchor: source.indexOf("text") } });
    const before = view.state;
    expect(getCodeBlockLanguage(view)).toBeNull();
    expect(setCodeBlockLanguage(view, "ts")).toBe(false);
    expect(view.state).toBe(before);
  });

  it("rejects cross-block selections and prose next to a fence", () => {
    const source = "intro\n\n~~~js\none\n~~~\n\n~~~ts\ntwo\n~~~\nend";
    const { view } = mount(source);
    for (const selection of [
      { anchor: 0 },
      { anchor: source.indexOf("~~~js") - 1 },
      { anchor: source.length },
      { anchor: source.indexOf("two"), head: source.indexOf("one") },
      { anchor: source.indexOf("one"), head: source.indexOf("~~~ts") },
    ]) {
      view.dispatch({ selection });
      const before = view.state;
      expect(getCodeBlockLanguage(view)).toBeNull();
      expect(setCodeBlockLanguage(view, "c")).toBe(false);
      expect(view.state).toBe(before);
    }
  });

  it("obeys dynamic plugin and read-only configuration", () => {
    const editor = mount("~~~rust\nbody\n~~~", { plugins: [] });
    const { view } = editor;
    expect(getCodeBlockLanguage(view)).toBeNull();
    expect(setCodeBlockLanguage(view, "java")).toBe(false);
    editor.setPlugins([codeBlockPlugin()]);
    editor.setReadOnly(true);
    expect(getCodeBlockLanguage(view)).toBe("rust");
    expect(setCodeBlockLanguage(view, "java")).toBe(false);
    editor.setReadOnly(false);
    expect(setCodeBlockLanguage(view, "objective-c")).toBe(true);
    editor.setPlugins([]);
    expect(setCodeBlockLanguage(view, "java")).toBe(false);
    expect(editor.getValue()).toBe("~~~objective-c\nbody\n~~~");
    expect(undoDepth(view.state)).toBe(1);
  });

  it("reads local labels without flattening a long doc and reuses the snapshot at its remote end", () => {
    const source =
      "~~~js{1}\nfirst\n~~~\n\n" + "正文 **text**\n\n".repeat(5000) + "~~~ts\nlast\n~~~";
    const editor = mount(source);
    const { view } = editor;
    const flatten = vi.spyOn(view.state.doc, "toString");
    expect(getCodeBlockLanguage(view)).toBe("js");
    expect(getCodeBlockLanguage(view)).toBe("js");
    expect(flatten).not.toHaveBeenCalled();
    const anchor = source.lastIndexOf("last");
    view.dispatch({ selection: { anchor } });
    expect(syntaxTree(view.state).length).toBeLessThan(anchor);
    expect(getCodeBlockLanguage(view)).toBe("ts");
    expect(getCodeBlockLanguage(view)).toBe("ts");
    expect(flatten).toHaveBeenCalledTimes(1);
    expect(setCodeBlockLanguage(view, "go")).toBe(true);
    expect(editor.getValue()).toBe(source.replace("~~~ts", "~~~go"));
  });
});

describe("code block decorations", () => {
  const source = "```js{1,3-4}\none\ntwo\n\nfour\n```";

  it("is opt-in, keeps code in CM lines, and removes only enhancements in Source", () => {
    expect(codeBlockPlugin().name).toBe(CODE_BLOCK_PLUGIN_NAME);
    const plain = mount(source, { plugins: [] });
    expect(plain.view.dom.querySelector(".tw-code-copy, .tw-code-emphasis")).toBeNull();
    const editor = mount(source);
    const { view } = editor;
    const anchor = source.indexOf("two");
    view.dispatch({ selection: { anchor, head: anchor + 3 } });
    for (const mode of ["pure", "live", "source", "pure"] as const) {
      editor.setMode(mode);
      expect(editor.getValue()).toBe(source);
      expect(view.state.selection.main).toMatchObject({ anchor, head: anchor + 3 });
      if (mode === "source") {
        expect(view.dom.querySelector(".tw-code-copy, .tw-code-emphasis")).toBeNull();
        expect(view.contentDOM.textContent).toContain("js{1,3-4}");
      } else {
        const button = copyButton(editor);
        expect(button.type).toBe("button");
        expect(button.tabIndex).toBe(0);
        expect(button.closest(".tw-codeblock-first")).not.toBeNull();
        expect(view.dom.querySelectorAll(".tw-codeblock-line")).toHaveLength(6);
        // A bare, short ASCII line would become CM's body line-height sample.
        expect(
          Array.from(view.dom.querySelectorAll(".tw-codeblock-text"), (span) => span.textContent),
        ).toEqual(["one", "two", "four"]);
        const lines = view.dom.querySelectorAll(".cm-line.tw-codeblock-line.tw-code-emphasis");
        expect(Array.from(lines, (line) => line.textContent)).toEqual(["one", "", "four"]);
      }
    }
  });

  it("leaves nested and special fences alone, including active tree blocks", () => {
    const doc = [
      "> ~~~js{1}",
      "> quoted",
      "> ~~~",
      "",
      "- ```js{1}",
      "  item",
      "  ```",
      "",
      "```tree",
      "- root",
      "```",
      "~~~math",
      "x^2",
      "~~~",
      "```mermaid",
      "graph TD",
      "```",
    ].join("\n");
    const editor = mount(doc, { plugins: [codeBlockPlugin(), treeBlockPlugin()] });
    expect(editor.view.dom.querySelector(".tw-tree-block")).not.toBeNull();
    editor.setMode("live");
    editor.view.dispatch({ selection: { anchor: doc.indexOf("root") } });
    expect(editor.view.dom.querySelector(".tw-code-copy, .tw-code-emphasis")).toBeNull();
  });

  it("does not inject info HTML and keeps invalid annotations as ordinary code", () => {
    const doc = "~~~<img src=x>{1}\nx\n~~~\n~~~js{1,3}\ny\n~~~";
    const editor = mount(doc);
    expect(editor.view.dom.querySelectorAll(".tw-code-copy")).toHaveLength(2);
    expect(editor.view.dom.querySelector("img[src], .tw-code-emphasis")).toBeNull();
    expect(editor.view.contentDOM.textContent).toContain("<img src=x>{1}");
    expect(editor.getValue()).toBe(doc);
  });

  it("keeps each button scoped to its own block after a preceding edit", () => {
    const write = clipboard();
    const editor = mount("~~~js{1}\nfirst\n~~~\n\n```ts{2}\nsecond\nthird\n```");
    const { view } = editor;
    view.dispatch({ changes: { from: 0, insert: "Intro\n\n" } });
    const buttons = view.dom.querySelectorAll<HTMLButtonElement>(".tw-code-copy");
    expect(buttons).toHaveLength(2);
    const second = buttons[1]!;
    second.focus();
    expect(document.activeElement).toBe(second);
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    second.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(false);
    // jsdom does not synthesize a button's native click from a keyboard event.
    second.click();
    buttons[0]!.click();
    expect(write.mock.calls).toEqual([["second\nthird"], ["first"]]);
    expect(
      Array.from(view.dom.querySelectorAll(".tw-code-emphasis"), (line) => line.textContent),
    ).toEqual(["first", "third"]);
  });

  it.each([
    ["```\n```", ""],
    ["~~~js", ""],
    ["~~~js\n", ""],
    ["~~~js\n  unclosed", "  unclosed"],
    ["~~~js\na\n\n", "a\n\n"],
    ["~~~\n\n\n~~~", "\n"],
    ["  ~~~~ts\n\n  a \n\tb\n~~~\n\n  ~~~~~  ", "\n  a \n\tb\n~~~\n"],
    ["````js\n  a\n```\n\n  b  \n````\nnext", "  a\n```\n\n  b  "],
  ])("copies only body text from %j", (doc, expected) => {
    const write = clipboard();
    const editor = mount(doc, { readOnly: true, initialMode: "live" });
    copyButton(editor).click();
    expect(write).toHaveBeenCalledExactlyOnceWith(expected);
    expect(editor.getValue()).toBe(doc);
  });

  it("copies the current body after edits without changing selection, history or Markdown", async () => {
    const write = clipboard();
    const onChange = vi.fn();
    const editor = mount(source, { onChange });
    const { view } = editor;
    const from = source.indexOf("one");
    view.dispatch({
      changes: { from, to: from + 3, insert: "ONE" },
      selection: { anchor: from + 2 },
    });
    const button = copyButton(editor);
    button.click();
    expect(write).toHaveBeenCalledExactlyOnceWith("ONE\ntwo\n\nfour");
    await vi.waitFor(() => expect(button.textContent).toBe("已复制"));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(view.state.selection.main.anchor).toBe(from + 2);
    editor.setMode("source");
    expect(undo(view)).toBe(true);
    expect(editor.getValue()).toBe(source);
    editor.setMode("live");
    expect(redo(view)).toBe(true);
    expect(editor.getValue()).toBe(source.replace("one", "ONE"));
  });

  it("resets only the affected copy result after a same-length edit without replacing buttons", async () => {
    vi.useFakeTimers();
    const write = clipboard();
    const doc = "~~~\none\n~~~\n\n~~~\ntwo\n~~~";
    const { view } = mount(doc);
    const buttons = () => Array.from(view.dom.querySelectorAll<HTMLButtonElement>(".tw-code-copy"));
    const [first, second] = buttons();
    first!.click();
    second!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(first!.textContent).toBe("已复制");
    expect(second!.textContent).toBe("已复制");
    const from = doc.indexOf("one");
    view.dispatch({ changes: { from, to: from + 3, insert: "ONE" } });
    expect(buttons()[0]).toBe(first);
    expect(buttons()[1]).toBe(second);
    expect(first!.textContent).toBe("复制代码");
    expect(second!.textContent).toBe("已复制");
    first!.click();
    expect(write.mock.calls).toEqual([["one"], ["two"], ["ONE"]]);
  });

  it("ignores an old clipboard result after editing the body and copying again", async () => {
    vi.useFakeTimers();
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const write = clipboard()
      .mockReturnValueOnce(pending)
      .mockRejectedValueOnce(new Error("denied"));
    const editor = mount(source);
    const button = copyButton(editor);
    button.click();
    expect(button.getAttribute("aria-busy")).toBe("true");
    const from = source.indexOf("one");
    editor.view.dispatch({ changes: { from, to: from + 3, insert: "ONE" } });
    expect(copyButton(editor)).toBe(button);
    expect(button.hasAttribute("aria-busy")).toBe(false);
    button.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(button.textContent).toBe("复制失败");
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(button.textContent).toBe("复制失败");
    expect(write.mock.calls).toEqual([["one\ntwo\n\nfour"], ["ONE\ntwo\n\nfour"]]);
  });

  it("reports rejected writes, resets feedback, and cancels the timer on removal", async () => {
    vi.useFakeTimers();
    clipboard().mockRejectedValue(new Error("denied"));
    const editor = mount(source);
    const button = copyButton(editor);
    button.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(button.textContent).toBe("复制失败");
    await vi.advanceTimersByTimeAsync(2000);
    expect(button.textContent).toBe("复制代码");
    button.click();
    await vi.advanceTimersByTimeAsync(0);
    editor.setMode("source");
    await vi.advanceTimersByTimeAsync(2000);
    expect(button.textContent).toBe("复制失败");
    expect(editor.getValue()).toBe(source);
  });

  it("does not schedule feedback when clipboard access resolves after unmount", async () => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    clipboard().mockReturnValue(pending);
    const editor = mount(source);
    const button = copyButton(editor);
    button.click();
    editor.setMode("source");
    finish();
    await pending;
    await Promise.resolve();
    expect(button.textContent).toBe("复制代码");
  });

  it("returns false if the clipboard is absent or its getter throws", async () => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    await expect(copyCodeText("test")).resolves.toBe(false);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      get() {
        throw new Error("blocked");
      },
    });
    await expect(copyCodeText("test")).resolves.toBe(false);
  });
});

describe("annotated fence interactions", () => {
  it.each(["", " ", " \t "])(
    "keeps the exact separator %j across language changes, modes and history",
    async (gap) => {
      const info = "ts" + gap + "{1,3-5}";
      const body =
        'const message: string = "hi"\n// second\n\n  return message\n' + "x".repeat(6000);
      const source = "  ~~~~  " + info + "  \n" + body + "\n~~~~";
      await LanguageDescription.matchLanguageName(languages, "ts")!.load();
      const editor = mount(source);
      const { view } = editor;
      expect(forceParsing(view, source.length)).toBe(true);
      const anchor = source.indexOf("return") + 5;
      const head = source.indexOf("message");
      view.dispatch({ selection: { anchor, head } });
      const before = view.state.selection;
      expect(view.dom.querySelector(".tw-code-emphasis .tw-code-keyword")?.textContent).toBe(
        "const",
      );
      expect(view.dom.querySelector(".tw-code-emphasis .tw-code-string")?.textContent).toBe('"hi"');
      expect(view.dom.querySelector(".tw-code-comment")?.textContent).toBe("// second");
      const lines = view.dom.querySelectorAll(".tw-code-emphasis");
      expect(Array.from(lines, (line) => line.textContent)).toEqual([
        body.split("\n")[0],
        "",
        "  return message",
        "x".repeat(6000),
      ]);
      expect(getCodeBlockLanguage(view)).toBe("ts");
      expect(setCodeBlockLanguage(view, "")).toBe(false);
      expect(setCodeBlockLanguage(view, "typescript")).toBe(true);
      const after = view.state.selection;
      expect(after.main).toMatchObject({ anchor: anchor + 8, head: head + 8 });
      for (const mode of ["source", "live", "pure"] as const) {
        editor.setMode(mode);
        expect(undo(view)).toBe(true);
        expect(editor.getValue()).toBe(source);
        expect(view.state.selection.eq(before)).toBe(true);
        expect(redo(view)).toBe(true);
        expect(editor.getValue()).toBe(source.replace("ts", "typescript"));
        expect(view.state.selection.eq(after)).toBe(true);
      }
    },
  );

  it("anchors copy before the opening marker, leaves the typing end free, and respects composition and native touch", () => {
    const write = clipboard();
    const source = "~~~ts {1}\n  abc\n~~~";
    const editor = mount(source, { initialMode: "live" });
    const { view } = editor;
    const anchor = source.indexOf("\n");
    view.dispatch({ selection: { anchor } });
    const button = copyButton(editor);
    expect(view.posAtDOM(button)).toBe(0);
    expect(button.closest(".cm-line")?.textContent?.endsWith("ts {1}")).toBe(true);
    for (const type of ["pointerdown", "pointermove", "pointercancel"]) {
      const event = new PointerEvent(type, {
        pointerType: "touch",
        bubbles: true,
        cancelable: true,
      });
      button.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    }
    expect(write).not.toHaveBeenCalled();
    view.contentDOM.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    expect(view.compositionStarted).toBe(true);
    expect(setCodeBlockLanguage(view, "js")).toBe(false);
    button.click();
    expect(write).not.toHaveBeenCalled();
    view.contentDOM.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    button.click();
    expect(write).toHaveBeenCalledExactlyOnceWith("  abc");
    expect(view.state.selection.main.head).toBe(anchor);
    expect(undoDepth(view.state)).toBe(0);
    view.dispatch({ ...view.state.replaceSelection(" "), userEvent: "input.type" });
    expect(editor.getValue()).toBe(source.replace("{1}", "{1} "));
    expect(view.state.selection.main.head).toBe(anchor + 1);
    expect(undo(view)).toBe(true);
    expect(editor.getValue()).toBe(source);
  });

  it("updates copy feedback in place on locale changes without editing Markdown", async () => {
    vi.useFakeTimers();
    clipboard();
    const source = "~~~ts\nx\n~~~";
    const editor = mount(source);
    const button = copyButton(editor);
    try {
      setLocale("en", { 复制代码: "Copy", 已复制: "Copied" });
      expect(button.textContent).toBe("Copy");
      button.click();
      await vi.advanceTimersByTimeAsync(0);
      expect(button.textContent).toBe("Copied");
      setLocale("zh-CN");
      expect(button.textContent).toBe("已复制");
      expect(editor.getValue()).toBe(source);
      expect(undoDepth(editor.view.state)).toBe(0);
    } finally {
      setLocale("zh-CN");
    }
  });

  it("suppresses language loading when vetoed without removing copy or line emphasis", () => {
    const desc = LanguageDescription.matchLanguageName(languages, "python")!;
    const load = vi.spyOn(desc, "load");
    const source = "~~~python {1}\nprint(123)\n~~~";
    const editor = mount(source, {
      plugins: [codeBlockPlugin(), { name: "offline", allowCodeHighlight: false }],
    });
    expect(forceParsing(editor.view, source.length)).toBe(true);
    expect(load).not.toHaveBeenCalled();
    expect(editor.view.dom.querySelector(".tw-code-keyword")).toBeNull();
    expect(editor.view.dom.querySelector(".tw-code-emphasis")?.textContent).toBe("print(123)");
    expect(copyButton(editor).tabIndex).toBe(0);
  });

  it("bounds read-only work and falls back on aborted, failed and unsupported loads", async () => {
    const desc = LanguageDescription.matchLanguageName(languages, "python")!;
    const load = vi.spyOn(desc, "load");
    for (const info of [
      "",
      "math {1}",
      "mermaid{1}",
      "tree",
      "python{0}",
      "python" + " ".repeat(4096) + "{1}",
    ]) {
      expect(await highlightCodeBlock("foo", info)).toBeNull();
    }
    expect(await highlightCodeBlock("a".repeat(100001), "python")).toBeNull();
    expect(await highlightCodeBlock("print(1)", "python", AbortSignal.abort())).toBeNull();
    expect(load).not.toHaveBeenCalled();
    load.mockRejectedValueOnce(new Error("offline"));
    expect(await highlightCodeBlock("print(1)", "python")).toBeNull();
    expect(load).toHaveBeenCalledTimes(1);
    expect(await highlightCodeBlock("let x = 1;\n".repeat(6000), "ts")).toBeNull();
  });
});
