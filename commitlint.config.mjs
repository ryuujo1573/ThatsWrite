export default {
  extends: ["@commitlint/config-conventional"],
  defaultIgnores: false,
  ignores: [
    (message) =>
      /^Merge (?:pull request #\d+ from |(?:remote-tracking )?branch '|tag ')/.test(message),
  ],
};
