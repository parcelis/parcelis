import assert from "node:assert/strict";
import test from "node:test";
import { TRPCError } from "@trpc/server";
import { appRouter } from "../../router/app.router";
import type { Context } from "../../router/context";

function caller(prisma: unknown, tenantSession: Context["tenantSession"] = { accountId: 7, name: "Tenant" }) {
  return appRouter.createCaller({ prisma, tenantSession, transport: "trpc" } as Context);
}

test("tenant maintenance scopes requests to the exact organization, property, and current tenant profile", async () => {
  const lease = {
    organizationId: 1,
    propertyId: 10,
    startsOn: new Date("2000-01-01"),
    endsOn: null,
    continueMonthToMonthAfterEnd: false,
    organization: { timeZone: "UTC" },
  };
  const assignment = { tenantId: 11, assignedOn: null, removedOn: null, priorPeriods: [], lease };
  const tenant = { portalAccountId: 7, accountStatus: "activated", archivedAt: null };
  const ticket = { id: 42, ticketNumber: 41, title: "Kitchen faucet leak" };
  const ticketScope = {
    archivedAt: null,
    requestedByTenant: tenant,
    OR: [
      { organizationId: 1, propertyId: 10, requestedByTenantId: 11 },
      { organizationId: 2, propertyId: 30, requestedByTenantId: 22 },
    ],
  };
  const portal = caller({
    leaseTenant: {
      findMany: async ({ where }: { where: unknown }) => {
        assert.deepEqual(where, {
          tenant,
          lease: { archivedAt: null, status: { in: ["active", "notice"] }, propertyId: { not: null } },
        });
        return [
          assignment,
          {
            ...assignment,
            tenantId: 22,
            lease: {
              ...lease,
              organizationId: 2,
              propertyId: 30,
              endsOn: new Date("2000-02-01"),
              continueMonthToMonthAfterEnd: true,
            },
          },
          { ...assignment, lease: { ...lease, propertyId: 40, endsOn: new Date("2000-02-01") } },
          { ...assignment, lease: { ...lease, propertyId: 50, startsOn: new Date("2099-01-01") } },
          { ...assignment, lease: { ...lease, propertyId: 60 }, removedOn: new Date("2000-02-01") },
        ];
      },
    },
    maintenanceTicket: {
      findMany: async ({ where, select }: { where: unknown; select: unknown }) => {
        assert.deepEqual(where, ticketScope);
        assert.deepEqual(select, {
          id: true,
          ticketNumber: true,
          title: true,
          status: true,
          openedOn: true,
          unitLabel: true,
          isUrgent: true,
          priority: true,
          units: { select: { unit: { select: { name: true } } } },
          category: { select: { label: true } },
          property: { select: { name: true } },
        });
        return [ticket];
      },
      findFirst: async ({ where, select }: { where: { id: number }; select: Record<string, unknown> }) => {
        assert.deepEqual(where, { ...ticketScope, id: where.id });
        assert.equal("notes" in select, false);
        assert.equal("requestedByLandlord" in select, false);
        return where.id === ticket.id
          ? {
              ticketNumber: ticket.ticketNumber,
              title: ticket.title,
              description: "Water leaks around the faucet handle.",
              attachments: [{ id: 3, fileName: "faucet.jpg", objectKey: "" }],
            }
          : null;
      },
    },
  });

  assert.deepEqual(await portal.tenantPortal.maintenanceTickets(), [ticket]);
  assert.deepEqual(await portal.tenantPortal.maintenanceTicketById({ id: ticket.id }), {
    ticketNumber: ticket.ticketNumber,
    title: ticket.title,
    description: "Water leaks around the faucet handle.",
    attachments: [{ id: 3, fileName: "faucet.jpg", imageUrl: null }],
  });
  assert.equal(await portal.tenantPortal.maintenanceTicketById({ id: 99 }), null);
});

test("tenant maintenance returns an empty list when no current lease is linked", async () => {
  const portal = caller({ leaseTenant: { findMany: async () => [] } });
  assert.deepEqual(await portal.tenantPortal.maintenanceTickets(), []);
  assert.equal(await portal.tenantPortal.maintenanceTicketById({ id: 42 }), null);
});

test("tenant maintenance requires a signed-in tenant", async () => {
  await assert.rejects(caller({}, null).tenantPortal.maintenanceTickets(), (error: unknown) => {
    return error instanceof TRPCError && error.code === "UNAUTHORIZED";
  });
  await assert.rejects(caller({}, null).tenantPortal.maintenanceTicketById({ id: 42 }), (error: unknown) => {
    return error instanceof TRPCError && error.code === "UNAUTHORIZED";
  });
  await assert.rejects(caller({}, null).tenantPortal.cancelMaintenanceTicket({ id: 42 }), (error: unknown) => {
    return error instanceof TRPCError && error.code === "UNAUTHORIZED";
  });
});

function cancellationFixture(status: "new" | "in_progress" | "canceled" | null) {
  const ticket = { id: 42, organizationId: 1, propertyId: 10, ticketNumber: 41, title: "Kitchen faucet leak" };
  const activity: unknown[] = [];
  const scope = {
    id: ticket.id,
    archivedAt: null,
    requestedByTenant: { portalAccountId: 7, accountStatus: "activated", archivedAt: null },
    OR: [{ organizationId: 1, propertyId: 10, requestedByTenantId: 11 }],
  };
  const portal = caller({
    $transaction: async (operation: (tx: unknown) => Promise<unknown>, options: unknown) => {
      assert.deepEqual(options, { isolationLevel: "Serializable" });
      return operation({
        leaseTenant: {
          findMany: async () => [
            {
              tenantId: 11,
              assignedOn: null,
              removedOn: null,
              priorPeriods: [],
              lease: {
                organizationId: 1,
                propertyId: 10,
                startsOn: new Date("2000-01-01"),
                endsOn: null,
                continueMonthToMonthAfterEnd: false,
                organization: { timeZone: "UTC" },
              },
            },
          ],
        },
        maintenanceTicket: {
          updateManyAndReturn: async ({ where, data }: { where: unknown; data: unknown }) => {
            assert.deepEqual(where, { ...scope, status: "new" });
            assert.deepEqual(data, { status: "canceled" });
            if (status !== "new") return [];
            status = "canceled";
            return [ticket];
          },
          findFirst: async ({ where }: { where: unknown }) => {
            assert.deepEqual(where, scope);
            return status === null ? null : { id: ticket.id };
          },
        },
        activityEvent: { create: async ({ data }: { data: unknown }) => activity.push(data) },
      });
    },
  });
  return { portal, ticket, activity };
}

test("tenants can cancel their own new request once with tenant attribution", async () => {
  const { portal, ticket, activity } = cancellationFixture("new");
  assert.deepEqual(await portal.tenantPortal.cancelMaintenanceTicket({ id: ticket.id }), { id: ticket.id });
  await assert.rejects(portal.tenantPortal.cancelMaintenanceTicket({ id: ticket.id }), (error: unknown) => {
    return error instanceof TRPCError && error.code === "CONFLICT";
  });
  assert.deepEqual(activity, [
    {
      organizationId: 1,
      subjectType: "maintenance_ticket",
      subjectId: ticket.id,
      subjectLabel: ticket.title,
      subjectReference: "MNT-0000041",
      propertyId: 10,
      action: "maintenance.canceled",
      previousStatus: "new",
      nextStatus: "canceled",
      actorId: "tenant:7",
      actorLabel: "Tenant",
    },
  ]);
});

test("tenant cancellation rejects started requests and requests outside the tenant scope", async () => {
  const started = cancellationFixture("in_progress");
  await assert.rejects(
    started.portal.tenantPortal.cancelMaintenanceTicket({ id: started.ticket.id }),
    (error: unknown) => {
      return error instanceof TRPCError && error.code === "CONFLICT";
    },
  );
  assert.deepEqual(started.activity, []);
  const unrelated = cancellationFixture(null);
  await assert.rejects(
    unrelated.portal.tenantPortal.cancelMaintenanceTicket({ id: unrelated.ticket.id }),
    (error: unknown) => {
      return error instanceof TRPCError && error.code === "NOT_FOUND";
    },
  );
  assert.deepEqual(unrelated.activity, []);
});
