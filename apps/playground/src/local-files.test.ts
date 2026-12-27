import { describe, expect, it, vi } from "vitest";
import { localLink, parseOpenRequest } from "./file-links.js";
import {
  droppedFile,
  encodeMarkdown,
  markdownOf,
  pickerCancelled,
  readMarkdown,
  writeMarkdown,
} from "./local-files.js";

function disk(initial: string) {
  let content = initial;
  let staged = "";
  const stream = {
    write: vi.fn(async (text: string) => {
      staged = text;
    }),
    close: vi.fn(async () => {
      content = staged;
    }),
    abort: vi.fn(async () => {}),
  };
  const handle = {
    name: "文稿.md",
    kind: "file",
    getFile: async () => new File([content], "文稿.md"),
    createWritable: vi.fn(async () => stream),
    isSameEntry: async () => true,
  } as unknown as FileSystemFileHandle;
  return {
    handle,
    stream,
    change: (text: string) => {
      content = text;
    },
    read: () => content,
  };
}

describe("Local Markdown", () => {
  it.each(["\n", "\r\n", "\r"])("preserves UTF-8 BOM, trailing newline and %j", async (eol) => {
    const target = disk("\uFEFF# 一" + eol);
    const file = await readMarkdown(target.handle);
    expect(markdownOf(file.raw)).toBe("# 一\n");
    const saved = await writeMarkdown(target.handle, "# 二\n", file);
    expect(target.read()).toBe("\uFEFF# 二" + eol);
    expect(saved.raw).toBe(target.read());
    expect(encodeMarkdown("", saved.raw)).toBe("\uFEFF");
  });

  it("rejects invalid UTF-8, binary content and unsupported extensions", async () => {
    await expect(readMarkdown(new File([new Uint8Array([255])], "test.md"))).rejects.toThrow(
      "UTF-8",
    );
    await expect(readMarkdown(new File(["a\0b"], "test.md"))).rejects.toThrow("UTF-8");
    await expect(readMarkdown(new File([""], "test.md.exe"))).rejects.toThrow("Markdown");
  });

  it("blocks Save As to the same externally modified entry, even at the same byte length", async () => {
    const target = disk("aaa");
    const file = await readMarkdown(target.handle);
    target.change("bbb");
    await expect(writeMarkdown({ ...target.handle }, "ccc", file)).rejects.toThrow("未覆盖");
    expect(target.handle.createWritable).not.toHaveBeenCalled();
    expect(target.read()).toBe("bbb");
  });

  it("aborts a staged write when disk changes during the prompt", async () => {
    const target = disk("aaa");
    const file = await readMarkdown(target.handle);
    target.stream.write.mockImplementationOnce(async () => target.change("external"));
    await expect(writeMarkdown(target.handle, "new", file)).rejects.toThrow("未覆盖");
    expect(target.stream.abort).toHaveBeenCalledOnce();
    expect(target.stream.close).not.toHaveBeenCalled();
    expect(target.read()).toBe("external");
  });

  it("does not report a failed write or failed readback as saved", async () => {
    const target = disk("old");
    const file = await readMarkdown(target.handle);
    const error = new DOMException("blocked", "AbortError");
    expect(pickerCancelled(error)).toBeUndefined();
    target.stream.write.mockRejectedValueOnce(error);
    await expect(writeMarkdown(target.handle, "edit", file)).rejects.toBe(error);
    expect(target.stream.abort).toHaveBeenCalledOnce();
    target.stream.close.mockResolvedValueOnce();
    await expect(writeMarkdown(target.handle, "edit", file)).rejects.toThrow("校验失败");
    expect(file.raw).toBe("old");
  });

  it("uses the drop handle when available and falls back to a copy", async () => {
    const file = new File(["# hello"], "hello.md");
    const { handle } = disk("hello");
    const data = {
      files: [file],
      items: [{ kind: "file", getAsFileSystemHandle: async () => handle }],
    };
    expect(await droppedFile(data as unknown as DataTransfer)).toBe(handle);
    data.items = [];
    expect(await droppedFile(data as unknown as DataTransfer)).toBe(file);
  });
});

describe("Private file links", () => {
  const toUrl = (scheme: string) =>
    new URL("https://example.org/#protocol=" + encodeURIComponent(scheme));
  it("decodes a space, plus, percent and fragment in paths exactly once", () => {
    const name = "草稿 + #1 %20.md";
    const path = "/Users/test/Library/Application Support/" + name;
    const expected = { kind: "path", path, name };
    const encoded = encodeURIComponent(path);
    expect(parseOpenRequest(new URL("https://example.org/#open=" + encoded))).toEqual(expected);
    expect(parseOpenRequest(toUrl("web+thatswrite://open?path=" + encoded))).toEqual(expected);
    expect(parseOpenRequest(toUrl("web+thatswrite://open"))).toEqual({ kind: "pick" });
  });

  it("round-trips opaque links without sending a local path to the origin", () => {
    const id = crypto.randomUUID();
    const url = new URL(localLink(id, false));
    expect(url.search).toBe("");
    expect(parseOpenRequest(url)).toEqual({ kind: "link", id });
    expect(parseOpenRequest(toUrl(localLink(id, true)))).toEqual({ kind: "link", id });
    expect(parseOpenRequest(new URL("https://example.org/?doc=guide#heading"))).toBeUndefined();
  });

  it.each([
    "https://open?path=foo.md",
    "web+thatswrite://delete?path=foo.md",
    "web+thatswrite://user@open?path=foo.md",
    "web+thatswrite://open?path=../foo.md",
    "web+thatswrite://open?path=https://evil.example/foo.md",
    "web+thatswrite://open?path=foo.md&path=bar.md",
    "web+thatswrite://open?id=wrong",
    "web+thatswrite://open?path=foo%00.md",
  ])("rejects untrusted action %s", (scheme) => {
    expect(() => parseOpenRequest(toUrl(scheme))).toThrow();
  });
});
