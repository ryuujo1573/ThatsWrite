/// <reference types="node" />
import { getCodeBlockLanguage, type ThatsWriteEditorInstance } from "@thatswrite/core";
import { readFileSync } from "node:fs";
import { URL as NodeURL } from "node:url";
import { act, useState } from "react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  calloutPlugin,
  codeBlockPlugin,
  DEFAULT_MODE_STORAGE_KEY,
  highlightPlugin,
  LinkImagePopover,
  mathBlockPlugin,
  outlinePlugin,
  SuspendEditorPopovers,
  tableEditingPlugin,
  taskListPlugin,
  ThatsWriteEditor,
  type ThatsWritePlugin,
  ThatsWriteView,
  treeBlockPlugin,
  writingStatsPlugin,
} from "../index.js";
import { mount } from "./test-dom.js";

const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
afterEach(() => {
  if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
  else Reflect.deleteProperty(navigator, "clipboard");
});

function click(selector: string, parent: ParentNode = document) {
  const button = parent.querySelector<HTMLElement>(selector);
  expect(button, selector).toBeTruthy();
  act(() => button!.click());
}
const tools = ".tw-tools-trigger";
const outline = ".tw-outline-trigger";
const portal = () => document.querySelector<HTMLElement>(".tw-popover-dialog");

function typeInPanel(selector: string, text: string) {
  const input = portal()!.querySelector<HTMLInputElement>(selector)!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function mountHostForm(initialValue: string, plugins: ThatsWritePlugin[] = []) {
  const save = vi.fn();
  const change = vi.fn();
  function Host() {
    const [value, setValue] = useState(initialValue);
    return (
      <form
        onSubmit={(event) => {
          event.preventDefault();
          save(value);
        }}
      >
        <ThatsWriteEditor
          value={value}
          plugins={plugins}
          onChange={(next) => {
            change(next);
            setValue(next);
          }}
        />
        <button type="submit" data-save>
          保存
        </button>
      </form>
    );
  }
  const { container } = mount(<Host />);
  return { container, save, change };
}

describe("Editor popovers in a host form", () => {
  it.each([
    ["插入代码块", "draft", "```python\n\n```\ndraft"],
    ["更改语言", "~~~ts{1}\ncode\n~~~", "~~~python{1}\ncode\n~~~"],
  ])("keeps invalid and valid %s submissions local", (action, initial, result) => {
    const { container, save, change } = mountHostForm(initial, [codeBlockPlugin()]);
    click(tools);
    expect(portal()!.querySelector(".tw-code-language button")?.textContent).toBe(action);
    typeInPanel("input[name=language]", "math");
    click(".tw-code-language button");
    expect(portal()!.querySelector('[role="status"]')?.textContent).toContain("普通代码语言");
    expect(change).not.toHaveBeenCalled();
    expect.soft(save).not.toHaveBeenCalled();
    typeInPanel("input[name=language]", "python");
    click(".tw-code-language button");
    expect(portal()).toBeNull();
    expect(change).toHaveBeenCalledExactlyOnceWith(result);
    expect(save).not.toHaveBeenCalled();
    click("[data-save]", container);
    expect(save).toHaveBeenCalledExactlyOnceWith(result);
  });

  it.each([
    ["链接", "[示例](https://example.org/demo.png)draft"],
    ["图片", "![示例](https://example.org/demo.png)draft"],
  ])("isolates empty, unsafe and valid %s submissions", (kind, result) => {
    const { container, save, change } = mountHostForm("draft");
    click(`button[aria-label="插入${kind}"]`, container);
    const submit = '.tw-popover-form button[type="submit"]';
    const url = portal()!.querySelector<HTMLInputElement>("input[type=url]")!;
    act(() => portal()!.querySelector<HTMLInputElement>("input[type=text]")!.focus());
    click(submit);
    expect(portal()!.querySelector('[role="alert"]')?.textContent).toBe(`请输入${kind}地址`);
    expect(url.getAttribute("aria-invalid")).toBe("true");
    expect(url.getAttribute("aria-describedby")).toBe(
      portal()!.querySelector('[role="alert"]')!.id,
    );
    expect(document.activeElement).toBe(url);
    expect.soft(save).not.toHaveBeenCalled();
    typeInPanel("input[type=url]", "javascript:alert(1)");
    expect(url.hasAttribute("aria-describedby")).toBe(false);
    expect(url.getAttribute("aria-invalid")).not.toBe("true");
    click(submit);
    expect(portal()!.querySelector('[role="alert"]')?.textContent).toContain("仅支持");
    expect(url.getAttribute("aria-invalid")).toBe("true");
    expect(url.getAttribute("aria-describedby")).toBe(
      portal()!.querySelector('[role="alert"]')!.id,
    );
    expect(change).not.toHaveBeenCalled();
    expect.soft(save).not.toHaveBeenCalled();
    typeInPanel("input[type=url]", "https://example.org/demo.png");
    typeInPanel("input[type=text]", "示例");
    click(submit);
    expect(portal()).toBeNull();
    expect(change).toHaveBeenCalledExactlyOnceWith(result);
    expect(save).not.toHaveBeenCalled();
    click("[data-save]", container);
    expect(save).toHaveBeenCalledExactlyOnceWith(result);
  });

  it.each(["link", "image"] as const)(
    "preserves the %s draft on explicit refusal and accepts a void retry",
    (kind) => {
      const save = vi.fn();
      const submit = vi
        .fn<(payload: { url: string; label: string }) => boolean | void>()
        .mockReturnValueOnce(false)
        .mockReturnValueOnce(undefined);
      mount(
        <form
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          <LinkImagePopover kind={kind} onSubmit={submit} />
        </form>,
      );
      click("form button");
      const payload = { url: "https://example.org/a.png", label: "示例" };
      typeInPanel("input[type=url]", payload.url);
      typeInPanel("input[type=text]", payload.label);
      const button = '.tw-popover-form button[type="submit"]';
      click(button);
      expect(submit).toHaveBeenCalledExactlyOnceWith(payload);
      expect(portal()!.querySelector('[role="alert"]')?.textContent).toContain("未能插入");
      expect(portal()!.querySelector<HTMLInputElement>("input[type=url]")!.value).toBe(payload.url);
      expect(portal()!.querySelector<HTMLInputElement>("input[type=text]")!.value).toBe(
        payload.label,
      );
      expect(portal()!.querySelector('[aria-invalid="true"]')).toBeNull();
      click(button);
      expect(submit).toHaveBeenCalledTimes(2);
      expect(submit).toHaveBeenLastCalledWith(payload);
      expect(portal()).toBeNull();
      expect(save).not.toHaveBeenCalled();
      click("form button");
      expect(portal()!.querySelector<HTMLInputElement>("input[type=url]")!.value).toBe("");
      expect(portal()!.querySelector<HTMLInputElement>("input[type=text]")!.value).toBe("");
    },
  );

  it.each(["链接", "图片"])(
    "blocks %s while read-only and resumes an open draft exactly once",
    (kind) => {
      const change = vi.fn();
      const save = vi.fn();
      const host = (readOnly: boolean) => (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          <ThatsWriteEditor defaultValue="draft" readOnly={readOnly} onChange={change} />
        </form>
      );
      const { container, rerender } = mount(host(true));
      const selector = `button[aria-label="插入${kind}"]`;
      const trigger = () => container.querySelector<HTMLButtonElement>(selector)!;
      expect(trigger().disabled).toBe(true);
      click(selector, container);
      expect(portal()).toBeNull();
      rerender(host(false));
      click(selector, container);
      typeInPanel("input[type=url]", "/demo.png");
      typeInPanel("input[type=text]", "示例");
      rerender(host(true));
      expect(trigger().disabled).toBe(true);
      const form = portal()!.querySelector<HTMLFormElement>(".tw-popover-form")!;
      expect(form.querySelector('[role="alert"]')?.textContent).toContain("只读");
      expect(form.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(true);
      act(() => form.requestSubmit());
      expect(change).not.toHaveBeenCalled();
      expect(save).not.toHaveBeenCalled();
      expect(portal()!.querySelector("form")).toBe(form);
      rerender(host(false));
      expect(form.querySelector('[role="alert"]')).toBeNull();
      expect(form.querySelector<HTMLInputElement>("input[type=url]")!.value).toBe("/demo.png");
      expect(form.querySelector<HTMLInputElement>("input[type=text]")!.value).toBe("示例");
      click('button[type="submit"]', form);
      expect(change).toHaveBeenCalledExactlyOnceWith(
        (kind === "图片" ? "!" : "") + "[示例](/demo.png)draft",
      );
      expect(save).not.toHaveBeenCalled();
      expect(portal()).toBeNull();
    },
  );
});

describe("Toolbar popover ownership", () => {
  const link = 'button[aria-label="插入链接"]';
  const image = 'button[aria-label="插入图片"]';
  const highlight = 'button[aria-label="荧光笔高亮"]';

  function expectOnly(container: HTMLElement, selector: string) {
    expect(document.querySelectorAll(".tw-popover-dialog")).toHaveLength(1);
    const expanded = container.querySelectorAll('button[aria-expanded="true"]');
    expect(expanded).toHaveLength(1);
    expect(expanded[0]).toBe(container.querySelector(selector));
  }

  it("keeps the last programmatic trigger, including two presses in one batch", () => {
    const { container } = mount(
      <ThatsWriteEditor defaultValue="# Title" plugins={[outlinePlugin(), codeBlockPlugin()]} />,
    );
    act(() => {
      container.querySelector<HTMLButtonElement>(tools)!.click();
      container.querySelector<HTMLButtonElement>(outline)!.click();
    });
    expectOnly(container, outline);
    expect(portal()!.classList.contains("tw-outline")).toBe(true);
    click(tools, container);
    expectOnly(container, tools);
    expect(portal()!.classList.contains("tw-tools")).toBe(true);
  });

  it("does not reset a sibling toolbar when another editor opens its outline", () => {
    const { container } = mount(
      <>
        <ThatsWriteEditor plugins={[codeBlockPlugin()]} />
        <ThatsWriteEditor defaultValue="# Other" plugins={[outlinePlugin()]} />
      </>,
    );
    click(tools, container);
    const original = portal()!;
    click(outline, container);
    expect(original.isConnected).toBe(true);
    expect(container.querySelector(tools)!.getAttribute("aria-expanded")).toBe("true");
    expect(container.querySelector(outline)!.getAttribute("aria-expanded")).toBe("true");
  });

  it("returns focus to the latest trigger on Escape before the old dialog restores focus", async () => {
    const { container } = mount(
      <ThatsWriteEditor defaultValue="# Title" plugins={[outlinePlugin(), codeBlockPlugin()]} />,
    );
    act(() => container.querySelector<HTMLButtonElement>(tools)!.focus());
    click(tools, container);
    act(() => portal()!.querySelector<HTMLInputElement>("input[name=language]")!.focus());
    click(outline, container);
    expectOnly(container, outline);
    await act(async () => {
      await Promise.resolve();
    });
    expect(portal()!.contains(document.activeElement)).toBe(true);
    act(() => {
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
    expect(portal()).toBeNull();
    await act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
    expect(document.activeElement).toBe(container.querySelector(outline));
  });

  it("keeps focus inside the replacement form when the previous frame runs", async () => {
    const { container } = mount(
      <ThatsWriteEditor defaultValue="# Title" plugins={[outlinePlugin()]} />,
    );
    click(outline, container);
    act(() => portal()!.querySelector<HTMLInputElement>("input[type=search]")!.focus());
    click(link, container);
    expectOnly(container, link);
    const url = portal()!.querySelector<HTMLInputElement>("input[type=url]")!;
    await act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
    expect(document.activeElement).toBe(url);
  });

  it("keeps both drafts across picker switches, read-only progress and host suspension", () => {
    const plugins = [taskListPlugin(), outlinePlugin(), highlightPlugin()];
    const editor = (readOnly: boolean, suspended = false) => (
      <SuspendEditorPopovers value={suspended}>
        <ThatsWriteEditor
          defaultValue={"# Title\n\n- [ ] A"}
          plugins={plugins}
          readOnly={readOnly}
        />
      </SuspendEditorPopovers>
    );
    const { container, rerender } = mount(editor(false));
    click(link, container);
    typeInPanel("input[type=url]", "/link");
    typeInPanel("input[type=text]", "draft");
    click(image, container);
    expectOnly(container, image);
    typeInPanel("input[type=url]", "/image.png");
    click(highlight, container);
    expectOnly(container, highlight);
    click(tools, container);
    expectOnly(container, tools);
    rerender(editor(true));
    expectOnly(container, tools);
    expect(portal()!.textContent).toContain("0 / 1");
    click(outline, container);
    expectOnly(container, outline);
    expect(portal()!.querySelector(".tw-outline-item .tw-toolbar-btn")).toBeNull();
    rerender(editor(false, true));
    click(link, container);
    expect(portal()).toBeNull();
    rerender(editor(false));
    expect(portal()).toBeNull();
    click(image, container);
    expect(portal()!.querySelector<HTMLInputElement>("input[type=url]")!.value).toBe("/image.png");
    click(link, container);
    expectOnly(container, link);
    expect(portal()!.querySelector<HTMLInputElement>("input[type=url]")!.value).toBe("/link");
    expect(portal()!.querySelector<HTMLInputElement>("input[type=text]")!.value).toBe("draft");
  });

  it("marks the entire current row but exposes only its navigation button as current", () => {
    mount(
      <>
        <style>{readFileSync(new NodeURL("../styles/tokens.css", import.meta.url), "utf8")}</style>
        <style>
          {readFileSync(new NodeURL("../styles/plugin-tools.css", import.meta.url), "utf8")}
        </style>
        <ThatsWriteEditor defaultValue={"# First\n\n## Second"} plugins={[outlinePlugin()]} />
      </>,
    );
    click(outline);
    const dialog = portal()!;
    const current = dialog.querySelector<HTMLElement>(".tw-outline-item[data-current]")!;
    expect(dialog.querySelectorAll("[data-current]")).toHaveLength(1);
    expect(dialog.querySelectorAll("[aria-current]")).toHaveLength(1);
    const rowStyle = getComputedStyle(current);
    expect(rowStyle.backgroundColor).toBe(rowStyle.getPropertyValue("--tw-accent-soft"));
    const navigate = current.querySelector<HTMLButtonElement>('button[aria-current="location"]')!;
    expect(navigate.textContent).toContain("First");
    const insert = current.querySelector<HTMLButtonElement>(
      'button[aria-label="插入章节链接 #first"]',
    )!;
    expect(insert.hasAttribute("aria-current")).toBe(false);
    for (const action of [navigate, insert]) {
      act(() => action.focus());
      expect(document.activeElement).toBe(action);
    }
    typeInPanel("input[type=search]", "Second");
    expect(dialog.querySelector("[data-current], [aria-current]")).toBeNull();
  });
});

describe("Popover scroll containers", () => {
  it("returns to an offscreen URL on repeated validation without scrolling the host", () => {
    const onSubmit = vi.fn();
    mount(<LinkImagePopover kind="link" onSubmit={onSubmit} />);
    click('button[aria-label="插入链接"]');
    const dialog = portal()!;
    const submit = 'button[type="submit"]';
    click(submit, dialog);
    const url = dialog.querySelector<HTMLInputElement>("input[type=url]")!;
    const error = dialog.querySelector<HTMLElement>('[role="alert"]')!;
    dialog.scrollTop = 120;
    act(() => dialog.querySelector<HTMLButtonElement>(submit)!.focus());
    const bounds = vi
      .spyOn(dialog, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(0, 100, 260, 96));
    const inputRect = vi
      .spyOn(url, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(0, 40, 200, 32));
    const errorRect = vi
      .spyOn(error, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(0, 76, 200, 20));
    try {
      click(submit, dialog);
      expect(document.activeElement).toBe(url);
      expect(dialog.scrollTop).toBe(60);
      expect(dialog.closest(".tw-popover")!.scrollTop).toBe(0);
      expect(onSubmit).not.toHaveBeenCalled();
    } finally {
      bounds.mockRestore();
      inputRect.mockRestore();
      errorRect.mockRestore();
    }
  });

  it("keeps the language field visible even when its error cannot fit below it", () => {
    mount(<ThatsWriteEditor plugins={[calloutPlugin(), codeBlockPlugin(), taskListPlugin()]} />);
    click(tools);
    const dialog = portal()!;
    const input = dialog.querySelector<HTMLInputElement>("input[name=language]")!;
    typeInPanel("input[name=language]", "math");
    const original = HTMLElement.prototype.getBoundingClientRect;
    const bounds = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        if (this === dialog) return new DOMRect(0, 100, 280, 72);
        if (this === input) return new DOMRect(0, 132, 160, 32);
        if (this.matches(".tw-form-error")) return new DOMRect(0, 172, 260, 56);
        return original.call(this);
      });
    try {
      click(".tw-code-language button");
      expect(document.activeElement).toBe(input);
      const error = dialog.querySelector<HTMLElement>(".tw-code-language + [role=status]")!;
      expect(input.getAttribute("aria-describedby")).toBe(error.id);
      expect(input.getAttribute("aria-invalid")).toBe("true");
      expect(dialog.scrollTop).toBe(32);
      expect(dialog.closest(".tw-popover")!.scrollTop).toBe(0);
      typeInPanel("input[name=language]", "ts");
      expect(input.hasAttribute("aria-describedby")).toBe(false);
      expect(dialog.querySelector(".tw-form-error")).toBeNull();
    } finally {
      bounds.mockRestore();
    }
  });

  it("disables read-only editing triggers but keeps the outline reachable", () => {
    const { container } = mount(
      <ThatsWriteEditor
        readOnly
        defaultValue="# 标题"
        plugins={[codeBlockPlugin(), highlightPlugin(), outlinePlugin()]}
      />,
    );
    for (const selector of [tools, 'button[aria-label="荧光笔高亮"]']) {
      expect(container.querySelector<HTMLButtonElement>(selector)?.disabled).toBe(true);
      click(selector, container);
      expect(portal()).toBeNull();
    }
    click(outline, container);
    expect(portal()!.querySelector(".tw-outline-name")?.textContent).toBe("标题");
  });

  it.each([
    ['button[aria-label="插入链接"]', "input[type=url]"],
    [tools, "input[name=language]"],
    [outline, "input[type=search]"],
    ['button[aria-label="荧光笔高亮"]', ".tw-hl-clear-btn"],
  ])("anchors the focused control in the scrolling Dialog for %s", (trigger, control) => {
    mount(
      <ThatsWriteEditor
        defaultValue="# 标题"
        plugins={[codeBlockPlugin(), outlinePlugin(), highlightPlugin()]}
      />,
    );
    click(trigger);
    const dialog = portal()!;
    const field = dialog.querySelector<HTMLElement>(control)!;
    act(() => field.focus());
    expect(document.activeElement).toBe(field);
    // Simulate the control shifting as React Aria repositions the popover on resize.
    const rect = vi.spyOn(field, "getBoundingClientRect");
    rect.mockReturnValueOnce(new DOMRect(0, 0, 60, 24)).mockReturnValue(new DOMRect(0, 16, 60, 24));
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    rect.mockRestore();
    expect(dialog.scrollTop).toBe(16);
    expect(dialog.closest(".tw-popover")!.scrollTop).toBe(0);
    expect(document.activeElement).toBe(field);
  });
});

describe("Plugin commands and controlled editors", () => {
  it.each(["read-only", "unload"] as const)(
    "closes unavailable tools on %s and restores focus only in the owning editor",
    async (reason) => {
      const onChange = vi.fn();
      const plugins = [codeBlockPlugin()];
      const editors = (available: boolean) => (
        <>
          <ThatsWriteEditor defaultValue="另一篇" plugins={plugins} />
          <ThatsWriteEditor
            defaultValue="当前正文"
            mode="live"
            onChange={onChange}
            readOnly={!available && reason === "read-only"}
            plugins={!available && reason === "unload" ? [] : plugins}
          />
        </>
      );
      const { container, rerender } = mount(editors(true));
      const owner = container.querySelectorAll(".tw-editor")[1]!;
      const content = owner.querySelector(".cm-content")!;
      click(tools, owner);
      const language = portal()!.querySelector<HTMLInputElement>("input[name=language]")!;
      act(() => language.focus());
      typeInPanel("input[name=language]", "python");
      expect(document.activeElement).toBe(language);
      rerender(editors(false));
      expect(portal()).toBeNull();
      if (reason === "read-only") {
        expect(owner.querySelector<HTMLButtonElement>(tools)!.disabled).toBe(true);
        expect(owner.querySelector(tools)?.getAttribute("aria-expanded")).toBe("false");
      } else {
        expect(owner.querySelector(tools)).toBeNull();
      }
      // React Aria restores focus on the frame following overlay teardown.
      await act(async () => {
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      });
      expect(document.activeElement).toBe(owner.querySelector('.tw-mode-btn[aria-pressed="true"]'));
      rerender(editors(true));
      expect(portal()).toBeNull();
      expect(owner.querySelector(tools)?.getAttribute("aria-expanded")).toBe("false");
      expect(owner.querySelector(".cm-content")).toBe(content);
      expect(content.textContent).toBe("当前正文");
      expect(onChange).not.toHaveBeenCalled();
      click(tools, owner);
      expect(portal()!.querySelector<HTMLInputElement>("input[name=language]")!.value).toBe("");
    },
  );

  it.each(["input[name=language]", ".tw-task-options button"])(
    "retains read-only task progress when %s loses focus until the last readable tool is removed",
    (selector) => {
      const onChange = vi.fn();
      const code = codeBlockPlugin();
      const tasks = taskListPlugin();
      const editor = (readOnly: boolean, includeTasks: boolean) => (
        <ThatsWriteEditor
          defaultValue={"- [x] A\n- [ ] B"}
          plugins={includeTasks ? [code, tasks] : [code]}
          readOnly={readOnly}
          onChange={onChange}
        />
      );
      const { container, rerender } = mount(editor(false, true));
      click(tools, container);
      const dialog = portal()!;
      act(() => dialog.querySelector<HTMLElement>(selector)!.focus());
      expect(document.activeElement).toBe(dialog.querySelector(selector));
      rerender(editor(true, true));
      expect(portal()).toBe(dialog);
      expect(dialog.getAttribute("aria-label")).toBe("任务进度");
      expect(dialog.textContent).toContain("全文已完成 1 / 2");
      expect(dialog.querySelector(".tw-code-language")).toBeNull();
      expect(document.activeElement).toBe(dialog);
      rerender(editor(true, false));
      expect(portal()).toBeNull();
      rerender(editor(false, true));
      expect(portal()).toBeNull();
      expect(onChange).not.toHaveBeenCalled();
    },
  );

  it("refreshes an open tools panel after enabling code tools on the same view", () => {
    const value = "~~~ts\nbody\n~~~";
    const onChange = vi.fn();
    let view!: ThatsWriteEditorInstance["view"];
    const observe: ThatsWritePlugin = {
      name: "observe-view",
      decorateNode(_node, ctx) {
        view = ctx.view;
      },
    };
    const base = [calloutPlugin(), observe];
    const editor = (plugins: ThatsWritePlugin[]) => (
      <ThatsWriteEditor value={value} plugins={plugins} onChange={onChange} />
    );
    const { rerender } = mount(editor(base));
    const original = view;
    const selection = { anchor: 10, head: 6 };
    act(() => view.dispatch({ selection }));
    click(tools);
    expect(portal()!.querySelector(".tw-code-language")).toBeNull();
    const active = [...base, codeBlockPlugin()];
    rerender(editor(active));
    expect(view).toBe(original);
    expect(view.state.selection.main).toMatchObject(selection);
    expect(getCodeBlockLanguage(view)).toBe("ts");
    expect(onChange).not.toHaveBeenCalled();
    expect(portal()!.querySelector(".tw-code-language button")?.textContent).toBe("更改语言");
    expect(portal()!.querySelector<HTMLInputElement>("input[name=language]")!.value).toBe("ts");
    typeInPanel("input[name=language]", "python");
    const configured = view.state;
    rerender(editor([...active]));
    expect(view.state).toBe(configured);
    expect(portal()!.querySelector<HTMLInputElement>("input[name=language]")!.value).toBe("python");
    click(".tw-code-language button");
    expect(onChange).toHaveBeenCalledExactlyOnceWith("~~~python\nbody\n~~~");
    expect(view.state.selection.main).toMatchObject({ anchor: 14, head: 10 });
    expect(portal()).toBeNull();
  });

  it("rechecks the current language if the selection moved to another fence before submit", () => {
    const value = "~~~ts\nfirst\n~~~\n\n~~~js\nsecond\n~~~";
    const onChange = vi.fn();
    let view!: ThatsWriteEditorInstance["view"];
    const observe: ThatsWritePlugin = {
      name: "observe-view",
      decorateNode(_node, ctx) {
        view = ctx.view;
      },
    };
    mount(
      <ThatsWriteEditor value={value} plugins={[observe, codeBlockPlugin()]} onChange={onChange} />,
    );
    click(tools);
    typeInPanel("input[name=language]", "python");
    act(() => view.dispatch({ selection: { anchor: value.indexOf("second") } }));
    click(".tw-code-language button");
    expect(onChange).not.toHaveBeenCalled();
    expect(view.state.doc.toString()).toBe(value);
    expect(portal()!.querySelector('[role="status"]')).toBeTruthy();
    expect(portal()!.querySelector<HTMLInputElement>("input[name=language]")!.value).toBe("js");
  });

  it("emits a controlled mode request once and waits for the prop before changing CodeMirror", () => {
    const onModeChange = vi.fn();
    const editor = (mode: "pure" | "source") => (
      <ThatsWriteEditor mode={mode} defaultValue="**hello**" onModeChange={onModeChange} />
    );
    const { container, rerender } = mount(editor("pure"));
    const body = container.querySelector(".cm-content");
    click('button[data-mode="source"]');
    expect(onModeChange).toHaveBeenCalledExactlyOnceWith("source");
    expect(body?.textContent).toBe("hello");
    expect(window.localStorage.getItem(DEFAULT_MODE_STORAGE_KEY)).toBeNull();
    rerender(editor("source"));
    expect(container.querySelector(".cm-content")).toBe(body);
    expect(body?.textContent).toBe("**hello**");
    expect(onModeChange).toHaveBeenCalledTimes(1);
  });

  it("hydrates with the default mode before applying the stored mode", () => {
    const element = <ThatsWriteEditor defaultValue="**hello**" />;
    const host = document.createElement("div");
    document.body.append(host);
    host.innerHTML = renderToString(element);
    const errors = vi.spyOn(console, "error");
    let root: Root | undefined;
    try {
      localStorage.setItem(DEFAULT_MODE_STORAGE_KEY, "source");
      act(() => {
        root = hydrateRoot(host, element);
      });
      expect(
        host.querySelector('.tw-mode-btn[aria-pressed="true"]')?.getAttribute("data-mode"),
      ).toBe("source");
      expect(host.querySelector(".cm-content")?.textContent).toBe("**hello**");
      expect(errors).not.toHaveBeenCalled();
    } finally {
      act(() => root?.unmount());
      errors.mockRestore();
      host.remove();
    }
  });

  it("keeps a controlled outline current and does not insert a link into its own title", () => {
    const onChange = vi.fn();
    const plugins = [outlinePlugin()];
    const editor = (value: string) => (
      <ThatsWriteEditor value={value} onChange={onChange} plugins={plugins} />
    );
    const { container, rerender } = mount(editor("# ABC"));
    click(outline);
    expect(portal()?.textContent).toContain("ABC");
    rerender(editor("# DEF"));
    expect(portal()?.textContent).not.toContain("ABC");
    expect(portal()?.textContent).toContain("DEF");
    click('button[aria-label="插入章节链接 #def"]');
    expect(portal()?.querySelector('[role="status"]')?.textContent).toContain("正文");
    const target = portal()!.querySelector('button[aria-label="插入章节链接 #def"]')!;
    expect(target.getAttribute("aria-describedby")).toBe(
      target.closest(".tw-outline-item")!.nextElementSibling!.id,
    );
    expect(onChange).not.toHaveBeenCalled();
    expect(container.querySelector(".tw-h1")?.textContent).toBe("DEF");
  });

  it("inserts a verified section link in a blank paragraph", () => {
    const onChange = vi.fn();
    mount(
      <ThatsWriteEditor
        defaultValue={"\n\n# 说明 \\[v2\\]"}
        plugins={[outlinePlugin()]}
        onChange={onChange}
      />,
    );
    click(outline);
    click('button[aria-label="插入章节链接 #说明-v2"]');
    expect(onChange).toHaveBeenCalledExactlyOnceWith(
      "[说明 \\[v2\\]](#说明-v2)\n\n# 说明 \\[v2\\]",
    );
    expect(portal()).toBeNull();
    expect(document.querySelector('[data-tw-href="#说明-v2"]')).toBeTruthy();
  });

  it("updates the open progress panel with controlled text and runs the command on that revision", () => {
    const onChange = vi.fn();
    const plugins = [taskListPlugin()];
    const editor = (value: string) => (
      <ThatsWriteEditor value={value} plugins={plugins} onChange={onChange} />
    );
    const { rerender } = mount(editor("- [ ] task"));
    click(tools);
    expect(portal()?.textContent).toContain("0 / 1");
    rerender(editor("- [x] updated"));
    expect(portal()?.textContent).toContain("1 / 1");
    click(".tw-task-options button:last-child");
    expect(onChange).toHaveBeenCalledExactlyOnceWith("- [ ] updated");
  });

  it.each([
    ["callout", ".tw-callout-options button[data-callout=TIP]", "> [!TIP]\n> "],
    ["table", ".tw-tools section:nth-child(2) button:first-of-type", "| 字段 | 说明 |"],
    ["formula", ".tw-tools section:nth-child(2) button:last-of-type", "```math\n\n```\n"],
  ])("inserts a %s from React Aria and closes the popover", (_, selector, expected) => {
    const onChange = vi.fn();
    mount(
      <ThatsWriteEditor
        plugins={[calloutPlugin(), tableEditingPlugin(), mathBlockPlugin()]}
        onChange={onChange}
      />,
    );
    click(tools);
    click(selector);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.lastCall?.[0]).toContain(expected);
    expect(portal()).toBeNull();
  });

  it("sets a fence language in place and preserves the highlighted lines and original code", () => {
    const onChange = vi.fn();
    const value = "~~~ts{2-3}\n  first\n second\nthird\n~~~";
    mount(
      <ThatsWriteEditor defaultValue={value} plugins={[codeBlockPlugin()]} onChange={onChange} />,
    );
    click(tools);
    const input = portal()!.querySelector<HTMLInputElement>('input[name="language"]')!;
    expect(input.value).toBe("ts");
    input.value = "tree";
    click(".tw-code-language button");
    expect(portal()?.querySelector('[role="status"]')).toBeTruthy();
    expect(onChange).not.toHaveBeenCalled();
    input.value = "js";
    click(".tw-code-language button");
    expect(portal()).toBeNull();
    expect(onChange).toHaveBeenCalledExactlyOnceWith(value.replace("ts{", "js{"));
    expect(document.querySelectorAll(".cm-line.tw-code-emphasis")).toHaveLength(2);
  });

  it("can insert a named code block from a blank page with only code tools enabled", () => {
    const onChange = vi.fn();
    mount(<ThatsWriteEditor plugins={[codeBlockPlugin()]} onChange={onChange} />);
    click(tools);
    portal()!.querySelector<HTMLInputElement>('input[name="language"]')!.value = "python";
    click(".tw-code-language button");
    expect(onChange).toHaveBeenCalledExactlyOnceWith("```python\n\n```\n");
  });

  it("keeps readonly navigation and progress while disabling every mutating tool", () => {
    const onChange = vi.fn();
    const plugins = [
      calloutPlugin(),
      tableEditingPlugin(),
      mathBlockPlugin(),
      outlinePlugin(),
      taskListPlugin(),
    ];
    mount(
      <ThatsWriteEditor
        readOnly
        plugins={plugins}
        defaultValue={"# 题\n\n- [ ] A"}
        onChange={onChange}
      />,
    );
    click(outline);
    expect(portal()?.querySelector(".tw-outline-item .tw-toolbar-btn")).toBeNull();
    click(".tw-outline-item .tw-tool-option");
    click(tools);
    expect(portal()?.textContent).toContain("0 / 1");
    expect(portal()?.querySelectorAll("button.tw-tool-option:disabled")).toHaveLength(9);
    expect(document.querySelector(tools)?.getAttribute("aria-label")).toBe("任务进度（只读）");
    expect(portal()?.querySelectorAll("button.tw-tool-option:not(:disabled)")).toHaveLength(0);
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("Markdown in the read-only view", () => {
  it("keeps the TIP fill and rule green on a white surface with an explicit zero hue", () => {
    const css = readFileSync(new NodeURL("../styles/callout.css", import.meta.url), "utf8");
    const { container } = mount(
      <>
        <style>{css}</style>
        <ThatsWriteView value={"> [!TIP]\n> Example"} plugins={[calloutPlugin()]} />
      </>,
    );
    const tip = container.querySelector<HTMLElement>('aside[data-callout="TIP"]')!;
    tip.style.setProperty("--tw-surface", "oklch(100% 0 0)");
    // Resolve the logical border color through color for jsdom.
    tip.style.color = "var(--tw-callout-rule)";
    const style = getComputedStyle(tip);
    for (const color of [style.backgroundColor, style.color]) {
      const channels = color.match(/^oklab\(\S+ (\S+) (\S+)\)$/);
      expect(channels, color).toBeTruthy();
      const hue = (Math.atan2(Number(channels![2]), Number(channels![1])) * 180) / Math.PI;
      expect(hue).toBeCloseTo(163, 1);
    }
  });

  it("retains inline formatting in a single quoted paragraph and skips nested or unknown headers", () => {
    const value = [
      "> [!warning]\r\n> **先备份** [说明](https://example.org) ==重要==",
      "> [!CUSTOM]\n> 原始",
      "> > [!TIP]\n> > 内层",
      "> [!TIP] 标题\n> 普通引用",
      "~~~txt\n> [!NOTE]\n~~~",
    ].join("\n\n");
    const { container, rerender } = mount(
      <ThatsWriteView value={value} plugins={[calloutPlugin(), highlightPlugin()]} />,
    );
    const aside = container.querySelector('aside[data-callout="WARNING"]');
    expect(container.querySelectorAll("aside")).toHaveLength(1);
    expect(aside?.querySelector("strong")?.textContent).toBe("先备份");
    expect(aside?.querySelector("a")?.href).toBe("https://example.org/");
    expect(aside?.querySelector("mark")?.textContent).toBe("重要");
    expect(aside?.textContent).not.toContain("!");
    expect(container.textContent).toContain("[!CUSTOM]");
    expect(container.querySelector("blockquote blockquote")?.textContent).toContain("[!TIP]");
    rerender(<ThatsWriteView value={value} />);
    expect(container.querySelector("aside, mark")).toBeNull();
    expect(container.textContent).toContain("[!warning]");
  });

  it("scopes duplicate Chinese headings, Setext, title syntax, missing anchors and external links", () => {
    const value =
      "结论\n===\n\n## 结论 ##\n\n[本地](<#结论-1> '标题') [缺失](#无) [外链](https://example.org)";
    const plugins = [outlinePlugin()];
    const { container } = mount(
      <>
        <ThatsWriteView value={value} plugins={plugins} />
        <ThatsWriteView value={value} plugins={plugins} />
      </>,
    );
    const [a, b] = container.querySelectorAll("article");
    expect(a!.querySelector("h1")?.textContent).toBe("结论");
    const target = b!.querySelector<HTMLElement>("h2")!;
    expect(target.textContent).toBe("结论");
    expect(target.id).not.toBe(a!.querySelector("h2")?.id);
    expect(b!.querySelector("a")?.hash).toBe("#" + target.id);
    expect(b!.querySelector(".tw-missing-anchor")?.textContent).toBe("缺失");
    expect(b!.querySelector("a[target=_blank]")?.textContent).toBe("外链");
    click("a", b!);
    expect(document.activeElement).toBe(target);
  });

  it("resolves local links inside a shadow root", () => {
    const host = document.createElement("div");
    document.body.append(host);
    const shadow = host.attachShadow({ mode: "open" });
    const shadowContainer = shadow.appendChild(document.createElement("div"));
    const node = <ThatsWriteView value={"# A\n\n[go](#a)"} plugins={[outlinePlugin()]} />;
    shadowContainer.innerHTML = renderToString(node);
    let root: Root | undefined;
    try {
      act(() => {
        root = hydrateRoot(shadowContainer, node);
      });
      click("a", shadow);
      expect(shadow.activeElement).toBe(shadow.querySelector("h1"));
    } finally {
      act(() => root?.unmount());
      host.remove();
    }
  });

  it("keeps empty and escaped table cells aligned without changing plain inline code", () => {
    const value =
      "| A | B | C |\n| --- | :---: | ---: |\n| | `a\\|b` | X\\|Y |\n| 1 |  | 3 |\n\n`a\\|b`";
    const { container } = mount(<ThatsWriteView value={value} />);
    const rows = Array.from(container.querySelectorAll<HTMLTableRowElement>("tbody tr"));
    expect(rows.map((row) => Array.from(row.cells, (cell) => cell.textContent))).toEqual([
      ["", "a|b", "X|Y"],
      ["1", "", "3"],
    ]);
    expect(rows[0]?.cells[1]?.dataset.align).toBe("center");
    expect(rows[1]?.cells[2]?.dataset.align).toBe("right");
    expect(container.querySelector("p code")?.textContent).toBe("a\\|b");
  });

  it("counts nested tasks and excludes active callout markup from both writing panels", () => {
    const value = "> [!TIP]\n> 开始\n\n- [x] ABC\n  - [ ] 子";
    const plugins = [taskListPlugin(), writingStatsPlugin()];
    const render = (enhance: boolean) => {
      const active = enhance ? [...plugins, calloutPlugin()] : plugins;
      return (
        <>
          <ThatsWriteEditor value={value} plugins={active} />
          <ThatsWriteView value={value} plugins={active} />
        </>
      );
    };
    const { container, rerender } = mount(render(false));
    const totals = () =>
      Array.from(
        container.querySelectorAll(".tw-writing-stats span:first-child"),
        (el) => el.textContent,
      );
    expect(totals()).toEqual(["全文 3 汉字 · 2 词 · 12 字符", "全文 3 汉字 · 2 词 · 12 字符"]);
    rerender(render(true));
    expect(totals()).toEqual(["全文 3 汉字 · 1 词 · 6 字符", "全文 3 汉字 · 1 词 · 6 字符"]);
    expect(container.querySelector("article .tw-writing-stats")?.textContent).toContain("任务 1/2");
    expect(container.querySelectorAll("article input:disabled")).toHaveLength(2);
    expect(container.querySelector("article li span ul")).toBeNull();
  });

  it("copies the exact code, shows failure and does not carry success to a new version", async () => {
    const writeText = vi.fn(async (_code: string) => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const plugins = [codeBlockPlugin()];
    const render = (code: string) => (
      <ThatsWriteView value={"~~~ts{2-3}\n" + code + "\n~~~"} plugins={plugins} />
    );
    const { container, rerender } = mount(render("  one\n\ttwo\nthree\n"));
    expect(container.querySelectorAll(".tw-code-emphasis")).toHaveLength(2);
    const button = () => container.querySelector<HTMLButtonElement>(".tw-code-copy")!;
    await act(async () => button().click());
    expect(writeText).toHaveBeenCalledExactlyOnceWith("  one\n\ttwo\nthree\n");
    expect(button().textContent).toBe("已复制");
    rerender(render("x\ny\nz"));
    expect(button().textContent).toBe("复制代码");
    writeText.mockRejectedValueOnce(new Error("not allowed"));
    await act(async () => button().click());
    expect(button().textContent).toBe("复制失败");
  });

  it("renders only complete top-level math and tree fences, with literal fallbacks on errors and unload", async () => {
    const extras = [codeBlockPlugin(), mathBlockPlugin(), treeBlockPlugin()];
    const content = (text: string) =>
      [
        "~~~~math\n" + text + "\n~~~~",
        "~~~tree\nroot/\n  child\n~~~",
        "~~~tree extra\nX\n~~~",
        "> ~~~math\n> y\n> ~~~",
        "~~~math\nx",
      ].join("\n\n");
    const view = (text: string) => <ThatsWriteView value={content(text)} plugins={extras} />;
    const { container, rerender } = mount(view("x^2"));
    await vi.waitFor(() => expect(container.querySelectorAll("math")).toHaveLength(1));
    expect(container.querySelectorAll(".tw-tree-block")).toHaveLength(1);
    expect(container.querySelectorAll("pre")).toHaveLength(3);
    expect(container.querySelector(".tw-code-copy")).toBeNull();
    rerender(view("\\notARealCommand"));
    await vi.dynamicImportSettled();
    expect(container.querySelector("math")).toBeNull();
    expect(container.querySelector(".tw-math-content")?.textContent).toBe("\\notARealCommand");
    rerender(<ThatsWriteView value={content("x^2")} />);
    expect(container.querySelector(".tw-tree-block, .tw-math-block")).toBeNull();
    expect(container.querySelectorAll("pre")).toHaveLength(5);
  });
});
