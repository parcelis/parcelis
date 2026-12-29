import { isLeaseWriteConflict, requireLeaseLocation, requireLeaseResidents } from "../leases/lease-eligibility";
import {
  createLeaseInputSchema,
  createTenantInputSchema,
  tenantByIdInputSchema,
  sendTenantPortalInvitationInputSchema,
  tenantImageUploadCompleteInputSchema,
  tenantImageResultSchema,
  tenantImageUploadInputSchema,
  tenantNotesInputSchema,
  updateEmergencyContactInputSchema,
  updateTenantInputSchema,
} from "@parcelis/schemas";
import { ActivitySubjectType, LeaseStatus, Prisma } from "@parcelis/db";
import { getCalendarDate } from "@parcelis/jobs";
import {
  isOnLeaseRoster,
  leaseOverlapWhere,
  leaseRosterPeriodSelect,
  type LeaseRosterAssignment,
} from "../leases/lease-amendments";
import { TRPCError } from "@trpc/server";
import {
  createTenantImageDownloadUrl,
  createTenantImageUploadUrl,
  deleteTenantImageObject,
} from "../modules/object-storage.config";
import { getPrincipalPermissions, requirePermission } from "../modules/permissions";
import { router } from "./trpc";
import {
  getGeneratedRentThrough,
  isFutureLeaseStart,
  planCompleteLeaseRentCharges,
  writeLeaseRentSchedule,
} from "../leases/lease-schedules";
import { recordActivityEvent } from "../modules/activity-events";
import { sendTenantPortalInvitation } from "../tenants/portal-invitations";
import { verifyImageUpload } from "../modules/image-upload";
import { principalPermissionProcedure, permissionProcedure } from "./procedures";

function getTenantStatus(
  tenant: {
    archivedAt: Date | null;
    leases: Array<LeaseRosterAssignment & { lease: { status: LeaseStatus } }>;
  },
  date: Date,
) {
  if (tenant.archivedAt) {
    return "archived";
  }

  return tenant.leases.some(
    (assignment) =>
      isOnLeaseRoster(assignment, date) &&
      (assignment.lease.status === "active" || assignment.lease.status === "notice"),
  )
    ? "active"
    : "past";
}

function getEmergencyContact(input: {
  emergencyContactFirstName?: string;
  emergencyContactLastName?: string;
  emergencyContactPhone?: string;
}) {
  const firstName = input.emergencyContactFirstName?.trim();
  const lastName = input.emergencyContactLastName?.trim();
  const phone = input.emergencyContactPhone?.trim();

  if (!firstName && !lastName && !phone) return null;

  return {
    firstName: firstName || "Emergency",
    lastName: lastName || "contact",
    phone: phone || null,
    isPrimary: true,
  };
}

export const tenantsRouter = router({
  /** Lists tenants with their most recent lease first. */
  list: permissionProcedure("tenants", "view").query(async ({ ctx }) => {
    const permissions = await getPrincipalPermissions(ctx);
    const date = new Date(`${getCalendarDate(new Date(), ctx.organization.organization.timeZone)}T00:00:00.000Z`);
    const tenants = await ctx.prisma.tenant.findMany({
      where: { organizationId: ctx.organization.organizationId },
      include: {
        emergencyContacts: {
          orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }],
        },
        leases: {
          include: {
            priorPeriods: leaseRosterPeriodSelect.priorPeriods,
            lease: {
              select: {
                id: true,
                startsOn: true,
                status: true,
                termType: true,
                endsOn: true,
                monthlyRentCents: true,
                propertyId: true,
                unitId: true,
                unit: { select: { name: true } },
                property: { select: { id: true, name: true } },
              },
            },
          },
        },
      },
      orderBy: [{ lastName: "asc" }, { firstName: "asc" }],
    });

    return Promise.all(
      tenants.map(async (tenant) => ({
        ...tenant,
        legacyNotes: permissions.tenant_notes.view ? tenant.legacyNotes : null,
        legacyNoteId: permissions.tenant_notes.view ? tenant.legacyNoteId : null,
        leases: permissions.leases.view
          ? tenant.leases
              .map(({ lease }) => ({
                ...lease,
                unitId: permissions.units.view ? lease.unitId : null,
                unit: permissions.units.view ? lease.unit : null,
                unitLabel: permissions.units.view ? (lease.unit?.name ?? "Not set") : "Unavailable",
                propertyId: permissions.properties.view ? lease.propertyId : null,
                property: permissions.properties.view ? lease.property : null,
              }))
              .sort((left, right) => {
                if (left.startsOn && right.startsOn) {
                  return right.startsOn.getTime() - left.startsOn.getTime();
                }
                if (left.startsOn) return -1;
                if (right.startsOn) return 1;
                return 0;
              })
          : [],
        imageUrl: await createTenantImageDownloadUrl(tenant.imageObjectKey),
        tenantStatus: tenant.archivedAt ? "archived" : permissions.leases.view ? getTenantStatus(tenant, date) : null,
      })),
    );
  }),
  /** Returns one tenant with lease history. */
  byId: permissionProcedure("tenants", "view")
    .input(tenantByIdInputSchema)
    .query(async ({ ctx, input }) => {
      const permissions = await getPrincipalPermissions(ctx);
      const billingDate = getCalendarDate(new Date(), ctx.organization.organization.timeZone);
      const date = new Date(`${billingDate}T00:00:00.000Z`);
      const tenant = await ctx.prisma.tenant.findFirst({
        where: { id: input.id, organizationId: ctx.organization.organizationId },
        include: {
          emergencyContacts: {
            orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }],
          },
          leases: {
            include: {
              priorPeriods: leaseRosterPeriodSelect.priorPeriods,
              lease: {
                select: {
                  id: true,
                  startsOn: true,
                  endsOn: true,
                  status: true,
                  termType: true,
                  monthlyRentCents: true,
                  unitId: true,
                  propertyId: true,
                  unit: { select: { name: true } },
                  property: { select: { id: true, name: true } },
                  tenants: {
                    select: { tenant: { select: { id: true, firstName: true, lastName: true } } },
                  },
                  invoices: {
                    where: { recipients: { some: { tenantId: input.id } } },
                    select: {
                      id: true,
                      status: true,
                      dueOn: true,
                      amountCents: true,
                      paidOn: true,
                      balanceCents: true,
                      invoiceNumber: true,
                    },
                  },
                },
              },
            },
          },
        },
      });

      if (!tenant) return null;

      return {
        ...tenant,
        legacyNotes: permissions.tenant_notes.view ? tenant.legacyNotes : null,
        legacyNoteId: permissions.tenant_notes.view ? tenant.legacyNoteId : null,
        leases: permissions.leases.view
          ? tenant.leases.map(({ lease }) => ({
              ...lease,
              unitId: permissions.units.view ? lease.unitId : null,
              unit: permissions.units.view ? lease.unit : null,
              unitLabel: permissions.units.view ? (lease.unit?.name ?? "Not set") : "Unavailable",
              propertyId: permissions.properties.view ? lease.propertyId : null,
              property: permissions.properties.view ? lease.property : null,
              tenants: lease.tenants.map(({ tenant }) => tenant),
              invoices: permissions.invoices.view ? lease.invoices : [],
            }))
          : [],
        imageUrl: await createTenantImageDownloadUrl(tenant.imageObjectKey),
        tenantStatus: tenant.archivedAt ? "archived" : permissions.leases.view ? getTenantStatus(tenant, date) : null,
      };
    }),
  /** Creates a short-lived URL for uploading a tenant image to MinIO. */
  createImageUploadUrl: principalPermissionProcedure("tenants", "edit")
    .input(tenantImageUploadInputSchema)
    .mutation(async ({ ctx, input }) => {
      await ctx.prisma.tenant.findFirstOrThrow({
        where: { id: input.id, organizationId: ctx.organizationScope.organizationId },
      });
      return createTenantImageUploadUrl(input.contentType, ctx.organizationScope.organizationId, input.id);
    }),
  /** Records a successfully uploaded tenant image and removes the previous object. */
  completeImageUpload: principalPermissionProcedure("tenants", "edit")
    .input(tenantImageUploadCompleteInputSchema)
    .output(tenantImageResultSchema)
    .mutation(async ({ ctx, input }) => {
      const expectedObjectKeyPrefix = `organizations/${ctx.organizationScope.organizationId}/tenants/${input.id}/images/`;
      if (!input.objectKey.startsWith(expectedObjectKeyPrefix)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "The image must belong to the selected tenant." });
      }
      const currentTenant = await ctx.prisma.tenant.findFirstOrThrow({
        where: { id: input.id, organizationId: ctx.organizationScope.organizationId },
        select: { imageObjectKey: true },
      });
      await verifyImageUpload(input.objectKey);
      const tenant = await ctx.prisma.tenant.update({
        where: { id: input.id },
        data: { imageObjectKey: input.objectKey },
        select: { id: true, imageObjectKey: true },
      });

      if (currentTenant.imageObjectKey && currentTenant.imageObjectKey !== input.objectKey) {
        await deleteTenantImageObject(currentTenant.imageObjectKey);
      }

      return tenant;
    }),
  /** Removes the current tenant image reference and its MinIO object. */
  deleteImage: principalPermissionProcedure("tenants", "edit")
    .input(tenantByIdInputSchema)
    .output(tenantImageResultSchema)
    .mutation(async ({ ctx, input }) => {
      const currentTenant = await ctx.prisma.tenant.findFirstOrThrow({
        where: { id: input.id, organizationId: ctx.organizationScope.organizationId },
        select: { imageObjectKey: true },
      });
      const tenant = await ctx.prisma.tenant.update({
        where: { id: input.id },
        data: { imageObjectKey: null },
        select: { id: true, imageObjectKey: true },
      });

      if (currentTenant.imageObjectKey) {
        await deleteTenantImageObject(currentTenant.imageObjectKey);
      }

      return tenant;
    }),
  /** Archives a tenant while preserving existing leases and receivables. */
  archive: permissionProcedure("tenants", "archive")
    .input(tenantByIdInputSchema)
    .mutation(async ({ ctx, input }) => {
      await ctx.prisma.tenant.findFirstOrThrow({
        where: { id: input.id, organizationId: ctx.organization.organizationId },
      });
      return ctx.prisma.tenant.update({
        where: { id: input.id },
        data: { archivedAt: new Date() },
      });
    }),
  /** Restores an archived tenant to their lease-derived status. */
  reactivate: permissionProcedure("tenants", "archive")
    .input(tenantByIdInputSchema)
    .mutation(async ({ ctx, input }) => {
      await ctx.prisma.tenant.findFirstOrThrow({
        where: { id: input.id, organizationId: ctx.organization.organizationId },
      });
      return ctx.prisma.tenant.update({
        where: { id: input.id },
        data: { archivedAt: null },
      });
    }),
  sendInvitation: permissionProcedure("tenants", "edit")
    .input(sendTenantPortalInvitationInputSchema)
    .mutation(({ ctx, input }) => sendTenantPortalInvitation(ctx.prisma, ctx.organization.organization, input)),
  /** Creates a tenant within the active organization. */
  create: permissionProcedure("tenants", "create")
    .input(createTenantInputSchema)
    .mutation(async ({ ctx, input }) => {
      const emergencyContact = getEmergencyContact(input);

      try {
        return await ctx.prisma.tenant.create({
          data: {
            organizationId: ctx.organization.organizationId,
            firstName: input.firstName,
            lastName: input.lastName,
            email: input.email,
            phone: input.phone || null,
            emergencyContacts: emergencyContact ? { create: emergencyContact } : undefined,
            accountStatus: input.accountStatus,
            insuranceStatus: input.insuranceStatus,
          },
        });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
          throw new TRPCError({
            code: "CONFLICT",
            message: "A tenant with this email address already exists in this organization.",
            cause: { reason: "duplicate_tenant_email" },
          });
        }
        throw error;
      }
    }),
  /** Updates tenant contact, account, and re-rental assessment details. */
  update: permissionProcedure("tenants", "edit")
    .input(updateTenantInputSchema)
    .mutation(async ({ ctx, input }) => {
      const emergencyContact = getEmergencyContact(input);
      const canViewTenant = (await getPrincipalPermissions(ctx)).tenants.view;

      try {
        const tenant = await ctx.prisma.$transaction(
          async (tx) => {
            const currentTenant = await tx.tenant.findFirstOrThrow({
              where: { id: input.id, organizationId: ctx.organization.organizationId },
            });
            const reason = input.rentAgainReason || null;
            const assessmentChanged =
              input.rentAgain !== undefined &&
              (currentTenant.rentAgain !== input.rentAgain || currentTenant.rentAgainReason !== reason);
            return tx.tenant.update({
              where: { id: input.id, organizationId: ctx.organization.organizationId },
              data: {
                firstName: input.firstName,
                lastName: input.lastName,
                email: input.email,
                phone: input.phone || null,
                emergencyContacts: {
                  deleteMany: {},
                  ...(emergencyContact ? { create: emergencyContact } : {}),
                },
                accountStatus: input.accountStatus,
                insuranceStatus: input.insuranceStatus,
                ...(assessmentChanged
                  ? {
                      rentAgain: input.rentAgain,
                      rentAgainReason: reason,
                      rentAgainChangedAt: new Date(),
                      rentAgainChangedById: ctx.user.id,
                      rentAgainChangedByName: ctx.user.name,
                    }
                  : {}),
              },
            });
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        );
        return canViewTenant
          ? tenant
          : {
              ...tenant,
              rentAgain: null,
              rentAgainReason: null,
              rentAgainChangedAt: null,
              rentAgainChangedById: null,
              rentAgainChangedByName: null,
            };
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") {
          throw new TRPCError({ code: "CONFLICT", message: "The tenant changed. Please refresh and try again." });
        }
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
          throw new TRPCError({
            code: "CONFLICT",
            message: "A tenant with this email address already exists in this organization.",
            cause: { reason: "duplicate_tenant_email" },
          });
        }
        throw error;
      }
    }),
  /** Updates an emergency contact linked to a tenant. */
  updateEmergencyContact: permissionProcedure("tenants", "edit")
    .input(updateEmergencyContactInputSchema)
    .mutation(async ({ ctx, input }) => {
      await ctx.prisma.emergencyContact.findFirstOrThrow({
        where: { id: input.id, tenant: { organizationId: ctx.organization.organizationId } },
      });
      return ctx.prisma.emergencyContact.update({
        where: { id: input.id },
        data: {
          firstName: input.firstName,
          lastName: input.lastName || null,
          phone: input.phone || null,
        },
      });
    }),
  /** Updates the internal notes attached to a tenant. */
  updateNotes: permissionProcedure("tenant_notes", "edit")
    .input(tenantNotesInputSchema)
    .mutation(async ({ ctx, input }) => {
      await requirePermission(ctx.prisma, ctx.user.role, "tenants", "view");
      await ctx.prisma.tenant.findFirstOrThrow({
        where: { id: input.id, organizationId: ctx.organization.organizationId },
      });
      return ctx.prisma.$transaction(async (tx) => {
        const currentTenant = await tx.tenant.findUniqueOrThrow({
          where: { id: input.id },
          select: { legacyNoteId: true },
        });

        if (input.notes) {
          const updatedNote = currentTenant.legacyNoteId
            ? await tx.note.updateMany({
                where: { id: currentTenant.legacyNoteId, tenantId: input.id },
                data: { body: input.notes },
              })
            : null;
          const legacyNote = updatedNote?.count
            ? { id: currentTenant.legacyNoteId! }
            : await tx.note.create({ data: { tenantId: input.id, body: input.notes }, select: { id: true } });

          return tx.tenant.update({
            where: { id: input.id },
            data: { legacyNotes: input.notes, legacyNoteId: legacyNote.id },
          });
        }

        if (currentTenant.legacyNoteId) {
          await tx.note.deleteMany({ where: { id: currentTenant.legacyNoteId, tenantId: input.id } });
        }

        return tx.tenant.update({
          where: { id: input.id },
          data: { legacyNotes: null, legacyNoteId: null },
        });
      });
    }),
  /** Creates a lease for a tenant and validates that the selected unit is available. */
  createLease: permissionProcedure("leases", "create")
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
      try {
        return await ctx.prisma.$transaction(
          async (tx) => {
            const organizationId = ctx.organization.organizationId;
            const updatesOccupancy = input.status === LeaseStatus.active || input.status === LeaseStatus.notice;
            const property = await requireLeaseLocation(tx, organizationId, {
              propertyId: input.propertyId,
              unitId: input.unitId,
              updatesOccupancy,
            });
            await requireLeaseResidents(tx, organizationId, input.tenantIds);

            if (input.status !== LeaseStatus.draft) {
              const existingLease = await tx.lease.findFirst({
                where: leaseOverlapWhere(
                  ctx.organization.organizationId,
                  input.unitId,
                  input.startsOn,
                  input.endsOn,
                  undefined,
                  input.continueMonthToMonthAfterEnd,
                ),
                select: { id: true },
              });
              if (existingLease) {
                throw new TRPCError({ code: "CONFLICT", message: "This unit has a lease with overlapping dates." });
              }
            }

            const rentCharges =
              input.status === LeaseStatus.draft
                ? null
                : planCompleteLeaseRentCharges({
                    monthlyRentCents: input.monthlyRentCents,
                    rentDueDay: input.rentDueDay,
                    rentScheduleMonths: ctx.organization.organization.rentScheduleMonths,
                    startsOn: input.startsOn,
                    endsOn: input.endsOn,
                    billingResponsibility: input.billingResponsibility,
                    tenantIds: input.tenantIds,
                    tenantAllocations: input.tenantAllocations.map(({ tenantId, rentShareCents }) => ({
                      tenantId,
                      rentShareCents,
                    })),
                  });

            const allocationsByTenantId = new Map(
              input.tenantAllocations.map((allocation) => [allocation.tenantId, allocation]),
            );

            const lease = await tx.lease.create({
              data: {
                organizationId: ctx.organization.organizationId,
                propertyId: input.propertyId,
                unitId: input.unitId,
                securityDepositCents: input.securityDepositCents,
                billingResponsibility: input.billingResponsibility,
                allowPartialPayments: ctx.organization.organization.allowPartialPayments && input.allowPartialPayments,
                rentDueDay: input.rentDueDay,
                continueMonthToMonthAfterEnd: input.continueMonthToMonthAfterEnd,
                monthlyRentCents: input.monthlyRentCents,
                rentGeneratedThrough: getGeneratedRentThrough(rentCharges),
                startsOn: input.startsOn,
                endsOn: input.endsOn,
                termType: input.termType,
                status: input.status,
                tenants: {
                  create: input.tenantIds.map((tenantId) => {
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

            let invoiceSummary = null;
            if (rentCharges) {
              invoiceSummary = await writeLeaseRentSchedule(tx, {
                organizationId: ctx.organization.organizationId,
                leaseId: lease.id,
                propertyId: input.propertyId,
                currencyCode: lease.currencyCode ?? ctx.organization.organization.currencyCode ?? "USD",
                today: getCalendarDate(new Date(), ctx.organization.organization.timeZone),
                charges: rentCharges,
              });
              await recordActivityEvent(tx, {
                organizationId: ctx.organization.organizationId,
                subjectType: ActivitySubjectType.lease,
                subjectId: lease.id,
                subjectLabel: `Lease #${lease.id}`,
                propertyId: input.propertyId,
                action: "lease.created",
                metadata: { ...invoiceSummary, billingRevision: 1 },
              });
            }

            if (updatesOccupancy) {
              await recordActivityEvent(tx, {
                organizationId: ctx.organization.organizationId,
                subjectType: ActivitySubjectType.lease,
                subjectId: lease.id,
                subjectLabel: `Lease #${lease.id}`,
                propertyId: input.propertyId,
                action: "lease.activated",
                metadata: { nextStatus: input.status, startsOn: input.startsOn.toISOString().slice(0, 10) },
              });
              await tx.property.update({
                where: { id: input.propertyId },
                data: { occupiedUnits: property.occupiedUnits + 1 },
              });
            }

            return { ...lease, invoiceSummary };
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        );
      } catch (error) {
        if (isLeaseWriteConflict(error)) {
          throw new TRPCError({ code: "CONFLICT", message: "The selected unit changed. Please try again." });
        }
        throw error;
      }
    }),
  /** Permanently deletes a tenant without finalized leases or financial history. */
  delete: permissionProcedure("tenants", "delete")
    .input(tenantByIdInputSchema)
    .mutation(async ({ ctx, input }) => {
      const where = { id: input.id, organizationId: ctx.organization.organizationId };
      try {
        await ctx.prisma.$transaction(
          async (tx) => {
            const tenant = await tx.tenant.findFirstOrThrow({
              where,
              select: {
                leases: {
                  where: {
                    lease: {
                      OR: [{ status: { not: LeaseStatus.draft } }, { invoices: { some: {} } }],
                    },
                  },
                  select: { leaseId: true },
                  take: 1,
                },
                _count: {
                  select: {
                    leases: true,
                    invoices: true,
                    invoiceRecipients: true,
                    paymentsMade: true,
                    invoicePayments: true,
                  },
                },
              },
            });
            const { leases, invoices, invoiceRecipients, paymentsMade, invoicePayments } = tenant._count;
            if (tenant.leases.length || invoices || invoiceRecipients || paymentsMade || invoicePayments) {
              throw new TRPCError({
                code: "CONFLICT",
                message: "This tenant cannot be deleted because they have a finalized lease or billing history.",
                cause: { reason: "protected_history" },
              });
            }
            if (leases) await requirePermission(tx, ctx.user.role, "leases", "delete");

            const draftLeaseIds = leases
              ? (
                  await tx.leaseTenant.findMany({
                    where: {
                      organizationId: where.organizationId,
                      tenantId: where.id,
                      lease: { status: LeaseStatus.draft },
                    },
                    select: { leaseId: true },
                  })
                ).map(({ leaseId }) => leaseId)
              : [];
            if (draftLeaseIds.length) {
              await tx.lease.updateMany({
                where: { organizationId: where.organizationId, id: { in: draftLeaseIds }, status: LeaseStatus.draft },
                data: { revision: { increment: 1 } },
              });
            }
            await tx.maintenanceTicket.updateMany({
              where: { organizationId: where.organizationId, requestedByTenantId: where.id },
              data: { requestedByType: null, requestedByTenantId: null },
            });
            await tx.tenant.delete({ where });
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        );
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") {
          throw new TRPCError({
            code: "CONFLICT",
            message: "This tenant changed while deleting. Please try again.",
            cause: { reason: "retry" },
          });
        }
        throw error;
      }
    }),
});
