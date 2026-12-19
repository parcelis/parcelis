import {
  createNoteInputSchema,
  deleteNoteInputSchema,
  noteListInputSchema,
  updateNoteInputSchema,
} from "@parcelis/schemas";
import { requireNotePermission } from "../modules/permissions";
import { organizationProcedure as publicProcedure, router } from "./trpc";
import {
  recordInvoiceActivity,
  recordMaintenanceNoteActivity,
  recordPropertyNoteActivity,
} from "../modules/activity-events";

export const notesRouter = router({
  /** Lists the notes attached to one record. */
  list: publicProcedure.input(noteListInputSchema).query(async ({ ctx, input }) => {
    const { limit, ...subject } = input;
    await requireNotePermission(ctx.prisma, ctx.user.role, subject, "view");

    return ctx.prisma.note.findMany({
      where: {
        ...subject,
        OR: [
          { property: { organizationId: ctx.organization.organizationId } },
          { tenant: { organizationId: ctx.organization.organizationId } },
          { unit: { property: { organizationId: ctx.organization.organizationId } } },
          { maintenanceTicket: { organizationId: ctx.organization.organizationId } },
          { application: { organizationId: ctx.organization.organizationId } },
          { invoice: { organizationId: ctx.organization.organizationId } },
          { lease: { organizationId: ctx.organization.organizationId } },
        ],
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit,
      select: { id: true, body: true, createdAt: true, updatedAt: true },
    });
  }),
  /** Adds an internal note to one record. */
  create: publicProcedure.input(createNoteInputSchema).mutation(async ({ ctx, input }) => {
    await requireNotePermission(ctx.prisma, ctx.user.role, input, "create");
    if ("propertyId" in input) {
      return ctx.prisma.$transaction(async (tx) => {
        const property = await tx.property.findFirstOrThrow({
          where: { id: input.propertyId, organizationId: ctx.organization.organizationId },
          select: { id: true, organizationId: true, name: true },
        });
        const note = await tx.note.create({
          data: input,
          select: { id: true, body: true, createdAt: true, updatedAt: true },
        });
        await recordPropertyNoteActivity(tx, property, "property.note_added", note.id, ctx.user);
        return note;
      });
    } else if ("tenantId" in input) {
      await ctx.prisma.tenant.findFirstOrThrow({
        where: { id: input.tenantId, organizationId: ctx.organization.organizationId },
      });
    } else if ("unitId" in input) {
      await ctx.prisma.unit.findFirstOrThrow({
        where: { id: input.unitId, property: { organizationId: ctx.organization.organizationId } },
      });
    } else if ("applicationId" in input) {
      await ctx.prisma.application.findFirstOrThrow({
        where: { id: input.applicationId, organizationId: ctx.organization.organizationId },
      });
    } else if ("leaseId" in input) {
      await ctx.prisma.lease.findFirstOrThrow({
        where: { id: input.leaseId, organizationId: ctx.organization.organizationId },
      });
    } else if ("invoiceId" in input) {
      return ctx.prisma.$transaction(async (tx) => {
        const invoice = await tx.invoice.findFirstOrThrow({
          where: { id: input.invoiceId, organizationId: ctx.organization.organizationId },
          select: { id: true, invoiceNumber: true, organizationId: true, propertyId: true },
        });
        const note = await tx.note.create({
          data: input,
          select: { id: true, body: true, createdAt: true, updatedAt: true },
        });
        await recordInvoiceActivity(tx, invoice, "invoice.note_added", { noteId: note.id }, ctx.user);
        return note;
      });
    } else {
      return ctx.prisma.$transaction(async (tx) => {
        const ticket = await tx.maintenanceTicket.findFirstOrThrow({
          where: { id: input.maintenanceTicketId, organizationId: ctx.organization.organizationId },
        });
        const note = await tx.note.create({
          data: input,
          select: { id: true, body: true, createdAt: true, updatedAt: true },
        });
        await recordMaintenanceNoteActivity(tx, ticket, "maintenance.note_added", note.id, ctx.user);
        return note;
      });
    }
    return ctx.prisma.note.create({
      data: input,
      select: { id: true, body: true, createdAt: true, updatedAt: true },
    });
  }),
  /** Updates an internal note. */
  update: publicProcedure.input(updateNoteInputSchema).mutation(async ({ ctx, input }) => {
    const existingNote = await ctx.prisma.note.findFirstOrThrow({
      where: {
        id: input.id,
        OR: [
          { property: { organizationId: ctx.organization.organizationId } },
          { tenant: { organizationId: ctx.organization.organizationId } },
          { unit: { property: { organizationId: ctx.organization.organizationId } } },
          { maintenanceTicket: { organizationId: ctx.organization.organizationId } },
          { application: { organizationId: ctx.organization.organizationId } },
          { invoice: { organizationId: ctx.organization.organizationId } },
          { lease: { organizationId: ctx.organization.organizationId } },
        ],
      },
      select: {
        propertyId: true,
        unitId: true,
        tenantId: true,
        maintenanceTicketId: true,
        applicationId: true,
        invoiceId: true,
        leaseId: true,
      },
    });
    await requireNotePermission(ctx.prisma, ctx.user.role, existingNote, "edit");
    return ctx.prisma.$transaction(async (tx) => {
      const { propertyId, tenantId, ...note } = await tx.note.update({
        where: { id: input.id },
        data: { body: input.body },
        select: {
          id: true,
          body: true,
          propertyId: true,
          tenantId: true,
          createdAt: true,
          updatedAt: true,
        },
      });

      if (propertyId !== null) {
        await tx.property.updateMany({
          where: { id: propertyId, legacyNoteId: note.id },
          data: { legacyNotes: note.body },
        });
      } else if (tenantId !== null) {
        await tx.tenant.updateMany({
          where: { id: tenantId, legacyNoteId: note.id },
          data: { legacyNotes: note.body },
        });
      }

      if (existingNote.maintenanceTicketId) {
        const ticket = await tx.maintenanceTicket.findFirstOrThrow({
          where: { id: existingNote.maintenanceTicketId, organizationId: ctx.organization.organizationId },
        });
        await recordMaintenanceNoteActivity(tx, ticket, "maintenance.note_updated", input.id, ctx.user);
      }

      if (existingNote.propertyId !== null) {
        const property = await tx.property.findFirstOrThrow({
          where: { id: existingNote.propertyId, organizationId: ctx.organization.organizationId },
          select: { id: true, organizationId: true, name: true },
        });
        await recordPropertyNoteActivity(tx, property, "property.note_updated", input.id, ctx.user);
      }

      if (existingNote.invoiceId) {
        const invoice = await tx.invoice.findFirstOrThrow({
          where: { id: existingNote.invoiceId, organizationId: ctx.organization.organizationId },
          select: { id: true, invoiceNumber: true, organizationId: true, propertyId: true },
        });
        await recordInvoiceActivity(tx, invoice, "invoice.note_updated", { noteId: input.id }, ctx.user);
      }

      return note;
    });
  }),
  /** Deletes an internal note. */
  delete: publicProcedure.input(deleteNoteInputSchema).mutation(async ({ ctx, input }) => {
    const existingNote = await ctx.prisma.note.findFirstOrThrow({
      where: {
        id: input.id,
        OR: [
          { property: { organizationId: ctx.organization.organizationId } },
          { tenant: { organizationId: ctx.organization.organizationId } },
          { unit: { property: { organizationId: ctx.organization.organizationId } } },
          { maintenanceTicket: { organizationId: ctx.organization.organizationId } },
          { application: { organizationId: ctx.organization.organizationId } },
          { invoice: { organizationId: ctx.organization.organizationId } },
          { lease: { organizationId: ctx.organization.organizationId } },
        ],
      },
      select: {
        propertyId: true,
        unitId: true,
        tenantId: true,
        maintenanceTicketId: true,
        applicationId: true,
        invoiceId: true,
        leaseId: true,
      },
    });
    await requireNotePermission(ctx.prisma, ctx.user.role, existingNote, "delete");
    return ctx.prisma.$transaction(async (tx) => {
      const note = await tx.note.findUniqueOrThrow({
        where: { id: input.id },
        select: {
          legacyProperty: { select: { id: true } },
          legacyTenant: { select: { id: true } },
        },
      });

      const deletedNote = await tx.note.delete({ where: { id: input.id } });

      if (note.legacyProperty) {
        await tx.property.updateMany({
          where: { id: note.legacyProperty.id },
          data: { legacyNotes: null },
        });
      } else if (note.legacyTenant) {
        await tx.tenant.updateMany({
          where: { id: note.legacyTenant.id },
          data: { legacyNotes: null },
        });
      }

      if (existingNote.maintenanceTicketId) {
        const ticket = await tx.maintenanceTicket.findFirstOrThrow({
          where: { id: existingNote.maintenanceTicketId, organizationId: ctx.organization.organizationId },
        });
        await recordMaintenanceNoteActivity(tx, ticket, "maintenance.note_deleted", input.id, ctx.user);
      }

      if (existingNote.propertyId !== null) {
        const property = await tx.property.findFirstOrThrow({
          where: { id: existingNote.propertyId, organizationId: ctx.organization.organizationId },
          select: { id: true, organizationId: true, name: true },
        });
        await recordPropertyNoteActivity(tx, property, "property.note_deleted", input.id, ctx.user);
      }

      if (existingNote.invoiceId) {
        const invoice = await tx.invoice.findFirstOrThrow({
          where: { id: existingNote.invoiceId, organizationId: ctx.organization.organizationId },
          select: { id: true, invoiceNumber: true, organizationId: true, propertyId: true },
        });
        await recordInvoiceActivity(tx, invoice, "invoice.note_deleted", { noteId: input.id }, ctx.user);
      }

      return deletedNote;
    });
  }),
});
