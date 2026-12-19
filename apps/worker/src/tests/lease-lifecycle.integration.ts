import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { claimAvailableOutboxEvents, PrismaClient, PrismaPg, recordOutboxEvent, type LeaseStatus } from "@parcelis/db";
import { getOutboxEventJobId, getRedisConnectionOptions, leaseExpirationJobName, queueNames } from "@parcelis/jobs";
import { Queue } from "bullmq";
import { createOutboxTestSchema, validateOutboxTestDatabaseUrl } from "../../../../scripts/outbox-test-database.mjs";
import { activateScheduledLease, endExpiredLease, reconcileLeaseLifecycle } from "../lease-activation.js";
import { dispatchOutboxEvent } from "../outbox-dispatcher.js";

const databaseUrl = process.env.OUTBOX_TEST_DATABASE_URL;
const redisUrl = process.env.OUTBOX_TEST_REDIS_URL;

if (databaseUrl) validateOutboxTestDatabaseUrl(databaseUrl, process.env.DATABASE_URL);

test(
  "concurrent lease jobs hand off occupancy and reconciliation recovers missed transitions",
  { skip: !databaseUrl, timeout: 60_000 },
  async (t) => {
    const admin = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl! }) });
    const isolated = await createOutboxTestSchema(admin, databaseUrl!).catch(async (error) => {
      await admin.$disconnect();
      throw error;
    });
    const prisma = new PrismaClient({
      adapter: new PrismaPg({ connectionString: databaseUrl! }, { schema: isolated.schema }),
    });
    t.after(async () => {
      try {
        await prisma.$disconnect();
        await isolated.cleanup();
      } finally {
        await admin.$disconnect();
      }
    });

    const { id: organizationId } = await prisma.organization.create({
      data: { name: "Worker lifecycle test", slug: `worker-lease-${randomUUID()}`, timeZone: "America/Chicago" },
    });
    const property = await prisma.property.create({
      data: {
        organizationId,
        name: "Test property",
        line1: "1 Test Road",
        city: "Chicago",
        region: "IL",
        postalCode: "60601",
        unitCount: 1,
        occupiedUnits: 1,
      },
    });
    const { id: unitId } = await prisma.unit.create({
      data: { propertyId: property.id, name: "101", marketRateCents: 100_000 },
    });
    const createLease = (startsOn: string, endsOn: string, status: LeaseStatus) =>
      prisma.lease.create({
        data: {
          organizationId,
          propertyId: property.id,
          unitId,
          startsOn: new Date(startsOn),
          endsOn: new Date(endsOn),
          termType: "fixed",
          status,
        },
      });
    const statusOf = async (id: number) => (await prisma.lease.findUniqueOrThrow({ where: { id } })).status;
    const revisionOf = async (id: number) => (await prisma.lease.findUniqueOrThrow({ where: { id } })).revision;
    const occupied = async () =>
      (await prisma.property.findUniqueOrThrow({ where: { id: property.id } })).occupiedUnits;
    const history = (subjectId: number, action: string) =>
      prisma.activityEvent.count({ where: { organizationId, subjectType: "lease", subjectId, action } });

    const notice = await createLease("2027-01-01", "2027-03-12", "notice");
    await prisma.lease.update({
      where: { id: notice.id },
      data: { endsOn: new Date("2027-03-14"), revision: { increment: 1 } },
    });
    const originalExpiration = new Date("2027-03-13T06:00:00Z");
    assert.equal(await endExpiredLease(prisma, organizationId, notice.id, originalExpiration), false);
    assert.equal(await statusOf(notice.id), "notice");
    const successor = await createLease("2027-03-15", "2027-03-31", "scheduled");
    const lastLocalDay = new Date("2027-03-15T04:59:59Z");
    assert.equal(await endExpiredLease(prisma, organizationId, notice.id, lastLocalDay), false);
    assert.equal(await activateScheduledLease(prisma, organizationId, successor.id, lastLocalDay), false);
    assert.equal(await occupied(), 1);

    const handoff = new Date("2027-03-15T05:00:00Z");
    await Promise.all([
      endExpiredLease(prisma, organizationId, notice.id, handoff),
      activateScheduledLease(prisma, organizationId, successor.id, handoff),
      activateScheduledLease(prisma, organizationId, successor.id, handoff),
    ]);
    assert.equal(await statusOf(notice.id), "ended");
    assert.equal(await statusOf(successor.id), "active");
    assert.equal(await revisionOf(notice.id), notice.revision + 2);
    assert.equal(await revisionOf(successor.id), successor.revision + 1);
    assert.equal(await occupied(), 1);
    assert.equal(await history(notice.id, "lease.expired"), 1);
    assert.equal(await history(successor.id, "lease.activated"), 1);

    await t.test("dispatches a due expiration before simulating Redis job loss", { skip: !redisUrl }, async () => {
      const queue = new Queue(`parcelis-lease-lifecycle-${randomUUID()}`, {
        connection: getRedisConnectionOptions({ REDIS_URL: redisUrl }),
      });
      try {
        const event = await prisma.$transaction((tx) =>
          recordOutboxEvent(tx, {
            organizationId,
            eventType: "lease.expire",
            schemaVersion: 1,
            payload: { organizationId, leaseId: successor.id },
            idempotencyKey: `lease:${successor.id}:expire:revision:1`,
            availableAt: new Date("2027-04-01T05:00:00Z"),
          }),
        );
        assert.deepEqual(await claimAvailableOutboxEvents(prisma, { now: new Date("2027-04-01T04:59:59Z") }), []);
        const [claim] = await claimAvailableOutboxEvents(prisma, { now: event.availableAt });
        assert.ok(claim);
        await dispatchOutboxEvent(prisma, new Map([[queueNames.leasingNotifications, queue]]), claim);
        const job = await queue.getJob(getOutboxEventJobId(event.id));
        assert.equal(job?.name, leaseExpirationJobName);
        assert.deepEqual(job.data, { organizationId, leaseId: successor.id, outboxEventId: event.id });
        await job.remove();
        assert.equal(await queue.getJob(job.id!), undefined);
        assert.equal((await prisma.outboxEvent.findUniqueOrThrow({ where: { id: event.id } })).status, "dispatched");
      } finally {
        try {
          await queue.obliterate({ force: true });
        } finally {
          await queue.close();
        }
      }
    });

    const missed = await createLease("2027-04-01", "2027-04-30", "scheduled");
    const current = await createLease("2027-05-01", "2027-06-30", "scheduled");
    const recoveredAt = new Date("2027-05-02T12:00:00Z");
    await reconcileLeaseLifecycle(prisma, recoveredAt);
    await reconcileLeaseLifecycle(prisma, recoveredAt);
    assert.equal(await statusOf(successor.id), "ended");
    assert.equal(await statusOf(missed.id), "ended");
    assert.equal(await statusOf(current.id), "active");
    assert.equal(await revisionOf(successor.id), successor.revision + 2);
    assert.equal(await revisionOf(missed.id), missed.revision + 1);
    assert.equal(await revisionOf(current.id), current.revision + 1);
    assert.equal(await occupied(), 1);
    assert.equal(await history(successor.id, "lease.expired"), 1);
    assert.equal(await history(missed.id, "lease.expired"), 1);
    assert.equal(await history(missed.id, "lease.activated"), 0);
    assert.equal(await history(current.id, "lease.activated"), 1);

    await prisma.lease.update({ where: { id: current.id }, data: { continueMonthToMonthAfterEnd: true } });
    const canceled = await createLease("2027-07-01", "2027-06-30", "ended");
    const next = await createLease("2027-07-01", "2027-08-31", "scheduled");
    const july = new Date("2027-07-01T05:00:00Z");
    assert.equal(await activateScheduledLease(prisma, organizationId, canceled.id, july), false);
    assert.equal(await endExpiredLease(prisma, organizationId, canceled.id, july), false);
    assert.equal(await endExpiredLease(prisma, organizationId, current.id, july), false);
    await assert.rejects(activateScheduledLease(prisma, organizationId, next.id, july), /occupies its unit/);
    assert.equal(await occupied(), 1);
    await prisma.lease.update({
      where: { id: current.id },
      data: { continueMonthToMonthAfterEnd: false, revision: { increment: 1 } },
    });
    assert.equal(await activateScheduledLease(prisma, organizationId, next.id, july), true);
    assert.equal(await occupied(), 1);
    assert.equal(await history(current.id, "lease.expired"), 1);
    assert.equal(await history(next.id, "lease.activated"), 1);
    assert.equal(await history(canceled.id, "lease.activated"), 0);
    assert.equal(await history(canceled.id, "lease.expired"), 0);
    assert.equal(await prisma.invoice.count({ where: { organizationId } }), 0);
  },
);
