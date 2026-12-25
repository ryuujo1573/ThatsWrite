import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    // Exercise the files being edited, even when a package has stale or missing dist/.
    alias: ["core", "react"].map((pkg) => ({
      find: new RegExp(`^@thatswrite/${pkg}$`),
      replacement: fileURLToPath(new URL(`./packages/${pkg}/src/index.ts`, import.meta.url)),
    })),
  },
  test: {
    environment: "jsdom",
    globals: true,
    include: ["packages/*/src/**/*.test.{ts,tsx}", "apps/*/src/**/*.test.{ts,tsx}"],
  },
});
