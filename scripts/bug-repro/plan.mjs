import { isDeepStrictEqual } from "node:util";

// Treat model output as data, never executable code.
const roles = new Set(["button", "link", "heading", "textbox", "checkbox", "radio", "combobox", "tab", "menuitem", "option", "dialog", "row", "cell", "listitem", "switch"]);
export const actions = ["selectOption", "click", "fill", "check", "uncheck", "press"];
export const reasons = ["missing-steps", "unclear-controls", "missing-fixture", "unclear-expected", "unclear-symptom", "unsupported-action"];
const assertions = ["visible", "hidden", "text"];
const locatorKinds = ["label", "text", "testid"];
const pressKeys = ["Enter", "Escape", "Tab", "Space", "ArrowDown", "ArrowUp"];
const operations = new Set([...actions, ...assertions]);
// eslint-disable-next-line no-control-regex -- Plan text must exclude ASCII control characters.
const text = (value, max = 500) => typeof value === "string" && value.length > 0 && value.length <= max && !/[\x00-\x1f\x7f]/.test(value);
const keys = (object, allowed) => object && typeof object === "object" && !Array.isArray(object) && Object.keys(object).every((key) => allowed.includes(key));
function requireThat(condition, message) {
  if (!condition) throw new Error(message);
}
export function validatePlan(plan) {
  if (plan?.kind === "needs-info") {
    requireThat(keys(plan, ["kind", "reason"]), "Unexpected needs-info fields");
    requireThat(!("reason" in plan) || reasons.includes(plan.reason), "Invalid needs-info reason");
    return plan;
  }
  requireThat(keys(plan, ["kind", "authenticated", "steps", "expected", "observed"]), "Invalid plan object");
  requireThat(plan.kind === "test" && typeof plan.authenticated === "boolean", "Invalid plan kind");
  requireThat(Array.isArray(plan.steps) && plan.steps.length >= 1 && plan.steps.length <= 15, "Invalid steps");
  function validateStep(step, location, assertion = false) {
    requireThat(keys(step, ["op", "path", "by", "name", "role", "value"]), "Invalid step fields");
    if (step.op === "goto") {
      requireThat(!assertion && keys(step, ["op", "path"]) && text(step.path, 300) &&
        /^\/(?!\/)[a-zA-Z0-9/_?&=.%#-]*$/.test(step.path) &&
        !/%(?:2f|5c|00|0a|0d)/i.test(step.path) &&
        !step.path.split(/[/?#]/).includes(".."), "Only local application routes are allowed");
      return;
    }
    requireThat(operations.has(step.op), `Unsupported operation at ${location}. Allowed operations are ${(assertion ? assertions : actions).join(", ")}`);
    requireThat((assertion ? assertions : actions).includes(step.op), "Wrong operation phase");
    requireThat(!("path" in step) && ["role", ...locatorKinds].includes(step.by) && text(step.name, 200), "Invalid locator");
    requireThat(step.by === "role" ? roles.has(step.role) : !("role" in step), "Invalid role");
    if (["fill", "selectOption", "text"].includes(step.op)) {
      requireThat(text(step.value) && (step.op === "text" || !/https?:|www\.|@(?!(?:example\.(?:com|test)|parcelis\.test)(?![\w.-]))/i.test(step.value)), "Use synthetic values, not external URLs or addresses");
    } else if (step.op === "press") {
      requireThat(pressKeys.includes(step.value), "Unsupported key");
    } else requireThat(!("value" in step), "Unexpected value");
  }
  plan.steps.forEach((step, index) => validateStep(step, `step ${index + 1}`));
  requireThat(plan.steps[0].op === "goto", "Start with navigation");
  validateStep(plan.expected, "expected", true);
  validateStep(plan.observed, "observed", true);
  requireThat(plan.observed.op !== "hidden", "Observed symptom must be positive evidence");
  requireThat(!isDeepStrictEqual(plan.expected, plan.observed), "Expected and observed assertions must differ");
  return plan;
}

export function parsePlan(raw) {
  const trimmed = raw.trim();
  if (trimmed.length > 30000) throw new Error("Model output exceeds limit");
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/);
  let plan;
  try {
    plan = JSON.parse(fenced ? fenced[1] : trimmed);
  } catch {
    throw new Error("Model output is not valid JSON");
  }
  return validatePlan(plan);
}

export function classify({ expected, observed }) {
  if (expected === true && observed === false) return "not-reproduced";
  if (expected === false && observed === true) return "reproduced";
  return "inconclusive";
}
