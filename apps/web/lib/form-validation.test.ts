import assert from "node:assert/strict";
import test from "node:test";
import {
  isFieldRequired,
  isStaleRequest,
  mapServerError,
  nullIfBlank,
  omitBlankString,
  parseCurrencyToCents,
  parseDateInput,
  parseOptionalNumber,
  resolveFirstErrorPath,
  shouldSuppressFieldServerError,
  zodPathToFieldPath,
} from "./form-validation.ts";

test("omitBlankString and nullIfBlank distinguish omission from explicit null", () => {
  assert.equal(omitBlankString(undefined), undefined);
  assert.equal(omitBlankString(null), undefined);
  assert.equal(omitBlankString(""), undefined);
  assert.equal(omitBlankString("   \t\n "), undefined);
  assert.equal(omitBlankString("hello"), "hello");

  assert.equal(nullIfBlank(undefined), null);
  assert.equal(nullIfBlank(null), null);
  assert.equal(nullIfBlank(""), null);
  assert.equal(nullIfBlank("   "), null);
  assert.equal(nullIfBlank("Review reason"), "Review reason");
});

test("parseOptionalNumber preserves zero and rejects blanks or non-finite values", () => {
  assert.equal(parseOptionalNumber(undefined), undefined);
  assert.equal(parseOptionalNumber(null), undefined);
  assert.equal(parseOptionalNumber(""), undefined);
  assert.equal(parseOptionalNumber("   "), undefined);
  assert.equal(parseOptionalNumber(0), 0);
  assert.equal(parseOptionalNumber("0"), 0);
  assert.equal(parseOptionalNumber("42.5"), 42.5);
  assert.ok(Number.isNaN(parseOptionalNumber("abc")));
  assert.ok(Number.isNaN(parseOptionalNumber(Number.POSITIVE_INFINITY)));
  assert.ok(Number.isNaN(parseOptionalNumber(Number.NaN)));
});

test("parseCurrencyToCents converts valid currency, preserves zero, and rejects invalid precision", () => {
  assert.equal(parseCurrencyToCents(undefined), undefined);
  assert.equal(parseCurrencyToCents(""), undefined);
  assert.equal(parseCurrencyToCents("  "), undefined);
  assert.equal(parseCurrencyToCents(0), 0);
  assert.equal(parseCurrencyToCents("0"), 0);
  assert.equal(parseCurrencyToCents("0.00"), 0);
  assert.equal(parseCurrencyToCents("$1,234.56"), 123456);
  assert.equal(parseCurrencyToCents("-12.5"), -1250);
  assert.equal(parseCurrencyToCents(19.99), 1999);
  assert.ok(Number.isNaN(parseCurrencyToCents("10.123")));
  assert.ok(Number.isNaN(parseCurrencyToCents("not-money")));
  assert.ok(Number.isNaN(parseCurrencyToCents(Number.NaN)));
});

test("parseDateInput handles date-only boundaries, instants, blanks, and invalid dates", () => {
  assert.equal(parseDateInput(""), undefined);
  assert.equal(parseDateInput(null), undefined);

  const leapDay = parseDateInput("2024-02-29");
  assert.ok(leapDay instanceof Date);
  assert.equal(leapDay.toISOString(), "2024-02-29T00:00:00.000Z");

  const invalidCalendarDate = parseDateInput("2025-02-29");
  assert.ok(invalidCalendarDate instanceof Date);
  assert.ok(Number.isNaN(invalidCalendarDate.getTime()));

  const instant = parseDateInput("2026-07-15T12:30:00Z");
  assert.ok(instant instanceof Date);
  assert.equal(instant.toISOString(), "2026-07-15T12:30:00.000Z");
});

test("isFieldRequired evaluates boolean and predicate metadata with false preserved", () => {
  assert.equal(isFieldRequired(undefined, { values: { active: false }, action: "create", context: null }), false);
  assert.equal(isFieldRequired(true, { values: { active: false }, action: "create", context: null }), true);
  assert.equal(
    isFieldRequired(({ values }) => values.rentAgain === "REVIEW", {
      values: { rentAgain: "YES" },
      action: "edit",
      context: null,
    }),
    false,
  );
  assert.equal(
    isFieldRequired(({ values }) => values.rentAgain === "REVIEW", {
      values: { rentAgain: "REVIEW" },
      action: "edit",
      context: null,
    }),
    true,
  );
});

test("zodPathToFieldPath and resolveFirstErrorPath preserve visual order", () => {
  assert.equal(zodPathToFieldPath(["items", 2, "description"]), "items.2.description");
  assert.equal(zodPathToFieldPath(["email"]), "email");
  assert.equal(
    resolveFirstErrorPath(["rentAgainReason", "email"], ["firstName", "lastName", "email", "rentAgainReason"]),
    "email",
  );
  assert.equal(resolveFirstErrorPath(["custom"], ["firstName"]), "custom");
  assert.equal(resolveFirstErrorPath([], ["firstName"]), null);
});

test("isStaleRequest and shouldSuppressFieldServerError detect stale sessions and changed values", () => {
  assert.equal(isStaleRequest(1, 2), true);
  assert.equal(isStaleRequest(2, 2), false);
  assert.equal(
    shouldSuppressFieldServerError("alex@example.com", " ALEX@example.com ", (v) =>
      String(v).trim().toLowerCase(),
    ),
    false,
  );
  assert.equal(
    shouldSuppressFieldServerError("alex@example.com", "other@example.com", (v) =>
      String(v).trim().toLowerCase(),
    ),
    true,
  );
});

test("mapServerError maps typed reasons and suppresses unsafe database or stack messages", () => {
  const duplicateEmail = mapServerError(
    {
      message: "A tenant with this email already exists.",
      data: { code: "CONFLICT", reason: "duplicate_tenant_email" },
    },
    {
      reasonMap: {
        duplicate_tenant_email: { path: "email" },
      },
    },
  );
  assert.deepEqual(duplicateEmail, {
    reason: "duplicate_tenant_email",
    fieldError: { path: "email", message: "A tenant with this email already exists." },
  });

  const unsafePrismaError = mapServerError({
    message: "Invalid `prisma.tenant.create()` invocation:\nUnique constraint failed on the fields: (`email`)",
    data: { code: "INTERNAL_SERVER_ERROR" },
  });
  assert.deepEqual(unsafePrismaError, {
    reason: undefined,
    formError: "Unable to save changes. Please try again.",
  });
});
