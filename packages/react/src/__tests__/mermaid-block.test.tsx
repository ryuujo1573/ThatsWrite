import * as core from "@thatswrite/core";
import { act } from "react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import {
  codeBlockPlugin,
  mathBlockPlugin,
  MERMAID_BLOCK_PLUGIN_NAME,
  mermaidBlockPlugin,
  recommendedPlugins,
  ThatsWriteView,
} from "../index.js";
import { mount } from "./test-dom.js";

const diagram = "flowchart LR\n  A --> B";
const fence = (source: string) => "~~~mermaid\n" + source + "\n~~~";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("keeps Mermaid opt-in and out of ordinary code tools", () => {
  expect(MERMAID_BLOCK_PLUGIN_NAME).toBe("mermaid-block");
  expect(mermaidBlockPlugin().name).toBe(MERMAID_BLOCK_PLUGIN_NAME);
  const render = vi.spyOn(core, "mountMermaidBlock");
  const value = fence(diagram) + "\n\n~~~js\nconst a = 1\n~~~";
  const { container, rerender } = mount(<ThatsWriteView value={value} />);
  expect(container.querySelector('pre[data-lang="mermaid"] code')?.textContent).toBe(diagram);
  rerender(<ThatsWriteView value={value} plugins={[...recommendedPlugins, codeBlockPlugin()]} />);
  expect(container.querySelector('pre[data-lang="mermaid"] code')?.textContent).toBe(diagram);
  expect(container.querySelectorAll(".tw-code-copy")).toHaveLength(1);
  expect(container.querySelector(".tw-code-block pre")?.getAttribute("data-lang")).toBe("js");
  expect(container.querySelector(".tw-mermaid-block")).toBeNull();
  expect(render).not.toHaveBeenCalled();
});

it("passes only complete top-level Mermaid bodies to core, preserving whitespace", () => {
  const render = vi.spyOn(core, "mountMermaidBlock");
  const value = [
    "  ~~~~ MeRmAiD  \n\n  graph TD\n    A-->B\n\n ~~~~~ ",
    "````MERMAID\n" + diagram + "\n````",
    "> ~~~mermaid\n> quote\n> ~~~",
    "- ```mermaid\n  list\n  ```",
    "~~~mermaid title\nmetadata\n~~~",
    "~~~MERMAID{1}\nranges\n~~~",
    "````text\n" + fence("example") + "\n````",
    "~~~~mermaid\nunfinished\n~~~\n```",
  ]
    .join("\n\n")
    .replaceAll("\n", "\r\n");
  const { container } = mount(
    <ThatsWriteView value={value} plugins={[codeBlockPlugin(), mermaidBlockPlugin()]} />,
  );
  expect(render.mock.calls.map(([, source]) => source)).toEqual([
    "\n  graph TD\n    A-->B\n",
    diagram,
  ]);
  expect(container.querySelectorAll(".tw-mermaid-block > .tw-mermaid-content")).toHaveLength(2);
  expect(container.querySelectorAll("pre")).toHaveLength(6);
  expect(container.querySelector("blockquote pre")?.textContent).toContain("quote");
  expect(container.querySelector("li pre")?.textContent).toContain("list");
  expect(container.querySelector(".tw-code-block pre")?.textContent).toBe(fence("example"));
  expect(container.querySelectorAll(".tw-code-copy")).toHaveLength(1);
  expect(container.querySelector(".tw-view > pre:last-child")?.textContent).toContain("unfinished");
});

it("leaves empty and whitespace-only diagrams as plain code, like the editor and math", () => {
  const render = vi.spyOn(core, "mountMermaidBlock");
  const value = ["~~~mermaid\n~~~", fence("  \n\t"), "~~~math\n~~~"].join("\n\n");
  const { container } = mount(
    <ThatsWriteView
      value={value}
      plugins={[mermaidBlockPlugin(), mathBlockPlugin(), codeBlockPlugin()]}
    />,
  );
  expect(render).not.toHaveBeenCalled();
  expect(
    Array.from(
      container.querySelectorAll('pre[data-lang="mermaid"] code'),
      (node) => node.textContent,
    ),
  ).toEqual(["", "  \n\t"]);
  expect(container.querySelector('pre[data-lang="math"]')).toBeTruthy();
  expect(container.querySelector("button, img")).toBeNull();
});

it("hydrates escaped source and keeps it readable when the diagram worker is unavailable", async () => {
  vi.stubGlobal("Worker", undefined);
  const render = vi.spyOn(core, "mountMermaidBlock");
  const source = 'invalid diagram\n  <img src="x" onerror="bad()"> & text';
  const view = <ThatsWriteView value={fence(source)} plugins={[mermaidBlockPlugin()]} />;
  const host = document.createElement("div");
  host.innerHTML = renderToString(view);
  const content = host.querySelector(".tw-mermaid-content");
  expect(content?.textContent).toBe(source);
  expect(host.querySelector("button, img, svg, script")).toBeNull();
  expect(render).not.toHaveBeenCalled();
  const onRecoverableError = vi.fn();
  let root: Root | undefined;
  try {
    act(() => {
      root = hydrateRoot(host, view, { onRecoverableError });
    });
    expect(render).toHaveBeenCalledExactlyOnceWith(content, source);
    await vi.waitFor(() => expect(content?.querySelector('[role="status"]')).toBeTruthy());
    expect(onRecoverableError).not.toHaveBeenCalled();
    expect(host.querySelector(".tw-mermaid-content")).toBe(content);
    expect(content?.textContent).toContain(source);
    expect(
      host.querySelector("button:not([hidden]), .tw-mermaid-edit, img, svg, script"),
    ).toBeNull();
  } finally {
    act(() => root?.unmount());
  }
});

it("fits only a wide image and clears its sibling button and scroll state when the source changes", async () => {
  vi.useFakeTimers();
  // Exercise the real core mount. jsdom has neither a diagram worker nor intrinsic SVG sizing.
  vi.stubGlobal(
    "Worker",
    class {
      onmessage?: (event: MessageEvent) => void;
      postMessage() {
        const data = "data:image/svg+xml;charset=utf-8," + encodeURIComponent("<svg/>");
        this.onmessage?.(new MessageEvent("message", { data }));
      }
      terminate() {}
    },
  );
  const width = vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(1705);
  const view = (source: string, title = "A") => (
    <ThatsWriteView value={title + "\n\n" + fence(source)} plugins={[mermaidBlockPlugin()]} />
  );
  const { container, rerender, unmount } = mount(view(diagram));
  const content = container.querySelector<HTMLElement>(".tw-mermaid-content")!;
  Object.defineProperty(content, "clientWidth", { value: 390 });
  await vi.runAllTimersAsync();
  const fit = container.querySelector<HTMLButtonElement>(".tw-mermaid-block > .tw-mermaid-fit")!;
  expect(container.querySelectorAll("button")).toHaveLength(1);
  expect(content.querySelector(".tw-mermaid-image")).toBeTruthy();
  expect(content.tabIndex).toBe(0);
  expect(content.dataset.fit).toBeUndefined();
  expect(fit.type).toBe("button");
  expect(fit.textContent).toBe("适应宽度");
  act(() => fit.click());
  expect(content.dataset.fit).toBe("true");
  expect(content.hasAttribute("tabindex")).toBe(false);
  expect(fit.textContent).toBe("原始尺寸");
  rerender(view(diagram, "B"));
  expect(container.querySelector("button")).toBe(fit);
  expect(content.dataset.fit).toBe("true");
  act(() => fit.click());
  expect(content.dataset.fit).toBeUndefined();
  expect(content.tabIndex).toBe(0);
  act(() => fit.click());
  width.mockReturnValue(120);
  rerender(view("graph TD\nX-->Y"));
  expect(fit.isConnected).toBe(false);
  expect(content.dataset.fit).toBeUndefined();
  expect(content.hasAttribute("tabindex")).toBe(false);
  await vi.runAllTimersAsync();
  expect(container.querySelector(".tw-mermaid-image")).toBeTruthy();
  expect(container.querySelector("button")).toBeNull();
  unmount();
});

it("keeps a mounted image across unrelated edits and releases it on change, disable and unmount", () => {
  const cleanups: Array<() => void> = [];
  const render = vi.spyOn(core, "mountMermaidBlock").mockImplementation((host, source) => {
    const image = document.createElement("img");
    image.className = "tw-mermaid-image";
    image.alt = source;
    host.replaceChildren(image);
    const cleanup = vi.fn(() => image.remove());
    cleanups.push(cleanup);
    return cleanup;
  });
  const policy = { name: "local-images", allowImagePreview: () => false };
  const link = "![blocked](https://example.org/file.png)";
  const view = (source: string, title = "A") => (
    <ThatsWriteView
      value={[title, fence(source), link, "inline " + link].join("\n\n")}
      plugins={[policy, mermaidBlockPlugin()]}
    />
  );
  const { container, rerender, unmount } = mount(view(diagram));
  const image = container.querySelector(".tw-mermaid-content img");
  expect(image?.getAttribute("alt")).toBe(diagram);
  expect(container.querySelectorAll("img")).toHaveLength(1);
  expect(container.querySelector(".tw-mermaid-block")?.nextSibling?.textContent).toBe(link);
  expect(container.querySelector("p:last-child")?.textContent).toBe("inline " + link);
  expect(container.querySelector(".tw-mermaid-edit, button, [contenteditable]")).toBeNull();
  rerender(view(diagram, "B"));
  expect(container.querySelector("img")).toBe(image);
  expect(render).toHaveBeenCalledOnce();
  expect(cleanups[0]).not.toHaveBeenCalled();
  rerender(view("graph TD\nX-->Y"));
  expect(cleanups[0]).toHaveBeenCalledOnce();
  expect(container.querySelector("img")?.alt).toBe("graph TD\nX-->Y");
  rerender(<ThatsWriteView value={fence(diagram)} plugins={[codeBlockPlugin()]} />);
  expect(cleanups[1]).toHaveBeenCalledOnce();
  expect(container.querySelector("img, .tw-mermaid-block, button")).toBeNull();
  expect(container.querySelector("pre code")?.textContent).toBe(diagram);
  rerender(view(diagram));
  unmount();
  expect(cleanups[2]).toHaveBeenCalledOnce();
  expect(render).toHaveBeenCalledTimes(3);
});
