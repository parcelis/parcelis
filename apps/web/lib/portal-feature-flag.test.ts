import assert from "node:assert/strict";
import test from "node:test";
import { getFeatureFlags } from "@parcelis/schemas";

test("the portal is enabled only by an explicit true flag", () => {
  for (const value of [undefined, "", "false", "TRUE", "1"]) {
    assert.equal(getFeatureFlags({ FEATURE_FLAG_PORTAL_ENABLED: value }).portal, false);
  }
  assert.equal(getFeatureFlags({ FEATURE_FLAG_PORTAL_ENABLED: "true" }).portal, true);
});
