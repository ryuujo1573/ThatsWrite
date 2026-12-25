import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { mount } from "./test-dom.js";
import {
  cjkEmphasisPlugin,
  DEFAULT_HINT_STORAGE_KEY,
  DEFAULT_MODE_STORAGE_KEY,
  highlightPlugin,
  recommendedPlugins,
  ThatsWriteEditor,
  ThatsWriteView,
  treeBlockPlugin,
} from "../index.js";

describe("ThatsWriteEditor", () => {
  it("navigates formatting controls with arrows and lets Tab leave the toolbar", () => {
    const { container } = mount(<ThatsWriteEditor defaultValue="正文" />);
    const bold = container.querySelector<HTMLButtonElement>('button[aria-label="粗体"]')!;
    const italic = container.querySelector<HTMLButtonElement>('button[aria-label="斜体"]')!;
    const buttons = container.querySelectorAll(".tw-mode-btn");
    const press = (key: string) => {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      act(() => {
        document.activeElement!.dispatchEvent(event);
      });
      return event.defaultPrevented;
    };
    act(() => bold.focus());
    expect(press("ArrowRight")).toBe(true);
    expect(document.activeElement).toBe(italic);
    expect(press("ArrowLeft")).toBe(true);
    expect(document.activeElement).toBe(bold);
    expect(press("Tab")).toBe(false);
    expect(document.activeElement).toBe(buttons[buttons.length - 1]);
  });

  it("reconfigures the same CodeMirror DOM when changing plugins without replacing uncontrolled edits", () => {
    const onChange = vi.fn();
    const editor = (enabled: boolean) => (
      <ThatsWriteEditor
        defaultValue="- [ ] ==test=="
        onChange={onChange}
        plugins={enabled ? [highlightPlugin()] : []}
      />
    );
    const { container, rerender } = mount(editor(false));
    const original = container.querySelector(".cm-content");
    act(() => container.querySelector<HTMLInputElement>(".tw-task-checkbox")!.click());
    expect(onChange).toHaveBeenLastCalledWith("- [x] ==test==");
    rerender(editor(true));
    expect(container.querySelector(".cm-content")).toBe(original);
    expect(container.querySelector(".tw-highlight")?.textContent).toBe("test");
    rerender(editor(false));
    expect(container.querySelector(".cm-content")).toBe(original);
    expect(container.querySelector<HTMLInputElement>(".tw-task-checkbox")!.checked).toBe(true);
    expect(original?.textContent).toContain("==test==");
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("defaults to pure mode and synchronizes mode across instances via storage + custom event", () => {
    const key = "thatswrite:test-sync-mode";
    const { container } = mount(
      <div>
        <div data-testid="editor-a">
          <ThatsWriteEditor defaultValue="# 文档 A" storageKey={key} />
        </div>
        <div data-testid="editor-b">
          <ThatsWriteEditor defaultValue="# 文档 B" storageKey={key} />
        </div>
      </div>,
    );

    const editorA = container.querySelector('[data-testid="editor-a"] .tw-editor')!;
    const editorB = container.querySelector('[data-testid="editor-b"] .tw-editor')!;

    expect(editorA.getAttribute("data-mode")).toBe("pure");
    expect(editorB.getAttribute("data-mode")).toBe("pure");

    // Click "实时预览" in Editor A
    const liveBtnA = editorA.querySelector<HTMLButtonElement>('button[data-mode="live"]')!;
    act(() => {
      liveBtnA.click();
    });

    expect(editorA.getAttribute("data-mode")).toBe("live");
    expect(editorB.getAttribute("data-mode")).toBe("live");
    expect(window.localStorage.getItem(key)).toBe("live");

    // Simulate cross-tab storage event switching to "source"
    act(() => {
      window.localStorage.setItem(key, "source");
      window.dispatchEvent(
        new StorageEvent("storage", {
          key,
          newValue: "source",
        }),
      );
    });

    expect(editorA.getAttribute("data-mode")).toBe("source");
    expect(editorB.getAttribute("data-mode")).toBe("source");
  });

  it("shows single-line first-focus mode hint and remembers dismissal in localStorage", () => {
    const hintKey = "thatswrite:test-hint-dismissed";
    const { container } = mount(<ThatsWriteEditor defaultValue="正文" hintStorageKey={hintKey} />);

    expect(container.querySelector(".tw-mode-hint")).toBeNull();

    // Trigger focus on the CodeMirror content element
    const cmContent = container.querySelector<HTMLElement>(".cm-content")!;
    act(() => {
      cmContent.dispatchEvent(new FocusEvent("focus", { bubbles: true }));
    });

    const hintBar = container.querySelector(".tw-mode-hint");
    expect(hintBar).not.toBeNull();
    expect(hintBar?.textContent).toContain("可在此切换编辑模式：纯编辑 / 实时预览 / 源代码");

    const dismissBtn = container.querySelector<HTMLButtonElement>(".tw-mode-hint-dismiss")!;
    expect(dismissBtn.textContent).toBe("知道了");
    act(() => {
      dismissBtn.click();
    });

    expect(container.querySelector(".tw-mode-hint")).toBeNull();
    expect(window.localStorage.getItem(hintKey)).toBe("1");
  });

  it("hides HighlightPopover in pure GFM mode (no plugins) and shows it when highlightPlugin is enabled", () => {
    const onChange = vi.fn();
    const { container, rerender } = mount(
      <ThatsWriteEditor defaultValue="需要高亮" onChange={onChange} />,
    );

    // Pure GFM default: no highlighter trigger in toolbar
    expect(container.querySelector('button[aria-label="荧光笔高亮"]')).toBeNull();

    // Enable highlightPlugin dynamically
    rerender(
      <ThatsWriteEditor
        defaultValue="需要高亮"
        plugins={[highlightPlugin()]}
        onChange={onChange}
      />,
    );

    const hlTrigger = container.querySelector<HTMLButtonElement>(
      'button[aria-label="荧光笔高亮"]',
    )!;
    expect(hlTrigger).not.toBeNull();
    act(() => {
      hlTrigger.click();
    });

    // React Aria Popover portals to document.body
    const swatches = document.body.querySelectorAll<HTMLButtonElement>(".tw-hl-swatch-btn");
    expect(swatches.length).toBe(7);

    const pinkBtn = document.body.querySelector<HTMLButtonElement>(
      'button[aria-label="粉色高亮"]',
    )!;
    expect(pinkBtn).not.toBeNull();
    act(() => {
      pinkBtn.click();
    });

    // Popover should close after picking a color
    expect(document.body.querySelectorAll(".tw-hl-swatch-btn").length).toBe(0);
    expect(onChange).toHaveBeenCalled();
  });

  it("validates link URL protocol in React Aria LinkImagePopover and rejects javascript:", () => {
    const onChange = vi.fn();
    const { container } = mount(<ThatsWriteEditor defaultValue="内容" onChange={onChange} />);

    const linkTrigger = container.querySelector<HTMLButtonElement>(
      'button[aria-label="插入链接"]',
    )!;
    act(() => {
      linkTrigger.click();
    });

    const urlInput = document.body.querySelector<HTMLInputElement>('input[type="url"]')!;
    const submitBtn = document.body.querySelector<HTMLButtonElement>(".tw-btn-primary")!;
    expect(urlInput).not.toBeNull();

    // Enter unsafe javascript: URL
    act(() => {
      const nativeSetter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set;
      nativeSetter?.call(urlInput, "javascript:alert(1)");
      urlInput.dispatchEvent(new Event("input", { bubbles: true }));
    });

    act(() => {
      submitBtn.click();
    });

    const alert = document.body.querySelector('[role="alert"]');
    expect(alert).not.toBeNull();
    expect(onChange).not.toHaveBeenCalled();

    // Now enter a safe https:// URL
    act(() => {
      const nativeSetter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set;
      nativeSetter?.call(urlInput, "https://example.com");
      urlInput.dispatchEvent(new Event("input", { bubbles: true }));
    });

    act(() => {
      submitBtn.click();
    });

    expect(onChange).toHaveBeenCalled();
    const lastValue = onChange.mock.calls.at(-1)?.[0] as string;
    expect(lastValue).toContain("https://example.com");
  });

  it("disables formatting controls in readOnly mode while keeping ModeSwitcher usable", () => {
    const { container } = mount(<ThatsWriteEditor defaultValue="# 只读内容" readOnly />);

    const boldBtn = container.querySelector<HTMLButtonElement>('button[aria-label="粗体"]')!;
    const sourceBtn = container.querySelector<HTMLButtonElement>('button[data-mode="source"]')!;

    expect(boldBtn.disabled).toBe(true);
    expect(sourceBtn.disabled).toBe(false);

    act(() => {
      sourceBtn.click();
    });
    expect(container.querySelector(".tw-editor")?.getAttribute("data-mode")).toBe("source");
    expect(window.localStorage.getItem(DEFAULT_MODE_STORAGE_KEY)).toBe("source");
    expect(DEFAULT_HINT_STORAGE_KEY).toBe("thatswrite:mode-hint-dismissed");
  });
});

describe("ThatsWriteView", () => {
  it("renders strict GFM when plugins are omitted (leaves ==text== and CJK punctuation emphasis literal)", () => {
    const md = "默认 ==黄色重点== 和 ==粉色重点=={.pink}，中文**“加粗”**示例";
    const { container } = mount(<ThatsWriteView value={md} />);

    expect(container.querySelectorAll("mark.tw-highlight").length).toBe(0);
    expect(container.textContent).toContain("==黄色重点==");
    expect(container.textContent).toContain("==粉色重点=={.pink}");
    expect(container.querySelector("strong")).toBeNull();
  });

  it("renders 7-color highlights and preserves unknown highlight attributes when highlightPlugin is enabled", () => {
    const md = "默认 ==黄色重点== 和 ==粉色重点=={.pink} 以及 ==非法属性=={.custom}";
    const { container } = mount(<ThatsWriteView value={md} plugins={[highlightPlugin()]} />);

    const marks = container.querySelectorAll("mark.tw-highlight");
    expect(marks.length).toBe(3);
    expect(marks[0]?.classList.contains("tw-highlight-yellow")).toBe(true);
    expect(marks[0]?.textContent).toBe("黄色重点");
    expect(marks[1]?.classList.contains("tw-highlight-pink")).toBe(true);
    expect(marks[1]?.textContent).toBe("粉色重点");
    expect(marks[2]?.classList.contains("tw-highlight-yellow")).toBe(true);
    expect(marks[2]?.textContent).toBe("非法属性");
    expect(container.textContent).toContain("{.custom}");
  });

  it("supports CJK punctuation-adjacent emphasis when cjkEmphasisPlugin is enabled", () => {
    const md = "中文**“加粗”**示例与中文*“斜体”*示例";
    const { container } = mount(<ThatsWriteView value={md} plugins={[cjkEmphasisPlugin()]} />);

    const strong = container.querySelector("strong");
    const em = container.querySelector("em");
    expect(strong?.textContent).toBe("“加粗”");
    expect(em?.textContent).toBe("“斜体”");
  });

  it("never executes raw HTML and blocks unsafe link/image protocols", () => {
    const md = [
      "<script>window.__xss = true;</script>",
      "[安全链接](https://example.com) [危险链接](javascript:alert(1))",
      "![危险图片](javascript:alert(1))",
    ].join("\n\n");

    const { container } = mount(<ThatsWriteView value={md} plugins={recommendedPlugins} />);

    expect(container.querySelector("script")).toBeNull();
    expect(container.textContent).toContain("<script>window.__xss = true;</script>");

    const links = container.querySelectorAll("a");
    expect(links.length).toBe(1);
    expect(links[0]?.getAttribute("href")).toBe("https://example.com");

    expect(container.querySelector(".tw-view-unsafe-link")?.textContent).toBe("危险链接");
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector(".tw-image-fallback")).not.toBeNull();
  });

  it("renders standalone images as <figure> without wrapping in <p>, and inline images without <figure> inside <p>", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const md = [
      "![独立图片](https://example.com/standalone.png)",
      "行内插图 ![行内](https://example.com/inline.png) 说明",
    ].join("\n\n");

    const { container } = mount(<ThatsWriteView value={md} />);

    // Standalone image renders as top-level <figure>, never inside <p>
    expect(container.querySelector("p figure")).toBeNull();
    expect(container.querySelector("figure > img")?.getAttribute("src")).toBe(
      "https://example.com/standalone.png",
    );
    expect(container.querySelector("figure > figcaption")?.textContent).toBe("独立图片");

    // Inline image inside <p> uses phrasing <span>, not <figure>
    expect(container.querySelector("p .tw-image-card img")?.getAttribute("src")).toBe(
      "https://example.com/inline.png",
    );
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("renders ```tree as standard GFM code block without treeBlockPlugin and as table tree with treeBlockPlugin", () => {
    const md = [
      "```tree",
      "viking://resources/",
      "  - INDEX.md\t# L0: 索引规则",
      "  - architecture/\t# L1: 整体架构",
      "  - - dome\t# L2: 平台细节",
      "```",
      "",
      "```tree",
      "deploy:",
      "  domain: thatswrite.zako.tv # 生产域名",
      "  assets: ./dist",
      "```",
    ].join("\n");

    // Without plugin: strict GFM <pre data-lang="tree">
    const { container, rerender } = mount(<ThatsWriteView value={md} />);
    expect(container.querySelector(".tw-tree-block")).toBeNull();
    expect(container.querySelectorAll('pre[data-lang="tree"]').length).toBe(2);

    // With treeBlockPlugin: renders table-shaped trees with aligned comments and YAML pairs
    rerender(<ThatsWriteView value={md} plugins={[treeBlockPlugin()]} />);
    const treeBlocks = container.querySelectorAll(".tw-tree-block");
    expect(treeBlocks.length).toBe(2);

    // First tree: viking://resources/ with aligned comments
    const firstRows = treeBlocks[0]!.querySelectorAll(".tw-tree-row");
    expect(firstRows.length).toBe(4);
    expect(treeBlocks[0]!.textContent).toContain("viking://resources/");
    expect(treeBlocks[0]!.textContent).toContain("L0: 索引规则");
    expect(treeBlocks[0]!.textContent).toContain("L2: 平台细节");
    expect(treeBlocks[0]!.querySelectorAll(".tw-tree-cell-comment").length).toBe(4);

    // Second tree: YAML key: value pair
    const pairRow = treeBlocks[1]!.querySelector(".tw-tree-kind-pair");
    expect(pairRow).not.toBeNull();
    expect(pairRow?.querySelector(".tw-tree-label")?.textContent).toBe("domain");
    expect(pairRow?.querySelector(".tw-tree-value")?.textContent).toBe("thatswrite.zako.tv");
    expect(pairRow?.querySelector(".tw-tree-cell-comment")?.textContent).toBe("生产域名");
  });
});
