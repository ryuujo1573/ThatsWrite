import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { app, site, verifyArtifact, wrangler } from "./online-artifact.mjs";
import { compareStaticFiles, verifiedRelease } from "./verified-release.mjs";

function checkSecrets(config) {
  const result = execFileSync(
    "pnpm",
    ["exec", "wrangler", "secret", "list", "--config", config, "--format", "json"],
    {
      cwd: app,
      encoding: "utf8",
      env: { ...process.env, WRANGLER_SEND_METRICS: "false", WRANGLER_HIDE_BANNER: "true" },
    },
  );
  const names = new Set(JSON.parse(result).map((s) => s.name));
  for (const key of ["OIDC_CLIENT_ID", "OIDC_CLIENT_SECRET"])
    assert(names.has(key), "Missing " + key);
}

async function checkSession(sha) {
  for (let n = 0; n < 10; n++) {
    try {
      const response = execFileSync(
        "curl",
        [
          "--fail",
          "--show-error",
          "--silent",
          "--max-time",
          "15",
          "--dump-header",
          "-",
          site + "/api/session",
        ],
        { encoding: "utf8" },
      );
      const rows = response.trim().split(/\r?\n/);
      const session = JSON.parse(rows.pop());
      const headers = rows.map((row) => row.toLowerCase().trim());
      if (
        session.login === "oidc" &&
        session.user === null &&
        session.drive === null &&
        headers.includes("x-thatswrite-revision: " + sha) &&
        headers.some(
          (h) =>
            h.startsWith("cache-control:") && h.includes("no-store") && h.includes("no-transform"),
        )
      )
        return;
    } catch {
      /* DNS and certificate provisioning may trail the deployment. */
    }
    if (n < 9) await delay(3500);
  }
  throw new Error("Check the HTTPS origin, live Worker revision and OIDC configuration.");
}

await verifiedRelease("online", async ({ assets, sha, run, checkRevision, deploy }) => {
  const files = verifyArtifact(assets, sha);
  const config = join(assets, "wrangler.json");
  const args = ["--no-bundle", "--config", config];
  wrangler(...args, "--dry-run");
  if (!deploy) {
    console.log("Verified the matched UI and Worker artifact. No changes deployed.");
    return;
  }
  if (!process.stdin.isTTY)
    throw new Error("Use an interactive terminal so Wrangler can warn about domain conflicts.");
  checkSecrets(config);
  checkRevision();
  wrangler(
    ...args,
    "--old-asset-ttl",
    "3600",
    "--message",
    "ThatsWrite Online " + sha + " (GitHub Actions " + run.id + ")",
  );
  await checkSession(sha);
  await compareStaticFiles(site, join(assets, "site"), files, { browserHtml: true });
  console.log("Verified the online app, OIDC readiness and Worker revision at " + site);
});
