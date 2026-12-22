module.exports = {
  extends: ["@commitlint/config-conventional"],
  rules: {
    "type-enum": [
      2,
      "always",
      [
        "feat",
        "fix",
        "docs",
        "refactor",
        "test",
        "perf",
        "build",
        "ci",
        "chore",
        "merge",
        "revert",
      ],
    ],
    "type-case": [2, "always", "lower-case"],
    "header-max-length": [2, "always", 120],
    "body-max-line-length": [2, "always", 200],
  },
};
