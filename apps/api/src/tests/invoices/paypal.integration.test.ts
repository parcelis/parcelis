import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { PrismaClient, PrismaPg } from "@parcelis/db";
import { reconcileDuePayPalOrders, reconcileOrder } from "@parcelis/db/paypal";
import { TRPCError } from "@trpc/server";
import { createIsolatedTestSchema } from "../../../../../scripts/outbox-test-database.mjs";
import { getOrganizationPayPalConfig, getPayPalConfig } from "../../paypal/client";
import { handlePayPalWebhook } from "../../paypal/webhook";
import type { Context } from "../../router/context";
import { paypalRouter } from "../../router/paypal.router";

test("PayPal settings report an empty gateway when there is no configuration", async (t) => {
  const environment = process.env.PAYPAL_ENVIRONMENT;
  delete process.env.PAYPAL_ENVIRONMENT;
  t.after(() => {
    if (environment !== undefined) process.env.PAYPAL_ENVIRONMENT = environment;
  });
  const caller = paypalRouter.createCaller({
    prisma: {
      organizationPayPalSettings: { findUnique: async () => null },
      payPalMerchant: { findUnique: async () => null },
    },
    session: { user: { id: 42, role: "administrator" } },
    organization: { organizationId: 1, role: "administrator" },
  } as unknown as Context);

  assert.deepEqual(await caller.settings(), {
    configured: false,
    environment: null,
    connected: false,
    started: false,
    cardsEnabled: false,
    friendlyName: null,
    gatewayId: null,
    gatewayEnvironment: null,
    archived: false,
  });
});

const databaseUrl = process.env.PAYPAL_INTEGRATION_TEST === "1" ? process.env.DATABASE_URL : undefined;
if (
  process.env.PAYPAL_INTEGRATION_TEST === "1" &&
  (!databaseUrl || !["localhost", "127.0.0.1"].includes(new URL(databaseUrl).hostname))
) {
  throw new Error("PayPal integration tests require local PostgreSQL.");
}

test(
  "multiparty checkout scopes links, reserves balances, and reconciles capture and refunds once",
  {
    skip: !databaseUrl,
    timeout: 60_000,
  },
  async (t) => {
    const admin = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl! }) });
    t.after(() => admin.$disconnect());
    const isolated = await createIsolatedTestSchema(admin, databaseUrl!, "paypal_test");
    const prisma = new PrismaClient({
      adapter: new PrismaPg({ connectionString: databaseUrl! }, { schema: isolated.schema }),
    });
    t.after(async () => {
      await prisma.$disconnect();
      await isolated.cleanup();
    });
    const organization = await prisma.organization.create({ data: { name: "Payments", slug: isolated.schema } });
    const other = await prisma.organization.create({ data: { name: "Other", slug: `${isolated.schema}-other` } });
    const property = await prisma.property.create({
      data: {
        organizationId: organization.id,
        name: "Test",
        line1: "1 Test Street",
        city: "Test",
        region: "IL",
        postalCode: "60000",
        unitCount: 1,
      },
    });
    const unit = await prisma.unit.create({ data: { propertyId: property.id, name: "1A", marketRateCents: 10_000 } });
    const tenant = await prisma.tenant.create({
      data: {
        organizationId: organization.id,
        firstName: "Test",
        lastName: "Tenant",
        email: "tenant@example.test",
      },
    });
    const lease = await prisma.lease.create({
      data: { organizationId: organization.id, propertyId: property.id, unitId: unit.id },
    });
    await prisma.leaseTenant.create({
      data: { organizationId: organization.id, leaseId: lease.id, tenantId: tenant.id },
    });
    const dueOn = new Date("2030-01-01");
    const invoice = await prisma.invoice.create({
      data: {
        organizationId: organization.id,
        propertyId: property.id,
        leaseId: lease.id,
        tenantId: tenant.id,
        dueOn,
        periodStartsOn: dueOn,
        periodEndsOn: dueOn,
        amountCents: 10_000,
        balanceCents: 10_000,
        recipients: { create: { tenantId: tenant.id } },
      },
    });
    const merchantId = "SELLER1234567";
    const trackingId = randomUUID();
    await prisma.payPalMerchant.create({
      data: {
        organizationId: organization.id,
        environment: "sandbox",
        trackingId,
        merchantId,
        ready: true,
      },
    });
    const configVariables = {
      PAYPAL_ENVIRONMENT: "sandbox",
      PAYPAL_CLIENT_ID: "platform-client",
      PAYPAL_CLIENT_SECRET: "fixture",
      PAYPAL_PARTNER_MERCHANT_ID: "PARTNER123456",
      PAYPAL_PARTNER_ATTRIBUTION_ID: "PARCELIS_FIXTURE",
      PAYPAL_WEBHOOK_ID: "fixture",
      PAYPAL_SETTINGS_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
      NEXTAUTH_URL: "https://parcelis.example.test",
    };
    const previous = Object.fromEntries(Object.keys(configVariables).map((key) => [key, process.env[key]]));
    Object.assign(process.env, configVariables);
    t.after(() => {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });
    const config = getPayPalConfig()!;
    const credentials = {
      environment: "sandbox" as const,
      clientId: "organization-client",
      clientSecret: "organization-secret",
      partnerMerchantId: "organization-merchant",
      partnerAttributionId: "organization-partner",
      webhookId: "organization-webhook",
      cardsEnabled: true,
      payPalEnabled: true,
      venmoEnabled: true,
      creditEnabled: true,
      tokenizeEnabled: false,
    };
    const noPaymentMethods = {
      ...credentials,
      cardsEnabled: false,
      payPalEnabled: false,
      venmoEnabled: false,
      creditEnabled: false,
    };
    const authCaller = (organization: { id: number; slug: string }, role: string) =>
      paypalRouter.createCaller({
        prisma,
        session: { user: { id: 42, name: "Admin", role: "administrator" } },
        organization: { organizationId: organization.id, organization, role },
      } as unknown as Context);
    const staff = authCaller(organization, "administrator");
    async function assertModeChangeBlocked(message: RegExp) {
      delete process.env.PAYPAL_ENVIRONMENT;
      try {
        await assert.rejects(staff.saveGatewaySettings({ ...credentials, environment: "live" }), {
          code: "CONFLICT",
          message,
        });
      } finally {
        process.env.PAYPAL_ENVIRONMENT = configVariables.PAYPAL_ENVIRONMENT;
      }
    }
    const otherAdmin = authCaller(other, "administrator");
    const tenantCaller = paypalRouter.createCaller({ prisma, session: null, organization: null } as unknown as Context);
    const denied = (code: string) => (error: unknown) => error instanceof TRPCError && error.code === code;
    await assert.rejects(authCaller(organization, "member").connect(), denied("FORBIDDEN"));
    await assert.rejects(otherAdmin.createLink({ invoiceId: invoice.id, tenantId: tenant.id }), denied("NOT_FOUND"));
    await assert.rejects(
      tenantCaller.createLink({ invoiceId: invoice.id, tenantId: tenant.id }),
      denied("UNAUTHORIZED"),
    );
    await assert.rejects(tenantCaller.checkout({ token: "a".repeat(43) }), denied("NOT_FOUND"));

    const { token } = await staff.createLink({ invoiceId: invoice.id, tenantId: tenant.id });
    const otherLink = await staff.createLink({ invoiceId: invoice.id, tenantId: tenant.id });
    let orderId = "ORDER123456";
    let captureId = "CAPTURE123456";
    let money = { currency_code: "USD", value: "100.00" };
    const capture = { id: captureId, status: "COMPLETED", amount: money };
    let orderApproved = false;
    let declineCapture = false;
    let captureStatus = "COMPLETED";
    let remoteCaptureStatus: string | undefined;
    let remoteRefunds: Array<{ id: string; status: string; amount: typeof money }> = [];
    let expectedFunding = "paypal";
    let orderLookups = 0;
    let captures = 0;
    let verifiedSeller = false;
    let verifiedTrackingId: string = trackingId;
    let beforeSellerStatusReturns: (() => Promise<void>) | undefined;
    let onboardingOrganization = other.slug;
    t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(input)).pathname;
      if (path === "/v1/oauth2/token") return Response.json({ access_token: "sandbox-fixture", expires_in: 3600 });
      if (path === "/v2/customer/partner-referrals") {
        const body = JSON.parse(String(init?.body));
        assert.equal(
          body.partner_config_override.return_url,
          `https://parcelis.example.test/o/${onboardingOrganization}/settings/invoicing/connected-accounts?paypal=return`,
        );
        return Response.json({ links: [{ rel: "action_url", href: `${config.checkoutOrigin}/onboard` }] });
      }
      if (path === `/v1/customer/partners/${config.partnerId}/merchant-integrations/${merchantId}`) {
        const assertion = new Headers(init?.headers).get("PayPal-Auth-Assertion")?.split(".")[1] ?? "";
        assert.deepEqual(JSON.parse(Buffer.from(assertion, "base64url").toString("utf8")), {
          iss: config.clientId,
          payer_id: merchantId,
        });
        const response = Response.json({
          merchant_id: merchantId,
          tracking_id: verifiedSeller ? verifiedTrackingId : randomUUID(),
          payments_receivable: true,
          primary_email_confirmed: true,
          oauth_integrations: [
            {
              oauth_third_party: [
                {
                  partner_client_id: config.clientId,
                  scopes: ["https://uri.paypal.com/services/payments/payment/authcapture"],
                },
              ],
            },
          ],
        });
        await beforeSellerStatusReturns?.();
        return response;
      }
      if (path === "/v2/checkout/orders") {
        const body = JSON.parse(String(init?.body));
        assert.equal(body.purchase_units[0].payee.merchant_id, merchantId);
        assert.deepEqual(body.purchase_units[0].amount, money);
        assert.deepEqual(body.payment_source, {
          [expectedFunding]: { experience_context: { shipping_preference: "NO_SHIPPING", user_action: "PAY_NOW" } },
        });
        return Response.json({ id: orderId, status: "CREATED" });
      }
      if (path === `/v2/checkout/orders/${orderId}`) {
        orderLookups += 1;
        if (remoteCaptureStatus) {
          return Response.json({
            id: orderId,
            status: "COMPLETED",
            purchase_units: [
              {
                payee: { merchant_id: merchantId },
                payments: {
                  captures: [{ ...capture, id: captureId, status: remoteCaptureStatus, amount: money }],
                  refunds: remoteRefunds,
                },
              },
            ],
          });
        }
        return Response.json({ id: orderId, status: orderApproved ? "APPROVED" : "CREATED" });
      }
      if (path === `/v2/checkout/orders/${orderId}/capture`) {
        assert.equal(new Headers(init?.headers).get("PayPal-Request-Id"), `capture-${orderId}`);
        await assert.rejects(prisma.invoice.update({ where: { id: invoice.id }, data: { balanceCents: 5_000 } }), {
          code: "P2003",
        });
        if (declineCapture) {
          return Response.json({ details: [{ issue: "INSTRUMENT_DECLINED" }] }, { status: 422 });
        }
        captures += 1;
        remoteCaptureStatus = captureStatus;
        return Response.json({
          id: orderId,
          status: "COMPLETED",
          purchase_units: [
            {
              payee: { merchant_id: merchantId },
              payments: { captures: [{ ...capture, id: captureId, status: captureStatus, amount: money }] },
            },
          ],
        });
      }
      throw new Error(`Unexpected PayPal fixture request ${path}`);
    });

    assert.equal((await otherAdmin.connect()).url, `${config.checkoutOrigin}/onboard?displayMode=minibrowser`);
    await prisma.payPalMerchant.update({
      where: { organizationId: organization.id },
      data: { ready: false, merchantId: null },
    });
    await assert.rejects(staff.refresh({ trackingId: randomUUID(), merchantId }), denied("BAD_REQUEST"));
    await assert.rejects(staff.refresh({ trackingId, merchantId }), denied("PRECONDITION_FAILED"));
    assert.equal((await staff.settings()).connected, false);
    verifiedSeller = true;
    await staff.refresh({ trackingId, merchantId });
    assert.equal((await staff.settings()).connected, true);

    const merchantBeforeRevocation = await prisma.payPalMerchant.update({
      where: { organizationId: organization.id },
      data: { cardsEnabled: true },
    });
    beforeSellerStatusReturns = () =>
      handlePayPalWebhook(prisma, config, {
        id: "consent-revoked",
        event_type: "MERCHANT.PARTNER-CONSENT.REVOKED",
        resource: { tracking_id: trackingId },
      });
    await handlePayPalWebhook(prisma, config, {
      id: "onboarding-completed",
      event_type: "MERCHANT.ONBOARDING.COMPLETED",
      resource: { tracking_id: trackingId, merchant_id: merchantId },
    });
    beforeSellerStatusReturns = undefined;
    const revokedMerchant = await prisma.payPalMerchant.findUniqueOrThrow({
      where: { organizationId: organization.id },
    });
    assert.equal(revokedMerchant.ready, false);
    assert.equal(revokedMerchant.cardsEnabled, false);
    assert.equal(revokedMerchant.revision, merchantBeforeRevocation.revision + 1);
    await staff.refresh({ trackingId, merchantId });

    const linkInput = { invoiceId: invoice.id, tenantId: tenant.id };
    await staff.saveGatewaySettings(noPaymentMethods);
    assert.equal(await staff.invoiceAvailability({ invoiceId: invoice.id }), false);
    await assert.rejects(staff.createLink(linkInput), denied("PRECONDITION_FAILED"));
    assert.equal((await tenantCaller.checkout({ token })).checkout, null);

    await staff.saveGatewaySettings({ ...noPaymentMethods, venmoEnabled: true, cardsEnabled: true });
    assert.equal(await staff.invoiceAvailability({ invoiceId: invoice.id }), true);
    assert.equal((await tenantCaller.checkout({ token })).checkout?.venmoEnabled, true);
    await prisma.invoice.update({ where: { id: invoice.id }, data: { currencyCode: "EUR" } });
    assert.equal(await staff.invoiceAvailability({ invoiceId: invoice.id }), false);
    await assert.rejects(staff.createLink(linkInput), denied("PRECONDITION_FAILED"));
    assert.equal((await tenantCaller.checkout({ token })).checkout, null);
    await assert.rejects(tenantCaller.createOrder({ token, amountCents: 10_000, method: "venmo" }), denied("CONFLICT"));
    await prisma.invoice.update({ where: { id: invoice.id }, data: { currencyCode: "USD" } });
    await staff.saveGatewaySettings(credentials);
    await assert.rejects(
      tenantCaller.createOrder({ token, amountCents: 9_900, invoiceBalanceCents: 9_900, method: "wallet" }),
      denied("CONFLICT"),
    );
    await assert.rejects(
      tenantCaller.createOrder({ token, amountCents: 10_001, invoiceBalanceCents: 10_000, method: "wallet" }),
      denied("CONFLICT"),
    );
    await prisma.lease.update({ where: { id: lease.id }, data: { allowPartialPayments: false } });
    assert.equal((await tenantCaller.checkout({ token })).allowPartialPayments, false);
    await assert.rejects(
      tenantCaller.createOrder({ token, amountCents: 4_000, invoiceBalanceCents: 10_000, method: "wallet" }),
      denied("BAD_REQUEST"),
    );
    await prisma.lease.update({ where: { id: lease.id }, data: { allowPartialPayments: true } });
    await staff.saveGatewaySettings({ ...credentials, payPalEnabled: false, creditEnabled: false });
    await assert.rejects(tenantCaller.createOrder({ token, amountCents: 10_000, method: "wallet" }), denied("CONFLICT"));
    await staff.saveGatewaySettings({ ...credentials, payPalEnabled: false });
    await tenantCaller.createOrder({ token, amountCents: 10_000, method: "wallet" });
    await assertModeChangeBlocked(/open PayPal orders/);
    await handlePayPalWebhook(prisma, config, {
      id: "approval-without-order",
      event_type: "CHECKOUT.ORDER.APPROVED",
      resource: {},
    });
    assert.equal(orderLookups, 0);
    orderApproved = true;
    declineCapture = true;
    await assert.rejects(tenantCaller.confirm({ token, orderId }), denied("CONFLICT"));
    assert.equal((await prisma.invoicePaymentAttempt.findUniqueOrThrow({ where: { id: orderId } })).status, "failed");
    assert.equal(await prisma.invoicePaymentReservation.count({ where: { invoiceId: invoice.id } }), 0);
    orderId = "ORDERRETRY123";
    orderApproved = false;
    declineCapture = false;
    orderLookups = 0;
    await tenantCaller.createOrder({ token, amountCents: 10_000, method: "wallet" });
    await staff.saveGatewaySettings(noPaymentMethods);
    await assert.rejects(tenantCaller.confirm({ token: otherLink.token, orderId }), denied("NOT_FOUND"));
    await assert.rejects(tenantCaller.recoverPayment({ invoiceId: invoice.id }), denied("UNAUTHORIZED"));
    await assert.rejects(
      authCaller(organization, "member").recoverPayment({ invoiceId: invoice.id }),
      denied("FORBIDDEN"),
    );
    assert.equal(await otherAdmin.recoverPayment({ invoiceId: invoice.id }), null);
    assert.equal(orderLookups, 0);
    assert.equal(await staff.recoverPayment({ invoiceId: invoice.id }), null);
    assert.equal(captures, 0);
    assert.equal(await prisma.invoicePaymentReservation.count({ where: { invoiceId: invoice.id } }), 0);

    const reversal = {
      id: "reversal-event",
      event_type: "PAYMENT.CAPTURE.REVERSED",
      resource_type: "refund",
      resource: {
        id: "REVERSAL123456",
        links: [{ rel: "up", href: `https://api-m.sandbox.paypal.com/v2/payments/captures/${captureId}` }],
      },
    };
    await assert.rejects(
      handlePayPalWebhook(prisma, config, reversal, organization.id),
      /reversal capture is not available/,
    );
    await assert.rejects(
      handlePayPalWebhook(
        prisma,
        config,
        { ...reversal, resource_type: "capture", resource: { id: captureId } },
        organization.id,
      ),
      /reversal capture is not available/,
    );
    await handlePayPalWebhook(prisma, config, { ...reversal, resource: { id: reversal.resource.id } });
    orderApproved = true;
    assert.equal(await staff.recoverPayment({ invoiceId: invoice.id }), "completed");
    assert.deepEqual(await tenantCaller.confirm({ token, orderId }), { status: "completed" });
    await assertModeChangeBlocked(/historical payments with a remaining captured balance/);
    await staff.saveGatewaySettings(credentials);

    const completion = {
      id: "capture-event",
      event_type: "PAYMENT.CAPTURE.COMPLETED",
      resource: {
        ...capture,
        payee: { merchant_id: merchantId },
        supplementary_data: { related_ids: { order_id: orderId } },
      },
    };
    await handlePayPalWebhook(prisma, config, completion);
    assert.equal(captures, 1);
    assert.equal(await prisma.invoicePayment.count({ where: { invoiceId: invoice.id } }), 1);
    const settledPayment = await prisma.invoicePayment.findFirstOrThrow({ where: { invoiceId: invoice.id } });
    assert.deepEqual((await staff.paymentActivity({ invoiceId: invoice.id })).managedPayments, [
      { id: settledPayment.id, amountCents: 10_000, reversedAt: null },
    ]);
    const otherActivity = await otherAdmin.paymentActivity({ invoiceId: invoice.id });
    assert.deepEqual(otherActivity, { enabled: false, managedPayments: [], pending: null });
    assert.equal((await tenantCaller.checkout({ token })).balanceCents, 0);
    assert.equal((await tenantCaller.checkout({ token })).order?.captureId, captureId);

    const refund = {
      id: "refund-event",
      event_type: "PAYMENT.CAPTURE.REFUNDED",
      resource: {
        id: "REFUND123456",
        status: "COMPLETED",
        amount: { currency_code: "USD", value: "25.00" },
        links: [{ rel: "up", href: `https://api-m.sandbox.paypal.com/v2/payments/captures/${captureId}` }],
      },
    };
    await assert.rejects(handlePayPalWebhook(prisma, config, refund, other.id), /capture is not available/);
    assert.equal((await tenantCaller.checkout({ token })).balanceCents, 0);
    await handlePayPalWebhook(prisma, config, refund, organization.id);
    await handlePayPalWebhook(prisma, config, { ...refund, id: "duplicate-refund-event" });
    assert.equal((await tenantCaller.checkout({ token })).balanceCents, 2_500);
    assert.equal((await staff.paymentActivity({ invoiceId: invoice.id })).managedPayments[0]?.amountCents, 7_500);
    await assert.rejects(handlePayPalWebhook(prisma, config, reversal, other.id), /reversal capture is not available/);
    assert.equal((await tenantCaller.checkout({ token })).balanceCents, 2_500);
    await handlePayPalWebhook(prisma, config, reversal, organization.id);
    assert.equal((await tenantCaller.checkout({ token })).balanceCents, 10_000);
    assert.ok((await prisma.invoicePayment.findFirstOrThrow({ where: { invoiceId: invoice.id } })).reversedAt);

    orderId = "ORDER987654";
    captureId = "CAPTURE987654";
    orderApproved = false;
    remoteCaptureStatus = undefined;
    captureStatus = "PENDING";
    expectedFunding = "venmo";
    money = { currency_code: "USD", value: "40.00" };
    assert.equal((await tenantCaller.checkout({ token: otherLink.token })).allowPartialPayments, true);
    await tenantCaller.createOrder({
      token: otherLink.token,
      amountCents: 4_000,
      invoiceBalanceCents: 10_000,
      method: "venmo",
    });
    expectedFunding = "paypal";
    orderApproved = true;
    await prisma.invoice.update({ where: { id: invoice.id }, data: { balanceCents: 9_999 } });
    await assert.rejects(tenantCaller.confirm({ token: otherLink.token, orderId }), denied("CONFLICT"));
    await prisma.invoice.update({ where: { id: invoice.id }, data: { balanceCents: 10_000 } });
    await prisma.lease.update({ where: { id: lease.id }, data: { allowPartialPayments: false } });
    await assert.rejects(tenantCaller.confirm({ token: otherLink.token, orderId }), denied("CONFLICT"));
    await prisma.lease.update({ where: { id: lease.id }, data: { allowPartialPayments: true } });
    orderApproved = false;
    const nextCheck = async () => {
      const order = await prisma.invoicePaymentAttempt.findUniqueOrThrow({ where: { id: orderId } });
      assert.ok(order.nextCheckAt);
      return order.nextCheckAt;
    };
    const approval = {
      id: "approval-event",
      event_type: "CHECKOUT.ORDER.APPROVED",
      resource: { id: orderId },
    };
    await handlePayPalWebhook(prisma, config, { ...approval, resource: { id: "UNKNOWNORDER" } });
    const firstCheck = await nextCheck();
    assert.deepEqual(await reconcileDuePayPalOrders(prisma, config, new Date(firstCheck.getTime() - 1)), {
      checked: 0,
      failed: 0,
      skipped: 0,
    });
    assert.deepEqual(await reconcileDuePayPalOrders(prisma, config, firstCheck), {
      checked: 1,
      failed: 0,
      skipped: 0,
    });
    assert.equal(captures, 1);
    assert.equal((await staff.paymentActivity({ invoiceId: invoice.id })).pending, null);
    assert.equal((await nextCheck()).getTime() - firstCheck.getTime(), 60_000);

    orderApproved = true;
    const approvalCheck = await nextCheck();
    await Promise.all([
      reconcileDuePayPalOrders(prisma, config, approvalCheck),
      reconcileDuePayPalOrders(prisma, config, approvalCheck),
    ]);
    assert.equal(captures, 2);
    assert.deepEqual((await staff.paymentActivity({ invoiceId: invoice.id })).pending, {
      amountCents: 4_000,
      currencyCode: "USD",
      tenant: { firstName: "Test", lastName: "Tenant" },
      needsReview: false,
    });
    assert.equal((await tenantCaller.checkout({ token: otherLink.token })).balanceCents, 10_000);
    assert.equal(await prisma.invoicePayment.count({ where: { invoiceId: invoice.id, reversedAt: null } }), 0);
    assert.equal((await otherAdmin.paymentActivity({ invoiceId: invoice.id })).pending, null);

    remoteCaptureStatus = "COMPLETED";
    const completionCheck = await nextCheck();
    assert.deepEqual(
      await reconcileDuePayPalOrders(
        prisma,
        (organizationId) => getOrganizationPayPalConfig(prisma, organizationId),
        completionCheck,
      ),
      { checked: 1, failed: 0, skipped: 0 },
    );
    await handlePayPalWebhook(prisma, config, approval);
    assert.equal(captures, 2);
    assert.equal(await prisma.invoicePayment.count({ where: { invoiceId: invoice.id, reversedAt: null } }), 1);
    assert.equal((await staff.paymentActivity({ invoiceId: invoice.id })).pending, null);
    const partial = await tenantCaller.checkout({ token: otherLink.token });
    assert.equal(partial.balanceCents, 6_000);
    assert.equal(partial.invoiceStatus, "open");
    assert.equal(partial.order?.amountCents, 4_000);
    assert.ok(partial.order?.captureId);
    assert.ok(partial.checkout);
    assert.equal((await prisma.invoicePaymentAttempt.findUniqueOrThrow({ where: { id: orderId } })).nextCheckAt, null);

    orderId = "ORDERVOID123";
    captureId = "CAPTUREVOID123";
    remoteCaptureStatus = undefined;
    captureStatus = "PENDING";
    money = { currency_code: "USD", value: "10.00" };
    await tenantCaller.createOrder({
      token: otherLink.token,
      amountCents: 1_000,
      invoiceBalanceCents: 6_000,
      method: "wallet",
    });
    orderApproved = true;
    assert.deepEqual(await tenantCaller.confirm({ token: otherLink.token, orderId }), { status: "pending" });
    const concurrentRefund = {
      id: "refund-during-capture",
      event_type: "PAYMENT.CAPTURE.REFUNDED",
      resource: {
        id: "REFUNDPENDING123",
        status: "COMPLETED",
        amount: { currency_code: "USD", value: "5.00" },
        supplementary_data: { related_ids: { capture_id: partial.order.captureId } },
      },
    };
    await handlePayPalWebhook(prisma, config, concurrentRefund);
    await handlePayPalWebhook(prisma, config, concurrentRefund);
    assert.deepEqual(await prisma.invoicePaymentReservation.findUnique({ where: { invoiceId: invoice.id } }), {
      invoiceId: invoice.id,
      orderId,
      balanceCents: 6_500,
    });
    assert.equal((await tenantCaller.checkout({ token: otherLink.token })).balanceCents, 6_500);
    const voidedOrder = await prisma.invoicePaymentAttempt.findUniqueOrThrow({ where: { id: orderId } });
    assert.equal(
      await reconcileOrder(prisma, config, voidedOrder, {
        id: orderId,
        status: "VOIDED",
        purchase_units: [],
      }),
      "failed",
    );
    assert.equal(await prisma.invoicePaymentReservation.findUnique({ where: { invoiceId: invoice.id } }), null);
    assert.equal((await prisma.invoicePaymentAttempt.findUniqueOrThrow({ where: { id: orderId } })).status, "failed");
    assert.equal((await tenantCaller.checkout({ token: otherLink.token })).processing, false);

    orderId = "ORDERREFUNDED123";
    captureId = "CAPTUREREFUNDED123";
    remoteCaptureStatus = undefined;
    await tenantCaller.createOrder({ token: otherLink.token, amountCents: 1_000, method: "wallet" });
    assert.deepEqual(await tenantCaller.confirm({ token: otherLink.token, orderId }), { status: "pending" });
    const recoveredRefund = { id: "REFUNDFROMORDER123", status: "COMPLETED", amount: { ...money, value: "4.00" } };
    remoteCaptureStatus = "REFUNDED";
    remoteRefunds = [
      recoveredRefund,
      { id: "REFUNDFROMORDER456", status: "COMPLETED", amount: { ...money, value: "6.00" } },
    ];
    const adjustmentsTable = `"${isolated.schema}"."InvoicePaymentAdjustment"`;
    await prisma.$executeRawUnsafe(
      `ALTER TABLE ${adjustmentsTable} ADD CONSTRAINT "reject_second_refund" CHECK ("id" <> 'refund:REFUNDFROMORDER456')`,
    );
    assert.deepEqual(await reconcileDuePayPalOrders(prisma, config, await nextCheck()), {
      checked: 1,
      failed: 1,
      skipped: 0,
    });
    assert.equal((await prisma.invoicePaymentAttempt.findUniqueOrThrow({ where: { id: orderId } })).status, "capturing");
    assert.equal(await prisma.invoicePaymentAdjustment.count({ where: { orderId } }), 0);
    assert.equal((await tenantCaller.checkout({ token: otherLink.token })).balanceCents, 5_500);
    await prisma.$executeRawUnsafe(`ALTER TABLE ${adjustmentsTable} DROP CONSTRAINT "reject_second_refund"`);
    assert.deepEqual(await reconcileDuePayPalOrders(prisma, config, await nextCheck()), {
      checked: 1,
      failed: 0,
      skipped: 0,
    });
    assert.equal((await prisma.invoicePaymentAttempt.findUniqueOrThrow({ where: { id: orderId } })).status, "reversed");
    await handlePayPalWebhook(prisma, config, {
      id: "recovered-refund-webhook",
      event_type: "PAYMENT.CAPTURE.REFUNDED",
      resource: { ...recoveredRefund, supplementary_data: { related_ids: { capture_id: captureId } } },
    });
    assert.equal(await prisma.invoicePaymentAdjustment.count({ where: { orderId } }), 2);
    assert.equal((await tenantCaller.checkout({ token: otherLink.token })).balanceCents, 6_500);

    orderId = "ORDER654321";
    captureId = "CAPTURE654321";
    remoteCaptureStatus = undefined;
    remoteRefunds = [];
    captureStatus = "COMPLETED";
    money = { currency_code: "USD", value: "65.00" };
    await tenantCaller.createOrder({
      token: otherLink.token,
      amountCents: 6_500,
      invoiceBalanceCents: 6_500,
      method: "wallet",
    });
    assert.deepEqual(await tenantCaller.confirm({ token: otherLink.token, orderId }), { status: "completed" });
    const paid = await tenantCaller.checkout({ token: otherLink.token });
    assert.equal(paid.invoiceStatus, "paid");
    assert.equal(paid.balanceCents, 0);
    assert.equal(paid.order?.captureId, captureId);
    const activePayments = await prisma.invoicePayment.findMany({
      where: { invoiceId: invoice.id, reversedAt: null },
      orderBy: { id: "asc" },
      select: { amountCents: true },
    });
    assert.deepEqual(
      activePayments.map((payment) => payment.amountCents),
      [3_500, 6_500],
    );

    const gateway = { gatewayId: trackingId };
    const member = authCaller(organization, "member");
    await assert.rejects(member.archive(gateway), denied("FORBIDDEN"));
    await assert.rejects(member.delete(gateway), denied("FORBIDDEN"));
    await otherAdmin.archive(gateway);
    await otherAdmin.delete(gateway);
    assert.equal((await staff.settings()).connected, true);

    await staff.archive(gateway);
    await staff.refresh({ trackingId, merchantId });
    assert.equal((await staff.settings()).archived, true);
    assert.equal((await staff.settings()).connected, false);
    await handlePayPalWebhook(prisma, config, {
      id: "post-archive-reversal",
      event_type: "PAYMENT.CAPTURE.REVERSED",
      resource: { id: captureId },
    });
    assert.equal((await tenantCaller.checkout({ token: otherLink.token })).balanceCents, 6_500);
    assert.equal((await tenantCaller.checkout({ token: otherLink.token })).checkout, null);
    await assert.rejects(
      staff.createLink({ invoiceId: invoice.id, tenantId: tenant.id }),
      denied("PRECONDITION_FAILED"),
    );

    onboardingOrganization = organization.slug;
    await staff.connect();
    const replacement = await staff.settings();
    assert.ok(replacement.gatewayId);
    assert.notEqual(replacement.gatewayId, trackingId);
    verifiedTrackingId = replacement.gatewayId;
    await staff.refresh({ trackingId: replacement.gatewayId, merchantId });
    assert.equal((await staff.settings()).connected, true);
    assert.equal((await tenantCaller.checkout({ token: otherLink.token })).checkout, null);
    await assert.rejects(
      tenantCaller.createOrder({ token: otherLink.token, amountCents: 6_000, method: "wallet" }),
      denied("CONFLICT"),
    );
    const newLink = await staff.createLink({ invoiceId: invoice.id, tenantId: tenant.id });
    assert.ok((await tenantCaller.checkout({ token: newLink.token })).checkout);
    await staff.delete(gateway);
    assert.equal((await staff.settings()).gatewayId, replacement.gatewayId);
    await staff.delete({ gatewayId: replacement.gatewayId });
    assert.equal((await staff.settings()).gatewayId, null);
    assert.equal((await tenantCaller.checkout({ token: newLink.token })).checkout, null);
    assert.equal(await prisma.invoicePayment.count({ where: { invoiceId: invoice.id } }), 4);

    await assert.rejects(member.gatewaySettings(), denied("FORBIDDEN"));
    await assert.rejects(member.saveGatewaySettings(credentials), denied("FORBIDDEN"));
    await staff.saveGatewaySettings({ ...credentials, friendlyName: "Rent payments" });
    const saved = await prisma.organizationPayPalSettings.findUniqueOrThrow({
      where: { organizationId: organization.id },
    });
    assert.ok(saved.clientSecretCipher);
    assert.notEqual(saved.clientSecretCipher, credentials.clientSecret);
    const safe = await staff.gatewaySettings();
    assert.equal(safe.clientId, credentials.clientId);
    assert.equal(safe.hasClientSecret, true);
    assert.equal("clientSecret" in safe, false);
    assert.equal("clientSecretCipher" in safe, false);
    assert.equal((await otherAdmin.gatewaySettings()).clientId, "");
    assert.equal((await getOrganizationPayPalConfig(prisma, organization.id))?.clientId, config.clientId);
    for (const override of [
      "PAYPAL_ENVIRONMENT",
      "PAYPAL_CLIENT_ID",
      "PAYPAL_CLIENT_SECRET",
      "PAYPAL_PARTNER_MERCHANT_ID",
      "PAYPAL_PARTNER_ATTRIBUTION_ID",
      "PAYPAL_WEBHOOK_ID",
    ])
      delete process.env[override];
    const organizationConfig = await getOrganizationPayPalConfig(prisma, organization.id);
    assert.equal(organizationConfig?.clientId, credentials.clientId);
    assert.equal(organizationConfig?.secret, credentials.clientSecret);
    assert.equal(organizationConfig?.webhookId, credentials.webhookId);
    assert.equal(await getOrganizationPayPalConfig(prisma, other.id), null);
    await assert.rejects(
      staff.saveGatewaySettings({ ...credentials, clientId: "replacement-client", clientSecret: undefined }),
      { code: "BAD_REQUEST", message: /client secret for the new PayPal app/ },
    );
    await staff.saveGatewaySettings({ ...credentials, clientSecret: undefined, webhookId: "new-webhook-id" });
    assert.equal((await getOrganizationPayPalConfig(prisma, organization.id))?.secret, credentials.clientSecret);
    assert.equal((await staff.settings()).friendlyName, "Rent payments");
    await staff.saveGatewaySettings({ ...credentials, clientSecret: undefined, friendlyName: null });
    assert.equal((await staff.settings()).friendlyName, null);
  },
);
