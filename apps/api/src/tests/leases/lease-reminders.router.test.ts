import assert from "node:assert/strict";
import test from "node:test";
import { appRouter } from "../../router/app.router";
import type { Context } from "../../router/context";

test("organizations.update forbids non-admin members from updating reminder settings", async () => {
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
      caller.organizations.update({
        name: "Org",
        slug: "org",
        address: null,
        phone: null,
        leaseStartReminderDays: 14,
      }),
    { code: "FORBIDDEN" },
  );
});

for (const staleContext of [false, true]) {
  test(`organizations.update saves and synchronizes reminders with ${staleContext ? "stale" : "fresh"} context`, async () => {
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
          leaseStartReminderDays: staleContext ? null : 7,
          leaseExpirationReminderDays: staleContext ? 45 : 30,
        },
      },
    } as unknown as Context);

    const result = await caller.organizations.update({
      name: "Org",
      slug: "org",
      address: null,
      phone: null,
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
