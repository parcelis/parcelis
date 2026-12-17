import { changeUnitArchiveState, requireAvailableLeaseUnit } from "../units/unit-lifecycle";
import { leaseOperationsRouter } from "./lease-operations.router";
import {
  lockOrganizationPartialPaymentPolicy,
  markInvoiceReceiptReconciliation,
  resolveLeasePartialPayments,
} from "../leases/partial-payments";
import {
  getReceivableStatus,
  summarizeInvoiceBalances,
  createManualInvoiceInputSchema,
  createInvoiceChargeInputSchema,
  updateInvoiceChargeInputSchema,
  deleteInvoiceChargeInputSchema,
  createPropertyInputSchema,
  createLeaseInputSchema,
  leaseByIdInputSchema,
  leaseAmendmentInputSchema,
  applyLeaseAmendmentInputSchema,
  outboxEventByIdInputSchema,
  outboxEventListInputSchema,
  leaseDraftUpdateInputSchema,
  leaseDraftFinalizeInputSchema,
  leaseDraftDataSchema,
  leaseDepositTermsSchema,
  planLeaseDeposits,
  leaseDraftCreateInputSchema,
  leaseDraftByKeyInputSchema,
  deleteInvoiceInputSchema,
  hasInvoicePaymentHistory,
  reverseInvoicePaymentInputSchema,
  invoiceByIdInputSchema,
  invoiceListInputSchema,
  recordInvoicePaymentInputSchema,
  recordInvoicePaymentsInputSchema,
  activityEventListInputSchema,
  isActiveMaintenanceTicketStatus,
  applicationByIdInputSchema,
  applicationStatusInputSchema,
  createApplicationInputSchema,
  reorderApplicationStatusesInputSchema,
  setApplicationStatusInputSchema,
  updateApplicationInputSchema,
  updateApplicationStatusInputSchema,
  createMaintenanceTicketInputSchema,
  maintenanceAttachmentByIdInputSchema,
  maintenanceImageUploadCompleteInputSchema,
  maintenanceImageUploadInputSchema,
  maintenanceTicketByIdInputSchema,
  updateMaintenanceTicketStatusInputSchema,
  updateMaintenanceTicketInputSchema,
  createTenantInputSchema,
  createTagInputSchema,
  createUnitInputSchema,
  createNoteInputSchema,
  deleteNoteInputSchema,
  noteListInputSchema,
  propertyByIdInputSchema,
  propertyImageUploadCompleteInputSchema,
  propertyImageUploadInputSchema,
  propertyNotesInputSchema,
  propertyStatusInputSchema,
  tenantByIdInputSchema,
  tenantImageUploadCompleteInputSchema,
  tenantImageResultSchema,
  tenantImageUploadInputSchema,
  tenantNotesInputSchema,
  updateEmergencyContactInputSchema,
  updateInvoiceInputSchema,
  updateTenantInputSchema,
  listUnitsInputSchema,
  type UnitDetailsInput,
  unitByIdInputSchema,
  updateUnitInputSchema,
  updateAmenityInputSchema,
  updateNoteInputSchema,
  updatePropertyInputSchema,
  createUserInputSchema,
  updateUserInputSchema,
  updateUserProfileByIdInputSchema,
  userProfileImageUploadCompleteInputSchema,
  userProfileImageUploadInputSchema,
  userAccountStatusInputSchema,
  deleteUserInputSchema,
  switchOrganizationInputSchema,
  supportsPermissionAction,
  updateOrganizationInputSchema,
  updateOrganizationLeasingSettingsInputSchema,
  saveOrganizationEmailSettingsInputSchema,
  imageUploadMaxSizeBytes,
  imageUploadMaxSizeMessage,
  organizationAvatarUploadCompleteInputSchema,
  organizationAvatarUploadInputSchema,
  deleteOrganizationAvatarInputSchema,
  updateRolePermissionsInputSchema,
  userRoleValues,
  type PermissionAction,
  type PermissionResource,
  formatInvoiceNumber,
  formatMaintenanceTicketNumber,
  planLeaseRentCharges,
  type LeaseRentPlanInput,
  type ApiTokenMetadata,
  listApiTokensInputSchema,
  listApiTokensOutputSchema,
  createApiTokenInputSchema,
  createApiTokenOutputSchema,
  revokeApiTokenInputSchema,
  apiTokenMetadataSchema,
} from "@parcelis/schemas";
import {
  ActivitySubjectType,
  installationRecordId,
  LeaseStatus,
  MaintenanceTicketStatus,
  Prisma,
  PrismaClient,
  UnitType,
  type UserRole,
  queueMaintenanceTicketCreatedWebhook,
  replayFailedOutboxEvent,
  recordOutboxEvent,
} from "@parcelis/db";
import {
  getCalendarDate,
  getStartOfCalendarDate,
  outboxEventTypes,
  syncLeaseReminders,
  syncOrganizationLeaseReminders,
} from "@parcelis/jobs";
import {
  applyLeaseAmendment,
  isOnLeaseRoster,
  leaseAmendmentHash,
  leaseOverlapWhere,
  leaseRosterPeriodSelect,
  leaseRosterWhere,
  type LeaseRosterAssignment,
  markRentInvoiceIssued,
  planLeaseAmendment,
  summarizeLeaseAmendment,
} from "../leases/lease-amendments";
import {
  createLeaseDepositInvoices,
  createLeaseRentInvoices,
  getLeaseRentInvoiceSummary,
} from "../leases/lease-rent-invoices";
import { TRPCError } from "@trpc/server";
import {
  createPropertyImageDownloadUrl,
  createOrganizationAvatarUploadUrl,
  assertImageObjectSize,
  ObjectExceedsMaximumSizeError,
  createPropertyImageUploadUrl,
  createMaintenanceImageDownloadUrl,
  createMaintenanceImageUploadUrl,
  deletePropertyImageObject,
  deleteMaintenanceImageObject,
  createTenantImageDownloadUrl,
  createTenantImageUploadUrl,
  deleteTenantImageObject,
  createUserProfileImageDownloadUrl,
  createUserProfileImageUploadUrl,
  deleteUserProfileImageObject,
  getObjectBuffer,
  getPublicObjectStorageConfig,
} from "../modules/object-storage.config";
import { getInstallationMetadata } from "../modules/installation-metadata";
import { authRouter } from "./auth.router";
import { installationLicenseRouter } from "./installation-license.router";
import { bugReportsRouter } from "./bug-reports.router";
import { webhookSettingsRouter } from "./webhook-settings.router";
import { getActivityActor } from "../modules/activity-actor";
import { requireAdministrator, requireOrganizationAdministrator } from "../modules/authorization";
import {
  createEmailVerificationToken,
  getEmailVerificationTokenExpiration,
  getEmailVerificationUrl,
  hashEmailVerificationToken,
  hashPassword,
  lockUserIdentity,
} from "../modules/auth";
import { issuePasswordReset } from "../modules/password-reset";
import {
  getRolePermissions,
  getPrincipalPermissions,
  requirePrincipalPermission,
  isPermissionResourceEnabled,
  requireNotePermission,
  requirePermission,
} from "../modules/permissions";
import {
  organizationApiProcedure,
  organizationProcedure,
  organizationProcedure as publicProcedure,
  router,
} from "./trpc";
import { sendSmtpTestEmail } from "@parcelis/email";
import {
  encryptEmailSettingsPassword,
  getOrganizationEmailConfig,
  isEmailSettingsEncryptionConfigured,
} from "../modules/email-settings";
import {
  consumeApiTokenCreationRateLimit,
  consumeAdministratorPasswordResetRateLimit,
  consumeEmailSendRateLimit,
  getEmailSendRateLimitKey,
} from "../modules/login-rate-limit";
import { queueNotificationEmailOutboxEvent } from "../modules/notification-outbox";
import { createApiToken, getApiTokenDisplayPrefix, getApiTokenExpiration, hashApiToken } from "../modules/api-tokens";

// Select definitions for commonly used Prisma queries.
const organizationCardSelect = {
  id: true,
  name: true,
  slug: true,
  email: true,
  phone: true,
  addressLine1: true,
  addressLine2: true,
  city: true,
  region: true,
  postalCode: true,
} satisfies Prisma.OrganizationSelect;

const apiTokenMetadataSelect = {
  id: true,
  name: true,
  tokenPrefix: true,
  createdByLabel: true,
  createdAt: true,
  expiresAt: true,
  lastUsedAt: true,
  revokedAt: true,
  revokedByLabel: true,
} satisfies Prisma.ApiTokenSelect;

type ApiTokenMetadataRecord = Prisma.ApiTokenGetPayload<{
  select: typeof apiTokenMetadataSelect;
}>;

function toApiTokenMetadata(token: ApiTokenMetadataRecord): ApiTokenMetadata {
  return {
    id: token.id,
    name: token.name,
    tokenPrefix: token.tokenPrefix,
    createdByLabel: token.createdByLabel,
    createdAt: token.createdAt.toISOString(),
    expiresAt: token.expiresAt?.toISOString() ?? null,
    lastUsedAt: token.lastUsedAt?.toISOString() ?? null,
    revokedAt: token.revokedAt?.toISOString() ?? null,
    revokedByLabel: token.revokedByLabel,
  };
}

const propertySelect = {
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

const unitStatuses: Array<"vacant" | LeaseStatus> = ["vacant", ...Object.values(LeaseStatus)];

async function verifyImageUpload(objectKey: string) {
  try {
    await assertImageObjectSize(objectKey);
  } catch (error) {
    if (error instanceof ObjectExceedsMaximumSizeError) {
      await deletePropertyImageObject(objectKey).catch(() => undefined);
      throw new TRPCError({ code: "BAD_REQUEST", message: imageUploadMaxSizeMessage });
    }
    console.error("Failed to validate image upload.", { error, objectKey });
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "The image upload could not be verified. Please upload it again.",
    });
  }
}

function formatUnitType(unitType: UnitDetailsInput["unitType"]) {
  return unitType === "Commercial" ? UnitType.commercial : UnitType.residential;
}

function maintenanceStatusAction(previousStatus: MaintenanceTicketStatus, nextStatus: MaintenanceTicketStatus) {
  if (previousStatus === "new" && nextStatus === "in_progress") return "maintenance.acknowledged";
  if (previousStatus === "resolved" && nextStatus === "in_progress") return "maintenance.reopened";
  if (nextStatus === "resolved") return "maintenance.resolved";
  if (nextStatus === "canceled") return "maintenance.canceled";
  return "maintenance.status_changed";
}

async function recordActivityEvent(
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

async function recordMaintenanceStatusEvent(
  tx: Prisma.TransactionClient,
  ticket: { id: number; organizationId: number; propertyId: number; ticketNumber: number; title: string },
  previousStatus: MaintenanceTicketStatus,
  nextStatus: MaintenanceTicketStatus,
) {
  if (previousStatus === nextStatus) return;

  await recordActivityEvent(tx, {
    organizationId: ticket.organizationId,
    subjectType: ActivitySubjectType.maintenance_ticket,
    subjectId: ticket.id,
    subjectLabel: ticket.title,
    subjectReference: formatMaintenanceTicketNumber(ticket.ticketNumber),
    propertyId: ticket.propertyId,
    action: maintenanceStatusAction(previousStatus, nextStatus),
    previousStatus,
    nextStatus,
  });
}

async function recordMaintenanceNoteActivity(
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

async function recordPropertyNoteActivity(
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

async function recordInvoiceActivity(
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

function withPropertyNotes<T extends { legacyNotes: string | null }>(property: T) {
  return { ...property, notes: property.legacyNotes };
}

function getPropertyUnitMetrics(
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

async function synchronizePropertyLegacyNote(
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

function getUnitCreateData(propertyId: number, unitDetails: UnitDetailsInput) {
  return {
    propertyId,
    name: unitDetails.name,
    marketRateCents: unitDetails.marketRateCents,
    unitType: formatUnitType(unitDetails.unitType),
    bedrooms: unitDetails.bedrooms,
    bathrooms: unitDetails.bathrooms,
    squareFeet: unitDetails.squareFeet,
    utilities: {
      create: unitDetails.utilityTypeIds.map((optionId) => ({
        option: { connect: { id: optionId } },
      })),
    },
    amenities: {
      create: unitDetails.amenityTypeIds.map((optionId) => ({
        option: { connect: { id: optionId } },
      })),
    },
  };
}

function getUnitUpdateData(unitDetails: UnitDetailsInput) {
  return {
    name: unitDetails.name,
    marketRateCents: unitDetails.marketRateCents,
    unitType: formatUnitType(unitDetails.unitType),
    bedrooms: unitDetails.bedrooms,
    bathrooms: unitDetails.bathrooms,
    squareFeet: unitDetails.squareFeet,
    utilities: {
      create: unitDetails.utilityTypeIds.map((optionId) => ({
        option: { connect: { id: optionId } },
      })),
    },
    amenities: {
      create: unitDetails.amenityTypeIds.map((optionId) => ({
        option: { connect: { id: optionId } },
      })),
    },
  };
}

async function validateUnitOptionIds(
  prisma: PrismaClient,
  organizationId: number,
  units: Array<Pick<UnitDetailsInput, "amenityTypeIds" | "utilityTypeIds">>,
) {
  if (
    units.some(
      (unit) =>
        new Set(unit.amenityTypeIds).size !== unit.amenityTypeIds.length ||
        new Set(unit.utilityTypeIds).size !== unit.utilityTypeIds.length,
    )
  ) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "A unit option can only be selected once." });
  }
  const amenityTypeIds = units.flatMap((unit) => unit.amenityTypeIds);
  const utilityTypeIds = units.flatMap((unit) => unit.utilityTypeIds);
  const [amenityCount, utilityCount] = await Promise.all([
    prisma.amenityType.count({ where: { id: { in: amenityTypeIds }, organizationId } }),
    prisma.utilityType.count({ where: { id: { in: utilityTypeIds }, organizationId } }),
  ]);
  if (amenityCount !== new Set(amenityTypeIds).size || utilityCount !== new Set(utilityTypeIds).size) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Selected unit options must belong to the active organization.",
    });
  }
}

function serializeUnit<
  T extends {
    bathrooms: unknown;
    amenities: Array<{ option: { id: number } }>;
    utilities: Array<{ option: { id: number } }>;
  },
>(unit: T) {
  return {
    ...unit,
    bathrooms: unit.bathrooms === null ? null : Number(unit.bathrooms),
    amenityTypeIds: unit.amenities.map((amenity) => amenity.option.id),
    utilityTypeIds: unit.utilities.map((utility) => utility.option.id),
  };
}

function withOperatingMetrics<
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
    (ticket) => ticket.priority === "urgent" && ticket.status !== "resolved",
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

function getInvoiceStatus(dueOn: Date, balanceCents: number, timeZone: string) {
  return getReceivableStatus({ dueOn, balanceCents, status: "open" }, getCalendarDate(new Date(), timeZone));
}

export function getMonthlyDueDate(periodStartsOn: Date, rentDueDay: number) {
  const lastDayOfMonth = new Date(periodStartsOn.getFullYear(), periodStartsOn.getMonth() + 1, 0).getDate();
  return new Date(periodStartsOn.getFullYear(), periodStartsOn.getMonth(), Math.min(rentDueDay, lastDayOfMonth));
}

function isFutureLeaseStart(startsOn: Date, timeZone: string) {
  return startsOn.toISOString().slice(0, 10) > getCalendarDate(new Date(), timeZone);
}

function planCompleteLeaseRentCharges(
  input: Omit<LeaseRentPlanInput, "startsOn" | "endsOn"> & { startsOn: Date; endsOn: Date | null },
) {
  try {
    return planLeaseRentCharges({
      ...input,
      startsOn: input.startsOn.toISOString().slice(0, 10),
      endsOn: input.endsOn?.toISOString().slice(0, 10) ?? null,
    });
  } catch (error) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: error instanceof Error ? error.message : "Invalid lease rent schedule.",
    });
  }
}

async function writeLeaseRentSchedule(
  tx: Prisma.TransactionClient,
  input: {
    organizationId: number;
    leaseId: number;
    propertyId: number;
    currencyCode: string;
    rentChargeId?: number | null;
    today: string;
    charges: ReturnType<typeof planLeaseRentCharges>;
  },
) {
  const charge = input.rentChargeId
    ? await tx.invoiceCharge.findFirst({ where: { id: input.rentChargeId, organizationId: input.organizationId } })
    : await tx.invoiceCharge.findFirst({ where: { organizationId: input.organizationId, isDefault: true } });
  if (!charge) throw new TRPCError({ code: "BAD_REQUEST", message: "Select a rent charge." });
  const invoices = await createLeaseRentInvoices(tx, {
    ...input,
    item: charge.name,
    description: charge.description,
    billingRevision: 1,
  });
  for (const invoice of invoices) await recordInvoiceActivity(tx, invoice, "invoice.created");
  return getLeaseRentInvoiceSummary(tx, input.organizationId, input.leaseId, 1);
}

async function writeLeaseDepositSchedule(
  tx: Prisma.TransactionClient,
  input: Parameters<typeof createLeaseDepositInvoices>[1] & { charges: ReturnType<typeof planLeaseDeposits> },
  actor: { id: string | number; name: string },
) {
  if (!input.charges.length) return;
  const invoices = await createLeaseDepositInvoices(tx, input);
  const partiallyPaidInvoiceIds: number[] = [];
  for (const [index, invoice] of invoices.entries()) {
    await recordInvoiceActivity(tx, invoice, "invoice.created", undefined, actor);
    const payment = input.charges[index]?.payment;
    if (!payment) continue;

    const { paidByTenantId: tenantId, amountCents, paidOn: paymentDate, paymentMethod } = payment;
    const paidOn = new Date(paymentDate);
    const balanceCents = invoice.amountCents - amountCents;
    if (balanceCents > 0) partiallyPaidInvoiceIds.push(invoice.id);
    await tx.invoicePayment.create({
      data: {
        organizationId: input.organizationId,
        invoiceId: invoice.id,
        tenantId,
        amountCents,
        paidOn,
        paymentMethod,
      },
    });
    await tx.invoice.update({
      where: { id: invoice.id },
      data: {
        balanceCents,
        status: getReceivableStatus({ dueOn: invoice.dueOn, balanceCents, status: "open" }, input.today),
        ...(balanceCents === 0 ? { paidOn, paidByTenantId: tenantId, paymentMethod } : {}),
      },
    });
    await recordInvoiceActivity(
      tx,
      invoice,
      "invoice.payment_recorded",
      { tenantId, amountCents, paidOn: paidOn.toISOString(), paymentMethod, reconcileReceipt: true },
      actor,
    );
  }
  if (partiallyPaidInvoiceIds.length) {
    await markInvoiceReceiptReconciliation(tx, input.organizationId, ...partiallyPaidInvoiceIds);
  }
}

async function synchronizeOverdueInvoices(
  prisma: PrismaClient | Prisma.TransactionClient,
  organizationId: number,
  billingDate: string,
) {
  const today = new Date(`${billingDate}T00:00:00.000Z`);
  await Promise.all([
    prisma.invoice.updateMany({
      where: { organizationId, status: { in: ["open", "overdue"] }, balanceCents: 0 },
      data: { status: "paid" },
    }),
    prisma.invoice.updateMany({
      where: { organizationId, status: "open", balanceCents: { gt: 0 }, dueOn: { lt: today } },
      data: { status: "overdue" },
    }),
    prisma.invoice.updateMany({
      where: { organizationId, status: "overdue", balanceCents: { gt: 0 }, dueOn: { gte: today } },
      data: { status: "open" },
    }),
  ]);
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

function getApplicantData(applicant: {
  firstName: string;
  lastName: string;
  email: string;
  phone?: string | null;
  dateOfBirth?: Date | null;
  employment?: string | null;
  address?: { line1: string; line2?: string | null; city: string; region: string; postalCode: string };
}) {
  return {
    firstName: applicant.firstName,
    lastName: applicant.lastName,
    email: applicant.email,
    phone: applicant.phone ?? null,
    dateOfBirth: applicant.dateOfBirth ?? null,
    employment: applicant.employment ?? null,
    addressLine1: applicant.address?.line1 ?? null,
    addressLine2: applicant.address?.line2 ?? null,
    city: applicant.address?.city ?? null,
    region: applicant.address?.region ?? null,
    postalCode: applicant.address?.postalCode ?? null,
  };
}

async function assertActiveAdministratorCanBeRemoved(prisma: PrismaClient | Prisma.TransactionClient, userId: number) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { role: true, accountStatus: true } });
  if (user?.role !== "administrator" || user.accountStatus !== "active") return;

  const activeAdministratorCount = await prisma.user.count({
    where: { role: "administrator", accountStatus: "active" },
  });
  if (activeAdministratorCount <= 1) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "At least one active administrator is required." });
  }
}

async function assertUserHasOrganizationMembership(
  prisma: PrismaClient | Prisma.TransactionClient,
  userId: number,
  organizationId: number,
) {
  const membership = await prisma.organizationMembership.findUnique({
    where: { userId_organizationId: { userId, organizationId } },
    select: { userId: true },
  });
  if (!membership) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Organization access is required." });
  }
}

async function transferSoleOrganizationOwnership(
  prisma: PrismaClient | Prisma.TransactionClient,
  userId: number,
  recoveryOwnerId: number,
) {
  const soleOwnerMemberships = await prisma.organizationMembership.findMany({
    where: {
      userId,
      role: "owner",
      organization: {
        memberships: {
          none: { userId: { not: userId }, role: "owner" },
        },
      },
    },
    select: { organizationId: true },
  });
  if (soleOwnerMemberships.length > 0 && userId === recoveryOwnerId) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "A sole organization owner cannot delete their own account.",
    });
  }
  await Promise.all(
    soleOwnerMemberships.map(({ organizationId }) =>
      prisma.organizationMembership.upsert({
        where: { userId_organizationId: { userId: recoveryOwnerId, organizationId } },
        create: { userId: recoveryOwnerId, organizationId, role: "owner" },
        update: { role: "owner" },
      }),
    ),
  );
}

function permissionProcedure(resource: PermissionResource, action: PermissionAction) {
  return organizationProcedure.use(async ({ ctx, next }) => {
    await requirePermission(ctx.prisma, ctx.user.role, resource, action);
    return next({ ctx });
  });
}

const leaseAmendmentTermsSchema = leaseAmendmentInputSchema.pick({
  endsOn: true,
  monthlyRentCents: true,
  rentDueDay: true,
  billingResponsibility: true,
  tenantIds: true,
  tenantAllocations: true,
});

async function loadPendingLeaseTerms(
  prisma: Pick<PrismaClient, "activityEvent">,
  organizationId: number,
  date: Date,
  leases: ReadonlyArray<{ id: number; amendmentEffectiveOn: Date | null }>,
) {
  const pending = leases.filter(({ amendmentEffectiveOn }) => amendmentEffectiveOn && amendmentEffectiveOn > date);
  const snapshots = new Map<number, NonNullable<ReturnType<typeof leaseAmendmentTermsSchema.parse>>>();
  if (!pending.length) return snapshots;
  const events = await prisma.activityEvent.findMany({
    where: {
      organizationId,
      subjectType: ActivitySubjectType.lease,
      action: "lease.amended",
      OR: pending.map(({ id, amendmentEffectiveOn }) => ({
        subjectId: id,
        metadata: { path: ["effectiveOn"], equals: amendmentEffectiveOn!.toISOString().slice(0, 10) },
      })),
    },
    select: { subjectId: true, metadata: true },
  });
  for (const { subjectId, metadata } of events) {
    const before = leaseAmendmentTermsSchema.safeParse(
      metadata && typeof metadata === "object" && "before" in metadata ? metadata.before : undefined,
    );
    if (before.success) snapshots.set(subjectId, before.data);
  }
  if (pending.some(({ id }) => !snapshots.has(id))) {
    throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Could not load the current lease terms." });
  }
  return snapshots;
}

function redactLeaseEventInvoices<T extends { action: string; metadata: Prisma.JsonValue }>(event: T): T {
  const metadata = event.metadata;
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return event;
  if (event.action === "lease.termination_recorded") {
    const { voidedInvoiceIds: _voidedInvoiceIds, ...visibleMetadata } = metadata;
    return { ...event, metadata: visibleMetadata };
  }
  if (event.action !== "lease.amended") return event;
  const { invoices: _invoices, ...visibleMetadata } = metadata;
  return { ...event, metadata: visibleMetadata };
}

function apiPermissionProcedure(resource: PermissionResource, action: PermissionAction) {
  return organizationApiProcedure.use(async ({ ctx, next }) => {
    await requirePrincipalPermission(ctx, resource, action);
    return next({ ctx });
  });
}

const apiTokenManagementProcedure = organizationProcedure.use(({ ctx, next }) => {
  requireOrganizationAdministrator(ctx.organization.role);

  return next({ ctx });
});

async function assertNonAdministratorUser(prisma: PrismaClient | Prisma.TransactionClient, userId: number) {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { role: true } });
  if (user.role === "administrator") {
    throw new TRPCError({ code: "FORBIDDEN", message: "Only administrators can manage administrator accounts." });
  }
}

export const appRouter = router({
  webhookSettings: webhookSettingsRouter,
  bugReports: bugReportsRouter,
  auth: authRouter,
  installationLicense: installationLicenseRouter,
  apiTokens: router({
    list: apiTokenManagementProcedure
      .input(listApiTokensInputSchema)
      .output(listApiTokensOutputSchema)
      .query(async ({ ctx, input }) => {
        const organizationId = ctx.organization.organizationId;

        if (input.cursor) {
          const cursorToken = await ctx.prisma.apiToken.findFirst({
            where: {
              id: input.cursor,
              organizationId,
            },
            select: {
              id: true,
            },
          });

          if (!cursorToken) {
            throw new TRPCError({
              code: "NOT_FOUND",
              message: "API token not found.",
            });
          }
        }

        const tokens = await ctx.prisma.apiToken.findMany({
          where: {
            organizationId,
          },
          select: apiTokenMetadataSelect,
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: input.limit + 1,
          ...(input.cursor
            ? {
                cursor: { id: input.cursor },
                skip: 1,
              }
            : {}),
        });

        const hasMore = tokens.length > input.limit;

        if (hasMore) {
          tokens.pop();
        }

        return {
          items: tokens.map(toApiTokenMetadata),
          nextCursor: hasMore ? (tokens.at(-1)?.id ?? null) : null,
        };
      }),
    create: apiTokenManagementProcedure
      .input(createApiTokenInputSchema)
      .output(createApiTokenOutputSchema)
      .mutation(async ({ ctx, input }) => {
        const organizationId = ctx.organization.organizationId;

        consumeApiTokenCreationRateLimit(ctx.user.id, organizationId);

        const token = createApiToken();

        const record = await ctx.prisma.apiToken.create({
          data: {
            organizationId,
            name: input.name,
            tokenHash: hashApiToken(token),
            tokenPrefix: getApiTokenDisplayPrefix(token),
            createdById: ctx.user.id,
            createdByLabel: ctx.user.name,
            expiresAt: getApiTokenExpiration(input.expiration),
          },
          select: apiTokenMetadataSelect,
        });

        return {
          metadata: toApiTokenMetadata(record),
          token,
        };
      }),
    revoke: apiTokenManagementProcedure
      .input(revokeApiTokenInputSchema)
      .output(apiTokenMetadataSchema)
      .mutation(async ({ ctx, input }) => {
        const organizationId = ctx.organization.organizationId;

        const record = await ctx.prisma.$transaction(async (tx) => {
          await tx.apiToken.updateMany({
            where: {
              id: input.id,
              organizationId,
              revokedAt: null,
            },
            data: {
              revokedAt: new Date(),
              revokedById: ctx.user.id,
              revokedByLabel: ctx.user.name,
            },
          });

          return tx.apiToken.findFirst({
            where: {
              id: input.id,
              organizationId,
            },
            select: apiTokenMetadataSelect,
          });
        });

        if (!record) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "API token not found.",
          });
        }

        return toApiTokenMetadata(record);
      }),
  }),
  organizations: router({
    installationIdentity: organizationProcedure.query(async ({ ctx }) => {
      requireOrganizationAdministrator(ctx.organization.role);

      const installation = await ctx.prisma.installation.findUnique({
        where: { id: installationRecordId },
        select: { installationId: true },
      });
      const { url, version } = getInstallationMetadata();
      return {
        installationId: installation?.installationId ?? null,
        installationUrl: url ?? null,
        releaseVersion: version ?? null,
      };
    }),
    list: publicProcedure.query(async ({ ctx }) => {
      if (ctx.user.role === "administrator") {
        const organizations = await ctx.prisma.organization.findMany({
          select: organizationCardSelect,
          orderBy: { name: "asc" },
        });
        return organizations.map((organization) => ({ organization, role: "administrator" as const }));
      }
      return ctx.prisma.organizationMembership.findMany({
        where: { userId: ctx.user.id },
        select: {
          role: true,
          organization: { select: organizationCardSelect },
        },
        orderBy: { organization: { name: "asc" } },
      });
    }),
    active: organizationProcedure.query(async ({ ctx }) => ({
      id: ctx.organization.organization.id,
      name: ctx.organization.organization.name,
      slug: ctx.organization.organization.slug,
      timeZone: ctx.organization.organization.timeZone,
      allowPartialPayments: ctx.organization.organization.allowPartialPayments,
      avatarObjectKey: ctx.organization.organization.avatarObjectKey,
      avatarUrl: await createPropertyImageDownloadUrl(ctx.organization.organization.avatarObjectKey),
      darkAvatarObjectKey: ctx.organization.organization.darkAvatarObjectKey,
      darkAvatarUrl: await createPropertyImageDownloadUrl(ctx.organization.organization.darkAvatarObjectKey),
      address: {
        line1: ctx.organization.organization.addressLine1,
        line2: ctx.organization.organization.addressLine2,
        city: ctx.organization.organization.city,
        region: ctx.organization.organization.region,
        postalCode: ctx.organization.organization.postalCode,
      },
      phone: ctx.organization.organization.phone,
      email: ctx.organization.organization.email,
      leaseStartReminderDays: ctx.organization.organization.leaseStartReminderDays,
      leaseExpirationReminderDays: ctx.organization.organization.leaseExpirationReminderDays,
      role: ctx.organization.role,
    })),
    switch: publicProcedure.input(switchOrganizationInputSchema).mutation(async ({ ctx, input }) => {
      const membership = await ctx.prisma.organizationMembership.findUnique({
        where: { userId_organizationId: { userId: ctx.user.id, organizationId: input.organizationId } },
        select: { organizationId: true },
      });
      if (!membership && ctx.user.role !== "administrator")
        throw new TRPCError({ code: "FORBIDDEN", message: "Organization access is required." });
      if (!membership) {
        const organization = await ctx.prisma.organization.findUnique({
          where: { id: input.organizationId },
          select: { id: true },
        });
        if (!organization) throw new TRPCError({ code: "NOT_FOUND", message: "Organization not found." });
      }
      const organizationId = membership?.organizationId ?? input.organizationId;
      return { organizationId };
    }),
    update: organizationProcedure.input(updateOrganizationInputSchema).mutation(async ({ ctx, input }) => {
      requireOrganizationAdministrator(ctx.organization.role);
      try {
        const organization = await (typeof ctx.prisma.$transaction === "function"
          ? ctx.prisma.$transaction(async (tx) => {
              const updated = await tx.organization.update({
                where: { id: ctx.organization.organizationId },
                data: {
                  name: input.name,
                  slug: input.slug,
                  addressLine1: input.address?.line1 || null,
                  addressLine2: input.address?.line2 || null,
                  city: input.address?.city || null,
                  region: input.address?.region || null,
                  postalCode: input.address?.postalCode || null,
                  phone: input.phone?.trim() || null,
                  ...(input.email !== undefined ? { email: input.email } : {}),
                  ...(input.timeZone ? { timeZone: input.timeZone } : {}),
                },
                select: {
                  id: true,
                  name: true,
                  slug: true,
                  addressLine1: true,
                  addressLine2: true,
                  city: true,
                  region: true,
                  postalCode: true,
                  phone: true,
                  email: true,
                  timeZone: true,
                  leaseStartReminderDays: true,
                  leaseExpirationReminderDays: true,
                },
              });
              if (input.timeZone !== undefined) {
                await syncOrganizationLeaseReminders(tx, ctx.organization.organizationId);
              }
              return updated;
            })
          : (async (tx) => {
              const updated = await tx.organization.update({
                where: { id: ctx.organization.organizationId },
                data: {
                  name: input.name,
                  slug: input.slug,
                  addressLine1: input.address?.line1 || null,
                  addressLine2: input.address?.line2 || null,
                  city: input.address?.city || null,
                  region: input.address?.region || null,
                  postalCode: input.address?.postalCode || null,
                  phone: input.phone?.trim() || null,
                  ...(input.email !== undefined ? { email: input.email } : {}),
                  ...(input.timeZone ? { timeZone: input.timeZone } : {}),
                },
                select: {
                  id: true,
                  name: true,
                  slug: true,
                  addressLine1: true,
                  addressLine2: true,
                  city: true,
                  region: true,
                  postalCode: true,
                  phone: true,
                  email: true,
                  timeZone: true,
                  leaseStartReminderDays: true,
                  leaseExpirationReminderDays: true,
                },
              });
              return updated;
            })(ctx.prisma as unknown as Prisma.TransactionClient));
        return {
          ...organization,
          address: {
            line1: organization.addressLine1,
            line2: organization.addressLine2,
            city: organization.city,
            region: organization.region,
            postalCode: organization.postalCode,
          },
        };
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
          throw new TRPCError({ code: "CONFLICT", message: "An organization already uses this slug." });
        }
        throw error;
      }
    }),
    updateLeasingSettings: organizationProcedure
      .input(updateOrganizationLeasingSettingsInputSchema)
      .mutation(async ({ ctx, input }) => {
        requireOrganizationAdministrator(ctx.organization.role);
        const save = async (tx: Prisma.TransactionClient) => {
          const updated = await tx.organization.update({
            where: { id: ctx.organization.organizationId },
            data: {
              ...(input.allowPartialPayments !== undefined ? { allowPartialPayments: input.allowPartialPayments } : {}),
              ...(input.leaseStartReminderDays !== undefined
                ? { leaseStartReminderDays: input.leaseStartReminderDays }
                : {}),
              ...(input.leaseExpirationReminderDays !== undefined
                ? { leaseExpirationReminderDays: input.leaseExpirationReminderDays }
                : {}),
            },
            select: { allowPartialPayments: true, leaseStartReminderDays: true, leaseExpirationReminderDays: true },
          });
          if (input.leaseStartReminderDays !== undefined || input.leaseExpirationReminderDays !== undefined) {
            await syncOrganizationLeaseReminders(tx, ctx.organization.organizationId);
          }
          return updated;
        };
        return input.leaseStartReminderDays !== undefined || input.leaseExpirationReminderDays !== undefined
          ? ctx.prisma.$transaction(save)
          : save(ctx.prisma);
      }),
    emailSettings: organizationProcedure.query(async ({ ctx }) => {
      requireOrganizationAdministrator(ctx.organization.role);
      const settings = await ctx.prisma.organizationEmailSettings.findUnique({
        where: { organizationId: ctx.organization.organizationId },
        select: {
          host: true,
          securityType: true,
          port: true,
          fromName: true,
          fromEmail: true,
          requireSignIn: true,
          username: true,
          passwordCipher: true,
        },
      });

      if (!settings) return null;
      const { passwordCipher: _passwordCipher, ...safeSettings } = settings;
      return { ...safeSettings, hasPassword: Boolean(_passwordCipher) };
    }),
    emailSettingsEncryptionStatus: organizationProcedure.query(({ ctx }) => {
      requireOrganizationAdministrator(ctx.organization.role);
      return { configured: isEmailSettingsEncryptionConfigured() };
    }),
    saveEmailSettings: organizationProcedure
      .input(saveOrganizationEmailSettingsInputSchema)
      .mutation(async ({ ctx, input }) => {
        requireOrganizationAdministrator(ctx.organization.role);
        const existing = await ctx.prisma.organizationEmailSettings.findUnique({
          where: { organizationId: ctx.organization.organizationId },
          select: { passwordCipher: true },
        });
        if (input.requireSignIn && !input.password && !existing?.passwordCipher) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Password is required when sign in is enabled." });
        }

        const settings = await ctx.prisma.organizationEmailSettings.upsert({
          where: { organizationId: ctx.organization.organizationId },
          create: {
            organizationId: ctx.organization.organizationId,
            host: input.host,
            securityType: input.securityType,
            port: input.port,
            fromName: input.fromName?.trim() || null,
            fromEmail: input.fromEmail,
            requireSignIn: input.requireSignIn,
            username: input.requireSignIn ? input.username : null,
            passwordCipher: input.requireSignIn && input.password ? encryptEmailSettingsPassword(input.password) : null,
          },
          update: {
            host: input.host,
            securityType: input.securityType,
            port: input.port,
            fromName: input.fromName?.trim() || null,
            fromEmail: input.fromEmail,
            requireSignIn: input.requireSignIn,
            username: input.requireSignIn ? input.username : null,
            ...(!input.requireSignIn
              ? { passwordCipher: null }
              : input.password
                ? { passwordCipher: encryptEmailSettingsPassword(input.password) }
                : {}),
          },
          select: {
            host: true,
            securityType: true,
            port: true,
            fromName: true,
            fromEmail: true,
            requireSignIn: true,
            username: true,
            passwordCipher: true,
          },
        });
        const { passwordCipher: _passwordCipher, ...safeSettings } = settings;
        return { ...safeSettings, hasPassword: Boolean(_passwordCipher) };
      }),
    deleteEmailSettings: organizationProcedure.mutation(async ({ ctx }) => {
      requireOrganizationAdministrator(ctx.organization.role);
      await ctx.prisma.organizationEmailSettings.deleteMany({
        where: { organizationId: ctx.organization.organizationId },
      });
      return { success: true };
    }),
    // Send a test email to verify the organization's SMTP settings
    sendTestEmail: organizationProcedure.mutation(async ({ ctx }) => {
      requireOrganizationAdministrator(ctx.organization.role);
      let emailConfig;
      try {
        emailConfig = await getOrganizationEmailConfig(ctx.prisma, ctx.organization.organizationId);
      } catch (error) {
        console.error("Failed to load SMTP settings for test email.", {
          error,
          organizationId: ctx.organization.organizationId,
        });
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: error instanceof Error ? error.message : "Unable to load SMTP settings.",
        });
      }
      if (!emailConfig) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Save SMTP settings before sending a test email." });
      }

      try {
        await sendSmtpTestEmail({
          emailConfig,
          to: ctx.user.email,
        });
      } catch (error) {
        console.error("Failed to send SMTP test email.", { error, organizationId: ctx.organization.organizationId });
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: error instanceof Error ? error.message : "Unable to send a test email.",
        });
      }

      return { recipient: ctx.user.email };
    }),
    createAvatarUploadUrl: organizationProcedure
      .input(organizationAvatarUploadInputSchema)
      .mutation(({ ctx, input }) => {
        requireOrganizationAdministrator(ctx.organization.role);
        return createOrganizationAvatarUploadUrl(input.contentType, ctx.organization.organizationId, input.variant);
      }),
    completeAvatarUpload: organizationProcedure
      .input(organizationAvatarUploadCompleteInputSchema)
      .mutation(async ({ ctx, input }) => {
        requireOrganizationAdministrator(ctx.organization.role);
        const objectKeyPrefix = `organizations/${ctx.organization.organizationId}/avatar/${input.variant}/`;
        if (!input.objectKey.startsWith(objectKeyPrefix)) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Invalid organization avatar object key." });
        }
        await verifyImageUpload(input.objectKey);
        const currentOrganization = await ctx.prisma.organization.findUniqueOrThrow({
          where: { id: ctx.organization.organizationId },
          select: { avatarObjectKey: true, darkAvatarObjectKey: true },
        });
        const avatarField = input.variant === "dark" ? "darkAvatarObjectKey" : "avatarObjectKey";
        const previousObjectKey = currentOrganization[avatarField];
        const organization = await ctx.prisma.organization.update({
          where: { id: ctx.organization.organizationId },
          data: { [avatarField]: input.objectKey },
          select: { id: true, avatarObjectKey: true, darkAvatarObjectKey: true },
        });
        if (previousObjectKey && previousObjectKey !== input.objectKey) {
          await deletePropertyImageObject(previousObjectKey);
        }
        return organization;
      }),
    deleteAvatar: organizationProcedure.input(deleteOrganizationAvatarInputSchema).mutation(async ({ ctx, input }) => {
      requireOrganizationAdministrator(ctx.organization.role);
      const currentOrganization = await ctx.prisma.organization.findUniqueOrThrow({
        where: { id: ctx.organization.organizationId },
        select: { avatarObjectKey: true, darkAvatarObjectKey: true },
      });
      const avatarField = input.variant === "dark" ? "darkAvatarObjectKey" : "avatarObjectKey";
      const objectKey = currentOrganization[avatarField];
      const organization = await ctx.prisma.organization.update({
        where: { id: ctx.organization.organizationId },
        data: { [avatarField]: null },
        select: { id: true, avatarObjectKey: true, darkAvatarObjectKey: true },
      });
      if (objectKey) await deletePropertyImageObject(objectKey);
      return organization;
    }),
  }),
  users: router({
    /** Lists accounts that can access this workspace. */
    list: permissionProcedure("users", "view").query(({ ctx }) => {
      return ctx.prisma.user.findMany({
        where: {
          organizationMemberships: {
            some: { organizationId: ctx.organization.organizationId },
          },
        },
        select: { id: true, name: true, email: true, phone: true, role: true, accountStatus: true },
        orderBy: { createdAt: "asc" },
      });
    }),
    create: permissionProcedure("users", "create")
      .input(createUserInputSchema)
      .mutation(async ({ ctx, input }) => {
        if (input.role === "administrator" && ctx.user.role !== "administrator") {
          throw new TRPCError({ code: "FORBIDDEN", message: "Only administrators can create administrator accounts." });
        }
        consumeEmailSendRateLimit(getEmailSendRateLimitKey(ctx.req.ip));
        const verificationToken = createEmailVerificationToken();
        try {
          const passwordHash = await hashPassword(input.password);
          const user = await ctx.prisma.$transaction(async (tx) => {
            const user = await tx.user.create({
              data: {
                name: input.name,
                email: input.email,
                phone: input.phone || null,
                passwordHash,
                role: input.role,
                defaultOrganizationId: ctx.organization.organizationId,
                accountStatus: "pending",
              },
              select: { id: true, name: true, email: true, phone: true, role: true, accountStatus: true },
            });
            await tx.organizationMembership.create({
              data: { userId: user.id, organizationId: ctx.organization.organizationId },
            });
            const createdToken = await tx.emailVerificationToken.create({
              data: {
                userId: user.id,
                tokenHash: hashEmailVerificationToken(verificationToken),
                expiresAt: getEmailVerificationTokenExpiration(),
              },
            });
            await queueNotificationEmailOutboxEvent(tx, {
              organizationId: ctx.organization.organizationId,
              recipientId: user.id,
              recipientType: "user",
              email: user.email,
              subject: "Verify your Parcelis email",
              body: `Verify your Parcelis email: ${getEmailVerificationUrl(verificationToken)}`,
              template: {
                kind: "account-verification",
                url: getEmailVerificationUrl(verificationToken),
              },
              idempotencyKey: `users.create:${user.id}:token:${createdToken.id}`,
            });
            return user;
          });
          return user;
        } catch (error) {
          if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
            throw new TRPCError({ code: "CONFLICT", message: "An account already uses this email address." });
          }
          throw error;
        }
      }),
    profile: publicProcedure.input(deleteUserInputSchema).query(async ({ ctx, input }) => {
      if (input.id !== ctx.user.id) {
        await requirePermission(ctx.prisma, ctx.user.role, "users", "view");
        await assertUserHasOrganizationMembership(ctx.prisma, input.id, ctx.organization.organizationId);
      }
      const user = await ctx.prisma.user.findUniqueOrThrow({
        where: { id: input.id },
        select: {
          id: true,
          name: true,
          email: true,
          phone: true,
          profileImageObjectKey: true,
          role: true,
          accountStatus: true,
        },
      });
      const { profileImageObjectKey, ...profile } = user;
      return { ...profile, imageUrl: await createUserProfileImageDownloadUrl(profileImageObjectKey) };
    }),
    updateProfile: publicProcedure.input(updateUserProfileByIdInputSchema).mutation(async ({ ctx, input }) => {
      const isOwnProfile = input.id === ctx.user.id;
      if (!isOwnProfile) {
        await requirePermission(ctx.prisma, ctx.user.role, "users", "edit");
        await assertUserHasOrganizationMembership(ctx.prisma, input.id, ctx.organization.organizationId);
        if (ctx.user.role !== "administrator") await assertNonAdministratorUser(ctx.prisma, input.id);
      }
      if (input.email !== undefined) {
        const user = await ctx.prisma.user.findUnique({ where: { id: input.id }, select: { email: true } });
        if (!user) throw new TRPCError({ code: "NOT_FOUND", message: "User not found." });
        if (user.email.toLowerCase() !== input.email) {
          throw new TRPCError({ code: "FORBIDDEN", message: "Change your sign-in email from your profile settings." });
        }
      }

      return ctx.prisma.user.update({
        where: { id: input.id },
        data: { name: input.name, phone: input.phone || null },
        select: { id: true, name: true, email: true, phone: true, role: true, accountStatus: true },
      });
    }),
    createProfileImageUploadUrl: publicProcedure
      .input(userProfileImageUploadInputSchema)
      .mutation(async ({ ctx, input }) => {
        if (input.id !== ctx.user.id) {
          requireOrganizationAdministrator(ctx.organization.role);
          await assertUserHasOrganizationMembership(ctx.prisma, input.id, ctx.organization.organizationId);
        }
        await ctx.prisma.user.findUniqueOrThrow({ where: { id: input.id }, select: { id: true } });
        return createUserProfileImageUploadUrl(input.contentType, input.id);
      }),
    completeProfileImageUpload: publicProcedure
      .input(userProfileImageUploadCompleteInputSchema)
      .mutation(async ({ ctx, input }) => {
        if (input.id !== ctx.user.id) {
          requireOrganizationAdministrator(ctx.organization.role);
          await assertUserHasOrganizationMembership(ctx.prisma, input.id, ctx.organization.organizationId);
        }
        const expectedObjectKeyPrefix = `users/${input.id}/profile/images/`;
        if (!input.objectKey.startsWith(expectedObjectKeyPrefix)) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "The image must belong to the selected user." });
        }
        await verifyImageUpload(input.objectKey);
        const currentUser = await ctx.prisma.user.findUniqueOrThrow({
          where: { id: input.id },
          select: { profileImageObjectKey: true },
        });
        const user = await ctx.prisma.user.update({
          where: { id: input.id },
          data: { profileImageObjectKey: input.objectKey },
          select: { id: true, profileImageObjectKey: true },
        });
        if (currentUser.profileImageObjectKey && currentUser.profileImageObjectKey !== input.objectKey) {
          await deleteUserProfileImageObject(currentUser.profileImageObjectKey);
        }
        return user;
      }),
    deleteProfileImage: publicProcedure.input(deleteUserInputSchema).mutation(async ({ ctx, input }) => {
      if (input.id !== ctx.user.id) {
        requireOrganizationAdministrator(ctx.organization.role);
        await assertUserHasOrganizationMembership(ctx.prisma, input.id, ctx.organization.organizationId);
      }
      const currentUser = await ctx.prisma.user.findUniqueOrThrow({
        where: { id: input.id },
        select: { profileImageObjectKey: true },
      });
      const clearedProfileImage = await ctx.prisma.user.updateMany({
        where: { id: input.id, profileImageObjectKey: currentUser.profileImageObjectKey },
        data: { profileImageObjectKey: null },
      });
      if (clearedProfileImage.count && currentUser.profileImageObjectKey) {
        await deleteUserProfileImageObject(currentUser.profileImageObjectKey);
      }
      return ctx.prisma.user.findUniqueOrThrow({
        where: { id: input.id },
        select: { id: true, profileImageObjectKey: true },
      });
    }),
    update: permissionProcedure("users", "edit")
      .input(updateUserInputSchema)
      .mutation(async ({ ctx, input }) => {
        await assertUserHasOrganizationMembership(ctx.prisma, input.id, ctx.organization.organizationId);
        if (ctx.user.role !== "administrator") {
          if (input.role === "administrator") {
            throw new TRPCError({
              code: "FORBIDDEN",
              message: "Only administrators can assign the administrator role.",
            });
          }
          await assertNonAdministratorUser(ctx.prisma, input.id);
        }
        return ctx.prisma.$transaction(
          async (tx) => {
            const existingUser = await tx.user.findUnique({
              where: { id: input.id },
              select: { email: true },
            });
            if (!existingUser) throw new TRPCError({ code: "NOT_FOUND", message: "User not found." });
            if (input.email !== undefined && existingUser.email.toLowerCase() !== input.email) {
              throw new TRPCError({
                code: "FORBIDDEN",
                message: "Change your sign-in email from your profile settings.",
              });
            }
            if (input.role !== "administrator") await assertActiveAdministratorCanBeRemoved(tx, input.id);
            return tx.user.update({
              where: { id: input.id },
              data: { name: input.name, role: input.role, phone: input.phone || null },
              select: { id: true, name: true, email: true, phone: true, role: true, accountStatus: true },
            });
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        );
      }),
    requestPasswordReset: organizationProcedure.input(deleteUserInputSchema).mutation(async ({ ctx, input }) => {
      requireAdministrator(ctx.user.role);
      await ctx.prisma.$transaction(async (tx) => {
        await lockUserIdentity(tx, input.id);
        await assertUserHasOrganizationMembership(tx, input.id, ctx.organization.organizationId);
        const user = await tx.user.findUnique({
          where: { id: input.id },
          select: { id: true, email: true, accountStatus: true, defaultOrganizationId: true },
        });
        if (user?.accountStatus !== "active") {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Password reset links are available for active accounts.",
          });
        }
        if (!user.defaultOrganizationId) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: "This account cannot receive an administrator-initiated password reset yet.",
          });
        }
        consumeAdministratorPasswordResetRateLimit(ctx.user.id, user.id);
        await issuePasswordReset(tx, user, user.defaultOrganizationId);
      });

      return { success: true as const };
    }),
    updateAccountStatus: permissionProcedure("users", "archive")
      .input(userAccountStatusInputSchema)
      .mutation(async ({ ctx, input }) => {
        await assertUserHasOrganizationMembership(ctx.prisma, input.id, ctx.organization.organizationId);
        if (ctx.user.role !== "administrator") await assertNonAdministratorUser(ctx.prisma, input.id);
        if (input.accountStatus === "disabled") {
          return ctx.prisma.$transaction(
            async (tx) => {
              await assertActiveAdministratorCanBeRemoved(tx, input.id);
              return tx.user.update({
                where: { id: input.id },
                data: { accountStatus: input.accountStatus },
                select: { id: true, accountStatus: true },
              });
            },
            { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
          );
        }
        const user = await ctx.prisma.user.findUniqueOrThrow({
          where: { id: input.id },
          select: { accountStatus: true },
        });
        if (user.accountStatus === "pending") {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Pending accounts must be activated through email verification.",
          });
        }
        return ctx.prisma.user.update({
          where: { id: input.id },
          data: { accountStatus: input.accountStatus },
          select: { id: true, accountStatus: true },
        });
      }),
    delete: permissionProcedure("users", "delete")
      .input(deleteUserInputSchema)
      .mutation(async ({ ctx, input }) => {
        await assertUserHasOrganizationMembership(ctx.prisma, input.id, ctx.organization.organizationId);
        if (ctx.user.role !== "administrator") await assertNonAdministratorUser(ctx.prisma, input.id);
        return ctx.prisma.$transaction(
          async (tx) => {
            await assertActiveAdministratorCanBeRemoved(tx, input.id);
            await transferSoleOrganizationOwnership(tx, input.id, ctx.user.id);
            return tx.user.delete({ where: { id: input.id }, select: { id: true } });
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        );
      }),
  }),
  roles: router({
    list: publicProcedure.query(async ({ ctx }) => {
      requireAdministrator(ctx.user.role as UserRole);
      return Promise.all(
        userRoleValues.map(async (role) => ({ role, permissions: await getRolePermissions(ctx.prisma, role) })),
      );
    }),
    updatePermissions: publicProcedure.input(updateRolePermissionsInputSchema).mutation(async ({ ctx, input }) => {
      requireAdministrator(ctx.user.role as UserRole);
      if (input.role === "administrator") {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Administrator permissions cannot be changed." });
      }
      return ctx.prisma.$transaction(
        input.permissions
          .filter(({ resource }) => isPermissionResourceEnabled(resource))
          .map(({ resource, view, create, edit, archive, delete: canDelete }) =>
            ctx.prisma.rolePermission.upsert({
              where: { role_resource: { role: input.role, resource } },
              create: {
                role: input.role,
                resource,
                canView: view,
                canCreate: create,
                canEdit: edit,
                canArchive: supportsPermissionAction(resource, "archive") ? (archive ?? false) : false,
                canDelete,
              },
              update: {
                canView: view,
                canCreate: create,
                canEdit: edit,
                canArchive: supportsPermissionAction(resource, "archive") ? (archive ?? false) : false,
                canDelete,
              },
            }),
          ),
      );
    }),
  }),
  outboxEvents: router({
    failed: publicProcedure.input(outboxEventListInputSchema).query(({ ctx, input }) => {
      requireAdministrator(ctx.user.role as UserRole);

      return ctx.prisma.outboxEvent.findMany({
        where: { organizationId: ctx.organization.organizationId, status: "failed" },
        orderBy: [{ failedAt: "desc" }, { id: "desc" }],
        take: input.limit,
        select: {
          id: true,
          eventType: true,
          schemaVersion: true,
          idempotencyKey: true,
          attemptCount: true,
          lastAttemptAt: true,
          failedAt: true,
          createdAt: true,
        },
      });
    }),
    replay: publicProcedure.input(outboxEventByIdInputSchema).mutation(async ({ ctx, input }) => {
      requireAdministrator(ctx.user.role as UserRole);

      const event = await replayFailedOutboxEvent(ctx.prisma, {
        organizationId: ctx.organization.organizationId,
        eventId: input.id,
      });

      if (!event) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Failed outbox event not found in this organization." });
      }

      return { id: event.id, organizationId: event.organizationId, status: event.status };
    }),
  }),
  /** Reports API health and the public object-storage configuration. */
  health: publicProcedure.query(() => ({
    status: "ok",
    service: "parcelis-api",
    objectStorage: getPublicObjectStorageConfig(),
  })),

  properties: router({
    /** Lists properties with units, lease metrics, and maintenance metrics. */
    list: apiPermissionProcedure("properties", "view").query(async ({ ctx }) => {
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
              renewal: { select: { id: true } },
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
          const leaseProjections = property.leases.map((lease) => {
            const {
              tenants: _tenants,
              unit: _unit,
              invoices: savedInvoices,
              amendmentEffectiveOn: _effectiveOn,
              ...leaseData
            } = lease;
            const before = pendingTerms.get(lease.id);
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
    byId: apiPermissionProcedure("properties", "view")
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
    createImageUploadUrl: apiPermissionProcedure("properties", "edit")
      .input(propertyImageUploadInputSchema)
      .mutation(async ({ ctx, input }) => {
        await ctx.prisma.property.findFirstOrThrow({
          where: { id: input.id, organizationId: ctx.organizationScope.organizationId },
        });
        return createPropertyImageUploadUrl(input.contentType, ctx.organizationScope.organizationId, input.id);
      }),
    /** Records a successfully uploaded image and removes the previous object. */
    completeImageUpload: apiPermissionProcedure("properties", "edit")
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
    deleteImage: apiPermissionProcedure("properties", "edit")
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
    create: apiPermissionProcedure("properties", "create")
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
    update: apiPermissionProcedure("properties", "edit")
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
    /** Marks a property as archived. */
    archive: apiPermissionProcedure("properties", "archive")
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
    inactivate: apiPermissionProcedure("properties", "archive")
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
    reactivate: apiPermissionProcedure("properties", "archive")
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
    delete: apiPermissionProcedure("properties", "delete")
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

              const [lease, invoice, application, maintenanceTicket, note, unitNote, activityEvent] = await Promise.all(
                [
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
                ],
              );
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
    updateNotes: apiPermissionProcedure("property_notes", "edit")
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
  }),
  tenants: router({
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
    createImageUploadUrl: apiPermissionProcedure("tenants", "edit")
      .input(tenantImageUploadInputSchema)
      .mutation(async ({ ctx, input }) => {
        await ctx.prisma.tenant.findFirstOrThrow({
          where: { id: input.id, organizationId: ctx.organizationScope.organizationId },
        });
        return createTenantImageUploadUrl(input.contentType, ctx.organizationScope.organizationId, input.id);
      }),
    /** Records a successfully uploaded tenant image and removes the previous object. */
    completeImageUpload: apiPermissionProcedure("tenants", "edit")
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
    deleteImage: apiPermissionProcedure("tenants", "edit")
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
    /** Archives a tenant without removing their lease history. */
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
              // Verify tenant exists
              await tx.tenant.findFirstOrThrow({
                where: { id: input.tenantIds[0], organizationId: ctx.organization.organizationId },
              });

              // Verify all tenants exist
              const tenants = await tx.tenant.findMany({
                where: {
                  id: { in: input.tenantIds },
                  organizationId: ctx.organization.organizationId,
                },
              });

              if (tenants.length !== input.tenantIds.length) {
                throw new TRPCError({
                  code: "NOT_FOUND",
                  message: "One or more tenants not found.",
                });
              }

              // Verify property and unit exist
              const property = await tx.property.findFirstOrThrow({
                where: { id: input.propertyId, organizationId: ctx.organization.organizationId },
              });

              await requireAvailableLeaseUnit(tx, { id: input.unitId, propertyId: input.propertyId });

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
                  allowPartialPayments:
                    ctx.organization.organization.allowPartialPayments && input.allowPartialPayments,
                  rentDueDay: input.rentDueDay,
                  continueMonthToMonthAfterEnd: input.continueMonthToMonthAfterEnd,
                  monthlyRentCents: input.monthlyRentCents,
                  startsOn: input.startsOn,
                  endsOn: input.endsOn,
                  status: input.status,
                  tenants: {
                    create: input.tenantIds.map((tenantId) => {
                      const allocation = allocationsByTenantId.get(tenantId);

                      return {
                        organizationId: ctx.organization.organizationId,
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

              if (input.status === LeaseStatus.active || input.status === LeaseStatus.notice) {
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
          if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") {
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
  }),
  invoices: router({
    charges: organizationProcedure.query(async ({ ctx }) => {
      const permissions = await getRolePermissions(ctx.prisma, ctx.user.role);
      if (!permissions.invoices.view && !permissions.invoices.create) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Permission denied: you cannot access invoice charges." });
      }
      const organizationId = ctx.organization.organizationId;
      const charges = await ctx.prisma.invoiceCharge.findMany({
        where: { organizationId },
        orderBy: [{ isDefault: "desc" }, { name: "asc" }],
      });
      if (charges.some((charge) => charge.isDefault)) return charges;
      await ctx.prisma.invoiceCharge.createMany({
        data: [{ organizationId, name: "Rent", description: "Monthly rent for {month} {year}", isDefault: true }],
        skipDuplicates: true,
      });
      return ctx.prisma.invoiceCharge.findMany({
        where: { organizationId },
        orderBy: [{ isDefault: "desc" }, { name: "asc" }],
      });
    }),
    createCharge: permissionProcedure("invoices", "create")
      .input(createInvoiceChargeInputSchema)
      .mutation(({ ctx, input }) =>
        ctx.prisma.invoiceCharge.create({
          data: { ...input, description: input.description ?? null, organizationId: ctx.organization.organizationId },
        }),
      ),
    updateCharge: permissionProcedure("invoices", "edit")
      .input(updateInvoiceChargeInputSchema)
      .mutation(async ({ ctx, input }) => {
        await ctx.prisma.invoiceCharge.findFirstOrThrow({
          where: { id: input.id, organizationId: ctx.organization.organizationId },
        });
        return ctx.prisma.invoiceCharge.update({
          where: { id: input.id },
          data: { name: input.name, description: input.description },
        });
      }),
    deleteCharge: permissionProcedure("invoices", "delete")
      .input(deleteInvoiceChargeInputSchema)
      .mutation(async ({ ctx, input }) => {
        const charge = await ctx.prisma.invoiceCharge.findFirstOrThrow({
          where: { id: input.id, organizationId: ctx.organization.organizationId },
        });
        if (charge.isDefault)
          throw new TRPCError({ code: "BAD_REQUEST", message: "The default rent charge cannot be deleted." });
        await ctx.prisma.lease.updateMany({
          where: { organizationId: ctx.organization.organizationId, rentChargeId: input.id },
          data: { rentChargeId: null },
        });
        return ctx.prisma.invoiceCharge.delete({ where: { id: input.id }, select: { id: true } });
      }),
    list: publicProcedure.input(invoiceListInputSchema).query(async ({ ctx, input }) => {
      const permissions = await getRolePermissions(ctx.prisma, ctx.user.role);
      if (!permissions.invoices.view) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Permission denied: you cannot view invoices." });
      }
      await synchronizeOverdueInvoices(
        ctx.prisma,
        ctx.organization.organizationId,
        getCalendarDate(new Date(), ctx.organization.organization.timeZone),
      );
      const query = {
        where: {
          organizationId: ctx.organization.organizationId,
          ...(input.tenantId ? { recipients: { some: { tenantId: input.tenantId } } } : {}),
        },
        include: {
          lease: { select: { unit: { select: { name: true } } } },
          property: { select: { id: true, name: true } },
          recipients: { include: { tenant: { select: { id: true, firstName: true, lastName: true } } } },
        },
        orderBy: { dueOn: "desc" },
      } satisfies Prisma.InvoiceFindManyArgs;
      const invoices = permissions.tenants.view
        ? await ctx.prisma.invoice.findMany(query)
        : await ctx.prisma.invoice
            .findMany({ ...query, include: { ...query.include, recipients: false } })
            .then((invoices) => invoices.map((invoice) => ({ ...invoice, recipients: [] })));

      return invoices.map(({ lease, ...invoice }) => ({
        ...invoice,
        lease: { unitLabel: lease.unit?.name ?? "Not set" },
      }));
    }),
    byId: publicProcedure.input(invoiceByIdInputSchema).query(async ({ ctx, input }) => {
      await requirePermission(ctx.prisma, ctx.user.role, "invoices", "view");
      await synchronizeOverdueInvoices(
        ctx.prisma,
        ctx.organization.organizationId,
        getCalendarDate(new Date(), ctx.organization.organization.timeZone),
      );
      const invoice = await ctx.prisma.invoice.findFirst({
        where: { id: input.id, organizationId: ctx.organization.organizationId },
        include: {
          property: { select: { id: true, name: true } },
          tenant: { select: { id: true, firstName: true, lastName: true } },
          recipients: { include: { tenant: { select: { id: true, firstName: true, lastName: true } } } },
          lease: { select: { startsOn: true, endsOn: true, unit: { select: { name: true } } } },
          items: { orderBy: { id: "asc" } },
          payments: {
            orderBy: { paidOn: "desc" },
            include: { tenant: { select: { id: true, firstName: true, lastName: true } } },
          },
        },
      });

      if (!invoice) return null;

      return {
        ...invoice,
        lease: {
          startsOn: invoice.lease.startsOn,
          endsOn: invoice.lease.endsOn,
          unitLabel: invoice.lease.unit?.name ?? "Not set",
        },
      };
    }),
    pdf: publicProcedure.input(invoiceByIdInputSchema).query(async ({ ctx, input }) => {
      await requirePermission(ctx.prisma, ctx.user.role, "invoices", "view");
      await synchronizeOverdueInvoices(
        ctx.prisma,
        ctx.organization.organizationId,
        getCalendarDate(new Date(), ctx.organization.organization.timeZone),
      );
      const invoice = await ctx.prisma.invoice.findFirst({
        where: { id: input.id, organizationId: ctx.organization.organizationId },
        include: {
          property: {
            select: { name: true, line1: true, line2: true, city: true, region: true, postalCode: true },
          },
          tenant: { select: { firstName: true, lastName: true } },
          lease: { select: { unit: { select: { name: true } } } },
          items: { orderBy: { id: "asc" } },
          payments: {
            where: { reversedAt: null },
            orderBy: { paidOn: "desc" },
            include: { tenant: { select: { firstName: true, lastName: true } } },
          },
        },
      });
      if (!invoice) throw new TRPCError({ code: "NOT_FOUND", message: "Invoice not found." });

      const organizationLogo = await getObjectBuffer(
        ctx.organization.organization.avatarObjectKey,
        imageUploadMaxSizeBytes,
      );
      const organization = {
        addressLine1: ctx.organization.organization.addressLine1,
        addressLine2: ctx.organization.organization.addressLine2,
        city: ctx.organization.organization.city,
        region: ctx.organization.organization.region,
        postalCode: ctx.organization.organization.postalCode,
        phone: ctx.organization.organization.phone,
      };
      const fileName = `invoice-${String(invoice.invoiceNumber).padStart(7, "0")}.pdf`;
      const pdfInvoice = {
        ...invoice,
        lease: { unitLabel: invoice.lease.unit?.name ?? "Not set" },
      };
      const { renderInvoicePdf } = await import("../modules/invoice-pdf");
      const content = await renderInvoicePdf(pdfInvoice, organizationLogo, organization);
      await markRentInvoiceIssued(ctx.prisma, invoice);
      return { contentBase64: content.toString("base64"), fileName };
    }),
    createManual: publicProcedure.input(createManualInvoiceInputSchema).mutation(async ({ ctx, input }) => {
      await requirePermission(ctx.prisma, ctx.user.role, "invoices", "create");
      const organizationId = ctx.organization.organizationId;
      const rosterDate = getCalendarDate(new Date(), ctx.organization.organization.timeZone);
      const lease = await ctx.prisma.lease.findFirst({
        where: { id: input.leaseId, organizationId: ctx.organization.organizationId },
        select: {
          id: true,
          propertyId: true,
          status: true,
          revision: true,
          amendmentEffectiveOn: true,
          billingResponsibility: true,
          tenants: {
            where: leaseRosterWhere(rosterDate),
            orderBy: [{ createdAt: "asc" }, { tenantId: "asc" }],
            select: { tenantId: true },
          },
        },
      });
      if (!lease || lease.propertyId === null || lease.propertyId !== input.propertyId) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Select a lease for the chosen property." });
      }
      if (lease.status === LeaseStatus.draft) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Draft leases cannot receive invoices." });
      }

      const tenantId = input.tenantId ?? lease.tenants[0]?.tenantId;
      if (tenantId === undefined || !lease.tenants.some((tenant) => tenant.tenantId === tenantId)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "The selected tenant is not on this lease." });
      }
      let billingResponsibility = lease.billingResponsibility;
      if (lease.amendmentEffectiveOn && lease.amendmentEffectiveOn.toISOString().slice(0, 10) > rosterDate) {
        const amendment = await ctx.prisma.activityEvent.findFirst({
          where: {
            organizationId,
            subjectId: lease.id,
            subjectType: ActivitySubjectType.lease,
            action: "lease.amended",
          },
          orderBy: { id: "desc" },
          select: { metadata: true },
        });
        const metadata = amendment?.metadata;
        if (
          metadata &&
          typeof metadata === "object" &&
          "before" in metadata &&
          metadata.before &&
          typeof metadata.before === "object" &&
          "billingResponsibility" in metadata.before &&
          (metadata.before.billingResponsibility === "joint" || metadata.before.billingResponsibility === "individual")
        ) {
          billingResponsibility = metadata.before.billingResponsibility;
        }
      }
      const recipientTenantIds =
        billingResponsibility === "joint" ? lease.tenants.map(({ tenantId }) => tenantId) : [tenantId];

      const amountCents = input.items.reduce((total, item) => total + item.quantity * item.rateCents, 0);
      if (amountCents <= 0) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "An invoice must have a positive total." });
      }
      if (input.paidCents > amountCents) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Already paid cannot exceed the invoice total." });
      }
      const dueOn = new Date(input.dueOn);
      dueOn.setUTCHours(0, 0, 0, 0);

      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          return await ctx.prisma.$transaction(
            async (tx) => {
              const currentLease = await tx.lease.findFirst({
                where: { id: lease.id, organizationId, revision: lease.revision },
                select: { allowPartialPayments: true },
              });
              if (!currentLease) {
                throw new TRPCError({
                  code: "CONFLICT",
                  message: "The lease changed while creating the invoice. Reload it and try again.",
                });
              }
              if (
                !input.reconcileReceipt &&
                input.paidCents > 0 &&
                input.paidCents < amountCents &&
                (!currentLease.allowPartialPayments ||
                  !(await lockOrganizationPartialPaymentPolicy(tx, organizationId)))
              ) {
                throw new TRPCError({
                  code: "BAD_REQUEST",
                  message: "This lease requires the invoice to be paid in full.",
                });
              }
              const existingInvoice = await tx.invoice.findFirst({
                where: {
                  leaseId: lease.id,
                  ...(billingResponsibility === "joint" ? {} : { tenantId }),
                  periodStartsOn: dueOn,
                  isSecurityDeposit: false,
                },
                select: { invoiceNumber: true },
              });
              if (existingInvoice) {
                throw new TRPCError({
                  code: "CONFLICT",
                  message: `An invoice already exists for this lease and billing date (${formatInvoiceNumber(existingInvoice.invoiceNumber)}).`,
                });
              }
              // Create the invoice with its items and recipients
              const invoice = await tx.invoice.create({
                data: {
                  organizationId: ctx.organization.organizationId,
                  leaseId: lease.id,
                  propertyId: input.propertyId,
                  tenantId,
                  recipients: {
                    create: recipientTenantIds.map((tenantId) => ({
                      tenantId,
                    })),
                  },
                  periodStartsOn: dueOn,
                  periodEndsOn: dueOn,
                  dueOn,
                  amountCents,
                  balanceCents: amountCents - input.paidCents,
                  status: getInvoiceStatus(
                    dueOn,
                    amountCents - input.paidCents,
                    ctx.organization.organization.timeZone,
                  ),
                  paidOn: input.paidCents === amountCents ? dueOn : null,
                  paidByTenantId: input.paidCents === amountCents ? tenantId : null,
                  paymentMethod: input.paidCents === amountCents ? "other" : null,
                  items: {
                    create: input.items.map((item) => ({
                      ...item,
                      description: item.description || null,
                      amountCents: item.quantity * item.rateCents,
                    })),
                  },
                },
                include: { items: true },
              });
              await recordInvoiceActivity(tx, invoice, "invoice.created");
              if (input.paidCents > 0) {
                await tx.invoicePayment.create({
                  data: {
                    organizationId: ctx.organization.organizationId,
                    invoiceId: invoice.id,
                    tenantId,
                    amountCents: input.paidCents,
                    paidOn: dueOn,
                    paymentMethod: "other",
                  },
                });
                if (input.reconcileReceipt) {
                  await markInvoiceReceiptReconciliation(tx, organizationId, invoice.id);
                  await recordInvoiceActivity(
                    tx,
                    invoice,
                    "invoice.payment_recorded",
                    {
                      amountCents: input.paidCents,
                      paymentMethod: "other",
                      paidOn: dueOn.toISOString(),
                      tenantId,
                      reconcileReceipt: true,
                    },
                    ctx.user,
                  );
                }
              }
              return invoice;
            },
            { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
          );
        } catch (error) {
          if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034" && attempt < 2) {
            continue;
          }
          if (
            error instanceof Prisma.PrismaClientKnownRequestError &&
            (error.code === "P2002" || error.code === "P2034")
          ) {
            throw new TRPCError({
              code: "CONFLICT",
              message: "An invoice already exists for this lease and billing date.",
            });
          }
          throw error;
        }
      }
      throw new TRPCError({ code: "CONFLICT", message: "An invoice already exists for this lease and billing date." });
    }),
    recordPayment: publicProcedure.input(recordInvoicePaymentInputSchema).mutation(async ({ ctx, input }) => {
      await requirePermission(ctx.prisma, ctx.user.role, "invoices", "edit");
      try {
        return await ctx.prisma.$transaction(
          async (tx) => {
            const invoice = await tx.invoice.findFirstOrThrow({
              where: { id: input.id, organizationId: ctx.organization.organizationId },
              select: {
                id: true,
                invoiceNumber: true,
                propertyId: true,
                dueOn: true,
                balanceCents: true,
                recipients: {
                  select: { tenantId: true },
                },
                lease: {
                  select: { allowPartialPayments: true },
                },
              },
            });
            const responsibleTenantIds = new Set(invoice.recipients.map(({ tenantId }) => tenantId));

            if (!responsibleTenantIds.has(input.paidByTenantId)) {
              throw new TRPCError({
                code: "BAD_REQUEST",
                message: "Select a tenant responsible for this invoice.",
              });
            }
            if (input.amountCents > invoice.balanceCents) {
              throw new TRPCError({ code: "BAD_REQUEST", message: "Payment cannot exceed the remaining balance." });
            }
            if (
              !input.reconcileReceipt &&
              input.amountCents < invoice.balanceCents &&
              (!invoice.lease.allowPartialPayments ||
                !(await lockOrganizationPartialPaymentPolicy(tx, ctx.organization.organizationId)))
            ) {
              throw new TRPCError({
                code: "BAD_REQUEST",
                message: "This lease requires the invoice to be paid in full.",
              });
            }
            const balanceCents = invoice.balanceCents - input.amountCents;
            const payment = await tx.invoicePayment.create({
              data: {
                organizationId: ctx.organization.organizationId,
                invoiceId: input.id,
                tenantId: input.paidByTenantId,
                amountCents: input.amountCents,
                paymentMethod: input.paymentMethod,
                paidOn: input.paidOn,
              },
            });
            const updatedInvoice = await tx.invoice.update({
              where: { id: input.id },
              data: {
                balanceCents,
                paidOn: balanceCents === 0 ? input.paidOn : null,
                paidByTenantId: balanceCents === 0 ? input.paidByTenantId : null,
                paymentMethod: balanceCents === 0 ? input.paymentMethod : null,
                status: getInvoiceStatus(invoice.dueOn, balanceCents, ctx.organization.organization.timeZone),
              },
            });
            if (input.reconcileReceipt) {
              await markInvoiceReceiptReconciliation(tx, ctx.organization.organizationId, invoice.id);
            }
            await recordInvoiceActivity(
              tx,
              updatedInvoice,
              "invoice.payment_recorded",
              {
                amountCents: input.amountCents,
                paymentMethod: input.paymentMethod,
                paidOn: input.paidOn.toISOString(),
                tenantId: input.paidByTenantId,
                ...(input.reconcileReceipt ? { reconcileReceipt: true } : {}),
              },
              ctx.user,
            );
            return payment;
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        );
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") {
          throw new TRPCError({
            code: "CONFLICT",
            message: "This invoice changed while recording the payment. Please try again.",
          });
        }
        throw error;
      }
    }),
    recordPayments: publicProcedure.input(recordInvoicePaymentsInputSchema).mutation(async ({ ctx, input }) => {
      await requirePermission(ctx.prisma, ctx.user.role, "invoices", "edit");
      try {
        return await ctx.prisma.$transaction(
          async (tx) => {
            const invoice = await tx.invoice.findFirstOrThrow({
              where: { id: input.id, organizationId: ctx.organization.organizationId },
              select: {
                dueOn: true,
                balanceCents: true,
                recipients: {
                  select: { tenantId: true },
                },
                lease: {
                  select: { allowPartialPayments: true },
                },
              },
            });
            const responsibleTenantIds = new Set(invoice.recipients.map(({ tenantId }) => tenantId));

            if (input.payments.some(({ paidByTenantId }) => !responsibleTenantIds.has(paidByTenantId))) {
              throw new TRPCError({
                code: "BAD_REQUEST",
                message: "Select a tenant responsible for this invoice.",
              });
            }
            const paymentTotalCents = input.payments.reduce((total, payment) => total + payment.amountCents, 0);
            if (paymentTotalCents > invoice.balanceCents) {
              throw new TRPCError({ code: "BAD_REQUEST", message: "Payments cannot exceed the remaining balance." });
            }
            if (
              !input.reconcileReceipt &&
              paymentTotalCents < invoice.balanceCents &&
              (!invoice.lease.allowPartialPayments ||
                !(await lockOrganizationPartialPaymentPolicy(tx, ctx.organization.organizationId)))
            ) {
              throw new TRPCError({
                code: "BAD_REQUEST",
                message: "This lease requires the invoice to be paid in full.",
              });
            }
            const balanceCents = invoice.balanceCents - paymentTotalCents;
            const latestPayment = input.payments.reduce((latest, payment) =>
              payment.paidOn >= latest.paidOn ? payment : latest,
            );
            const payments = [];
            for (const payment of input.payments) {
              payments.push(
                await tx.invoicePayment.create({
                  data: {
                    organizationId: ctx.organization.organizationId,
                    invoiceId: input.id,
                    tenantId: payment.paidByTenantId,
                    amountCents: payment.amountCents,
                    paymentMethod: payment.paymentMethod,
                    paidOn: payment.paidOn,
                  },
                }),
              );
            }
            const updatedInvoice = await tx.invoice.update({
              where: { id: input.id },
              data: {
                balanceCents,
                paidOn: balanceCents === 0 ? latestPayment.paidOn : null,
                paidByTenantId: balanceCents === 0 ? latestPayment.paidByTenantId : null,
                paymentMethod: balanceCents === 0 ? latestPayment.paymentMethod : null,
                status: getInvoiceStatus(invoice.dueOn, balanceCents, ctx.organization.organization.timeZone),
              },
            });
            if (input.reconcileReceipt) {
              await markInvoiceReceiptReconciliation(tx, ctx.organization.organizationId, input.id);
            }
            for (const payment of input.payments) {
              await recordInvoiceActivity(
                tx,
                updatedInvoice,
                "invoice.payment_recorded",
                {
                  amountCents: payment.amountCents,
                  paymentMethod: payment.paymentMethod,
                  paidOn: payment.paidOn.toISOString(),
                  tenantId: payment.paidByTenantId,
                  ...(input.reconcileReceipt ? { reconcileReceipt: true } : {}),
                },
                ctx.user,
              );
            }
            return payments;
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        );
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") {
          throw new TRPCError({
            code: "CONFLICT",
            message: "This invoice changed while recording payments. Please try again.",
          });
        }
        throw error;
      }
    }),
    update: publicProcedure.input(updateInvoiceInputSchema).mutation(async ({ ctx, input }) => {
      await requirePermission(ctx.prisma, ctx.user.role, "invoices", "edit");
      const amountCents = input.items.reduce((total, item) => total + item.quantity * item.rateCents, 0);
      if (amountCents <= 0) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "An invoice must have a positive total." });
      }
      try {
        const dueOn = new Date(input.dueOn);
        dueOn.setUTCHours(0, 0, 0, 0);
        return await ctx.prisma.$transaction(
          async (tx) => {
            const invoice = await tx.invoice.findFirstOrThrow({
              where: { id: input.id, organizationId: ctx.organization.organizationId },
              select: { amountCents: true, balanceCents: true, status: true },
            });
            if (invoice.status === "void") {
              throw new TRPCError({ code: "BAD_REQUEST", message: "Void invoices cannot be edited." });
            }
            const paidCents = invoice.amountCents - invoice.balanceCents;
            if (paidCents > amountCents) {
              throw new TRPCError({
                code: "BAD_REQUEST",
                message: "Invoice total cannot be lower than payments received.",
              });
            }
            const latestPayment =
              amountCents === paidCents && invoice.balanceCents > 0
                ? await tx.invoicePayment.findFirst({
                    where: { invoiceId: input.id, organizationId: ctx.organization.organizationId, reversedAt: null },
                    orderBy: [{ paidOn: "desc" }, { id: "desc" }],
                    select: { paidOn: true, tenantId: true, paymentMethod: true },
                  })
                : null;
            const updatedInvoice = await tx.invoice.update({
              where: { id: input.id },
              data: {
                dueOn,
                amountCents,
                balanceCents: amountCents - paidCents,
                status: getInvoiceStatus(dueOn, amountCents - paidCents, ctx.organization.organization.timeZone),
                ...(amountCents > paidCents
                  ? { paidOn: null, paidByTenantId: null, paymentMethod: null }
                  : latestPayment
                    ? {
                        paidOn: latestPayment.paidOn,
                        paidByTenantId: latestPayment.tenantId,
                        paymentMethod: latestPayment.paymentMethod,
                      }
                    : {}),
                items: {
                  deleteMany: {},
                  create: input.items.map((item) => ({
                    ...item,
                    description: item.description || null,
                    amountCents: item.quantity * item.rateCents,
                  })),
                },
              },
              include: { items: { orderBy: { id: "asc" } } },
            });
            await recordInvoiceActivity(tx, updatedInvoice, "invoice.updated");
            return updatedInvoice;
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        );
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") {
          throw new TRPCError({ code: "CONFLICT", message: "This invoice changed while saving. Please try again." });
        }
        throw error;
      }
    }),
    delete: publicProcedure.input(deleteInvoiceInputSchema).mutation(async ({ ctx, input }) => {
      await requirePermission(ctx.prisma, ctx.user.role, "invoices", "delete");
      try {
        return await ctx.prisma.$transaction(
          async (tx) => {
            const invoice = await tx.invoice.findFirstOrThrow({
              where: { id: input.id, organizationId: ctx.organization.organizationId },
              select: {
                id: true,
                amountCents: true,
                balanceCents: true,
                paidOn: true,
                paidByTenantId: true,
                paymentMethod: true,
                status: true,
                _count: { select: { payments: true } },
              },
            });
            if (hasInvoicePaymentHistory(invoice, invoice._count.payments)) {
              throw new TRPCError({
                code: "BAD_REQUEST",
                message: "Invoices with payment history cannot be deleted.",
              });
            }
            return tx.invoice.delete({ where: { id: invoice.id }, select: { id: true } });
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        );
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") {
          throw new TRPCError({ code: "CONFLICT", message: "This invoice changed while deleting. Please try again." });
        }
        throw error;
      }
    }),
    reversePayment: publicProcedure.input(reverseInvoicePaymentInputSchema).mutation(async ({ ctx, input }) => {
      await requirePermission(ctx.prisma, ctx.user.role, "invoices", "delete");
      try {
        return await ctx.prisma.$transaction(
          async (tx) => {
            const payment = await tx.invoicePayment.findFirstOrThrow({
              where: { id: input.id, organizationId: ctx.organization.organizationId },
              select: { invoiceId: true, amountCents: true, reversedAt: true },
            });
            if (payment.reversedAt) return { id: input.id };
            const invoice = await tx.invoice.findFirstOrThrow({
              where: { id: payment.invoiceId, organizationId: ctx.organization.organizationId },
              select: { amountCents: true, balanceCents: true, dueOn: true, status: true },
            });
            if (invoice.status === "void" || invoice.balanceCents + payment.amountCents > invoice.amountCents) {
              throw new TRPCError({
                code: "CONFLICT",
                message:
                  "This payment cannot be reversed because the invoice balance is inconsistent or the invoice is void.",
              });
            }
            const reversedAt = new Date();
            await tx.invoicePayment.update({
              where: { id: input.id },
              data: {
                reversedAt,
                reversedById: String(ctx.user.id),
                reversedByName: ctx.user.name,
                reversalReason: input.reason,
              },
            });
            const balanceCents = invoice.balanceCents + payment.amountCents;
            const updatedInvoice = await tx.invoice.update({
              where: { id: payment.invoiceId },
              data: {
                balanceCents,
                status: getInvoiceStatus(invoice.dueOn, balanceCents, ctx.organization.organization.timeZone),
                paidOn: null,
                paidByTenantId: null,
                paymentMethod: null,
              },
            });
            await tx.note.create({
              data: {
                invoiceId: payment.invoiceId,
                body: `Payment of $${(payment.amountCents / 100).toFixed(2)} reversed by ${ctx.user.name}.\nReason: ${input.reason}`,
              },
            });
            await recordInvoiceActivity(
              tx,
              updatedInvoice,
              "invoice.payment_reversed",
              {
                paymentId: input.id,
                amountCents: payment.amountCents,
                reason: input.reason,
              },
              ctx.user,
            );
            return { id: input.id };
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        );
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") {
          throw new TRPCError({
            code: "CONFLICT",
            message: "This invoice changed while reversing the payment. Please try again.",
          });
        }
        throw error;
      }
    }),
  }),
  tags: router({
    list: organizationApiProcedure.query(({ ctx }) =>
      ctx.prisma.tag.findMany({
        where: { organizationId: ctx.organizationScope.organizationId },
        orderBy: [{ sortOrder: "asc" }, { label: "asc" }],
        select: { id: true, label: true, sortOrder: true },
      }),
    ),
    create: organizationApiProcedure.input(createTagInputSchema).mutation(({ ctx, input }) =>
      ctx.prisma.tag.create({
        data: { organizationId: ctx.organizationScope.organizationId, label: input.label },
        select: { id: true, label: true, sortOrder: true },
      }),
    ),
  }),
  maintenanceCategories: router({
    list: publicProcedure.query(({ ctx }) =>
      ctx.prisma.maintenanceCategory.findMany({
        where: { organizationId: ctx.organization.organizationId },
        orderBy: [{ sortOrder: "asc" }, { label: "asc" }],
        select: { id: true, label: true, sortOrder: true },
      }),
    ),
  }),
  landlords: router({
    list: publicProcedure.query(({ ctx }) =>
      ctx.prisma.landlord.findMany({
        where: { organizationId: ctx.organization.organizationId },
        orderBy: [{ lastName: "asc" }, { firstName: "asc" }],
        select: { id: true, firstName: true, lastName: true, email: true },
      }),
    ),
  }),
  applicationStatuses: router({
    list: permissionProcedure("applications", "view").query(({ ctx }) =>
      ctx.prisma.applicationStatus.findMany({
        where: { organizationId: ctx.organization.organizationId },
        orderBy: [{ sortOrder: "asc" }, { label: "asc" }],
        select: { id: true, label: true, sortOrder: true, isActive: true },
      }),
    ),
    create: permissionProcedure("applications", "edit")
      .input(applicationStatusInputSchema)
      .mutation(async ({ ctx, input }) => {
        try {
          return await ctx.prisma.applicationStatus.create({
            data: { organizationId: ctx.organization.organizationId, ...input },
          });
        } catch (error) {
          if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
            throw new TRPCError({ code: "BAD_REQUEST", message: "An application status already uses this label." });
          }
          throw error;
        }
      }),
    update: permissionProcedure("applications", "edit")
      .input(updateApplicationStatusInputSchema)
      .mutation(async ({ ctx, input }) => {
        await ctx.prisma.applicationStatus.findFirstOrThrow({
          where: { id: input.id, organizationId: ctx.organization.organizationId },
          select: { id: true },
        });
        const { id, ...data } = input;
        try {
          return await ctx.prisma.applicationStatus.update({ where: { id }, data });
        } catch (error) {
          if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
            throw new TRPCError({ code: "BAD_REQUEST", message: "An application status already uses this label." });
          }
          throw error;
        }
      }),
    reorder: permissionProcedure("applications", "edit")
      .input(reorderApplicationStatusesInputSchema)
      .mutation(async ({ ctx, input }) => {
        const statuses = await ctx.prisma.applicationStatus.findMany({
          where: { organizationId: ctx.organization.organizationId },
          select: { id: true },
        });
        const statusIds = new Set(statuses.map((status) => status.id));
        const submittedIds = new Set(input.ids);
        if (
          statuses.length !== input.ids.length ||
          submittedIds.size !== input.ids.length ||
          !input.ids.every((id) => statusIds.has(id))
        ) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Provide each active organization status exactly once.",
          });
        }
        return ctx.prisma.$transaction(
          input.ids.map((id, sortOrder) => ctx.prisma.applicationStatus.update({ where: { id }, data: { sortOrder } })),
        );
      }),
  }),
  applications: router({
    list: permissionProcedure("applications", "view").query(({ ctx }) =>
      ctx.prisma.application.findMany({
        where: { organizationId: ctx.organization.organizationId, archivedAt: null },
        orderBy: [{ submittedOn: "desc" }, { id: "desc" }],
        include: {
          property: { select: { id: true, name: true } },
          applicant: true,
          status: { select: { id: true, label: true } },
        },
      }),
    ),
    byId: permissionProcedure("applications", "view")
      .input(applicationByIdInputSchema)
      .query(({ ctx, input }) =>
        ctx.prisma.application.findFirst({
          where: { id: input.id, organizationId: ctx.organization.organizationId },
          include: {
            property: { select: { id: true, name: true, city: true, region: true } },
            applicant: true,
            status: { select: { id: true, label: true } },
          },
        }),
      ),
    create: permissionProcedure("applications", "create")
      .input(createApplicationInputSchema)
      .mutation(async ({ ctx, input }) => {
        const [property, status] = await Promise.all([
          ctx.prisma.property.findFirst({
            where: { id: input.propertyId, organizationId: ctx.organization.organizationId },
            select: { id: true },
          }),
          ctx.prisma.applicationStatus.findFirst({
            where: { id: input.statusId, organizationId: ctx.organization.organizationId, isActive: true },
            select: { id: true },
          }),
        ]);
        if (!property) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Selected property must belong to the active organization.",
          });
        }
        if (!status) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Selected status must belong to the active organization.",
          });
        }

        return ctx.prisma.$transaction(async (tx) => {
          const applicant = await tx.applicant.create({
            data: { organizationId: ctx.organization.organizationId, ...getApplicantData(input.applicant) },
          });

          return tx.application.create({
            data: {
              organizationId: ctx.organization.organizationId,
              propertyId: input.propertyId,
              statusId: input.statusId,
              annualIncomeCents: input.annualIncomeCents,
              requestedMoveInDate: input.requestedMoveInDate,
              applicantId: applicant.id,
            },
          });
        });
      }),
    update: permissionProcedure("applications", "edit")
      .input(updateApplicationInputSchema)
      .mutation(async ({ ctx, input }) => {
        const application = await ctx.prisma.application.findFirstOrThrow({
          where: { id: input.id, organizationId: ctx.organization.organizationId },
          select: { applicantId: true, statusId: true },
        });
        const [property, status] = await Promise.all([
          ctx.prisma.property.findFirst({
            where: { id: input.propertyId, organizationId: ctx.organization.organizationId },
            select: { id: true },
          }),
          ctx.prisma.applicationStatus.findFirst({
            where: {
              id: input.statusId,
              organizationId: ctx.organization.organizationId,
              OR: [{ isActive: true }, { id: application.statusId }],
            },
            select: { id: true },
          }),
        ]);
        if (!property) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Selected property must belong to the active organization.",
          });
        }
        if (!status) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Selected status must belong to the active organization.",
          });
        }

        const applicantData = getApplicantData(input.applicant);
        return ctx.prisma.$transaction(async (tx) => {
          const applicantUsageCount = await tx.application.count({
            where: { organizationId: ctx.organization.organizationId, applicantId: application.applicantId },
          });
          const applicant =
            applicantUsageCount > 1
              ? await tx.applicant.create({
                  data: { organizationId: ctx.organization.organizationId, ...applicantData },
                })
              : await tx.applicant.update({ where: { id: application.applicantId }, data: applicantData });
          return tx.application.update({
            where: { id: input.id },
            data: {
              propertyId: input.propertyId,
              statusId: input.statusId,
              annualIncomeCents: input.annualIncomeCents,
              requestedMoveInDate: input.requestedMoveInDate,
              applicantId: applicant.id,
            },
          });
        });
      }),
    updateStatus: permissionProcedure("applications", "edit")
      .input(setApplicationStatusInputSchema)
      .mutation(async ({ ctx, input }) => {
        const application = await ctx.prisma.application.findFirstOrThrow({
          where: { id: input.id, organizationId: ctx.organization.organizationId },
          select: { id: true, statusId: true },
        });
        const status = await ctx.prisma.applicationStatus.findFirst({
          where: {
            id: input.statusId,
            organizationId: ctx.organization.organizationId,
            OR: [{ isActive: true }, { id: application.statusId }],
          },
          select: { id: true },
        });
        if (!status) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Selected status must belong to the active organization.",
          });
        }
        return ctx.prisma.application.update({ where: { id: input.id }, data: { statusId: input.statusId } });
      }),
    archive: permissionProcedure("applications", "archive")
      .input(applicationByIdInputSchema)
      .mutation(async ({ ctx, input }) => {
        await ctx.prisma.application.findFirstOrThrow({
          where: { id: input.id, organizationId: ctx.organization.organizationId, archivedAt: null },
          select: { id: true },
        });
        return ctx.prisma.application.update({ where: { id: input.id }, data: { archivedAt: new Date() } });
      }),
    reactivate: permissionProcedure("applications", "archive")
      .input(applicationByIdInputSchema)
      .mutation(async ({ ctx, input }) => {
        await ctx.prisma.application.findFirstOrThrow({
          where: { id: input.id, organizationId: ctx.organization.organizationId },
          select: { id: true },
        });
        return ctx.prisma.application.update({ where: { id: input.id }, data: { archivedAt: null } });
      }),
    delete: permissionProcedure("applications", "delete")
      .input(applicationByIdInputSchema)
      .mutation(async ({ ctx, input }) => {
        await ctx.prisma.$transaction(async (tx) => {
          const application = await tx.application.findFirstOrThrow({
            where: { id: input.id, organizationId: ctx.organization.organizationId },
            select: { applicantId: true },
          });
          await tx.application.delete({ where: { id: input.id } });
          await tx.applicant.deleteMany({
            where: {
              id: application.applicantId,
              organizationId: ctx.organization.organizationId,
              applications: { none: {} },
            },
          });
        });
      }),
  }),
  maintenance: router({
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
          throw new Error("Selected units must belong to the chosen property.");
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
            throw new Error("The selected tenant is not assigned to the selected unit.");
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
  }),
  activityEvents: router({
    /** Lists immutable activity events globally or for one subject. */
    list: publicProcedure.input(activityEventListInputSchema).query(async ({ ctx, input }) => {
      if (input.subjectType === ActivitySubjectType.lease) {
        await requirePermission(ctx.prisma, ctx.user.role, "leases", "view");
      }
      const permissions = await getRolePermissions(ctx.prisma, ctx.user.role);
      const canViewProperties = permissions.properties.view;
      const canViewInvoices = permissions.invoices.view;
      if (input.subjectType === ActivitySubjectType.property && !canViewProperties) return [];
      if (input.subjectType === ActivitySubjectType.invoice && !canViewInvoices) return [];
      const excludedSubjectTypes: ActivitySubjectType[] = [ActivitySubjectType.lease];
      if (!canViewProperties) excludedSubjectTypes.push(ActivitySubjectType.property);
      if (!canViewInvoices) excludedSubjectTypes.push(ActivitySubjectType.invoice);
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
  }),
  unitOptions: router({
    /** Lists the available utility and amenity options for units. */
    list: organizationApiProcedure.query(async ({ ctx }) => {
      const [utilities, amenityTypes] = await Promise.all([
        ctx.prisma.utilityType.findMany({
          where: { organizationId: ctx.organizationScope.organizationId },
          orderBy: [{ sortOrder: "asc" }, { label: "asc" }],
          select: { id: true, label: true, sortOrder: true },
        }),
        ctx.prisma.amenityType.findMany({
          where: { organizationId: ctx.organizationScope.organizationId },
          orderBy: [{ sortOrder: "asc" }, { label: "asc" }],
          select: { id: true, label: true, sortOrder: true },
        }),
      ]);

      return { utilities, amenityTypes };
    }),
  }),
  amenities: router({
    /** Lists the available amenity options. */
    list: organizationApiProcedure.query(({ ctx }) =>
      ctx.prisma.amenityType.findMany({
        where: { organizationId: ctx.organizationScope.organizationId },
        orderBy: [{ sortOrder: "asc" }, { label: "asc" }],
        select: { id: true, label: true, sortOrder: true },
      }),
    ),
    /** Updates an amenity option. */
    update: organizationApiProcedure.input(updateAmenityInputSchema).mutation(async ({ ctx, input }) => {
      await ctx.prisma.amenityType.findFirstOrThrow({
        where: { id: input.id, organizationId: ctx.organizationScope.organizationId },
      });
      return ctx.prisma.amenityType.update({
        where: { id: input.id },
        data: { label: input.label, sortOrder: input.sortOrder },
        select: { id: true, label: true, sortOrder: true },
      });
    }),
  }),
  notes: router({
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
  }),
  leaseOperations: leaseOperationsRouter,
  leases: router({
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

              await tx.property.findFirstOrThrow({ where: { id: input.propertyId, organizationId } });
              await requireAvailableLeaseUnit(tx, { id: input.unitId, propertyId: input.propertyId });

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
          if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") {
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
      .query(({ ctx, input }) =>
        ctx.prisma.lease.findFirst({
          where: {
            organizationId: ctx.organization.organizationId,
            leaseDraftKey: input.leaseDraftKey,
            status: LeaseStatus.draft,
            archivedAt: null,
          },
          include: { tenants: true },
        }),
      ),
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
            renewal: { select: { id: true } },
            draftStep: true,
            revision: true,
            startsOn: true,
            endsOn: true,
            monthlyRentCents: true,
            rentChargeId: true,
            rentDueDay: true,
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
        const current = {
          ...lease,
          currencyCode: lease.currencyCode ?? organization.currencyCode ?? "USD",
          tenants: roster.map(({ tenant }) => tenant),
          tenantAllocations: roster.flatMap(({ tenant, rentShareCents, depositShareCents }) =>
            rentShareCents === null
              ? []
              : [{ tenantId: tenant.id, rentShareCents, depositShareCents: depositShareCents ?? 0 }],
          ),
          hasPendingAmendment: false,
        };
        const before = (await loadPendingLeaseTerms(ctx.prisma, organizationId, new Date(billingDate), [lease])).get(
          lease.id,
        );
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
          storedEvents.some(({ action }) => action === "lease.amended" || action === "lease.termination_recorded") &&
          !(await getRolePermissions(ctx.prisma, ctx.user.role)).invoices.view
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
            error instanceof Prisma.PrismaClientKnownRequestError &&
            ["P2002", "P2003", "P2025", "P2034"].includes(error.code)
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
              const propertyChanged = data.propertyId !== undefined && data.propertyId !== current.propertyId;
              const billingResponsibilityChanged =
                data.billingResponsibility !== undefined &&
                data.billingResponsibility !== current.billingResponsibility;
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
                monthlyRentCents:
                  data.monthlyRentCents === undefined ? current.monthlyRentCents : data.monthlyRentCents,
                rentChargeId: data.rentChargeId === undefined ? current.rentChargeId : data.rentChargeId,
                securityDepositCents:
                  data.securityDepositCents === undefined ? current.securityDepositCents : data.securityDepositCents,
                depositTerms: data.depositTerms ?? current.depositTerms,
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
              if (!parsed.success)
                throw new TRPCError({ code: "BAD_REQUEST", message: parsed.error.issues[0]?.message });

              if (parsed.data.propertyId !== null) {
                await tx.property.findFirstOrThrow({ where: { id: parsed.data.propertyId, organizationId } });
              }
              if (parsed.data.rentChargeId !== null && parsed.data.rentChargeId !== undefined) {
                await tx.invoiceCharge.findFirstOrThrow({ where: { id: parsed.data.rentChargeId, organizationId } });
              }
              if (parsed.data.unitId !== null) {
                await requireAvailableLeaseUnit(tx, { id: parsed.data.unitId, propertyId: parsed.data.propertyId! });
              }

              if (data.tenantIds !== undefined) {
                const tenants = await tx.tenant.findMany({
                  where: { id: { in: data.tenantIds }, organizationId },
                  select: { id: true },
                });
                if (tenants.length !== data.tenantIds.length) {
                  throw new TRPCError({ code: "NOT_FOUND", message: "One or more residents not found." });
                }
              }

              const currentTenantIds = new Set(current.tenants.map(({ tenantId }) => tenantId));
              const addedTenant = parsed.data.tenantIds?.some((tenantId) => !currentTenantIds.has(tenantId));
              if (
                parsed.data.billingResponsibility === "individual" &&
                (parsed.data.tenantIds?.length ?? 0) > 0 &&
                data.tenantAllocations === undefined &&
                (billingResponsibilityChanged || addedTenant)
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

              if (
                data.tenantIds !== undefined ||
                data.tenantAllocations !== undefined ||
                billingResponsibilityChanged
              ) {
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
          if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") {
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
                if (lease.status !== LeaseStatus.draft) {
                  if (
                    lease.revision === input.expectedRevision + 1 &&
                    (lease.status === LeaseStatus.active || lease.status === LeaseStatus.scheduled)
                  ) {
                    const invoiceSummary = await getLeaseRentInvoiceSummary(tx, organizationId, lease.id, 1);
                    return { ...lease, invoiceSummary };
                  }
                  throw new TRPCError({ code: "CONFLICT", message: "This lease is already finalized." });
                }
                if (lease.revision !== input.expectedRevision) {
                  throw new TRPCError({ code: "CONFLICT", message: "Lease draft has changed. Reload and try again." });
                }

                const validation = createLeaseInputSchema.safeParse({
                  propertyId: lease.propertyId,
                  unitId: lease.unitId,
                  tenantIds: lease.tenants.map(({ tenantId }) => tenantId),
                  termType: lease.termType,
                  monthlyRentCents: lease.monthlyRentCents,
                  rentChargeId: lease.rentChargeId,
                  securityDepositCents: lease.securityDepositCents,
                  rentDueDay: lease.rentDueDay,
                  continueMonthToMonthAfterEnd: lease.continueMonthToMonthAfterEnd,
                  billingResponsibility: lease.billingResponsibility,
                  allowPartialPayments: lease.allowPartialPayments,
                  startsOn: lease.startsOn,
                  endsOn: lease.endsOn,
                  status: LeaseStatus.active,
                  tenantAllocations:
                    lease.billingResponsibility === "individual"
                      ? lease.tenants.map(({ tenantId, rentShareCents, depositShareCents }) => ({
                          tenantId,
                          rentShareCents,
                          depositShareCents,
                        }))
                      : [],
                });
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
                await tx.property.findFirstOrThrow({
                  where: { id: completeLease.propertyId, organizationId },
                });
                await requireAvailableLeaseUnit(tx, { id: completeLease.unitId, propertyId: completeLease.propertyId });
                const tenants = await tx.tenant.findMany({
                  where: { id: { in: completeLease.tenantIds }, organizationId },
                  select: { id: true },
                });
                if (tenants.length !== completeLease.tenantIds.length) {
                  throw new TRPCError({ code: "NOT_FOUND", message: "One or more residents not found." });
                }

                const overlappingLease = await tx.lease.findFirst({
                  where: leaseOverlapWhere(
                    organizationId,
                    completeLease.unitId,
                    completeLease.startsOn,
                    completeLease.endsOn,
                    lease.id,
                    completeLease.continueMonthToMonthAfterEnd,
                  ),
                  select: { id: true },
                });
                if (overlappingLease) {
                  throw new TRPCError({ code: "CONFLICT", message: "This unit has a lease with overlapping dates." });
                }
                if (lease.renewedFromId) {
                  const sourceLease = await tx.lease.findFirst({
                    where: { id: lease.renewedFromId, organizationId },
                    select: { propertyId: true, unitId: true, endsOn: true },
                  });
                  if (
                    !sourceLease ||
                    sourceLease.propertyId !== completeLease.propertyId ||
                    sourceLease.unitId !== completeLease.unitId ||
                    !sourceLease.endsOn ||
                    completeLease.startsOn <= sourceLease.endsOn
                  ) {
                    throw new TRPCError({
                      code: "CONFLICT",
                      message: "This renewal no longer matches the source lease's property, unit, or end date.",
                    });
                  }
                }

                const organization = await tx.organization.findUniqueOrThrow({
                  where: { id: organizationId },
                  select: { timeZone: true, currencyCode: true },
                });
                const today = getCalendarDate(new Date(), organization.timeZone);
                const depositTerms = leaseDepositTermsSchema.safeParse(lease.depositTerms ?? []);
                if (!depositTerms.success) {
                  throw new TRPCError({
                    code: "BAD_REQUEST",
                    message: "Lease terms: Check the security deposit details.",
                  });
                }
                let depositCharges;
                try {
                  depositCharges = planLeaseDeposits({ ...completeLease, depositTerms: depositTerms.data }, today);
                } catch (error) {
                  throw new TRPCError({
                    code: "BAD_REQUEST",
                    message:
                      error instanceof Error ? `Lease terms: ${error.message}` : "Check the security deposit details.",
                  });
                }
                if (depositCharges.some(({ payment }) => payment)) {
                  await requirePermission(tx, ctx.user.role, "invoices", "edit");
                }
                const currencyCode = lease.currencyCode ?? organization.currencyCode ?? "USD";
                const rentCharges = planCompleteLeaseRentCharges({
                  monthlyRentCents: completeLease.monthlyRentCents,
                  rentDueDay: completeLease.rentDueDay,
                  startsOn: completeLease.startsOn,
                  endsOn: completeLease.endsOn,
                  billingResponsibility: completeLease.billingResponsibility,
                  tenantIds: completeLease.tenantIds,
                  tenantAllocations: completeLease.tenantAllocations.map(({ tenantId, rentShareCents }) => ({
                    tenantId,
                    rentShareCents,
                  })),
                });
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
                const status =
                  completeLease.startsOn.toISOString().slice(0, 10) > today
                    ? LeaseStatus.scheduled
                    : LeaseStatus.active;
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
                    rentChargeId: rentChargeId ?? undefined,
                    depositTerms: [],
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
                await recordActivityEvent(tx, {
                  organizationId,
                  subjectType: ActivitySubjectType.lease,
                  subjectId: lease.id,
                  subjectLabel: `Lease #${lease.id}`,
                  propertyId: completeLease.propertyId,
                  action: "lease.finalized",
                  metadata: { ...invoiceSummary, billingRevision: 1 },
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
              error instanceof Prisma.PrismaClientKnownRequestError &&
              (error.code === "P2034" || error.code === "P2002")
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
                const property = await tx.property.findFirstOrThrow({
                  where: { id: propertyId, organizationId: ctx.organization.organizationId },
                });
                await requireAvailableLeaseUnit(tx, { id: unitId, propertyId });
                if (rentChargeId != null) {
                  await tx.invoiceCharge.findFirstOrThrow({
                    where: { id: rentChargeId, organizationId: ctx.organization.organizationId },
                  });
                }
                const tenants = await tx.tenant.findMany({
                  where: { id: { in: tenantIds }, organizationId: ctx.organization.organizationId },
                });
                if (tenants.length !== tenantIds.length) {
                  throw new TRPCError({ code: "NOT_FOUND", message: "One or more tenants not found." });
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
                          organizationId: ctx.organization.organizationId,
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

                if (leaseData.status === LeaseStatus.active || leaseData.status === LeaseStatus.notice) {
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

                if (leaseData.status === LeaseStatus.active || leaseData.status === LeaseStatus.notice) {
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
            if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034")) {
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
  }),
  units: router({
    /** Lists units, optionally filtered to a property. */
    list: apiPermissionProcedure("units", "view")
      .input(listUnitsInputSchema)
      .query(async ({ ctx, input }) => {
        const units = await ctx.prisma.unit.findMany({
          where: {
            property: { organizationId: ctx.organizationScope.organizationId },
            ...(input.archived === "all" ? {} : { archivedAt: input.archived === "archived" ? { not: null } : null }),
            ...(input.propertyId ? { propertyId: input.propertyId } : {}),
          },
          orderBy: [{ propertyId: "asc" }, { createdAt: "asc" }],
          include: {
            amenities: {
              select: { option: { select: { id: true, label: true } } },
            },
            utilities: {
              select: { option: { select: { id: true, label: true } } },
            },
          },
        });

        return units.map(serializeUnit);
      }),
    /** Returns a unit by its ID. */
    byId: apiPermissionProcedure("units", "view")
      .input(unitByIdInputSchema)
      .query(async ({ ctx, input }) => {
        const unit = await ctx.prisma.unit.findFirst({
          where: { id: input.id, property: { organizationId: ctx.organizationScope.organizationId } },
          include: {
            amenities: {
              select: { option: { select: { id: true, label: true } } },
            },
            utilities: {
              select: { option: { select: { id: true, label: true } } },
            },
          },
        });

        if (!unit && ctx.transport === "rest") throw new TRPCError({ code: "NOT_FOUND", message: "Unit not found." });
        return unit ? serializeUnit(unit) : null;
      }),
    /** Creates a unit for a property. */
    create: apiPermissionProcedure("units", "create")
      .input(createUnitInputSchema)
      .mutation(async ({ ctx, input }) => {
        await requirePrincipalPermission(ctx, "properties", "view");
        const { propertyId, ...unitDetails } = input;
        await ctx.prisma.property.findFirstOrThrow({
          where: { id: propertyId, organizationId: ctx.organizationScope.organizationId },
        });
        await validateUnitOptionIds(ctx.prisma, ctx.organizationScope.organizationId, [unitDetails]);

        return ctx.prisma.unit
          .create({
            data: getUnitCreateData(propertyId, unitDetails),
            include: {
              amenities: {
                select: { option: { select: { id: true, label: true } } },
              },
              utilities: {
                select: { option: { select: { id: true, label: true } } },
              },
            },
          })
          .then(serializeUnit);
      }),
    /** Updates a unit by its ID. */
    update: apiPermissionProcedure("units", "edit")
      .input(updateUnitInputSchema)
      .mutation(async ({ ctx, input }) => {
        await ctx.prisma.unit.findFirstOrThrow({
          where: { id: input.id, property: { organizationId: ctx.organizationScope.organizationId } },
        });
        await validateUnitOptionIds(ctx.prisma, ctx.organizationScope.organizationId, [input]);
        const unit = await ctx.prisma.$transaction(async (tx) => {
          await tx.unitUtility.deleteMany({ where: { unitId: input.id } });
          await tx.unitAmenity.deleteMany({ where: { unitId: input.id } });

          return tx.unit.update({
            where: { id: input.id },
            data: getUnitUpdateData(input),
            include: {
              amenities: {
                select: { option: { select: { id: true, label: true } } },
              },
              utilities: {
                select: { option: { select: { id: true, label: true } } },
              },
            },
          });
        });

        return serializeUnit(unit);
      }),
    /** Archives a unit while preserving all existing obligations and history. */
    archive: apiPermissionProcedure("units", "archive")
      .input(unitByIdInputSchema)
      .mutation(async ({ ctx, input }) =>
        serializeUnit(await changeUnitArchiveState(ctx.prisma, ctx.organizationScope.organizationId, input.id, true)),
      ),
    /** Restores a unit to operational views and new lease selectors. */
    reactivate: apiPermissionProcedure("units", "archive")
      .input(unitByIdInputSchema)
      .mutation(async ({ ctx, input }) =>
        serializeUnit(await changeUnitArchiveState(ctx.prisma, ctx.organizationScope.organizationId, input.id, false)),
      ),
    /** Deletes a unit without lease, maintenance, or note history. */
    delete: apiPermissionProcedure("units", "delete")
      .input(unitByIdInputSchema)
      .mutation(async ({ ctx, input }) => {
        try {
          const unit = await ctx.prisma.$transaction(
            async (tx) => {
              const unit = await tx.unit.findFirstOrThrow({
                where: { id: input.id, property: { organizationId: ctx.organizationScope.organizationId } },
                include: {
                  amenities: {
                    select: { option: { select: { id: true, label: true } } },
                  },
                  utilities: {
                    select: { option: { select: { id: true, label: true } } },
                  },
                },
              });

              const [lease, maintenanceTicket, note] = await Promise.all([
                tx.lease.findFirst({ where: { unitId: input.id }, select: { id: true } }),
                tx.maintenanceTicketUnit.findFirst({ where: { unitId: input.id }, select: { ticketId: true } }),
                tx.note.findFirst({ where: { unitId: input.id }, select: { id: true } }),
              ]);
              if (lease || maintenanceTicket || note) {
                throw new TRPCError({
                  code: "CONFLICT",
                  message: "Units with history cannot be deleted. Archive the unit to preserve its records.",
                });
              }

              await tx.unit.delete({ where: { id: input.id } });

              return unit;
            },
            { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
          );

          return serializeUnit(unit);
        } catch (error) {
          if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") {
            throw new TRPCError({ code: "CONFLICT", message: "The unit changed. Please try again." });
          }
          throw error;
        }
      }),
  }),
});

export type AppRouter = typeof appRouter;
