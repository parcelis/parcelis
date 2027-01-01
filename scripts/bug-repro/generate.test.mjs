import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { structuredPlanSchema } from "./plan.mjs";
import { groqResponseFormat, sourceContext } from "./groq.mjs";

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

test("Groq response schema covers nullable-in-practice fields", () => {
  assert.deepEqual(structuredPlanSchema.required, [
    "kind",
    "authenticated",
    "start_path",
    "actions",
    "expected",
    "observed",
  ]);
  const action = structuredPlanSchema.properties.actions.items;
  assert.deepEqual(action.required, ["op", "by", "role", "name", "value", "path"]);
  assert.equal(action.properties.value.type, "string");
  assert.equal(action.properties.path.type, "string");
  assert.equal(structuredPlanSchema.properties.actions.maxItems, 14);
});

test("source context includes regression workflows for UI bug reports", () => {
  const directory = mkdtempSync(join(tmpdir(), "parcelis-bug-repro-source-"));
  const regressionDir = join(directory, "tests", "bug-repro");
  const appDir = join(directory, "apps", "web", "app");
  const apiDir = join(directory, "apps", "api", "src");
  const componentDir = join(directory, "apps", "web", "components");
  const e2eDir = join(directory, "tests", "e2e");
  mkdirSync(regressionDir, { recursive: true });
  mkdirSync(appDir, { recursive: true });
  mkdirSync(apiDir, { recursive: true });
  mkdirSync(componentDir, { recursive: true });
  mkdirSync(e2eDir, { recursive: true });
  writeFileSync(
    join(regressionDir, "issue-825.spec.ts"),
    'test("maintenance ticket tenant requester", async () => {});\n',
  );

  try {
    const context = sourceContext(
      directory,
      "Maintenance ticket creation fails for tenant requester",
      "Navigate to the Maintenance page and create an item.",
    );
    assert.equal(context.some(({ file }) => file.includes("issue-825.spec.ts")), true);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("source context tolerates directories omitted from workflow archives", () => {
  const directory = mkdtempSync(join(tmpdir(), "parcelis-bug-repro-source-"));

  try {
    assert.doesNotThrow(() =>
      sourceContext(directory, "Maintenance ticket creation fails", "Navigate to maintenance"),
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("Groq uses JSON-object mode instead of provider-side JSON schema validation", () => {
  assert.deepEqual(groqResponseFormat, { type: "json_object" });
});
