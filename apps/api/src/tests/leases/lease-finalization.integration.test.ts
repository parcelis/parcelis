import { createIsolatedTestSchema } from "../../../../../scripts/outbox-test-database.mjs";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { promisify } from "node:util";
import { PrismaClient, PrismaPg } from "@parcelis/db";
import { leaseRenewInputSchema, planLeaseRentCharges } from "@parcelis/schemas";
import { activateScheduledLease, recordLeaseLifecycleFailure } from "../../../../worker/src/lease-activation";
import { extendLeaseRentSchedule } from "../../../../worker/src/rent-schedule-reconciliation";
import {
  applyLeaseAmendment,
  leaseRosterWhere,
  markRentInvoiceIssued,
  planLeaseAmendment,
} from "../../leases/lease-amendments";
import { appRouter } from "../../router/app.router";
import type { Context } from "../../router/context";
import { createPrismaClient } from "../../modules/prisma";

const databaseUrl = process.env.LEASE_BILLING_INTEGRATION_TEST === "1" ? process.env.DATABASE_URL : undefined;

if (databaseUrl) {
  const url = new URL(databaseUrl);
  if (!["localhost", "127.0.0.1"].includes(url.hostname)) {
    throw new Error("Lease billing integration tests require local PostgreSQL.");
  }
}

test(
  "PostgreSQL finalization and amendments are atomic across concurrent billing operations",
  { skip: !databaseUrl },
  async (t) => {
    const admin = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl! }) });
    const isolated = await createIsolatedTestSchema(admin, databaseUrl!, "lease_billing_test").catch(async (error) => {
      await admin.$disconnect();
      throw error;
    });
    let prisma: PrismaClient | undefined;
    const protectedTenant = {
      code: "CONFLICT",
      message: /cannot be deleted because they have a finalized lease or billing history/,
    };

    try {
      prisma = createPrismaClient(databaseUrl!, isolated.schema);
      const migrationUrl = new URL(databaseUrl!);
      migrationUrl.searchParams.set("schema", isolated.schema);
      for (const migration of [
        "20261216010000_enforce_organization_partial_payments",
        "20261216020000_allow_partial_receipt_reconciliation",
        "20261216030000_allow_deposit_receipt_reconciliation",
      ]) {
        await promisify(execFile)(
          process.execPath,
          [
            "node_modules/prisma/build/index.js",
            "db",
            "execute",
            "--file",
            `prisma/migrations/${migration}/migration.sql`,
          ],
          {
            cwd: new URL("../../../../../packages/db/", import.meta.url),
            env: { ...process.env, DATABASE_URL: migrationUrl.href },
            timeout: 60_000,
          },
        );
      }
      const testId = randomUUID();
      const organization = await prisma.organization.create({
        data: {
          name: "Lease billing integration",
          slug: `lease-billing-${testId}`,
          timeZone: "UTC",
          currencyCode: "EUR",
        },
      });
      await prisma.invoiceCharge.create({
        data: { organizationId: organization.id, name: "Rent", description: "Monthly rent", isDefault: true },
      });
      const property = await prisma.property.create({
        data: {
          organizationId: organization.id,
          name: "Integration property",
          line1: "1 Test Street",
          city: "Test City",
          region: "IL",
          postalCode: "60000",
          unitCount: 3,
        },
      });
      const archiveProperty = await prisma.property.create({
        data: {
          organizationId: organization.id,
          name: "Archive integration property",
          line1: property.line1,
          city: property.city,
          region: property.region,
          postalCode: property.postalCode,
          unitCount: 2,
        },
      });
      const tenant = await prisma.tenant.create({
        data: {
          organizationId: organization.id,
          firstName: "Test",
          lastName: "Resident",
          email: `lease-billing-${testId}@example.test`,
        },
      });
      const archiveTenant = await prisma.tenant.create({
        data: {
          organizationId: organization.id,
          firstName: "Archive",
          lastName: "Resident",
          email: `archive-${testId}@example.test`,
        },
      });
      const futureYear = new Date().getUTCFullYear() + 1;
      const futureStart = new Date(Date.UTC(futureYear, 0, 1));
      const futureEnd = new Date(Date.UTC(futureYear, 11, 31));
      const paymentDate = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
      const createDraft = async (
        unitName: string,
        startsOn = futureStart,
        endsOn = futureEnd,
        selection = { tenantId: tenant.id, propertyId: property.id },
      ) => {
        const { tenantId, propertyId } = selection;
        const unit = await prisma!.unit.create({
          data: { propertyId, name: unitName, marketRateCents: 120_000 },
        });
        const lease = await prisma!.lease.create({
          data: {
            organizationId: organization.id,
            propertyId,
            unitId: unit.id,
            startsOn,
            endsOn,
            monthlyRentCents: 120_000,
            rentDueDay: 1,
            termType: "fixed",
            billingResponsibility: "joint",
            revision: 4,
          },
        });
        await prisma!.leaseTenant.create({
          data: { organizationId: organization.id, leaseId: lease.id, tenantId },
        });
        return lease;
      };

      const lease = await createDraft("A");
      const caller = appRouter.createCaller({
        prisma,
        session: { user: { id: 1, role: "administrator" } },
        organization: { organizationId: organization.id, organization, role: "administrator" },
      } as unknown as Context);
      const archiveSelection = { tenantId: archiveTenant.id, propertyId: archiveProperty.id };

      await t.test("blocks archived selections in every creation flow and restores draft eligibility", async () => {
        const draft = await createDraft("Archive eligibility", futureStart, futureEnd, archiveSelection);
        const unassigned = await prisma!.lease.create({ data: { organizationId: organization.id } });
        const unitId = draft.unitId!;
        const finalize = { leaseId: draft.id, expectedRevision: draft.revision };
        const direct = {
          propertyId: archiveProperty.id,
          unitId,
          tenantIds: [archiveTenant.id],
          startsOn: new Date(Date.now() - 86_400_000),
          endsOn: null,
          termType: "month_to_month" as const,
          monthlyRentCents: 120_000,
          billingResponsibility: "joint" as const,
          status: "active" as const,
        };
        const targets = [
          { router: caller.properties, id: archiveProperty.id, label: "property" },
          { router: caller.units, id: unitId, label: "unit" },
          { router: caller.tenants, id: archiveTenant.id, label: "residents" },
        ] as const;
        for (const { router, id, label } of targets) {
          await router.archive({ id });
          const expected = { code: "BAD_REQUEST", message: new RegExp(label, "i") };
          await assert.rejects(caller.leases.finalizeDraft(finalize), expected);
          await assert.rejects(caller.leases.create(direct), expected);
          await assert.rejects(caller.tenants.createLease(direct), expected);
          if (label !== "residents") {
            await assert.rejects(
              caller.leases.createDraft({ leaseDraftKey: randomUUID(), propertyId: archiveProperty.id, unitId }),
              expected,
            );
          } else {
            await assert.rejects(
              caller.leases.updateDraft({
                leaseId: unassigned.id,
                expectedRevision: unassigned.revision,
                data: { tenantIds: [archiveTenant.id] },
              }),
              expected,
            );
          }
          assert.deepEqual(await prisma!.lease.findUniqueOrThrow({ where: { id: draft.id } }), draft);
          assert.equal(await prisma!.invoice.count({ where: { leaseId: draft.id } }), 0);
          await router.reactivate({ id });
        }
        const scheduled = await caller.leases.finalizeDraft(finalize);
        assert.equal(scheduled.status, "scheduled");
        const activeUnit = await prisma!.unit.create({
          data: { propertyId: archiveProperty.id, name: "Active archive eligibility", marketRateCents: 120_000 },
        });
        const active = await caller.leases.create({ ...direct, unitId: activeUnit.id });
        const denied = appRouter.createCaller({
          prisma,
          session: { user: { id: 1, role: "property_manager" } },
          organization: { organizationId: organization.id, organization },
        } as unknown as Context);
        const foreign = appRouter.createCaller({
          prisma,
          session: { user: { id: 1, role: "administrator" } },
          organization: { organizationId: organization.id + 1, organization },
        } as unknown as Context);
        const leaseWhere = { id: { in: [scheduled.id, active.id] } };
        const invoiceWhere = { leaseId: { in: [scheduled.id, active.id] } };
        const savedLeases = await prisma!.lease.findMany({
          where: leaseWhere,
          include: { tenants: true },
          orderBy: { id: "asc" },
        });
        const receivables = await prisma!.invoice.findMany({ where: invoiceWhere, orderBy: { id: "asc" } });
        assert.ok(receivables.some(({ balanceCents }) => balanceCents > 0));
        for (const [entity, id] of [
          ["properties", archiveProperty.id],
          ["units", activeUnit.id],
          ["tenants", archiveTenant.id],
        ] as const) {
          await assert.rejects(denied[entity].archive({ id }), { code: "FORBIDDEN" });
          await assert.rejects(foreign[entity].archive({ id }));
          await caller[entity].archive({ id });
          await assert.rejects(denied[entity].reactivate({ id }), { code: "FORBIDDEN" });
          await assert.rejects(foreign[entity].reactivate({ id }));
        }
        assert.deepEqual(
          await prisma!.lease.findMany({ where: leaseWhere, include: { tenants: true }, orderBy: { id: "asc" } }),
          savedLeases,
        );
        assert.deepEqual(await prisma!.invoice.findMany({ where: invoiceWhere, orderBy: { id: "asc" } }), receivables);
        const renewInput = {
          id: scheduled.id,
          expectedRevision: scheduled.revision,
          startsOn: new Date(Date.UTC(futureYear + 1, 0, 1)),
          reason: "Renew the current term",
        };
        await assert.rejects(caller.leaseOperations.renew(renewInput), { code: "BAD_REQUEST", message: /property/ });
        await caller.properties.reactivate({ id: archiveProperty.id });
        await caller.units.reactivate({ id: activeUnit.id });
        await caller.units.archive({ id: unitId });
        await assert.rejects(caller.leaseOperations.renew(renewInput), { code: "BAD_REQUEST", message: /unit/ });
        await caller.units.reactivate({ id: unitId });
        const renewal = await caller.leaseOperations.renew(renewInput);
        assert.equal(await prisma!.leaseTenant.count({ where: { leaseId: renewal.id } }), 0);
        await caller.tenants.reactivate({ id: archiveTenant.id });
      });

      await t.test("rechecks a resident archived after the finalization transaction reads its draft", async () => {
        const draft = await createDraft("Concurrent archive", futureStart, futureEnd, archiveSelection);
        let markDraftRead!: () => void;
        let releaseFinalization!: () => void;
        const draftRead = new Promise<void>((resolve) => {
          markDraftRead = resolve;
        });
        const archiveCommitted = new Promise<void>((resolve) => {
          releaseFinalization = resolve;
        });
        let paused = false;
        const gatedPrisma = prisma!.$extends({
          query: {
            lease: {
              async findFirst({ args, query }) {
                const result = await query(args);
                if (!paused && args.where?.id === draft.id) {
                  paused = true;
                  markDraftRead();
                  await archiveCommitted;
                }
                return result;
              },
            },
          },
        });
        const gatedCaller = appRouter.createCaller({
          prisma: gatedPrisma,
          session: { user: { id: 1, role: "administrator" } },
          organization: { organizationId: organization.id, organization },
        } as unknown as Context);
        const finalize = { leaseId: draft.id, expectedRevision: draft.revision };
        const rejected = assert.rejects(gatedCaller.leases.finalizeDraft(finalize), {
          code: "BAD_REQUEST",
          message: /archived residents/,
        });
        try {
          await Promise.race([draftRead, rejected.then(() => assert.fail("Draft was never read"))]);
          await caller.tenants.archive({ id: archiveTenant.id });
        } finally {
          releaseFinalization();
        }
        try {
          await rejected;
          assert.deepEqual(await prisma!.lease.findUniqueOrThrow({ where: { id: draft.id } }), draft);
          assert.equal(await prisma!.invoice.count({ where: { leaseId: draft.id } }), 0);
        } finally {
          await caller.tenants.reactivate({ id: archiveTenant.id });
        }
        assert.equal((await caller.leases.finalizeDraft(finalize)).status, "scheduled");
      });

      await t.test("property counts follow saved units and distinct occupied units", async () => {
        const propertyInput = {
          name: "Property occupancy",
          address: { line1: "2 Test Street", city: "Test City", region: "IL", postalCode: "60000" },
          propertyType: "Apartment" as const,
          unitCount: 4,
        };
        const created = await caller.properties.create(propertyInput);
        const checkCounts = async (planned: number, actual: number, occupied: number) => {
          const listItem = (await caller.properties.list()).find(({ id }) => id === created.id);
          const detail = await caller.properties.byId({ id: created.id });
          for (const result of [listItem, detail]) {
            assert.ok(result);
            assert.equal(result.unitCount, planned);
            assert.equal(result.actualUnitCount, actual);
            assert.equal(result.occupiedUnits, occupied);
            assert.equal(result.units.filter(({ isOccupied }) => isOccupied).length, occupied);
          }
        };
        await checkCounts(4, 0, 0);

        const unitInput = { marketRateCents: 125_000, unitType: "Residential" as const };
        const firstUnit = await caller.units.create({ ...unitInput, propertyId: created.id, name: "A" });
        const secondUnit = await caller.units.create({ ...unitInput, propertyId: created.id, name: "B" });
        const leaseData = { organizationId: organization.id, propertyId: created.id, unitId: firstUnit.id };
        const scheduled = await prisma!.lease.create({ data: { ...leaseData, status: "scheduled" } });
        await checkCounts(4, 2, 0);

        await prisma!.lease.update({ where: { id: scheduled.id }, data: { status: "active" } });
        const notice = await prisma!.lease.create({ data: { ...leaseData, status: "notice" } });
        await checkCounts(4, 2, 1);

        await caller.leases.archive({ id: scheduled.id });
        await prisma!.lease.update({ where: { id: notice.id }, data: { status: "ended" } });
        await checkCounts(4, 2, 1);
        await caller.leases.reactivate({ id: scheduled.id });

        await prisma!.unit.update({ where: { id: firstUnit.id }, data: { archivedAt: new Date() } });
        await checkCounts(4, 1, 0);
        await prisma!.unit.update({ where: { id: firstUnit.id }, data: { archivedAt: null } });

        await caller.units.delete({ id: secondUnit.id });
        await checkCounts(4, 1, 1);
        await caller.properties.update({
          ...propertyInput,
          id: created.id,
          unitCount: 6,
          units: [{ ...unitInput, id: firstUnit.id, name: firstUnit.name }],
        });
        await checkCounts(6, 1, 1);
        await prisma!.lease.update({ where: { id: scheduled.id }, data: { status: "ended" } });
        await checkCounts(6, 1, 0);
      });

      const input = { leaseId: lease.id, expectedRevision: 4 };
      const [first, second] = await Promise.all([
        caller.leases.finalizeDraft(input),
        caller.leases.finalizeDraft(input),
      ]);

      assert.deepEqual(first.invoiceSummary, { invoiceCount: 12, rentTotalCents: 1_440_000 });
      assert.deepEqual(second.invoiceSummary, first.invoiceSummary);
      assert.equal(await prisma.invoice.count({ where: { leaseId: lease.id } }), 12);
      assert.equal(await prisma.activityEvent.count({ where: { subjectType: "lease", subjectId: lease.id } }), 1);
      const nextResident = await prisma.tenant.create({
        data: {
          organizationId: organization.id,
          firstName: "New",
          lastName: "Resident",
          email: `new-${testId}@example.test`,
        },
      });
      await t.test("settles a shared deposit once alongside the same-day rent invoice", async () => {
        const depositLease = await createDraft("Shared deposit");
        const dueOn = futureStart.toISOString().slice(0, 10);
        const revision = await caller.leases.updateDraft({
          leaseId: depositLease.id,
          expectedRevision: 4,
          data: {
            tenantIds: [tenant.id, nextResident.id],
            securityDepositCents: 50_001,
            depositTerms: [
              {
                tenantId: null,
                dueOn,
                payment: {
                  paidByTenantId: nextResident.id,
                  amountCents: 50_001,
                  paidOn: paymentDate,
                  paymentMethod: "check",
                },
              },
            ],
          },
        });
        assert.equal(await prisma!.invoice.count({ where: { leaseId: depositLease.id } }), 0);
        const input = { leaseId: depositLease.id, expectedRevision: revision.revision };
        await prisma!.rolePermission.createMany({
          data: [
            { role: "property_owner", resource: "leases", canCreate: true, canEdit: true },
            { role: "property_owner", resource: "properties", canView: true },
            { role: "property_owner", resource: "units", canView: true },
            { role: "property_owner", resource: "tenants", canView: true },
            { role: "property_owner", resource: "invoices", canCreate: true },
          ],
        });
        const invoiceCreator = appRouter.createCaller({
          prisma,
          session: { user: { id: 2, role: "property_owner" } },
          organization: { organizationId: organization.id, organization },
        } as unknown as Context);
        await assert.rejects(invoiceCreator.leases.finalizeDraft(input), {
          code: "FORBIDDEN",
          message: /cannot edit invoices/,
        });
        assert.equal(await prisma!.invoice.count({ where: { leaseId: depositLease.id } }), 0);
        const results = await Promise.all([caller.leases.finalizeDraft(input), caller.leases.finalizeDraft(input)]);
        for (const result of results) {
          assert.deepEqual(result.invoiceSummary, { invoiceCount: 12, rentTotalCents: 1_440_000 });
        }
        const invoices = await prisma!.invoice.findMany({
          where: { leaseId: depositLease.id, periodStartsOn: futureStart },
          include: { payments: true, items: true, recipients: { orderBy: { tenantId: "asc" } } },
        });
        assert.equal(invoices.length, 2);
        const deposit = invoices.find(({ isSecurityDeposit }) => isSecurityDeposit)!;
        assert.equal(deposit.sourceKey, "deposit:joint");
        assert.equal(deposit.dueOn.toISOString().slice(0, 10), dueOn);
        assert.equal(deposit.currencyCode, "EUR");
        assert.equal(deposit.items[0]?.item, "Security deposit");
        assert.deepEqual(
          deposit.recipients.map(({ tenantId }) => tenantId),
          [tenant.id, nextResident.id],
        );
        assert.equal(deposit.status, "paid");
        assert.equal(deposit.balanceCents, 0);
        assert.equal(deposit.paidByTenantId, nextResident.id);
        assert.equal(deposit.paidOn?.toISOString().slice(0, 10), paymentDate);
        assert.equal(deposit.paymentMethod, "check");
        assert.deepEqual(
          deposit.payments.map(({ tenantId, amountCents, paymentMethod, paidOn }) => ({
            tenantId,
            amountCents,
            paymentMethod,
            paidOn: paidOn.toISOString().slice(0, 10),
          })),
          [{ tenantId: nextResident.id, amountCents: 50_001, paymentMethod: "check", paidOn: paymentDate }],
        );
        assert.equal(
          await prisma!.activityEvent.count({
            where: { subjectType: "invoice", subjectId: deposit.id, action: "invoice.payment_recorded" },
          }),
          1,
        );
        await assert.rejects(caller.invoices.delete({ id: deposit.id }), {
          code: "BAD_REQUEST",
          message: /payment history/,
        });
      });

      await t.test(
        "reconciles saved individual deposit receipts after the organization turns partial payments off",
        async () => {
          const depositLease = await createDraft("Individual deposits");
          const firstDueOn = futureStart.toISOString().slice(0, 10);
          const secondDueOn = `${futureYear}-02-01`;
          const updated = await caller.leases.updateDraft({
            leaseId: depositLease.id,
            expectedRevision: 4,
            data: {
              tenantIds: [tenant.id, nextResident.id],
              billingResponsibility: "individual",
              securityDepositCents: 10_001,
              allowPartialPayments: true,
              tenantAllocations: [
                { tenantId: tenant.id, rentShareCents: 60_000, depositShareCents: 5001 },
                { tenantId: nextResident.id, rentShareCents: 60_000, depositShareCents: 5000 },
              ],
              depositTerms: [
                {
                  tenantId: tenant.id,
                  dueOn: firstDueOn,
                  payment: {
                    paidByTenantId: tenant.id,
                    amountCents: 1000,
                    paidOn: paymentDate,
                    paymentMethod: "check",
                  },
                },
                {
                  tenantId: nextResident.id,
                  dueOn: secondDueOn,
                  payment: {
                    paidByTenantId: nextResident.id,
                    amountCents: 1500,
                    paidOn: paymentDate,
                    paymentMethod: "cash",
                  },
                },
              ],
            },
          });
          await caller.organizations.updateLeasingSettings({ allowPartialPayments: false });
          const finalizeInput = { leaseId: depositLease.id, expectedRevision: updated.revision };
          const finalized = await caller.leases
            .finalizeDraft(finalizeInput)
            .finally(() => caller.organizations.updateLeasingSettings({ allowPartialPayments: true }));
          assert.equal((await caller.leases.finalizeDraft(finalizeInput)).id, finalized.id);
          const deposits = await prisma!.invoice.findMany({
            where: { leaseId: depositLease.id, isSecurityDeposit: true },
            orderBy: { dueOn: "asc" },
            include: { payments: true, recipients: true },
          });
          assert.deepEqual(
            deposits.map((invoice) => ({
              dueOn: invoice.dueOn.toISOString().slice(0, 10),
              amountCents: invoice.amountCents,
              balanceCents: invoice.balanceCents,
              status: invoice.status,
              paidOn: invoice.paidOn,
              recipientIds: invoice.recipients.map(({ tenantId }) => tenantId),
              payments: invoice.payments.map(({ tenantId, amountCents, paidOn, paymentMethod }) => ({
                tenantId,
                amountCents,
                paidOn: paidOn.toISOString().slice(0, 10),
                paymentMethod,
              })),
            })),
            [
              {
                dueOn: firstDueOn,
                amountCents: 5001,
                balanceCents: 4001,
                status: "open",
                paidOn: null,
                recipientIds: [tenant.id],
                payments: [{ tenantId: tenant.id, amountCents: 1000, paidOn: paymentDate, paymentMethod: "check" }],
              },
              {
                dueOn: secondDueOn,
                amountCents: 5000,
                balanceCents: 3500,
                status: "open",
                paidOn: null,
                recipientIds: [nextResident.id],
                payments: [
                  { tenantId: nextResident.id, amountCents: 1500, paidOn: paymentDate, paymentMethod: "cash" },
                ],
              },
            ],
          );
          const amendment = {
            leaseId: depositLease.id,
            expectedRevision: finalized.revision,
            effectiveOn: secondDueOn,
            endsOn: futureEnd.toISOString().slice(0, 10),
            monthlyRentCents: 140_000,
            rentDueDay: 1,
            billingResponsibility: "individual" as const,
            tenantIds: [tenant.id, nextResident.id],
            tenantAllocations: [
              { tenantId: tenant.id, rentShareCents: 70_000, depositShareCents: 5001 },
              { tenantId: nextResident.id, rentShareCents: 70_000, depositShareCents: 5000 },
            ],
            reason: "Increase rent from February",
          };
          const preview = await caller.leases.previewAmendment(amendment);
          await caller.leases.applyAmendment({ ...amendment, previewToken: preview.previewToken });
          const revisedMonth = await prisma!.invoice.findMany({
            where: { leaseId: depositLease.id, tenantId: nextResident.id, periodStartsOn: new Date(secondDueOn) },
            orderBy: { isSecurityDeposit: "asc" },
            select: { isSecurityDeposit: true, amountCents: true, balanceCents: true },
          });
          assert.deepEqual(revisedMonth, [
            { isSecurityDeposit: false, amountCents: 70_000, balanceCents: 70_000 },
            { isSecurityDeposit: true, amountCents: 5000, balanceCents: 3500 },
          ]);
        },
      );
      const effectiveOn = `${futureYear}-02-01`;
      const amendment = {
        leaseId: lease.id,
        expectedRevision: 5,
        effectiveOn,
        endsOn: `${futureYear}-12-31`,
        monthlyRentCents: 140_000,
        rentDueDay: 5,
        billingResponsibility: "individual" as const,
        tenantIds: [nextResident.id],
        tenantAllocations: [{ tenantId: nextResident.id, rentShareCents: 140_000, depositShareCents: 0 }],
        reason: "Change rent and resident from February",
      };
      await assert.rejects(caller.leases.previewAmendment({ ...amendment, expectedRevision: 4 }), { code: "CONFLICT" });
      await assert.rejects(caller.leases.previewAmendment({ ...amendment, effectiveOn: `${futureYear}-02-15` }), {
        code: "BAD_REQUEST",
      });
      await assert.rejects(caller.leases.previewAmendment({ ...amendment, tenantAllocations: [] }), {
        code: "BAD_REQUEST",
      });
      const foreign = appRouter.createCaller({
        prisma,
        session: { user: { id: 1, role: "administrator" } },
        organization: { organizationId: organization.id + 1, organization },
      } as unknown as Context);
      await assert.rejects(foreign.leases.previewAmendment(amendment), { code: "NOT_FOUND" });
      const previewBeforeArchive = await caller.leases.previewAmendment(amendment);
      await caller.tenants.archive({ id: nextResident.id });
      await assert.rejects(caller.leases.previewAmendment(amendment), /unarchived residents/);
      await assert.rejects(
        caller.leases.applyAmendment({ ...amendment, previewToken: previewBeforeArchive.previewToken }),
        { code: "BAD_REQUEST", message: /unarchived residents/ },
      );
      await caller.tenants.reactivate({ id: nextResident.id });

      await prisma.lease.create({
        data: {
          organizationId: organization.id,
          propertyId: property.id,
          unitId: lease.unitId,
          startsOn: new Date(Date.UTC(futureYear + 1, 0, 1)),
          status: "scheduled",
        },
      });
      await assert.rejects(
        caller.leases.previewAmendment({ ...amendment, endsOn: `${futureYear + 1}-01-31` }),
        /overlaps another lease/,
      );
      const historical = await prisma.invoice.findFirstOrThrow({
        where: { leaseId: lease.id, periodStartsOn: futureStart },
        include: { recipients: true },
      });
      const february = await prisma.invoice.findFirstOrThrow({
        where: { leaseId: lease.id, periodStartsOn: new Date(effectiveOn) },
      });
      await markRentInvoiceIssued(prisma, february);
      assert.ok((await prisma.invoice.findUniqueOrThrow({ where: { id: february.id } })).issuedAt);
      await assert.rejects(caller.leases.previewAmendment(amendment), /invoice #.* is protected/i);
      await prisma.invoice.update({ where: { id: february.id }, data: { issuedAt: null } });
      const preview = await caller.leases.previewAmendment(amendment);
      assert.equal(preview.changes.length, 22);
      assert.equal(await prisma.invoice.count({ where: { leaseId: lease.id } }), 12);
      await assert.rejects(caller.leases.applyAmendment({ ...amendment, previewToken: "a".repeat(64) }), {
        code: "CONFLICT",
      });
      const committed = { ...amendment, previewToken: preview.previewToken };
      assert.deepEqual(await caller.leases.applyAmendment(committed), { revision: 6 });
      assert.deepEqual(await caller.leases.applyAmendment(committed), { revision: 6 });
      assert.equal(
        await prisma.activityEvent.count({
          where: { subjectType: "lease", subjectId: lease.id, action: "lease.amended" },
        }),
        1,
      );
      assert.deepEqual(
        await prisma.invoice.findUniqueOrThrow({ where: { id: historical.id }, include: { recipients: true } }),
        historical,
      );
      const amended = await prisma.invoice.findFirstOrThrow({
        where: { leaseId: lease.id, periodStartsOn: new Date(effectiveOn) },
        include: { recipients: true },
      });
      assert.equal(amended.amountCents, 140_000);
      assert.equal(amended.currencyCode, "EUR");
      assert.equal(amended.billingRevision, 6);
      assert.equal(amended.dueOn.toISOString().slice(0, 10), `${futureYear}-02-05`);
      assert.deepEqual(
        amended.recipients.map(({ tenantId }) => tenantId),
        [nextResident.id],
      );
      assert.deepEqual(
        (await caller.leases.byId({ id: lease.id }))?.tenants.map(({ id }) => id),
        [tenant.id],
      );
      await assert.rejects(caller.tenants.delete({ id: nextResident.id }), protectedTenant);
      const memberships = await prisma.leaseTenant.findMany({ where: { leaseId: lease.id } });
      const effectiveRoster = await prisma.leaseTenant.findMany({
        where: { leaseId: lease.id, ...leaseRosterWhere(effectiveOn) },
      });
      assert.deepEqual(
        effectiveRoster.map(({ tenantId }) => tenantId),
        [nextResident.id],
      );
      assert.equal(
        memberships
          .find(({ tenantId }) => tenantId === tenant.id)
          ?.removedOn?.toISOString()
          .slice(0, 10),
        effectiveOn,
      );
      assert.equal(
        memberships
          .find(({ tenantId }) => tenantId === nextResident.id)
          ?.assignedOn?.toISOString()
          .slice(0, 10),
        effectiveOn,
      );
      const events = await caller.leases.lifecycleEvents({ id: lease.id });
      const event = events.find(({ action }) => action === "lease.amended");
      assert.ok(event?.metadata && typeof event.metadata === "object" && "reason" in event.metadata);
      assert.equal(event.metadata.reason, amendment.reason);

      const termsLease = await createDraft("Pending terms");
      await prisma.lease.update({
        where: { id: termsLease.id },
        data: { billingResponsibility: "individual", currencyCode: "CAD" },
      });
      await prisma.leaseTenant.updateMany({
        where: { leaseId: termsLease.id },
        data: { rentShareCents: 120_000, depositShareCents: 0 },
      });
      await caller.leases.finalizeDraft({ leaseId: termsLease.id, expectedRevision: 4 });
      await prisma.rolePermission.createMany({
        data: [
          { role: "property_manager", resource: "leases", canView: true, canEdit: true },
          { role: "property_manager", resource: "invoices", canView: true, canEdit: true },
        ],
      });
      const termsOnly = appRouter.createCaller({
        prisma,
        session: { user: { id: 1, role: "property_manager" } },
        organization: { organizationId: organization.id, organization },
      } as unknown as Context);
      const allocation = { tenantId: tenant.id, rentShareCents: 120_000, depositShareCents: 0 };
      const termsEdit = {
        ...amendment,
        leaseId: termsLease.id,
        tenantIds: [tenant.id],
        monthlyRentCents: 120_000,
        tenantAllocations: [allocation],
      };
      await termsOnly.leases.previewAmendment(termsEdit);
      const shortened = { ...termsEdit, endsOn: `${futureYear}-11-30` };
      const shortenedPreview = await termsOnly.leases.previewAmendment(shortened);
      await assert.rejects(
        termsOnly.leases.applyAmendment({ ...shortened, previewToken: shortenedPreview.previewToken }),
        /cannot delete invoices/,
      );
      const changedResponsibility = { ...termsEdit, billingResponsibility: "joint" as const, tenantAllocations: [] };
      await assert.rejects(termsOnly.leases.previewAmendment(changedResponsibility), { code: "FORBIDDEN" });
      const revised = {
        ...termsEdit,
        endsOn: `${futureYear}-11-30`,
        monthlyRentCents: 140_000,
        tenantAllocations: [{ ...allocation, rentShareCents: 140_000 }],
      };
      await assert.rejects(termsOnly.leases.previewAmendment(revised), { code: "FORBIDDEN" });
      const revisedPreview = await caller.leases.previewAmendment(revised);
      const applyRevised = { ...revised, previewToken: revisedPreview.previewToken };
      await assert.rejects(termsOnly.leases.applyAmendment(applyRevised), { code: "FORBIDDEN" });
      await caller.leases.applyAmendment(applyRevised);
      const currentTerms = await caller.leases.byId({ id: termsLease.id });
      assert.equal(currentTerms?.hasPendingAmendment, true);
      assert.equal(currentTerms?.currencyCode, "CAD");
      assert.equal(currentTerms?.monthlyRentCents, 120_000);
      assert.equal(currentTerms?.rentDueDay, 1);
      assert.deepEqual(currentTerms?.endsOn, futureEnd);
      assert.deepEqual(currentTerms?.tenantAllocations, [allocation]);
      assert.equal((await prisma.invoice.findFirstOrThrow({ where: { leaseId: termsLease.id } })).currencyCode, "CAD");
      for (const result of [
        (await caller.properties.list()).find(({ id }) => id === property.id),
        await caller.properties.byId({ id: property.id }),
      ]) {
        const projected = result?.leases.find(({ id }) => id === termsLease.id);
        assert.equal(projected?.monthlyRentCents, 120_000);
        assert.deepEqual(projected?.endsOn, futureEnd);
      }
      await prisma.rolePermission.create({ data: { role: "resident_manager", resource: "leases", canView: true } });
      const leaseReader = appRouter.createCaller({
        prisma,
        session: { user: { id: 1, role: "resident_manager" } },
        organization: { organizationId: organization.id, organization },
      } as unknown as Context);
      for (const result of [
        await leaseReader.leases.lifecycleEvents({ id: lease.id }),
        await leaseReader.activityEvents.list({ subjectType: "lease", subjectId: lease.id }),
      ]) {
        const metadata = result.find(({ action }) => action === "lease.amended")?.metadata;
        assert.ok(metadata && typeof metadata === "object" && "reason" in metadata);
        assert.equal("invoices" in metadata, false);
      }

      t.mock.timers.enable({ apis: ["Date"], now: new Date(`${effectiveOn}T12:00:00Z`).getTime() });
      try {
        await assert.rejects(caller.tenants.delete({ id: nextResident.id }), protectedTenant);
        const returning = {
          ...amendment,
          expectedRevision: 6,
          effectiveOn: `${futureYear}-03-01`,
          tenantIds: [tenant.id],
          tenantAllocations: [{ tenantId: tenant.id, rentShareCents: 140_000, depositShareCents: 0 }],
        };
        const returningPreview = await caller.leases.previewAmendment(returning);
        await caller.leases.applyAmendment({ ...returning, previewToken: returningPreview.previewToken });
        await prisma.lease.update({ where: { id: lease.id }, data: { status: "active" } });
        for (const [date, tenantId] of [
          [`${futureYear}-01-15`, tenant.id],
          [effectiveOn, nextResident.id],
          [returning.effectiveOn, tenant.id],
        ] as const) {
          t.mock.timers.setTime(new Date(`${date}T12:00:00Z`).getTime());
          const rows: { tenantId: number }[] = await prisma.leaseTenant.findMany({
            where: { leaseId: lease.id, ...leaseRosterWhere(date) },
            select: { tenantId: true },
          });
          assert.deepEqual(
            rows.map((row) => row.tenantId),
            [tenantId],
          );
          const properties = await caller.properties.list();
          for (const projection of [
            properties.find(({ id }) => id === property.id),
            await caller.properties.byId({ id: property.id }),
          ]) {
            const current = projection?.leases.find(({ id }) => id === lease.id);
            assert.deepEqual(
              current?.tenants.map(({ id }) => id),
              [tenantId],
            );
          }
          const directory = await caller.tenants.list();
          for (const { id } of [tenant, nextResident]) {
            const status = id === tenantId ? "active" : "past";
            assert.equal(directory.find((resident) => resident.id === id)?.tenantStatus, status);
            assert.equal((await caller.tenants.byId({ id }))?.tenantStatus, status);
          }
        }
        await prisma.lease.update({ where: { id: lease.id }, data: { status: "scheduled" } });
        assert.equal((await prisma.invoice.findUniqueOrThrow({ where: { id: historical.id } })).tenantId, tenant.id);
      } finally {
        t.mock.timers.reset();
      }

      const sharedLease = await createDraft("Historical joint billing");
      const formerPrimary = await prisma.tenant.create({
        data: {
          organizationId: organization.id,
          firstName: "Former",
          lastName: "Primary",
          email: `former-primary-${testId}@example.test`,
        },
      });
      const remainingResident = await prisma.tenant.create({
        data: {
          organizationId: organization.id,
          firstName: "Remaining",
          lastName: "Resident",
          email: `remaining-resident-${testId}@example.test`,
        },
      });
      await prisma.leaseTenant.deleteMany({ where: { leaseId: sharedLease.id } });
      await prisma.leaseTenant.createMany({
        data: [formerPrimary.id, remainingResident.id].map((tenantId) => ({
          organizationId: organization.id,
          leaseId: sharedLease.id,
          tenantId,
        })),
      });
      await caller.leases.finalizeDraft({ leaseId: sharedLease.id, expectedRevision: 4 });
      const jointInvoice = await prisma.invoice.findFirstOrThrow({
        where: { leaseId: sharedLease.id, periodStartsOn: futureStart },
        include: { recipients: { orderBy: { tenantId: "asc" } } },
      });
      assert.equal(jointInvoice.tenantId, formerPrimary.id);
      const individualAmendment = {
        ...amendment,
        leaseId: sharedLease.id,
        tenantIds: [remainingResident.id],
        tenantAllocations: [{ tenantId: remainingResident.id, rentShareCents: 140_000, depositShareCents: 0 }],
      };
      const individualPreview = await caller.leases.previewAmendment(individualAmendment);
      await caller.leases.applyAmendment({ ...individualAmendment, previewToken: individualPreview.previewToken });
      await assert.rejects(caller.tenants.delete({ id: formerPrimary.id }), protectedTenant);
      assert.deepEqual(
        await prisma.invoice.findUniqueOrThrow({
          where: { id: jointInvoice.id },
          include: { recipients: { orderBy: { tenantId: "asc" } } },
        }),
        jointInvoice,
      );

      const rollingLease = await createDraft("Rolling lease", new Date(Date.UTC(futureYear - 2, 0, 1)));
      await prisma.lease.update({
        where: { id: rollingLease.id },
        data: { termType: "month_to_month", endsOn: null },
      });
      await caller.leases.finalizeDraft({ leaseId: rollingLease.id, expectedRevision: 4 });
      for (let attempt = 0; attempt < 10; attempt += 1) {
        if (!(await extendLeaseRentSchedule(prisma, organization.id, rollingLease.id))) break;
      }
      const rollingEdit = {
        ...termsEdit,
        leaseId: rollingLease.id,
        monthlyRentCents: 125_000,
        endsOn: null,
        billingResponsibility: "joint" as const,
        tenantAllocations: [],
      };
      const rollingPreview = await termsOnly.leases.previewAmendment(rollingEdit);
      const rollingInvoiceCount = await prisma.invoice.count({ where: { leaseId: rollingLease.id } });
      assert.equal(rollingPreview.changes.length, 12);
      assert.equal(rollingPreview.changes[0]?.periodStartsOn, effectiveOn);
      await prisma.$transaction(async (tx) => {
        const plan = await planLeaseAmendment(
          tx,
          organization.id,
          "administrator",
          new Date().toISOString().slice(0, 10),
          {
            ...rollingEdit,
            rentDueDay: 1,
          },
        );
        await assert.rejects(applyLeaseAmendment(tx, organization.id, effectiveOn, plan), /billing date changed/);
      });
      await assert.rejects(
        termsOnly.leases.applyAmendment({ ...rollingEdit, previewToken: rollingPreview.previewToken }),
        /cannot create invoices/,
      );
      await caller.leases.applyAmendment({ ...rollingEdit, previewToken: rollingPreview.previewToken });
      assert.equal(
        await prisma.invoice.count({ where: { leaseId: rollingLease.id } }),
        rollingInvoiceCount +
          rollingPreview.changes.filter(({ beforeCents, afterCents }) => beforeCents === null && afterCents !== null)
            .length,
      );
      assert.equal((await caller.properties.list()).find(({ id }) => id === property.id)?.monthlyRentCents, 120_000);
      await t.test("amendments update generated progress when a fixed lease is shortened or extended", async () => {
        for (const [name, endsOn, clearProgress] of [
          ["Shortened progress", `${futureYear}-10-31`, false],
          ["Extended progress", `${futureYear + 1}-02-28`, false],
          ["Missing progress", `${futureYear}-11-30`, true],
        ] as const) {
          const source = await createDraft(name);
          await caller.leases.finalizeDraft({ leaseId: source.id, expectedRevision: 4 });
          if (clearProgress)
            await prisma!.lease.update({ where: { id: source.id }, data: { rentGeneratedThrough: null } });
          const change = { ...amendment, leaseId: source.id, endsOn };
          const preview = await caller.leases.previewAmendment(change);
          await caller.leases.applyAmendment({ ...change, previewToken: preview.previewToken });
          const progress = (await prisma!.lease.findUniqueOrThrow({ where: { id: source.id } })).rentGeneratedThrough;
          assert.equal(progress?.toISOString().slice(0, 10) ?? null, clearProgress ? null : endsOn);
        }
      });
      await t.test("continuing amendments keep unverified legacy progress empty", async () => {
        const source = await createDraft("Legacy unverified progress");
        await caller.leases.finalizeDraft({ leaseId: source.id, expectedRevision: 4 });
        await prisma!.lease.update({
          where: { id: source.id },
          data: { termType: "month_to_month", endsOn: null, rentGeneratedThrough: null },
        });
        const change = { ...rollingEdit, leaseId: source.id };
        const preview = await caller.leases.previewAmendment(change);
        await caller.leases.applyAmendment({ ...change, previewToken: preview.previewToken });
        assert.equal((await prisma!.lease.findUniqueOrThrow({ where: { id: source.id } })).rentGeneratedThrough, null);
      });
      await t.test("continuing amendments use the organization schedule for legacy progress", async () => {
        await prisma!.organization.update({ where: { id: organization.id }, data: { rentScheduleMonths: 1 } });
        try {
          const source = await createDraft("Legacy horizon progress");
          await caller.leases.finalizeDraft({ leaseId: source.id, expectedRevision: 4 });
          await prisma!.lease.update({
            where: { id: source.id },
            data: { termType: "month_to_month", endsOn: null, rentGeneratedThrough: null },
          });
          const preview = await caller.leases.previewAmendment({ ...rollingEdit, leaseId: source.id });
          assert.equal(preview.changes.length, 1);
          assert.equal(preview.changes[0]?.periodStartsOn, effectiveOn);
        } finally {
          await prisma!.organization.update({
            where: { id: organization.id },
            data: { rentScheduleMonths: 12 },
          });
        }
      });
      await t.test("continuing fixed leases plan from the amendment date even after a long history", async () => {
        const source = await createDraft("Long fixed continuation");
        await caller.leases.finalizeDraft({ leaseId: source.id, expectedRevision: 4 });
        await prisma!.lease.update({
          where: { id: source.id },
          data: {
            startsOn: new Date(Date.UTC(futureYear - 15, 0, 1)),
            continueMonthToMonthAfterEnd: true,
          },
        });
        const change = { ...amendment, leaseId: source.id };
        const preview = await caller.leases.previewAmendment(change);
        assert.ok(preview.changes.length > 0);
        assert.ok(preview.changes.every(({ periodStartsOn }) => periodStartsOn >= effectiveOn));
        const newLease = await createDraft("Fixed continuation at start");
        await caller.leases.finalizeDraft({ leaseId: newLease.id, expectedRevision: 4 });
        await prisma!.lease.update({ where: { id: newLease.id }, data: { continueMonthToMonthAfterEnd: true } });
        const startPreview = await caller.leases.previewAmendment({
          ...amendment,
          leaseId: newLease.id,
          effectiveOn: futureStart.toISOString().slice(0, 10),
        });
        assert.ok(
          startPreview.changes.some(({ periodStartsOn }) => periodStartsOn === futureStart.toISOString().slice(0, 10)),
        );
      });
      await t.test("amendments update every generated month when the rent schedule exceeds one year", async () => {
        await prisma!.organization.update({ where: { id: organization.id }, data: { rentScheduleMonths: 24 } });
        try {
          const longLease = await createDraft("Long rent schedule");
          await prisma!.lease.update({
            where: { id: longLease.id },
            data: { termType: "month_to_month", endsOn: null },
          });
          await caller.leases.finalizeDraft({ leaseId: longLease.id, expectedRevision: 4 });
          assert.equal(await prisma!.invoice.count({ where: { leaseId: longLease.id } }), 24);
          const change = { ...rollingEdit, leaseId: longLease.id };
          const preview = await caller.leases.previewAmendment(change);
          await caller.leases.applyAmendment({ ...change, previewToken: preview.previewToken });
          const laterInvoice = await prisma!.invoice.findFirstOrThrow({
            where: { leaseId: longLease.id, periodStartsOn: new Date(Date.UTC(futureYear + 1, 11, 1)) },
          });
          assert.equal(laterInvoice.amountCents, 125_000);
        } finally {
          await prisma!.organization.update({
            where: { id: organization.id },
            data: { rentScheduleMonths: 12 },
          });
        }
      });
      await t.test("rent extension and amendments serialize without stale future invoices", async () => {
        const concurrentLease = await createDraft("Concurrent rent extension");
        await prisma!.lease.update({
          where: { id: concurrentLease.id },
          data: { termType: "month_to_month", endsOn: null },
        });
        await caller.leases.finalizeDraft({ leaseId: concurrentLease.id, expectedRevision: 4 });
        const change = { ...rollingEdit, leaseId: concurrentLease.id };
        const preview = await caller.leases.previewAmendment(change);
        const workerNow = new Date(Date.UTC(futureYear, 11, 15));
        const [amendmentResult] = await Promise.allSettled([
          caller.leases.applyAmendment({ ...change, previewToken: preview.previewToken }),
          extendLeaseRentSchedule(prisma!, organization.id, concurrentLease.id, workerNow),
        ]);
        if (amendmentResult.status === "rejected") {
          const refreshed = await caller.leases.previewAmendment(change);
          await caller.leases.applyAmendment({ ...change, previewToken: refreshed.previewToken });
        }
        for (let attempt = 0; attempt < 3; attempt += 1) {
          if (!(await extendLeaseRentSchedule(prisma!, organization.id, concurrentLease.id, workerNow))) break;
        }
        const future = await prisma!.invoice.findMany({
          where: { leaseId: concurrentLease.id, periodStartsOn: { gte: new Date(effectiveOn) } },
        });
        assert.ok(future.length >= 12);
        assert.ok(future.every(({ amountCents }) => amountCents === 125_000));
        assert.equal(new Set(future.map(({ sourceKey }) => sourceKey)).size, future.length);
      });
      t.mock.timers.enable({ apis: ["Date"], now: new Date(`${effectiveOn}T12:00:00Z`).getTime() });
      try {
        assert.equal((await caller.properties.list()).find(({ id }) => id === property.id)?.monthlyRentCents, 125_000);
      } finally {
        t.mock.timers.reset();
      }

      const raceLease = await createDraft("Payment race");
      await caller.leases.finalizeDraft({ leaseId: raceLease.id, expectedRevision: 4 });
      const raceInput = { ...amendment, leaseId: raceLease.id };
      const racePreview = await caller.leases.previewAmendment(raceInput);
      const raceInvoice = await prisma.invoice.findFirstOrThrow({
        where: { leaseId: raceLease.id, periodStartsOn: new Date(effectiveOn) },
      });
      const [applied, payment] = await Promise.allSettled([
        caller.leases.applyAmendment({ ...raceInput, previewToken: racePreview.previewToken }),
        caller.invoices.recordPayment({
          id: raceInvoice.id,
          amountCents: 10_000,
          paidOn: futureStart,
          paidByTenantId: tenant.id,
          paymentMethod: "check",
        }),
      ]);
      assert.notEqual(applied.status, payment.status);
      if (payment.status === "fulfilled") {
        const paid = await prisma.invoice.findUniqueOrThrow({
          where: { id: raceInvoice.id },
          include: { payments: true, recipients: true },
        });
        assert.equal(paid.balanceCents, 110_000);
        assert.equal(paid.payments[0]?.amountCents, 10_000);
        assert.deepEqual(
          paid.recipients.map(({ tenantId }) => tenantId),
          [tenant.id],
        );
        await assert.rejects(caller.leases.previewAmendment(raceInput), /invoice #.* is protected/i);
      } else {
        assert.equal(await prisma.invoicePayment.count({ where: { invoiceId: raceInvoice.id } }), 0);
        assert.equal(
          await prisma.invoice.count({
            where: { leaseId: raceLease.id, periodStartsOn: new Date(effectiveOn), tenantId: nextResident.id },
          }),
          1,
        );
      }

      await t.test("a settings save orders concurrent partial payments at the write boundary", async () => {
        const cutoffLease = await createDraft("Partial payment cutoff");
        await caller.leases.finalizeDraft({ leaseId: cutoffLease.id, expectedRevision: 4 });
        const invoice = await prisma!.invoice.findFirstOrThrow({ where: { leaseId: cutoffLease.id } });
        const input = {
          id: invoice.id,
          amountCents: 10_000,
          paidOn: futureStart,
          paidByTenantId: tenant.id,
          paymentMethod: "check" as const,
        };
        const withClient = (client: unknown) =>
          appRouter.createCaller({
            prisma: client,
            session: { user: { id: 1, role: "administrator" } },
            organization: { organizationId: organization.id, organization },
          } as unknown as Context);
        const settingsOff = { allowPartialPayments: false };

        let beforeWrite!: () => void;
        let continueWrite!: () => void;
        const writing = new Promise<void>((resolve) => {
          beforeWrite = resolve;
        });
        const writeReleased = new Promise<void>((resolve) => {
          continueWrite = resolve;
        });
        const delayedWrite = withClient(
          prisma!.$extends({
            query: {
              invoicePayment: {
                async create({ args, query }) {
                  beforeWrite();
                  await writeReleased;
                  return query(args);
                },
              },
            },
          }),
        ).invoices.recordPayment(input);
        try {
          await Promise.race([writing, delayedWrite.then(() => assert.fail("Payment finished before its write"))]);
          await assert.rejects(
            prisma!.$queryRaw`SELECT id FROM "Organization" WHERE id = ${organization.id} FOR NO KEY UPDATE NOWAIT`,
            { code: "P2010", message: /55P03/ },
          );
        } finally {
          continueWrite();
          await delayedWrite;
        }

        let afterRead!: () => void;
        let continueRead!: () => void;
        const reading = new Promise<void>((resolve) => {
          afterRead = resolve;
        });
        const readReleased = new Promise<void>((resolve) => {
          continueRead = resolve;
        });
        const delayedRead = withClient(
          prisma!.$extends({
            query: {
              invoice: {
                async findFirstOrThrow({ args, query }) {
                  const result = await query(args);
                  afterRead();
                  await readReleased;
                  return result;
                },
              },
            },
          }),
        ).invoices.recordPayment(input);
        const rejected = assert.rejects(delayedRead, { code: "CONFLICT" });
        try {
          await Promise.race([reading, rejected.then(() => assert.fail("Payment finished before the cutoff"))]);
          await caller.organizations.updateLeasingSettings(settingsOff);
        } finally {
          continueRead();
          await rejected;
        }
        try {
          await assert.rejects(caller.invoices.recordPayment(input), { code: "BAD_REQUEST", message: /paid in full/ });
          const invoiceToSettle = await prisma!.invoice.findFirstOrThrow({
            where: { leaseId: cutoffLease.id, id: { not: invoice.id } },
            orderBy: { id: "asc" },
          });
          await caller.invoices.recordPayment({
            ...input,
            id: invoiceToSettle.id,
            amountCents: invoiceToSettle.balanceCents,
          });
          const settled = await prisma!.invoice.findUniqueOrThrow({ where: { id: invoiceToSettle.id } });
          assert.equal(settled.status, "paid");
          assert.equal(settled.balanceCents, 0);
          const saved = await prisma!.invoice.findUniqueOrThrow({
            where: { id: invoice.id },
            include: { payments: true },
          });
          assert.equal(saved.balanceCents, invoice.balanceCents - input.amountCents);
          assert.equal(saved.payments.length, 1);
          const receipt = { ...input, paidOn: new Date(paymentDate) };
          await caller.invoices.recordPayment({ ...receipt, reconcileReceipt: true });
          const batch = await caller.invoices.recordPayments({
            id: invoice.id,
            reconcileReceipt: true,
            payments: [
              { ...receipt, amountCents: 2_000 },
              { ...receipt, amountCents: 3_000 },
            ],
          });
          assert.deepEqual(
            batch.map(({ amountCents, paidOn }) => [amountCents, paidOn]),
            [
              [2_000, receipt.paidOn],
              [3_000, receipt.paidOn],
            ],
          );
          const remainingBalance = saved.balanceCents - 15_000;
          // Exercise an older writer that posts payments without reading the organization policy.
          const payWithoutPolicy = (amounts: number[]) =>
            prisma!.$transaction(async (tx) => {
              for (const amountCents of amounts) {
                await tx.invoicePayment.create({
                  data: {
                    organizationId: organization.id,
                    invoiceId: invoice.id,
                    tenantId: tenant.id,
                    amountCents,
                    paidOn: input.paidOn,
                    paymentMethod: input.paymentMethod,
                  },
                });
                await tx.invoice.update({
                  where: { id: invoice.id },
                  data: { balanceCents: { decrement: amountCents } },
                });
              }
            });
          await assert.rejects(payWithoutPolicy([input.amountCents]), /requires the invoice to be paid in full/);
          const afterRejection = await prisma!.invoice.findUniqueOrThrow({
            where: { id: invoice.id },
            include: { payments: true },
          });
          assert.equal(afterRejection.balanceCents, remainingBalance);
          assert.equal(afterRejection.payments.length, 4);
          const manualDueOn = new Date(Date.UTC(futureYear + 1, 0, 1));
          await assert.rejects(
            prisma!.invoice.create({
              data: {
                organizationId: organization.id,
                leaseId: cutoffLease.id,
                propertyId: property.id,
                tenantId: tenant.id,
                dueOn: manualDueOn,
                periodStartsOn: manualDueOn,
                periodEndsOn: manualDueOn,
                amountCents: 10_000,
                balanceCents: 5_000,
              },
            }),
            /requires the invoice to be paid in full/,
          );
          const manual = await caller.invoices.createManual({
            propertyId: property.id,
            leaseId: cutoffLease.id,
            dueOn: manualDueOn,
            paidCents: 5_000,
            reconcileReceipt: true,
            items: [{ item: "Rent", quantity: 1, rateCents: 10_000 }],
          });
          assert.equal(manual.balanceCents, 5_000);
          assert.equal(await prisma!.invoicePayment.count({ where: { invoiceId: manual.id, amountCents: 5_000 } }), 1);
          await payWithoutPolicy([input.amountCents, remainingBalance - input.amountCents]);
          assert.equal((await prisma!.invoice.findUniqueOrThrow({ where: { id: invoice.id } })).balanceCents, 0);
        } finally {
          await caller.organizations.updateLeasingSettings({ allowPartialPayments: true });
        }
      });

      const today = new Date();
      const currentStart = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
      const currentEnd = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 12, 0));
      const currentLease = await createDraft("C", currentStart, currentEnd);
      const current = await caller.leases.finalizeDraft({ leaseId: currentLease.id, expectedRevision: 4 });
      assert.equal(current.status, "active");
      assert.equal(current.invoiceSummary.invoiceCount, 12);
      assert.equal(await prisma.invoice.count({ where: { leaseId: currentLease.id } }), 12);

      const occupiedBeforeRollback = (await prisma.property.findUniqueOrThrow({ where: { id: property.id } }))
        .occupiedUnits;
      const rollbackLease = await createDraft("B", currentStart, currentEnd);
      const charges = planLeaseRentCharges({
        monthlyRentCents: 120_000,
        rentDueDay: 1,
        startsOn: currentStart.toISOString().slice(0, 10),
        endsOn: currentEnd.toISOString().slice(0, 10),
        billingResponsibility: "joint",
        tenantIds: [tenant.id],
        tenantAllocations: [],
      });
      const conflictingCharge = charges[1]!;
      const conflictingPeriodStart = new Date(conflictingCharge.periodStartsOn);
      conflictingPeriodStart.setUTCDate(conflictingPeriodStart.getUTCDate() + 1);
      await prisma.invoice.create({
        data: {
          organizationId: organization.id,
          leaseId: rollbackLease.id,
          propertyId: property.id,
          tenantId: tenant.id,
          sourceKey: conflictingCharge.sourceKey,
          billingRevision: 1,
          periodStartsOn: conflictingPeriodStart,
          periodEndsOn: new Date(conflictingCharge.periodEndsOn),
          dueOn: new Date(conflictingCharge.dueOn),
          amountCents: conflictingCharge.amountCents,
          balanceCents: conflictingCharge.amountCents,
        },
      });
      await assert.rejects(caller.leases.finalizeDraft({ leaseId: rollbackLease.id, expectedRevision: 4 }), {
        code: "CONFLICT",
      });
      assert.equal(await prisma.invoice.count({ where: { leaseId: rollbackLease.id } }), 1);
      assert.equal(
        await prisma.invoice.count({ where: { leaseId: rollbackLease.id, sourceKey: charges[0]!.sourceKey } }),
        0,
      );
      assert.equal(await prisma.invoiceItem.count({ where: { invoice: { leaseId: rollbackLease.id } } }), 0);
      assert.equal(await prisma.invoiceRecipient.count({ where: { invoice: { leaseId: rollbackLease.id } } }), 0);
      assert.equal(
        await prisma.activityEvent.count({ where: { subjectType: "lease", subjectId: rollbackLease.id } }),
        0,
      );
      assert.equal(
        (await prisma.property.findUniqueOrThrow({ where: { id: property.id } })).occupiedUnits,
        occupiedBeforeRollback,
      );
      assert.equal((await prisma.lease.findUniqueOrThrow({ where: { id: rollbackLease.id } })).status, "draft");

      const proratedStart = new Date(Date.UTC(futureYear, 0, 31));
      const proratedLease = await createDraft("Prorated rent", proratedStart);
      await prisma.lease.update({ where: { id: proratedLease.id }, data: { billingResponsibility: "individual" } });
      await prisma.leaseTenant.updateMany({
        where: { leaseId: proratedLease.id, tenantId: tenant.id },
        data: { rentShareCents: 1, depositShareCents: 0 },
      });
      await prisma.leaseTenant.create({
        data: {
          organizationId: organization.id,
          leaseId: proratedLease.id,
          tenantId: nextResident.id,
          rentShareCents: 119_999,
          depositShareCents: 0,
        },
      });
      await caller.leases.finalizeDraft({ leaseId: proratedLease.id, expectedRevision: 4 });
      const zeroInvoice = await prisma.invoice.findFirstOrThrow({
        where: { leaseId: proratedLease.id, tenantId: tenant.id, periodStartsOn: proratedStart },
      });
      assert.equal(zeroInvoice.status, "paid");
      assert.equal(zeroInvoice.amountCents, 0);
      const revisedAllocation = {
        ...amendment,
        leaseId: proratedLease.id,
        effectiveOn: `${futureYear}-01-31`,
        monthlyRentCents: 120_000,
        rentDueDay: 1,
        tenantIds: [tenant.id, nextResident.id],
        tenantAllocations: [
          { tenantId: tenant.id, rentShareCents: 31, depositShareCents: 0 },
          { tenantId: nextResident.id, rentShareCents: 119_969, depositShareCents: 0 },
        ],
        reason: "Revise the prorated rent allocation",
      };
      const zeroPreview = await caller.leases.previewAmendment(revisedAllocation);
      await caller.leases.applyAmendment({ ...revisedAllocation, previewToken: zeroPreview.previewToken });
      const revisedInvoice = await prisma.invoice.findUniqueOrThrow({ where: { id: zeroInvoice.id } });
      assert.equal(revisedInvoice.status, "open");
      assert.equal(revisedInvoice.amountCents, 1);
      assert.equal(revisedInvoice.balanceCents, 1);

      await prisma.rolePermission.createMany({
        data: [
          { role: "lease_manager", resource: "leases", canCreate: true, canEdit: true },
          { role: "lease_manager", resource: "properties", canView: true },
          { role: "lease_manager", resource: "units", canView: true },
          { role: "lease_manager", resource: "tenants", canView: true },
        ],
      });
      const restrictedCaller = appRouter.createCaller({
        prisma,
        session: { user: { id: 2, role: "lease_manager" } },
        organization: { organizationId: organization.id, organization },
      } as unknown as Context);
      await assert.rejects(restrictedCaller.leases.finalizeDraft({ leaseId: rollbackLease.id, expectedRevision: 4 }), {
        code: "FORBIDDEN",
      });
      await assert.rejects(restrictedCaller.leases.previewAmendment(amendment), { code: "FORBIDDEN" });
      assert.equal(await prisma.invoice.count({ where: { leaseId: rollbackLease.id } }), 1);

      await t.test("a lease created on notice can be amended or continued before an end is recorded", async () => {
        const unit = await prisma!.unit.create({
          data: { propertyId: property.id, name: "Direct notice", marketRateCents: 120_000 },
        });
        const created = await caller.tenants.createLease({
          propertyId: property.id,
          unitId: unit.id,
          tenantIds: [tenant.id],
          startsOn: new Date(paymentDate),
          endsOn: new Date(`${futureYear}-06-30`),
          termType: "fixed",
          monthlyRentCents: 120_000,
          billingResponsibility: "joint",
          status: "notice",
        });
        const lease = await caller.leaseOperations.details({ id: created.id });
        assert.equal(lease.status, "notice");
        assert.equal(lease.hasRecordedEnd, false);
        const request = {
          ...amendment,
          leaseId: lease.id,
          expectedRevision: lease.revision,
          endsOn: `${futureYear}-07-31`,
          monthlyRentCents: 120_000,
          rentDueDay: lease.rentDueDay,
          billingResponsibility: "joint" as const,
          tenantIds: [tenant.id],
          tenantAllocations: [],
        };
        const preview = await caller.leases.previewAmendment(request);
        assert.ok(preview.changes.some(({ periodStartsOn }) => periodStartsOn === `${futureYear}-07-01`));
        await caller.leaseOperations.edit({
          id: lease.id,
          expectedRevision: lease.revision,
          endsOn: lease.endsOn,
          continueMonthToMonthAfterEnd: true,
        });
        assert.equal((await caller.leaseOperations.details({ id: lease.id })).continueMonthToMonthAfterEnd, true);
      });

      await t.test("records a hard end once, preserves final rent, and protects later invoices", async () => {
        const db = prisma!;
        const draft = await createDraft("Notice billing");
        await caller.leases.finalizeDraft({ leaseId: draft.id, expectedRevision: draft.revision });
        const request = {
          id: draft.id,
          expectedRevision: draft.revision + 1,
          endsOn: `${futureYear}-06-15`,
          reason: "Agreed move-out",
          finalPeriodPolicy: "full_period" as const,
        };
        const later = await db.invoice.findFirstOrThrow({
          where: { leaseId: draft.id, periodStartsOn: new Date(`${futureYear}-07-01`) },
        });
        const final = await db.invoice.findFirstOrThrow({
          where: { leaseId: draft.id, periodStartsOn: new Date(`${futureYear}-06-01`) },
        });
        const activity = { subjectType: "lease" as const, subjectId: draft.id, action: "lease.termination_recorded" };
        await assert.rejects(foreign.leaseOperations.terminate(request), { code: "NOT_FOUND" });
        await assert.rejects(restrictedCaller.leaseOperations.terminate(request), {
          code: "FORBIDDEN",
          message: /view leases/,
        });
        await db.rolePermission.update({
          where: { role_resource: { role: "lease_manager", resource: "leases" } },
          data: { canView: true },
        });
        await assert.rejects(restrictedCaller.leaseOperations.terminate(request), {
          code: "FORBIDDEN",
          message: /edit invoices/,
        });
        await db.rolePermission.create({ data: { role: "lease_manager", resource: "invoices", canEdit: true } });

        await markRentInvoiceIssued(db, later);
        await assert.rejects(caller.leaseOperations.terminate(request), {
          code: "BAD_REQUEST",
          message: new RegExp(`Invoice #${later.invoiceNumber}`),
        });
        await assert.rejects(restrictedCaller.leaseOperations.terminate(request), {
          code: "BAD_REQUEST",
          message:
            "Changing the lease end is blocked by protected billing history. Ask a user with invoice access to reconcile the invoice or keep the lease through that billed period.",
        });
        await db.invoice.update({ where: { id: later.id }, data: { issuedAt: null } });
        const note = await db.note.create({ data: { invoiceId: later.id, body: "Manual billing note" } });
        await assert.rejects(caller.leaseOperations.terminate(request), { code: "BAD_REQUEST" });
        await db.note.delete({ where: { id: note.id } });
        await db.activityEvent.create({
          data: {
            organizationId: organization.id,
            subjectType: "invoice",
            subjectId: later.id,
            subjectLabel: "Manual edit",
            action: "invoice.updated",
          },
        });
        await assert.rejects(caller.leaseOperations.terminate(request), { code: "BAD_REQUEST" });
        await db.activityEvent.deleteMany({
          where: {
            organizationId: organization.id,
            subjectType: "invoice",
            subjectId: later.id,
            action: "invoice.updated",
          },
        });
        await db.invoice.update({
          where: { id: later.id },
          data: { dueOn: new Date(new Date().toISOString().slice(0, 10)) },
        });
        await assert.rejects(caller.leaseOperations.terminate(request), { code: "BAD_REQUEST" });
        assert.equal(await db.activityEvent.count({ where: activity }), 0);
        assert.equal(await db.invoice.count({ where: { leaseId: draft.id, status: "void" } }), 0);
        await db.invoice.update({ where: { id: later.id }, data: { dueOn: later.dueOn } });
        const expectedVoidedInvoiceIds = (
          await db.invoice.findMany({
            where: {
              organizationId: organization.id,
              leaseId: draft.id,
              isSecurityDeposit: false,
              sourceKey: { startsWith: "rent:" },
              status: { not: "void" },
              periodStartsOn: { gt: new Date(request.endsOn) },
              issuedAt: null,
              payments: { none: {} },
              notes: { none: {} },
            },
            select: { id: true },
            orderBy: { id: "asc" },
          })
        ).map(({ id }) => id);

        const [applied, replay] = await Promise.all([
          restrictedCaller.leaseOperations.terminate(request),
          restrictedCaller.leaseOperations.terminate(request),
        ]);
        assert.deepEqual(applied, { id: draft.id });
        assert.deepEqual(replay, applied);
        await assert.rejects(restrictedCaller.leaseOperations.terminate({ ...request, reason: "Stale change" }), {
          code: "CONFLICT",
          message: /Reload/,
        });
        assert.equal(await db.activityEvent.count({ where: activity }), 1);
        assert.equal((await caller.leaseOperations.details({ id: draft.id })).hasRecordedEnd, true);
        const recorded = await db.activityEvent.findFirstOrThrow({ where: activity });
        assert.equal(recorded.actorId, "2");
        assert.deepEqual(recorded.metadata, {
          expectedRevision: request.expectedRevision,
          previousStatus: "scheduled",
          nextStatus: "scheduled",
          outcome: "notice",
          reason: request.reason,
          endsOn: new Date(request.endsOn).toISOString(),
          previousEndsOn: futureEnd.toISOString(),
          finalPeriodPolicy: "full_period",
          voidedInvoiceIds: expectedVoidedInvoiceIds,
        });
        const voidedInvoiceIds = (
          await db.invoice.findMany({
            where: { organizationId: organization.id, leaseId: draft.id, status: "void" },
            select: { id: true },
            orderBy: { id: "asc" },
          })
        ).map(({ id }) => id);
        assert.deepEqual(voidedInvoiceIds, expectedVoidedInvoiceIds);
        const invoiceEvent = await db.activityEvent.findFirstOrThrow({
          where: { subjectType: "invoice", subjectId: later.id, action: "invoice.voided" },
        });
        assert.deepEqual(invoiceEvent.metadata, {
          reason: "Lease termination",
          leaseId: draft.id,
          outcome: "notice",
        });
        for (const events of [
          await restrictedCaller.leases.lifecycleEvents({ id: draft.id }),
          await restrictedCaller.activityEvents.list({ subjectType: "lease", subjectId: draft.id }),
        ]) {
          const metadata = events.find(({ action }) => action === activity.action)?.metadata;
          assert.ok(metadata && typeof metadata === "object" && "reason" in metadata);
          assert.equal("voidedInvoiceIds" in metadata, false);
        }
        assert.deepEqual(await db.invoice.findUniqueOrThrow({ where: { id: final.id } }), final);
        const end = await db.lease.findUniqueOrThrow({ where: { id: draft.id } });
        const terms = {
          ...amendment,
          leaseId: draft.id,
          expectedRevision: end.revision,
          tenantIds: [tenant.id],
          billingResponsibility: "joint" as const,
          tenantAllocations: [],
        };
        await assert.rejects(caller.leases.previewAmendment(terms), /change a recorded end date/);
        await assert.rejects(
          caller.leaseOperations.edit({
            id: draft.id,
            expectedRevision: end.revision,
            endsOn: end.endsOn,
            continueMonthToMonthAfterEnd: true,
          }),
          /without a termination notice/,
        );
        const allowed = { ...terms, endsOn: request.endsOn };
        const preview = await caller.leases.previewAmendment(allowed);
        assert.ok(preview.changes.every(({ periodStartsOn }) => periodStartsOn < `${futureYear}-06-01`));
        await caller.leases.applyAmendment({ ...allowed, previewToken: preview.previewToken });
        assert.deepEqual(await db.invoice.findUniqueOrThrow({ where: { id: final.id } }), final);
        assert.equal((await db.invoice.findUniqueOrThrow({ where: { id: later.id } })).status, "void");
      });

      await prisma.rolePermission.update({
        where: { role_resource: { role: "property_owner", resource: "leases" } },
        data: { canView: true },
      });
      const createInvoicesCaller = appRouter.createCaller({
        prisma,
        session: { user: { id: 2, role: "property_owner" } },
        organization: { organizationId: organization.id, organization },
      } as unknown as Context);

      await t.test("corrects a recorded end only after rechecking rent and unit reservations", async () => {
        const db = prisma!;
        const draft = await createDraft("End correction");
        await caller.leases.finalizeDraft({ leaseId: draft.id, expectedRevision: draft.revision });
        const notice = {
          id: draft.id,
          expectedRevision: draft.revision + 1,
          endsOn: `${futureYear}-06-15`,
          reason: "Original move-out date",
          finalPeriodPolicy: "full_period" as const,
        };
        const correction = {
          ...notice,
          expectedRevision: notice.expectedRevision + 1,
          endsOn: `${futureYear}-07-15`,
          reason: "Corrected move-out date",
        };
        await assert.rejects(caller.leaseOperations.terminate({ ...notice, endsOn: `${futureYear + 1}-01-01` }), {
          code: "BAD_REQUEST",
        });
        await caller.leaseOperations.terminate(notice);
        const july = await db.invoice.findFirstOrThrow({
          where: { leaseId: draft.id, periodStartsOn: new Date(`${futureYear}-07-01`) },
        });
        const august = await db.invoice.findFirstOrThrow({
          where: { leaseId: draft.id, periodStartsOn: new Date(`${futureYear}-08-01`) },
        });
        const successor = await db.lease.create({
          data: {
            organizationId: organization.id,
            propertyId: draft.propertyId,
            unitId: draft.unitId,
            status: "scheduled",
            startsOn: new Date(`${futureYear}-07-15`),
          },
        });
        await assert.rejects(caller.leaseOperations.terminate(correction), { code: "CONFLICT", message: /overlaps/ });
        await db.lease.update({ where: { id: successor.id }, data: { startsOn: new Date(`${futureYear}-07-16`) } });
        await assert.rejects(createInvoicesCaller.leaseOperations.terminate(correction), {
          code: "FORBIDDEN",
          message: /edit invoices/,
        });
        const note = await db.note.create({ data: { invoiceId: july.id, body: "Check this charge" } });
        await assert.rejects(caller.leaseOperations.terminate(correction), {
          code: "BAD_REQUEST",
          message: /billing review/,
        });
        assert.equal(
          (await db.lease.findUniqueOrThrow({ where: { id: draft.id } })).endsOn?.toISOString().slice(0, 10),
          notice.endsOn,
        );
        assert.equal((await db.invoice.findUniqueOrThrow({ where: { id: july.id } })).status, "void");
        await db.note.delete({ where: { id: note.id } });
        await caller.leaseOperations.terminate(correction);
        await caller.leaseOperations.terminate(correction);
        const restored = await db.invoice.findUniqueOrThrow({ where: { id: july.id } });
        assert.equal(restored.status, "open");
        assert.equal(restored.amountCents, july.amountCents);
        assert.equal(restored.balanceCents, july.amountCents);
        assert.deepEqual(restored.periodEndsOn, new Date(`${futureYear}-07-31`));
        assert.equal((await db.invoice.findUniqueOrThrow({ where: { id: august.id } })).status, "void");
        const lease = await db.lease.findUniqueOrThrow({ where: { id: draft.id } });
        assert.equal(lease.endsOn?.toISOString().slice(0, 10), correction.endsOn);
        assert.equal(lease.revision, correction.expectedRevision + 1);
        assert.equal(
          (
            await db.outboxEvent.findFirstOrThrow({
              where: { idempotencyKey: `lease:${draft.id}:expire:revision:${lease.revision}` },
            })
          ).availableAt.toISOString(),
          `${futureYear}-07-16T00:00:00.000Z`,
        );
        await db.lease.update({ where: { id: successor.id }, data: { startsOn: new Date(`${futureYear + 1}-01-16`) } });
        const longerCorrection = { ...correction, expectedRevision: lease.revision, endsOn: `${futureYear + 1}-01-15` };
        await assert.rejects(restrictedCaller.leaseOperations.terminate(longerCorrection), {
          code: "FORBIDDEN",
          message: /create invoices/,
        });
        assert.equal((await db.invoice.findUniqueOrThrow({ where: { id: august.id } })).status, "void");
        const mismatchedDueOn = new Date(`${futureYear}-08-02`);
        await db.invoice.update({ where: { id: august.id }, data: { dueOn: mismatchedDueOn } });
        await assert.rejects(caller.leaseOperations.terminate(longerCorrection), {
          code: "BAD_REQUEST",
          message: /billing review/,
        });
        assert.equal((await db.lease.findUniqueOrThrow({ where: { id: draft.id } })).revision, lease.revision);
        const blocked = await db.invoice.findUniqueOrThrow({ where: { id: august.id } });
        assert.equal(blocked.status, "void");
        assert.deepEqual(blocked.dueOn, mismatchedDueOn);
        const matchingDueOn = new Date(august.dueOn);
        matchingDueOn.setUTCHours(12);
        await db.invoice.update({ where: { id: august.id }, data: { dueOn: matchingDueOn } });
        await caller.leaseOperations.terminate(longerCorrection);
        const restoredAugust = await db.invoice.findUniqueOrThrow({ where: { id: august.id } });
        assert.equal(restoredAugust.status, "open");
        assert.deepEqual(restoredAugust.dueOn, matchingDueOn);
        const added = await db.invoice.findFirstOrThrow({
          where: { leaseId: draft.id, periodStartsOn: new Date(`${futureYear + 1}-01-01`) },
        });
        assert.equal(added.status, "open");
        assert.equal(added.periodEndsOn.toISOString().slice(0, 10), longerCorrection.endsOn);
      });

      await t.test("a later end requires rent to cover the added days in the previous final month", async () => {
        const db = prisma!;
        const draft = await createDraft(
          "Correction with partial final rent",
          futureStart,
          new Date(`${futureYear}-06-15`),
        );
        await caller.leases.finalizeDraft({ leaseId: draft.id, expectedRevision: draft.revision });
        const invoice = await db.invoice.update({
          where: {
            organizationId_leaseId_sourceKey: {
              organizationId: organization.id,
              leaseId: draft.id,
              sourceKey: `rent:${futureYear}-06:joint`,
            },
          },
          data: { issuedAt: new Date() },
        });
        const notice = {
          id: draft.id,
          expectedRevision: draft.revision + 1,
          endsOn: `${futureYear}-06-10`,
          reason: "Earlier move-out date",
          finalPeriodPolicy: "full_period" as const,
        };
        await caller.leaseOperations.terminate(notice);
        const correction = {
          ...notice,
          expectedRevision: notice.expectedRevision + 1,
          reason: "Corrected move-out date",
        };
        for (const endsOn of [`${futureYear}-06-16`, `${futureYear}-07-02`]) {
          await assert.rejects(caller.leaseOperations.terminate({ ...correction, endsOn }), {
            code: "BAD_REQUEST",
            message: /billing review/,
          });
        }
        const unchanged = await db.lease.findUniqueOrThrow({ where: { id: draft.id } });
        assert.deepEqual(unchanged.endsOn, new Date(notice.endsOn));
        assert.equal(unchanged.revision, correction.expectedRevision);
        assert.equal(
          await db.invoice.count({ where: { leaseId: draft.id, periodStartsOn: { gt: invoice.periodStartsOn } } }),
          0,
        );
        const coveredEnd = `${futureYear}-06-15`;
        await caller.leaseOperations.terminate({ ...correction, endsOn: coveredEnd });
        assert.deepEqual((await db.lease.findUniqueOrThrow({ where: { id: draft.id } })).endsOn, new Date(coveredEnd));
        assert.deepEqual(await db.invoice.findUniqueOrThrow({ where: { id: invoice.id } }), invoice);
      });

      await t.test("an end correction that only creates rent needs invoice create permission", async () => {
        const db = prisma!;
        const draft = await createDraft("Correction with new rent", futureStart, new Date(`${futureYear}-06-30`));
        await caller.leases.finalizeDraft({ leaseId: draft.id, expectedRevision: draft.revision });
        const notice = {
          id: draft.id,
          expectedRevision: draft.revision + 1,
          endsOn: `${futureYear}-06-15`,
          reason: "Original move-out date",
          finalPeriodPolicy: "full_period" as const,
        };
        await caller.leaseOperations.terminate(notice);
        const correction = {
          ...notice,
          expectedRevision: notice.expectedRevision + 1,
          endsOn: `${futureYear}-07-15`,
          reason: "Corrected move-out date",
        };
        await assert.rejects(restrictedCaller.leaseOperations.terminate(correction), {
          code: "FORBIDDEN",
          message: /create invoices/,
        });
        await createInvoicesCaller.leaseOperations.terminate(correction);
        const invoice = await db.invoice.findFirstOrThrow({
          where: { leaseId: draft.id, periodStartsOn: new Date(`${futureYear}-07-01`) },
        });
        assert.equal(invoice.status, "open");
        assert.deepEqual(invoice.periodEndsOn, new Date(correction.endsOn));
      });

      await t.test("rolls back when a candidate invoice becomes due before the void write", async (testContext) => {
        const db = prisma!;
        const draft = await createDraft("Local billing cutoff");
        await caller.leases.finalizeDraft({ leaseId: draft.id, expectedRevision: draft.revision });
        await db.organization.update({ where: { id: organization.id }, data: { timeZone: "America/Chicago" } });
        const midnight = new Date(`${futureYear}-07-01T05:00:00Z`);
        testContext.mock.timers.enable({ apis: ["Date"], now: midnight.getTime() - 1 });
        const crossingMidnight = db.$extends({
          query: {
            activityEvent: {
              async findFirst({ args, query }) {
                const event = await query(args);
                if (args.where?.action === "invoice.updated") testContext.mock.timers.setTime(midnight.getTime());
                return event;
              },
            },
          },
        });
        const localCaller = appRouter.createCaller({
          prisma: crossingMidnight,
          session: { user: { id: 1, role: "administrator" } },
          organization: { organizationId: organization.id, organization, role: "administrator" },
        } as unknown as Context);
        try {
          await assert.rejects(
            localCaller.leaseOperations.terminate({
              id: draft.id,
              expectedRevision: draft.revision + 1,
              endsOn: `${futureYear}-06-30`,
              reason: "Local cutoff",
              finalPeriodPolicy: "full_period",
            }),
            { code: "CONFLICT", message: /billing changed/ },
          );
          assert.equal(await db.invoice.count({ where: { leaseId: draft.id, status: "void" } }), 0);
          assert.equal(
            (await db.lease.findUniqueOrThrow({ where: { id: draft.id } })).endsOn?.getTime(),
            futureEnd.getTime(),
          );
        } finally {
          testContext.mock.timers.reset();
          await db.organization.update({ where: { id: organization.id }, data: { timeZone: organization.timeZone } });
        }
      });

      await t.test("termination extends rent coverage through a later end before ending continuation", async () => {
        const db = prisma!;
        await db.organization.update({ where: { id: organization.id }, data: { rentScheduleMonths: 1 } });
        try {
          const draft = await createDraft("Termination coverage");
          await db.lease.update({
            where: { id: draft.id },
            data: { termType: "month_to_month", endsOn: null },
          });
          await caller.leases.finalizeDraft({ leaseId: draft.id, expectedRevision: draft.revision });
          const before = await db.invoice.findMany({
            where: { leaseId: draft.id, isSecurityDeposit: false },
            orderBy: { periodStartsOn: "asc" },
          });
          assert.equal(before.length, 1);
          const endDay = `${futureYear}-04-30`;
          await caller.leaseOperations.terminate({
            id: draft.id,
            expectedRevision: draft.revision + 1,
            endsOn: endDay,
            reason: "Agreed move-out",
            finalPeriodPolicy: "full_period",
          });
          const after = await db.invoice.findMany({
            where: { leaseId: draft.id, isSecurityDeposit: false },
            orderBy: { periodStartsOn: "asc" },
          });
          assert.deepEqual(
            after.map(({ periodStartsOn }) => periodStartsOn.toISOString().slice(0, 7)),
            [`${futureYear}-01`, `${futureYear}-02`, `${futureYear}-03`, `${futureYear}-04`],
          );
          assert.equal(after.at(-1)?.periodEndsOn.toISOString().slice(0, 10), endDay);
          const saved = await db.lease.findUniqueOrThrow({ where: { id: draft.id } });
          assert.equal(saved.continueMonthToMonthAfterEnd, false);
          assert.equal(saved.rentGeneratedThrough?.toISOString().slice(0, 10), endDay);
        } finally {
          await db.organization.update({ where: { id: organization.id }, data: { rentScheduleMonths: 12 } });
        }
      });

      await t.test("termination preserves paid, partially paid, and reversed rent history", async () => {
        const db = prisma!;
        for (const history of ["paid", "partial", "reversed"] as const) {
          const draft = await createDraft(`Protect ${history} rent`);
          await caller.leases.finalizeDraft({ leaseId: draft.id, expectedRevision: draft.revision });
          const invoice = await db.invoice.findFirstOrThrow({
            where: { leaseId: draft.id, periodStartsOn: new Date(`${futureYear}-07-01`) },
          });
          const payment = await caller.invoices.recordPayment({
            id: invoice.id,
            paidByTenantId: tenant.id,
            paidOn: futureStart,
            paymentMethod: "check",
            amountCents: history === "partial" ? 1_000 : invoice.amountCents,
          });
          if (history === "reversed") {
            await caller.invoices.reversePayment({ id: payment.id, reason: "Correct a recorded receipt" });
          }
          const invoices = () =>
            db.invoice.findMany({
              where: { leaseId: draft.id },
              include: { payments: true },
              orderBy: { id: "asc" },
            });
          const before = await invoices();
          await assert.rejects(
            caller.leaseOperations.terminate({
              id: draft.id,
              expectedRevision: draft.revision + 1,
              endsOn: `${futureYear}-06-15`,
              reason: "Agreed move-out",
              finalPeriodPolicy: "full_period",
            }),
            { code: "BAD_REQUEST", message: /protected billing history/ },
          );
          assert.deepEqual(await invoices(), before);
          assert.equal((await db.lease.findUniqueOrThrow({ where: { id: draft.id } })).revision, draft.revision + 1);
        }
      });

      await t.test("orders pre-move-in cancellation against concurrent payment and issuance", async () => {
        const db = prisma!;
        const occupiedBefore = (await db.property.findUniqueOrThrow({ where: { id: property.id } })).occupiedUnits;
        for (const kind of ["payment", "issuance"] as const) {
          const draft = await createDraft(`Cancel with ${kind}`);
          await caller.leases.finalizeDraft({ leaseId: draft.id, expectedRevision: draft.revision });
          const invoice = await db.invoice.findFirstOrThrow({ where: { leaseId: draft.id }, orderBy: { id: "asc" } });
          const request = {
            id: draft.id,
            expectedRevision: draft.revision + 1,
            endsOn: `${futureYear - 1}-12-31`,
            reason: "Move-in canceled",
            finalPeriodPolicy: "full_period" as const,
          };
          const [canceled, billed] = await Promise.allSettled([
            caller.leaseOperations.terminate(request),
            kind === "issuance"
              ? markRentInvoiceIssued(db, invoice)
              : caller.invoices.recordPayment({
                  id: invoice.id,
                  amountCents: 10_000,
                  paidOn: futureStart,
                  paidByTenantId: tenant.id,
                  paymentMethod: "check",
                }),
          ]);
          assert.notEqual(canceled.status, billed.status);
          assert.equal(
            await db.outboxEvent.count({ where: { idempotencyKey: { startsWith: `lease:${draft.id}:expire:` } } }),
            0,
          );
          const saved = await db.invoice.findUniqueOrThrow({ where: { id: invoice.id }, include: { payments: true } });
          if (canceled.status === "fulfilled") {
            assert.equal(saved.status, "void");
            assert.equal(saved.payments.length, 0);
            assert.equal(saved.issuedAt, null);
            const event = await db.activityEvent.findFirstOrThrow({
              where: { subjectType: "lease", subjectId: draft.id, action: "lease.termination_recorded" },
            });
            assert.ok(event.metadata && typeof event.metadata === "object" && "outcome" in event.metadata);
            assert.equal(event.metadata.outcome, "cancellation");
          } else {
            assert.equal(saved.status, "open");
            if (kind === "payment") assert.equal(saved.payments[0]?.amountCents, 10_000);
            else assert.ok(saved.issuedAt);
            assert.equal((await db.lease.findUniqueOrThrow({ where: { id: draft.id } })).status, "scheduled");
            await assert.rejects(caller.leaseOperations.terminate(request), {
              code: "BAD_REQUEST",
              message: /protected billing history/,
            });
          }
        }
        assert.equal(
          (await db.property.findUniqueOrThrow({ where: { id: property.id } })).occupiedUnits,
          occupiedBefore,
        );
      });

      await t.test(
        "schedules each committed cutoff at local midnight and releases occupancy only once",
        async (testContext) => {
          const db = prisma!;
          const draft = await createDraft("Local last day");
          await db.organization.update({ where: { id: organization.id }, data: { timeZone: "America/Chicago" } });
          const marchFirst = new Date(Date.UTC(futureYear, 2, 1));
          const dstSunday = 8 + ((7 - marchFirst.getUTCDay()) % 7);
          const date = (day: number) => new Date(Date.UTC(futureYear, 2, day)).toISOString().slice(0, 10);
          const lastDay = date(dstSunday);
          const dayAfter = date(dstSunday + 1);
          testContext.mock.timers.enable({ apis: ["Date"], now: new Date(`${dayAfter}T04:30:00Z`).getTime() });
          try {
            await caller.leases.finalizeDraft({ leaseId: draft.id, expectedRevision: draft.revision });
            const occupied = (await db.property.findUniqueOrThrow({ where: { id: property.id } })).occupiedUnits;
            const notice = {
              id: draft.id,
              expectedRevision: draft.revision + 1,
              endsOn: dayAfter,
              reason: "Agreed move-out",
              finalPeriodPolicy: "full_period" as const,
            };
            await caller.leaseOperations.terminate(notice);
            const earlier = { ...notice, expectedRevision: notice.expectedRevision + 1, endsOn: lastDay };
            await Promise.all([caller.leaseOperations.terminate(earlier), caller.leaseOperations.terminate(earlier)]);
            assert.equal((await db.lease.findUniqueOrThrow({ where: { id: draft.id } })).status, "notice");
            assert.equal((await db.property.findUniqueOrThrow({ where: { id: property.id } })).occupiedUnits, occupied);
            const expiration = {
              organizationId: organization.id,
              eventType: "lease.expire",
              idempotencyKey: { startsWith: `lease:${draft.id}:expire:` },
            };
            const events = await db.outboxEvent.findMany({
              where: expiration,
              select: { availableAt: true, idempotencyKey: true, payload: true },
              orderBy: { availableAt: "asc" },
            });
            assert.deepEqual(events, [
              {
                availableAt: new Date(`${dayAfter}T05:00:00Z`),
                idempotencyKey: `lease:${draft.id}:expire:revision:${earlier.expectedRevision + 1}`,
                payload: { organizationId: organization.id, leaseId: draft.id },
              },
              {
                availableAt: new Date(`${date(dstSunday + 2)}T05:00:00Z`),
                idempotencyKey: `lease:${draft.id}:expire:revision:${notice.expectedRevision + 1}`,
                payload: { organizationId: organization.id, leaseId: draft.id },
              },
            ]);
            testContext.mock.timers.setTime(new Date(`${dayAfter}T05:30:00Z`).getTime());
            const termination = { ...earlier, expectedRevision: earlier.expectedRevision + 1 };
            await Promise.all([
              caller.leaseOperations.terminate(termination),
              caller.leaseOperations.terminate(termination),
            ]);
            assert.equal((await db.lease.findUniqueOrThrow({ where: { id: draft.id } })).status, "ended");
            assert.equal(
              (await db.property.findUniqueOrThrow({ where: { id: property.id } })).occupiedUnits,
              occupied - 1,
            );
            assert.equal(
              await db.activityEvent.count({
                where: { subjectType: "lease", subjectId: draft.id, action: "lease.termination_recorded" },
              }),
              3,
            );
            assert.equal(await db.outboxEvent.count({ where: expiration }), 2);
          } finally {
            testContext.mock.timers.reset();
            await db.organization.update({ where: { id: organization.id }, data: { timeZone: organization.timeZone } });
          }
        },
      );

      await t.test(
        "renewal retries share one draft and finalization rechecks the source, reservations, and deposits",
        async () => {
          const db = prisma!;
          const source = await createDraft("Renewal review", futureStart, new Date(`${futureYear}-06-30`));
          await db.lease.update({
            where: { id: source.id },
            data: {
              currencyCode: "CAD",
              securityDepositCents: 45_000,
              depositTerms: [{ tenantId: null, dueOn: `${futureYear}-01-01`, payment: null }],
            },
          });
          const finalized = await caller.leases.finalizeDraft({
            leaseId: source.id,
            expectedRevision: source.revision,
          });
          const originalDeposit = await db.invoice.findFirstOrThrow({
            where: { leaseId: source.id, isSecurityDeposit: true },
          });
          await caller.invoices.recordPayment({
            id: originalDeposit.id,
            amountCents: 45_000,
            paidByTenantId: tenant.id,
            paidOn: futureStart,
            paymentMethod: "check",
          });
          const sourceInvoices = await db.invoice.findMany({ where: { leaseId: source.id }, orderBy: { id: "asc" } });
          const occupiedBefore = (await db.property.findUniqueOrThrow({ where: { id: property.id } })).occupiedUnits;
          const reservation = await db.lease.create({
            data: {
              organizationId: organization.id,
              propertyId: source.propertyId,
              unitId: source.unitId,
              status: "scheduled",
              termType: "fixed",
              startsOn: new Date(`${futureYear}-09-01`),
              endsOn: futureEnd,
            },
          });
          const request = {
            id: source.id,
            expectedRevision: finalized.revision,
            startsOn: `${futureYear}-07-02`,
            reason: "Residents staying another term",
          };
          const toRenewInput = (
            overrides: Partial<{ startsOn: string; reason: string; expectedRevision: number }> = {},
          ) =>
            leaseRenewInputSchema.parse({
              ...request,
              ...overrides,
            });
          await assert.rejects(foreign.leaseOperations.renew(toRenewInput()), { code: "NOT_FOUND" });
          await assert.rejects(termsOnly.leaseOperations.renew(toRenewInput()), {
            code: "FORBIDDEN",
            message: /create leases/,
          });
          await assert.rejects(
            caller.leaseOperations.renew(toRenewInput({ startsOn: `${futureYear}-06-30` })),
            /after the existing lease ends/,
          );
          await assert.rejects(
            caller.leaseOperations.renew(toRenewInput({ startsOn: `${futureYear}-09-01` })),
            /proposed start date/,
          );
          const parsedRequest = toRenewInput();
          assert.equal(parsedRequest.startsOn.toISOString().slice(0, 10), request.startsOn);
          const [draft, retry] = await Promise.all([
            caller.leaseOperations.renew(parsedRequest),
            caller.leaseOperations.renew(parsedRequest),
          ]);
          assert.deepEqual(retry, draft);
          await assert.rejects(caller.leaseOperations.renew(toRenewInput({ reason: "Different renewal terms" })), {
            code: "CONFLICT",
            message: /already exists/,
          });
          assert.equal(await db.lease.count({ where: { renewedFromId: source.id } }), 1);
          assert.equal(await db.invoice.count({ where: { leaseId: draft.id } }), 0);
          assert.equal(
            (await db.property.findUniqueOrThrow({ where: { id: property.id } })).occupiedUnits,
            occupiedBefore,
          );
          const loaded = await caller.leases.draftByKey({ leaseDraftKey: draft.leaseDraftKey });
          assert.equal((await db.lease.findUniqueOrThrow({ where: { id: draft.id } })).currencyCode, "CAD");
          assert.equal(loaded?.currencyCode, "CAD");
          assert.equal(loaded?.renewalDepositTreatment, "carry_over");
          assert.equal(loaded?.securityDepositCents, 45_000);
          assert.deepEqual(loaded?.depositTerms, []);
          assert.deepEqual(loaded?.renewalReview?.deposit?.invoices, [
            {
              id: originalDeposit.id,
              invoiceNumber: originalDeposit.invoiceNumber,
              amountCents: 45_000,
              balanceCents: 0,
              currencyCode: originalDeposit.currencyCode,
            },
          ]);
          assert.equal(
            (await restrictedCaller.leases.draftByKey({ leaseDraftKey: draft.leaseDraftKey }))?.renewalReview?.deposit,
            null,
          );
          assert.equal(await foreign.leases.draftByKey({ leaseDraftKey: draft.leaseDraftKey }), null);
          assert.equal((await leaseReader.leases.byId({ id: source.id }))?.renewal?.leaseDraftKey, draft.leaseDraftKey);
          assert.equal((await leaseReader.leases.draftByKey({ leaseDraftKey: draft.leaseDraftKey }))?.id, draft.id);
          await assert.rejects(
            leaseReader.leases.updateDraft({ leaseId: draft.id, expectedRevision: 0, data: { endsOn: futureEnd } }),
            { code: "FORBIDDEN" },
          );
          await db.lease.update({ where: { id: draft.id }, data: { currencyCode: null } });
          assert.equal((await caller.leases.draftByKey({ leaseDraftKey: draft.leaseDraftKey }))?.currencyCode, "CAD");

          const fullRange = await caller.leases.updateDraft({
            leaseId: draft.id,
            expectedRevision: 0,
            data: { endsOn: futureEnd },
          });
          await assert.rejects(
            caller.leases.finalizeDraft({ leaseId: draft.id, expectedRevision: fullRange.revision }),
            /overlapping dates/,
          );
          await db.lease.update({ where: { id: reservation.id }, data: { status: "ended" } });
          await assert.rejects(
            caller.leases.finalizeDraft({ leaseId: draft.id, expectedRevision: fullRange.revision }),
            /overlapping dates/,
          );
          await caller.leases.archive({ id: source.id });
          await assert.rejects(
            caller.leases.finalizeDraft({ leaseId: draft.id, expectedRevision: fullRange.revision }),
            /Unarchive this lease before renewing/,
          );
          await caller.leases.reactivate({ id: source.id });
          const terms = await caller.leases.updateDraft({
            leaseId: draft.id,
            expectedRevision: fullRange.revision,
            data: {
              endsOn: new Date(`${futureYear}-08-31`),
              securityDepositCents: 5_000,
              depositTerms: [{ tenantId: null, dueOn: `${futureYear}-07-02`, payment: null }],
            },
          });
          assert.equal(
            (await db.lease.findUniqueOrThrow({ where: { id: draft.id } })).renewalDepositTreatment,
            "new_charge",
          );
          const finish = { leaseId: draft.id, expectedRevision: terms.revision };
          await assert.rejects(caller.leases.finalizeDraft(finish), /Confirm the new deposit charge/);
          assert.equal(await db.invoice.count({ where: { leaseId: draft.id } }), 0);
          const successors = await Promise.all([
            caller.leases.finalizeDraft({ ...finish, confirmRenewalDeposit: true }),
            caller.leases.finalizeDraft({ ...finish, confirmRenewalDeposit: true }),
          ]);
          assert.deepEqual(
            successors.map(({ status }) => status),
            ["scheduled", "scheduled"],
          );
          assert.equal(await db.invoice.count({ where: { leaseId: draft.id } }), 3);
          assert.equal(await db.invoice.count({ where: { leaseId: draft.id, currencyCode: "CAD" } }), 3);
          assert.equal((await db.lease.findUniqueOrThrow({ where: { id: draft.id } })).currencyCode, "CAD");
          assert.equal(await db.invoice.count({ where: { leaseId: draft.id, isSecurityDeposit: true } }), 1);
          assert.deepEqual(
            await db.invoice.findMany({ where: { leaseId: source.id }, orderBy: { id: "asc" } }),
            sourceInvoices,
          );
          const activities = await db.activityEvent.findMany({
            where: {
              subjectType: "lease",
              subjectId: source.id,
              action: { in: ["lease.renewal_started", "lease.renewal_finalized"] },
            },
            orderBy: { id: "asc" },
          });
          assert.deepEqual(
            activities.map(({ action }) => action),
            ["lease.renewal_started", "lease.renewal_finalized"],
          );
          for (const { metadata } of activities) {
            assert.ok(metadata && typeof metadata === "object" && !Array.isArray(metadata));
            assert.equal(metadata.reason, request.reason);
            assert.equal(metadata.startsOn, request.startsOn);
            assert.equal(metadata.renewalId, draft.id);
          }
        },
      );

      await t.test("renewal carry-over keeps the source deposit and creates no deposit invoice", async () => {
        const db = prisma!;
        const source = await createDraft("Carry-over renewal", futureStart, new Date(`${futureYear}-06-30`));
        await db.lease.update({
          where: { id: source.id },
          data: {
            currencyCode: "CAD",
            securityDepositCents: 30_000,
            depositTerms: [{ tenantId: null, dueOn: `${futureYear}-01-01`, payment: null }],
          },
        });
        const finalized = await caller.leases.finalizeDraft({
          leaseId: source.id,
          expectedRevision: source.revision,
        });
        const originalDeposit = await db.invoice.findFirstOrThrow({
          where: { leaseId: source.id, isSecurityDeposit: true },
        });
        await caller.invoices.recordPayment({
          id: originalDeposit.id,
          amountCents: 10_000,
          paidByTenantId: tenant.id,
          paidOn: paymentDate,
          paymentMethod: "check",
        });
        const sourceInvoices = await db.invoice.findMany({
          where: { leaseId: source.id },
          orderBy: { id: "asc" },
        });
        const renewal = await caller.leaseOperations.renew({
          id: source.id,
          expectedRevision: finalized.revision,
          startsOn: `${futureYear}-07-01`,
          reason: "Residents staying and keeping their deposit",
        });
        const loaded = await caller.leases.draftByKey({ leaseDraftKey: renewal.leaseDraftKey });
        assert.equal(loaded?.renewalDepositTreatment, "carry_over");
        assert.equal(loaded?.securityDepositCents, 30_000);
        assert.deepEqual(loaded?.depositTerms, []);
        const updated = await caller.leases.updateDraft({
          leaseId: renewal.id,
          expectedRevision: 0,
          data: { endsOn: new Date(`${futureYear}-08-31`) },
        });
        const carryOver = await caller.leases.finalizeDraft({
          leaseId: renewal.id,
          expectedRevision: updated.revision,
        });
        assert.equal(carryOver.status, "scheduled");
        assert.equal(await db.invoice.count({ where: { leaseId: renewal.id, isSecurityDeposit: true } }), 0);
        assert.deepEqual(
          await db.invoice.findMany({ where: { leaseId: source.id }, orderBy: { id: "asc" } }),
          sourceInvoices,
        );
        const sourceFinalized = await db.activityEvent.findFirstOrThrow({
          where: {
            subjectType: "lease",
            subjectId: source.id,
            action: "lease.renewal_finalized",
          },
        });
        const metadata = sourceFinalized.metadata as Record<string, unknown>;
        assert.equal(metadata.depositTreatment, "carry_over");
        assert.equal(metadata.carriedDepositCents, 30_000);
        assert.deepEqual(metadata.sourceDepositInvoiceIds, [originalDeposit.id]);
      });

      await t.test("renewal draft creation checks the whole proposed start day", async () => {
        const db = prisma!;
        const source = await createDraft("Renewal start day", futureStart, new Date(`${futureYear}-04-30`));
        const finalized = await caller.leases.finalizeDraft({ leaseId: source.id, expectedRevision: source.revision });
        const reservation = await db.lease.create({
          data: {
            organizationId: organization.id,
            propertyId: source.propertyId,
            unitId: source.unitId,
            status: "scheduled",
            startsOn: new Date(`${futureYear}-05-01T12:00:00Z`),
            endsOn: futureEnd,
          },
        });
        const request = {
          id: source.id,
          expectedRevision: finalized.revision,
          startsOn: `${futureYear}-05-01`,
          reason: "Renew the lease",
        };
        await assert.rejects(caller.leaseOperations.renew(request), {
          code: "CONFLICT",
          message: /proposed start date/,
        });
        assert.equal(await db.lease.count({ where: { renewedFromId: source.id } }), 0);
        assert.equal((await db.lease.findUniqueOrThrow({ where: { id: source.id } })).revision, finalized.revision);
        await db.lease.update({
          where: { id: reservation.id },
          data: { startsOn: new Date(`${futureYear}-05-02T00:00:00Z`) },
        });
        assert.equal((await caller.leaseOperations.renew(request)).status, "draft");
      });

      await t.test("renewal finalization checks the full contractual end day of ended leases", async () => {
        const db = prisma!;
        const source = await createDraft("Renewal across an ended lease", futureStart, new Date(`${futureYear}-04-30`));
        const finalized = await caller.leases.finalizeDraft({ leaseId: source.id, expectedRevision: source.revision });
        const nextStart = `${futureYear}-05-01`;
        const renewal = await caller.leaseOperations.renew({
          id: source.id,
          expectedRevision: finalized.revision,
          startsOn: nextStart,
          reason: "Renew the lease",
        });
        const draft = await caller.leases.updateDraft({
          leaseId: renewal.id,
          expectedRevision: 0,
          data: { startsOn: new Date(`${nextStart}T12:00:00Z`), endsOn: new Date(`${futureYear}-06-30`) },
        });
        const ended = await db.lease.create({
          data: {
            organizationId: organization.id,
            propertyId: source.propertyId,
            unitId: source.unitId,
            status: "ended",
            startsOn: new Date(nextStart),
            endsOn: new Date(nextStart),
          },
        });
        const request = { leaseId: renewal.id, expectedRevision: draft.revision };
        await assert.rejects(caller.leases.finalizeDraft(request), { code: "CONFLICT", message: /overlapping dates/ });
        await db.lease.update({
          where: { id: ended.id },
          data: { startsOn: new Date(`${nextStart}T12:00:00Z`) },
        });
        await assert.rejects(caller.leases.finalizeDraft(request), { code: "CONFLICT", message: /overlapping dates/ });
        assert.equal(await db.invoice.count({ where: { leaseId: { in: [ended.id, renewal.id] } } }), 0);
        await db.lease.update({
          where: { id: ended.id },
          data: { startsOn: new Date(`${futureYear}-04-30`), endsOn: new Date(`${futureYear}-04-30T12:00:00Z`) },
        });
        assert.equal((await caller.leases.finalizeDraft(request)).status, "scheduled");
      });

      await t.test("renewal finalization blocks a period already billed on the source lease", async () => {
        const db = prisma!;
        const source = await createDraft("Renewal after notice");
        await caller.leases.finalizeDraft({ leaseId: source.id, expectedRevision: source.revision });
        await caller.leaseOperations.terminate({
          id: source.id,
          expectedRevision: source.revision + 1,
          endsOn: `${futureYear}-06-15`,
          reason: "Shorten the prior term",
          finalPeriodPolicy: "full_period",
        });
        const draft = await caller.leaseOperations.renew({
          id: source.id,
          expectedRevision: source.revision + 2,
          startsOn: `${futureYear}-06-16`,
          reason: "Offer a new term",
        });
        const saved = await caller.leases.updateDraft({
          leaseId: draft.id,
          expectedRevision: 0,
          data: { endsOn: futureEnd },
        });
        await assert.rejects(
          caller.leases.finalizeDraft({
            leaseId: draft.id,
            expectedRevision: saved.revision,
            confirmResidentsStaying: true,
          }),
          /Existing billing for this unit overlaps/,
        );
        assert.equal(await db.invoice.count({ where: { leaseId: draft.id } }), 0);
        const adjusted = await caller.leases.updateDraft({
          leaseId: draft.id,
          expectedRevision: saved.revision,
          data: { startsOn: new Date(`${futureYear}-07-01`) },
        });
        assert.equal(
          (
            await caller.leases.finalizeDraft({
              leaseId: draft.id,
              expectedRevision: adjusted.revision,
              confirmResidentsStaying: true,
            })
          ).status,
          "scheduled",
        );
      });

      await t.test("a source lease amendment respects a renewal until it is canceled before move-in", async () => {
        const db = prisma!;
        const source = await createDraft("Renewal cutoff", futureStart, new Date(`${futureYear}-06-30`));
        await caller.leases.finalizeDraft({ leaseId: source.id, expectedRevision: source.revision });
        const renewal = await caller.leaseOperations.renew({
          id: source.id,
          expectedRevision: source.revision + 1,
          startsOn: `${futureYear}-07-01`,
          reason: "Renew for another term",
        });
        await db.lease.update({ where: { id: renewal.id }, data: { endsOn: futureEnd } });
        await db.activityEvent.updateMany({
          where: { subjectType: "lease", subjectId: source.id, action: "lease.renewal_started" },
          data: { metadata: { renewalId: renewal.id } },
        });
        const legacyRetry = {
          id: source.id,
          expectedRevision: source.revision + 2,
          startsOn: `${futureYear}-07-01`,
          reason: "Resume a saved renewal",
        };
        assert.deepEqual(await caller.leaseOperations.renew(legacyRetry), renewal);
        await assert.rejects(caller.leaseOperations.renew({ ...legacyRetry, startsOn: `${futureYear}-07-02` }), {
          code: "CONFLICT",
          message: /already exists/,
        });
        await assert.rejects(
          caller.leaseOperations.renew({ ...legacyRetry, expectedRevision: legacyRetry.expectedRevision - 1 }),
          { code: "CONFLICT", message: /already exists/ },
        );
        assert.equal(
          (await caller.leases.draftByKey({ leaseDraftKey: renewal.leaseDraftKey }))?.renewalReview?.reason,
          null,
        );
        await assert.rejects(
          caller.leases.finalizeDraft({ leaseId: renewal.id, expectedRevision: 0 }),
          /Enter a reason for the renewal/,
        );
        const finalizedRenewal = await caller.leases.finalizeDraft({
          leaseId: renewal.id,
          expectedRevision: 0,
          renewalReason: "Finish a saved renewal",
        });
        await assert.rejects(caller.leaseOperations.renew(legacyRetry), {
          code: "CONFLICT",
          message: /already exists/,
        });
        const extension = {
          ...amendment,
          leaseId: source.id,
          expectedRevision: source.revision + 2,
          endsOn: `${futureYear}-07-31`,
          monthlyRentCents: 120_000,
          rentDueDay: 1,
          tenantIds: [tenant.id],
          billingResponsibility: "joint" as const,
          tenantAllocations: [],
          reason: "Extend the original term",
        };
        await assert.rejects(caller.leases.previewAmendment(extension), {
          code: "BAD_REQUEST",
          message: /end before its finalized renewal starts/,
        });
        await caller.leaseOperations.terminate({
          id: renewal.id,
          expectedRevision: finalizedRenewal.revision,
          endsOn: `${futureYear}-06-30`,
          reason: "Cancel the renewal before move-in",
          finalPeriodPolicy: "full_period",
        });
        const canceled = await db.lease.findUniqueOrThrow({ where: { id: renewal.id } });
        assert.equal(canceled.status, "ended");
        assert.equal(canceled.renewedFromId, source.id);
        const preview = await caller.leases.previewAmendment(extension);
        await caller.leases.applyAmendment({ ...extension, previewToken: preview.previewToken });
        const amendedSource = await db.lease.findUniqueOrThrow({ where: { id: source.id } });
        assert.deepEqual(amendedSource.endsOn, new Date(extension.endsOn));
      });

      await t.test(
        "finalization retries return the saved lease after scheduled activation advances its revision",
        async () => {
          const db = prisma!;
          for (const legacy of [false, true]) {
            const draft = await createDraft(legacy ? "Legacy activation retry" : "Activation retry");
            const request = { leaseId: draft.id, expectedRevision: draft.revision };
            const finalized = await caller.leases.finalizeDraft(request);
            assert.equal(finalized.status, "scheduled");
            if (legacy) {
              await db.activityEvent.updateMany({
                where: {
                  organizationId: organization.id,
                  subjectType: "lease",
                  subjectId: draft.id,
                  action: "lease.finalized",
                },
                data: { metadata: { ...finalized.invoiceSummary, billingRevision: 1 } },
              });
            } else {
              await recordLeaseLifecycleFailure(db, organization.id, draft.id, "lease.activation_failed", new Error());
            }
            const occupiedBefore = (await db.property.findUniqueOrThrow({ where: { id: property.id } })).occupiedUnits;
            assert.equal(await activateScheduledLease(db, organization.id, draft.id, futureStart), true);
            const repeated = await caller.leases.finalizeDraft(request);
            assert.equal(repeated.id, finalized.id);
            assert.equal(repeated.status, "active");
            assert.equal(repeated.revision, finalized.revision + 1);
            assert.deepEqual(repeated.invoiceSummary, finalized.invoiceSummary);
            for (const expectedRevision of [request.expectedRevision - 1, finalized.revision]) {
              await assert.rejects(caller.leases.finalizeDraft({ ...request, expectedRevision }), {
                code: "CONFLICT",
                message: /already finalized/,
              });
            }
            assert.equal(
              await db.invoice.count({ where: { leaseId: draft.id } }),
              finalized.invoiceSummary.invoiceCount,
            );
            assert.equal(
              (await db.property.findUniqueOrThrow({ where: { id: property.id } })).occupiedUnits,
              occupiedBefore + 1,
            );
            await caller.leaseOperations.edit({
              id: repeated.id,
              expectedRevision: repeated.revision,
              endsOn: repeated.endsOn,
              continueMonthToMonthAfterEnd: true,
            });
            await assert.rejects(caller.leases.finalizeDraft(request), {
              code: "CONFLICT",
              message: /already finalized/,
            });
          }
        },
      );

      await t.test("finalization retries conflict after a scheduled lease is edited", async () => {
        const draft = await createDraft("Edited scheduled finalization");
        const request = { leaseId: draft.id, expectedRevision: draft.revision };
        const finalized = await caller.leases.finalizeDraft(request);
        assert.equal(finalized.status, "scheduled");
        await caller.leaseOperations.edit({
          id: finalized.id,
          expectedRevision: finalized.revision,
          endsOn: finalized.endsOn,
          continueMonthToMonthAfterEnd: true,
        });
        await assert.rejects(caller.leases.finalizeDraft(request), {
          code: "CONFLICT",
          message: /already finalized/,
        });
      });
    } finally {
      try {
        await prisma?.$disconnect();
      } finally {
        try {
          await isolated.cleanup();
        } finally {
          await admin.$disconnect();
        }
      }
    }
  },
);
