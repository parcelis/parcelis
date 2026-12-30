import assert from "node:assert/strict";
import test from "node:test";
import { getFeatureFlags } from "@parcelis/schemas";
import { isDisabledPortalPath } from "./portal-feature-flag.ts";

test("the portal is enabled only by an explicit true flag", () => {
  for (const value of [undefined, "", "false", "TRUE", "1"]) {
    assert.equal(getFeatureFlags({ FEATURE_FLAG_PORTAL_ENABLED: value }).portal, false);
  }
  assert.equal(getFeatureFlags({ FEATURE_FLAG_PORTAL_ENABLED: "true" }).portal, true);
});

test("disabled portal routes are blocked before rendering", () => {
  for (const path of ["/portal", "/portal/", "/portal/invoices", "/o/acme/portal", "/o/acme/portal/invoices"]) {
    assert.equal(isDisabledPortalPath(path, {}), true, path);
    assert.equal(isDisabledPortalPath(path, { FEATURE_FLAG_PORTAL_ENABLED: "true" }), false, path);
  }
  for (const path of ["/", "/portals", "/o/acme/portals", "/o/acme/settings"]) {
    assert.equal(isDisabledPortalPath(path, {}), false, path);
  }
});
