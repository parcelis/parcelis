import { isLeaseWriteConflict, requireLeaseLocation, requireLeaseResidents } from "../leases/lease-eligibility";
import { Prisma } from "@parcelis/db";
import {
  leaseByIdInputSchema,
  leaseEditInputSchema,
  leaseRenewInputSchema,
  leaseTerminateInputSchema,
  type PermissionAction,
} from "@parcelis/schemas";
import { TRPCError } from "@trpc/server";
import { hasRecordedLeaseEnd, recordLeaseActivity } from "../leases/lease-activity";
import { recordLeaseEndDate } from "../leases/lease-end-date";
import { leaseOverlapWhere, leaseRosterWhere } from "../leases/lease-amendments";
import { resolveLeasePartialPayments } from "../leases/partial-payments";
import { getRolePermissions, requirePermission } from "../modules/permissions";
import { organizationProcedure, router } from "./trpc";

const permitted = (action: PermissionAction) =>
  organizationProcedure.use(async ({ ctx, next }) => {
    await requirePermission(ctx.prisma, ctx.user.role, "leases", "view");
    await requirePermission(ctx.prisma, ctx.user.role, "leases", action);
    return next();
  });

async function getLease(tx: Prisma.TransactionClient, organizationId: number, id: number, revision?: number) {
  const lease = await tx.lease.findFirst({
    where: { id, organizationId },
    include: { tenants: true, renewal: { select: { id: true, leaseDraftKey: true, status: true, archivedAt: true } } },
  });
  if (!lease) throw new TRPCError({ code: "NOT_FOUND", message: "Lease not found." });
  if (revision !== undefined && lease.revision !== revision) {
    throw new TRPCError({ code: "CONFLICT", message: "This lease changed. Close the dialog, reload, and try again." });
  }
  return lease;
}

function editable(lease: { status: string; archivedAt: Date | null }) {
  if (lease.archivedAt || lease.status === "ended" || lease.status === "draft") {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Use Resume draft for drafts. Ended or archived leases cannot be edited.",
    });
  }
}

export const leaseOperationsRouter = router({
  details: permitted("view")
    .input(leaseByIdInputSchema)
    .query(async ({ ctx, input }) => {
      const [lease, permissions] = await Promise.all([
        getLease(ctx.prisma, ctx.organization.organizationId, input.id),
        getRolePermissions(ctx.prisma, ctx.user.role),
      ]);
      return {
        ...lease,
        organizationAllowsPartialPayments: ctx.organization.organization.allowPartialPayments,
        tenants: permissions.tenants.view ? lease.tenants : [],
      };
    }),

  edit: permitted("edit")
    .input(leaseEditInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.prisma.$transaction(
        async (tx) => {
          const lease = await getLease(tx, ctx.organization.organizationId, input.id, input.expectedRevision);
          editable(lease);
          const allowPartialPayments = resolveLeasePartialPayments(
            ctx.organization.organization.allowPartialPayments,
            lease.allowPartialPayments,
            input.allowPartialPayments,
          );
          if (input.endsOn?.getTime() !== lease.endsOn?.getTime()) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "Use Renew Lease or Terminate to change contract dates and reconcile billing.",
            });
          }
          if (
            input.continueMonthToMonthAfterEnd &&
            (lease.termType !== "fixed" || lease.renewal || (await hasRecordedLeaseEnd(tx, lease)))
          ) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "Only a fixed lease without a termination notice or linked renewal can continue month to month.",
            });
          }
          if (input.continueMonthToMonthAfterEnd && !lease.continueMonthToMonthAfterEnd && lease.unitId !== null) {
            const successor = await tx.lease.findFirst({
              where: leaseOverlapWhere(
                lease.organizationId,
                lease.unitId,
                lease.startsOn ?? lease.endsOn ?? new Date(0),
                lease.endsOn,
                lease.id,
                true,
              ),
              select: { id: true },
            });
            if (successor)
              throw new TRPCError({
                code: "CONFLICT",
                message: "Month-to-month continuation would overlap another lease for this unit.",
              });
          }
          if (!input.continueMonthToMonthAfterEnd && lease.continueMonthToMonthAfterEnd && lease.endsOn) {
            const openFutureInvoice = await tx.invoice.findFirst({
              where: {
                organizationId: lease.organizationId,
                leaseId: lease.id,
                status: { not: "void" },
                periodStartsOn: { gt: lease.endsOn },
              },
              select: { id: true },
            });
            if (openFutureInvoice) {
              throw new TRPCError({
                code: "CONFLICT",
                message:
                  "Void or reconcile rent invoices dated after the lease end before turning off month-to-month continuation.",
              });
            }
          }
          await tx.lease.update({
            where: { id: lease.id },
            data: {
              allowPartialPayments,
              continueMonthToMonthAfterEnd: input.continueMonthToMonthAfterEnd,
              revision: { increment: 1 },
            },
          });
          await recordLeaseActivity(tx, lease, ctx.user, "lease.updated", {
            previousAllowPartialPayments: lease.allowPartialPayments,
            allowPartialPayments,
            previousContinueMonthToMonthAfterEnd: lease.continueMonthToMonthAfterEnd,
            continueMonthToMonthAfterEnd: input.continueMonthToMonthAfterEnd,
          });
          return { id: lease.id };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      ),
    ),

  renew: permitted("create")
    .input(leaseRenewInputSchema)
    .mutation(({ ctx, input }) => {
      const renewal = ctx.prisma.$transaction(
        async (tx) => {
          await requirePermission(tx, ctx.user.role, "leases", "edit");
          const organizationId = ctx.organization.organizationId;
          const lease = await getLease(tx, organizationId, input.id, input.expectedRevision);
          if (lease.renewal) {
            if (lease.renewal.archivedAt) {
              throw new TRPCError({
                code: "BAD_REQUEST",
                message: "Unarchive the linked renewal from its lease details before continuing.",
              });
            }
            return lease.renewal;
          }
          if (
            lease.archivedAt ||
            lease.status === "draft" ||
            lease.termType !== "fixed" ||
            !lease.endsOn ||
            lease.continueMonthToMonthAfterEnd
          ) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "Renew a fixed lease with an end date. End any month-to-month continuation first.",
            });
          }
          if (input.startsOn <= lease.endsOn)
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "The renewal must start after the existing lease ends.",
            });
          if (lease.unitId === null || lease.propertyId === null) {
            throw new TRPCError({ code: "BAD_REQUEST", message: "A renewal requires a property and unit." });
          }
          await requireLeaseLocation(tx, organizationId, {
            unitId: lease.unitId,
            propertyId: lease.propertyId,
          });
          const unitDraft = await tx.lease.findFirst({
            where: { organizationId, unitId: lease.unitId, status: "draft", archivedAt: null },
            select: { id: true },
          });
          if (unitDraft) {
            throw new TRPCError({
              code: "CONFLICT",
              message:
                "This unit already has an unfinished lease. Resume, archive, or delete that draft before creating a renewal.",
            });
          }
          const residents = await tx.leaseTenant.findMany({
            where: {
              organizationId,
              leaseId: lease.id,
              tenant: { archivedAt: null },
              ...leaseRosterWhere(input.startsOn.toISOString().slice(0, 10)),
            },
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
              renewedFromId: lease.id,
              propertyId: lease.propertyId,
              unitId: lease.unitId,
              monthlyRentCents: lease.monthlyRentCents,
              rentChargeId: lease.rentChargeId,
              securityDepositCents: lease.securityDepositCents,
              billingResponsibility: lease.billingResponsibility,
              allowPartialPayments: ctx.organization.organization.allowPartialPayments && lease.allowPartialPayments,
              rentDueDay: lease.rentDueDay,
              termType: lease.termType,
              startsOn: input.startsOn,
              draftStep: "terms",
              tenants: { create: residents },
            },
            select: { id: true, leaseDraftKey: true, status: true },
          });
          await tx.lease.update({ where: { id: lease.id }, data: { revision: { increment: 1 } } });
          await recordLeaseActivity(tx, lease, ctx.user, "lease.renewal_started", { renewalId: renewal.id });
          await recordLeaseActivity(tx, { ...lease, id: renewal.id }, ctx.user, "lease.created", {
            renewedFromId: lease.id,
          });
          return renewal;
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
      return renewal.catch((error: unknown) => {
        if (isLeaseWriteConflict(error)) {
          throw new TRPCError({ code: "CONFLICT", message: "The lease or its selections changed. Please try again." });
        }
        throw error;
      });
    }),

  terminate: permitted("edit")
    .input(leaseTerminateInputSchema)
    .mutation(({ ctx, input }) => recordLeaseEndDate(ctx.prisma, ctx.organization.organizationId, ctx.user, input)),
});
