import { ActivitySubjectType, LeaseStatus, Prisma, type Lease, type PrismaClient } from "@parcelis/db";
import {
  getRenewalDateGuidance,
  getRenewalEligibility,
  type LeaseRenewalEligibilityInput,
  type LeaseRenewInput,
  type MonthlyRentChargePlan,
} from "@parcelis/schemas";
import { TRPCError } from "@trpc/server";
import { recordLeaseActivity } from "./lease-activity";
import {
  isLeaseCanceledBeforeStart,
  leaseOverlapBounds,
  leaseOverlapWhere,
  leaseRosterWhere,
} from "./lease-amendments";
import { isLeaseWriteConflict, requireLeaseLocation, requireLeaseResidents } from "./lease-eligibility";

export const renewalStartedAction = "lease.renewal_started";

const dateOnly = (date: Date) => date.toISOString().slice(0, 10);

export async function getLeaseRenewalEligibility(
  prisma: Pick<PrismaClient, "lease">,
  organizationId: number,
  lease: LeaseRenewalEligibilityInput,
  options: { hasOverlap?: boolean } = {},
) {
  const unitDraft =
    lease.id != null && lease.unitId != null
      ? await prisma.lease.findFirst({
          where: {
            organizationId,
            unitId: lease.unitId,
            id: { not: lease.id },
            status: LeaseStatus.draft,
            archivedAt: null,
          },
          select: { id: true },
        })
      : null;
  return getRenewalEligibility(lease, { hasUnitDraft: Boolean(unitDraft), hasOverlap: options.hasOverlap });
}

export function requireRenewableSource(source: Lease, startsOn: Date, today: string) {
  const eligibility = getRenewalEligibility(source);
  if (!eligibility.allowed) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: eligibility.reason ?? "This lease cannot be renewed.",
    });
  }
  if (!source.startsOn || dateOnly(source.startsOn) > dateOnly(source.endsOn!)) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "The source lease dates are invalid." });
  }
  const guidance = getRenewalDateGuidance({
    status: source.status,
    termType: source.termType,
    endsOn: source.endsOn,
    startsOn: dateOnly(startsOn),
    today,
  });
  if (guidance.blockedMessage) {
    throw new TRPCError({ code: "BAD_REQUEST", message: guidance.blockedMessage });
  }
  return { propertyId: source.propertyId!, unitId: source.unitId! };
}

export async function hasRenewalOverlap(
  tx: Prisma.TransactionClient,
  organizationId: number,
  unitId: number,
  startsOn: Date,
  endsOn: Date | null,
  exceptId: number,
  continues = false,
): Promise<boolean> {
  const { firstDay, afterLastDay } = leaseOverlapBounds(startsOn, endsOn, continues);
  const candidates = await tx.lease.findMany({
    where: {
      OR: [
        leaseOverlapWhere(organizationId, unitId, startsOn, endsOn, exceptId, continues),
        {
          organizationId,
          unitId,
          id: { not: exceptId },
          status: LeaseStatus.ended,
          startsOn: afterLastDay ? { lt: afterLastDay } : { not: null },
          endsOn: { gte: firstDay },
        },
      ],
    },
    select: { status: true, startsOn: true, endsOn: true },
  });
  return candidates.some((lease) => !isLeaseCanceledBeforeStart(lease));
}

export async function getRenewalStart(
  tx: Prisma.TransactionClient,
  organizationId: number,
  sourceId: number,
  renewalId: number,
) {
  const event = await tx.activityEvent.findFirst({
    where: {
      organizationId,
      subjectType: ActivitySubjectType.lease,
      subjectId: sourceId,
      action: renewalStartedAction,
      metadata: { path: ["renewalId"], equals: renewalId },
    },
    select: { metadata: true },
  });
  const metadata = event?.metadata;
  return metadata && typeof metadata === "object" && !Array.isArray(metadata) ? metadata : null;
}

type LinkedRenewal = {
  id: number;
  leaseDraftKey: string;
  status: LeaseStatus;
  archivedAt: Date | null;
  startsOn: Date | null;
};

async function resolveLinkedRenewal(
  db: Prisma.TransactionClient,
  organizationId: number,
  source: { id: number; revision: number },
  linked: LinkedRenewal,
  input: LeaseRenewInput,
) {
  if (linked.archivedAt) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Unarchive the linked renewal from its lease details before continuing.",
    });
  }
  const started = await getRenewalStart(db, organizationId, source.id, linked.id);
  const { startsOn: linkedStartsOn, ...renewal } = linked;
  const exactRetry =
    started?.startsOn === dateOnly(input.startsOn) &&
    started.reason === input.reason &&
    started.expectedRevision === input.expectedRevision;
  // Legacy drafts collect their missing reason at finalization.
  const legacyDraftResume =
    started?.renewalId === linked.id &&
    started.startsOn === undefined &&
    started.reason === undefined &&
    started.expectedRevision === undefined &&
    linked.status === LeaseStatus.draft &&
    input.expectedRevision === source.revision &&
    linkedStartsOn !== null &&
    dateOnly(linkedStartsOn) === dateOnly(input.startsOn);
  if (exactRetry || legacyDraftResume) return renewal;
  throw new TRPCError({
    code: "CONFLICT",
    message: "A linked renewal already exists. Reload the lease and open it to continue.",
  });
}

export async function getRenewalReview(
  prisma: PrismaClient,
  organizationId: number,
  sourceId: number,
  renewalId: number,
  canViewInvoices: boolean,
) {
  const [started, deposit] = await Promise.all([
    getRenewalStart(prisma, organizationId, sourceId, renewalId),
    canViewInvoices
      ? prisma.lease.findFirst({
          where: { organizationId, id: sourceId },
          select: {
            securityDepositCents: true,
            currencyCode: true,
            organization: { select: { currencyCode: true } },
            invoices: {
              where: { organizationId, isSecurityDeposit: true, status: { not: "void" } },
              select: { id: true, invoiceNumber: true, amountCents: true, balanceCents: true, currencyCode: true },
              orderBy: { id: "asc" },
            },
          },
        })
      : null,
  ]);
  return { reason: typeof started?.reason === "string" ? started.reason : null, deposit };
}

export async function requireUnbilledRenewalPeriods(
  tx: Prisma.TransactionClient,
  organizationId: number,
  unitId: number,
  leaseId: number,
  charges: MonthlyRentChargePlan[],
) {
  const first = charges[0];
  const last = charges.at(-1);
  if (!first || !last) return;
  const conflictingInvoice = await tx.invoice.findFirst({
    where: {
      organizationId,
      leaseId: { not: leaseId },
      lease: { unitId },
      isSecurityDeposit: false,
      status: { not: "void" },
      amountCents: { gt: 0 },
      periodStartsOn: { lte: new Date(last.periodEndsOn) },
      periodEndsOn: { gte: new Date(first.periodStartsOn) },
    },
    select: { id: true },
  });
  if (conflictingInvoice) {
    throw new TRPCError({
      code: "CONFLICT",
      message: "Existing billing for this unit overlaps the renewal. Review the billing periods before finalizing.",
    });
  }
}

export async function createRenewalDraft(
  prisma: PrismaClient,
  organizationId: number,
  actor: { id: string | number; name: string },
  organizationAllowsPartialPayments: boolean,
  today: string,
  input: LeaseRenewInput,
) {
  const startsOn = dateOnly(input.startsOn);
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await prisma.$transaction(
        async (tx) => {
          const source = await tx.lease.findFirst({ where: { id: input.id, organizationId } });
          if (!source) throw new TRPCError({ code: "NOT_FOUND", message: "Lease not found." });
          const linked = await tx.lease.findFirst({
            where: { organizationId, renewedFromId: source.id },
            select: { id: true, leaseDraftKey: true, status: true, archivedAt: true, startsOn: true },
          });
          if (linked) return resolveLinkedRenewal(tx, organizationId, source, linked, input);
          if (source.revision !== input.expectedRevision) {
            throw new TRPCError({
              code: "CONFLICT",
              message: "This lease changed. Reload it before starting a renewal.",
            });
          }
          const location = requireRenewableSource(source, input.startsOn, today);
          await requireLeaseLocation(tx, organizationId, location);
          const reserved = await hasRenewalOverlap(
            tx,
            organizationId,
            location.unitId,
            input.startsOn,
            input.startsOn,
            source.id,
          );
          const otherDraft = await tx.lease.findFirst({
            where: { organizationId, unitId: location.unitId, status: LeaseStatus.draft, archivedAt: null },
            select: { id: true },
          });
          const eligibility = getRenewalEligibility(source, {
            hasUnitDraft: Boolean(otherDraft),
            hasOverlap: reserved,
          });
          if (!eligibility.allowed) {
            throw new TRPCError({
              code:
                eligibility.reasonCode === "unit_draft" || eligibility.reasonCode === "overlapping_lease"
                  ? "CONFLICT"
                  : "BAD_REQUEST",
              message: eligibility.reason ?? "This lease cannot be renewed.",
            });
          }

          const sourceDepositInvoices = await tx.invoice.findMany({
            where: { organizationId, leaseId: source.id, isSecurityDeposit: true, status: { not: "void" } },
            select: { id: true },
            orderBy: { id: "asc" },
          });
          const renewalDepositTreatment =
            source.securityDepositCents > 0 || sourceDepositInvoices.length > 0 ? "carry_over" : null;
          const residents = await tx.leaseTenant.findMany({
            where: { organizationId, leaseId: source.id, tenant: { archivedAt: null }, ...leaseRosterWhere(startsOn) },
            select: { tenantId: true, rentShareCents: true, depositShareCents: true },
          });
          await requireLeaseResidents(
            tx,
            organizationId,
            residents.map(({ tenantId }) => tenantId),
          );
          const renewal = await tx.lease.create({
            data: {
              organizationId,
              renewedFromId: source.id,
              ...location,
              monthlyRentCents: source.monthlyRentCents,
              currencyCode: source.currencyCode,
              rentChargeId: source.rentChargeId,
              billingResponsibility: source.billingResponsibility,
              allowPartialPayments: organizationAllowsPartialPayments && source.allowPartialPayments,
              rentDueDay: source.rentDueDay,
              termType: source.termType,
              startsOn: input.startsOn,
              draftStep: "terms",
              securityDepositCents: renewalDepositTreatment === "carry_over" ? source.securityDepositCents : 0,
              renewalDepositTreatment,
              tenants: {
                create: residents.map((resident) => ({
                  tenantId: resident.tenantId,
                  rentShareCents: resident.rentShareCents,
                  depositShareCents: resident.depositShareCents ?? 0,
                })),
              },
            },
            select: { id: true, leaseDraftKey: true, status: true, archivedAt: true },
          });
          await tx.lease.update({ where: { id: source.id, organizationId }, data: { revision: { increment: 1 } } });
          const terms = { startsOn, reason: input.reason };
          await recordLeaseActivity(tx, source, actor, renewalStartedAction, {
            ...terms,
            renewalId: renewal.id,
            expectedRevision: input.expectedRevision,
          });
          await recordLeaseActivity(tx, { ...source, id: renewal.id }, actor, "lease.created", {
            ...terms,
            renewedFromId: source.id,
          });
          return renewal;
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    } catch (error) {
      if (
        !isLeaseWriteConflict(error) &&
        !(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")
      )
        throw error;
    }
  }
  const linked = await prisma.lease.findFirst({
    where: { organizationId, renewedFromId: input.id },
    select: { id: true, leaseDraftKey: true, status: true, archivedAt: true, startsOn: true },
  });
  if (linked) {
    const source = await prisma.lease.findFirst({
      where: { id: input.id, organizationId },
      select: { id: true, revision: true },
    });
    if (!source) throw new TRPCError({ code: "NOT_FOUND", message: "Lease not found." });
    return resolveLinkedRenewal(prisma, organizationId, source, linked, input);
  }
  throw new TRPCError({ code: "CONFLICT", message: "The lease or its reservations changed. Reload and try again." });
}
