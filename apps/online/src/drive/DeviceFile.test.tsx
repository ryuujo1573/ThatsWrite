import { EditorView } from "@codemirror/view";
import { undo } from "@codemirror/commands";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { downloadBlob } from "../client/download.js";
import { MAX_ATTACHMENT } from "../shared/model.js";
import { DeviceFile } from "./DeviceFile.js";

vi.mock("../client/download.js", () => ({ downloadBlob: vi.fn() }));
const download = vi.mocked(downloadBlob);
const plugins = [
  { name: "private-drive", allowImagePreview: () => false, allowCodeHighlight: false },
];
// TextEncoder may come from Node, while File.arrayBuffer() belongs to the DOM.
const bytes = (text: string) => new Uint8Array(new TextEncoder().encode(text));
let root: Root;
let host: HTMLDivElement;
const input = () => host.querySelector<HTMLInputElement>('input[type="file"]')!;
const dialog = () => document.querySelector<HTMLElement>(".od-device-dialog");
const editor = () => EditorView.findFromDOM(document.querySelector<HTMLElement>(".cm-content")!)!;
function render(account: string) {
  return act(async () => {
    root.render(<DeviceFile key={account} plugins={plugins} />);
  });
}
async function choose(file?: File) {
  await act(async () => {
    const control = input();
    Object.defineProperty(control, "files", { value: file ? [file] : [], configurable: true });
    control.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
async function click(label: string) {
  const button = [...document.querySelectorAll("button")].find(
    (b) => b.textContent === label || b.getAttribute("aria-label") === label,
  );
  expect(button).toBeDefined();
  await act(async () => button!.click());
}
function change(text: string, from = 0, to = editor().state.doc.length) {
  act(() => editor().dispatch({ changes: { from, to, insert: text } }));
}
async function downloaded() {
  const [data] = download.mock.calls.at(-1)!;
  return new Uint8Array(await data.arrayBuffer());
}
function protectedPage() {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}
function slow() {
  let resolve!: (buffer: ArrayBuffer) => void;
  const file = new File(["old"], "old.md");
  const pending = new Promise<ArrayBuffer>((done) => {
    resolve = done;
  });
  vi.spyOn(file, "arrayBuffer").mockReturnValue(pending);
  return { file, finish: () => act(async () => resolve(bytes("old").buffer)) };
}

beforeAll(() => {
  // jsdom lacks the range geometry that CodeMirror requests on animation frames.
  if (typeof Range.prototype.getClientRects === "function") return;
  Range.prototype.getClientRects = () => document.body.getClientRects();
  Range.prototype.getBoundingClientRect = () => document.body.getBoundingClientRect();
  return () => {
    Reflect.deleteProperty(Range.prototype, "getClientRects");
    Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
  };
});
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unexpected network")));
  vi.spyOn(Storage.prototype, "setItem");
  vi.spyOn(window, "confirm").mockReturnValue(false);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await render("one");
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  expect(fetch).not.toHaveBeenCalled();
  expect(Storage.prototype.setItem).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  download.mockReset();
});

describe("DeviceFile", () => {
  it("uses one native button and a single hidden picker, with no side effect on cancel", async () => {
    expect(host.querySelectorAll("button")).toHaveLength(1);
    expect(host.querySelector("button")?.tabIndex).toBe(0);
    expect(input().hidden).toBe(true);
    expect(input().accept).toBe(".md,.markdown,.mdown,.mkd");
    const open = vi.spyOn(input(), "click").mockImplementation(() => {});
    await click("从设备打开 Markdown");
    expect(open).toHaveBeenCalledOnce();
    await choose();
    expect(dialog()).toBeNull();
    expect(download).not.toHaveBeenCalled();
  });

  it.each([
    [".md", "\n"],
    [".MARKDOWN", "\r\n"],
    [".mdown", "\r"],
    [".mkd", "\r\n"],
  ])("preserves BOM and %s line breaks on edits and undo", async (ext, eol) => {
    const raw = "\uFEFF甲" + eol + "乙" + eol;
    await choose(new File([raw], "示例" + ext));
    expect(dialog()?.textContent).toContain("示例" + ext);
    expect(editor().state.doc.toString()).toBe("甲\n乙\n");
    await click("下载副本");
    expect(await downloaded()).toEqual(bytes(raw));
    expect(download.mock.calls[0]?.[1]).toBe("示例-副本" + ext);
    change("new\nline\n");
    await click("下载副本");
    expect(await downloaded()).toEqual(bytes("\uFEFFnew" + eol + "line" + eol));
    act(() => {
      undo(editor());
    });
    expect(protectedPage()).toBe(false);
    await click("下载副本");
    expect(await downloaded()).toEqual(bytes(raw));
  });

  it("keeps untouched mixed line endings and no trailing newline after inserting lines", async () => {
    const raw = "a\r\nb\nc\rd";
    await choose(new File([raw], "mixed.md"));
    await click("下载副本");
    expect(await downloaded()).toEqual(bytes(raw));
    change("x\n", 0, 0);
    await click("下载副本");
    expect(await downloaded()).toEqual(bytes("x\r\na\r\nb\nc\rd"));
    change("", 0, 2);
    await click("下载副本");
    expect(await downloaded()).toEqual(bytes(raw));
  });

  it("supports empty files and does not write a BOM by default", async () => {
    await choose(new File([], "empty.md"));
    await click("下载副本");
    expect(await downloaded()).toHaveLength(0);
    change("新文件\n");
    const key = new KeyboardEvent("keydown", {
      key: "s",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    await act(async () => {
      editor().contentDOM.dispatchEvent(key);
    });
    expect(key.defaultPrevented).toBe(true);
    expect(await downloaded()).toEqual(bytes("新文件\n"));
  });

  it("restores the exact deleted separator when undo leaves other changes in place", async () => {
    await choose(new File(["a\r\nb\nc\rd"], "mixed.md"));
    change("A", 0, 1);
    change("", 3, 4);
    act(() => {
      undo(editor());
    });
    expect(editor().state.doc.toString()).toBe("A\nb\nc\nd");
    await click("下载副本");
    expect(await downloaded()).toEqual(bytes("A\r\nb\nc\rd"));
  });

  it("switches the same CodeMirror instance between three offline modes without images", async () => {
    const raw = "# title\n\n![image](https://invalid.example/image)\n\n~~~ts\nlet x = 1;\n~~~";
    await choose(new File([raw], "test.md"));
    const view = editor();
    for (const mode of ["live", "source", "pure"]) {
      await act(async () =>
        dialog()!
          .querySelector<HTMLButtonElement>('button[data-mode="' + mode + '"]')!
          .click(),
      );
      expect(dialog()?.querySelector(".tw-editor")?.getAttribute("data-mode")).toBe(mode);
      expect(editor()).toBe(view);
      expect(view.state.doc.toString()).toBe(raw);
      // CodeMirror uses empty img.cm-widgetBuffer elements for cursor navigation.
      expect(dialog()?.querySelector("img[src], img[srcset], .tw-image-card")).toBeNull();
    }
    await click("关闭设备文件");
    expect(window.confirm).not.toHaveBeenCalled();
    expect(dialog()).toBeNull();
  });

  it("keeps modified link clicks on the device page", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    await choose(new File(["Title\n\n[external](https://invalid.example)"], "links.md"));
    await act(async () => {
      dialog()!
        .querySelector("[data-tw-href]")!
        .dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, metaKey: true }));
    });
    expect(open).not.toHaveBeenCalled();
    expect(dialog()?.textContent).toContain("不打开外部链接");
  });

  it("protects drafts on Escape, close and navigation, including unverified downloads", async () => {
    await choose(new File(["before"], "file.md"));
    expect(protectedPage()).toBe(false);
    change("later");
    expect(protectedPage()).toBe(true);
    await act(async () => {
      editor().contentDOM.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
    expect(window.confirm).toHaveBeenCalledOnce();
    expect(editor().state.doc.toString()).toBe("later");
    await click("下载副本");
    expect(protectedPage()).toBe(true);
    await click("关闭设备文件");
    expect(window.confirm).toHaveBeenLastCalledWith(expect.stringContaining("确认副本"));
    expect(editor().state.doc.toString()).toBe("later");
    vi.mocked(window.confirm).mockReturnValue(true);
    await click("关闭设备文件");
    expect(dialog()).toBeNull();
    expect(protectedPage()).toBe(false);
  });

  it("retains the draft if download fails or an invalid selection arrives", async () => {
    await choose(new File(["before"], "file.md"));
    change("kept");
    download.mockImplementationOnce(() => {
      throw new Error("denied");
    });
    await click("下载副本");
    expect(dialog()?.querySelector('[role="alert"]')?.textContent).toContain("无法下载");
    await choose(new File([new Uint8Array([255])], "bad.md"));
    expect(editor().state.doc.toString()).toBe("kept");
    expect(protectedPage()).toBe(true);
    await click("下载副本");
    expect(await downloaded()).toEqual(bytes("kept"));
  });

  it("rejects invalid encoding, NUL, incorrect extensions, unreadable or oversized inputs before opening", async () => {
    const denied = new File(["file"], "denied.md");
    vi.spyOn(denied, "arrayBuffer").mockRejectedValue(new Error("no access"));
    const short = new File(["file"], "short.md");
    vi.spyOn(short, "arrayBuffer").mockResolvedValue(new ArrayBuffer(1));
    const large = new File([], "large.md");
    Object.defineProperty(large, "size", { value: MAX_ATTACHMENT + 1 });
    const read = vi.spyOn(large, "arrayBuffer");
    for (const file of [
      new File([new Uint8Array([255])], "bad.md"),
      new File(["\0"], "binary.md"),
      new File(["1"], "bad.md.exe"),
      denied,
      short,
      large,
    ]) {
      await choose(file);
      expect(host.querySelector('[role="alert"]')).not.toBeNull();
      expect(dialog()).toBeNull();
    }
    expect(read).not.toHaveBeenCalled();
    await choose(new File(["ok"], "good.md"));
    expect(editor().state.doc.toString()).toBe("ok");
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it("ignores delayed reads after another choice, account change or pagehide", async () => {
    const first = slow();
    await choose(first.file);
    await choose(new File(["latest"], "latest.md"));
    await first.finish();
    expect(editor().state.doc.toString()).toBe("latest");
    change("private");
    await render("two");
    expect(dialog()).toBeNull();
    expect(protectedPage()).toBe(false);
    const second = slow();
    await choose(second.file);
    await render("three");
    await second.finish();
    expect(dialog()).toBeNull();
    const third = slow();
    await choose(third.file);
    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });
    await third.finish();
    expect(dialog()).toBeNull();
    expect(download).not.toHaveBeenCalled();
  });
});
