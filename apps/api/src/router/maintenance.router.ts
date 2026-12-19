import {
  createMaintenanceTicketInputSchema,
  maintenanceAttachmentByIdInputSchema,
  maintenanceImageUploadCompleteInputSchema,
  maintenanceImageUploadInputSchema,
  maintenanceTicketByIdInputSchema,
  updateMaintenanceTicketStatusInputSchema,
  updateMaintenanceTicketInputSchema,
} from "@parcelis/schemas";
import { queueMaintenanceTicketCreatedWebhook } from "@parcelis/db";
import { TRPCError } from "@trpc/server";
import {
  createMaintenanceImageDownloadUrl,
  createMaintenanceImageUploadUrl,
  deleteMaintenanceImageObject,
} from "../modules/object-storage.config";
import { getRolePermissions, requireNotePermission } from "../modules/permissions";
import { router } from "./trpc";
import { recordMaintenanceStatusEvent } from "../modules/activity-events";
import { verifyImageUpload } from "../modules/image-upload";
import { permissionProcedure } from "./procedures";

export const maintenanceRouter = router({
  filterOptions: permissionProcedure("maintenance", "view").query(({ ctx }) =>
    ctx.prisma.property.findMany({
      where: { organizationId: ctx.organization.organizationId },
      orderBy: { name: "asc" },
      select: {
        id: true,
        name: true,
        units: {
          orderBy: { name: "asc" },
          select: { id: true, name: true },
        },
      },
    }),
  ),
  list: permissionProcedure("maintenance", "view").query(({ ctx }) =>
    ctx.prisma.maintenanceTicket.findMany({
      where: { organizationId: ctx.organization.organizationId, archivedAt: null },
      orderBy: [{ openedOn: "desc" }, { id: "desc" }],
      include: {
        category: { select: { id: true, label: true } },
        property: { select: { id: true, name: true } },
        units: { include: { unit: { select: { id: true, name: true } } } },
      },
    }),
  ),
  byId: permissionProcedure("maintenance", "view")
    .input(maintenanceTicketByIdInputSchema)
    .query(async ({ ctx, input }) => {
      const permissions = await getRolePermissions(ctx.prisma, ctx.user.role);
      const ticket = await ctx.prisma.maintenanceTicket.findFirst({
        where: { id: input.id, organizationId: ctx.organization.organizationId },
        include: {
          category: { select: { id: true, label: true } },
          property: { select: { id: true, name: true, city: true, region: true } },
          units: { include: { unit: { select: { id: true, name: true } } } },
          attachments: { orderBy: { createdAt: "desc" } },
          requestedByTenant: { select: { firstName: true, lastName: true } },
          requestedByLandlord: { select: { firstName: true, lastName: true } },
        },
      });
      if (!ticket) return null;

      return {
        ...ticket,
        requestedByTenant: permissions.tenants.view ? ticket.requestedByTenant : null,
        attachments: await Promise.all(
          ticket.attachments.map(async (attachment) => ({
            ...attachment,
            imageUrl: await createMaintenanceImageDownloadUrl(attachment.objectKey),
          })),
        ),
      };
    }),
  createImageUploadUrl: permissionProcedure("maintenance", "edit")
    .input(maintenanceImageUploadInputSchema)
    .mutation(async ({ ctx, input }) => {
      await ctx.prisma.maintenanceTicket.findFirstOrThrow({
        where: { id: input.id, organizationId: ctx.organization.organizationId },
        select: { id: true },
      });
      return createMaintenanceImageUploadUrl(input.contentType, ctx.organization.organizationId, input.id);
    }),
  completeImageUpload: permissionProcedure("maintenance", "edit")
    .input(maintenanceImageUploadCompleteInputSchema)
    .mutation(async ({ ctx, input }) => {
      const expectedObjectKeyPrefix = `organizations/${ctx.organization.organizationId}/maintenance/${input.id}/images/`;
      if (!input.objectKey.startsWith(expectedObjectKeyPrefix)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "The image must belong to the selected maintenance ticket.",
        });
      }
      await verifyImageUpload(input.objectKey);
      await ctx.prisma.maintenanceTicket.findFirstOrThrow({
        where: { id: input.id, organizationId: ctx.organization.organizationId },
      });
      return ctx.prisma.maintenanceAttachment.create({
        data: {
          ticketId: input.id,
          objectKey: input.objectKey,
          fileName: input.fileName,
          contentType: input.contentType,
        },
      });
    }),
  deleteImage: permissionProcedure("maintenance", "edit")
    .input(maintenanceAttachmentByIdInputSchema)
    .mutation(async ({ ctx, input }) => {
      const attachment = await ctx.prisma.maintenanceAttachment.findFirstOrThrow({
        where: { id: input.id, ticket: { organizationId: ctx.organization.organizationId } },
      });
      await ctx.prisma.maintenanceAttachment.delete({ where: { id: input.id } });
      await deleteMaintenanceImageObject(attachment.objectKey);
      return attachment;
    }),
  updateStatus: permissionProcedure("maintenance", "edit")
    .input(updateMaintenanceTicketStatusInputSchema)
    .mutation(async ({ ctx, input }) => {
      if (input.noteBody) {
        await requireNotePermission(ctx.prisma, ctx.user.role, { maintenanceTicketId: input.id }, "create");
      }
      const currentTicket = await ctx.prisma.maintenanceTicket.findFirstOrThrow({
        where: { id: input.id, organizationId: ctx.organization.organizationId },
        select: { id: true, organizationId: true, propertyId: true, ticketNumber: true, title: true, status: true },
      });

      if (input.status === "resolved") {
        const recentNote = await ctx.prisma.note.findFirst({
          where: {
            maintenanceTicketId: input.id,
            createdAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) },
          },
          select: { id: true },
        });
        const noteBody = input.noteBody;
        if (!recentNote && !noteBody) {
          throw new Error("A maintenance note from the last 24 hours is required before resolving this ticket.");
        }
        if (!recentNote && noteBody) {
          return ctx.prisma.$transaction(async (tx) => {
            const ticket = await tx.maintenanceTicket.update({
              where: { id: input.id },
              data: { status: input.status },
            });
            await tx.note.create({ data: { maintenanceTicketId: input.id, body: noteBody } });
            await tx.note.create({ data: { maintenanceTicketId: input.id, body: "Ticket Resolved" } });
            await recordMaintenanceStatusEvent(tx, currentTicket, currentTicket.status, input.status);
            return ticket;
          });
        }
      }

      if (currentTicket.status === "resolved" && input.status === "in_progress") {
        return ctx.prisma.$transaction(async (tx) => {
          const ticket = await tx.maintenanceTicket.update({
            where: { id: input.id },
            data: { status: input.status },
          });
          await tx.note.create({ data: { maintenanceTicketId: input.id, body: "Ticket Reopened" } });
          await recordMaintenanceStatusEvent(tx, currentTicket, currentTicket.status, input.status);
          return ticket;
        });
      }

      if (input.status === "canceled") {
        const noteBody = input.noteBody;
        if (!noteBody) {
          throw new Error("A cancellation note is required before canceling this ticket.");
        }

        return ctx.prisma.$transaction(async (tx) => {
          const ticket = await tx.maintenanceTicket.update({
            where: { id: input.id },
            data: { status: input.status },
          });
          await tx.note.create({ data: { maintenanceTicketId: input.id, body: noteBody } });
          await recordMaintenanceStatusEvent(tx, currentTicket, currentTicket.status, input.status);
          return ticket;
        });
      }

      return ctx.prisma.$transaction(async (tx) => {
        const ticket = await tx.maintenanceTicket.update({ where: { id: input.id }, data: { status: input.status } });
        if (currentTicket.status !== input.status && input.status === "resolved") {
          await tx.note.create({ data: { maintenanceTicketId: input.id, body: "Ticket Resolved" } });
        }
        await recordMaintenanceStatusEvent(tx, currentTicket, currentTicket.status, input.status);
        return ticket;
      });
    }),
  update: permissionProcedure("maintenance", "edit")
    .input(updateMaintenanceTicketInputSchema)
    .mutation(async ({ ctx, input }) => {
      await ctx.prisma.maintenanceTicket.findFirstOrThrow({
        where: { id: input.id, organizationId: ctx.organization.organizationId },
      });
      const [property, category] = await Promise.all([
        ctx.prisma.property.findFirst({
          where: { id: input.propertyId, organizationId: ctx.organization.organizationId },
          select: { id: true },
        }),
        ctx.prisma.maintenanceCategory.findFirst({
          where: { id: input.categoryId, organizationId: ctx.organization.organizationId },
          select: { id: true },
        }),
      ]);
      if (!property) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Selected property must belong to the active organization.",
        });
      }
      if (!category) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Selected category must belong to the active organization.",
        });
      }

      const priority = input.isUrgent ? "urgent" : input.priority;
      const units = await ctx.prisma.unit.findMany({
        where: {
          id: { in: input.unitIds },
          propertyId: input.propertyId,
          property: { organizationId: ctx.organization.organizationId },
        },
        select: { id: true, name: true },
      });
      if (units.length !== input.unitIds.length) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Selected units must belong to the chosen property." });
      }

      if (input.requestedByType === "tenant") {
        const tenantLease = await ctx.prisma.lease.findFirst({
          where: {
            tenantId: input.requestedById,
            propertyId: input.propertyId,
            organizationId: ctx.organization.organizationId,
            unitLabel: input.unitIds.length ? { in: units.map((unit) => unit.name) } : undefined,
            status: { in: ["active", "notice"] },
          },
          select: { id: true },
        });
        if (!tenantLease) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "The selected tenant is not assigned to the selected unit.",
          });
        }
      } else {
        const landlord = await ctx.prisma.landlord.findFirst({
          where: { id: input.requestedById, organizationId: ctx.organization.organizationId },
          select: { id: true },
        });
        if (!landlord) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Selected landlord must belong to the active organization.",
          });
        }
      }

      return ctx.prisma.maintenanceTicket.update({
        where: { id: input.id },
        data: {
          propertyId: input.propertyId,
          title: input.ticketTitle,
          description: input.description || null,
          categoryId: input.categoryId,
          isUrgent: priority === "urgent",
          priority,
          consentToEnter: input.consentToEnter,
          requestedByType: input.requestedByType,
          requestedByTenantId: input.requestedByType === "tenant" ? input.requestedById : null,
          requestedByLandlordId: input.requestedByType === "landlord" ? input.requestedById : null,
          unitLabel: units.length === 1 ? (units[0]?.name ?? null) : null,
          units: { deleteMany: {}, create: units.map((unit) => ({ unitId: unit.id })) },
        },
      });
    }),
  archive: permissionProcedure("maintenance", "archive")
    .input(maintenanceTicketByIdInputSchema)
    .mutation(async ({ ctx, input }) => {
      await ctx.prisma.maintenanceTicket.findFirstOrThrow({
        where: { id: input.id, organizationId: ctx.organization.organizationId },
      });
      return ctx.prisma.maintenanceTicket.update({ where: { id: input.id }, data: { archivedAt: new Date() } });
    }),
  delete: permissionProcedure("maintenance", "delete")
    .input(maintenanceTicketByIdInputSchema)
    .mutation(async ({ ctx, input }) => {
      const attachments = await ctx.prisma.maintenanceAttachment.findMany({
        where: { ticketId: input.id, ticket: { organizationId: ctx.organization.organizationId } },
        select: { objectKey: true },
      });
      await ctx.prisma.maintenanceTicket.findFirstOrThrow({
        where: { id: input.id, organizationId: ctx.organization.organizationId },
      });
      const ticket = await ctx.prisma.maintenanceTicket.delete({ where: { id: input.id } });
      await Promise.all(attachments.map((attachment) => deleteMaintenanceImageObject(attachment.objectKey)));
      return ticket;
    }),
  create: permissionProcedure("maintenance", "create")
    .input(createMaintenanceTicketInputSchema)
    .mutation(async ({ ctx, input }) => {
      const priority = input.isUrgent ? "urgent" : input.priority;
      const units = await ctx.prisma.unit.findMany({
        where: {
          id: { in: input.unitIds },
          propertyId: input.propertyId,
          property: { organizationId: ctx.organization.organizationId },
        },
        select: { id: true, name: true },
      });
      if (units.length !== input.unitIds.length) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Selected units must belong to the chosen property." });
      }

      if (input.requestedByType === "tenant") {
        const tenantLease = await ctx.prisma.lease.findFirst({
          where: {
            tenantId: input.requestedById,
            propertyId: input.propertyId,
            organizationId: ctx.organization.organizationId,
            unitLabel: input.unitIds.length ? { in: units.map((unit) => unit.name) } : undefined,
            status: { in: ["active", "notice"] },
          },
          select: { id: true },
        });
        if (!tenantLease) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "The selected tenant is not assigned to the selected unit.",
          });
        }
      } else {
        await ctx.prisma.landlord.findFirstOrThrow({
          where: { id: input.requestedById, organizationId: ctx.organization.organizationId },
          select: { id: true },
        });
      }

      const organizationId = ctx.organization.organizationId;
      return ctx.prisma.$transaction(async (tx) => {
        const ticket = await tx.maintenanceTicket.create({
          data: {
            organizationId,
            propertyId: input.propertyId,
            title: input.ticketTitle,
            description: input.description || null,
            categoryId: input.categoryId,
            isUrgent: priority === "urgent",
            priority,
            consentToEnter: input.consentToEnter,
            requestedByType: input.requestedByType,
            requestedByTenantId: input.requestedByType === "tenant" ? input.requestedById : null,
            requestedByLandlordId: input.requestedByType === "landlord" ? input.requestedById : null,
            unitLabel: units.length === 1 ? (units[0]?.name ?? null) : null,
            units: { create: units.map((unit) => ({ unitId: unit.id })) },
          },
        });
        await queueMaintenanceTicketCreatedWebhook(tx, organizationId, {
          id: ticket.id,
          ticketNumber: ticket.ticketNumber,
          title: ticket.title,
          propertyId: ticket.propertyId,
          unitIds: units.map((unit) => unit.id).sort((left, right) => left - right),
          categoryId: ticket.categoryId,
          priority: ticket.priority,
          status: ticket.status,
          createdAt: ticket.createdAt.toISOString(),
        });
        return ticket;
      });
    }),
});
