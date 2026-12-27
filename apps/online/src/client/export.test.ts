import { afterEach, describe, expect, it, vi } from "vitest";
import { docPath, type Entry } from "../shared/model.js";
import { migrationFiles, relativeMarkdown, safeName } from "./export.js";
import { prepareBackup } from "./backup.js";

const item: Entry = {
  owner: "me",
  id: "00000000-0000-4000-8000-000000000001",
  role: "owner",
  kind: "markdown",
  title: "notes",
  bytes: 20,
  version: 2,
  trashed: false,
  updated: 1,
  requests: 0,
  starred: false,
};
const asset = {
  id: "00000000-0000-4000-8000-000000000002",
  name: "图 片(#1).png",
  mediaType: "image/png",
  bytes: 4,
};
const link = docPath(item) + "/assets/" + asset.id;
afterEach(() => vi.unstubAllGlobals());

describe("portable export paths", () => {
  it.each(["NUL", "con.md", "cOm1", "LPT².log", "AUX .txt", "PRN", "CONOUT$"])(
    "escapes Windows device name %s",
    (name) => {
      expect(safeName(name)).toBe("_" + name);
    },
  );

  it.each([
    "..",
    " . ",
    "../foo/..",
    '/x\\y:*\t"?<>|',
    "\u202Etext.md",
    "bad\ud800name",
    "abc. .",
    "a".repeat(89) + ". more",
  ])("prevents navigation, ambiguous suffixes and malformed Unicode %#", (title) => {
    const name = safeName(title);
    expect(name).not.toMatch(/(^[.\s]|[.\s]$|[\\/:"*?<>|\p{Cc}\p{Bidi_Control}\p{Surrogate}])/u);
    expect(name.length).toBeGreaterThan(0);
  });

  it("rewrites only known Markdown destinations and preserves literal paths", () => {
    const relative = "assets/" + asset.id + "-%E5%9B%BE%20%E7%89%87%28%231%29.png";
    const source =
      "![img](" +
      link +
      "/inline)\n[file](" +
      link +
      ' "caption")\n' +
      link +
      "\n`" +
      link +
      "`\n[x](" +
      link +
      "-other)";
    expect(relativeMarkdown(source, item, [asset])).toBe(
      "![img](" +
        relative +
        ")\n[file](" +
        relative +
        ' "caption")\n' +
        link +
        "\n`" +
        link +
        "`\n[x](" +
        link +
        "-other)",
    );
  });

  it("keeps angle-bracket destinations and reference definitions valid", () => {
    const photo = { ...asset, name: "image.png" };
    const target = "assets/" + photo.id + "-image.png";
    const source = `[download](<${link}>)\n\n![alt][photo]\n\n[photo]: <${link}/inline> "label"`;
    expect(relativeMarkdown(source, item, [photo])).toBe(
      `[download](<${target}>)\n\n![alt][photo]\n\n[photo]: <${target}> "label"`,
    );
  });

  it("keeps full UTF-8 paths bounded and the rewritten destination identical to the archived asset name", async () => {
    const entry = { ...item, title: "🍊".repeat(100) };
    const image = { ...asset, name: "香".repeat(120) + ".png" };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url.endsWith("/summary")
          ? Response.json({ ...entry, assets: [image] })
          : new Response("![x](" + link + "/inline)"),
      ),
    );
    const files = await migrationFiles([entry]);
    for (const file of files) {
      expect(new TextEncoder().encode(file.path).length).toBeLessThanOrEqual(240);
      expect(file.path).not.toMatch(/\p{Surrogate}/u);
    }
    expect(files[1]?.path.endsWith(".png")).toBe(true);
    const text = await (await files[0]!.read()).text();
    const relative = decodeURIComponent(text.slice(5, -1));
    expect(files[0]!.path.split("/")[0] + "/" + relative).toBe(files[1]?.path);
  });

  it.each(["..", "/etc", "abc%2f", "x?query", "dir\\file", "..#", "not\u0000safe"])(
    "rejects an unsafe ID before issuing its request %#",
    async (id) => {
      const fetchMock = vi.fn(async () => Response.json({ ...item, assets: [{ ...asset, id }] }));
      vi.stubGlobal("fetch", fetchMock);
      await expect(migrationFiles([{ ...item, id }])).rejects.toMatchObject({ code: "invalid" });
      await expect(migrationFiles([{ ...item, owner: id }])).rejects.toMatchObject({
        code: "invalid",
      });
      expect(fetchMock).not.toHaveBeenCalled();
      await expect(migrationFiles([item])).rejects.toMatchObject({ code: "verification" });
      expect(fetchMock).toHaveBeenCalledOnce();
    },
  );

  it("works with DOM Blobs and fetch Blobs from different realms", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      switch (url) {
        case "/api/session":
          return Response.json({ user: { id: item.owner } });
        case "/api/library?owned=1":
          return Response.json({ used: 20, quota: 100, documents: [item] });
        case docPath(item) + "/summary":
          return Response.json({ ...item, assets: [asset] });
        case docPath(item) + "/export":
          return new Response("# OK");
        case link:
          return new Response(new Uint8Array([0, 1, 2, 3]));
        default:
          throw new Error("Unexpected request");
      }
    });
    vi.stubGlobal("fetch", fetchMock);
    const { blob, documents, files } = await prepareBackup(
      item.owner,
      new AbortController().signal,
      vi.fn(),
    );
    expect([documents, files]).toEqual([1, 2]);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    expect(bytes.slice(0, 4)).toEqual(new Uint8Array([80, 75, 3, 4]));
    expect(new TextDecoder().decode(bytes)).toContain("# OK");
  });
});
