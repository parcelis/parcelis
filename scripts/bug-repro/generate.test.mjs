import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

test("generation errors include the underlying cause in stderr", () => {
  const directory = mkdtempSync(join(tmpdir(), "parcelis-bug-repro-"));
  const issuePath = join(directory, "issue.json");
  const outputPath = join(directory, "plan.json");
  const sourceDir = join(directory, "source");
  writeFileSync(issuePath, JSON.stringify({ title: "Synthetic issue", body: "Synthetic body" }));

  try {
    const result = spawnSync(
      process.execPath,
      ["scripts/bug-repro/generate.mjs", issuePath, outputPath, sourceDir],
      {
        cwd: new URL("../..", import.meta.url),
        env: { ...process.env, PARCELIS_BUG_REPRO_PROVIDER: "groq", GROQ_API_KEY: "" },
        encoding: "utf8",
      },
    );
    assert.equal(result.status, 1);
    assert.match(
      result.stderr,
      /Bug reproduction plan generation failed: GROQ_API_KEY is not configured/,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
