import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { test } from "node:test";
import assert from "node:assert/strict";

const workflow = readFileSync(new URL("../../.github/workflows/bug-reproduction.yml", import.meta.url), "utf8");
const { intake, report } = Object.fromEntries(
  [...workflow.matchAll(/^  (intake|report):\n[\s\S]*?^          script: \|\n((?:^ {12}.*\n?)+)/gm)]
    .map(([, name, script]) => [name, script]),
);

test("outside bug submissions produce one status comment and stale runs can be retried", async () => {
  const issue = { state: "open", title: "Save button skips confirmation", labels: ["bug", "needs triage"], author_association: "NONE" };
  const comments = [];
  const issues = {
    get: async () => ({ data: issue }),
    getLabel: async () => {},
    removeLabel: async ({ name }) => { issue.labels = issue.labels.filter((label) => label !== name); },
    addLabels: async ({ labels }) => { issue.labels.push(...labels); },
    createComment: async ({ body }) => comments.push({ id: 1, body, user: { login: "github-actions[bot]" } }),
    updateComment: async ({ body }) => { comments[0].body = body; },
  };
  const execute = async (script, eventName, status) => {
    assert.ok(script, "Workflow script missing");
    const outputs = {};
    await runInNewContext(`(async () => { ${script} })()`, {
      process: { env: { ISSUE_NUMBER: "825", BUG_REPRO_STATUS: status } },
      github: { rest: { issues }, paginate: async () => comments },
      context: { eventName, payload: {}, repo: { owner: "parcelis", repo: "fixture" }, runId: 1, sha: "abc", serverUrl: "https://github.com" },
      core: { setOutput: (key, value) => { outputs[key] = value; } },
    });
    return outputs;
  };

  assert.deepEqual(await execute(intake, "issues"), { run: "true", issue: "825" });
  assert.deepEqual(issue.labels, ["bug", "needs triage", "bug-repro:running"]);
  assert.deepEqual(await execute(intake, "issues"), {});
  assert.equal((await execute(intake, "workflow_dispatch")).run, "true");
  await execute(report, "issues", "reproduced");
  assert.deepEqual(issue.labels, ["bug", "bug-repro:reproduced", "ready for development"]);
  assert.match(comments[0].body, /marked ready for development/);
  assert.match(comments[0].body, /reproduced[\s\S]*actions\/runs\/1/);
  issue.labels = ["bug", "needs triage", "bug-repro:running"];
  await execute(report, "issues");
  assert.deepEqual(issue.labels, ["bug", "needs triage", "bug-repro:error"]);
  assert.equal(comments.length, 1);
  assert.match(comments[0].body, /Bug Reproduction: error/);

  issue.labels = ["enhancement"];
  assert.deepEqual(await execute(intake, "issues"), {});
  issue.labels = ["bug", "security"];
  assert.deepEqual(await execute(intake, "issues"), {});
});
