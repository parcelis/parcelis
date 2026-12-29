// Treat model output as data, never executable code.
const roles = new Set(["button", "link", "heading", "textbox", "checkbox", "radio", "combobox", "tab", "menuitem", "option", "dialog", "row", "cell", "listitem", "switch"]);
const actions = ["click", "fill", "check", "uncheck", "press"];
const assertions = ["visible", "hidden", "text"];
const locatorKinds = ["label", "text", "testid"];
const pressKeys = ["Enter", "Escape", "Tab", "Space", "ArrowDown", "ArrowUp"];
const operations = new Set([...actions, ...assertions]);
const string = { type: "string" };
const choices = (...values) => ({ ...string, enum: values });
const object = (properties) => ({
  type: "object", properties, required: Object.keys(properties), additionalProperties: false,
});
const locatorOptions = (ops, extra = {}) => [
  object({ op: choices(...ops), by: choices("role"), role: choices(...roles), name: string, ...extra }),
  object({ op: choices(...ops), by: choices(...locatorKinds), name: string, ...extra }),
];
export const structuredPlanSchema = object({
  plan: {
    anyOf: [
      object({ kind: choices("needs-info") }),
      object({
        kind: choices("test"),
        authenticated: { type: "boolean" },
        steps: {
          type: "array",
          items: {
            anyOf: [
              object({ op: choices("goto"), path: string }),
              ...locatorOptions(actions.filter((op) => op !== "fill" && op !== "press")),
              ...locatorOptions(["fill"], { value: string }),
              ...locatorOptions(["press"], { value: choices(...pressKeys) }),
            ],
          },
        },
        expected: { anyOf: [...locatorOptions(["visible", "hidden"]), ...locatorOptions(["text"], { value: string })] },
        observed: { anyOf: [...locatorOptions(["visible"]), ...locatorOptions(["text"], { value: string })] },
      }),
    ],
  },
});
const text = (value, max = 500) => typeof value === "string" && value.length > 0 && value.length <= max && !/[\x00-\x1f\x7f]/.test(value);
const keys = (object, allowed) => object && typeof object === "object" && !Array.isArray(object) && Object.keys(object).every((key) => allowed.includes(key));
function requireThat(condition, message) {
  if (!condition) throw new Error(message);
}
export function validatePlan(plan) {
  requireThat(keys(plan, ["kind", "authenticated", "steps", "expected", "observed"]), "Invalid plan object");
  if (plan.kind === "needs-info") {
    requireThat(Object.keys(plan).length === 1, "Unexpected needs-info fields");
    return plan;
  }
  requireThat(plan.kind === "test" && typeof plan.authenticated === "boolean", "Invalid plan kind");
  requireThat(Array.isArray(plan.steps) && plan.steps.length >= 1 && plan.steps.length <= 15, "Invalid steps");
  function validateStep(step, assertion = false) {
    requireThat(keys(step, ["op", "path", "by", "name", "role", "value"]), "Invalid step fields");
    if (step.op === "goto") {
      requireThat(!assertion && keys(step, ["op", "path"]) && text(step.path, 300) &&
        /^\/(?!\/)[a-zA-Z0-9/_?&=.%#-]*$/.test(step.path) &&
        !/%(?:2f|5c|00|0a|0d)/i.test(step.path) &&
        !step.path.split(/[/?#]/).includes(".."), "Only local application routes are allowed");
      return;
    }
    requireThat(operations.has(step.op), "Unsupported operation");
    requireThat((assertion ? assertions : actions).includes(step.op), "Wrong operation phase");
    requireThat(!("path" in step) && ["role", ...locatorKinds].includes(step.by) && text(step.name, 200), "Invalid locator");
    requireThat(step.by === "role" ? roles.has(step.role) : !("role" in step), "Invalid role");
    if (["fill", "text"].includes(step.op)) {
      requireThat(text(step.value) && (step.op !== "fill" || !/https?:|www\.|@(?!(?:example\.(?:com|test)|parcelis\.test)\b)/i.test(step.value)), "Use synthetic values, not external URLs or addresses");
    } else if (step.op === "press") {
      requireThat(pressKeys.includes(step.value), "Unsupported key");
    } else requireThat(!("value" in step), "Unexpected value");
  }
  plan.steps.forEach((step) => validateStep(step));
  requireThat(plan.steps[0].op === "goto", "Start with navigation");
  validateStep(plan.expected, true);
  validateStep(plan.observed, true);
  requireThat(plan.observed.op !== "hidden", "Observed symptom must be positive evidence");
  requireThat(JSON.stringify(plan.expected) !== JSON.stringify(plan.observed), "Expected and observed assertions must differ");
  return plan;
}

export function parsePlan(raw) {
  const trimmed = raw.trim();
  if (trimmed.length > 30000) throw new Error("Model output exceeds limit");
  const fenced = trimmed.match(/^\`\`\`(?:json)?\s*([\s\S]*?)\s*\`\`\`$/);
  return validatePlan(JSON.parse(fenced ? fenced[1] : trimmed));
}

export function classify({ expected, observed }) {
  if (expected === true && observed === false) return "not-reproduced";
  if (expected === false && observed === true) return "reproduced";
  return "inconclusive";
}
