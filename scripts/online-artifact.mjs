// The CI artifact contains one ES module and a separate public asset tree.
// Never serve server code, Wrangler metadata or source maps as static files.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const app = fileURLToPath(new URL("../apps/online/", import.meta.url));
export const site = "https://write.zako.tv";
export function releaseConfig(sha) {
  assert.match(sha, /^[a-f0-9]{40}$/);
  const config = JSON.parse(readFileSync(join(app, "wrangler.json"), "utf8"));
  assert.equal(config.name, "thatswrite-online");
  assert.equal(config.main, "src/server/worker.ts");
  assert.deepEqual(config.routes, [{ pattern: new URL(site).hostname, custom_domain: true }]);
  assert.equal(config.workers_dev, false);
  assert.equal(config.preview_urls, false);
  assert.equal(config.assets.run_worker_first, true);
  assert.deepEqual(config.vars, { ORIGIN: site, OIDC_ISSUER: "https://hydra.zako.tv/" });
  delete config.$schema;
  return {
    ...config,
    main: "server/worker.mjs",
    base_dir: "./server",
    assets: { ...config.assets, directory: "./site" },
    vars: { ...config.vars, BUILD_SHA: sha },
  };
}

export function verifyArtifact(folder, sha) {
  const read = (name) => readFileSync(join(folder, name), "utf8");
  const config = JSON.parse(read("wrangler.json"));
  assert.deepEqual(config, releaseConfig(sha));
  const worker = read("server/worker.mjs");
  assert.match(worker, /export\s*{[^}]*\bIdentity\b[^}]*\bLibrary\b[^}]*as default/);
  assert.doesNotMatch(
    worker,
    /Local preview only|src\/server\/local\.ts|sourceMappingURL|auth-fixtures/,
  );
  const files = new Set([
    "index.html",
    "drive/index.html",
    "mark.svg",
    "LICENSE.txt",
    "THIRD-PARTY-NOTICES.md",
  ]);
  const dir = join(folder, "site");
  for (const name of files) {
    assert.ok(statSync(join(dir, name)).size > 0);
  }
  assert.equal(read("site/LICENSE.txt"), readFileSync(join(app, "../../LICENSE"), "utf8"));
  const notices = read("site/THIRD-PARTY-NOTICES.md");
  for (const dependency of [
    "yjs",
    "y-codemirror.next",
    "client-zip",
    "react",
    "@codemirror/view",
  ]) {
    assert(notices.includes("## " + dependency + " - "), dependency);
  }
  const publicFiles = readdirSync(dir, { recursive: true, withFileTypes: true });
  for (const entry of publicFiles) {
    const child = join(entry.parentPath, entry.name)
      .slice(dir.length + 1)
      .replaceAll("\\", "/");
    if (entry.isDirectory()) {
      assert.ok(child === "assets" || child === "drive", child);
      continue;
    }
    assert.ok(
      entry.isFile() && (files.has(child) || /^assets\/[\w.-]+\.(?:js|css)$/.test(child)),
      child,
    );
  }
  for (const entry of ["index.html", "drive/index.html"]) {
    const html = read("site/" + entry);
    assert.doesNotMatch(html, /<script[^>]*src=["']https?:|\/src\/|\.map["']/);
    const sources = Array.from(html.matchAll(/(?:src|href)="\/(assets\/[\w.-]+)"/g), (m) => m[1]);
    assert.ok(sources.some((n) => n.endsWith(".js")) && sources.some((n) => n.endsWith(".css")));
    for (const path of sources) {
      assert.ok(statSync(join(dir, path)).size > 0);
      files.add(path);
    }
  }
  for (const page of ["DocumentPage", "VaultEditor", "VaultRestore", "backup"]) {
    const chunk = readdirSync(join(dir, "assets")).find(
      (n) => n.startsWith(page + "-") && n.endsWith(".js"),
    );
    assert.ok(chunk, "Missing lazy entry " + page);
    files.add("assets/" + chunk);
  }
  return files;
}

export function wrangler(...flags) {
  execFileSync("pnpm", ["exec", "wrangler", "deploy", "--no-autoconfig", "--keep-vars", ...flags], {
    cwd: app,
    stdio: "inherit",
    env: {
      ...process.env,
      WRANGLER_LOG_PATH: process.env.WRANGLER_LOG_PATH ?? join(app, ".wrangler", "logs"),
      WRANGLER_SEND_METRICS: "false",
      WRANGLER_HIDE_BANNER: "true",
    },
  });
}
