import { Prisma } from "@parcelis/db";
import { getCalendarDate, syncLeaseReminders } from "@parcelis/jobs";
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
import { leaseOverlapWhere } from "../leases/lease-amendments";
import { createRenewalDraft, getLeaseRenewalEligibility } from "../leases/lease-renewals";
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
        renewalEligibility: await getLeaseRenewalEligibility(ctx.prisma, ctx.organization.organizationId, lease),
        today: getCalendarDate(new Date(), ctx.organization.organization.timeZone),
        hasRecordedEnd: await hasRecordedLeaseEnd(ctx.prisma, lease),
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
          await syncLeaseReminders(tx, { organizationId: lease.organizationId, leaseId: lease.id });
          return { id: lease.id };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      ),
    ),

  renew: permitted("create")
    .input(leaseRenewInputSchema)
    .mutation(async ({ ctx, input }) => {
      await requirePermission(ctx.prisma, ctx.user.role, "leases", "edit");
      return createRenewalDraft(
        ctx.prisma,
        ctx.organization.organizationId,
        ctx.user,
        ctx.organization.organization.allowPartialPayments,
        getCalendarDate(new Date(), ctx.organization.organization.timeZone),
        input,
      );
    }),

  terminate: permitted("edit")
    .input(leaseTerminateInputSchema)
    .mutation(({ ctx, input }) => recordLeaseEndDate(ctx.prisma, ctx.organization.organizationId, ctx.user, input)),
});
