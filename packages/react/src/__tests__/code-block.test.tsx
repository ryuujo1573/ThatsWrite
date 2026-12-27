import * as core from "@thatswrite/core";
import { act } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { ThatsWriteView } from "../readonly/ThatsWriteView.js";
import { mount } from "./test-dom.js";

const plugins = [core.codeBlockPlugin()];
const offline = [...plugins, { name: "offline", allowCodeHighlight: false }];
const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");

afterEach(() => {
  if (original) Object.defineProperty(navigator, "clipboard", original);
  else Reflect.deleteProperty(navigator, "clipboard");
  vi.restoreAllMocks();
});

function clipboard() {
  const writeText = vi.fn(async (_text: string) => {});
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  return writeText;
}

it.each(["ts {1,3-5}", "ts{1,3-5}"])(
  "highlights %s without inserting or dropping text across multiline tokens",
  async (info) => {
    const write = clipboard();
    const code = 'const tag = "<img src=x>"\n/* a\n\n\tb */\n  return 123  \n';
    const value = "~~~~" + info + "\n" + code + "\n~~~~";
    const load = vi.spyOn(core, "highlightCodeBlock");
    const { container } = mount(<ThatsWriteView value={value} plugins={plugins} />);
    const pre = container.querySelector("pre")!;
    expect(pre.dataset.lang).toBe("ts");
    expect(pre.textContent).toBe(code);
    expect(container.querySelectorAll(".tw-code-emphasis")).toHaveLength(4);
    expect(load).toHaveBeenCalledTimes(1);
    await act(async () => {
      await load.mock.results[0]!.value;
    });
    expect(pre.textContent).toBe(code);
    expect(pre.querySelector("img")).toBeNull();
    expect(pre.querySelector(".tw-code-emphasis .tw-code-keyword")?.textContent).toBe("const");
    expect(pre.querySelector(".tw-code-string")?.textContent).toBe('"<img src=x>"');
    expect(pre.querySelector(".tw-code-emphasis .tw-code-literal")?.textContent).toBe("123");
    expect(pre.querySelector(".tw-code-emphasis .tw-code-comment")?.textContent).toBe("\tb */");
    expect(Array.from(pre.querySelectorAll(".tw-code-emphasis"), (el) => el.textContent)).toEqual([
      'const tag = "<img src=x>"',
      "",
      "\tb */",
      "  return 123  ",
    ]);
    const copy = container.querySelector<HTMLButtonElement>(
      ".tw-code-header > button.tw-code-copy",
    )!;
    expect(copy.type).toBe("button");
    expect(copy.tabIndex).toBe(0);
    await act(async () => copy.click());
    expect(write).toHaveBeenCalledExactlyOnceWith(code);
    expect(copy.textContent).toBe("已复制");
  },
);

it("never starts highlighting when disabled, on the server or in special and nested fences", async () => {
  const load = vi.spyOn(core, "highlightCodeBlock");
  const write = clipboard();
  const code = "  " + "界".repeat(30000) + "\n\tend";
  const value = "~~~ts {1}\n" + code + "\n~~~";
  const html = renderToString(<ThatsWriteView value={value} plugins={plugins} />);
  expect(html).toContain("tw-code-emphasis");
  const { container, rerender } = mount(<ThatsWriteView value={value} />);
  expect(container.querySelector(".tw-code-block, .tw-code-copy, .tw-code-emphasis")).toBeNull();
  rerender(<ThatsWriteView value={value} plugins={offline} />);
  const pre = container.querySelector("pre")!;
  expect(pre.tabIndex).toBe(0);
  for (const type of ["touchstart", "touchmove", "wheel", "keydown"]) {
    const event = new Event(type, { bubbles: true, cancelable: true });
    pre.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  }
  expect(pre.querySelector(".tw-code-emphasis")?.textContent).toBe(code.split("\n")[0]);
  await act(async () => container.querySelector<HTMLButtonElement>(".tw-code-copy")!.click());
  expect(write).toHaveBeenCalledExactlyOnceWith(code);
  const reserved = [
    "~~~math {1}\nx\n~~~",
    "~~~MERMAID{1}\nx\n~~~",
    "~~~tree {1}\nx\n~~~",
    "> ~~~ts\n> x\n> ~~~",
  ].join("\n\n");
  rerender(<ThatsWriteView value={reserved} plugins={plugins} />);
  expect(container.querySelectorAll("pre")).toHaveLength(4);
  expect(container.querySelector(".tw-code-block, .tw-code-copy, .tw-code-emphasis")).toBeNull();
  expect(load).not.toHaveBeenCalled();
});

it("keeps invalid annotations literal and distinguishes an absent body from one blank line", () => {
  const value = [
    "~~~ts {1}\n~~~",
    "~~~ts {1}\n\n~~~",
    "~~~ts {1,3}\nx\n~~~",
    "~~~ts {1-999999999999999999}\nx\n~~~",
  ].join("\n\n");
  const { container } = mount(<ThatsWriteView value={value} plugins={offline} />);
  expect(Array.from(container.querySelectorAll("pre"), (pre) => pre.dataset.lang)).toEqual([
    "ts {1}",
    "ts",
    "ts {1,3}",
    "ts {1-999999999999999999}",
  ]);
  expect(container.querySelectorAll(".tw-code-emphasis")).toHaveLength(1);
  expect(container.querySelector(".tw-code-emphasis")?.textContent).toBe("");
});

it("drops stale tokens immediately and cancels pending parses when switching documents or disabling syntax", async () => {
  const load = vi.spyOn(core, "highlightCodeBlock");
  const render = (code: string, active = true) => (
    <ThatsWriteView value={"~~~ts {1}\n" + code + "\n~~~"} plugins={active ? plugins : offline} />
  );
  const { container, rerender } = mount(render("const one = 1"));
  await act(async () => {
    await load.mock.results[0]!.value;
  });
  expect(container.querySelector(".tw-code-keyword")).toBeTruthy();
  let finish!: () => void;
  load.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve([[{ text: "stale", className: "tw-code-keyword" }]]);
      }),
  );
  rerender(render("two"));
  expect(container.querySelector(".tw-code-keyword")).toBeNull();
  expect(container.querySelector("code")?.textContent).toBe("two");
  rerender(render("three", false));
  expect(load.mock.calls[1]![2]?.aborted).toBe(true);
  await act(async () => finish());
  expect(load).toHaveBeenCalledTimes(2);
  expect(container.querySelector(".tw-code-keyword")).toBeNull();
  expect(container.querySelector(".tw-code-emphasis")?.textContent).toBe("three");
});
