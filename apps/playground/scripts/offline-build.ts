import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { build, type Plugin } from "vite";

const metadata = "plugin-assets.json";

const workerPackages = {
  "mermaid-worker": "mermaid-block",
  "markdown-lint-worker": "markdown-lint",
} as const;

// Vite flattens worker chunks into opaque assets in the parent build. Record
// each worker's graph in its own build, before that information disappears.
export function offlineBuild() {
  const workers = new Map<string, string[]>();
  const lintDependencies = new Set<string>();
  function lintNotices() {
    const notices = new Map<string, string>();
    for (const root of lintDependencies) {
      const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
      const license = readdirSync(root).find((name) => /^licen[cs]e(?:\.(?:md|txt))?$/i.test(name));
      const heading = pkg.name + " - " + pkg.version;
      notices.set(heading, license ? readFileSync(join(root, license), "utf8") : pkg.license);
    }
    return [...notices.keys()]
      .sort()
      .map((name) => "## " + name + "\n\n" + notices.get(name))
      .join("\n\n");
  }
  const worker: Plugin = {
    name: "thatswrite-worker-graph",
    generateBundle(_, bundle) {
      const entry = Object.values(bundle).find((file) => file.type === "chunk" && file.isEntry);
      if (!entry || entry.type !== "chunk") return;
      for (const [stem, id] of Object.entries(workerPackages)) {
        if (entry.facadeModuleId?.includes("/" + stem + ".")) {
          workers.set(id, Object.keys(bundle));
          if (id === "markdown-lint") {
            for (const chunk of Object.values(bundle)) {
              if (chunk.type !== "chunk") continue;
              for (const module of Object.keys(chunk.modules)) {
                const root = /^(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(module);
                if (root && !root[1]!.includes("\0")) lintDependencies.add(root[1]!);
              }
            }
          }
        }
      }
    },
  };

  let routes: Record<string, string> = {};
  const app: Plugin = {
    name: "thatswrite-offline",
    apply: "build",
    buildStart() {
      workers.clear();
      lintDependencies.clear();
    },
    generateBundle(_, bundle) {
      const chunks = Object.values(bundle).filter((entry) => entry.type === "chunk");
      function dependencies(roots: string[], dynamic: boolean) {
        const files = new Set(roots);
        for (const name of files) {
          const chunk = bundle[name];
          if (chunk?.type !== "chunk") continue;
          for (const file of chunk.imports) files.add(file);
          if (dynamic) for (const file of chunk.dynamicImports) files.add(file);
          for (const file of chunk.viteMetadata?.importedCss ?? []) files.add(file);
        }
        return files;
      }

      // Anything statically reachable from the app must stay in the shell.
      // Do not count a shared CodeMirror or framework runtime as plugin bytes.
      const startup = dependencies(
        chunks.filter((c) => c.isEntry).map((c) => c.fileName),
        false,
      );
      const groups = new Map(workers);
      const languageEntries = chunks.filter((c) =>
        Object.keys(c.modules).some((id) => id.includes("/@codemirror/language-data/")),
      );
      groups.set(
        "code-languages",
        languageEntries.flatMap((c) => c.dynamicImports),
      );
      groups.set(
        "math-block",
        chunks
          .filter((c) => Object.keys(c.modules).some((id) => id.includes("/katex/dist/")))
          .map((c) => c.fileName),
      );

      routes = {};
      const catalog = [];
      for (const [id, roots] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
        const assets = [...dependencies(roots, true)]
          .filter((file) => !startup.has(file))
          .sort()
          .map((file) => {
            const asset = bundle[file];
            if (!asset || !file.startsWith("assets/"))
              throw new Error("Unknown plugin asset: " + file);
            const data = Buffer.from(asset.type === "chunk" ? asset.code : asset.source);
            return {
              path: "/" + file,
              bytes: data.length,
              integrity: "sha256-" + createHash("sha256").update(data).digest("base64"),
            };
          });
        if (!assets.length) throw new Error("Missing assets for " + id);
        const hash = createHash("sha256").update(JSON.stringify(assets)).digest("hex").slice(0, 20);
        const cache = "thatswrite-plugin-" + id + "-" + hash;
        for (const { path } of assets) {
          if (routes[path]) throw new Error("Shared plugin asset must be factored out: " + path);
          routes[path] = cache;
        }
        catalog.push({
          id,
          cache,
          assets,
          bytes: assets.reduce((sum, asset) => sum + asset.bytes, 0),
        });
      }
      this.emitFile({ type: "asset", fileName: metadata, source: JSON.stringify(catalog) });
    },
    writeBundle({ dir }, bundle) {
      if (!dir) throw new Error("Missing playground build directory");
      const read = (file: string) => readFileSync(join(dir, file));
      const script = readFileSync(new URL("./service-worker.js", import.meta.url), "utf8");
      const files = [
        "index.html",
        "manifest.webmanifest",
        metadata,
        "favicon.svg",
        "icon-180.png",
        "icon-192.png",
        "icon-512.png",
        ...Object.keys(bundle)
          .filter((name) => name.startsWith("assets/") && !routes["/" + name])
          .sort(),
      ];
      const shell = files.map((name) => (name === "index.html" ? "/" : "/" + name));
      const version = createHash("sha256").update(script).update(JSON.stringify(shell));
      for (const file of files) version.update(read(file));
      writeFileSync(
        join(dir, "sw.js"),
        [
          'const CACHE_NAME = "' + version.digest("hex") + '";',
          "const SHELL = " + JSON.stringify(shell) + ";",
          "const PLUGIN_ROUTES = " + JSON.stringify(routes) + ";",
          script,
        ].join("\n"),
      );
    },
  };
  // Development serves transformed source, not immutable production chunks.
  // Measure the actual package graph once per dev server, entirely in memory.
  // A laptop running a separate preview keeps its dist/ and service worker.
  const development: Plugin = {
    name: "thatswrite-dev-catalog",
    apply: "serve",
    configureServer(server) {
      let snapshot: Promise<string> | undefined;
      async function measure() {
        const output = await build({
          root: server.config.root,
          logLevel: "error",
          build: { write: false, reportCompressedSize: false },
        });
        for (const result of Array.isArray(output) ? output : [output]) {
          if (!("output" in result)) continue;
          const entry = result.output.find((file) => file.fileName === metadata);
          if (entry?.type === "asset") return String(entry.source);
        }
        throw new Error("Missing development plugin catalog");
      }
      server.middlewares.use("/" + metadata, async (_request, response, next) => {
        try {
          const catalog = await (snapshot ??= measure());
          response.setHeader("Content-Type", "application/json");
          response.setHeader("Cache-Control", "no-store");
          response.end(catalog);
        } catch (error) {
          snapshot = undefined;
          next(error);
        }
      });
    },
  };
  return { worker, app, development, lintNotices };
}
