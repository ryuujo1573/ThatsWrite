import { act } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { ThatsWriteEditor, ThatsWriteView, highlightPlugin, treeBlockPlugin } from "../index.js";
import { mount } from "./test-dom.js";

const tree = "~~~tree\nroot/\n  api/\n    endpoint.ts # 接口说明\n~~~";
const grid = "| 甲 | 乙 | 丙 |\n| --- | :---: | ---: |\n| [文档](/guide) | | **值** |";
const plugins = [treeBlockPlugin()];

afterEach(() => {
  vi.unstubAllGlobals();
});

it("excludes partial touch targets and reverses the paging arrow at the end of a narrow toolbar", () => {
  const observers = new Map<Element, () => void>();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private notify: () => void) {}
      observe(node: Element) {
        observers.set(node, this.notify);
      }
      unobserve(node: Element) {
        observers.delete(node);
      }
      disconnect() {
        for (const [node, callback] of observers) {
          if (callback === this.notify) observers.delete(node);
        }
      }
    },
  );
  const { container, unmount } = mount(<ThatsWriteEditor plugins={[highlightPlugin()]} />);
  const strip = container.querySelector<HTMLElement>(".tw-toolbar-controls")!;
  const arrow = () => container.querySelector<HTMLButtonElement>(".tw-toolbar-scroll");
  const highlight = strip.querySelector<HTMLElement>(".tw-toolbar-btn-hl")!;
  let width = 277;
  Object.defineProperty(strip.parentElement, "clientWidth", { get: () => width + 40 });
  Object.defineProperties(strip, {
    clientWidth: { get: () => width },
    scrollWidth: { value: 628 },
  });
  Object.defineProperties(highlight, {
    offsetLeft: { value: 250 },
    offsetWidth: { value: 40 },
  });
  act(() => observers.get(strip)!());
  expect(strip.style.getPropertyValue("--tw-trim-right")).toBe("27px");
  expect(arrow()?.getAttribute("aria-label")).toBe("显示更多排版工具");
  const scrollTo = (left: number) =>
    act(() => {
      strip.scrollLeft = left;
      strip.dispatchEvent(new Event("scroll"));
    });
  scrollTo(282);
  expect(strip.style.getPropertyValue("--tw-trim-left")).toBe("8px");
  expect(strip.style.getPropertyValue("--tw-trim-right")).toBe("0px");
  scrollTo(351);
  expect(arrow()?.getAttribute("aria-label")).toBe("返回排版工具开头");
  act(() => arrow()!.click());
  expect(strip.scrollLeft).toBe(0);
  width = 650;
  act(() => observers.get(strip)!());
  expect(arrow()).toBeNull();
  expect(strip.style.getPropertyValue("--tw-trim-left")).toBe("0px");
  expect(strip.style.getPropertyValue("--tw-trim-right")).toBe("0px");
  unmount();
  expect(observers.has(strip)).toBe(false);
});

it("preserves table headers, links and empty cells while keeping the tree title outside the scroller", () => {
  const view = <ThatsWriteView value={grid + "\n\n" + tree} plugins={plugins} />;
  expect(renderToString(view)).not.toContain("tabindex=");
  const { container } = mount(view);
  const table = container.querySelector(".tw-view > .tw-table-scroll > table")!;
  expect(table.querySelectorAll('thead th[scope="col"]')).toHaveLength(3);
  const cells = table.querySelectorAll("tbody td");
  expect(cells[0]?.querySelector("a")?.getAttribute("href")).toBe("/guide");
  expect(cells[1]?.textContent).toBe("");
  expect(cells[2]?.getAttribute("data-align")).toBe("right");
  expect(cells[2]?.querySelector("strong")?.textContent).toBe("值");
  const body = container.querySelector(".tw-tree-header + .tw-table-scroll")!;
  expect(body.querySelectorAll("table.tw-tree-table tr")).toHaveLength(3);
  expect(body.querySelector(".tw-tree-header")).toBeNull();
  expect(body.querySelector("tr:last-child .tw-tree-cell-comment")?.textContent).toBe("接口说明");
  expect(body.querySelector(".tw-tree-prefix")?.getAttribute("aria-hidden")).toBe("true");
});

it("only puts overflowing regions into Tab order as the host and table resize independently", () => {
  const sizes = new Map<Element, () => void>();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private notify: () => void) {}
      observe(node: Element) {
        sizes.set(node, this.notify);
      }
      disconnect() {
        for (const [node, callback] of sizes) {
          if (callback === this.notify) sizes.delete(node);
        }
      }
    },
  );
  const { container, unmount } = mount(
    <ThatsWriteView value={grid + "\n\n" + tree} plugins={plugins} />,
  );
  const scrollers = container.querySelectorAll<HTMLElement>(".tw-table-scroll");
  expect(scrollers).toHaveLength(2);
  for (const scroll of scrollers) {
    const table = scroll.querySelector("table")!;
    const isTree = table.classList.contains("tw-tree-table");
    let contentWidth = 240;
    let hostWidth = 240;
    Object.defineProperties(scroll, {
      clientWidth: { get: () => hostWidth },
      scrollWidth: { get: () => contentWidth },
    });
    act(() => sizes.get(scroll)!());
    expect(container.querySelector("[tabindex]")).toBeNull();
    contentWidth = 600;
    act(() => sizes.get(table)!());
    expect(container.querySelectorAll('[tabindex="0"]')).toHaveLength(1);
    expect(scroll.getAttribute("role")).toBe("region");
    expect(scroll.getAttribute("aria-label")).toContain(isTree ? "目录树" : "表格");
    scroll.focus();
    expect(document.activeElement).toBe(scroll);
    expect(
      scroll.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }),
      ),
    ).toBe(true);
    hostWidth = 600;
    act(() => sizes.get(scroll)!());
    expect(scroll.hasAttribute("tabindex")).toBe(false);
    expect(scroll.hasAttribute("role")).toBe(false);
    expect(scroll.hasAttribute("aria-label")).toBe(false);
  }
  unmount();
  expect(sizes.size).toBe(0);
});
