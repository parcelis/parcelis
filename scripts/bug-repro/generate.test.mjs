import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { sourceContext } from "./groq.mjs";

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

const testPlan = {
  kind: "test",
  authenticated: false,
  steps: [{ op: "goto", path: "/login?mode=reset" }],
  expected: { op: "visible", by: "role", role: "heading", name: "Choose a new password" },
  observed: { op: "visible", by: "role", role: "heading", name: "Welcome back" },
};

for (const [name, payload, finishReason, error] of [
  ["writes a validated reproduction plan", testPlan, "stop"],
  ["accepts a needs-info result", { kind: "needs-info" }, "stop"],
  ["logs a bounded reason", { kind: "needs-info", reason: "missing-fixture" }, "stop"],
  ["rejects free text", { kind: "needs-info", reason: "private model output" }, "stop", /Invalid needs-info reason/],
  [
    "rejects an unsafe plan",
    { ...testPlan, steps: [{ op: "goto", path: "//example.com" }] },
    "stop",
    /Only local application routes/,
  ],
  ["rejects a truncated completion", testPlan, "length", /exceeded its completion token limit/],
  [
    "rejects malformed JSON without logging model output",
    "private model output",
    "stop",
    /Model output is not valid JSON/,
  ],
]) {
  test(`Groq ${name}`, (t) => {
    const directory = mkdtempSync(join(tmpdir(), "parcelis-groq-generation-"));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const issuePath = join(directory, "issue.json");
    const outputPath = join(directory, "plan.json");
    writeFileSync(issuePath, JSON.stringify({ title: "Synthetic issue", body: "Synthetic body" }));

    const content = typeof payload === "string" ? payload : JSON.stringify(payload);
    const completion = { choices: [{ finish_reason: finishReason, message: { content } }] };
    const mockFetch = `
      import assert from "node:assert/strict";
      globalThis.fetch = async (url, options) => {
        assert.equal(url, "https://api.groq.com/openai/v1/chat/completions");
        const { messages, response_format } = JSON.parse(options.body);
        assert.deepEqual(response_format, { type: "json_object" });
        assert.match(messages[1].content, /"steps"/);
        assert.doesNotMatch(messages[0].content, /start_path/);
        return Response.json(${JSON.stringify(completion)});
      };
    `;
    const result = spawnSync(
      process.execPath,
      [
        "--import",
        `data:text/javascript,${encodeURIComponent(mockFetch)}`,
        "scripts/bug-repro/generate.mjs",
        issuePath,
        outputPath,
        directory,
      ],
      {
        cwd: new URL("../..", import.meta.url),
        env: { ...process.env, PARCELIS_BUG_REPRO_PROVIDER: "groq", GROQ_API_KEY: "fixture" },
        encoding: "utf8",
      },
    );

    assert.doesNotMatch(result.stdout, /private model output|Synthetic body|Choose a new password/);
    if (error) {
      assert.equal(result.status, 1);
      assert.match(result.stderr, error);
      assert.doesNotMatch(result.stderr, /private model output/);
      assert.throws(() => readFileSync(outputPath), { code: "ENOENT" });
    } else {
      assert.equal(result.status, 0, result.stderr);
      assert.ok(result.stdout.includes(payload.kind === "test"
        ? "steps=1 authenticated=false"
        : `reason=${payload.reason ?? "unspecified"} browser=skipped`));
      assert.deepEqual(JSON.parse(readFileSync(outputPath, "utf8")), payload);
    }
  });
}

test("source excerpts preserve required labels and control types", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "parcelis-controls-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const components = join(directory, "apps/web/components");
  mkdirSync(components, { recursive: true });
  writeFileSync(
    join(components, "maintenance.tsx"),
    "<Label>\n Ticket Title *\n <Input required />\n</Label>\n<Label>Priority *\n<Select />\n</Label>",
  );
  const [source] = sourceContext(directory, "Maintenance", "");
  assert.match(source.excerpt, /Ticket Title \* <Input/);
  assert.match(source.excerpt, /Priority \* <Select/);
});

test("source excerpts retain complete ordered interactions beyond the evidence limit", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "parcelis-workflow-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const tests = join(directory, "tests/bug-repro");
  mkdirSync(tests, { recursive: true });
  const interactions = Array.from({ length: 40 }, (_, i) =>
    `await page.getByRole("button", { name: "Maintenance step ${i}" }).click();`,
  );
  interactions.push(interactions[0]);
  writeFileSync(join(tests, "maintenance.spec.ts"), interactions.join("\n"));

  const [source] = sourceContext(directory, "Maintenance", "");
  assert.deepEqual(source.excerpt.split("\n"), interactions);
});
