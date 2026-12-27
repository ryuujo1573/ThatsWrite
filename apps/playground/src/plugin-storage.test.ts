import { createHash, webcrypto } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  installedPackages,
  installPackage,
  loadPluginStorage,
  removePackage,
  validateCatalog,
  type PluginPackage,
} from "./plugin-storage.js";

const integrity = (data: string) => "sha256-" + createHash("sha256").update(data).digest("base64");
const url = (path: string) => new URL(path, location.origin).href;

function makePackage(id: string, ...files: string[]): PluginPackage {
  const assets = files.map((file) => ({
    path: "/assets/" + file,
    bytes: file.length,
    integrity: integrity(file),
  }));
  const version = createHash("sha256").update(JSON.stringify(assets)).digest("hex").slice(0, 20);
  return {
    id,
    cache: "thatswrite-plugin-" + id + "-" + version,
    assets,
    bytes: assets.reduce((sum, asset) => sum + asset.bytes, 0),
  };
}
const diagram = makePackage("mermaid-block", "mermaid-worker.js", "graph.js");
const math = makePackage("math-block", "katex.js");
const catalog = [diagram, math];
const chunk = diagram.assets[1]!;

// Keep actual request keys and bodies. Model Cache.addAll's atomic commit and
// browser SRI check so a missing integrity option or bad response cannot pass.
function cacheStorage() {
  const caches = new Map<string, Map<string, string>>();
  const network = new Map(
    catalog.flatMap((item) =>
      item.assets.map(({ path }) => [url(path), path.slice("/assets/".length)] as const),
    ),
  );
  const addAll = vi.fn(async (requests: Request[], entries: Map<string, string>) => {
    const pending = new Map<string, string>();
    for (const request of requests) {
      const body = network.get(request.url);
      if (body === undefined) throw new TypeError("Network failure");
      if (request.integrity !== integrity(body)) throw new TypeError("Integrity mismatch");
      pending.set(request.url, body);
    }
    for (const [key, body] of pending) entries.set(key, body);
  });
  const storage = {
    has: vi.fn(async (name: string) => caches.has(name)),
    delete: vi.fn(async (name: string) => caches.delete(name)),
    async open(name: string) {
      const entries = caches.get(name) ?? new Map<string, string>();
      caches.set(name, entries);
      return {
        keys: async () => Array.from(entries.keys(), (key) => new Request(key)),
        match: async (input: Request | string) => {
          const key = typeof input === "string" ? url(input) : input.url;
          return entries.has(key) ? new Response(entries.get(key)) : undefined;
        },
        addAll: (requests: Request[]) => addAll(requests, entries),
      };
    },
  };
  vi.stubGlobal("caches", storage);
  return { caches, network, addAll, storage };
}

let disk: ReturnType<typeof cacheStorage>;
beforeEach(() => {
  vi.stubEnv("DEV", false);
  vi.stubGlobal("crypto", webcrypto);
  disk = cacheStorage();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(catalog)),
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("production plugin catalog", () => {
  it("rejects missing, duplicate, empty or mis-sized packages and shared paths", () => {
    expect(validateCatalog(catalog)).toEqual(catalog);
    for (const invalid of [
      null,
      [],
      [diagram, diagram],
      [{ ...diagram, assets: [], bytes: 0 }],
      [{ ...diagram, cache: math.cache }],
      [math, { ...makePackage("math", "other.js"), cache: math.cache }],
      [{ ...diagram, bytes: diagram.bytes + 1 }],
      [diagram, makePackage("code-languages", "graph.js")],
    ])
      expect(() => validateCatalog(invalid)).toThrow();
  });

  it.each([
    { path: "https://other.invalid/app.js" },
    { path: "/assets/../sw.js" },
    { path: "/assets/evil.js?query" },
    { path: "/assets/doc.md" },
    { path: ["/assets/evil.js"] },
    { integrity: [chunk.integrity] },
    { integrity: "sha256-incorrect" },
    { bytes: 0 },
    { bytes: 1.5 },
  ])("rejects invalid asset %j", (change) => {
    const asset = { ...chunk, ...change };
    expect(() => validateCatalog([{ ...diagram, bytes: asset.bytes, assets: [asset] }])).toThrow();
  });

  it("fails closed when the catalog or local caches are unavailable", async () => {
    const unavailable = { packages: [], installed: [], unavailable: true };
    vi.mocked(fetch)
      .mockRejectedValueOnce(new TypeError("Offline"))
      .mockResolvedValueOnce(Response.json(catalog, { status: 503 }))
      .mockResolvedValueOnce(Response.json([diagram, diagram]));
    for (let i = 0; i < 3; i++) expect(await loadPluginStorage()).toEqual(unavailable);
    disk.storage.has.mockRejectedValueOnce(new Error("Storage denied"));
    expect(await loadPluginStorage()).toEqual({ ...unavailable, packages: catalog });
    expect(disk.addAll).not.toHaveBeenCalled();
  });
});

describe("local plugin packages", () => {
  it("serializes concurrent installs and removal under the same package lock", async () => {
    let queue = Promise.resolve<unknown>(undefined);
    const request = vi.fn((name: string, run: () => Promise<unknown>) => {
      expect(name).toBe(diagram.cache);
      queue = queue.then(run);
      return queue;
    });
    vi.stubGlobal("navigator", { locks: { request }, onLine: true });
    await Promise.all([installPackage(diagram), installPackage(diagram), removePackage(diagram)]);
    expect(request).toHaveBeenCalledTimes(3);
    expect(disk.addAll).toHaveBeenCalledTimes(1);
    expect(disk.caches.has(diagram.cache)).toBe(false);
  });

  it("installs one verified batch, survives reload and uses no network for a complete offline cache", async () => {
    expect(await installedPackages(catalog)).toEqual([]);
    expect(disk.caches.size).toBe(0);
    await installPackage(diagram);
    expect(disk.addAll).toHaveBeenCalledTimes(1);
    expect(disk.addAll.mock.calls[0]![0]).toMatchObject(
      diagram.assets.map(({ path, integrity }) => ({
        url: url(path),
        integrity,
        method: "GET",
        mode: "same-origin",
        cache: "no-store",
        redirect: "error",
      })),
    );
    expect(disk.caches.get(diagram.cache)?.get(url(chunk.path))).toBe("graph.js");
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    disk.network.clear();
    await installPackage(diagram);
    expect(await loadPluginStorage()).toEqual({ packages: catalog, installed: [diagram.id] });
    expect(fetch).toHaveBeenCalledWith("/plugin-assets.json", { cache: "no-cache" });
    await expect(installPackage(math)).rejects.toThrow();
    expect(disk.caches.has(math.cache)).toBe(false);
    expect(disk.addAll).toHaveBeenCalledTimes(1);
  });

  it("requires every URL in the current version and repairs an evicted chunk", async () => {
    await installPackage(diagram);
    const next = makePackage(diagram.id, "worker-v2.js");
    expect(await installedPackages([next])).toEqual([]);
    const entries = disk.caches.get(diagram.cache)!;
    entries.delete(url(chunk.path));
    entries.set(url(chunk.path) + "?stale", "graph.js");
    expect((await loadPluginStorage()).installed).toEqual([]);
    await installPackage(diagram);
    expect(disk.addAll).toHaveBeenCalledTimes(2);
    expect((await loadPluginStorage()).installed).toEqual([diagram.id]);
  });

  it("detects a corrupt response at the correct URL even if the length matches", async () => {
    await installPackage(diagram);
    disk.caches.get(diagram.cache)!.set(url(chunk.path), "bad__.js");
    expect((await loadPluginStorage()).installed).toEqual([]);
    await installPackage(diagram);
    expect(disk.addAll).toHaveBeenCalledTimes(2);
    expect((await loadPluginStorage()).installed).toEqual([diagram.id]);
  });

  it.each(["corrupt", "missing", "quota", "incomplete", "damaged write"])(
    "cleans up a %s download and permits retry",
    async (reason) => {
      await installPackage(math);
      const key = url(chunk.path);
      if (reason === "corrupt") disk.network.set(key, "wrong.js");
      if (reason === "missing") disk.network.delete(key);
      if (reason === "quota")
        disk.addAll.mockRejectedValueOnce(new DOMException("Quota", "QuotaExceededError"));
      if (reason === "damaged write")
        disk.addAll.mockImplementationOnce(async ([first], entries) => {
          entries.set(first!.url, "mermaid-worker.js");
          entries.set(key, "bad__.js");
        });
      if (reason === "incomplete")
        disk.addAll.mockImplementationOnce(async ([first], entries) => {
          entries.set(first!.url, "mermaid-worker.js");
        });
      await expect(installPackage(diagram)).rejects.toThrow();
      expect(disk.caches.has(diagram.cache)).toBe(false);
      expect(await installedPackages(catalog)).toEqual([math.id]);
      disk.network.set(key, "graph.js");
      await installPackage(diagram);
      expect(await installedPackages(catalog)).toEqual([diagram.id, math.id]);
    },
  );

  it("verifies deletion, leaves other packages intact and downloads again after removal", async () => {
    await installPackage(diagram);
    await installPackage(math);
    disk.storage.delete.mockResolvedValueOnce(true);
    await expect(removePackage(diagram)).rejects.toThrow();
    expect(await installedPackages(catalog)).toEqual([diagram.id, math.id]);
    await removePackage(diagram);
    await removePackage(diagram);
    expect([...disk.caches.keys()]).toEqual([math.cache]);
    expect((await loadPluginStorage()).installed).toEqual([math.id]);
    await installPackage(diagram);
    expect(disk.addAll).toHaveBeenCalledTimes(3);
    expect((await loadPluginStorage()).installed).toEqual([diagram.id, math.id]);
  });
});
