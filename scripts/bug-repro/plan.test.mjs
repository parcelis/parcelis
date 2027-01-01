import { test } from "node:test";
import assert from "node:assert/strict";
import { validatePlan, parsePlan, classify } from "./plan.mjs";
const sample = () => ({
  kind: "test", authenticated: false,
  steps: [{ op: "goto", path: "/login" }, { op: "click", by: "role", role: "button", name: "Forgot your password?" }],
  expected: { op: "visible", by: "role", role: "heading", name: "Reset your password" },
  observed: { op: "visible", by: "role", role: "heading", name: "Welcome back" },
});
test("valid bounded plan and needs-info", () => {
  assert.deepEqual(parsePlan(JSON.stringify(sample())), sample());
  assert.deepEqual(validatePlan({ kind: "needs-info" }), { kind: "needs-info" });
});
test("rejects executable code, external navigation, unsupported actions, extra keys and ambiguous assertions", () => {
  for (const path of ["https://example.com", "//example.com", "/%2fexample.com", "/../login", "/\\example.com"]) {
    const plan = sample(); plan.steps[0].path = path;
    assert.throws(() => validatePlan(plan));
  }
  for (const step of [{ op: "eval", value: "process.env" }, { op: "goto", path: "/", command: "ls" }, { op: "fill", by: "label", name: "URL", value: "https://example.com" }]) {
    const plan = sample(); plan.steps.push(step); assert.throws(() => validatePlan(plan));
  }
  const plan = sample(); plan.observed = plan.expected;
  assert.throws(() => validatePlan(plan));
  const { name, role, by, op } = plan.expected;
  plan.observed = { name, role, by, op };
  assert.throws(() => validatePlan(plan), /assertions must differ/);
  assert.throws(() => parsePlan("not JSON"));
});
test("fill values allow only complete synthetic email domains", () => {
  const plan = sample();
  const step = { op: "fill", by: "label", name: "Email", value: "user@example.com" };
  plan.steps.push(step);
  assert.doesNotThrow(() => validatePlan(plan));
  step.value = "user@example.com.attacker.org";
  assert.throws(() => validatePlan(plan), /synthetic values/);
});
test("only corroborated assertions count as reproduced", () => {
  assert.equal(classify({ expected: false, observed: true }), "reproduced");
  assert.equal(classify({ expected: true, observed: false }), "not-reproduced");
  assert.equal(classify({ expected: false, observed: false }), "inconclusive");
  assert.equal(classify({ expected: true, observed: true }), "inconclusive");
});

test("native dropdown selection requires a bounded synthetic option label", () => {
  const plan = sample();
  const step = { op: "selectOption", by: "role", role: "combobox", name: "Priority *", value: "Urgent" };
  plan.steps.push(step);
  assert.deepEqual(parsePlan(JSON.stringify(plan)), plan);
  for (const value of ["", undefined, "https://example.com", "a".repeat(501)]) {
    assert.throws(() => validatePlan({ ...plan, steps: [...plan.steps, { ...step, value }] }));
  }
});

test("unsupported operations identify their position without echoing model output", () => {
  const plan = sample();
  for (const location of ["expected", "observed"]) {
    const invalid = { ...plan, [location]: { op: "untrusted" } };
    assert.throws(() => validatePlan(invalid), new RegExp("Unsupported operation at " + location));
  }
  plan.steps.push({ op: "untrusted" });
  assert.throws(() => validatePlan(plan), (error) => {
    assert.match(error.message, /Unsupported operation at step 3/);
    assert.doesNotMatch(error.message, /untrusted/);
    return true;
  });
});
