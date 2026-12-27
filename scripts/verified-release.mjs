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
export async function verifiedRelease(product, use) {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length && args[0] !== "--deploy")) {
    throw new Error(`Usage: pnpm ${product === "online" ? "online" : "cf"}:release [--deploy]`);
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
        `${product}-${sha}`,
        "--dir",
        assets,
      ],
      { cwd: root, stdio: "inherit" },
    );

    await use({ assets, sha, run, checkRevision, deploy, root, scratch: scratch.path });
  } finally {
    scratch.remove();
  }
}

export async function compareStaticFiles(site, assets, files, { browserHtml = false } = {}) {
  for (const file of files) {
    const url = site + "/" + file.replace(/(^|\/)index\.html$/, "$1");
    const expected = readFileSync(join(assets, file));
    for (let attempt = 0; ; attempt++) {
      const live = execFileSync(
        "curl",
        [
          "--fail",
          "--silent",
          "--show-error",
          "--compressed",
          // A CDN may serve unmodified HTML to curl but inject a script for browsers.
          ...(browserHtml && file.endsWith(".html")
            ? [
                "--user-agent",
                "Mozilla/5.0 AppleWebKit/537.36 Chrome/143.0.0.0 Safari/537.36",
                "--header",
                "Accept: text/html",
                "--header",
                "Sec-Fetch-Dest: document",
              ]
            : []),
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
}
