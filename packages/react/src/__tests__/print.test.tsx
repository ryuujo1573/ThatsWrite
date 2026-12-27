import * as core from "@thatswrite/core";
import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { PrintButton, printPlugin } from "../print/index.js";
import { papers, printDocument, sheet, type PageSettings } from "../print/print-document.js";
import { mount } from "./test-dom.js";

const settings = { paper: "A4", margin: 16, landscape: false } as const;
const plugins = [printPlugin()];
const source = { title: "速记.md", markdown: "# 本次速记", plugins };

function frame() {
  const iframe = document.querySelector("iframe")!;
  const doc = iframe.contentDocument!;
  const win = iframe.contentWindow!;
  const close = () => win.dispatchEvent(new Event("afterprint"));
  const print = vi.fn(() => {
    close();
  });
  win.print = print;
  return { doc, win, close, print };
}

function click(selector: string) {
  document.querySelector<HTMLButtonElement>(selector)!.click();
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  core.setLocale("zh-CN");
});

it("is opt-in, with controlled menu access and reactive translations", () => {
  expect(printPlugin()).toEqual({ name: "print" });
  expect(core.hasPlugin(core.recommendedPlugins, "print")).toBe(false);
  const change = vi.fn();
  const button = (open: boolean) => <PrintButton {...source} isOpen={open} onOpenChange={change} />;
  const app = mount(button(false));
  act(() => click(".tw-print-trigger"));
  expect(change).toHaveBeenCalledWith(true);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  app.rerender(button(true));
  act(() => core.setLocale("en", { 打印设置: "Page setup", 横向: "Landscape" }));
  expect(document.querySelector('[role="dialog"]')?.getAttribute("aria-label")).toBe("Page setup");
  expect(document.querySelector(".tw-print-direction")?.textContent).toContain("Landscape");
  act(() => click(".tw-print-dialog footer button"));
  expect(change).toHaveBeenLastCalledWith(false);
  expect(document.querySelector("iframe")).toBeNull();
});

it("uses physical dimensions for every paper, including fractional inches", () => {
  for (const paper of Object.keys(papers) as PageSettings["paper"][]) {
    const [short, long] = papers[paper];
    expect(sheet({ ...settings, paper, landscape: true })).toEqual({
      width: long,
      height: short,
      innerWidth: long - 32,
      innerHeight: short - 32,
    });
  }
  expect(sheet({ ...settings, paper: "Legal" }).height).toBe(355.6);
});

it("prints just the complete active source, applies paper choices and supports a second print", async () => {
  const host = mount(
    <>
      <aside>工作台</aside>
      <PrintButton {...source} />
    </>,
  );
  act(() => click(".tw-print-trigger"));
  const [paper, margin] = document.querySelectorAll("select");
  act(() => {
    paper!.value = "Letter";
    paper!.dispatchEvent(new Event("change", { bubbles: true }));
  });
  act(() => click(".tw-print-direction button:last-child"));
  act(() => {
    margin!.value = "8";
    margin!.dispatchEvent(new Event("change", { bubbles: true }));
  });
  for (let i = 0; i < 2; i++) {
    if (i) {
      host.rerender(
        <>
          <aside>工作台</aside>
          <PrintButton {...source} markdown={"正文\n\n".repeat(300) + "结尾"} />
        </>,
      );
      act(() => click(".tw-print-trigger"));
    }
    await act(async () => {
      click(".tw-print-submit");
      click(".tw-print-submit");
      const { print, doc } = frame();
      print.mockImplementationOnce(() => {
        expect(doc.title).toBe("速记.md");
        expect(doc.head.textContent).toContain("@page { size: 279.4mm 215.9mm; margin: 8mm; }");
        expect(doc.body.querySelector("aside, button, .tw-print-dialog")).toBeNull();
        expect(doc.body.textContent).toBe(i ? "正文".repeat(300) + "结尾" : "本次速记");
        doc.defaultView!.dispatchEvent(new Event("afterprint"));
      });
      await vi.waitFor(() => expect(print).toHaveBeenCalledTimes(1));
    });
    expect(document.querySelector("iframe, .tw-print-dialog, article")).toBeNull();
  }
});

it("preserves local image vetoes, task values, literal HTML, long code, headings and wide table groups", async () => {
  const allowImagePreview = vi.fn(() => false);
  const markdown = [
    "# عنوان",
    "- [x] 已完成\n- [ ] 待办",
    "![secret](https://example.org/private.png)",
    "~~~js\n" + "a".repeat(800) + "\n~~~",
    "<script>alert(1)</script>",
    "id|a|b|c|d|e|f\n--|--|--|--|--|--|--\nrow|1|2|3|4|5|6",
  ].join("\n\n");
  const controller = new AbortController();
  let printed = "";
  await act(async () => {
    const done = printDocument(
      {
        title: "<script>test</script>",
        markdown,
        plugins: [
          ...plugins,
          core.taskListPlugin(),
          core.writingStatsPlugin(),
          core.outlinePlugin(),
          core.codeBlockPlugin(),
          { name: "local", allowImagePreview },
        ],
      },
      { paper: "A5", landscape: false, margin: 24 },
      "rtl",
      controller.signal,
    );
    const { doc, print, close } = frame();
    print.mockImplementation(() => {
      expect(doc.documentElement.dir).toBe("rtl");
      expect(doc.documentElement.dataset.theme).toBe("light");
      expect(doc.querySelector("button,input,script,img,.tw-writing-stats")).toBeNull();
      expect(doc.querySelector("h1")?.textContent).toBe("عنوان");
      expect(doc.querySelector("pre")?.textContent).toBe("a".repeat(800));
      expect(Array.from(doc.querySelectorAll("tbody tr"), (row) => row.textContent)).toEqual([
        "row123",
        "row456",
      ]);
      printed = doc.body.textContent!;
      close();
    });
    await done;
    expect(print).toHaveBeenCalledOnce();
  });
  expect(printed).toContain("☑已完成☐待办");
  expect(printed).toContain("![secret](https://example.org/private.png)");
  expect(printed).toContain("<script>alert(1)</script>");
  expect(allowImagePreview).toHaveBeenCalledWith("https://example.org/private.png");
});

it("awaits the last diagram, real MathML, eager image decoding and frame fonts before printing", async () => {
  let complete!: () => void;
  const cleanup = vi.fn();
  vi.spyOn(core, "mountMermaidBlock").mockImplementation((container) => {
    complete = () => {
      const img = document.createElement("img");
      img.className = "tw-mermaid-image";
      container.replaceChildren(img);
    };
    return cleanup;
  });
  await act(async () => {
    const done = printDocument(
      {
        ...source,
        markdown:
          "![photo](data:image/png;base64,YQ==)\n\n~~~math\nx^2\n~~~\n\n" +
          "段落\n\n".repeat(200) +
          "~~~mermaid\ngraph LR; A-->B\n~~~",
        plugins: [core.mathBlockPlugin(), core.mermaidBlockPlugin()],
      },
      settings,
      "ltr",
      new AbortController().signal,
    );
    const { doc, print, close } = frame();
    let fontsReady!: () => void;
    Object.defineProperty(doc, "fonts", {
      value: {
        ready: new Promise<void>((resolve) => {
          fontsReady = resolve;
        }),
      },
    });
    const proto = Object.getPrototypeOf(doc.createElement("img"));
    const decode = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(proto, "decode", { value: decode, configurable: true });
    Object.defineProperty(proto, "naturalWidth", { get: () => 200, configurable: true });
    await vi.dynamicImportSettled();
    expect(document.querySelector(".tw-math-content math")).toBeTruthy();
    expect(document.querySelector<HTMLElement>(".tw-mermaid-content")!.style.position).toBe(
      "fixed",
    );
    expect(print).not.toHaveBeenCalled();
    complete();
    await vi.waitFor(() => expect(decode).toHaveBeenCalledTimes(2));
    expect(cleanup).toHaveBeenCalledOnce();
    expect(doc.querySelector("math")).toBeTruthy();
    expect(doc.querySelector(".tw-mermaid-image")).toBeTruthy();
    expect(doc.querySelector("img")?.loading).toBe("eager");
    expect(print).not.toHaveBeenCalled();
    print.mockImplementation(() => {
      close();
    });
    fontsReady();
    await done;
    expect(print).toHaveBeenCalledOnce();
  });
});

it("aborts pending preparation on dismissal, document changes and plugin unmount", async () => {
  const cleanup = vi.fn();
  vi.spyOn(core, "mountMathBlock").mockReturnValue(cleanup);
  const props = { ...source, markdown: "~~~math\nx\n~~~", plugins: [core.mathBlockPlugin()] };
  for (const reason of ["dismiss", "switch", "unmount"]) {
    const app = mount(<PrintButton {...props} />);
    act(() => click(".tw-print-trigger"));
    act(() => click(".tw-print-submit"));
    const { print } = frame();
    if (reason === "dismiss") act(() => click(".tw-print-dialog footer button"));
    if (reason === "switch") app.rerender(<PrintButton {...source} />);
    if (reason === "unmount") app.unmount();
    await act(async () => {});
    expect(document.querySelector("iframe,article")).toBeNull();
    expect(print).not.toHaveBeenCalled();
    app.unmount();
  }
  expect(cleanup).toHaveBeenCalledTimes(3);
});

it("cleans up and allows retry when the browser rejects printing", async () => {
  mount(<PrintButton {...source} />);
  act(() => click(".tw-print-trigger"));
  await act(async () => {
    click(".tw-print-submit");
    frame().print.mockImplementation(() => {
      throw new Error("blocked");
    });
  });
  expect(document.querySelector("iframe")).toBeNull();
  expect(document.querySelector('[role="alert"]')).toBeTruthy();
  expect(document.querySelector<HTMLButtonElement>(".tw-print-submit")?.disabled).toBe(false);
  await act(async () => {
    click(".tw-print-submit");
    frame();
  });
  expect(document.querySelector("iframe, .tw-print-dialog")).toBeNull();
});

it("preserves selection, document, mode and repeated undo/redo across read-only printing", async () => {
  const editor = core.createThatsWriteEditor({
    parent: document.body,
    initialValue: "abc",
    plugins,
  });
  try {
    const { view } = editor;
    view.dispatch({ changes: { from: 3, insert: "d" }, selection: { anchor: 3, head: 1 } });
    editor.setReadOnly(true);
    mount(<PrintButton {...source} markdown={editor.getValue()} />);
    for (const mode of core.EDITOR_MODES) {
      editor.setMode(mode);
      const state = view.state;
      act(() => click(".tw-print-trigger"));
      await act(async () => {
        click(".tw-print-submit");
        frame();
      });
      expect(document.querySelector("iframe, .tw-print-dialog")).toBeNull();
      expect(view.state).toBe(state);
      expect(view.state.selection.main).toMatchObject({ anchor: 3, head: 1 });
      expect(editor.getMode()).toBe(mode);
      expect(editor.getValue()).toBe("abcd");
    }
    editor.setReadOnly(false);
    for (const key of ["z", "y", "z", "y"]) {
      view.contentDOM.dispatchEvent(
        new KeyboardEvent("keydown", { key, ctrlKey: true, bubbles: true, cancelable: true }),
      );
      expect(editor.getValue()).toBe(key === "y" ? "abcd" : "abc");
    }
  } finally {
    editor.destroy();
  }
});

it("keeps broken image captions once and bounds missing afterprint events", async () => {
  vi.useFakeTimers();
  await act(async () => {
    const done = printDocument(
      { ...source, markdown: "![独立图片](./bad.png)\n\n正文 ![行内图片](./missing.png)" },
      settings,
      "ltr",
      new AbortController().signal,
    );
    const { doc, print } = frame();
    print.mockImplementation(() => {});
    Object.defineProperty(Object.getPrototypeOf(doc.createElement("img")), "decode", {
      value: vi.fn().mockRejectedValue(new Error("invalid image")),
      configurable: true,
    });
    await vi.advanceTimersByTimeAsync(1);
    expect(print).toHaveBeenCalledOnce();
    expect(doc.body.textContent).toBe("独立图片正文 行内图片");
    expect(doc.querySelector("img")).toBeNull();
    expect(document.querySelector("iframe")).toBeTruthy();
    await vi.advanceTimersByTimeAsync(120_000);
    await done;
    expect(document.querySelector("iframe")).toBeNull();
  });
});
