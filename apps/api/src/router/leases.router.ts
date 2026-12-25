import { isLeaseWriteConflict, requireLeaseLocation, requireLeaseResidents } from "../leases/lease-eligibility";
import { resolveLeasePartialPayments } from "../leases/partial-payments";
import {
  createLeaseInputSchema,
  getRenewalDateGuidance,
  leaseByIdInputSchema,
  leaseAmendmentInputSchema,
  applyLeaseAmendmentInputSchema,
  leaseDraftUpdateInputSchema,
  leaseDraftFinalizeInputSchema,
  leaseDraftDataSchema,
  leaseDepositTermsSchema,
  leaseRenewalPreviewInputSchema,
  planLeaseDeposits,
  leaseDraftCreateInputSchema,
  leaseDraftByKeyInputSchema,
} from "@parcelis/schemas";
import { ActivitySubjectType, LeaseStatus, Prisma, recordOutboxEvent } from "@parcelis/db";
import { getCalendarDate, getStartOfCalendarDate, outboxEventTypes, syncLeaseReminders } from "@parcelis/jobs";
import {
  applyLeaseAmendment,
  leaseAmendmentHash,
  leaseOverlapWhere,
  leaseRosterWhere,
  planLeaseAmendment,
  summarizeLeaseAmendment,
} from "../leases/lease-amendments";
import { getLeaseRentInvoiceSummary } from "@parcelis/db";
import { TRPCError } from "@trpc/server";
import { getRolePermissions, requirePermission } from "../modules/permissions";
import { router } from "./trpc";
import {
  isLeaseFinalizationRetry,
  leaseEndRecordedAction,
  leaseFinalizedAction,
  loadPendingLeaseTerms,
  recordLeaseActivity,
  redactLeaseEventInvoices,
} from "../leases/lease-activity";
import {
  getLeaseRenewalEligibility,
  getRenewalContext,
  getRenewalPreview,
  getRenewalReview,
  getRenewalStart,
  hasRenewalOverlap,
  parseLeaseDraftForFinalization,
  requireRenewableSource,
  requireUnbilledRenewalPeriods,
} from "../leases/lease-renewals";
import {
  getGeneratedRentThrough,
  isFutureLeaseStart,
  planCompleteLeaseRentCharges,
  writeLeaseDepositSchedule,
  writeLeaseRentSchedule,
} from "../leases/lease-schedules";
import { recordActivityEvent } from "../modules/activity-events";
import { principalPermissionProcedure, permissionProcedure } from "./procedures";

export const leasesRouter = router({
  renewalQueue: principalPermissionProcedure("leases", "view").query(async ({ ctx }) => {
    const { organization, organizationId } = ctx.organizationScope;
    if (organization.leaseExpirationReminderDays === null) return null;
    const today = new Date(getCalendarDate(new Date(), organization.timeZone));
    const endExclusive = new Date(today);
    endExclusive.setUTCDate(endExclusive.getUTCDate() + organization.leaseExpirationReminderDays + 1);
    const leases = await ctx.prisma.lease.findMany({
      where: {
        organizationId,
        archivedAt: null,
        property: { status: { not: "archived" } },
        status: { in: ["active", "notice"] },
        AND: [
          { OR: [{ endsOn: { gte: today, lt: endExclusive } }, { amendmentEffectiveOn: { gt: today } }] },
          { OR: [{ renewal: null }, { renewal: { archivedAt: { not: null } } }, { renewal: { status: "draft" } }] },
        ],
      },
      select: {
        id: true,
        endsOn: true,
        amendmentEffectiveOn: true,
        property: { select: { name: true } },
      },
    });
    const pendingTerms = await loadPendingLeaseTerms(ctx.prisma, organizationId, today, leases);
    return leases
      .flatMap(({ id, endsOn, property }) => {
        const pending = pendingTerms.get(id);
        const effectiveEnd = pending ? (pending.endsOn ? new Date(pending.endsOn) : null) : endsOn;
        return effectiveEnd && effectiveEnd >= today && effectiveEnd < endExclusive
          ? [{ id, endsOn: effectiveEnd, property }]
          : [];
      })
      .sort((left, right) => left.endsOn.getTime() - right.endsOn.getTime() || left.id - right.id);
  }),

  drafts: permissionProcedure("leases", "view").query(({ ctx }) =>
    ctx.prisma.lease.findMany({
      where: { organizationId: ctx.organization.organizationId, status: LeaseStatus.draft, archivedAt: null },
      include: {
        property: { select: { id: true, name: true } },
        unit: { select: { id: true, name: true } },
      },
      orderBy: { updatedAt: "desc" },
    }),
  ),
  /** Creates a unit draft or returns an existing draft for explicit resumption. */
  createDraft: permissionProcedure("leases", "create")
    .input(leaseDraftCreateInputSchema)
    .mutation(async ({ ctx, input }) => {
      const organizationId = ctx.organization.organizationId;
      await Promise.all([
        requirePermission(ctx.prisma, ctx.user.role, "leases", "view"),
        requirePermission(ctx.prisma, ctx.user.role, "properties", "view"),
        requirePermission(ctx.prisma, ctx.user.role, "units", "view"),
      ]);
      if (input.replaceDraft) await requirePermission(ctx.prisma, ctx.user.role, "leases", "delete");
      try {
        return await ctx.prisma.$transaction(
          async (tx) => {
            const existing = await tx.lease.findUnique({
              where: { organizationId_leaseDraftKey: { organizationId, leaseDraftKey: input.leaseDraftKey } },
            });
            if (existing) {
              if (existing.status !== LeaseStatus.draft || existing.archivedAt !== null) {
                throw new TRPCError({ code: "CONFLICT", message: "This lease draft key is already in use." });
              }
              return existing;
            }

            await requireLeaseLocation(tx, organizationId, input);

            const unitDraft = await tx.lease.findFirst({
              where: { organizationId, unitId: input.unitId, status: LeaseStatus.draft, archivedAt: null },
              orderBy: { updatedAt: "desc" },
            });
            if (unitDraft) {
              if (!input.replaceDraft) return unitDraft;
              if (
                unitDraft.id !== input.replaceDraft.id ||
                unitDraft.revision !== input.replaceDraft.expectedRevision
              ) {
                throw new TRPCError({
                  code: "CONFLICT",
                  message: "This draft has changed. Select the unit again to review it.",
                });
              }
              const deleted = await tx.lease.deleteMany({
                where: {
                  id: unitDraft.id,
                  organizationId,
                  status: LeaseStatus.draft,
                  revision: unitDraft.revision,
                  invoices: { none: {} },
                },
              });
              if (deleted.count !== 1) {
                throw new TRPCError({
                  code: "CONFLICT",
                  message: "This draft cannot be discarded because it has invoices.",
                });
              }
              const remaining = await tx.lease.findFirst({
                where: { organizationId, unitId: input.unitId, status: LeaseStatus.draft, archivedAt: null },
              });
              if (remaining)
                throw new TRPCError({
                  code: "CONFLICT",
                  message: "This unit has multiple drafts. Discard the extra drafts from the lease dashboard first.",
                });
            } else if (input.replaceDraft) {
              throw new TRPCError({
                code: "CONFLICT",
                message: "This draft is no longer available. Select the unit again.",
              });
            }

            return tx.lease.create({
              data: {
                organizationId,
                leaseDraftKey: input.leaseDraftKey,
                propertyId: input.propertyId,
                unitId: input.unitId,
                status: LeaseStatus.draft,
                allowPartialPayments: ctx.organization.organization.allowPartialPayments,
              },
            });
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        );
      } catch (error) {
        if (isLeaseWriteConflict(error)) {
          throw new TRPCError({ code: "CONFLICT", message: "The unit's drafts changed. Select the unit again." });
        }
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
          const existing = await ctx.prisma.lease.findUnique({
            where: { organizationId_leaseDraftKey: { organizationId, leaseDraftKey: input.leaseDraftKey } },
          });
          if (existing?.status === LeaseStatus.draft && existing.archivedAt === null) return existing;
        }
        throw error;
      }
    }),
  /** Loads a lease draft by its stable wizard key. */
  draftByKey: permissionProcedure("leases", "view")
    .input(leaseDraftByKeyInputSchema)
    .query(async ({ ctx, input }) => {
      const organizationId = ctx.organization.organizationId;
      const draft = await ctx.prisma.lease.findFirst({
        where: {
          organizationId,
          leaseDraftKey: input.leaseDraftKey,
          status: LeaseStatus.draft,
          archivedAt: null,
        },
        include: { tenants: true },
      });
      if (!draft) return null;
      const permissions = await getRolePermissions(ctx.prisma, ctx.user.role);
      const canViewInvoices = permissions.invoices.view === true;
      const renewalReview = draft.renewedFromId
        ? await getRenewalReview(ctx.prisma, organizationId, draft.renewedFromId, draft.id, canViewInvoices)
        : null;
      const sourceCurrency =
        draft.renewedFromId && draft.currencyCode === null
          ? await ctx.prisma.lease.findFirst({
              where: { id: draft.renewedFromId, organizationId },
              select: { currencyCode: true },
            })
          : null;
      const renewalContext = await getRenewalContext(ctx.prisma, organizationId, draft, {
        today: getCalendarDate(new Date(), ctx.organization.organization.timeZone),
        organizationCurrencyCode: ctx.organization.organization.currencyCode,
        permissions: {
          invoicesView: canViewInvoices,
          invoicesCreate: permissions.invoices.create === true,
          invoicesEdit: permissions.invoices.edit === true,
        },
      });
      return {
        ...draft,
        currencyCode:
          draft.currencyCode ??
          sourceCurrency?.currencyCode ??
          (draft.renewedFromId ? ctx.organization.organization.currencyCode : null),
        renewalReview,
        renewalContext,
      };
    }),
  /** Previews the renewal billing plan and conflicts before finalization. */
  renewalPreview: permissionProcedure("leases", "view")
    .input(leaseRenewalPreviewInputSchema)
    .query(async ({ ctx, input }) => {
      const { organizationId, organization } = ctx.organization;
      const permissions = await getRolePermissions(ctx.prisma, ctx.user.role);
      return getRenewalPreview(ctx.prisma, organizationId, input, {
        today: getCalendarDate(new Date(), organization.timeZone),
        canViewInvoices: permissions.invoices.view === true,
        organizationCurrencyCode: organization.currencyCode,
        rentScheduleMonths: organization.rentScheduleMonths ?? 12,
      });
    }),
  /** Retrieves a lease and its identifying property, unit, and tenant context. */
  byId: permissionProcedure("leases", "view")
    .input(leaseByIdInputSchema)
    .query(async ({ ctx, input }) => {
      const { organizationId, organization } = ctx.organization;
      const billingDate = getCalendarDate(new Date(), organization.timeZone);
      const lease = await ctx.prisma.lease.findFirst({
        where: { id: input.id, organizationId },
        select: {
          id: true,
          currencyCode: true,
          archivedAt: true,
          status: true,
          termType: true,
          continueMonthToMonthAfterEnd: true,
          renewedFromId: true,
          propertyId: true,
          unitId: true,
          renewal: { select: { id: true, status: true, archivedAt: true, leaseDraftKey: true } },
          draftStep: true,
          revision: true,
          startsOn: true,
          endsOn: true,
          monthlyRentCents: true,
          rentChargeId: true,
          rentDueDay: true,
          rentGeneratedThrough: true,
          rentGenerationFailure: true,
          billingResponsibility: true,
          securityDepositCents: true,
          amendmentEffectiveOn: true,
          property: { select: { id: true, name: true } },
          unit: { select: { id: true, name: true } },
          tenants: {
            where: leaseRosterWhere(billingDate),
            orderBy: { tenantId: "asc" },
            select: {
              rentShareCents: true,
              depositShareCents: true,
              tenant: { select: { id: true, firstName: true, lastName: true } },
            },
          },
        },
      });
      if (!lease) return null;
      const roster = lease.tenants;
      const before = (await loadPendingLeaseTerms(ctx.prisma, organizationId, new Date(billingDate), [lease])).get(
        lease.id,
      );
      const effectiveLease = {
        ...lease,
        endsOn: before ? (before.endsOn ? new Date(before.endsOn) : null) : lease.endsOn,
      };
      const renewalEligibility = await getLeaseRenewalEligibility(ctx.prisma, organizationId, effectiveLease);
      const current = {
        ...lease,
        currencyCode: lease.currencyCode ?? organization.currencyCode ?? "USD",
        renewalEligibility,
        tenants: roster.map(({ tenant }) => tenant),
        tenantAllocations: roster.flatMap(({ tenant, rentShareCents, depositShareCents }) =>
          rentShareCents === null
            ? []
            : [{ tenantId: tenant.id, rentShareCents, depositShareCents: depositShareCents ?? 0 }],
        ),
        hasPendingAmendment: false,
      };
      if (!before) return current;
      return {
        ...current,
        endsOn: before.endsOn ? new Date(before.endsOn) : null,
        monthlyRentCents: before.monthlyRentCents,
        rentDueDay: before.rentDueDay,
        billingResponsibility: before.billingResponsibility,
        tenantAllocations: before.tenantAllocations,
        hasPendingAmendment: true,
      };
    }),
  lifecycleEvents: permissionProcedure("leases", "view")
    .input(leaseByIdInputSchema)
    .query(async ({ ctx, input }) => {
      const organizationId = ctx.organization.organizationId;
      const lease = await ctx.prisma.lease.findFirst({
        where: { id: input.id, organizationId },
        select: { id: true, status: true, startsOn: true },
      });
      if (!lease) throw new TRPCError({ code: "NOT_FOUND", message: "Lease not found." });
      const storedEvents = await ctx.prisma.activityEvent.findMany({
        where: { organizationId, subjectType: ActivitySubjectType.lease, subjectId: input.id },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 20,
        select: { id: true, action: true, metadata: true, createdAt: true, actorLabel: true },
      });
      const events =
        storedEvents.some(({ action }) =>
          ["lease.created", leaseFinalizedAction, "lease.amended", leaseEndRecordedAction].includes(action),
        ) && !(await getRolePermissions(ctx.prisma, ctx.user.role)).invoices.view
          ? storedEvents.map(redactLeaseEventInvoices)
          : storedEvents;
      if (
        (lease.status === LeaseStatus.active || lease.status === LeaseStatus.notice) &&
        lease.startsOn &&
        !events.some((event) => event.action === "lease.activated")
      ) {
        const activation = await ctx.prisma.activityEvent.findFirst({
          where: {
            organizationId,
            subjectType: ActivitySubjectType.lease,
            subjectId: input.id,
            action: "lease.activated",
          },
          select: { id: true },
        });
        if (!activation) {
          return [
            ...events,
            {
              id: -1,
              action: "lease.activated",
              metadata: { startsOn: lease.startsOn.toISOString().slice(0, 10) },
              createdAt: null,
              actorLabel: null,
            },
          ];
        }
      }
      return events;
    }),
  previewAmendment: permissionProcedure("leases", "edit")
    .input(leaseAmendmentInputSchema)
    .query(async ({ ctx, input }) => {
      await requirePermission(ctx.prisma, ctx.user.role, "leases", "view");
      await requirePermission(ctx.prisma, ctx.user.role, "invoices", "view");
      const organizationId = ctx.organization.organizationId;
      const today = getCalendarDate(new Date(), ctx.organization.organization.timeZone);
      return ctx.prisma.$transaction(
        async (tx) => {
          const plan = await planLeaseAmendment(tx, organizationId, ctx.user.role, today, input);
          return { previewToken: leaseAmendmentHash([input, plan]), changes: summarizeLeaseAmendment(plan) };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
      );
    }),
  applyAmendment: permissionProcedure("leases", "edit")
    .input(applyLeaseAmendmentInputSchema)
    .mutation(async ({ ctx, input: { previewToken, ...input } }) => {
      await Promise.all([
        requirePermission(ctx.prisma, ctx.user.role, "leases", "view"),
        requirePermission(ctx.prisma, ctx.user.role, "invoices", "view"),
        requirePermission(ctx.prisma, ctx.user.role, "invoices", "edit"),
      ]);
      const organizationId = ctx.organization.organizationId;
      const { timeZone } = ctx.organization.organization;
      const requestHash = leaseAmendmentHash(input);
      try {
        return await ctx.prisma.$transaction(
          async (tx) => {
            const prior = await tx.activityEvent.findFirst({
              where: {
                organizationId,
                subjectType: ActivitySubjectType.lease,
                subjectId: input.leaseId,
                action: "lease.amended",
                metadata: { path: ["requestHash"], equals: requestHash },
              },
              select: { metadata: true },
            });
            if (
              prior?.metadata &&
              typeof prior.metadata === "object" &&
              "previewToken" in prior.metadata &&
              prior.metadata.previewToken === previewToken &&
              "revision" in prior.metadata &&
              typeof prior.metadata.revision === "number"
            ) {
              return { revision: prior.metadata.revision };
            }
            const plan = await planLeaseAmendment(
              tx,
              organizationId,
              ctx.user.role,
              getCalendarDate(new Date(), timeZone),
              input,
            );
            if (leaseAmendmentHash([input, plan]) !== previewToken) {
              throw new TRPCError({
                code: "CONFLICT",
                message: "The invoice preview changed. Review it again before applying.",
              });
            }
            if (plan.changes.some(({ invoice }) => !invoice)) {
              await requirePermission(tx, ctx.user.role, "invoices", "create");
            }
            if (plan.changes.some(({ charge }) => !charge)) {
              await requirePermission(tx, ctx.user.role, "invoices", "delete");
            }
            await applyLeaseAmendment(tx, organizationId, getCalendarDate(new Date(), timeZone), plan);
            await syncLeaseReminders(tx, { organizationId, leaseId: plan.leaseId });
            await recordActivityEvent(
              tx,
              {
                organizationId,
                subjectType: ActivitySubjectType.lease,
                subjectId: plan.leaseId,
                subjectLabel: `Lease #${plan.leaseId}`,
                propertyId: plan.propertyId,
                action: "lease.amended",
                metadata: {
                  requestHash,
                  previewToken,
                  revision: plan.revision,
                  effectiveOn: input.effectiveOn,
                  reason: input.reason,
                  before: plan.before,
                  after: plan.after,
                  invoices: summarizeLeaseAmendment(plan),
                },
              },
              ctx.user,
            );
            return { revision: plan.revision };
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 30_000 },
        );
      } catch (error) {
        if (
          isLeaseWriteConflict(error) ||
          (error instanceof Prisma.PrismaClientKnownRequestError && ["P2002", "P2003", "P2025"].includes(error.code))
        ) {
          throw new TRPCError({
            code: "CONFLICT",
            message: "The lease or its invoices changed. Preview the amendment again.",
          });
        }
        throw error;
      }
    }),
  /** Saves fields on an editable lease draft using optimistic concurrency. */
  updateDraft: permissionProcedure("leases", "edit")
    .input(leaseDraftUpdateInputSchema)
    .mutation(async ({ ctx, input }) => {
      const organizationId = ctx.organization.organizationId;
      try {
        return await ctx.prisma.$transaction(
          async (tx) => {
            const current = await tx.lease.findFirst({
              where: { id: input.leaseId, organizationId, status: LeaseStatus.draft, archivedAt: null },
              select: {
                id: true,
                propertyId: true,
                unitId: true,
                termType: true,
                startsOn: true,
                endsOn: true,
                monthlyRentCents: true,
                rentChargeId: true,
                securityDepositCents: true,
                depositTerms: true,
                renewalDepositTreatment: true,
                renewedFromId: true,
                rentDueDay: true,
                continueMonthToMonthAfterEnd: true,
                billingResponsibility: true,
                allowPartialPayments: true,
                draftStep: true,
                revision: true,
                tenants: { select: { tenantId: true, rentShareCents: true, depositShareCents: true } },
              },
            });

            if (!current) throw new TRPCError({ code: "NOT_FOUND", message: "Lease draft not found." });
            if (current.revision !== input.expectedRevision) {
              throw new TRPCError({ code: "CONFLICT", message: "Lease draft has changed. Reload and try again." });
            }

            const data = input.data;
            const securityDepositCents =
              data.securityDepositCents === undefined ? current.securityDepositCents : data.securityDepositCents;
            let renewalDepositTreatment =
              data.renewalDepositTreatment === undefined
                ? current.renewalDepositTreatment
                : data.renewalDepositTreatment;
            if (current.renewedFromId && (data.securityDepositCents !== undefined || data.depositTerms !== undefined)) {
              const sourceDepositCents =
                (
                  await tx.lease.findFirst({
                    where: { id: current.renewedFromId, organizationId },
                    select: { securityDepositCents: true },
                  })
                )?.securityDepositCents ?? 0;
              const hasNewDepositTerms = Array.isArray(data.depositTerms) && data.depositTerms.length > 0;
              if (
                renewalDepositTreatment === "carry_over" &&
                (hasNewDepositTerms || (securityDepositCents ?? 0) !== sourceDepositCents)
              ) {
                renewalDepositTreatment = "new_charge";
              } else if (renewalDepositTreatment === null && (securityDepositCents ?? 0) > 0) {
                renewalDepositTreatment = "new_charge";
              }
            }
            const propertyChanged = data.propertyId !== undefined && data.propertyId !== current.propertyId;
            const billingResponsibilityChanged =
              data.billingResponsibility !== undefined && data.billingResponsibility !== current.billingResponsibility;
            const allowPartialPayments = resolveLeasePartialPayments(
              ctx.organization.organization.allowPartialPayments,
              current.allowPartialPayments,
              data.allowPartialPayments,
            );
            const effective = {
              propertyId: data.propertyId === undefined ? current.propertyId : data.propertyId,
              unitId:
                data.unitId === undefined && propertyChanged
                  ? null
                  : data.unitId === undefined
                    ? current.unitId
                    : data.unitId,
              termType: data.termType === undefined ? current.termType : data.termType,
              startsOn: data.startsOn === undefined ? current.startsOn : data.startsOn,
              endsOn: data.endsOn === undefined ? current.endsOn : data.endsOn,
              monthlyRentCents: data.monthlyRentCents === undefined ? current.monthlyRentCents : data.monthlyRentCents,
              rentChargeId: data.rentChargeId === undefined ? current.rentChargeId : data.rentChargeId,
              securityDepositCents,
              depositTerms: data.depositTerms ?? current.depositTerms,
              renewalDepositTreatment,
              rentDueDay: data.rentDueDay === undefined ? current.rentDueDay : data.rentDueDay,
              continueMonthToMonthAfterEnd:
                data.continueMonthToMonthAfterEnd === undefined
                  ? current.continueMonthToMonthAfterEnd
                  : data.continueMonthToMonthAfterEnd,
              billingResponsibility:
                data.billingResponsibility === undefined ? current.billingResponsibility : data.billingResponsibility,
              allowPartialPayments,
              draftStep: data.draftStep === undefined ? current.draftStep : data.draftStep,
              tenantIds:
                data.tenantIds === undefined ? current.tenants.map(({ tenantId }) => tenantId) : data.tenantIds,
              tenantAllocations: data.tenantAllocations,
            };
            if (effective.unitId !== null && effective.unitId !== current.unitId) {
              const otherDraft = await tx.lease.findFirst({
                where: {
                  organizationId,
                  unitId: effective.unitId,
                  id: { not: current.id },
                  status: LeaseStatus.draft,
                  archivedAt: null,
                },
                select: { id: true },
              });
              if (otherDraft)
                throw new TRPCError({
                  code: "CONFLICT",
                  message: "This unit already has an unfinished lease. Reload the draft and select the unit again.",
                });
            }
            const parsed = leaseDraftDataSchema.safeParse(effective);
            if (!parsed.success) throw new TRPCError({ code: "BAD_REQUEST", message: parsed.error.issues[0]?.message });

            if (
              parsed.data.propertyId != null &&
              (propertyChanged || (parsed.data.unitId != null && parsed.data.unitId !== current.unitId))
            ) {
              await requireLeaseLocation(tx, organizationId, {
                propertyId: parsed.data.propertyId,
                unitId: parsed.data.unitId ?? null,
              });
            }
            if (parsed.data.rentChargeId !== null && parsed.data.rentChargeId !== undefined) {
              await tx.invoiceCharge.findFirstOrThrow({ where: { id: parsed.data.rentChargeId, organizationId } });
            }
            const currentTenantIds = new Set(current.tenants.map(({ tenantId }) => tenantId));
            const addedTenantIds = data.tenantIds?.filter((tenantId) => !currentTenantIds.has(tenantId)) ?? [];
            await requireLeaseResidents(tx, organizationId, addedTenantIds);
            if (
              parsed.data.billingResponsibility === "individual" &&
              (parsed.data.tenantIds?.length ?? 0) > 0 &&
              data.tenantAllocations === undefined &&
              (billingResponsibilityChanged || addedTenantIds.length > 0)
            ) {
              throw new TRPCError({
                code: "BAD_REQUEST",
                message: "Provide tenant allocations for individual billing.",
              });
            }

            if (parsed.data.billingResponsibility !== "joint" && data.tenantAllocations !== undefined) {
              const tenantIds = new Set(parsed.data.tenantIds ?? []);
              const allocationIds = new Set(data.tenantAllocations.map(({ tenantId }) => tenantId));
              if (
                tenantIds.size !== allocationIds.size ||
                [...allocationIds].some((tenantId) => !tenantIds.has(tenantId))
              ) {
                throw new TRPCError({
                  code: "BAD_REQUEST",
                  message: "Allocations must match the selected residents.",
                });
              }
            }

            const updateData: Prisma.LeaseUncheckedUpdateManyInput = {
              propertyId: parsed.data.propertyId ?? null,
              unitId: parsed.data.unitId ?? null,
              termType: parsed.data.termType ?? null,
              startsOn: parsed.data.startsOn ?? null,
              endsOn: parsed.data.endsOn ?? null,
              monthlyRentCents: parsed.data.monthlyRentCents ?? null,
              rentChargeId: parsed.data.rentChargeId ?? null,
              securityDepositCents: parsed.data.securityDepositCents ?? 0,
              depositTerms: parsed.data.depositTerms ?? [],
              renewalDepositTreatment: parsed.data.renewalDepositTreatment ?? null,
              rentDueDay: parsed.data.rentDueDay ?? 1,
              continueMonthToMonthAfterEnd: parsed.data.continueMonthToMonthAfterEnd ?? false,
              billingResponsibility: parsed.data.billingResponsibility ?? null,
              allowPartialPayments,
              draftStep: parsed.data.draftStep ?? "property",
              revision: { increment: 1 },
            };
            const updated = await tx.lease.updateMany({
              where: {
                id: input.leaseId,
                organizationId,
                status: LeaseStatus.draft,
                archivedAt: null,
                revision: input.expectedRevision,
              },
              data: updateData,
            });
            if (updated.count !== 1)
              throw new TRPCError({ code: "CONFLICT", message: "Lease draft has changed. Reload and try again." });

            if (data.tenantIds !== undefined || data.tenantAllocations !== undefined || billingResponsibilityChanged) {
              await tx.leaseTenant.deleteMany({ where: { organizationId, leaseId: input.leaseId } });
              const tenantIds = data.tenantIds ?? current.tenants.map(({ tenantId }) => tenantId);
              const savedAllocations = billingResponsibilityChanged
                ? []
                : current.tenants.map(({ tenantId, rentShareCents, depositShareCents }) => ({
                    tenantId,
                    rentShareCents: rentShareCents ?? 0,
                    depositShareCents: depositShareCents ?? 0,
                  }));
              const allocations =
                parsed.data.billingResponsibility === "joint" ? [] : (data.tenantAllocations ?? savedAllocations);
              if (tenantIds.length > 0) {
                await tx.leaseTenant.createMany({
                  data: tenantIds.map((tenantId) => {
                    const allocation = allocations.find((item) => item.tenantId === tenantId);
                    return {
                      organizationId,
                      leaseId: input.leaseId,
                      tenantId,
                      rentShareCents: allocation?.rentShareCents ?? null,
                      depositShareCents: allocation?.depositShareCents ?? null,
                    };
                  }),
                });
              }
            }
            return tx.lease.findFirstOrThrow({ where: { id: input.leaseId, organizationId } });
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        );
      } catch (error) {
        if (isLeaseWriteConflict(error)) {
          throw new TRPCError({ code: "CONFLICT", message: "The unit's drafts changed. Select the unit again." });
        }
        throw error;
      }
    }),
  finalizeDraft: permissionProcedure("leases", "create")
    .input(leaseDraftFinalizeInputSchema)
    .mutation(async ({ ctx, input }) => {
      const organizationId = ctx.organization.organizationId;
      await Promise.all([
        requirePermission(ctx.prisma, ctx.user.role, "leases", "edit"),
        requirePermission(ctx.prisma, ctx.user.role, "properties", "view"),
        requirePermission(ctx.prisma, ctx.user.role, "units", "view"),
        requirePermission(ctx.prisma, ctx.user.role, "tenants", "view"),
        requirePermission(ctx.prisma, ctx.user.role, "invoices", "create"),
      ]);

      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          return await ctx.prisma.$transaction(
            async (tx) => {
              const lease = await tx.lease.findFirst({
                where: { id: input.leaseId, organizationId },
                include: { tenants: true },
              });
              if (!lease || lease.archivedAt) {
                throw new TRPCError({ code: "NOT_FOUND", message: "Lease draft not found." });
              }
              if (lease.renewedFromId) await requirePermission(tx, ctx.user.role, "leases", "view");
              if (lease.status !== LeaseStatus.draft) {
                if (await isLeaseFinalizationRetry(tx, lease, input.expectedRevision)) {
                  const invoiceSummary = await getLeaseRentInvoiceSummary(tx, organizationId, lease.id, 1);
                  return { ...lease, invoiceSummary };
                }
                throw new TRPCError({ code: "CONFLICT", message: "This lease is already finalized." });
              }
              if (lease.revision !== input.expectedRevision) {
                throw new TRPCError({ code: "CONFLICT", message: "Lease draft has changed. Reload and try again." });
              }

              const validation = parseLeaseDraftForFinalization(lease);
              if (!validation.success) {
                const issue = validation.error.issues[0];
                const field = issue?.path[0];
                const section =
                  field === "propertyId" || field === "unitId"
                    ? "Property and unit"
                    : field === "startsOn" || field === "endsOn" || field === "termType" || field === "rentDueDay"
                      ? "Lease terms"
                      : "Residents and billing";
                throw new TRPCError({
                  code: "BAD_REQUEST",
                  message: `${section}: ${issue?.message ?? "Complete the lease before creating it."}`,
                });
              }
              const completeLease = validation.data;
              const rentChargeId = lease.rentChargeId;
              const organization = await tx.organization.findUniqueOrThrow({
                where: { id: organizationId },
                select: { timeZone: true, currencyCode: true, rentScheduleMonths: true },
              });
              const today = getCalendarDate(new Date(), organization.timeZone);
              const status =
                completeLease.startsOn.toISOString().slice(0, 10) > today ? LeaseStatus.scheduled : LeaseStatus.active;
              await requireLeaseLocation(tx, organizationId, {
                propertyId: completeLease.propertyId,
                unitId: completeLease.unitId,
                updatesOccupancy: status === LeaseStatus.active,
              });
              await requireLeaseResidents(tx, organizationId, completeLease.tenantIds);

              const sourceLease = lease.renewedFromId
                ? await tx.lease.findFirst({ where: { id: lease.renewedFromId, organizationId } })
                : null;
              let renewalReason: string | null = null;
              if (lease.renewedFromId) {
                if (!sourceLease)
                  throw new TRPCError({ code: "CONFLICT", message: "The source lease is unavailable." });
                const location = requireRenewableSource(sourceLease, completeLease.startsOn, today);
                if (location.propertyId !== completeLease.propertyId || location.unitId !== completeLease.unitId) {
                  throw new TRPCError({
                    code: "CONFLICT",
                    message: "A renewal must use the source lease's property and unit.",
                  });
                }
                const sourceGuidance = getRenewalDateGuidance({
                  status: sourceLease.status,
                  termType: sourceLease.termType,
                  endsOn: sourceLease.endsOn,
                  startsOn: completeLease.startsOn.toISOString().slice(0, 10),
                  today,
                });
                if (sourceLease.status === LeaseStatus.notice && !input.confirmResidentsStaying) {
                  throw new TRPCError({
                    code: "BAD_REQUEST",
                    message: "Confirm the residents are staying under a new lease.",
                  });
                }
                if (sourceLease.status === LeaseStatus.ended && !input.confirmAgreedStartDate) {
                  throw new TRPCError({
                    code: "BAD_REQUEST",
                    message: "Confirm the agreed start date for the renewal.",
                  });
                }
                if (sourceGuidance.backdated && !input.confirmBackdatedCharges) {
                  throw new TRPCError({
                    code: "BAD_REQUEST",
                    message: "Confirm the backdated charges before finalizing the renewal.",
                  });
                }
                const started = await getRenewalStart(tx, organizationId, sourceLease.id, lease.id);
                renewalReason = typeof started?.reason === "string" ? started.reason : (input.renewalReason ?? null);
                if (!renewalReason)
                  throw new TRPCError({ code: "BAD_REQUEST", message: "Enter a reason for the renewal." });
              }

              const range = [
                organizationId,
                completeLease.unitId,
                completeLease.startsOn,
                completeLease.endsOn,
                lease.id,
                completeLease.continueMonthToMonthAfterEnd,
              ] as const;
              const overlap = sourceLease
                ? await hasRenewalOverlap(tx, ...range)
                : await tx.lease.findFirst({ where: leaseOverlapWhere(...range), select: { id: true } });
              if (overlap) {
                throw new TRPCError({ code: "CONFLICT", message: "This unit has a lease with overlapping dates." });
              }
              if (sourceLease) {
                const otherDraft = await tx.lease.findFirst({
                  where: {
                    organizationId,
                    unitId: completeLease.unitId,
                    id: { not: lease.id },
                    status: LeaseStatus.draft,
                    archivedAt: null,
                  },
                  select: { id: true },
                });
                if (otherDraft) {
                  throw new TRPCError({
                    code: "CONFLICT",
                    message: "Resume or discard the unit’s unfinished lease first.",
                  });
                }
              }

              const isCarryOverDeposit = Boolean(sourceLease && lease.renewalDepositTreatment === "carry_over");
              let depositCharges: ReturnType<typeof planLeaseDeposits> = [];
              if (!isCarryOverDeposit) {
                const depositTerms = leaseDepositTermsSchema.safeParse(lease.depositTerms ?? []);
                if (!depositTerms.success) {
                  throw new TRPCError({
                    code: "BAD_REQUEST",
                    message: "Lease terms: Check the security deposit details.",
                  });
                }
                try {
                  depositCharges = planLeaseDeposits({ ...completeLease, depositTerms: depositTerms.data }, today);
                } catch (error) {
                  throw new TRPCError({
                    code: "BAD_REQUEST",
                    message:
                      error instanceof Error ? `Lease terms: ${error.message}` : "Check the security deposit details.",
                  });
                }
              }
              if (depositCharges.some(({ payment }) => payment)) {
                await requirePermission(tx, ctx.user.role, "invoices", "edit");
              }
              if (sourceLease && depositCharges.length > 0 && !input.confirmRenewalDeposit) {
                throw new TRPCError({
                  code: "BAD_REQUEST",
                  message: "Confirm the new deposit charge before finalizing the renewal.",
                });
              }
              const sourceDepositInvoiceIds = sourceLease
                ? (
                    await tx.invoice.findMany({
                      where: {
                        organizationId,
                        leaseId: sourceLease.id,
                        isSecurityDeposit: true,
                        status: { not: "void" },
                      },
                      select: { id: true },
                      orderBy: { id: "asc" },
                    })
                  ).map(({ id }) => id)
                : [];
              const effectiveDepositTreatment: "carry_over" | "new_charge" | null = sourceLease
                ? isCarryOverDeposit
                  ? "carry_over"
                  : (lease.renewalDepositTreatment ?? (depositCharges.length > 0 ? "new_charge" : null))
                : null;
              const renewalDepositMetadata = sourceLease
                ? {
                    depositTreatment: effectiveDepositTreatment,
                    carriedDepositCents: isCarryOverDeposit ? lease.securityDepositCents : 0,
                    sourceDepositInvoiceIds,
                  }
                : null;
              const currencyCode =
                lease.currencyCode ?? sourceLease?.currencyCode ?? organization.currencyCode ?? "USD";
              const rentCharges = planCompleteLeaseRentCharges({
                monthlyRentCents: completeLease.monthlyRentCents,
                rentDueDay: completeLease.rentDueDay,
                startsOn: completeLease.startsOn,
                endsOn: completeLease.endsOn,
                rentScheduleMonths: organization.rentScheduleMonths ?? 12,
                billingResponsibility: completeLease.billingResponsibility,
                tenantIds: completeLease.tenantIds,
                tenantAllocations: completeLease.tenantAllocations.map(({ tenantId, rentShareCents }) => ({
                  tenantId,
                  rentShareCents,
                })),
              });
              if (sourceLease) {
                await requireUnbilledRenewalPeriods(tx, organizationId, completeLease.unitId, lease.id, rentCharges);
              }
              const invoiceSummary = await writeLeaseRentSchedule(tx, {
                organizationId,
                leaseId: lease.id,
                propertyId: completeLease.propertyId,
                currencyCode,
                rentChargeId,
                today,
                charges: rentCharges,
              });
              await writeLeaseDepositSchedule(
                tx,
                {
                  organizationId,
                  leaseId: lease.id,
                  propertyId: completeLease.propertyId,
                  currencyCode,
                  today,
                  billingRevision: 1,
                  charges: depositCharges,
                },
                ctx.user,
              );
              const updated = await tx.lease.updateMany({
                where: {
                  id: lease.id,
                  organizationId,
                  status: LeaseStatus.draft,
                  archivedAt: null,
                  revision: input.expectedRevision,
                },
                data: {
                  status,
                  revision: { increment: 1 },
                  rentGeneratedThrough: getGeneratedRentThrough(rentCharges),
                  currencyCode: sourceLease ? currencyCode : undefined,
                  rentChargeId: rentChargeId ?? undefined,
                  depositTerms: [],
                  renewalDepositTreatment: sourceLease ? effectiveDepositTreatment : undefined,
                },
              });
              if (updated.count !== 1) {
                throw new TRPCError({ code: "CONFLICT", message: "Lease draft has changed. Reload and try again." });
              }
              if (status === LeaseStatus.active) {
                const predecessor = await tx.lease.findFirst({
                  where: {
                    organizationId,
                    unitId: completeLease.unitId,
                    id: { not: lease.id },
                    status: { in: [LeaseStatus.active, LeaseStatus.notice] },
                    endsOn: { lt: completeLease.startsOn },
                  },
                  select: { id: true, status: true, propertyId: true },
                });
                if (predecessor) {
                  if (!predecessor.propertyId) throw new Error(`Lease ${predecessor.id} has no property.`);
                  const ended = await tx.lease.updateMany({
                    where: { id: predecessor.id, organizationId, status: predecessor.status },
                    data: { status: LeaseStatus.ended },
                  });
                  if (ended.count !== 1)
                    throw new TRPCError({
                      code: "CONFLICT",
                      message: "The previous lease changed. Please try again.",
                    });
                  const released = await tx.property.updateMany({
                    where: { id: predecessor.propertyId, organizationId, occupiedUnits: { gt: 0 } },
                    data: { occupiedUnits: { decrement: 1 } },
                  });
                  if (released.count !== 1) throw new Error(`Lease ${predecessor.id} occupancy is inconsistent.`);
                }
                await tx.property.update({
                  where: { id: completeLease.propertyId },
                  data: { occupiedUnits: { increment: 1 } },
                });
              } else {
                await recordOutboxEvent(tx, {
                  organizationId,
                  eventType: outboxEventTypes.leaseActivation,
                  schemaVersion: 1,
                  payload: {
                    organizationId,
                    leaseId: lease.id,
                    activateAt: getStartOfCalendarDate(
                      completeLease.startsOn.toISOString().slice(0, 10),
                      organization.timeZone,
                    ).toISOString(),
                  },
                  idempotencyKey: `lease:${lease.id}:activate`,
                });
              }
              const renewalTerms = sourceLease
                ? {
                    startsOn: completeLease.startsOn.toISOString().slice(0, 10),
                    endsOn: completeLease.endsOn?.toISOString().slice(0, 10) ?? null,
                    reason: renewalReason,
                  }
                : null;
              if (sourceLease) {
                await recordLeaseActivity(tx, sourceLease, ctx.user, "lease.renewal_finalized", {
                  ...renewalTerms,
                  ...(renewalDepositMetadata ?? {}),
                  renewalId: lease.id,
                });
              }
              await recordActivityEvent(tx, {
                organizationId,
                subjectType: ActivitySubjectType.lease,
                subjectId: lease.id,
                subjectLabel: `Lease #${lease.id}`,
                propertyId: completeLease.propertyId,
                action: leaseFinalizedAction,
                metadata: {
                  ...invoiceSummary,
                  billingRevision: 1,
                  expectedRevision: input.expectedRevision,
                  ...(sourceLease
                    ? { ...renewalTerms, renewedFromId: sourceLease.id, ...(renewalDepositMetadata ?? {}) }
                    : {}),
                },
              });
              if (status === LeaseStatus.active) {
                await recordActivityEvent(tx, {
                  organizationId,
                  subjectType: ActivitySubjectType.lease,
                  subjectId: lease.id,
                  subjectLabel: `Lease #${lease.id}`,
                  propertyId: completeLease.propertyId,
                  action: "lease.activated",
                  metadata: {
                    previousStatus: LeaseStatus.draft,
                    nextStatus: LeaseStatus.active,
                    startsOn: completeLease.startsOn.toISOString().slice(0, 10),
                  },
                });
              }
              const finalized = await tx.lease.findFirstOrThrow({ where: { id: lease.id, organizationId } });
              await syncLeaseReminders(tx, { organizationId, leaseId: lease.id });
              return { ...finalized, invoiceSummary };
            },
            { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
          );
        } catch (error) {
          if (
            isLeaseWriteConflict(error) ||
            (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")
          ) {
            if (attempt < 2) continue;
            throw new TRPCError({ code: "CONFLICT", message: "The lease changed. Please try again." });
          }
          throw error;
        }
      }
      throw new TRPCError({ code: "CONFLICT", message: "The lease changed. Please try again." });
    }),
  /** Queues another activation attempt for a due scheduled lease. */
  retryActivation: permissionProcedure("leases", "edit")
    .input(leaseByIdInputSchema)
    .mutation(async ({ ctx, input }) => {
      const organizationId = ctx.organization.organizationId;
      return ctx.prisma.$transaction(async (tx) => {
        const lease = await tx.lease.findFirst({
          where: { id: input.id, organizationId },
          include: { organization: { select: { timeZone: true } } },
        });
        if (!lease) throw new TRPCError({ code: "NOT_FOUND", message: "Lease not found." });
        if (lease.status !== LeaseStatus.scheduled || !lease.startsOn) {
          throw new TRPCError({ code: "CONFLICT", message: "Only scheduled leases can retry activation." });
        }
        if (lease.startsOn.toISOString().slice(0, 10) > getCalendarDate(new Date(), lease.organization.timeZone)) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "This lease's start date has not arrived." });
        }
        const retryMinute = Math.floor(Date.now() / 60_000);
        const event = await recordOutboxEvent(tx, {
          organizationId,
          eventType: outboxEventTypes.leaseActivation,
          schemaVersion: 1,
          payload: { organizationId, leaseId: lease.id, activateAt: new Date(retryMinute * 60_000).toISOString() },
          idempotencyKey: `lease:${lease.id}:activate:retry:${retryMinute}`,
        });
        return { id: event.id, status: event.status };
      });
    }),
  retryExpiration: permissionProcedure("leases", "edit")
    .input(leaseByIdInputSchema)
    .mutation(async ({ ctx, input }) => {
      const organizationId = ctx.organization.organizationId;
      return ctx.prisma.$transaction(async (tx) => {
        const lease = await tx.lease.findFirst({
          where: { id: input.id, organizationId },
          include: { organization: { select: { timeZone: true } } },
        });
        if (!lease) throw new TRPCError({ code: "NOT_FOUND", message: "Lease not found." });
        if (
          (lease.status !== LeaseStatus.active && lease.status !== LeaseStatus.notice) ||
          lease.termType !== "fixed" ||
          lease.continueMonthToMonthAfterEnd ||
          !lease.endsOn
        ) {
          throw new TRPCError({ code: "CONFLICT", message: "Only active fixed-term leases can retry expiration." });
        }
        if (lease.endsOn.toISOString().slice(0, 10) >= getCalendarDate(new Date(), lease.organization.timeZone)) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "This lease's end date has not passed." });
        }
        const retryMinute = Math.floor(Date.now() / 60_000);
        const event = await recordOutboxEvent(tx, {
          organizationId,
          eventType: outboxEventTypes.leaseExpiration,
          schemaVersion: 1,
          payload: { organizationId, leaseId: lease.id },
          idempotencyKey: `lease:${lease.id}:expire:retry:${retryMinute}`,
        });
        return { id: event.id, status: event.status };
      });
    }),
  retryRentGeneration: permissionProcedure("leases", "edit")
    .input(leaseByIdInputSchema)
    .mutation(async ({ ctx, input }) => {
      await requirePermission(ctx.prisma, ctx.user.role, "invoices", "create");
      const organizationId = ctx.organization.organizationId;
      return ctx.prisma.$transaction(async (tx) => {
        const lease = await tx.lease.findFirst({ where: { id: input.id, organizationId } });
        if (!lease) throw new TRPCError({ code: "NOT_FOUND", message: "Lease not found." });
        if (
          !lease.rentGenerationFailure ||
          lease.status === LeaseStatus.draft ||
          lease.status === LeaseStatus.ended ||
          !(
            (lease.termType === "month_to_month" && !lease.endsOn) ||
            (lease.termType === "fixed" && lease.continueMonthToMonthAfterEnd)
          )
        ) {
          throw new TRPCError({ code: "CONFLICT", message: "This lease has no rent generation failure to retry." });
        }
        const retryMinute = Math.floor(Date.now() / 60_000);
        const event = await recordOutboxEvent(tx, {
          organizationId,
          eventType: outboxEventTypes.leaseRentExtension,
          schemaVersion: 1,
          payload: { organizationId, leaseId: lease.id },
          idempotencyKey: `lease:${lease.id}:rent:retry:${retryMinute}`,
        });
        if (event.status === "failed") {
          throw new TRPCError({
            code: "CONFLICT",
            message: "This rent generation retry failed. Ask an administrator to replay the failed event.",
          });
        }
        await recordActivityEvent(
          tx,
          {
            organizationId,
            subjectType: ActivitySubjectType.lease,
            subjectId: lease.id,
            subjectLabel: `Lease #${lease.id}`,
            propertyId: lease.propertyId,
            action: "lease.rent_generation_retry_requested",
            metadata: { outboxEventId: event.id },
          },
          ctx.user,
        );
        return { id: event.id, status: event.status };
      });
    }),
  /** Archives a lease without changing its contractual status. */
  archive: permissionProcedure("leases", "archive")
    .input(leaseByIdInputSchema)
    .mutation(async ({ ctx, input }) => {
      const run = async (tx: Prisma.TransactionClient) => {
        const archived = await tx.lease.update({
          where: { id: input.id, organizationId: ctx.organization.organizationId },
          data: { archivedAt: new Date() },
          select: { id: true, archivedAt: true },
        });
        await syncLeaseReminders(tx, { organizationId: ctx.organization.organizationId, leaseId: input.id });
        return archived;
      };
      return typeof ctx.prisma.$transaction === "function"
        ? ctx.prisma.$transaction(run)
        : run(ctx.prisma as unknown as Prisma.TransactionClient);
    }),
  /** Restores an archived lease to the default lease directory. */
  reactivate: permissionProcedure("leases", "archive")
    .input(leaseByIdInputSchema)
    .mutation(async ({ ctx, input }) => {
      const run = async (tx: Prisma.TransactionClient) => {
        const reactivated = await tx.lease.update({
          where: { id: input.id, organizationId: ctx.organization.organizationId },
          data: { archivedAt: null },
          select: { id: true, archivedAt: true },
        });
        await syncLeaseReminders(tx, { organizationId: ctx.organization.organizationId, leaseId: input.id });
        return reactivated;
      };
      return typeof ctx.prisma.$transaction === "function"
        ? ctx.prisma.$transaction(run)
        : run(ctx.prisma as unknown as Prisma.TransactionClient);
    }),
  /** Permanently deletes a draft lease without invoices. */
  /** Permanently deletes a draft lease without invoices. */
  delete: permissionProcedure("leases", "delete")
    .input(leaseByIdInputSchema)
    .mutation(async ({ ctx, input }) => {
      try {
        return await ctx.prisma.$transaction(
          async (tx) => {
            const lease = await tx.lease.findFirstOrThrow({
              where: { id: input.id, organizationId: ctx.organization.organizationId },
              include: { _count: { select: { invoices: true } } },
            });
            if (lease.status !== LeaseStatus.draft || lease._count.invoices > 0) {
              throw new TRPCError({
                code: "CONFLICT",
                message: "Only draft leases without invoices can be deleted. Archive the lease instead.",
              });
            }
            return tx.lease.delete({
              where: { id: input.id, organizationId: ctx.organization.organizationId },
              select: { id: true },
            });
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        );
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") {
          throw new TRPCError({ code: "CONFLICT", message: "The lease changed. Please try again." });
        }
        throw error;
      }
    }),
  /** Creates a new lease with tenants and a rent schedule when complete. */
  create: permissionProcedure("leases", "create")
    .input(createLeaseInputSchema)
    .mutation(async ({ ctx, input }) => {
      if (
        input.status === LeaseStatus.scheduled ||
        (input.status !== LeaseStatus.draft &&
          isFutureLeaseStart(input.startsOn, ctx.organization.organization.timeZone))
      ) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Future leases must be completed through the lease draft wizard.",
        });
      }
      await Promise.all([
        requirePermission(ctx.prisma, ctx.user.role, "properties", "view"),
        requirePermission(ctx.prisma, ctx.user.role, "units", "view"),
        requirePermission(ctx.prisma, ctx.user.role, "tenants", "view"),
        ...(input.status === LeaseStatus.draft
          ? []
          : [requirePermission(ctx.prisma, ctx.user.role, "invoices", "create")]),
      ]);
      const { propertyId, unitId, tenantIds, tenantAllocations, rentChargeId, ...leaseData } = input;
      const allocationsByTenantId = new Map(tenantAllocations.map((allocation) => [allocation.tenantId, allocation]));
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          return await ctx.prisma.$transaction(
            async (tx) => {
              const organizationId = ctx.organization.organizationId;
              const updatesOccupancy =
                leaseData.status === LeaseStatus.active || leaseData.status === LeaseStatus.notice;
              const property = await requireLeaseLocation(tx, organizationId, {
                propertyId,
                unitId,
                updatesOccupancy,
              });
              await requireLeaseResidents(tx, organizationId, tenantIds);
              if (rentChargeId != null) {
                await tx.invoiceCharge.findFirstOrThrow({
                  where: { id: rentChargeId, organizationId: ctx.organization.organizationId },
                });
              }
              if (leaseData.status !== LeaseStatus.draft) {
                const existingLease = await tx.lease.findFirst({
                  where: leaseOverlapWhere(
                    ctx.organization.organizationId,
                    unitId,
                    leaseData.startsOn,
                    leaseData.endsOn,
                    undefined,
                    leaseData.continueMonthToMonthAfterEnd,
                  ),
                  select: { id: true },
                });
                if (existingLease) {
                  throw new TRPCError({
                    code: "CONFLICT",
                    message: "This unit has a lease with overlapping dates.",
                  });
                }
              }

              const rentCharges =
                leaseData.status === LeaseStatus.draft
                  ? null
                  : planCompleteLeaseRentCharges({
                      monthlyRentCents: leaseData.monthlyRentCents,
                      rentDueDay: leaseData.rentDueDay,
                      startsOn: leaseData.startsOn,
                      endsOn: leaseData.endsOn,
                      rentScheduleMonths: ctx.organization.organization.rentScheduleMonths ?? 12,
                      billingResponsibility: leaseData.billingResponsibility,
                      tenantIds,
                      tenantAllocations: tenantAllocations.map(({ tenantId, rentShareCents }) => ({
                        tenantId,
                        rentShareCents,
                      })),
                    });

              if (rentChargeId !== undefined && rentChargeId !== null) {
                await tx.invoiceCharge.findFirstOrThrow({
                  where: { id: rentChargeId, organizationId: ctx.organization.organizationId },
                });
              }
              if (rentChargeId === undefined && rentCharges) {
                await tx.invoiceCharge.findFirstOrThrow({
                  where: { organizationId: ctx.organization.organizationId, isDefault: true },
                });
              }

              const createdLease = await tx.lease.create({
                data: {
                  organizationId: ctx.organization.organizationId,
                  propertyId,
                  unitId,
                  ...leaseData,
                  rentGeneratedThrough: getGeneratedRentThrough(rentCharges),
                  allowPartialPayments:
                    ctx.organization.organization.allowPartialPayments && leaseData.allowPartialPayments,
                  rentChargeId:
                    rentChargeId ??
                    (rentCharges
                      ? (
                          await tx.invoiceCharge.findFirstOrThrow({
                            where: { organizationId: ctx.organization.organizationId, isDefault: true },
                          })
                        ).id
                      : null),
                  tenants: {
                    create: tenantIds.map((tenantId) => {
                      const allocation = allocationsByTenantId.get(tenantId);

                      return {
                        tenantId,
                        rentShareCents: allocation?.rentShareCents,
                        depositShareCents: allocation?.depositShareCents,
                      };
                    }),
                  },
                },
                include: {
                  tenants: { include: { tenant: true } },
                },
              });

              if (createdLease.startsOn === null || createdLease.monthlyRentCents === null) {
                throw new TRPCError({
                  code: "INTERNAL_SERVER_ERROR",
                  message: "A complete lease must include a start date and monthly rent.",
                });
              }

              if (updatesOccupancy) {
                await tx.property.update({
                  where: { id: propertyId },
                  data: { occupiedUnits: property.occupiedUnits + 1 },
                });
              }

              let invoiceSummary = null;
              if (rentCharges) {
                invoiceSummary = await writeLeaseRentSchedule(tx, {
                  organizationId: ctx.organization.organizationId,
                  leaseId: createdLease.id,
                  propertyId,
                  currencyCode: createdLease.currencyCode ?? ctx.organization.organization.currencyCode ?? "USD",
                  rentChargeId:
                    rentChargeId ??
                    (
                      await tx.invoiceCharge.findFirstOrThrow({
                        where: { organizationId: ctx.organization.organizationId, isDefault: true },
                      })
                    ).id,
                  today: getCalendarDate(new Date(), ctx.organization.organization.timeZone),
                  charges: rentCharges,
                });
                await recordActivityEvent(tx, {
                  organizationId: ctx.organization.organizationId,
                  subjectType: ActivitySubjectType.lease,
                  subjectId: createdLease.id,
                  subjectLabel: `Lease #${createdLease.id}`,
                  propertyId,
                  action: "lease.created",
                  metadata: { ...invoiceSummary, billingRevision: 1 },
                });
              }

              if (updatesOccupancy) {
                await recordActivityEvent(tx, {
                  organizationId: ctx.organization.organizationId,
                  subjectType: ActivitySubjectType.lease,
                  subjectId: createdLease.id,
                  subjectLabel: `Lease #${createdLease.id}`,
                  propertyId,
                  action: "lease.activated",
                  metadata: {
                    nextStatus: leaseData.status,
                    startsOn: createdLease.startsOn.toISOString().slice(0, 10),
                  },
                });
              }

              return { ...createdLease, invoiceSummary };
            },
            { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
          );
        } catch (error) {
          if (!isLeaseWriteConflict(error)) {
            throw error;
          }

          if (attempt < 2) {
            await new Promise((resolve) => setTimeout(resolve, 50 * 2 ** attempt));
          }
        }
      }

      throw new TRPCError({
        code: "CONFLICT",
        message: "The lease could not be created because related data changed. Please try again.",
      });
    }),
});
