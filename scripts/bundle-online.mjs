import { execFileSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { app, releaseConfig, verifyArtifact, wrangler } from "./online-artifact.mjs";

const sha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: app, encoding: "utf8" }).trim();
const out = join(app, "release");
const scratch = mkdtempDisposableSync(join(tmpdir(), "thatswrite-build-"));
try {
  const config = releaseConfig(sha);
  wrangler("--dry-run", "--config", "wrangler.json", "--outdir", scratch.path);
  const source = readFileSync(join(scratch.path, "worker.js"), "utf8");
  rmSync(out, { recursive: true, force: true });
  mkdirSync(join(out, "server"), { recursive: true });
  writeFileSync(
    join(out, "server/worker.mjs"),
    source.replace(/^\/\/# sourceMappingURL=.*$/gm, ""),
  );
  writeFileSync(join(out, "wrangler.json"), JSON.stringify(config, null, 2) + "\n");
  cpSync(join(app, "dist"), join(out, "site"), { recursive: true });
  const files = verifyArtifact(out, sha);
  wrangler("--dry-run", "--no-bundle", "--config", join(out, "wrangler.json"));
  console.log("Verified the online Worker and " + files.size + " client entry files at " + sha);
} finally {
  scratch.remove();
}
