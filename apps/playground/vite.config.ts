import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { offlineBuild } from "./scripts/offline-build.js";
import { appendFileSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const offline = offlineBuild();
// micromark's browser entity decoder relies on document.createElement. The
// lint worker needs the package's DOM-free entry without changing the rest of
// the bundle's browser conditions (in particular markdownlint's filesystem shim).
const fromCore = createRequire(new URL("../../packages/core/package.json", import.meta.url));
const fromLint = createRequire(fromCore.resolve("markdownlint"));
const fromMicromark = createRequire(fromLint.resolve("micromark"));
export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    offline.app,
    offline.development,
    {
      name: "thatswrite-license",
      generateBundle() {
        this.emitFile({
          type: "asset",
          fileName: "LICENSE.txt",
          source: readFileSync(new URL("../../LICENSE", import.meta.url), "utf8"),
        });
      },
      writeBundle({ dir }) {
        if (!dir) return;
        // The main bundle's Vite license report excludes worker dependencies.
        const mermaid = dirname(fromCore.resolve("mermaid/package.json"));
        const notices = ["LICENSE", "THIRD_PARTY_NOTICES"].map((name) =>
          readFileSync(join(mermaid, name), "utf8"),
        );
        appendFileSync(
          join(dir, "THIRD-PARTY-NOTICES.md"),
          "\n## Mermaid.js (MIT)\n\n" + notices.join("\n") + "\n\n" + offline.lintNotices() + "\n",
        );
      },
    },
  ],
  worker: { format: "es", plugins: () => [offline.worker] },
  // Discover worker-only dependencies server-side. A cold dev session must
  // not force-reload the editor when its first optional worker starts.
  optimizeDeps: {
    entries: ["index.html", "../../packages/core/src/plugins/*-worker.ts"],
  },
  // The workbench changes more often than its editor and UI libraries.
  // Split only startup modules so optional languages and KaTeX stay lazy.
  build: {
    license: { fileName: "THIRD-PARTY-NOTICES.md" },
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: "codemirror",
              tags: ["$initial"],
              priority: 10,
              test: /node_modules\/(?:@codemirror\/(?:state|view|commands|language)|@lezer\/(?:common|highlight))\//,
            },
            {
              name: "languages",
              tags: ["$initial"],
              test: /node_modules\/(?:@codemirror|@lezer)\//,
            },
            {
              name: "ui",
              tags: ["$initial"],
              test: /node_modules\/(?:react|react-dom|react-aria-components)\//,
            },
          ],
        },
      },
    },
  },
  resolve: {
    alias: [
      {
        find: /^decode-named-character-reference$/,
        replacement: fromMicromark.resolve("decode-named-character-reference"),
      },
      ...["core", "react"].map((pkg) => ({
        find: new RegExp(`^@thatswrite/${pkg}$`),
        replacement: fileURLToPath(new URL(`../../packages/${pkg}/src/index.ts`, import.meta.url)),
      })),
    ],
  },
  server: {
    port: 5179,
    strictPort: false,
  },
});
