import { LeaseStatus, Prisma } from "@parcelis/db";

import { isActiveMaintenanceTicketStatus } from "@parcelis/schemas";

import { recordPropertyNoteActivity } from "../modules/activity-events";

export const propertySelect = {
  id: true,
  name: true,
  line1: true,
  line2: true,
  city: true,
  region: true,
  postalCode: true,
  propertyType: true,
  imageObjectKey: true,
  tags: { select: { id: true, label: true, sortOrder: true } },
  contactName: true,
  contactEmail: true,
  contactPhone: true,
  contactAddress: true,
  legacyNotes: true,
  legacyNoteId: true,
  unitCount: true,
  occupiedUnits: true,
  status: true,
} as const;

export function withPropertyNotes<T extends { legacyNotes: string | null }>(property: T) {
  return { ...property, notes: property.legacyNotes };
}

export function getPropertyUnitMetrics(
  units: { id: number; archivedAt: Date | null }[],
  leases: { unitId: number | null; status: LeaseStatus }[],
) {
  const activeUnitIds = new Set(units.filter((unit) => !unit.archivedAt).map((unit) => unit.id));
  const occupiedUnitIds = new Set<number>();
  for (const lease of leases) {
    if (
      lease.unitId !== null &&
      activeUnitIds.has(lease.unitId) &&
      (lease.status === LeaseStatus.active || lease.status === LeaseStatus.notice)
    ) {
      occupiedUnitIds.add(lease.unitId);
    }
  }
  return { actualUnitCount: activeUnitIds.size, occupiedUnitIds };
}

export async function synchronizePropertyLegacyNote(
  tx: Prisma.TransactionClient,
  property: { id: number; organizationId: number; name: string },
  legacyNoteId: number | null,
  notes: string | undefined,
  actor?: { id: string | number; name: string },
) {
  const propertyId = property.id;
  const body = notes?.trim() || null;

  if (!body) {
    if (legacyNoteId) {
      const deleted = await tx.note.deleteMany({ where: { id: legacyNoteId, propertyId } });
      if (deleted.count) {
        await recordPropertyNoteActivity(tx, property, "property.note_deleted", legacyNoteId, actor);
      }
    }
    return { legacyNoteId: null, legacyNotes: null };
  }

  if (legacyNoteId) {
    const existingNote = await tx.note.findFirst({
      where: { id: legacyNoteId, propertyId },
      select: { body: true },
    });
    if (existingNote?.body === body) return { legacyNoteId, legacyNotes: body };
    const updatedNote = await tx.note.updateMany({
      where: { id: legacyNoteId, propertyId },
      data: { body },
    });
    if (updatedNote.count) {
      await recordPropertyNoteActivity(tx, property, "property.note_updated", legacyNoteId, actor);
      return { legacyNoteId, legacyNotes: body };
    }
  }

  const legacyNote = await tx.note.create({
    data: { propertyId, body },
    select: { id: true },
  });
  await recordPropertyNoteActivity(tx, property, "property.note_added", legacyNote.id, actor);
  return { legacyNoteId: legacyNote.id, legacyNotes: body };
}

export function withOperatingMetrics<
  T extends {
    leases: Array<{
      monthlyRentCents: number | null;
      amountOverdueCents: number;
      endsOn: Date | null;
      status: string;
      unitLabel: string;
    }>;
    maintenanceTickets: Array<{
      priority: string;
      status: string;
      unitLabel: string | null;
    }>;
  },
>(property: T) {
  const now = new Date();
  const expiresBefore = new Date(now);
  expiresBefore.setDate(expiresBefore.getDate() + 90);
  const activeLeases = property.leases.filter((lease) => lease.status === "active" || lease.status === "notice");
  const openMaintenanceTickets = property.maintenanceTickets.filter((ticket) =>
    isActiveMaintenanceTicketStatus(ticket.status),
  ).length;
  const urgentMaintenanceTickets = property.maintenanceTickets.filter(
    (ticket) => ticket.priority === "urgent" && isActiveMaintenanceTicketStatus(ticket.status),
  ).length;

  return {
    ...property,
    monthlyRentCents: activeLeases.reduce((sum, lease) => sum + (lease.monthlyRentCents ?? 0), 0),
    amountOverdueCents: property.leases.reduce((sum, lease) => sum + lease.amountOverdueCents, 0),
    expiringLeases90Days: activeLeases.filter(
      (lease) => lease.endsOn !== null && lease.endsOn >= now && lease.endsOn <= expiresBefore,
    ).length,
    openMaintenanceTickets,
    urgentMaintenanceTickets,
  };
}
