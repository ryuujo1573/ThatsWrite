// The build owns package membership. Never infer installation from a preference
// bit: eviction, a new deployment or another window can invalidate the bytes.
export interface PluginPackage {
  id: string;
  cache: string;
  bytes: number;
  assets: { path: string; bytes: number; integrity: string }[];
}

export const DOWNLOAD_THRESHOLD = 50 * 1024;

export interface PluginStorage {
  packages: PluginPackage[];
  installed: string[];
  unavailable?: boolean;
  development?: boolean;
}

export function validateCatalog(input: unknown): PluginPackage[] {
  if (!Array.isArray(input) || !input.length) throw new Error("Missing packages");
  const names = new Set<string>();
  const paths = new Set<string>();
  for (const entry of input as PluginPackage[]) {
    if (
      typeof entry?.id !== "string" ||
      !/^[a-z]+(?:-[a-z]+)*$/.test(entry.id) ||
      names.has(entry.id) ||
      typeof entry.cache !== "string" ||
      !new RegExp("^thatswrite-plugin-" + entry.id + "-[a-f0-9]{20}$").test(entry.cache) ||
      !Array.isArray(entry.assets) ||
      !entry.assets.length
    )
      throw new Error("Invalid plugin");
    names.add(entry.id);
    let bytes = 0;
    for (const asset of entry.assets) {
      if (
        typeof asset?.path !== "string" ||
        typeof asset.integrity !== "string" ||
        !/^\/assets\/[\w.-]+\.(?:js|css|wasm)$/.test(asset.path) ||
        paths.has(asset.path) ||
        !/^sha256-[a-zA-Z0-9+/]{43}=$/.test(asset.integrity) ||
        !Number.isSafeInteger(asset.bytes) ||
        asset.bytes < 1
      )
        throw new Error("Invalid package asset");
      bytes += asset.bytes;
      paths.add(asset.path);
    }
    if (entry.bytes !== bytes) throw new Error("Invalid package size");
  }
  return input;
}

async function locked<T>(item: PluginPackage, run: () => Promise<T>) {
  return navigator.locks ? navigator.locks.request(item.cache, run) : run();
}

async function complete(item: PluginPackage) {
  if (!(await caches.has(item.cache))) return false;
  const cache = await caches.open(item.cache);
  // URL membership alone cannot distinguish a valid package from a replaced
  // or damaged response. Validate local bytes on startup without any fetch.
  const checks = await Promise.all(
    item.assets.map(async ({ path, bytes, integrity }) => {
      const response = await cache.match(path);
      if (!response?.ok) return false;
      const data = await response.arrayBuffer();
      if (data.byteLength !== bytes) return false;
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
      return "sha256-" + btoa(String.fromCharCode(...digest)) === integrity;
    }),
  );
  return checks.every(Boolean);
}

export async function installedPackages(packages: PluginPackage[]) {
  const states = await Promise.all(packages.map((item) => locked(item, () => complete(item))));
  return packages.filter((_, i) => states[i]).map((item) => item.id);
}

export async function loadPluginStorage(): Promise<PluginStorage> {
  let packages: PluginPackage[] = [];
  try {
    const response = await fetch("/plugin-assets.json", { cache: "no-cache" });
    if (!response.ok) throw new Error("Missing plugin catalog");
    packages = validateCatalog(await response.json());
    if (import.meta.env.DEV) return { packages, installed: [], development: true };
    return { packages, installed: await installedPackages(packages) };
  } catch {
    // A Vite dev server has no immutable production chunks or service worker.
    // Keep the explicit opt-in and let Vite load only the selected modules.
    if (import.meta.env.DEV) return { packages, installed: [], development: true };
    return { packages, installed: [], unavailable: true };
  }
}

export async function installPackage(item: PluginPackage) {
  return locked(item, async () => {
    if (await complete(item)) return;
    if (navigator.onLine === false) throw new Error("Offline");
    const target = await caches.open(item.cache);
    try {
      // addAll validates the entire batch before committing it. Fetches bypass
      // the HTTP cache so removal releases the only persistent copy we own.
      await target.addAll(
        item.assets.map(
          ({ path, integrity }) =>
            new Request(new URL(path, location.origin), {
              integrity,
              mode: "same-origin",
              cache: "no-store",
              redirect: "error",
            }),
        ),
      );
      if (!(await complete(item))) throw new Error("Incomplete installation");
    } catch (error) {
      await caches.delete(item.cache);
      throw error;
    }
  });
}

export async function removePackage(item: PluginPackage) {
  return locked(item, async () => {
    await caches.delete(item.cache);
    if (await caches.has(item.cache)) throw new Error("Plugin removal failed");
  });
}
