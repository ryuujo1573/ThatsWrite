import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const here = (file: string) => fileURLToPath(new URL(file, import.meta.url));
export default defineConfig({
  plugins: [
    react(),
    {
      name: "thatswrite-license",
      generateBundle() {
        this.emitFile({
          type: "asset",
          fileName: "LICENSE.txt",
          source: readFileSync(here("../../LICENSE"), "utf8"),
        });
      },
    },
  ],
  resolve: {
    alias: [
      { find: /^@thatswrite\/core$/, replacement: here("../../packages/core/src/index.ts") },
      { find: /^@thatswrite\/react$/, replacement: here("../../packages/react/src/index.ts") },
    ],
    dedupe: ["react", "react-dom", "@codemirror/state", "@codemirror/view", "yjs"],
  },
  worker: { format: "es" },
  build: {
    license: { fileName: "THIRD-PARTY-NOTICES.md" },
    rolldownOptions: {
      input: { main: here("./index.html"), drive: here("./drive/index.html") },
      output: {
        codeSplitting: {
          groups: [
            {
              name: "codemirror",
              priority: 12,
              tags: ["$initial"],
              test: /node_modules\/(?:@codemirror\/(?:state|view|commands|language)|@lezer\/(?:common|highlight))\//,
            },
            {
              name: "react",
              priority: 10,
              tags: ["$initial"],
              test: /node_modules\/(?:react|react-dom|scheduler)\//,
            },
            {
              name: "aria",
              priority: 8,
              tags: ["$initial"],
              test: /node_modules\/(?:@react-(?:aria|stately)|react-aria|react-aria-components)\//,
            },
          ],
        },
      },
    },
  },
});
