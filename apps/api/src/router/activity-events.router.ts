import { activityEventListInputSchema } from "@parcelis/schemas";
import { ActivitySubjectType } from "@parcelis/db";
import { getRolePermissions, requirePermission } from "../modules/permissions";
import { organizationProcedure as publicProcedure, router } from "./trpc";
import { redactLeaseEventInvoices } from "../leases/lease-activity";

export const activityEventsRouter = router({
  /** Lists immutable activity events globally or for one subject. */
  list: publicProcedure.input(activityEventListInputSchema).query(async ({ ctx, input }) => {
    if (input.subjectType === ActivitySubjectType.lease) {
      await requirePermission(ctx.prisma, ctx.user.role, "leases", "view");
    }
    const permissions = await getRolePermissions(ctx.prisma, ctx.user.role);
    const canViewProperties = permissions.properties.view;
    const canViewInvoices = permissions.invoices.view;
    const canViewMaintenance = permissions.maintenance.view;
    if (input.subjectType === ActivitySubjectType.property && !canViewProperties) return [];
    if (input.subjectType === ActivitySubjectType.invoice && !canViewInvoices) return [];
    if (input.subjectType === ActivitySubjectType.maintenance_ticket && !canViewMaintenance) return [];
    const excludedSubjectTypes: ActivitySubjectType[] = [ActivitySubjectType.lease];
    if (!canViewProperties) excludedSubjectTypes.push(ActivitySubjectType.property);
    if (!canViewInvoices) excludedSubjectTypes.push(ActivitySubjectType.invoice);
    if (!canViewMaintenance) excludedSubjectTypes.push(ActivitySubjectType.maintenance_ticket);
    const events = await ctx.prisma.activityEvent.findMany({
      where: {
        organizationId: ctx.organization.organizationId,
        subjectType:
          input.subjectType ??
          (excludedSubjectTypes.length === 1 ? { not: excludedSubjectTypes[0] } : { notIn: excludedSubjectTypes }),
        subjectId: input.subjectId,
        propertyId: input.propertyId,
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: input.limit,
      select: {
        id: true,
        subjectType: true,
        subjectId: true,
        subjectLabel: true,
        subjectReference: true,
        action: true,
        previousStatus: true,
        nextStatus: true,
        actorId: true,
        actorLabel: true,
        metadata: true,
        createdAt: true,
        property: { select: { name: true } },
      },
    });
    return input.subjectType === ActivitySubjectType.lease && !permissions.invoices.view
      ? events.map(redactLeaseEventInvoices)
      : events;
  }),
});
