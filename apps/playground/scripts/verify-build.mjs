// Exercise public package exports directly, without the playground's Vite aliases.
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { runInNewContext } from "node:vm";
import { parseSync, Visitor } from "vite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { collectHeadings, parseMarkdown } from "@thatswrite/core";
import {
  SuspendEditorPopovers,
  ThatsWriteView,
  calloutPlugin,
  mermaidBlockPlugin,
} from "@thatswrite/react";

const value = "# 标题\n\n> [!NOTE]\n> 正文";
assert.equal(collectHeadings(value, parseMarkdown(value))[0].slug, "标题");
const markup = renderToStaticMarkup(
  createElement(
    SuspendEditorPopovers,
    { value: false },
    createElement(ThatsWriteView, { value, plugins: [calloutPlugin()] }),
  ),
);
assert.match(markup, /data-callout="NOTE"/);
assert.match(markup, /正文/);
assert.match(
  renderToStaticMarkup(
    createElement(ThatsWriteView, {
      value: "```mermaid\nflowchart LR\n  A --> B\n```",
      plugins: [mermaidBlockPlugin()],
    }),
  ),
  /tw-mermaid-content[^>]*>flowchart LR/,
);

const styles = new URL(import.meta.resolve("@thatswrite/react/styles.css"));
const css = readFileSync(styles, "utf8");
for (const [, file] of css.matchAll(/@import\s+"([^"]+)"/g)) {
  assert.ok(readFileSync(new URL(file, styles)).length, file);
}

const dist = process.argv[2]
  ? pathToFileURL(resolve(process.argv[2]) + "/")
  : new URL("../dist/", import.meta.url);
const read = (path) => readFileSync(new URL(path === "/" ? "index.html" : path.slice(1), dist));
const html = readFileSync(new URL("index.html", dist), "utf8");
const files = Array.from(html.matchAll(/(?:src|href)="\/(assets\/[^"]+)"/g), (match) => match[1]);
assert.ok(files.some((name) => name.endsWith(".js")));
assert.ok(files.some((name) => name.endsWith(".css")));
for (const file of [...files, "_headers", "favicon.svg", "LICENSE.txt", "THIRD-PARTY-NOTICES.md"]) {
  assert.ok(readFileSync(new URL(file, dist)).length, file);
}
assert.match(html, /rel="manifest" href="\/manifest.webmanifest"/);
const manifest = JSON.parse(readFileSync(new URL("manifest.webmanifest", dist), "utf8"));
assert.equal(manifest.display, "standalone");
assert.equal(manifest.id, "/");
assert.equal(manifest.protocol_handlers[0].protocol, "web+thatswrite");
assert.equal(manifest.protocol_handlers[0].url, "/#protocol=%s");
assert.ok(manifest.file_handlers[0].accept["text/markdown"].includes(".md"));
const worker = readFileSync(new URL("sw.js", dist), "utf8");
const shell = JSON.parse(worker.match(/^const SHELL = (.+);$/m)[1]);
const routes = JSON.parse(worker.match(/^const PLUGIN_ROUTES = (.+);$/m)[1]);
const version = JSON.parse(worker.match(/^const CACHE_NAME = (.+);$/m)[1]);
const assets = readdirSync(new URL("assets/", dist)).map((file) => "/assets/" + file);
assert.ok(assets.some((name) => name.startsWith("/assets/mermaid-worker-")));
assert.doesNotMatch(html, /mermaid-worker-/);
assert.match(
  readFileSync(new URL("THIRD-PARTY-NOTICES.md", dist), "utf8"),
  /Third-party notices for mermaid/,
);
assert.match(read("/THIRD-PARTY-NOTICES.md").toString(), /## markdownlint - [0-9]/);
for (const size of [180, 192, 512]) {
  const png = readFileSync(new URL(`icon-${size}.png`, dist));
  assert.equal(png.readUInt32BE(16), size);
  assert.equal(png.readUInt32BE(20), size);
}

const catalog = JSON.parse(read("/plugin-assets.json"));
const owners = new Map();
const packages = new Map();
for (const item of catalog) {
  assert.match(item.id, /^[a-z-]+$/);
  assert.ok(!packages.has(item.id) && item.assets.length, item.id);
  const hash = createHash("sha256").update(JSON.stringify(item.assets)).digest("hex").slice(0, 20);
  assert.equal(item.cache, "thatswrite-plugin-" + item.id + "-" + hash);
  packages.set(item.id, item.cache);
  let bytes = 0;
  for (const asset of item.assets) {
    assert.match(asset.path, /^\/assets\/[\w.-]+\.(?:js|css|wasm)$/);
    assert.ok(!owners.has(asset.path), "Duplicate plugin asset " + asset.path);
    owners.set(asset.path, item.id);
    const data = read(asset.path);
    assert.ok(data.length, asset.path);
    assert.equal(asset.bytes, data.length, asset.path);
    assert.equal(
      asset.integrity,
      "sha256-" + createHash("sha256").update(data).digest("base64"),
      asset.path,
    );
    bytes += data.length;
  }
  assert.equal(item.bytes, bytes, item.id);
}
assert.deepEqual(
  routes,
  Object.fromEntries(Array.from(owners, ([path, id]) => [path, packages.get(id)])),
);
assert.deepEqual(
  [...shell, ...owners.keys()].sort(),
  [
    "/",
    "/manifest.webmanifest",
    "/plugin-assets.json",
    "/favicon.svg",
    "/icon-180.png",
    ...manifest.icons.map((icon) => icon.src),
    ...assets,
  ].sort(),
);
const script = readFileSync(new URL("./service-worker.js", import.meta.url), "utf8");
assert.equal(
  worker,
  [
    "const CACHE_NAME = " + JSON.stringify(version) + ";",
    "const SHELL = " + JSON.stringify(shell) + ";",
    "const PLUGIN_ROUTES = " + JSON.stringify(routes) + ";",
    script,
  ].join("\n"),
);
const digest = createHash("sha256").update(script).update(JSON.stringify(shell));
for (const path of shell) digest.update(read(path));
assert.equal(version, digest.digest("hex"));

// Derive the dependency graph from shipped code, independently of Vite's build hooks.
// In particular, worker dependencies are opaque assets in the main Vite bundle.
const graph = new Map();
const preloads = new Map();
const origin = "https://playground.invalid";
function dependency(from, specifier) {
  if (from.endsWith(".js")) assert.match(specifier, /^(?:\.\.?\/|\/)/, from);
  const url = new URL(specifier, origin + from);
  assert.ok(
    url.origin === origin && !url.search && !url.hash && assets.includes(url.pathname),
    from + " references unavailable asset " + specifier,
  );
  return url.pathname;
}

for (const path of assets) {
  const imports = new Set();
  const lazy = new Set();
  const workers = new Set();
  graph.set(path, { imports, lazy, workers });
  const code = read(path).toString();
  if (path.endsWith(".css")) {
    for (const [, quoted, single, bare] of code.matchAll(
      /(?:url\(\s*|@import\s+)(?:"([^"]*)"|'([^']*)'|([^\s)]+))/g,
    )) {
      const spec = quoted ?? single ?? bare;
      if (!/^(?:data:|#)/.test(spec)) imports.add(dependency(path, spec));
    }
  }
  if (!path.endsWith(".js")) continue;
  const parsed = parseSync(path, code);
  assert.deepEqual(parsed.errors, [], path);
  for (const entry of [
    ...parsed.module.staticImports,
    ...parsed.module.staticExports.flatMap((e) => e.entries),
  ]) {
    if (entry.moduleRequest) imports.add(dependency(path, entry.moduleRequest.value));
  }
  function literal({ start, end }) {
    const match = code.slice(start, end).match(/^(["'`])([^"'`]+)\1$/);
    assert.ok(match, "Expected a literal asset URL in " + path);
    return dependency(path, match[2]);
  }
  for (const entry of parsed.module.dynamicImports) lazy.add(literal(entry.moduleRequest));
  if (!code.includes("Worker") && !code.includes("__vite__mapDeps")) continue;
  // Vite may preload CSS or shared JS before resolving the dynamic import.
  const preload = JSON.parse(code.match(/__vite__mapDeps=.*?\.f=(\[.*?\])/)?.[1] ?? "[]");
  new Visitor({
    NewExpression(node) {
      if (node.callee.name !== "Worker") return;
      const url = node.arguments[0];
      assert.equal(url.callee.name, "URL", path);
      workers.add(literal(url.arguments[0]));
    },
    CallExpression(node) {
      const map = node.arguments[1];
      if (map?.callee?.name !== "__vite__mapDeps") return;
      const entry = parsed.module.dynamicImports.find(
        (e) => node.start < e.start && e.end < map.start,
      );
      assert.ok(entry, path);
      const root = literal(entry.moduleRequest);
      if (!preloads.has(root)) preloads.set(root, new Set());
      for (const index of map.arguments[0].elements) {
        preloads.get(root).add(dependency(path, "/" + preload[index.value]));
      }
    },
  }).visit(parsed.program);
}

// All initial modules and styles, including shared runtimes, must work with no plugins.
const startup = new Set(files.map((name) => "/" + name));
for (const path of startup) {
  assert.ok(shell.includes(path), "Startup requires " + path);
  for (const dep of graph.get(path).imports) startup.add(dep);
}
const startupCode = [...startup]
  .filter((path) => path.endsWith(".js"))
  .map((path) => read(path).toString())
  .join("\n");
assert.match(startupCode, /serviceWorker\.register\(["'`]\/sw\.js["'`]/);
assert.match(startupCode, /fetch\(["'`]\/plugin-assets\.json["'`]/);

const roots = new Map();
function addRoot(path, id) {
  assert.equal(owners.get(path), id, "Wrong package for " + path);
  if (!roots.has(id)) roots.set(id, new Set());
  roots.get(id).add(path);
}
for (const path of startup) {
  for (const dep of graph.get(path).lazy) {
    if (path.startsWith("/assets/languages-")) addRoot(dep, "code-languages");
    else if (dep.startsWith("/assets/katex-")) addRoot(dep, "math-block");
    else if (/^\/assets\/[a-z]{2}(?:-[a-zA-Z]+)*-[\w-]+\.js$/.test(dep)) addRoot(dep, undefined);
    else {
      assert.ok(owners.has(dep), "Unpackaged dynamic entry " + dep);
      addRoot(dep, owners.get(dep));
    }
  }
  for (const dep of graph.get(path).workers) {
    const id = dep.startsWith("/assets/mermaid-worker-")
      ? "mermaid-block"
      : dep.startsWith("/assets/markdown-lint-worker-")
        ? "markdown-lint"
        : owners.get(dep);
    assert.ok(id, dep);
    addRoot(dep, id);
  }
}
for (const id of ["math-block", "code-languages", "mermaid-block", ...packages.keys()]) {
  assert.ok(roots.has(id), "Missing loader for " + id);
}
for (const [id, paths] of roots) {
  for (const path of paths) {
    const { imports, lazy, workers } = graph.get(path);
    for (const dep of [...imports, ...lazy, ...workers, ...(preloads.get(path) ?? [])]) {
      if (startup.has(dep)) continue;
      assert.equal(owners.get(dep), id, path + " depends on " + dep);
      paths.add(dep);
    }
  }
}
for (const path of assets) {
  assert.ok(
    startup.has(path) || roots.get(owners.get(path))?.has(path),
    "Unreachable asset " + path,
  );
}

// Exercise the emitted routing code without a network. Only install requests
// may fall through to the network for a missing or removed plugin asset.
const handlers = {};
const stores = new Map();
const shellName = "thatswrite-shell-" + version;
runInNewContext(worker, {
  self: {
    location: { origin },
    addEventListener: (event, handler) => {
      handlers[event] = handler;
    },
    clients: { claim() {} },
  },
  URL,
  Request: class extends Request {
    constructor(path, options) {
      super(new URL(path, origin), options);
    }
  },
  Response,
  caches: {
    async open(name) {
      if (!stores.has(name)) stores.set(name, new Set());
      const contents = stores.get(name);
      return {
        async addAll(requests) {
          for (const request of requests) {
            assert.equal(request.cache, "reload");
            contents.add(new URL(request.url).pathname);
          }
        },
        async match(path) {
          return contents.has(path) ? name : undefined;
        },
      };
    },
    async match(path, { cacheName }) {
      return stores.get(cacheName)?.has(path) ? cacheName : undefined;
    },
    async keys() {
      return [...stores.keys()];
    },
    async delete(name) {
      return stores.delete(name);
    },
  },
});
function dispatch(event, request) {
  let result;
  function capture(promise) {
    result = promise;
  }
  handlers[event]({ request, waitUntil: capture, respondWith: capture });
  return result;
}
function offline(path, options = {}) {
  return dispatch("fetch", { url: origin + path, method: "GET", ...options });
}
await dispatch("install");
assert.deepEqual(stores, new Map([[shellName, new Set(shell)]]));
for (const path of shell) assert.equal(await offline(path), shellName, path);
assert.equal(await offline(manifest.start_url, { mode: "navigate" }), shellName);
for (const path of owners.keys()) {
  assert.equal((await offline(path))?.type, "error", path);
  assert.equal(offline(path, { cache: "no-store" }), undefined, path);
}
for (const item of catalog) stores.set(item.cache, new Set(item.assets.map((asset) => asset.path)));
stores.set("thatswrite-shell-old", new Set());
stores.set("thatswrite-plugin-old", new Set());
stores.set("unrelated", new Set());
await dispatch("activate");
assert.deepEqual(new Set(stores.keys()), new Set([shellName, ...packages.values(), "unrelated"]));
for (const [path, id] of owners) assert.equal(await offline(path), packages.get(id), path);

console.log(
  "Verified published ESM, SSR, styles, PWA manifest, offline shell and plugins:",
  ...packages.keys(),
);
