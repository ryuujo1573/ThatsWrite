import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderMermaid } from "../plugins/mermaid-renderer.js";

const url = "data:image/svg+xml;charset=utf-8,%3Csvg%2F%3E";
const workers: TestWorker[] = [];

class TestWorker {
  constructor() {
    workers.push(this);
  }
  onmessage?: (event: MessageEvent) => void;
  onerror?: () => void;
  postMessage = vi.fn();
  terminate = vi.fn();
  reply(data: unknown) {
    this.onmessage!(new MessageEvent("message", { data }));
  }
}

beforeEach(() => {
  workers.length = 0;
  vi.useFakeTimers();
  vi.stubGlobal("Worker", TestWorker);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("skips stale jobs, shares one worker across panes and releases it after idle", async () => {
  const doc = document.implementation.createHTMLDocument();
  const controller = new AbortController();
  const first = renderMermaid("first", doc, false);
  const stale = renderMermaid("removed", doc, false, controller.signal);
  const next = renderMermaid("visible", doc, true);
  controller.abort();
  await vi.advanceTimersByTimeAsync(0);
  expect(workers).toHaveLength(1);
  const worker = workers[0]!;
  expect(worker.postMessage).toHaveBeenCalledExactlyOnceWith({ source: "first", dark: false });
  worker.reply(url);
  await expect(first).resolves.toBe(url);
  await expect(stale).rejects.toMatchObject({ name: "AbortError" });
  await vi.advanceTimersByTimeAsync(0);
  expect(worker.postMessage).toHaveBeenCalledTimes(2);
  expect(worker.postMessage).toHaveBeenLastCalledWith({ source: "visible", dark: true });
  worker.reply(url);
  await expect(next).resolves.toBe(url);
  expect(worker.terminate).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(worker.terminate).toHaveBeenCalledOnce();
});

it.each(["timeout", "error"])(
  "restarts after a worker %s and rejects non-SVG replies",
  async (failure) => {
    const doc = document.implementation.createHTMLDocument();
    const first = expect(renderMermaid("failed", doc, false)).rejects.toThrow("interrupted");
    const second = renderMermaid("unexpected", doc, false);
    const third = renderMermaid("valid", doc, false);
    await vi.advanceTimersByTimeAsync(0);
    if (failure === "timeout") await vi.advanceTimersByTimeAsync(8_000);
    else workers[0]!.onerror!();
    await first;
    await vi.advanceTimersByTimeAsync(0);
    expect(workers[0]!.terminate).toHaveBeenCalledOnce();
    expect(workers).toHaveLength(2);
    workers[1]!.reply("https://example.invalid/mermaid.svg");
    await expect(second).rejects.toThrow("Invalid Mermaid diagram");
    await vi.advanceTimersByTimeAsync(0);
    workers[1]!.reply(url);
    await expect(third).resolves.toBe(url);
    await vi.runAllTimersAsync();
  },
);
