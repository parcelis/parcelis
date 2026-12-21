import { syncLeaseReminders } from "@parcelis/jobs";
import { ActivitySubjectType, LeaseStatus, Prisma, type Lease, type PrismaClient } from "@parcelis/db";
import {
  createLeaseInputSchema,
  getRenewalDateGuidance,
  getRenewalEligibility,
  leaseDepositTermsSchema,
  planLeaseDeposits,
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
import { planCompleteLeaseRentCharges } from "./lease-schedules";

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

type LeaseDraftForFinalization = Lease & {
  tenants: Array<{ tenantId: number; rentShareCents: number | null; depositShareCents: number | null }>;
};

export function parseLeaseDraftForFinalization(lease: LeaseDraftForFinalization) {
  return createLeaseInputSchema.safeParse({
    propertyId: lease.propertyId,
    unitId: lease.unitId,
    tenantIds: lease.tenants.map(({ tenantId }) => tenantId),
    termType: lease.termType,
    monthlyRentCents: lease.monthlyRentCents,
    rentChargeId: lease.rentChargeId,
    securityDepositCents: lease.securityDepositCents,
    rentDueDay: lease.rentDueDay,
    continueMonthToMonthAfterEnd: lease.continueMonthToMonthAfterEnd,
    billingResponsibility: lease.billingResponsibility,
    allowPartialPayments: lease.allowPartialPayments,
    startsOn: lease.startsOn,
    endsOn: lease.endsOn,
    status: LeaseStatus.active,
    tenantAllocations:
      lease.billingResponsibility === "individual"
        ? lease.tenants.map(({ tenantId, rentShareCents, depositShareCents }) => ({
            tenantId,
            rentShareCents,
            depositShareCents,
          }))
        : [],
  });
}

function finalizationValidationMessage(issue?: { path: PropertyKey[]; message?: string }) {
  const field = issue?.path[0];
  const section =
    field === "propertyId" || field === "unitId"
      ? "Property and unit"
      : field === "startsOn" || field === "endsOn" || field === "termType" || field === "rentDueDay"
        ? "Lease terms"
        : "Residents and billing";
  return `${section}: ${issue?.message ?? "Complete the lease before creating it."}`;
}

export async function getRenewalContext(
  prisma: PrismaClient,
  organizationId: number,
  renewal: { id: number; renewedFromId: number | null; startsOn: Date | null; currencyCode: string | null },
  options: {
    today: string;
    organizationCurrencyCode: string | null;
    permissions: { invoicesView: boolean; invoicesCreate: boolean; invoicesEdit: boolean };
  },
) {
  if (!renewal.renewedFromId) return null;
  const source = await prisma.lease.findFirst({
    where: { id: renewal.renewedFromId, organizationId },
    select: {
      id: true,
      status: true,
      termType: true,
      startsOn: true,
      endsOn: true,
      currencyCode: true,
      securityDepositCents: true,
      property: { select: { id: true, name: true } },
      unit: { select: { id: true, name: true } },
      organization: { select: { currencyCode: true } },
    },
  });
  if (!source) return null;
  const started = await getRenewalStart(prisma, organizationId, source.id, renewal.id);
  const depositInvoices = options.permissions.invoicesView
    ? await prisma.invoice.findMany({
        where: { organizationId, leaseId: source.id, isSecurityDeposit: true, status: { not: "void" } },
        select: {
          id: true,
          invoiceNumber: true,
          amountCents: true,
          balanceCents: true,
          currencyCode: true,
          payments: {
            select: { id: true, amountCents: true, paidOn: true, paymentMethod: true },
            orderBy: { id: "asc" },
          },
        },
        orderBy: { id: "asc" },
      })
    : null;
  const guidance = getRenewalDateGuidance({
    status: source.status,
    termType: source.termType,
    endsOn: source.endsOn,
    startsOn: renewal.startsOn ? dateOnly(renewal.startsOn) : null,
    today: options.today,
  });
  return {
    source: {
      id: source.id,
      status: source.status,
      startsOn: source.startsOn ? dateOnly(source.startsOn) : null,
      endsOn: source.endsOn ? dateOnly(source.endsOn) : null,
      property: source.property,
      unit: source.unit,
      currencyCode:
        source.currencyCode ?? source.organization.currencyCode ?? options.organizationCurrencyCode ?? "USD",
    },
    reason: typeof started?.reason === "string" ? started.reason : null,
    today: options.today,
    guidance,
    depositInvoices:
      depositInvoices?.map((invoice) => ({
        ...invoice,
        payments: invoice.payments.map((payment) => ({ ...payment, paidOn: dateOnly(payment.paidOn) })),
      })) ?? null,
    permissions: options.permissions,
    requiredConfirmations: {
      residentsStaying: source.status === LeaseStatus.notice,
      agreedStartDate: source.status === LeaseStatus.ended,
      backdatedCharges: guidance.backdated && guidance.backdatedAllowed,
    },
  };
}

export async function getRenewalPreview(
  prisma: PrismaClient,
  organizationId: number,
  input: { leaseId: number; expectedRevision: number },
  options: {
    today: string;
    canViewInvoices: boolean;
    organizationCurrencyCode: string | null;
    rentScheduleMonths?: number;
  },
) {
  return prisma.$transaction(
    async (tx) => {
      const draft = await tx.lease.findFirst({
        where: { id: input.leaseId, organizationId, status: LeaseStatus.draft, archivedAt: null },
        include: { tenants: true },
      });
      if (!draft) throw new TRPCError({ code: "NOT_FOUND", message: "Lease draft not found." });
      if (draft.revision !== input.expectedRevision) {
        throw new TRPCError({ code: "CONFLICT", message: "Lease draft has changed. Reload and try again." });
      }
      if (!draft.renewedFromId) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "This lease draft is not a renewal." });
      }
      const source = await tx.lease.findFirst({
        where: { id: draft.renewedFromId, organizationId },
        select: {
          id: true,
          status: true,
          termType: true,
          startsOn: true,
          endsOn: true,
          archivedAt: true,
          continueMonthToMonthAfterEnd: true,
          propertyId: true,
          unitId: true,
          currencyCode: true,
          securityDepositCents: true,
          property: { select: { id: true, name: true } },
          unit: { select: { id: true, name: true } },
          organization: { select: { currencyCode: true } },
        },
      });
      if (!source) throw new TRPCError({ code: "CONFLICT", message: "The source lease is unavailable." });
      const started = await getRenewalStart(tx, organizationId, source.id, draft.id);
      const reason = typeof started?.reason === "string" ? started.reason : null;
      const startsOn = draft.startsOn ? dateOnly(draft.startsOn) : null;
      const endsOn = draft.endsOn ? dateOnly(draft.endsOn) : null;
      const guidance = getRenewalDateGuidance({
        status: source.status,
        termType: source.termType,
        endsOn: source.endsOn,
        startsOn,
        today: options.today,
      });
      const conflicts: Array<{
        code: string;
        message: string;
        leaseId?: number;
        invoiceId?: number;
        invoiceNumber?: number | null;
      }> = [];
      const eligibility = getRenewalEligibility(source);
      if (!eligibility.allowed && eligibility.reason) {
        conflicts.push({ code: eligibility.reasonCode ?? "source", message: eligibility.reason });
      }
      if (guidance.blockedMessage) conflicts.push({ code: "dates", message: guidance.blockedMessage });

      let plannedRentInvoices: Array<{
        sourceKey: string;
        periodStartsOn: string;
        periodEndsOn: string;
        dueOn: string;
        amountCents: number;
        pastDue: boolean;
      }> = [];
      let periodCount = 0;
      let rentTotalCents = 0;
      let depositCharges: ReturnType<typeof planLeaseDeposits> = [];
      const validation = parseLeaseDraftForFinalization(draft);
      if (!validation.success) {
        conflicts.push({ code: "validation", message: finalizationValidationMessage(validation.error.issues[0]) });
      } else {
        const completeLease = validation.data;
        let charges: ReturnType<typeof planCompleteLeaseRentCharges> | null = null;
        try {
          charges = planCompleteLeaseRentCharges({
            monthlyRentCents: completeLease.monthlyRentCents,
            rentDueDay: completeLease.rentDueDay,
            startsOn: completeLease.startsOn,
            endsOn: completeLease.endsOn,
            rentScheduleMonths: options.rentScheduleMonths,
            billingResponsibility: completeLease.billingResponsibility,
            tenantIds: completeLease.tenantIds,
            tenantAllocations: completeLease.tenantAllocations.map(({ tenantId, rentShareCents }) => ({
              tenantId,
              rentShareCents,
            })),
          });
        } catch (error) {
          conflicts.push({
            code: "schedule",
            message: error instanceof Error ? error.message : "Invalid lease rent schedule.",
          });
        }
        if (charges) {
          plannedRentInvoices = charges.map((charge) => ({
            sourceKey: charge.sourceKey,
            periodStartsOn: charge.periodStartsOn,
            periodEndsOn: charge.periodEndsOn,
            dueOn: charge.dueOn,
            amountCents: charge.amountCents,
            pastDue: charge.dueOn < options.today,
          }));
          periodCount = charges.length;
          rentTotalCents = charges.reduce((total, charge) => total + charge.amountCents, 0);

          const overlap = await hasRenewalOverlap(
            tx,
            organizationId,
            completeLease.unitId,
            completeLease.startsOn,
            completeLease.endsOn,
            draft.id,
            completeLease.continueMonthToMonthAfterEnd,
          );
          if (overlap) conflicts.push({ code: "overlap", message: "This unit has a lease with overlapping dates." });
          const otherDraft = await tx.lease.findFirst({
            where: {
              organizationId,
              unitId: completeLease.unitId,
              id: { not: draft.id },
              status: LeaseStatus.draft,
              archivedAt: null,
            },
            select: { id: true },
          });
          if (otherDraft) {
            conflicts.push({
              code: "unit_draft",
              message: "Resume or discard the unit’s unfinished lease first.",
              leaseId: otherDraft.id,
            });
          }

          const first = charges[0];
          const last = charges.at(-1);
          if (first && last) {
            const conflictingInvoices = await tx.invoice.findMany({
              where: {
                organizationId,
                leaseId: { not: draft.id },
                lease: { unitId: completeLease.unitId },
                isSecurityDeposit: false,
                status: { not: "void" },
                amountCents: { gt: 0 },
                periodStartsOn: { lte: new Date(last.periodEndsOn) },
                periodEndsOn: { gte: new Date(first.periodStartsOn) },
              },
              select: { id: true, invoiceNumber: true, leaseId: true },
              orderBy: { id: "asc" },
            });
            for (const invoice of conflictingInvoices) {
              conflicts.push({
                code: "billing",
                message: "Existing billing for this unit overlaps the renewal.",
                leaseId: invoice.leaseId,
                invoiceId: invoice.id,
                invoiceNumber: options.canViewInvoices ? invoice.invoiceNumber : null,
              });
            }
          }

          if (draft.renewalDepositTreatment !== "carry_over") {
            const depositTerms = leaseDepositTermsSchema.safeParse(draft.depositTerms ?? []);
            if (!depositTerms.success) {
              conflicts.push({ code: "deposit", message: "Check the security deposit details." });
            } else {
              try {
                depositCharges = planLeaseDeposits(
                  { ...completeLease, depositTerms: depositTerms.data },
                  options.today,
                );
              } catch (error) {
                conflicts.push({
                  code: "deposit",
                  message: error instanceof Error ? error.message : "Check the security deposit details.",
                });
              }
            }
          }
        }
      }

      const sourceInvoices = options.canViewInvoices
        ? (
            await tx.invoice.findMany({
              where: { organizationId, leaseId: source.id, status: { not: "void" } },
              select: {
                id: true,
                invoiceNumber: true,
                isSecurityDeposit: true,
                amountCents: true,
                balanceCents: true,
                dueOn: true,
                status: true,
                currencyCode: true,
              },
              orderBy: { id: "asc" },
            })
          ).map((invoice) => ({ ...invoice, dueOn: dateOnly(invoice.dueOn) }))
        : null;
      const isCarryOver = draft.renewalDepositTreatment === "carry_over";
      const depositTreatment: "carry_over" | "new_charge" | null = isCarryOver
        ? "carry_over"
        : (draft.renewalDepositTreatment ?? (depositCharges.length > 0 ? "new_charge" : null));
      return {
        leaseId: draft.id,
        revision: draft.revision,
        startsOn,
        endsOn,
        reason,
        today: options.today,
        guidance,
        source: {
          id: source.id,
          status: source.status,
          startsOn: source.startsOn ? dateOnly(source.startsOn) : null,
          endsOn: source.endsOn ? dateOnly(source.endsOn) : null,
          property: source.property,
          unit: source.unit,
          currencyCode:
            source.currencyCode ?? source.organization.currencyCode ?? options.organizationCurrencyCode ?? "USD",
        },
        plannedRentInvoices,
        periodCount,
        rentTotalCents,
        sourceInvoices,
        conflicts,
        deposit: {
          treatment: depositTreatment,
          carriedDepositCents: isCarryOver ? draft.securityDepositCents : 0,
          newDepositCents: isCarryOver ? 0 : depositCharges.reduce((total, charge) => total + charge.amountCents, 0),
          newDepositCount: isCarryOver ? 0 : depositCharges.length,
        },
        requiredConfirmations: {
          residentsStaying: source.status === LeaseStatus.notice,
          agreedStartDate: source.status === LeaseStatus.ended,
          backdatedCharges: guidance.backdated && guidance.backdatedAllowed,
          newDepositCharge: !isCarryOver && depositCharges.length > 0,
          renewalReason: reason === null,
        },
        permissions: {
          invoicesView: options.canViewInvoices,
        },
      };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
  );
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
          await syncLeaseReminders(tx, { organizationId, leaseId: source.id });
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
