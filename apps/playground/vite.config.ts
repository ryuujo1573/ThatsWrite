import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    {
      name: "thatswrite-license",
      generateBundle() {
        this.emitFile({
          type: "asset",
          fileName: "LICENSE.txt",
          source: readFileSync(new URL("../../LICENSE", import.meta.url), "utf8"),
        });
      },
    },
  ],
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
    alias: ["core", "react"].map((pkg) => ({
      find: new RegExp(`^@thatswrite/${pkg}$`),
      replacement: fileURLToPath(new URL(`../../packages/${pkg}/src/index.ts`, import.meta.url)),
    })),
  },
  server: {
    port: 5179,
    strictPort: false,
  },
});
