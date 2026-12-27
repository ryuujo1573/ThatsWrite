import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installedPackages } from "./plugin-storage.js";
import { usePluginLibrary } from "./use-plugin-library.js";

const math = "math-block";
const lint = "markdown-lint";
const packages = [math, lint].map((id) => ({
  id,
  cache: "thatswrite-plugin-" + id + "-0123456789abcdef0123",
  bytes: 1,
  assets: [
    {
      path: "/assets/" + id + ".js",
      bytes: 1,
      integrity: "sha256-LXEWQrcmsEQBYnyp+6wy9chTD7GQPMTbAiWHF5IaSIE=",
    },
  ],
}));
const entries = [
  { plugin: { name: "outline" } },
  ...packages.map(({ id }) => ({ plugin: { name: id }, download: true })),
];
const files = new Map<string, Request[]>();
const download = vi.fn(async (name: string, requests: Request[]) => {
  files.set(name, requests);
});
const remove = vi.fn(async (name: string) => files.delete(name));
let root: Root;
let library: ReturnType<typeof usePluginLibrary>;
const enabled = () => library.plugins.map((plugin) => plugin.name);

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("BroadcastChannel", undefined);
  vi.stubGlobal("caches", {
    has: async (name: string) => files.has(name),
    delete: remove,
    open: async (name: string) => ({
      keys: async () => files.get(name) ?? [],
      match: async (input: Request | string) => {
        const key = typeof input === "string" ? new URL(input, location.origin).href : input.url;
        return files.get(name)?.some((request) => request.url === key)
          ? new Response("x")
          : undefined;
      },
      addAll: (requests: Request[]) => download(name, requests),
    }),
  });
  root = createRoot(document.createElement("div"));
});

afterEach(() => {
  act(() => root.unmount());
  files.clear();
  localStorage.clear();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function load() {
  const initial = { packages, installed: await installedPackages(packages) };
  function Probe() {
    library = usePluginLibrary(entries, initial);
    return null;
  }
  act(() => root.render(<Probe />));
}

it("gates a new package above 50 KB even without an explicit download flag", async () => {
  const packagesBySize = packages.map((item, index) => ({ ...item, bytes: 50 * 1024 + index }));
  const initial = { packages: packagesBySize, installed: [], development: true };
  const registry = packages.map(({ id }) => ({ plugin: { name: id } }));
  function Probe() {
    library = usePluginLibrary(registry, initial);
    return null;
  }
  act(() => root.render(<Probe />));
  expect(enabled()).toEqual([math]);
  expect(library.missing).toEqual([lint]);
  expect(download).not.toHaveBeenCalled();
  await act(() => library.install(lint));
  expect(enabled()).toEqual([math, lint]);
  await act(() => library.remove(lint));
  expect(enabled()).toEqual([math]);
  expect(library.missing).toEqual([lint]);
});

it("keeps saved preferences gated by actual files after reload and eviction", async () => {
  await load();
  await act(() => library.install(math));
  expect(enabled()).toEqual(["outline", math]);
  await load();
  expect(enabled()).toEqual(["outline", math]);
  files.clear();
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(library.missing).toContain(math);
  expect(enabled()).toEqual(["outline"]);
  await load();
  expect(enabled()).toEqual(["outline"]);
  expect(download).toHaveBeenCalledTimes(1);
});

it("retries an unavailable catalog in place and keeps the editor preferences", async () => {
  const startup = { packages: [], installed: [], unavailable: true };
  function Probe() {
    library = usePluginLibrary(entries, startup);
    return null;
  }
  vi.stubEnv("DEV", false);
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(Response.json(packages)),
  );
  act(() => root.render(<Probe />));
  act(() => library.clear());
  await act(() => library.retryStorage());
  expect(library.unavailable).toBe(true);
  await act(() => library.retryStorage());
  expect(library.unavailable).toBe(false);
  expect(library.packages.size).toBe(2);
  expect(library.problem).toBeUndefined();
  expect(enabled()).toEqual([]);
  expect(download).not.toHaveBeenCalled();
});

it("keeps successful downloads on partial failure, retries only missing files and preserves switches", async () => {
  await load();
  act(() => library.clear());
  download.mockRejectedValueOnce(new Error("Network error"));
  await act(() => library.installAll());
  expect(library.problem).toBe("download");
  expect(library.busy).toBeUndefined();
  expect(library.missing).toEqual([math]);
  expect(await installedPackages(packages)).toEqual([lint]);
  expect(enabled()).toEqual([]);
  await act(() => library.installAll());
  expect(library.problem).toBeUndefined();
  expect(library.missing).toEqual([]);
  expect(await installedPackages(packages)).toEqual([math, lint]);
  expect(download).toHaveBeenCalledTimes(3);
  await load();
  expect(enabled()).toEqual([]);
});

it("preserves a second window's updated preferences while an install is in progress", async () => {
  await load();
  const key = "thatswrite:plugins:v1";
  download.mockImplementationOnce(async (name, requests) => {
    localStorage.setItem(key, JSON.stringify([]));
    window.dispatchEvent(new StorageEvent("storage", { key, newValue: "[]" }));
    files.set(name, requests);
  });
  await act(() => library.install(math));
  expect(enabled()).toEqual([math]);
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual([math]);
  localStorage.setItem(key, JSON.stringify([lint]));
  act(() => {
    window.dispatchEvent(new StorageEvent("storage", { key }));
  });
  expect(enabled()).toEqual([]);
  expect(download).toHaveBeenCalledTimes(1);
});

it("does not enable incomplete installs or disable a plugin until removal is verified", async () => {
  await load();
  download.mockResolvedValueOnce(undefined);
  await act(() => library.install(math));
  expect(library.problem).toBe("download");
  expect(enabled()).toEqual(["outline"]);
  expect(library.installed).toEqual([]);
  await act(() => library.install(math));
  remove.mockResolvedValueOnce(false);
  await act(() => library.remove(math));
  expect(library.problem).toBe("remove");
  expect(enabled()).toContain(math);
  expect(await installedPackages(packages)).toEqual([math]);
  await act(() => library.remove(math));
  expect(library.problem).toBeUndefined();
  expect(enabled()).not.toContain(math);
  expect(files.size).toBe(0);
  await act(() => library.installAll());
  await load();
  expect(enabled()).toEqual(["outline"]);
});
