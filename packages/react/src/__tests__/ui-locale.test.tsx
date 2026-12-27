import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import {
  calloutPlugin,
  LOCALES,
  mermaidBlockPlugin,
  outlinePlugin,
  setLocale,
  taskListPlugin,
  type Locale,
} from "@thatswrite/core";
import { ThatsWriteEditor, ThatsWriteView } from "../index.js";
import { mount } from "./test-dom.js";

afterEach(() => act(() => setLocale("zh-CN")));

function click(selector: string) {
  act(() => document.querySelector<HTMLElement>(selector)!.click());
}

it("refreshes mounted controls and memoized read-only content for every supported locale", () => {
  const value = "> [!NOTE]\n> 说明\n\n- [x] 文稿\n\n[missing](#gone)";
  const plugins = [calloutPlugin(), taskListPlugin(), outlinePlugin()];
  const onChange = vi.fn();
  const { container } = mount(
    <>
      <ThatsWriteEditor defaultValue={value} plugins={plugins} onChange={onChange} />
      <ThatsWriteView value={value} plugins={plugins} />
    </>,
  );
  const content = container.querySelector(".cm-content");
  const article = container.querySelector("article")!;
  for (const locale of Object.keys(LOCALES) as Locale[]) {
    act(() =>
      setLocale(locale, {
        说明: locale + " Note",
        纯编辑: locale,
        "粗体 (⌘/Ctrl + B)": locale + " bold",
        "任务 {done}/{total}": "{done} of {total} " + locale,
        "未找到章节 {url}": locale + " {url}",
        已完成任务: locale + " checked",
        "只读 Markdown 预览": locale + " preview",
      }),
    );
    expect(container.querySelector(".cm-content")).toBe(content);
    expect(container.querySelector(".tw-mode-btn")?.getAttribute("aria-label")).toBe(locale);
    expect(container.querySelector('[aria-label="粗体"]')?.getAttribute("title")).toBe(
      locale + " bold",
    );
    expect(article.getAttribute("aria-label")).toBe(locale + " preview");
    expect(article.querySelector("input")?.getAttribute("aria-label")).toBe(locale + " checked");
    expect(article.querySelector(".tw-missing-anchor")?.getAttribute("title")).toBe(
      locale + " #gone",
    );
    expect(article.querySelector(".tw-writing-stats")?.textContent).toBe("1 of 1 " + locale);
    expect(article.querySelector(".tw-callout-title")?.textContent).toBe(locale + " Note");
    expect(article.querySelector(".tw-callout")?.textContent).toContain("说明");
  }
  expect(onChange).not.toHaveBeenCalled();
});

it("retranslates an open form and validation error without losing input or focus", () => {
  mount(<ThatsWriteEditor />);
  click('button[aria-label="插入链接"]');
  const dialog = document.querySelector(".tw-popover-dialog")!;
  const input = dialog.querySelector<HTMLInputElement>("input[type=text]")!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "文稿");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  click('.tw-popover-dialog button[type="submit"]');
  const focused = document.activeElement;
  expect(dialog.querySelector('[role="alert"]')?.textContent).toBe("请输入链接地址");
  act(() =>
    setLocale("en", {
      请输入链接地址: "URL required",
      插入链接: "Insert link",
      "留空则使用选中文字或 URL": "Optional text",
    }),
  );
  expect(dialog.getAttribute("aria-label")).toBe("Insert link");
  expect(dialog.querySelector('[role="alert"]')?.textContent).toBe("URL required");
  expect(input.placeholder).toBe("Optional text");
  expect(input.value).toBe("文稿");
  expect(document.activeElement).toBe(focused);
  act(() => setLocale("en", { 请输入链接地址: "Enter a URL" }));
  expect(dialog.querySelector('[role="alert"]')?.textContent).toBe("Enter a URL");
});

it("updates host labels without remounting the editor and restores the translated default", () => {
  const { container, rerender } = mount(<ThatsWriteEditor ariaLabel="自定义" placeholder="开始" />);
  const content = container.querySelector(".cm-content")!;
  act(() => setLocale("en", { "Markdown 富文本编辑器": "Editor", 开始: "Start" }));
  expect(content.getAttribute("aria-label")).toBe("自定义");
  expect(content.querySelector(".cm-placeholder")?.textContent).toBe("开始");
  rerender(<ThatsWriteEditor placeholder="Start" />);
  expect(container.querySelector(".cm-content")).toBe(content);
  expect(content.getAttribute("aria-label")).toBe("Editor");
  expect(content.querySelector(".cm-placeholder")?.textContent).toBe("Start");
  rerender(<ThatsWriteEditor />);
  expect(content.querySelector(".cm-placeholder")).toBeNull();
});

it("localizes only newly inserted Mermaid node labels and leaves existing Markdown intact", () => {
  const onChange = vi.fn();
  mount(<ThatsWriteEditor plugins={[mermaidBlockPlugin()]} onChange={onChange} />);
  click(".tw-tools-trigger");
  act(() =>
    setLocale("en", { "插入 Mermaid 图表": "Insert diagram", 开始: "Start", 完成: "Finish" }),
  );
  click('button[aria-label="Insert diagram"]');
  expect(onChange).toHaveBeenCalledExactlyOnceWith(
    "```mermaid\nflowchart LR\n  A[Start] --> B[Finish]\n```\n",
  );
  act(() => setLocale("zh-CN"));
  expect(onChange).toHaveBeenCalledTimes(1);
});
