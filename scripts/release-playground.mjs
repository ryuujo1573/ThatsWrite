import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { verifiedRelease, compareStaticFiles } from "./verified-release.mjs";

const site = "https://thatswrite.zako.tv";
await verifiedRelease(
  "playground",
  async ({ assets, sha, run, checkRevision, deploy, root, scratch }) => {
    const html = readFileSync(join(assets, "index.html"), "utf8");
    const entries = Array.from(html.matchAll(/(?:src|href)="\/(assets\/[\w.-]+)"/g), (m) => m[1]);
    if (
      !entries.some((name) => name.endsWith(".js")) ||
      !entries.some((name) => name.endsWith(".css"))
    ) {
      throw new Error("The artifact does not contain the expected Vite entry points.");
    }
    const files = [
      "index.html",
      ...entries,
      "favicon.svg",
      "LICENSE.txt",
      "THIRD-PARTY-NOTICES.md",
      "manifest.webmanifest",
      "plugin-assets.json",
      "sw.js",
      "icon-180.png",
      "icon-192.png",
      "icon-512.png",
    ];
    for (const file of [...files, "_headers"]) {
      if (!readFileSync(join(assets, file)).length) throw new Error(`Empty artifact file: ${file}`);
    }

    function wrangler(...extra) {
      execFileSync(
        "pnpm",
        ["exec", "wrangler", "deploy", "--assets", assets, "--keep-vars", ...extra],
        { cwd: join(root, "apps/playground"), stdio: "inherit" },
      );
    }
    wrangler("--dry-run", "--outdir", join(scratch, "dry-run"));
    if (deploy) {
      checkRevision();
      wrangler("--message", `ThatsWrite ${sha} (GitHub Actions ${run.id})`);
      // Compare the bytes a visitor gets, including styles and module preloads.
      await compareStaticFiles(site, assets, files);
    } else {
      console.log("Dry run complete. No changes deployed.");
    }
  },
);
