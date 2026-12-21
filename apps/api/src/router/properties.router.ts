import {
  getReceivableStatus,
  getRenewalEligibility,
  summarizeInvoiceBalances,
  createPropertyInputSchema,
  propertyByIdInputSchema,
  propertyImageUploadCompleteInputSchema,
  propertyImageUploadInputSchema,
  propertyNotesInputSchema,
  propertyStatusInputSchema,
  updatePropertyInputSchema,
} from "@parcelis/schemas";
import { LeaseStatus, Prisma } from "@parcelis/db";
import { getCalendarDate } from "@parcelis/jobs";
import { isOnLeaseRoster, leaseRosterPeriodSelect } from "../leases/lease-amendments";
import { TRPCError } from "@trpc/server";
import {
  createPropertyImageDownloadUrl,
  createPropertyImageUploadUrl,
  deletePropertyImageObject,
} from "../modules/object-storage.config";
import { getPrincipalPermissions, requirePrincipalPermission } from "../modules/permissions";
import { getPortfolioRentRoll } from "../properties/portfolio-rent-roll";
import { router } from "./trpc";
import { synchronizeOverdueInvoices } from "../invoices/invoice-status";
import { loadPendingLeaseTerms } from "../leases/lease-activity";
import { verifyImageUpload } from "../modules/image-upload";
import {
  getPropertyUnitMetrics,
  propertySelect,
  synchronizePropertyLegacyNote,
  withOperatingMetrics,
  withPropertyNotes,
} from "../properties/property-helpers";
import {
  getUnitCreateData,
  getUnitUpdateData,
  serializeUnit,
  validateUnitOptionIds,
} from "../units/unit-serialization";
import { principalPermissionProcedure } from "./procedures";

const unitStatuses: Array<"vacant" | LeaseStatus> = ["vacant", ...Object.values(LeaseStatus)];

function getUnitsWithDrafts(
  leases: ReadonlyArray<{ unitId: number | null; status: LeaseStatus; archivedAt: Date | null }>,
) {
  return new Set(
    leases
      .filter((lease) => lease.status === LeaseStatus.draft && lease.archivedAt === null && lease.unitId !== null)
      .map((lease) => lease.unitId as number),
  );
}

export const propertiesRouter = router({
  rentRoll: principalPermissionProcedure("properties", "view").query(async ({ ctx }) => {
    const permissions = await getPrincipalPermissions(ctx);
    if (!permissions.leases.view || !permissions.invoices.view) {
      throw new TRPCError({ code: "FORBIDDEN" });
    }
    return getPortfolioRentRoll(ctx.prisma, ctx.organizationScope.organization, permissions.units.view === true);
  }),

  /** Lists properties with units, lease metrics, and maintenance metrics. */
  list: principalPermissionProcedure("properties", "view").query(async ({ ctx }) => {
    const permissions = await getPrincipalPermissions(ctx);
    const billingDate = getCalendarDate(new Date(), ctx.organizationScope.organization.timeZone);
    const rosterDate = new Date(billingDate);
    if (permissions.invoices.view) {
      await synchronizeOverdueInvoices(ctx.prisma, ctx.organizationScope.organizationId, billingDate);
    }
    const query = {
      where: { organizationId: ctx.organizationScope.organizationId },
      include: {
        tags: { orderBy: [{ sortOrder: "asc" }, { label: "asc" }] },
        leases: {
          select: {
            monthlyRentCents: true,
            amendmentEffectiveOn: true,
            archivedAt: true,
            id: true,
            startsOn: true,
            endsOn: true,
            termType: true,
            continueMonthToMonthAfterEnd: true,
            renewal: { select: { id: true, status: true, leaseDraftKey: true, archivedAt: true } },
            status: true,
            unitId: true,
            unit: { select: { name: true } },
            tenants: {
              select: {
                ...leaseRosterPeriodSelect,
                tenant: {
                  select: {
                    firstName: true,
                    id: true,
                    lastName: true,
                  },
                },
              },
            },
            invoices: {
              orderBy: { dueOn: "asc" },
              select: {
                id: true,
                invoiceNumber: true,
                dueOn: true,
                paidOn: true,
                status: true,
                amountCents: true,
                balanceCents: true,
              },
            },
          },
        },
        maintenanceTickets: {
          where: { archivedAt: null },
          orderBy: { openedOn: "desc" },
          select: {
            id: true,
            ticketNumber: true,
            title: true,
            openedOn: true,
            dueOn: true,
            priority: true,
            status: true,
            unitLabel: true,
            units: { select: { unitId: true } },
          },
        },
        units: {
          orderBy: { createdAt: "asc" },
          include: {
            amenities: {
              select: { option: { select: { id: true, label: true } } },
            },
            utilities: {
              select: { option: { select: { id: true, label: true } } },
            },
          },
        },
      },
      orderBy: { name: "asc" },
    } satisfies Prisma.PropertyFindManyArgs;
    const properties = permissions.leases.view
      ? await ctx.prisma.property.findMany(query)
      : await ctx.prisma.property
          .findMany({ ...query, include: { ...query.include, leases: false } })
          .then((properties) => properties.map((property) => ({ ...property, leases: [] })));

    const pendingTerms = await loadPendingLeaseTerms(
      ctx.prisma,
      ctx.organizationScope.organizationId,
      rosterDate,
      properties.flatMap(({ leases }) => leases),
    );
    return Promise.all(
      properties.map(async (property) => {
        const unitsWithDrafts = getUnitsWithDrafts(property.leases);
        const leaseProjections = property.leases.map((lease) => {
          const {
            tenants: _tenants,
            unit: _unit,
            invoices: savedInvoices,
            amendmentEffectiveOn: _effectiveOn,
            ...leaseData
          } = lease;
          const before = pendingTerms.get(lease.id);
          const effectiveLease = {
            ...lease,
            propertyId: property.id,
            endsOn: before ? (before.endsOn ? new Date(before.endsOn) : null) : lease.endsOn,
          };
          const renewalEligibility = getRenewalEligibility(effectiveLease, {
            hasUnitDraft: lease.unitId != null && unitsWithDrafts.has(lease.unitId),
          });
          const invoices = savedInvoices.map((invoice) => ({
            ...invoice,
            status: getReceivableStatus(invoice, billingDate),
          }));
          const amountOverdueCents = summarizeInvoiceBalances(invoices, billingDate).overdueCents;
          const assignments = permissions.tenants.view ? lease.tenants : [];
          const currentTenants = assignments
            .filter((assignment) => isOnLeaseRoster(assignment, rosterDate))
            .map(({ tenant }) => tenant);
          const common = {
            ...leaseData,
            renewalEligibility,
            ...(before && {
              monthlyRentCents: before.monthlyRentCents,
              endsOn: before.endsOn ? new Date(before.endsOn) : null,
            }),
            unitId: permissions.units.view ? lease.unitId : null,
            unitLabel: permissions.units.view ? (lease.unit?.name ?? "Not set") : "Unavailable",
            invoices: permissions.invoices.view ? invoices : [],
            amountOverdueCents,
          };
          return {
            current: { ...common, tenant: currentTenants[0] ?? null, tenants: currentTenants },
            history: {
              ...common,
              tenant: assignments[0]?.tenant ?? null,
              tenants: assignments.map(({ tenant }) => tenant),
            },
          };
        });
        const leases = leaseProjections.map(({ current }) => current);
        const { actualUnitCount, occupiedUnitIds } = getPropertyUnitMetrics(property.units, property.leases);
        const canViewOccupancy = permissions.units.view && permissions.leases.view;
        const result = withOperatingMetrics({
          ...withPropertyNotes({
            ...property,
            leases,
          }),
          maintenanceTickets: permissions.maintenance.view
            ? property.maintenanceTickets.map((ticket) => ({
                ...ticket,
                unitLabel: permissions.units.view ? ticket.unitLabel : null,
                units: permissions.units.view ? ticket.units : [],
              }))
            : [],
          units: (permissions.units.view ? property.units : []).map((unit) => ({
            ...serializeUnit(unit),
            isOccupied: canViewOccupancy && !unit.archivedAt ? occupiedUnitIds.has(unit.id) : null,
          })),
        });
        return {
          ...result,
          actualUnitCount: permissions.units.view ? actualUnitCount : null,
          occupiedUnits: canViewOccupancy ? occupiedUnitIds.size : null,
          monthlyRentCents: permissions.leases.view ? result.monthlyRentCents : null,
          amountOverdueCents: permissions.leases.view && permissions.invoices.view ? result.amountOverdueCents : null,
          expiringLeases90Days: permissions.leases.view ? result.expiringLeases90Days : null,
          openMaintenanceTickets: permissions.maintenance.view ? result.openMaintenanceTickets : null,
          urgentMaintenanceTickets: permissions.maintenance.view ? result.urgentMaintenanceTickets : null,
          legacyNotes: permissions.property_notes.view ? property.legacyNotes : null,
          legacyNoteId: permissions.property_notes.view ? property.legacyNoteId : null,
          notes: permissions.property_notes.view ? property.legacyNotes : null,
          leases: leases
            .filter((lease) => lease.archivedAt === null)
            .map((lease) => ({
              ...lease,
              amountOverdueCents: permissions.invoices.view ? lease.amountOverdueCents : null,
            })),
          leaseHistory: leaseProjections.map(({ history: lease }) => ({
            ...lease,
            amountOverdueCents: permissions.invoices.view ? lease.amountOverdueCents : null,
          })),
          imageUrl: await createPropertyImageDownloadUrl(property.imageObjectKey),
        };
      }),
    );
  }),
  /** Returns one property with its units, leases, and maintenance tickets. */
  byId: principalPermissionProcedure("properties", "view")
    .input(propertyByIdInputSchema)
    .query(async ({ ctx, input }) => {
      const permissions = await getPrincipalPermissions(ctx);
      const billingDate = getCalendarDate(new Date(), ctx.organizationScope.organization.timeZone);
      const rosterDate = new Date(billingDate);
      if (permissions.invoices.view) {
        await synchronizeOverdueInvoices(ctx.prisma, ctx.organizationScope.organizationId, billingDate);
      }
      const query = {
        where: { id: input.id, organizationId: ctx.organizationScope.organizationId },
        include: {
          tags: { orderBy: [{ sortOrder: "asc" }, { label: "asc" }] },
          leases: {
            orderBy: { startsOn: "desc" },
            include: {
              tenants: {
                select: {
                  ...leaseRosterPeriodSelect,
                  tenant: {
                    select: { id: true, firstName: true, lastName: true, email: true, phone: true },
                  },
                },
              },
              unit: true,
              renewal: { select: { id: true, status: true, leaseDraftKey: true, archivedAt: true } },
              invoices: {
                select: {
                  id: true,
                  invoiceNumber: true,
                  balanceCents: true,
                  amountCents: true,
                  dueOn: true,
                  paidOn: true,
                  status: true,
                },
              },
            },
          },
          maintenanceTickets: {
            orderBy: { openedOn: "desc" },
          },
          units: {
            orderBy: { createdAt: "asc" },
            include: {
              amenities: {
                select: { option: { select: { id: true, label: true } } },
              },
              utilities: {
                select: { option: { select: { id: true, label: true } } },
              },
            },
          },
        },
      } satisfies Prisma.PropertyFindFirstArgs;
      const property = permissions.leases.view
        ? await ctx.prisma.property.findFirst(query)
        : await ctx.prisma.property
            .findFirst({ ...query, include: { ...query.include, leases: false } })
            .then((property) => (property ? { ...property, leases: [] } : null));

      if (!property) {
        if (ctx.transport === "rest") throw new TRPCError({ code: "NOT_FOUND", message: "Property not found." });
        return null;
      }

      const { units: rawUnits, leases: rawLeases, ...propertyData } = property;
      const { actualUnitCount, occupiedUnitIds } = getPropertyUnitMetrics(rawUnits, rawLeases);
      const unitsWithDrafts = getUnitsWithDrafts(rawLeases);
      const canViewOccupancy = permissions.units.view && permissions.leases.view;
      const pendingTerms = await loadPendingLeaseTerms(
        ctx.prisma,
        ctx.organizationScope.organizationId,
        rosterDate,
        rawLeases,
      );
      const leaseProjections = rawLeases.map((lease) => {
        const { tenants: _tenants, unit: _unit, invoices: savedInvoices, ...leaseData } = lease;
        const before = pendingTerms.get(lease.id);
        const effectiveLease = {
          ...lease,
          endsOn: before ? (before.endsOn ? new Date(before.endsOn) : null) : lease.endsOn,
        };
        const renewalEligibility = getRenewalEligibility(effectiveLease, {
          hasUnitDraft: lease.unitId != null && unitsWithDrafts.has(lease.unitId),
        });
        const invoices = savedInvoices.map((invoice) => ({
          ...invoice,
          status: getReceivableStatus(invoice, billingDate),
        }));
        const amountOverdueCents = permissions.invoices.view
          ? summarizeInvoiceBalances(invoices, billingDate).overdueCents
          : null;
        const assignments = permissions.tenants.view ? lease.tenants : [];
        const currentTenants = assignments
          .filter((assignment) => isOnLeaseRoster(assignment, rosterDate))
          .map(({ tenant }) => tenant);
        const common = {
          ...leaseData,
          renewalEligibility,
          ...(before && {
            monthlyRentCents: before.monthlyRentCents,
            endsOn: before.endsOn ? new Date(before.endsOn) : null,
            rentDueDay: before.rentDueDay,
            billingResponsibility: before.billingResponsibility,
          }),
          unitId: permissions.units.view ? lease.unitId : null,
          unitLabel: permissions.units.view ? (lease.unit?.name ?? "Not set") : "Unavailable",
          amountOverdueCents,
          invoices: permissions.invoices.view ? invoices : [],
        };
        return {
          current: { ...common, tenant: currentTenants[0] ?? null, tenants: currentTenants },
          history: {
            ...common,
            tenant: assignments[0]?.tenant ?? null,
            tenants: assignments.map(({ tenant }) => tenant),
          },
        };
      });

      return {
        ...withPropertyNotes({
          ...propertyData,
          leases: leaseProjections.flatMap(({ current }) => (current.archivedAt === null ? [current] : [])),
          leaseHistory: leaseProjections.map(({ history }) => history),
        }),
        maintenanceTickets: permissions.maintenance.view
          ? property.maintenanceTickets.map((ticket) => ({
              ...ticket,
              unitLabel: permissions.units.view ? ticket.unitLabel : null,
              requestedByTenantId: permissions.tenants.view ? ticket.requestedByTenantId : null,
            }))
          : [],
        actualUnitCount: permissions.units.view ? actualUnitCount : null,
        occupiedUnits: canViewOccupancy ? occupiedUnitIds.size : null,
        legacyNotes: permissions.property_notes.view ? property.legacyNotes : null,
        legacyNoteId: permissions.property_notes.view ? property.legacyNoteId : null,
        notes: permissions.property_notes.view ? property.legacyNotes : null,
        units: (permissions.units.view ? rawUnits : []).map((unit) => ({
          ...serializeUnit(unit),
          isOccupied: canViewOccupancy && !unit.archivedAt ? occupiedUnitIds.has(unit.id) : null,
        })),
        unitStatuses,
        imageUrl: await createPropertyImageDownloadUrl(property.imageObjectKey),
      };
    }),
  /** Creates a short-lived URL for uploading a property image to MinIO. */
  createImageUploadUrl: principalPermissionProcedure("properties", "edit")
    .input(propertyImageUploadInputSchema)
    .mutation(async ({ ctx, input }) => {
      await ctx.prisma.property.findFirstOrThrow({
        where: { id: input.id, organizationId: ctx.organizationScope.organizationId },
      });
      return createPropertyImageUploadUrl(input.contentType, ctx.organizationScope.organizationId, input.id);
    }),
  /** Records a successfully uploaded image and removes the previous object. */
  completeImageUpload: principalPermissionProcedure("properties", "edit")
    .input(propertyImageUploadCompleteInputSchema)
    .mutation(async ({ ctx, input }) => {
      const expectedObjectKeyPrefix = `organizations/${ctx.organizationScope.organizationId}/properties/${input.id}/images/`;
      if (!input.objectKey.startsWith(expectedObjectKeyPrefix)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "The image must belong to the selected property." });
      }
      const currentProperty = await ctx.prisma.property.findFirstOrThrow({
        where: { id: input.id, organizationId: ctx.organizationScope.organizationId },
        select: { imageObjectKey: true },
      });

      await verifyImageUpload(input.objectKey);
      const property = await ctx.prisma.property.update({
        where: { id: input.id },
        data: { imageObjectKey: input.objectKey },
        select: propertySelect,
      });

      if (currentProperty.imageObjectKey && currentProperty.imageObjectKey !== input.objectKey) {
        await deletePropertyImageObject(currentProperty.imageObjectKey);
      }

      return withPropertyNotes(property);
    }),
  /** Removes the current image reference and its MinIO object. */
  deleteImage: principalPermissionProcedure("properties", "edit")
    .input(propertyByIdInputSchema)
    .mutation(async ({ ctx, input }) => {
      const currentProperty = await ctx.prisma.property.findFirstOrThrow({
        where: { id: input.id, organizationId: ctx.organizationScope.organizationId },
        select: { imageObjectKey: true },
      });
      const property = await ctx.prisma.property.update({
        where: { id: input.id },
        data: { imageObjectKey: null },
        select: propertySelect,
      });

      if (currentProperty.imageObjectKey) {
        await deletePropertyImageObject(currentProperty.imageObjectKey);
      }

      return withPropertyNotes(property);
    }),
  /** Creates a property and its initial units. */
  create: principalPermissionProcedure("properties", "create")
    .input(createPropertyInputSchema)
    .mutation(async ({ ctx, input }) => {
      if (input.units.length > 0) {
        await requirePrincipalPermission(ctx, "units", "create");
      }
      if (input.notes) {
        await Promise.all([
          requirePrincipalPermission(ctx, "property_notes", "create"),
          requirePrincipalPermission(ctx, "properties", "view"),
        ]);
      }
      const tags = await ctx.prisma.tag.count({
        where: { id: { in: input.tagIds }, organizationId: ctx.organizationScope.organizationId },
      });
      if (tags !== input.tagIds.length)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Selected tags must belong to the active organization.",
        });
      await validateUnitOptionIds(ctx.prisma, ctx.organizationScope.organizationId, input.units);
      return ctx.prisma.$transaction(async (tx) => {
        const initialProperty = await tx.property.create({
          select: propertySelect,
          data: {
            organizationId: ctx.organizationScope.organizationId,
            name: input.name,
            status: input.status ?? "active",
            line1: input.address.line1,
            line2: input.address.line2 ?? null,
            city: input.address.city,
            region: input.address.region,
            postalCode: input.address.postalCode,
            propertyType: input.propertyType,
            tags: { connect: input.tagIds.map((id) => ({ id })) },
            contactName: input.contactName ?? null,
            contactEmail: input.contactEmail ?? null,
            contactPhone: input.contactPhone ?? null,
            contactAddress: input.contactAddress ?? null,
            legacyNotes: null,
            unitCount: input.unitCount,
          },
        });

        const legacyNote = await synchronizePropertyLegacyNote(
          tx,
          {
            id: initialProperty.id,
            organizationId: ctx.organizationScope.organizationId,
            name: initialProperty.name,
          },
          null,
          input.notes,
          ctx.session?.user,
        );
        const property = legacyNote.legacyNoteId
          ? await tx.property.update({
              where: { id: initialProperty.id },
              select: propertySelect,
              data: legacyNote,
            })
          : initialProperty;

        await Promise.all(
          input.units.map((unit) =>
            tx.unit.create({
              data: getUnitCreateData(property.id, unit),
            }),
          ),
        );

        return withPropertyNotes(property);
      });
    }),
  /** Updates a property and synchronizes its units. */
  update: principalPermissionProcedure("properties", "edit")
    .input(updatePropertyInputSchema)
    .mutation(async ({ ctx, input }) => {
      if (input.notes !== undefined) {
        await requirePrincipalPermission(ctx, "properties", "view");
        await requirePrincipalPermission(ctx, "property_notes", "edit");
      }
      await ctx.prisma.property.findFirstOrThrow({
        where: { id: input.id, organizationId: ctx.organizationScope.organizationId },
      });
      const tags = await ctx.prisma.tag.count({
        where: { id: { in: input.tagIds }, organizationId: ctx.organizationScope.organizationId },
      });
      if (tags !== input.tagIds.length)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Selected tags must belong to the active organization.",
        });
      await validateUnitOptionIds(ctx.prisma, ctx.organizationScope.organizationId, input.units);
      const existingUnitIdsForPermissions = new Set(
        (
          await ctx.prisma.unit.findMany({
            where: { propertyId: input.id },
            select: { id: true },
          })
        ).map(({ id }) => id),
      );
      if (input.units.some(({ id }) => id && !existingUnitIdsForPermissions.has(id))) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Selected units must belong to this property." });
      }
      if (input.units.some(({ id }) => id && existingUnitIdsForPermissions.has(id))) {
        await requirePrincipalPermission(ctx, "units", "edit");
      }
      if (input.units.some(({ id }) => !id || !existingUnitIdsForPermissions.has(id))) {
        await requirePrincipalPermission(ctx, "units", "create");
      }
      if (Array.from(existingUnitIdsForPermissions).some((id) => !input.units.some((unit) => unit.id === id))) {
        await requirePrincipalPermission(ctx, "units", "delete");
      }
      const property = await ctx.prisma
        .$transaction(
          async (tx) => {
            const currentProperty = await tx.property.findUniqueOrThrow({
              where: { id: input.id },
              select: { legacyNoteId: true, status: true },
            });
            if (input.status !== undefined && currentProperty.status === "archived") {
              throw new TRPCError({
                code: "CONFLICT",
                message: "Unarchive this property before changing its operational status.",
              });
            }
            const legacyNote =
              input.notes === undefined
                ? {}
                : await synchronizePropertyLegacyNote(
                    tx,
                    { id: input.id, organizationId: ctx.organizationScope.organizationId, name: input.name },
                    currentProperty.legacyNoteId,
                    input.notes,
                    ctx.session?.user,
                  );
            const updatedProperty = await tx.property.update({
              where: { id: input.id },
              select: propertySelect,
              data: {
                name: input.name,
                ...(input.status === undefined ? {} : { status: input.status }),
                line1: input.address.line1,
                line2: input.address.line2 ?? null,
                city: input.address.city,
                region: input.address.region,
                postalCode: input.address.postalCode,
                propertyType: input.propertyType,
                tags: { set: input.tagIds.map((id) => ({ id })) },
                contactName: input.contactName ?? null,
                contactEmail: input.contactEmail ?? null,
                contactPhone: input.contactPhone ?? null,
                contactAddress: input.contactAddress ?? null,
                ...legacyNote,
                unitCount: input.unitCount,
              },
            });
            const existingUnits = await tx.unit.findMany({
              where: { propertyId: input.id },
              select: { id: true },
            });
            const existingUnitIds = new Set(existingUnits.map((unit) => unit.id));
            const submittedExistingUnitIds = input.units
              .map((unit) => unit.id)
              .filter((unitId): unitId is number => Boolean(unitId && existingUnitIds.has(unitId)));
            const removedUnitIds = existingUnits
              .map((unit) => unit.id)
              .filter((unitId) => !submittedExistingUnitIds.includes(unitId));

            if (removedUnitIds.length > 0) {
              const [lease, maintenanceTicket, note] = await Promise.all([
                tx.lease.findFirst({ where: { unitId: { in: removedUnitIds } }, select: { id: true } }),
                tx.maintenanceTicketUnit.findFirst({
                  where: { unitId: { in: removedUnitIds } },
                  select: { ticketId: true },
                }),
                tx.note.findFirst({ where: { unitId: { in: removedUnitIds } }, select: { id: true } }),
              ]);
              if (lease || maintenanceTicket || note) {
                throw new TRPCError({
                  code: "CONFLICT",
                  message: "Units with history cannot be deleted. Retain the unit to preserve its records.",
                });
              }
            }

            await tx.unit.deleteMany({
              where: {
                propertyId: input.id,
                id: { notIn: submittedExistingUnitIds },
              },
            });

            await Promise.all(
              input.units.map(async (unit) => {
                if (unit.id && existingUnitIds.has(unit.id)) {
                  await tx.unitUtility.deleteMany({
                    where: { unitId: unit.id },
                  });
                  await tx.unitAmenity.deleteMany({ where: { unitId: unit.id } });
                  await tx.unit.update({
                    where: { id: unit.id },
                    data: getUnitUpdateData(unit),
                  });
                  return;
                }

                await tx.unit.create({
                  data: getUnitCreateData(input.id, unit),
                });
              }),
            );
            return updatedProperty;
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        )
        .catch((error: unknown) => {
          if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") {
            throw new TRPCError({ code: "CONFLICT", message: "The property changed. Please try again." });
          }
          throw error;
        });

      return withPropertyNotes(property);
    }),
  /** Archives a property while preserving existing leases and receivables. */
  archive: principalPermissionProcedure("properties", "archive")
    .input(propertyByIdInputSchema)
    .mutation(async ({ ctx, input }) => {
      await ctx.prisma.property.findFirstOrThrow({
        where: { id: input.id, organizationId: ctx.organizationScope.organizationId },
      });
      return ctx.prisma.property
        .update({
          where: { id: input.id },
          select: propertySelect,
          data: { status: "archived" },
        })
        .then(withPropertyNotes);
    }),
  /** Marks a property as inactive. */
  inactivate: principalPermissionProcedure("properties", "archive")
    .input(propertyStatusInputSchema)
    .mutation(async ({ ctx, input }) => {
      await ctx.prisma.property.findFirstOrThrow({
        where: { id: input.id, organizationId: ctx.organizationScope.organizationId },
      });
      return ctx.prisma.property
        .update({
          where: { id: input.id },
          select: propertySelect,
          data: { status: "archived" },
        })
        .then(withPropertyNotes);
    }),
  /** Restores an archived property to active status. */
  reactivate: principalPermissionProcedure("properties", "archive")
    .input(propertyStatusInputSchema)
    .mutation(async ({ ctx, input }) => {
      await ctx.prisma.property.findFirstOrThrow({
        where: { id: input.id, organizationId: ctx.organizationScope.organizationId },
      });
      return ctx.prisma.property
        .update({
          where: { id: input.id },
          select: propertySelect,
          data: { status: "active" },
        })
        .then(withPropertyNotes);
    }),
  /** Permanently deletes a property without financial history and its related operational records. */
  delete: principalPermissionProcedure("properties", "delete")
    .input(propertyByIdInputSchema)
    .mutation(async ({ ctx, input }) => {
      await requirePrincipalPermission(ctx, "units", "delete");
      try {
        const property = await ctx.prisma.$transaction(
          async (tx) => {
            const property = await tx.property.findFirstOrThrow({
              where: { id: input.id, organizationId: ctx.organizationScope.organizationId },
              select: propertySelect,
            });

            const [lease, invoice, application, maintenanceTicket, note, unitNote, activityEvent] = await Promise.all([
              tx.lease.findFirst({ where: { propertyId: input.id }, select: { id: true } }),
              tx.invoice.findFirst({
                where: { organizationId: ctx.organizationScope.organizationId, propertyId: input.id },
                select: { id: true },
              }),
              tx.application.findFirst({ where: { propertyId: input.id }, select: { id: true } }),
              tx.maintenanceTicket.findFirst({ where: { propertyId: input.id }, select: { id: true } }),
              tx.note.findFirst({ where: { propertyId: input.id }, select: { id: true } }),
              tx.note.findFirst({ where: { unit: { propertyId: input.id } }, select: { id: true } }),
              tx.activityEvent.findFirst({ where: { propertyId: input.id }, select: { id: true } }),
            ]);
            if (lease || invoice || application || maintenanceTicket || note || unitNote || activityEvent) {
              throw new TRPCError({
                code: "CONFLICT",
                message: "Properties with history cannot be deleted. Archive the property instead.",
              });
            }

            await tx.maintenanceTicket.deleteMany({ where: { propertyId: input.id } });
            await tx.application.deleteMany({ where: { propertyId: input.id } });
            await tx.lease.deleteMany({ where: { propertyId: input.id } });
            await tx.unit.deleteMany({ where: { propertyId: input.id } });
            await tx.property.delete({ where: { id: input.id } });

            return property;
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        );

        return withPropertyNotes(property);
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") {
          throw new TRPCError({ code: "CONFLICT", message: "The property changed. Please try again." });
        }
        throw error;
      }
    }),
  /** Updates the notes stored on a property. */
  updateNotes: principalPermissionProcedure("property_notes", "edit")
    .input(propertyNotesInputSchema)
    .mutation(async ({ ctx, input }) => {
      await requirePrincipalPermission(ctx, "properties", "view");
      await ctx.prisma.property.findFirstOrThrow({
        where: { id: input.id, organizationId: ctx.organizationScope.organizationId },
      });
      const property = await ctx.prisma.$transaction(async (tx) => {
        const currentProperty = await tx.property.findUniqueOrThrow({
          where: { id: input.id },
          select: { legacyNoteId: true, name: true },
        });

        const legacyNote = await synchronizePropertyLegacyNote(
          tx,
          { id: input.id, organizationId: ctx.organizationScope.organizationId, name: currentProperty.name },
          currentProperty.legacyNoteId,
          input.notes,
          ctx.session?.user,
        );

        return tx.property.update({
          where: { id: input.id },
          select: propertySelect,
          data: legacyNote,
        });
      });

      return withPropertyNotes(property);
    }),
});
