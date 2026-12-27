import { execFileSync } from "node:child_process";

// GitHub published #2 with a single overlong body line. Reflow only that
// immutable commit for the history check. Hooks, stdin, and every other
// commit (including future messages with identical text) use the raw message.
const published = "fc3abb4605e514ec3b75cd0cbc379ef5b6a5247f";
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trimEnd();

function check(args, input) {
  execFileSync("commitlint", ["--strict", ...args], {
    stdio: ["pipe", "inherit", "inherit"],
    input,
  });
}

if (git("rev-list", "HEAD").split("\n").includes(published)) {
  check(["--to", published + "^"]);
  const original = git("show", "--no-patch", "--format=%B", published);
  check([], original.replace("editor. Verify", "editor.\nVerify") + "\n");
  if (git("rev-parse", "HEAD") !== published) check(["--from", published, "--to", "HEAD"]);
} else {
  check(["--to", "HEAD"]);
}
