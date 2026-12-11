import assert from "node:assert/strict";
import test from "node:test";
import type { OrganizationPayPalSettings } from "@prisma/client";
import { getPayPalConnection } from "../paypal/client.ts";
import { encryptPayPalSecret, PayPalConfigurationError } from "../paypal/settings.ts";

test("PayPal resolves the client ID and secret from the same source", (t) => {
  const environment = {
    PAYPAL_CLIENT_ID: "",
    PAYPAL_CLIENT_SECRET: " ",
    PAYPAL_ENVIRONMENT: "sandbox",
    PAYPAL_PARTNER_ATTRIBUTION_ID: "fixture-attribution",
    PAYPAL_SETTINGS_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
  };
  const previous = Object.fromEntries(Object.keys(environment).map((key) => [key, process.env[key]]));
  Object.assign(process.env, environment);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const saved: OrganizationPayPalSettings = {
    organizationId: 1,
    friendlyName: null,
    environment: "sandbox",
    clientId: "saved-client",
    clientSecretCipher: encryptPayPalSecret(1, "saved-fixture-secret"),
    partnerMerchantId: "saved-merchant",
    partnerAttributionId: "saved-attribution",
    webhookId: "saved-webhook",
    cardsEnabled: false,
    payPalEnabled: true,
    venmoEnabled: true,
    creditEnabled: true,
    tokenizeEnabled: false,
  };

  const savedConnection = getPayPalConnection(saved);
  assert.equal(savedConnection?.clientId, "saved-client");
  assert.equal(savedConnection?.secret, "saved-fixture-secret");
  assert.equal(getPayPalConnection(), null);
  assert.throws(
    () => getPayPalConnection({ ...saved, clientSecretCipher: "invalid-ciphertext" }),
    PayPalConfigurationError,
  );

  process.env.PAYPAL_CLIENT_ID = "override-client";
  assert.throws(() => getPayPalConnection(saved), PayPalConfigurationError);

  process.env.PAYPAL_CLIENT_SECRET = "override-fixture-secret";
  const overrideConnection = getPayPalConnection(saved);
  assert.equal(overrideConnection?.clientId, "override-client");
  assert.equal(overrideConnection?.secret, "override-fixture-secret");
  assert.deepEqual(getPayPalConnection(), overrideConnection);

  delete process.env.PAYPAL_CLIENT_ID;
  assert.throws(() => getPayPalConnection(saved), PayPalConfigurationError);
});
