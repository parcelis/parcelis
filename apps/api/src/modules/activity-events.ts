import { ActivitySubjectType, MaintenanceTicketStatus, Prisma } from "@parcelis/db";

import { formatInvoiceNumber, formatMaintenanceTicketNumber } from "@parcelis/schemas";

import { getActivityActor } from "./activity-actor";

export function maintenanceStatusAction(previousStatus: MaintenanceTicketStatus, nextStatus: MaintenanceTicketStatus) {
  if (previousStatus === "new" && nextStatus === "in_progress") return "maintenance.acknowledged";
  if (previousStatus === "resolved" && nextStatus === "in_progress") return "maintenance.reopened";
  if (nextStatus === "resolved") return "maintenance.resolved";
  if (nextStatus === "canceled") return "maintenance.canceled";
  return "maintenance.status_changed";
}

export async function recordActivityEvent(
  tx: Prisma.TransactionClient,
  data: Omit<Prisma.ActivityEventUncheckedCreateInput, "actorId" | "actorLabel">,
  actor?: { id: string | number; name: string },
) {
  const resolvedActor = getActivityActor() ?? actor;
  await tx.activityEvent.create({
    data: {
      ...data,
      actorId: resolvedActor ? String(resolvedActor.id) : null,
      actorLabel: resolvedActor?.name ?? null,
    },
  });
}

export async function recordMaintenanceStatusEvent(
  tx: Prisma.TransactionClient,
  ticket: { id: number; organizationId: number; propertyId: number; ticketNumber: number; title: string },
  previousStatus: MaintenanceTicketStatus,
  nextStatus: MaintenanceTicketStatus,
  actor?: { id: string | number; name: string },
) {
  if (previousStatus === nextStatus) return;

  await recordActivityEvent(
    tx,
    {
      organizationId: ticket.organizationId,
      subjectType: ActivitySubjectType.maintenance_ticket,
      subjectId: ticket.id,
      subjectLabel: ticket.title,
      subjectReference: formatMaintenanceTicketNumber(ticket.ticketNumber),
      propertyId: ticket.propertyId,
      action: maintenanceStatusAction(previousStatus, nextStatus),
      previousStatus,
      nextStatus,
    },
    actor,
  );
}

export async function recordMaintenanceNoteActivity(
  tx: Prisma.TransactionClient,
  ticket: { id: number; organizationId: number; propertyId: number; ticketNumber: number; title: string },
  action: "maintenance.note_added" | "maintenance.note_updated" | "maintenance.note_deleted",
  noteId: number,
  actor: { id: string | number; name: string },
) {
  await recordActivityEvent(
    tx,
    {
      organizationId: ticket.organizationId,
      subjectType: ActivitySubjectType.maintenance_ticket,
      subjectId: ticket.id,
      subjectLabel: ticket.title,
      subjectReference: formatMaintenanceTicketNumber(ticket.ticketNumber),
      propertyId: ticket.propertyId,
      action,
      metadata: { noteId },
    },
    actor,
  );
}

export async function recordPropertyNoteActivity(
  tx: Prisma.TransactionClient,
  property: { id: number; organizationId: number; name: string },
  action: "property.note_added" | "property.note_updated" | "property.note_deleted",
  noteId: number,
  actor?: { id: string | number; name: string },
) {
  await recordActivityEvent(
    tx,
    {
      organizationId: property.organizationId,
      subjectType: ActivitySubjectType.property,
      subjectId: property.id,
      subjectLabel: property.name,
      propertyId: property.id,
      action,
      metadata: { noteId },
    },
    actor,
  );
}

export async function recordInvoiceActivity(
  tx: Prisma.TransactionClient,
  invoice: { id: number; invoiceNumber: number; organizationId: number; propertyId: number },
  action: string,
  metadata?: Prisma.InputJsonValue,
  actor?: { id: string | number; name: string },
) {
  await recordActivityEvent(
    tx,
    {
      organizationId: invoice.organizationId,
      subjectType: ActivitySubjectType.invoice,
      subjectId: invoice.id,
      subjectLabel: `Invoice ${invoice.invoiceNumber}`,
      subjectReference: formatInvoiceNumber(invoice.invoiceNumber),
      propertyId: invoice.propertyId,
      action,
      metadata,
    },
    actor,
  );
}
