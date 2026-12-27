// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  docPath,
  MAX_ARCHIVE,
  MAX_ATTACHMENT,
  MAX_MARKDOWN,
  QUOTA,
  type Entry,
  type Library,
} from "../shared/model.js";
import { prepareBackup, BackupError } from "./backup.js";

const note: Entry = {
  id: "doc",
  owner: "me",
  role: "owner",
  title: "笔记",
  kind: "markdown",
  version: 1,
  trashed: false,
  updated: 1,
  bytes: 120,
  requests: 0,
  starred: false,
};
const sealed: Entry = { ...note, id: "sealed", kind: "vault", title: "private-title" };
const asset = { id: "logo", name: "图 (1).png", bytes: 3, mediaType: "image/png" };
const envelope = '{"payload":{"ciphertext":"opaque"}}';
const path = docPath(note);
const markdown = "# Hello\n![x](" + path + "/assets/logo/inline)\n";
const library: Library = {
  quota: QUOTA,
  used: 300,
  documents: [
    note,
    sealed,
    { ...note, id: "trash", trashed: true },
    { ...note, id: "else", owner: "other", role: "viewer" },
  ],
};
const extras = {
  notes: ["private-comments"],
  revisions: ["old-text"],
  recoveryCode: "secret-code",
};
const fixture = () =>
  new Map<string, unknown>([
    ["/api/session", { user: { id: "me" } }],
    ["/api/library?owned=1", library],
    [path + "/summary", { ...note, assets: [asset], ...extras }],
    [path + "/export", markdown],
    [path + "/assets/logo", new Uint8Array([0, 255, 1])],
    [docPath(sealed) + "/summary", { ...sealed, assets: [] }],
    [docPath(sealed) + "/vault", { ...sealed, envelope, ...extras }],
  ]);
let responses: Map<string, unknown>;
let controller: AbortController;
const progress = vi.fn();
const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const backup = () => prepareBackup("me", controller.signal, progress);
beforeEach(() => {
  controller = new AbortController();
  responses = fixture();
  progress.mockReset();
  vi.stubGlobal(
    "fetch",
    fetchMock.mockReset().mockImplementation(async (url) => {
      const value = responses.get(url);
      if (value === undefined) throw new Error("Unexpected request");
      if (value instanceof Response) return value;
      if (typeof value === "string") return new Response(value);
      if (value instanceof Uint8Array) return new Response(value.slice());
      return Response.json(value);
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  for (const [url, init] of fetchMock.mock.calls) {
    expect(init.method ?? "GET").toBe("GET");
    expect(init.signal).toBe(controller.signal);
    expect(url).not.toBe("/api/library");
  }
});

// Inspect the actual uncompressed ZIP central directory and its local payloads.
async function contents(blob: Blob) {
  const data = await blob.arrayBuffer();
  const view = new DataView(data);
  const u16 = (at: number) => view.getUint16(at, true);
  const u32 = (at: number) => view.getUint32(at, true);
  const end = data.byteLength - 22;
  expect(u32(end)).toBe(0x06054b50);
  const files = new Map<string, Uint8Array>();
  let cursor = u32(end + 16);
  for (let i = 0; i < u16(end + 10); i++) {
    expect(u32(cursor)).toBe(0x02014b50);
    expect(u16(cursor + 10)).toBe(0);
    const length = u16(cursor + 28);
    const name = new TextDecoder("utf-8", { fatal: true }).decode(
      new Uint8Array(data, cursor + 46, length),
    );
    const local = u32(cursor + 42);
    expect(u32(local)).toBe(0x04034b50);
    files.set(
      name,
      new Uint8Array(data, local + 30 + u16(local + 26) + u16(local + 28), u32(cursor + 24)),
    );
    cursor += 46 + length + u16(cursor + 30) + u16(cursor + 32);
  }
  expect(cursor).toBe(end);
  return files;
}

describe("prepareBackup", () => {
  it("packages current Markdown, linked assets and only the original sealed envelope", async () => {
    const { blob, documents, files } = await backup();
    expect([documents, files]).toEqual([2, 3]);
    expect(blob.type).toBe("application/zip");
    const entries = await contents(blob);
    expect([...entries.keys()]).toEqual([
      "笔记-doc/笔记.md",
      "笔记-doc/assets/logo-图 (1).png",
      "sealed.twvault",
    ]);
    expect(new TextDecoder().decode(entries.get("笔记-doc/笔记.md"))).toBe(
      "# Hello\n![x](assets/logo-%E5%9B%BE%20%281%29.png)\n",
    );
    expect(entries.get("笔记-doc/assets/logo-图 (1).png")).toEqual(new Uint8Array([0, 255, 1]));
    expect(new TextDecoder().decode(entries.get("sealed.twvault"))).toBe(
      JSON.stringify({ accountId: "me", documentId: "sealed", envelope }),
    );
    expect(progress.mock.calls).toEqual([
      [0, 3],
      [1, 3],
      [2, 3],
      [3, 3],
    ]);
    const calls = fetchMock.mock.calls.map(([url]) => url);
    expect(calls.filter((url) => url === "/api/library?owned=1")).toHaveLength(2);
    expect(calls.filter((url) => url === path + "/summary")).toHaveLength(2);
    expect(calls.at(-1)).toBe("/api/session");
    expect(calls.every((url) => responses.has(url))).toBe(true);
  });

  it("allows a blank Markdown file and reordered indexes", async () => {
    responses.set(path + "/export", "");
    progress.mockImplementationOnce(() =>
      responses.set("/api/library?owned=1", {
        ...library,
        documents: [...library.documents].reverse(),
      }),
    );
    const { blob } = await backup();
    expect((await contents(blob)).get("笔记-doc/笔记.md")?.length).toBe(0);
  });

  it("rejects an empty owned library even if it lists shared or deleted files", async () => {
    responses.set("/api/library?owned=1", { ...library, documents: library.documents.slice(2) });
    const error = await backup().catch((reason) => reason);
    expect(error).toBeInstanceOf(BackupError);
    expect(error.code).toBe("empty");
    expect(progress).not.toHaveBeenCalled();
  });

  it.each([
    { incomplete: true },
    { nextCursor: "more" },
    { used: QUOTA + 1 },
    { documents: [note, note] },
  ])("stops before reading a partial or invalid index %#", async (patch) => {
    responses.set("/api/library?owned=1", { ...library, ...patch });
    await expect(backup()).rejects.toMatchObject({ code: "incomplete" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("checks identity before reading document metadata", async () => {
    responses.set("/api/session", { user: null });
    await expect(backup()).rejects.toMatchObject({ code: "changed" });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it.each([
    ["account", "/api/session", { user: { id: "other" } }],
    ["deleted", "/api/library?owned=1", { ...library, documents: [note] }],
    [
      "trashed",
      "/api/library?owned=1",
      { ...library, documents: [note, { ...sealed, trashed: true }] },
    ],
    [
      "new document",
      "/api/library?owned=1",
      { ...library, documents: [note, sealed, { ...note, id: "another" }] },
    ],
    [
      "index version",
      "/api/library?owned=1",
      { ...library, documents: [{ ...note, version: 2 }, sealed] },
    ],
    ["asset metadata", path + "/summary", { ...note, assets: [{ ...asset, name: "renamed" }] }],
    ["asset replaced", path + "/summary", { ...note, assets: [{ ...asset, id: "new" }] }],
    ["asset dropped", path + "/summary", { ...note, assets: [] }],
    ["updated summary", path + "/summary", { ...note, version: 2, assets: [asset] }],
    ["lost ownership", path + "/summary", { ...note, role: "viewer", assets: [asset] }],
  ] as const)("discards an otherwise complete ZIP after a change to %s", async (_, url, value) => {
    progress.mockImplementationOnce(() => responses.set(url, value));
    await expect(backup()).rejects.toMatchObject({ code: "changed" });
    expect(progress).not.toHaveBeenCalledWith(3, 3);
  });

  it("rejects an incomplete final index", async () => {
    progress.mockImplementationOnce(() =>
      responses.set("/api/library?owned=1", { ...library, incomplete: true }),
    );
    await expect(backup()).rejects.toMatchObject({ code: "incomplete" });
    expect(progress).not.toHaveBeenCalledWith(3, 3);
  });

  it("rejects duplicate portable file paths before requesting contents", async () => {
    const other = { ...sealed, id: sealed.id.toUpperCase() };
    responses.set("/api/library?owned=1", { ...library, documents: [sealed, other] });
    responses.set(docPath(other) + "/summary", { ...other, assets: [] });
    await expect(backup()).rejects.toMatchObject({ code: "incomplete" });
    expect(fetchMock.mock.calls.some(([url]) => url.endsWith("/vault"))).toBe(false);
  });

  it.each([
    [path + "/assets/logo", new Uint8Array([1, 2])],
    [path + "/export", new Response("short", { headers: { "Content-Length": "8" } })],
    [path + "/export", new Response("partial", { status: 206 })],
    [path + "/export", new Uint8Array([255])],
    [path + "/export", "a".repeat(MAX_MARKDOWN + 1)],
    [path + "/summary", { ...note, assets: [{ ...asset, bytes: MAX_ATTACHMENT + 1 }] }],
    [docPath(sealed) + "/vault", { ...sealed, envelope: "x".repeat(MAX_ARCHIVE + 1) }],
    [docPath(sealed) + "/vault", new Response(null, { status: 503 })],
  ] as const)(
    "never succeeds after a truncated, invalid or oversized read %#",
    async (url, value) => {
      responses.set(url, value);
      await expect(backup()).rejects.toMatchObject({ code: "incomplete" });
      expect(progress).not.toHaveBeenCalledWith(3, 3);
    },
  );

  it("rejects an archive served for a different document", async () => {
    responses.set(docPath(sealed) + "/vault", { ...sealed, id: "other", envelope });
    await expect(backup()).rejects.toMatchObject({ code: "changed" });
  });

  it("never reads subsequent files when cancelled between ZIP entries", async () => {
    progress.mockImplementation((done: number) => {
      if (done === 1) controller.abort();
    });
    await expect(backup()).rejects.toMatchObject({ name: "AbortError" });
    expect(
      fetchMock.mock.calls.some(([url]) => url.endsWith("/assets/logo") || url.endsWith("/vault")),
    ).toBe(false);
  });
  it("performs no requests if already aborted", async () => {
    controller.abort();
    await expect(backup()).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
