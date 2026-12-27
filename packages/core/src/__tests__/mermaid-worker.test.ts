// @vitest-environment node
import { afterAll, beforeAll, expect, it, vi } from "vitest";

// Run the real Mermaid engine without a DOM. The only stub is the worker port.
const port = {
  onmessage: undefined as
    | undefined
    | ((event: { data: { source: string; dark: boolean } }) => Promise<void>),
  postMessage: vi.fn<(result: string | null) => void>(),
};

beforeAll(async () => {
  vi.stubGlobal("self", port);
  await import("../plugins/mermaid-worker.js");
});

afterAll(() => vi.unstubAllGlobals());

async function render(source: string, dark = false) {
  port.postMessage.mockClear();
  await port.onmessage!({ data: { source, dark } });
  expect(port.postMessage).toHaveBeenCalledOnce();
  const result = port.postMessage.mock.calls[0]![0];
  if (result === null) return null;
  const prefix = "data:image/svg+xml;charset=utf-8,";
  expect(result.startsWith(prefix)).toBe(true);
  return decodeURIComponent(result.slice(prefix.length));
}

it.each([
  ["flowchart LR\nA[开始] --> B[完成]", "flowchart"],
  ["sequenceDiagram\n作者->>编辑器: 保存", "sequence"],
  ["stateDiagram-v2\n[*] --> 草稿", "stateDiagram"],
])("renders a standalone, intrinsically sized Chinese diagram for %s", async (source, type) => {
  const svg = await render(source);
  expect(svg).toMatch(/^<svg width="\d+(?:\.\d+)?" height="\d+(?:\.\d+)?"/);
  expect(svg).toContain(`aria-roledescription="${type}"`);
  expect(svg).toMatch(/[\u4e00-\u9fff]/);
  expect(svg).toContain("</svg>");
});

it("keeps document directives from enabling HTML, images and clickable links", async () => {
  const svg = await render(
    [
      '%%{init: {"securityLevel":"loose", "imageLabels":true}}%%',
      "flowchart TD",
      "A[\"<img src='https://example.invalid/icon.png'/>\"] --> B[结束]",
      'click A "https://example.invalid/visit"',
    ].join("\n"),
  );
  expect(svg).toContain("结束");
  expect(svg).not.toMatch(/<(?:script|foreignObject|img|image|iframe|a)\b/i);
});

it("recovers after invalid or oversized input without returning source in a diagnostic", async () => {
  expect(await render("not a diagram")).toBeNull();
  const diagram = "graph TD\nA --> B";
  expect(await render((diagram + "\n%% ").padEnd(16_385, "x"))).toBeNull();
  const light = await render(diagram);
  const dark = await render(diagram, true);
  expect(light).toContain("<svg");
  expect(dark).toContain("<svg");
  expect(dark).not.toBe(light);
});
