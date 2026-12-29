import assert from "node:assert/strict";
import test from "node:test";
import { appRouter } from "../../router/app.router";
import type { Context } from "../../router/context";

test("organizations.updateLeasingSettings forbids non-admin members from updating reminder settings", async () => {
  const caller = appRouter.createCaller({
    prisma: {},
    session: { user: { id: 1, name: "Member", role: "property_manager" } },
    organization: {
      organizationId: 1,
      role: "member",
      organization: {
        id: 1,
        name: "Org",
        slug: "org",
        timeZone: "UTC",
        leaseStartReminderDays: 7,
        leaseExpirationReminderDays: 30,
      },
    },
  } as unknown as Context);

  await assert.rejects(
    () =>
      caller.organizations.updateLeasingSettings({
        leaseStartReminderDays: 14,
      }),
    { code: "FORBIDDEN" },
  );
});

for (const staleContext of [false, true]) {
  test(`organizations.updateLeasingSettings saves and synchronizes reminders with ${staleContext ? "stale" : "fresh"} context`, async () => {
    let updatedData: Record<string, unknown> | undefined;
    let synced = false;
    const caller = appRouter.createCaller({
      prisma: {
        $transaction: async (callback: (tx: unknown) => Promise<unknown>) =>
          callback({
            organization: {
              findUnique: async () => ({
                id: 1,
                timeZone: "UTC",
                leaseStartReminderDays: null,
                leaseExpirationReminderDays: 45,
              }),
              update: async ({ data }: { data: Record<string, unknown> }) => {
                updatedData = data;
                return {
                  id: 1,
                  name: "Org",
                  slug: "org",
                  addressLine1: null,
                  addressLine2: null,
                  city: null,
                  region: null,
                  postalCode: null,
                  phone: null,
                  email: null,
                  timeZone: "UTC",
                  leaseStartReminderDays: null,
                  leaseExpirationReminderDays: 45,
                };
              },
            },
            lease: {
              findMany: async () => [],
            },
            outboxEvent: {
              deleteMany: async () => {
                synced = true;
              },
              createMany: async () => undefined,
            },
          }),
      },
      session: { user: { id: 1, name: "Admin", role: "administrator" } },
      organization: {
        organizationId: 1,
        role: "administrator",
        organization: {
          id: 1,
          name: "Org",
          slug: "org",
          timeZone: "UTC",
          leaseStartReminderDays: staleContext ? 7 : null,
          leaseExpirationReminderDays: staleContext ? 30 : 45,
        },
      },
    } as unknown as Context);

    const result = await caller.organizations.updateLeasingSettings({
      leaseStartReminderDays: null,
      leaseExpirationReminderDays: 45,
    });

    assert.equal(updatedData?.leaseStartReminderDays, null);
    assert.equal(updatedData?.leaseExpirationReminderDays, 45);
    assert.equal(synced, true);
    assert.equal(result.leaseStartReminderDays, null);
    assert.equal(result.leaseExpirationReminderDays, 45);
  });
}

test("leasing settings reject invalid reminder intervals, empty updates and cross-organization input", async () => {
  const caller = appRouter.createCaller({
    prisma: {},
    session: { user: { id: 1, role: "administrator" } },
    organization: { organizationId: 1, role: "owner" },
  } as unknown as Context);
  for (const input of [
    {},
    { leaseStartReminderDays: 0 },
    { leaseStartReminderDays: 366 },
    { leaseExpirationReminderDays: 1.5 },
    { leaseStartReminderDays: "7" },
    { leaseStartReminderDays: 7, organizationId: 2 },
  ]) {
    await assert.rejects(
      caller.organizations.updateLeasingSettings(
        input as Parameters<typeof caller.organizations.updateLeasingSettings>[0],
      ),
      { code: "BAD_REQUEST" },
    );
  }
});

test("leasing reminder updates preserve unrelated settings and synchronize inside the transaction", async () => {
  const settings = {
    id: 1,
    timeZone: "UTC",
    allowPartialPayments: true,
    leaseStartReminderDays: 7,
    leaseExpirationReminderDays: 30 as number | null,
  };
  let syncs = 0;
  const tx = {
    organization: {
      findUnique: async () => settings,
      update: async ({ where, data }: { where: { id: number }; data: Record<string, unknown> }) => {
        assert.equal(where.id, 1);
        Object.assign(settings, data);
        return { ...settings };
      },
    },
    lease: { findMany: async () => [] },
    outboxEvent: {
      deleteMany: async () => {
        syncs++;
      },
      createMany: async () => {},
    },
  };
  const caller = appRouter.createCaller({
    prisma: { $transaction: async (save: (client: typeof tx) => Promise<unknown>) => save(tx) },
    session: { user: { id: 1, role: "administrator" } },
    organization: { organizationId: 1, role: "owner" },
  } as unknown as Context);
  await caller.organizations.updateLeasingSettings({ leaseStartReminderDays: 14 });
  assert.equal(settings.leaseStartReminderDays, 14);
  assert.equal(settings.leaseExpirationReminderDays, 30);
  await caller.organizations.updateLeasingSettings({ leaseExpirationReminderDays: null });
  assert.equal(settings.leaseStartReminderDays, 14);
  assert.equal(settings.leaseExpirationReminderDays, null);
  assert.equal(settings.allowPartialPayments, true);
  assert.equal(syncs, 2);
});
