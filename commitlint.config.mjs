import { execFileSync } from "node:child_process";

// Actions checks out a temporary merge for PRs. Match only the exact subject
// generated from that checkout's two parents. Keep linting both histories.
function isPullRequestMerge(message) {
  const { GITHUB_ACTIONS, GITHUB_EVENT_NAME, GITHUB_REF, GITHUB_SHA } = process.env;
  if (
    GITHUB_ACTIONS !== "true" ||
    GITHUB_EVENT_NAME !== "pull_request" ||
    !/^refs\/pull\/\d+\/merge$/.test(GITHUB_REF ?? "") ||
    !/^Merge [a-f0-9]{40} into [a-f0-9]{40}$/.test(message.trim())
  )
    return false;

  const [sha, base, head, extra] = execFileSync("git", ["show", "-s", "--format=%H %P", "HEAD"], {
    encoding: "utf8",
  })
    .trim()
    .split(" ");
  return sha === GITHUB_SHA && !extra && message.trim() === `Merge ${head} into ${base}`;
}

export default {
  extends: ["@commitlint/config-conventional"],
  defaultIgnores: false,
  ignores: [
    isPullRequestMerge,
    (message) =>
      /^Merge (?:pull request #\d+ from |(?:remote-tracking )?branch '|tag ')/.test(message),
  ],
};
