import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { PrismaClient, PrismaPg } from "@parcelis/db";
import { getRedisConnectionOptions, leaseRentReconciliationJobName } from "@parcelis/jobs";
import { Queue } from "bullmq";
import { createIsolatedTestSchema, validateOutboxTestDatabaseUrl } from "../../../../scripts/outbox-test-database.mjs";
import {
  extendLeaseRentSchedule,
  reconcileRentSchedules,
  startRentScheduleReconciler,
} from "../rent-schedule-reconciliation.js";

const databaseUrl = process.env.OUTBOX_TEST_DATABASE_URL;
const redisUrl = process.env.OUTBOX_TEST_REDIS_URL;
if (databaseUrl) validateOutboxTestDatabaseUrl(databaseUrl, process.env.DATABASE_URL);

test("rent extension is atomic, catches up, and preserves existing invoices", { skip: !databaseUrl }, async (t) => {
  const admin = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl! }) });
  const isolated = await createIsolatedTestSchema(admin, databaseUrl!, "rent_schedule_test");
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: databaseUrl! }, { schema: isolated.schema }),
  });
  t.after(async () => {
    await prisma.$disconnect();
    await isolated.cleanup();
    await admin.$disconnect();
  });
  const organization = await prisma.organization.create({
    data: { name: "Test", slug: randomUUID(), timeZone: "UTC" },
  });
  const property = await prisma.property.create({
    data: {
      organizationId: organization.id,
      name: "Test",
      line1: "1 Main",
      city: "Chicago",
      region: "IL",
      postalCode: "60601",
      unitCount: 1,
    },
  });
  const unit = await prisma.unit.create({ data: { propertyId: property.id, name: "101", marketRateCents: 100_000 } });
  const tenant = await prisma.tenant.create({
    data: {
      organizationId: organization.id,
      firstName: "Test",
      lastName: "Tenant",
      email: `${randomUUID()}@example.com`,
    },
  });
  const charge = await prisma.invoiceCharge.create({
    data: { organizationId: organization.id, name: "Rent", isDefault: true },
  });
  const lease = await prisma.lease.create({
    data: {
      organizationId: organization.id,
      propertyId: property.id,
      unitId: unit.id,
      termType: "month_to_month",
      startsOn: new Date("2027-01-01"),
      status: "active",
      monthlyRentCents: 100_000,
      rentDueDay: 1,
      billingResponsibility: "joint",
      rentChargeId: charge.id,
      rentGeneratedThrough: new Date("2027-12-31"),
      tenants: { create: { tenantId: tenant.id } },
    },
  });
  const now = new Date("2028-03-15T12:00:00Z");
  const attempts = await Promise.allSettled([
    extendLeaseRentSchedule(prisma, organization.id, lease.id, now),
    extendLeaseRentSchedule(prisma, organization.id, lease.id, now),
  ]);
  assert.ok(attempts.some((result) => result.status === "fulfilled"));
  await extendLeaseRentSchedule(prisma, organization.id, lease.id, now);
  const invoices = await prisma.invoice.findMany({ where: { leaseId: lease.id }, orderBy: { periodStartsOn: "asc" } });
  assert.equal(invoices.length, 14);
  assert.equal(invoices[0]?.status, "overdue");
  assert.equal(invoices[0]?.sourceKey, "rent:2028-01:joint");
  assert.equal(invoices.at(-1)?.sourceKey, "rent:2029-02:joint");
  assert.equal(
    (await prisma.lease.findUniqueOrThrow({ where: { id: lease.id } })).rentGeneratedThrough?.toISOString(),
    "2029-02-28T00:00:00.000Z",
  );

  await prisma.invoice.update({ where: { id: invoices[0]!.id }, data: { status: "void" } });
  await extendLeaseRentSchedule(prisma, organization.id, lease.id, now);
  assert.equal((await prisma.invoice.findUniqueOrThrow({ where: { id: invoices[0]!.id } })).status, "void");
  assert.equal(await prisma.invoice.count({ where: { leaseId: lease.id } }), 14);

  await prisma.invoice.create({
    data: {
      organizationId: organization.id,
      leaseId: lease.id,
      propertyId: property.id,
      tenantId: tenant.id,
      sourceKey: "manual-conflict",
      periodStartsOn: new Date("2029-03-01"),
      periodEndsOn: new Date("2029-03-31"),
      dueOn: new Date("2029-03-01"),
      amountCents: 100_000,
      balanceCents: 100_000,
    },
  });
  await assert.rejects(
    extendLeaseRentSchedule(prisma, organization.id, lease.id, new Date("2028-04-15T12:00:00Z")),
    /overlap/,
  );
  assert.equal(
    (await prisma.lease.findUniqueOrThrow({ where: { id: lease.id } })).rentGeneratedThrough?.toISOString(),
    "2029-02-28T00:00:00.000Z",
  );
  await reconcileRentSchedules(prisma, new Date("2028-04-15T12:00:00Z"));
  assert.match(
    (await prisma.lease.findUniqueOrThrow({ where: { id: lease.id } })).rentGenerationFailure ?? "",
    /overlap/,
  );
  assert.equal(
    await prisma.activityEvent.count({ where: { subjectId: lease.id, action: "lease.rent_generation_failed" } }),
    1,
  );
  await prisma.invoice.deleteMany({ where: { leaseId: lease.id, sourceKey: "manual-conflict" } });
  await reconcileRentSchedules(prisma, new Date("2028-04-15T12:00:00Z"));
  assert.equal((await prisma.lease.findUniqueOrThrow({ where: { id: lease.id } })).rentGenerationFailure, null);
  assert.equal(
    await prisma.activityEvent.count({ where: { subjectId: lease.id, action: "lease.rent_generation_recovered" } }),
    1,
  );
  await prisma.lease.update({ where: { id: lease.id }, data: { status: "notice" } });
  await prisma.activityEvent.create({
    data: {
      organizationId: organization.id,
      subjectType: "lease",
      subjectId: lease.id,
      subjectLabel: `Lease #${lease.id}`,
      action: "lease.termination_recorded",
    },
  });
  assert.equal(
    await extendLeaseRentSchedule(prisma, organization.id, lease.id, new Date("2028-05-15T12:00:00Z")),
    false,
  );
  assert.equal(await prisma.invoice.count({ where: { leaseId: lease.id } }), 15);

  await prisma.lease.update({ where: { id: lease.id }, data: { status: "ended" } });
  assert.equal(
    await extendLeaseRentSchedule(prisma, organization.id, lease.id, new Date("2028-04-15T12:00:00Z")),
    false,
  );
  assert.equal(await prisma.invoice.count({ where: { leaseId: lease.id } }), 15);

  await t.test("rolls back earlier invoices when a later invoice conflicts", async () => {
    const rollback = await prisma.lease.create({
      data: {
        organizationId: organization.id,
        propertyId: property.id,
        unitId: unit.id,
        termType: "month_to_month",
        startsOn: new Date("2027-01-01"),
        status: "active",
        monthlyRentCents: 100_000,
        rentDueDay: 1,
        billingResponsibility: "joint",
        rentChargeId: charge.id,
        rentGeneratedThrough: new Date("2029-02-28"),
        tenants: { create: { tenantId: tenant.id } },
      },
    });
    await prisma.invoice.create({
      data: {
        organizationId: organization.id,
        leaseId: rollback.id,
        propertyId: property.id,
        tenantId: tenant.id,
        sourceKey: "rent:2029-04:joint",
        periodStartsOn: new Date("2029-02-01"),
        periodEndsOn: new Date("2029-02-28"),
        dueOn: new Date("2029-02-01"),
        amountCents: 100_000,
        balanceCents: 100_000,
      },
    });
    await assert.rejects(
      extendLeaseRentSchedule(prisma, organization.id, rollback.id, new Date("2028-05-15T12:00:00Z")),
      (error: unknown) => (error as { code?: string }).code === "P2002" && /sourceKey/.test((error as Error).message),
    );
    assert.equal(await prisma.invoice.count({ where: { leaseId: rollback.id, sourceKey: "rent:2029-03:joint" } }), 0);
    assert.equal(
      (await prisma.lease.findUniqueOrThrow({ where: { id: rollback.id } })).rentGeneratedThrough?.toISOString(),
      "2029-02-28T00:00:00.000Z",
    );
  });

  await t.test("records a later batch failure against the latest saved progress", async () => {
    const batching = await prisma.lease.create({
      data: {
        organizationId: organization.id,
        propertyId: property.id,
        unitId: unit.id,
        termType: "month_to_month",
        startsOn: new Date("2027-01-01"),
        status: "active",
        monthlyRentCents: 100_000,
        rentDueDay: 1,
        billingResponsibility: "joint",
        rentChargeId: charge.id,
        rentGeneratedThrough: new Date("2027-02-28"),
        rentGenerationFailure: "Existing invoices overlap the next rent period. Reconcile them before retrying.",
        tenants: { create: { tenantId: tenant.id } },
      },
    });
    await prisma.invoice.create({
      data: {
        organizationId: organization.id,
        leaseId: batching.id,
        propertyId: property.id,
        tenantId: tenant.id,
        sourceKey: "manual-batch-conflict",
        periodStartsOn: new Date("2028-03-01"),
        periodEndsOn: new Date("2028-03-31"),
        dueOn: new Date("2028-03-01"),
        amountCents: 100_000,
        balanceCents: 100_000,
      },
    });
    await reconcileRentSchedules(prisma, new Date("2028-01-15T12:00:00Z"), {
      organizationId: organization.id,
      leaseId: batching.id,
    });
    const saved = await prisma.lease.findUniqueOrThrow({ where: { id: batching.id } });
    assert.equal(saved.rentGeneratedThrough?.toISOString(), "2028-02-29T00:00:00.000Z");
    assert.match(saved.rentGenerationFailure ?? "", /overlap/);
    assert.equal(
      await prisma.activityEvent.count({ where: { subjectId: batching.id, action: "lease.rent_generation_failed" } }),
      1,
    );
  });

  await t.test("continuing fixed terms add only the unbilled part of the final month", async () => {
    await prisma.organization.update({ where: { id: organization.id }, data: { rentScheduleMonths: 1 } });
    const continued = await prisma.lease.create({
      data: {
        organizationId: organization.id,
        propertyId: property.id,
        unitId: unit.id,
        termType: "fixed",
        startsOn: new Date("2027-01-01"),
        endsOn: new Date("2027-01-15"),
        continueMonthToMonthAfterEnd: true,
        status: "active",
        monthlyRentCents: 100_000,
        rentDueDay: 1,
        billingResponsibility: "joint",
        rentChargeId: charge.id,
        rentGeneratedThrough: new Date("2027-01-15"),
        tenants: { create: { tenantId: tenant.id } },
      },
    });
    await prisma.invoice.create({
      data: {
        organizationId: organization.id,
        leaseId: continued.id,
        propertyId: property.id,
        tenantId: tenant.id,
        sourceKey: "rent:2027-01:joint",
        periodStartsOn: new Date("2027-01-01"),
        periodEndsOn: new Date("2027-01-15"),
        dueOn: new Date("2027-01-15"),
        amountCents: 48_387,
        balanceCents: 48_387,
      },
    });
    assert.equal(
      await extendLeaseRentSchedule(prisma, organization.id, continued.id, new Date("2027-01-16T12:00:00Z")),
      true,
    );
    const records = await prisma.invoice.findMany({
      where: { leaseId: continued.id },
      orderBy: { periodStartsOn: "asc" },
    });
    assert.equal(records.length, 2);
    assert.equal(records[1]?.sourceKey, "rent:2027-01:continuation:joint");
    assert.equal(records[1]?.periodStartsOn.toISOString().slice(0, 10), "2027-01-16");
    assert.equal(records[1]?.amountCents, 51_613);
    assert.equal(
      await extendLeaseRentSchedule(prisma, organization.id, continued.id, new Date("2027-01-16T12:00:00Z")),
      false,
    );
  });

  await t.test("existing amended leases recover progress from billing history", async () => {
    const legacy = await prisma.lease.create({
      data: {
        organizationId: organization.id,
        propertyId: property.id,
        unitId: unit.id,
        termType: "month_to_month",
        startsOn: new Date("2027-01-01"),
        status: "active",
        monthlyRentCents: 100_000,
        rentDueDay: 1,
        billingResponsibility: "individual",
        rentChargeId: charge.id,
        amendmentEffectiveOn: new Date("2027-02-01"),
        tenants: { create: { tenantId: tenant.id, rentShareCents: 100_000 } },
      },
    });
    await prisma.invoice.createMany({
      data: [
        {
          organizationId: organization.id,
          leaseId: legacy.id,
          propertyId: property.id,
          tenantId: tenant.id,
          sourceKey: "rent:2027-01:joint",
          periodStartsOn: new Date("2027-01-01"),
          periodEndsOn: new Date("2027-01-31"),
          dueOn: new Date("2027-01-01"),
          amountCents: 100_000,
          balanceCents: 100_000,
        },
        {
          organizationId: organization.id,
          leaseId: legacy.id,
          propertyId: property.id,
          tenantId: tenant.id,
          sourceKey: `rent:2027-02:tenant:${tenant.id}`,
          periodStartsOn: new Date("2027-02-01"),
          periodEndsOn: new Date("2027-02-28"),
          dueOn: new Date("2027-02-01"),
          amountCents: 100_000,
          balanceCents: 100_000,
        },
      ],
    });
    await prisma.invoice.create({
      data: {
        organizationId: organization.id,
        leaseId: legacy.id,
        propertyId: property.id,
        tenantId: tenant.id,
        sourceKey: null,
        periodStartsOn: new Date("2027-02-15"),
        periodEndsOn: new Date("2027-02-15"),
        dueOn: new Date("2027-02-15"),
        amountCents: 100,
        balanceCents: 100,
      },
    });
    await prisma.invoice.updateMany({
      where: { leaseId: legacy.id, sourceKey: `rent:2027-02:tenant:${tenant.id}` },
      data: { status: "void", balanceCents: 0 },
    });
    await prisma.activityEvent.create({
      data: {
        organizationId: organization.id,
        subjectType: "lease",
        subjectId: legacy.id,
        subjectLabel: `Lease #${legacy.id}`,
        action: "lease.amended",
        metadata: {
          effectiveOn: "2027-02-01",
          before: { billingResponsibility: "joint", tenantIds: [tenant.id] },
          after: { billingResponsibility: "individual", tenantIds: [tenant.id] },
        },
      },
    });
    assert.equal(
      await extendLeaseRentSchedule(prisma, organization.id, legacy.id, new Date("2027-04-15T12:00:00Z")),
      true,
    );
    const generated = await prisma.invoice.findMany({
      where: { leaseId: legacy.id, sourceKey: { startsWith: "rent:" } },
      orderBy: { periodStartsOn: "asc" },
    });
    assert.deepEqual(
      generated.map(({ sourceKey }) => sourceKey),
      [
        "rent:2027-01:joint",
        `rent:2027-02:tenant:${tenant.id}`,
        `rent:2027-03:tenant:${tenant.id}`,
        `rent:2027-04:tenant:${tenant.id}`,
      ],
    );
    assert.equal(generated[1]?.status, "void");
  });

  await t.test("reconciles invoices written by an older amendment that left the progress cursor behind", async () => {
    const stale = await prisma.lease.create({
      data: {
        organizationId: organization.id,
        propertyId: property.id,
        unitId: unit.id,
        termType: "month_to_month",
        startsOn: new Date("2027-01-01"),
        status: "active",
        monthlyRentCents: 100_000,
        rentDueDay: 1,
        billingResponsibility: "joint",
        rentChargeId: charge.id,
        rentGeneratedThrough: new Date("2027-02-28"),
        rentGenerationFailure: "Existing invoices overlap the next rent period. Reconcile them before retrying.",
        tenants: { create: { tenantId: tenant.id } },
      },
    });
    await prisma.invoice.createMany({
      data: [
        ["2027-01-01", "2027-01-31"],
        ["2027-02-01", "2027-02-28"],
        ["2027-03-01", "2027-03-31"],
        ["2027-04-01", "2027-04-30"],
      ].map(([startsOn, endsOn]) => ({
        organizationId: organization.id,
        leaseId: stale.id,
        propertyId: property.id,
        tenantId: tenant.id,
        sourceKey: `rent:${startsOn!.slice(0, 7)}:joint`,
        periodStartsOn: new Date(startsOn!),
        periodEndsOn: new Date(endsOn!),
        dueOn: new Date(startsOn!),
        amountCents: 100_000,
        balanceCents: 100_000,
      })),
    });
    await prisma.activityEvent.create({
      data: {
        organizationId: organization.id,
        subjectType: "lease",
        subjectId: stale.id,
        subjectLabel: `Lease #${stale.id}`,
        action: "lease.amended",
        metadata: {
          effectiveOn: "2027-03-01",
          before: { billingResponsibility: "joint", tenantIds: [tenant.id] },
          after: { billingResponsibility: "joint", tenantIds: [tenant.id] },
        },
      },
    });
    assert.equal(
      await extendLeaseRentSchedule(prisma, organization.id, stale.id, new Date("2027-05-15T12:00:00Z")),
      true,
    );
    const saved = await prisma.lease.findUniqueOrThrow({ where: { id: stale.id } });
    assert.equal(saved.rentGenerationFailure, null);
    assert.equal(saved.rentGeneratedThrough?.toISOString().slice(0, 7), "2027-05");
    const keys = (
      await prisma.invoice.findMany({ where: { leaseId: stale.id }, orderBy: { periodStartsOn: "asc" } })
    ).map(({ sourceKey }) => sourceKey);
    assert.equal(keys[0], "rent:2027-01:joint");
    assert.equal(keys[4], "rent:2027-05:joint");
    assert.equal(new Set(keys).size, keys.length);
  });

  await t.test("uses the organization calendar when its timezone changes", async () => {
    await prisma.organization.update({ where: { id: organization.id }, data: { timeZone: "America/Chicago" } });
    const zoned = await prisma.lease.create({
      data: {
        organizationId: organization.id,
        propertyId: property.id,
        unitId: unit.id,
        termType: "month_to_month",
        startsOn: new Date("2028-01-01"),
        status: "active",
        monthlyRentCents: 100_000,
        rentDueDay: 1,
        billingResponsibility: "joint",
        rentChargeId: charge.id,
        rentGeneratedThrough: new Date("2028-01-31"),
        tenants: { create: { tenantId: tenant.id } },
      },
    });
    const instant = new Date("2028-03-01T05:30:00Z");
    await extendLeaseRentSchedule(prisma, organization.id, zoned.id, instant);
    assert.deepEqual(
      (await prisma.invoice.findMany({ where: { leaseId: zoned.id } })).map(({ sourceKey }) => sourceKey),
      ["rent:2028-02:joint"],
    );
    await prisma.organization.update({ where: { id: organization.id }, data: { timeZone: "UTC" } });
    await extendLeaseRentSchedule(prisma, organization.id, zoned.id, instant);
    assert.equal(await prisma.invoice.count({ where: { leaseId: zoned.id } }), 2);
  });

  await t.test("startup recovers a lost Redis job from PostgreSQL", { skip: !redisUrl }, async () => {
    const now = new Date();
    const progress = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 0));
    const missed = await prisma.lease.create({
      data: {
        organizationId: organization.id,
        propertyId: property.id,
        unitId: unit.id,
        termType: "month_to_month",
        startsOn: new Date("2020-01-01"),
        status: "active",
        monthlyRentCents: 100_000,
        rentDueDay: 1,
        billingResponsibility: "joint",
        rentChargeId: charge.id,
        rentGeneratedThrough: progress,
        tenants: { create: { tenantId: tenant.id } },
      },
    });
    const queue = new Queue(`rent-recovery-${randomUUID()}`, {
      connection: getRedisConnectionOptions({ REDIS_URL: redisUrl }),
    });
    try {
      const job = await queue.add(leaseRentReconciliationJobName, {});
      await job.remove();
      const stop = startRentScheduleReconciler(prisma, queue);
      await stop();
      assert.ok((await prisma.invoice.count({ where: { leaseId: missed.id } })) > 0);
      assert.equal((await prisma.lease.findUniqueOrThrow({ where: { id: missed.id } })).rentGenerationFailure, null);
    } finally {
      await queue.obliterate({ force: true });
      await queue.close();
    }
  });
});
