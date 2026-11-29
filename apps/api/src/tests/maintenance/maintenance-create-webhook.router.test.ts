import assert from "node:assert/strict";
import test from "node:test";
import { appRouter } from "../../router/app.router";
import type { Context } from "../../router/context";

for (const scenario of ["enabled", "no subscription", "outbox failure"] as const) {
  test(`maintenance creation records the webhook within the ticket transaction: ${scenario}`, async () => {
    const createdAt = new Date("2026-11-28T16:04:00Z");
    const ticket = {
      id: 5,
      ticketNumber: 1042,
      propertyId: 9,
      title: "Replace hallway light",
      description: "Private ticket details",
      requestedByLandlordId: 4,
      consentToEnter: true,
      categoryId: 3,
      priority: "urgent",
      status: "new",
      createdAt,
    };
    const staged: string[] = [];
    let committed: string[] = [];
    const tx = {
      maintenanceTicket: {
        create: async ({ data }: { data: { units: unknown; organizationId: number } }) => {
          assert.equal(data.organizationId, 7);
          assert.deepEqual(data.units, { create: [{ unitId: 12 }, { unitId: 6 }] });
          staged.push("ticket");
          return ticket;
        },
      },
      webhookEndpoint: {
        findFirst: async ({ where }: { where: unknown }) => {
          assert.deepEqual(where, {
            organizationId: 7,
            enabled: true,
            eventTypes: { has: "maintenance.ticket.created" },
            id: undefined,
            destinationId: undefined,
            dispatchVersion: undefined,
          });
          return scenario === "no subscription"
            ? null
            : { id: "endpoint", destinationId: "destination", dispatchVersion: "version" };
        },
      },
      webhookDelivery: {
        create: async ({ data }: { data: { snapshot: unknown; id: string } }) => {
          assert.deepEqual(data.snapshot, {
            id: 5,
            ticketNumber: 1042,
            propertyId: 9,
            title: "Replace hallway light",
            categoryId: 3,
            priority: "urgent",
            status: "new",
            unitIds: [6, 12],
            createdAt: createdAt.toISOString(),
          });
          staged.push("delivery");
          return { ...data, status: "queued", organizationId: 7 };
        },
      },
      outboxEvent: {
        createMany: async () => {
          assert.deepEqual(staged, ["ticket", "delivery"]);
          if (scenario === "outbox failure") throw new Error("Outbox write failed");
          staged.push("outbox");
        },
        findUniqueOrThrow: async ({
          where,
        }: {
          where: { organizationId_idempotencyKey: { idempotencyKey: string } };
        }) => ({
          id: 17,
          eventType: "webhook.deliver",
          schemaVersion: 1,
          payload: { organizationId: 7, attemptId: where.organizationId_idempotencyKey.idempotencyKey.split(":")[1] },
        }),
      },
      webhookAttempt: { create: async () => staged.push("attempt") },
    };
    const caller = appRouter.createCaller({
      prisma: {
        unit: {
          findMany: async () => [
            { id: 12, name: "12" },
            { id: 6, name: "6" },
          ],
        },
        landlord: { findFirstOrThrow: async () => ({ id: 4 }) },
        $transaction: async (write: (client: typeof tx) => Promise<unknown>) => {
          const result = await write(tx);
          committed = [...staged];
          return result;
        },
      },
      session: { user: { id: 1, name: "Test User", role: "administrator" } },
      organization: { organizationId: 7 },
    } as unknown as Context);

    const create = caller.maintenance.create({
      propertyId: 9,
      unitIds: [12, 6],
      ticketTitle: ticket.title,
      description: ticket.description,
      requestedById: 4,
      requestedByType: "landlord",
      consentToEnter: true,
      categoryId: 3,
      isUrgent: true,
    });

    if (scenario === "outbox failure") {
      await assert.rejects(create, /Outbox write failed/);
      assert.deepEqual(committed, []);
    } else {
      assert.deepEqual(await create, ticket);
      assert.deepEqual(committed, scenario === "enabled" ? ["ticket", "delivery", "outbox", "attempt"] : ["ticket"]);
    }
  });
}
