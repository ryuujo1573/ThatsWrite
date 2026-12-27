// Release only a verified push to this project's main branch. No cloud
// credentials or privileged workflow permissions are needed on PR runners.
import { execFileSync } from "node:child_process";
import { mkdtempDisposableSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const repo = "ryuujo1573/ThatsWrite";
const site = "https://thatswrite.zako.tv";
const args = process.argv.slice(2);
if (args.length > 1 || (args.length && args[0] !== "--deploy")) {
  throw new Error("Usage: pnpm cf:release [--deploy]");
}
const deploy = args[0] === "--deploy";

function output(command, ...params) {
  return execFileSync(command, params, { cwd: root, encoding: "utf8" }).trim();
}
function api(resource) {
  return JSON.parse(output("gh", "api", "--hostname", "github.com", `repos/${repo}/${resource}`));
}
const sha = output("git", "rev-parse", "HEAD");

function checkRevision() {
  if (output("git", "status", "--porcelain") || output("git", "rev-parse", "HEAD") !== sha) {
    throw new Error("The checkout must be clean and stay on the same commit.");
  }
  if (api("branches/main").commit.sha !== sha) {
    throw new Error("HEAD must match the current GitHub main branch.");
  }
}
checkRevision();

const runs = api(`actions/workflows/ci.yml/runs?branch=main&event=push&head_sha=${sha}`);
const run = runs.workflow_runs.find(
  (item) =>
    item.head_sha === sha &&
    item.head_repository?.full_name === repo &&
    item.head_branch === "main" &&
    item.event === "push" &&
    item.status === "completed" &&
    item.conclusion === "success",
);
if (!run) throw new Error(`No successful main CI run for ${sha}.`);
console.log(`Using ${run.html_url} at ${sha}`);

const scratch = mkdtempDisposableSync(join(tmpdir(), "thatswrite-ci-"));
try {
  const assets = join(scratch.path, "site");
  execFileSync(
    "gh",
    [
      "run",
      "download",
      String(run.id),
      "--repo",
      `github.com/${repo}`,
      "--name",
      `playground-${sha}`,
      "--dir",
      assets,
    ],
    { cwd: root, stdio: "inherit" },
  );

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
  wrangler("--dry-run", "--outdir", join(scratch.path, "dry-run"));
  if (deploy) {
    checkRevision();
    wrangler("--message", `ThatsWrite ${sha} (GitHub Actions ${run.id})`);
    // Compare the bytes a visitor gets, including styles and module preloads.
    for (const file of files) {
      const url = file === "index.html" ? site + "/" : site + "/" + file;
      const expected = readFileSync(join(assets, file));
      for (let attempt = 0; ; attempt++) {
        const live = execFileSync(
          "curl",
          [
            "--fail",
            "--silent",
            "--show-error",
            "--compressed",
            "--retry",
            "2",
            "--max-time",
            "30",
            url,
          ],
          { maxBuffer: 8 * 1024 * 1024 },
        );
        if (live.equals(expected)) break;
        if (attempt === 4) throw new Error(`Production does not match CI: ${url}`);
        await delay(2000);
      }
      console.log(`Verified ${url}`);
    }
  } else {
    console.log("Dry run complete. No changes deployed.");
  }
} finally {
  scratch.remove();
}
