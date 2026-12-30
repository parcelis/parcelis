import assert from "node:assert/strict";
import { test } from "node:test";
import { getPortalLoginDestination } from "./portal-login.ts";

test("preserves a tenant portal destination and query", () => {
  assert.equal(getPortalLoginDestination("/portal/leases?status=active"), "/portal/leases?status=active");
  assert.equal(getPortalLoginDestination("/portal?tab=overview"), "/portal?tab=overview");
});

test("falls back to the portal home for external, staff, and login destinations", () => {
  for (const destination of [
    null,
    "https://other.example/portal",
    "//other.example/portal",
    "/\t/other.example/portal",
    "/\t/[::1",
    "/properties",
    "/portal/../properties",
    "/portal/%2e%2e/properties",
    "/portal/login?next=/portal",
    "/portal/login/",
  ]) {
    assert.equal(getPortalLoginDestination(destination), "/portal");
  }
});
