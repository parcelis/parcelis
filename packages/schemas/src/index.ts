import { z } from "zod";

export type FeatureFlags = { applications: boolean; portal: boolean };

export function getFeatureFlags(env: Record<string, string | undefined>): FeatureFlags {
  return {
    applications: env.FEATURE_FLAG_APPLICATIONS_ENABLED === "true",
    portal: env.FEATURE_FLAG_PORTAL_ENABLED === "true",
  };
}

export function isApplicationResource(resource: string) {
  return resource === "applications" || resource === "application_notes";
}

export * from "./lease-rent-schedule.ts";
export * from "./lease-renewal.ts";
export * from "./invoice-charge-description.ts";
export * from "./invoice-payment-history.ts";

const idSchema = z.coerce.number().int().positive();
const maxDatabaseInteger = 2_147_483_647;
export const imageUploadMaxSizeBytes = 2 * 1024 * 1024;
export const imageUploadMaxSizeMessage = `Images must be ${imageUploadMaxSizeBytes / 1024 / 1024} MB or smaller.`;

export function formatInvoiceNumber(invoiceNumber: number) {
  return `INV-${String(invoiceNumber).padStart(7, "0")}`;
}

export function formatMaintenanceTicketNumber(ticketNumber: number) {
  return `MNT-${String(ticketNumber).padStart(7, "0")}`;
}

export const authenticationUnavailableMessage =
  "Sign-in is temporarily unavailable. Please contact your administrator.";
export const signInAccountChoiceRequired = "Choose which account to open.";

export const authCredentialsInputSchema = z.object({
  email: z
    .string()
    .trim()
    .email()
    .max(254)
    .transform((email) => email.toLowerCase()),
  password: z.string().min(12).max(1024),
});

export const setupModeSchema = z.enum(["fresh", "demo"]);
export type SetupMode = z.infer<typeof setupModeSchema>;

export const authLoginInputSchema = authCredentialsInputSchema;
export const authRegisterInputSchema = authCredentialsInputSchema.extend({
  setupMode: setupModeSchema.default("fresh"),
});
export const requestPasswordResetInputSchema = z.object({
  email: z
    .string()
    .trim()
    .email()
    .max(254)
    .transform((email) => email.toLowerCase()),
});
export const requestEmailVerificationInputSchema = requestPasswordResetInputSchema;
export const verifyEmailInputSchema = z.object({
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});
export const tenantPortalInvitationInputSchema = verifyEmailInputSchema;
export const acceptTenantPortalInvitationInputSchema = tenantPortalInvitationInputSchema.extend({
  password: authCredentialsInputSchema.shape.password.optional(),
});
export const confirmEmailChangeInputSchema = verifyEmailInputSchema;
export const resetPasswordInputSchema = z
  .object({
    token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    password: z.string().min(12).max(1024),
    reenterPassword: z.string().min(12).max(1024),
  })
  .refine((input) => input.password === input.reenterPassword, {
    message: "New passwords do not match.",
    path: ["reenterPassword"],
  });
export const changePasswordInputSchema = z
  .object({
    currentPassword: z.string().min(1).max(1024),
    newPassword: z.string().min(12).max(1024),
    reenterPassword: z.string().min(12).max(1024),
  })
  .refine((input) => input.newPassword === input.reenterPassword, {
    message: "New passwords do not match.",
    path: ["reenterPassword"],
  });

// API token expiration options
export const apiTokenExpirationValues = ["7_days", "1_month", "3_months", "6_months", "12_months", "never"] as const;

// API token expiration schema
export const apiTokenExpirationSchema = z.enum(apiTokenExpirationValues);

// API token expiration type
export type ApiTokenExpiration = z.infer<typeof apiTokenExpirationSchema>;

// Create API token input schema
export const createApiTokenInputSchema = z.object({
  name: z.string().trim().min(1).max(100),
  expiration: apiTokenExpirationSchema.default("7_days"),
});

// Create API token input type
export type CreateApiTokenInput = z.infer<typeof createApiTokenInputSchema>;

// List API tokens input schema
export const listApiTokensInputSchema = z.object({
  cursor: z.string().cuid().optional(),
  limit: z.number().int().min(1).max(100).default(25),
});

// List API tokens input type
export type ListApiTokensInput = z.infer<typeof listApiTokensInputSchema>;

// Revoke API token input schema
export const revokeApiTokenInputSchema = z.object({
  id: z.string().cuid(),
});

// Revoke API token input type
export type RevokeApiTokenInput = z.infer<typeof revokeApiTokenInputSchema>;

// API token metadata schema
export const apiTokenMetadataSchema = z.object({
  id: z.string().cuid(),
  name: z.string(),
  tokenPrefix: z.string(),
  createdByLabel: z.string(),
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime().nullable(),
  lastUsedAt: z.iso.datetime().nullable(),
  revokedAt: z.iso.datetime().nullable(),
  revokedByLabel: z.string().nullable(),
});

// API token metadata type
export type ApiTokenMetadata = z.infer<typeof apiTokenMetadataSchema>;

// List API tokens output schema
export const listApiTokensOutputSchema = z.object({
  items: z.array(apiTokenMetadataSchema),
  nextCursor: z.string().cuid().nullable(),
});

// List API tokens output type
export type ListApiTokensOutput = z.infer<typeof listApiTokensOutputSchema>;

export const apiTokenCredentialSchema = z.string().regex(/^pcls_api_[A-Za-z0-9_-]{43}$/);

// Create API token output type
export const createApiTokenOutputSchema = z.object({
  metadata: apiTokenMetadataSchema,
  token: apiTokenCredentialSchema,
});

export const userRoleValues = [
  "administrator",
  "property_manager",
  "lease_manager",
  "maintenance",
  "property_owner",
  "resident_manager",
] as const;
export const userRoleSchema = z.enum(userRoleValues);
export type UserRole = z.infer<typeof userRoleSchema>;
export const userAccountStatusSchema = z.enum(["pending", "active", "disabled"]);
export const primaryPermissionResourceValues = [
  "users",
  "properties",
  "units",
  "tenants",
  "leases",
  "applications",
  "maintenance",
  "invoices",
] as const;
export const notePermissionResourceValues = [
  "property_notes",
  "unit_notes",
  "tenant_notes",
  "application_notes",
  "maintenance_notes",
  "invoice_notes",
  "lease_notes",
] as const;
export const permissionResourceValues = [...primaryPermissionResourceValues, ...notePermissionResourceValues] as const;
export const permissionActionValues = ["view", "create", "edit", "archive", "delete"] as const;
export const permissionResourceSchema = z.enum(permissionResourceValues);
export const permissionActionSchema = z.enum(permissionActionValues);
export type PermissionResource = z.infer<typeof permissionResourceSchema>;
export type PermissionAction = z.infer<typeof permissionActionSchema>;
export type PermissionFlags = Partial<Record<PermissionAction, boolean>>;

export function supportsPermissionAction(resource: PermissionResource, action: PermissionAction) {
  return action !== "archive" || (resource !== "invoices" && !resource.endsWith("_notes"));
}

export const permissionCatalog: ReadonlyArray<{
  resource: PermissionResource;
  label: string;
  description: string;
  actions: readonly PermissionAction[];
}> = [
  {
    resource: "users",
    label: "Users",
    description: "User accounts and access to the organization.",
    actions: permissionActionValues,
  },
  {
    resource: "properties",
    label: "Properties",
    description: "Property records, details, images, and status.",
    actions: permissionActionValues,
  },
  {
    resource: "units",
    label: "Units",
    description: "Units and their amenities and utilities.",
    actions: permissionActionValues,
  },
  {
    resource: "tenants",
    label: "Tenants",
    description: "Tenant records, contacts, images, and status.",
    actions: permissionActionValues,
  },
  {
    resource: "leases",
    label: "Leases",
    description: "Lease records, tenant assignments, and lease status.",
    actions: permissionActionValues,
  },
  {
    resource: "applications",
    label: "Applications",
    description: "Rental applications, applicants, status, and archive state.",
    actions: permissionActionValues,
  },
  {
    resource: "maintenance",
    label: "Maintenance",
    description: "Maintenance tickets, attachments, and workflow status.",
    actions: permissionActionValues,
  },
  {
    resource: "invoices",
    label: "Invoices",
    description: "Invoices, payments, PDFs, and invoice status.",
    actions: permissionActionValues.filter((action) => action !== "archive"),
  },
];
export const notePermissionCatalog: ReadonlyArray<{
  resource: (typeof notePermissionResourceValues)[number];
  label: string;
  description: string;
}> = [
  { resource: "property_notes", label: "Property Notes", description: "Notes attached to properties." },
  { resource: "unit_notes", label: "Unit Notes", description: "Notes attached to units." },
  { resource: "tenant_notes", label: "Tenant Notes", description: "Notes attached to tenants." },
  {
    resource: "application_notes",
    label: "Application Notes",
    description: "Notes attached to rental applications.",
  },
  {
    resource: "maintenance_notes",
    label: "Maintenance Notes",
    description: "Notes attached to maintenance tickets.",
  },
  { resource: "invoice_notes", label: "Invoice Notes", description: "Notes attached to invoices." },
  { resource: "lease_notes", label: "Lease Notes", description: "Notes attached to leases." },
];
export const updateUserInputSchema = z.object({
  id: idSchema,
  name: z.string().trim().min(1).max(100),
  email: z
    .string()
    .trim()
    .email()
    .max(254)
    .transform((email) => email.toLowerCase())
    .optional(),
  phone: z.string().trim().max(50).nullable(),
  role: userRoleSchema,
});
export const createUserInputSchema = z.object({
  name: z.string().trim().min(1).max(100),
  email: z
    .string()
    .trim()
    .email()
    .max(254)
    .transform((email) => email.toLowerCase()),
  phone: z.string().trim().max(50).nullable(),
  password: z.string().min(12).max(1024),
  role: userRoleSchema,
});
export const updateUserProfileInputSchema = z.object({
  name: z.string().trim().min(1).max(100),
  phone: z.string().trim().max(50).nullable(),
});
export const changeEmailInputSchema = z.object({
  email: z
    .string()
    .trim()
    .email()
    .max(254)
    .transform((email) => email.toLowerCase()),
  currentPassword: z.string().min(1).max(1024),
});
export const cancelEmailChangeInputSchema = z.object({
  revision: z.string().uuid(),
});
export const updateUserProfileByIdInputSchema = updateUserProfileInputSchema.extend({
  id: idSchema,
  email: z
    .string()
    .trim()
    .email()
    .max(254)
    .transform((email) => email.toLowerCase())
    .optional(),
});
export const userProfileImageUploadInputSchema = z.object({
  id: idSchema,
  contentType: z.enum(["image/jpeg", "image/png", "image/webp", "image/gif"]),
  fileSize: z.number().int().min(1).max(imageUploadMaxSizeBytes),
  fileName: z.string().trim().min(1).max(255),
});
export const userProfileImageUploadCompleteInputSchema = z
  .object({
    id: idSchema,
    objectKey: z.string().regex(/^users\/\d+\/profile\/images\/[a-f0-9-]+\.(jpg|png|webp|gif)$/),
  })
  .strict();
export const userAccountStatusInputSchema = z.object({
  id: idSchema,
  accountStatus: z.enum(["active", "disabled"]),
});
export const deleteUserInputSchema = z.object({ id: idSchema });
export const roleResourcePermissionSchema = z
  .object({
    resource: permissionResourceSchema,
    view: z.boolean(),
    create: z.boolean(),
    edit: z.boolean(),
    archive: z.boolean().optional(),
    delete: z.boolean(),
  })
  .superRefine((permission, ctx) => {
    const supportsArchive = supportsPermissionAction(permission.resource, "archive");
    if (supportsArchive && permission.archive === undefined) {
      ctx.addIssue({ code: "custom", message: "Archive permission is required.", path: ["archive"] });
    }
    if (!supportsArchive && permission.archive) {
      ctx.addIssue({ code: "custom", message: "Archive permission cannot be enabled.", path: ["archive"] });
    }
  });
export const updateRolePermissionsInputSchema = z
  .object({
    role: userRoleSchema,
    permissions: z.array(roleResourcePermissionSchema).length(permissionResourceValues.length),
  })
  .superRefine(({ permissions }, ctx) => {
    if (new Set(permissions.map(({ resource }) => resource)).size !== permissionResourceValues.length) {
      ctx.addIssue({ code: "custom", message: "Each permission resource must be provided exactly once." });
    }
  });

export const organizationMemberRoleSchema = z.enum(["owner", "administrator", "member"]);
export const switchOrganizationInputSchema = z.object({ organizationId: idSchema });
export const organizationAddressSchema = z.object({
  line1: z.string().trim().max(255).optional(),
  line2: z.string().trim().max(255).optional(),
  city: z.string().trim().max(100).optional(),
  region: z.string().trim().max(2).optional(),
  postalCode: z.string().trim().max(20).optional(),
});
export const organizationTimeZoneSchema = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .refine((timeZone) => {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone });
      return true;
    } catch {
      return false;
    }
  }, "Select a valid timezone.");
export const DEFAULT_LEASE_START_REMINDER_DAYS = 7;
export const DEFAULT_LEASE_EXPIRATION_REMINDER_DAYS = 30;
export const leaseReminderLeadDaysSchema = z.number().int().min(1).max(365).nullable();
export const updateOrganizationLeasingSettingsInputSchema = z
  .object({
    allowPartialPayments: z.boolean().optional(),
    rentScheduleMonths: z.number().int().min(1).max(24).optional(),
    leaseStartReminderDays: leaseReminderLeadDaysSchema.optional(),
    leaseExpirationReminderDays: leaseReminderLeadDaysSchema.optional(),
  })
  .strict()
  .refine((input) => Object.values(input).some((value) => value !== undefined), "Change at least one leasing setting.");
export type UpdateOrganizationLeasingSettingsInput = z.infer<typeof updateOrganizationLeasingSettingsInputSchema>;

export const updateOrganizationInputSchema = z.object({
  name: z.string().trim().min(2).max(100),
  slug: z
    .string()
    .trim()
    .min(3)
    .max(50)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Use lowercase letters, numbers, and hyphens."),
  address: organizationAddressSchema.nullable(),
  phone: z.string().trim().max(50).nullable(),
  email: z.string().trim().email({ pattern: z.regexes.html5Email }).max(320).nullable().optional(),
  timeZone: organizationTimeZoneSchema.optional(),
});
export const organizationAvatarUploadInputSchema = z.object({
  contentType: z.enum(["image/jpeg", "image/png", "image/webp", "image/gif"]),
  fileSize: z.number().int().min(1).max(imageUploadMaxSizeBytes),
  fileName: z.string().trim().min(1).max(255),
  variant: z.enum(["light", "dark"]),
});
export const organizationAvatarUploadCompleteInputSchema = z.object({
  objectKey: z.string().regex(/^organizations\/\d+\/avatar\/(light|dark)\/[a-f0-9-]+\.(jpg|png|webp|gif)$/),
  variant: z.enum(["light", "dark"]),
});
export const deleteOrganizationAvatarInputSchema = z.object({ variant: z.enum(["light", "dark"]) });

// SMTP email settings schemas
export const smtpSecurityTypeSchema = z.enum(["none", "starttls", "tls"]);
export const saveOrganizationEmailSettingsInputSchema = z
  .object({
    host: z.string().trim().min(1).max(255),
    securityType: smtpSecurityTypeSchema,
    port: z.number().int().min(1).max(65535),
    fromName: z.string().trim().min(1).max(100).optional(),
    fromEmail: z.string().trim().email().max(320),
    requireSignIn: z.boolean(),
    username: z.string().trim().min(1).max(320).optional(),
    password: z.string().min(1).max(1024).optional(),
  })
  .superRefine(({ requireSignIn, username }, ctx) => {
    if (requireSignIn && !username) {
      ctx.addIssue({
        code: "custom",
        path: ["username"],
        message: "Username is required when sign in is enabled.",
      });
    }
  });

export const addressSchema = z.object({
  line1: z.string().min(1),
  line2: z.string().nullable().optional(),
  city: z.string().min(1),
  region: z.string().min(2).max(2),
  postalCode: z.string().min(5),
});

export const propertyStatusSchema = z.enum(["active", "maintenance", "leasing", "archived"]);
export const propertyOperationalStatusSchema = propertyStatusSchema.exclude(["archived"]);
export const propertyTypeValues = [
  "Apartment",
  "Commercial",
  "Condo",
  "Duplex",
  "HOA",
  "House",
  "Mixed-Use",
  "Other",
  "Parking",
  "Self-storage",
  "Manufactured Home",
  "Trailer",
] as const;
export const propertyTypeSchema = z.enum(propertyTypeValues);
export const unitTypeValues = ["Residential", "Commercial"] as const;
export const unitTypeSchema = z.enum(unitTypeValues);

export const optionSchema = z.object({
  id: idSchema,
  label: z.string().min(1),
  sortOrder: z.number().int().nonnegative(),
});

export const updateAmenityInputSchema = optionSchema;
export const createTagInputSchema = z.object({
  label: z.string().trim().min(1).max(50),
});

export const unitDetailsInputSchema = z.object({
  id: idSchema.optional(),
  name: z.string().min(1),
  marketRateCents: z.number().int().nonnegative().max(maxDatabaseInteger),
  unitType: unitTypeSchema,
  bedrooms: z.number().int().nonnegative().optional(),
  bathrooms: z.number().nonnegative().optional(),
  squareFeet: z.number().int().nonnegative().optional(),
  utilityTypeIds: z.array(idSchema).default([]),
  amenityTypeIds: z.array(idSchema).default([]),
});

export const createUnitInputSchema = unitDetailsInputSchema.omit({ id: true }).extend({
  propertyId: idSchema,
});

export const updateUnitInputSchema = unitDetailsInputSchema.extend({
  id: idSchema,
});

export const unitByIdInputSchema = z.object({
  id: idSchema,
});

export const unitArchiveFilterSchema = z.enum(["active", "archived", "all"]);
export type UnitArchiveFilter = z.infer<typeof unitArchiveFilterSchema>;

export const listUnitsInputSchema = z.object({
  propertyId: idSchema.optional(),
  archived: unitArchiveFilterSchema.default("active"),
});

const propertyNoteSubjectSchema = z.object({ propertyId: idSchema }).strict();
const unitNoteSubjectSchema = z.object({ unitId: idSchema }).strict();
const tenantNoteSubjectSchema = z.object({ tenantId: idSchema }).strict();
const maintenanceTicketNoteSubjectSchema = z.object({ maintenanceTicketId: idSchema }).strict();
const applicationNoteSubjectSchema = z.object({ applicationId: idSchema }).strict();
const leaseNoteSubjectSchema = z.object({ leaseId: idSchema }).strict();
const invoiceNoteSubjectSchema = z.object({ invoiceId: idSchema }).strict();
const noteSubjectSchemas = [
  propertyNoteSubjectSchema,
  unitNoteSubjectSchema,
  tenantNoteSubjectSchema,
  maintenanceTicketNoteSubjectSchema,
  applicationNoteSubjectSchema,
  invoiceNoteSubjectSchema,
  leaseNoteSubjectSchema,
] as const;

export const noteSubjectInputSchema = z.union(noteSubjectSchemas);

export const noteListInputSchema = z.union(
  noteSubjectSchemas.map((schema) => schema.extend({ limit: z.number().int().min(1).max(100).default(50) })),
);

export const createNoteInputSchema = z.union(
  noteSubjectSchemas.map((schema) => schema.extend({ body: z.string().trim().min(1).max(5000) })),
);

export const updateNoteInputSchema = z.object({
  id: idSchema,
  body: z.string().trim().min(1).max(5000),
});

export const deleteNoteInputSchema = z.object({
  id: idSchema,
});

const legacyNotesSchema = z.string().trim().max(5000).optional();

export const propertySchema = z.object({
  id: idSchema,
  name: z.string().min(2),
  propertyType: propertyTypeSchema,
  tagIds: z.array(idSchema).max(20).default([]),
  address: addressSchema,
  contactName: z.string().optional(),
  contactEmail: z.string().email().optional(),
  contactPhone: z.string().optional(),
  contactAddress: z.string().optional(),
  notes: legacyNotesSchema,
  unitCount: z.number().int().nonnegative().describe("Planned unit capacity set on the property."),
  units: z.array(unitDetailsInputSchema).default([]),
  occupiedUnits: z.number().int().nonnegative(),
  status: propertyStatusSchema,
});

export const propertyUnitMetricsSchema = propertySchema.pick({ unitCount: true }).extend({
  actualUnitCount: z
    .number()
    .int()
    .nonnegative()
    .nullable()
    .describe("Number of saved, unarchived units. Null when unit data is unavailable."),
  occupiedUnits: z
    .number()
    .int()
    .nonnegative()
    .nullable()
    .describe("Number of unarchived units with an active or notice lease. Null when occupancy is unavailable."),
});

export const rentAgainValues = ["YES", "NO", "REVIEW"] as const;
export const rentAgainSchema = z.enum(rentAgainValues);
export type RentAgain = z.infer<typeof rentAgainSchema>;

export const tenantSchema = z.object({
  id: idSchema,
  firstName: z.string().min(1),
  lastName: z.string().min(1),
  email: z.string().email(),
  phone: z.string().optional(),
  rentAgain: rentAgainSchema.nullable(),
  rentAgainReason: z.string().nullable(),
  rentAgainChangedAt: z.coerce.date().nullable(),
  rentAgainChangedById: idSchema.nullable(),
  rentAgainChangedByName: z.string().nullable(),
});

export const leaseStatusValues = ["draft", "scheduled", "active", "notice", "ended"] as const;
export const leaseStatusSchema = z.enum(leaseStatusValues);
export const leaseTermTypeValues = ["fixed", "month_to_month"] as const;
export const leaseTermTypeSchema = z.enum(leaseTermTypeValues);
export const leaseDraftStepValues = ["property", "residents", "terms", "review"] as const;
export const leaseDraftStepSchema = z.enum(leaseDraftStepValues);
export const leaseBillingResponsibilityValues = ["joint", "individual"] as const;
export const leaseBillingResponsibilitySchema = z.enum(leaseBillingResponsibilityValues);
export const leaseRenewalDepositTreatmentValues = ["carry_over", "new_charge"] as const;
export const leaseRenewalDepositTreatmentSchema = z.enum(leaseRenewalDepositTreatmentValues);
export type LeaseRenewalDepositTreatment = z.infer<typeof leaseRenewalDepositTreatmentSchema>;

export const leaseTenantAllocationSchema = z.object({
  tenantId: idSchema,
  rentShareCents: z.number().int().positive().max(maxDatabaseInteger),
  depositShareCents: z.number().int().nonnegative().max(maxDatabaseInteger),
});

const leaseDraftTenantAllocationSchema = leaseTenantAllocationSchema.extend({
  rentShareCents: z.number().int().nonnegative().max(maxDatabaseInteger),
});

const leaseDraftTenantIdsSchema = z
  .array(idSchema)
  .max(50)
  .refine((tenantIds) => new Set(tenantIds).size === tenantIds.length, {
    message: "Each resident can only be added once.",
  });

const leaseDraftTenantAllocationsSchema = z
  .array(leaseDraftTenantAllocationSchema)
  .max(50)
  .refine((allocations) => new Set(allocations.map((allocation) => allocation.tenantId)).size === allocations.length, {
    message: "Each resident can only have one allocation.",
  });

export const invoicePaymentMethods = {
  cash: "Cash",
  money_order: "Money order",
  check: "Check",
  echeck: "E-Check",
  cashiers_check: "Cashier’s check",
  paypal: "PayPal",
  venmo: "Venmo",
  zelle: "Zelle",
  other: "Other",
} as const;

export function formatPaymentMethod(method: string) {
  if (Object.hasOwn(invoicePaymentMethods, method)) {
    return invoicePaymentMethods[method as keyof typeof invoicePaymentMethods];
  }
  return method
    .split("_")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

const invoicePaymentMethodSchema = z.enum(
  Object.keys(invoicePaymentMethods) as Array<keyof typeof invoicePaymentMethods>,
);
const depositDateSchema = z.iso.date().refine((date) => date >= "0001-01-01", "Enter a valid date.");
const depositCentsSchema = z.number().int().positive().max(maxDatabaseInteger);

export const leaseDepositTermsSchema = z
  .array(
    z
      .object({
        tenantId: idSchema.nullable(),
        dueOn: depositDateSchema.nullable(),
        payment: z
          .object({
            paidByTenantId: idSchema.nullable(),
            amountCents: depositCentsSchema.nullable(),
            paidOn: depositDateSchema.nullable(),
            paymentMethod: invoicePaymentMethodSchema.nullable(),
          })
          .strict()
          .nullable(),
      })
      .strict(),
  )
  .max(50)
  .refine(
    (terms) => new Set(terms.map(({ tenantId }) => tenantId)).size === terms.length,
    "Each deposit can only have one set of terms.",
  );

export type LeaseDepositTerms = z.infer<typeof leaseDepositTermsSchema>[number];

type LeaseDepositBilling = {
  billingResponsibility: "joint" | "individual";
  securityDepositCents: number | null;
  tenantIds: number[];
  tenantAllocations: Array<{ tenantId: number; depositShareCents: number }>;
};

export function getLeaseDepositObligations(lease: LeaseDepositBilling) {
  if (!lease.securityDepositCents || !lease.tenantIds.length) return [];
  if (lease.billingResponsibility === "joint") {
    return [
      {
        tenantId: null,
        amountCents: lease.securityDepositCents,
        recipientTenantIds: [...lease.tenantIds].sort((a, b) => a - b),
      },
    ];
  }
  return lease.tenantAllocations.flatMap(({ tenantId, depositShareCents }) =>
    depositShareCents > 0 && lease.tenantIds.includes(tenantId)
      ? [{ tenantId, amountCents: depositShareCents, recipientTenantIds: [tenantId] }]
      : [],
  );
}

export function planLeaseDeposits(
  lease: LeaseDepositBilling & { allowPartialPayments: boolean; depositTerms: LeaseDepositTerms[] },
  today?: string,
) {
  return getLeaseDepositObligations(lease).map(({ tenantId, amountCents, recipientTenantIds }) => {
    const terms = lease.depositTerms.find((row) => row.tenantId === tenantId);
    if (!terms?.dueOn) throw new Error("Enter a due date for each security deposit.");

    let payment;
    if (terms.payment) {
      const { paidByTenantId, amountCents: paidCents, paidOn, paymentMethod } = terms.payment;
      if (!paidByTenantId || !recipientTenantIds.includes(paidByTenantId)) {
        throw new Error("Select a resident responsible for each collected deposit.");
      }
      if (!paidOn || !paymentMethod) throw new Error("Enter a payment date and method for each collected deposit.");
      if (today && paidOn > today) throw new Error("A deposit payment date cannot be in the future.");
      if (!paidCents || paidCents > amountCents) {
        throw new Error("Enter a payment amount greater than zero and no more than the deposit due.");
      }
      if (!lease.allowPartialPayments && paidCents !== amountCents) {
        throw new Error("This lease requires each deposit to be paid in full.");
      }
      payment = { paidByTenantId, amountCents: paidCents, paidOn, paymentMethod };
    }
    return {
      sourceKey: `deposit:${tenantId ?? "joint"}`,
      primaryTenantId: recipientTenantIds[0]!,
      recipientTenantIds,
      amountCents,
      dueOn: terms.dueOn,
      periodStartsOn: terms.dueOn,
      periodEndsOn: terms.dueOn,
      payment,
    };
  });
}

const leaseDraftDataFieldsSchema = z.object({
  propertyId: idSchema.nullable().optional(),
  unitId: idSchema.nullable().optional(),
  tenantIds: leaseDraftTenantIdsSchema.optional(),
  termType: leaseTermTypeSchema.nullable().optional(),
  startsOn: z.preprocess((value) => (value === "" ? null : value), z.coerce.date().nullable()).optional(),
  endsOn: z.preprocess((value) => (value === "" ? null : value), z.coerce.date().nullable()).optional(),
  monthlyRentCents: z.number().int().positive().max(maxDatabaseInteger).nullable().optional(),
  rentChargeId: idSchema.nullable().optional(),
  securityDepositCents: z.number().int().nonnegative().max(maxDatabaseInteger).nullable().optional(),
  depositTerms: leaseDepositTermsSchema.optional(),
  renewalDepositTreatment: leaseRenewalDepositTreatmentSchema.nullable().optional(),
  rentDueDay: z.number().int().min(1).max(31).optional(),
  continueMonthToMonthAfterEnd: z.boolean().optional(),
  billingResponsibility: leaseBillingResponsibilitySchema.nullable().optional(),
  allowPartialPayments: z.boolean().optional(),
  tenantAllocations: leaseDraftTenantAllocationsSchema.optional(),
  draftStep: leaseDraftStepSchema.optional(),
});

export const leaseDraftDataSchema = leaseDraftDataFieldsSchema.refine(
  (lease) => lease.unitId === null || lease.unitId === undefined || lease.propertyId != null,
  {
    message: "A unit requires a property.",
    path: ["unitId"],
  },
);

export const leaseDraftCreateInputSchema = z.object({
  leaseDraftKey: z.string().uuid(),
  propertyId: idSchema,
  unitId: idSchema,
  replaceDraft: z.object({ id: idSchema, expectedRevision: z.number().int().nonnegative() }).optional(),
});

export const leaseDraftByKeyInputSchema = z.object({ leaseDraftKey: z.string().uuid() });

export const leaseDraftUpdateInputSchema = z.object({
  leaseId: idSchema,
  expectedRevision: z.number().int().nonnegative(),
  data: leaseDraftDataFieldsSchema.refine((data) => Object.keys(data).length > 0, {
    message: "Provide at least one draft field to update.",
  }),
});

const leaseRenewalReasonSchema = z.string().trim().min(1, "Enter a reason for the renewal.").max(2000);

export const leaseDraftFinalizeInputSchema = z.object({
  leaseId: idSchema,
  expectedRevision: z.number().int().nonnegative(),
  confirmRenewalDeposit: z.boolean().optional(),
  confirmResidentsStaying: z.boolean().optional(),
  confirmAgreedStartDate: z.boolean().optional(),
  confirmBackdatedCharges: z.boolean().optional(),
  renewalReason: leaseRenewalReasonSchema.optional(),
});

export const leaseRenewalPreviewInputSchema = z.object({
  leaseId: idSchema,
  expectedRevision: z.number().int().nonnegative(),
});
export type LeaseRenewalPreviewInput = z.infer<typeof leaseRenewalPreviewInputSchema>;

export const leaseByIdInputSchema = z.object({ id: idSchema });

export const leaseOperationInputSchema = z.object({
  id: idSchema,
  expectedRevision: z.number().int().nonnegative(),
});
export const leaseEditInputSchema = leaseOperationInputSchema.extend({
  endsOn: z.coerce.date().nullable(),
  continueMonthToMonthAfterEnd: z.boolean(),
  allowPartialPayments: z.boolean().optional(),
});
const requiredLeaseOperationDateSchema = z.union([z.date(), z.iso.date(), z.iso.datetime()]).transform((value) => {
  const date = new Date(value);
  date.setUTCHours(0, 0, 0, 0);
  return date;
});

export const leaseRenewInputSchema = leaseOperationInputSchema.extend({
  startsOn: requiredLeaseOperationDateSchema,
  reason: leaseRenewalReasonSchema,
});
export type LeaseRenewInput = z.infer<typeof leaseRenewInputSchema>;
export const leaseTerminateInputSchema = leaseOperationInputSchema.extend({
  endsOn: requiredLeaseOperationDateSchema,
  reason: z.string().trim().min(1, "Enter a reason for the lease end.").max(2000),
  finalPeriodPolicy: z.literal("full_period"),
});
export type LeaseTerminateInput = z.infer<typeof leaseTerminateInputSchema>;

export const outboxEventByIdInputSchema = z.object({ id: idSchema });
export const outboxEventListInputSchema = z.object({ limit: z.number().int().min(1).max(100).default(50) });

export const leasePropertyStepSchema = z.object({
  propertyId: idSchema,
  unitId: idSchema,
});

const leaseTenantIdsSchema = z
  .array(idSchema)
  .min(1, "Select at least one resident to continue.")
  .max(50)
  .refine((tenantIds) => new Set(tenantIds).size === tenantIds.length, {
    message: "Each resident can only be added once.",
  });

export const leaseResidentsStepSchema = z.object({ tenantIds: leaseTenantIdsSchema });

export const leaseTermsStepSchema = z
  .object({
    termType: leaseTermTypeSchema,
    startsOn: z.string().date({ error: "Enter a valid lease start date." }),
    endsOn: z.union([z.string().date({ error: "Enter a valid lease end date." }), z.literal("")]),
    monthlyRentCents: z.number().int().positive().max(maxDatabaseInteger),
    rentDueDay: z.number().int().min(1).max(31),
    continueMonthToMonthAfterEnd: z.literal(false),
  })
  .refine((lease) => lease.termType !== "fixed" || Boolean(lease.endsOn), {
    message: "A fixed-term lease requires an end date.",
    path: ["endsOn"],
  })
  .refine((lease) => lease.termType !== "month_to_month" || !lease.endsOn, {
    message: "A month-to-month lease cannot have an end date.",
    path: ["endsOn"],
  })
  .refine((lease) => !lease.endsOn || lease.endsOn >= lease.startsOn, {
    message: "Lease end date must be on or after the start date.",
    path: ["endsOn"],
  });

type LeaseTenantBillingValues = {
  tenantIds: number[];
  billingResponsibility: "joint" | "individual";
  monthlyRentCents: number;
  securityDepositCents: number;
  tenantAllocations: Array<{ tenantId: number; rentShareCents: number; depositShareCents: number }>;
};

function validateLeaseTenantAllocations(lease: LeaseTenantBillingValues, ctx: z.RefinementCtx) {
  const selectedTenantIds = new Set(lease.tenantIds);

  if (selectedTenantIds.size !== lease.tenantIds.length) {
    ctx.addIssue({
      code: "custom",
      message: "Each tenant can only be selected once.",
      path: ["tenantIds"],
    });
  }

  if (lease.billingResponsibility === "joint") {
    if (lease.tenantAllocations.length > 0) {
      ctx.addIssue({
        code: "custom",
        message: "Joint responsibility does not use individual tenant allocations.",
        path: ["tenantAllocations"],
      });
    }
    return;
  }

  const allocationTenantIds = new Set(lease.tenantAllocations.map((allocation) => allocation.tenantId));

  if (
    allocationTenantIds.size !== lease.tenantAllocations.length ||
    allocationTenantIds.size !== selectedTenantIds.size ||
    !lease.tenantIds.every((tenantId) => allocationTenantIds.has(tenantId))
  ) {
    ctx.addIssue({
      code: "custom",
      message: "Provide one allocation for each selected tenant.",
      path: ["tenantAllocations"],
    });
    return;
  }

  const totalRentCents = lease.tenantAllocations.reduce((total, allocation) => total + allocation.rentShareCents, 0);
  if (totalRentCents !== lease.monthlyRentCents) {
    ctx.addIssue({
      code: "custom",
      message: "Tenant rent allocations must equal the monthly rent.",
      path: ["tenantAllocations"],
    });
  }

  const totalDepositCents = lease.tenantAllocations.reduce(
    (total, allocation) => total + allocation.depositShareCents,
    0,
  );
  if (totalDepositCents !== lease.securityDepositCents) {
    ctx.addIssue({
      code: "custom",
      message: "Tenant deposit allocations must equal the security deposit.",
      path: ["tenantAllocations"],
    });
  }
}

const leaseTenantBillingFieldsSchema = z.object({
  tenantIds: leaseTenantIdsSchema,
  billingResponsibility: leaseBillingResponsibilitySchema,
  allowPartialPayments: z.boolean(),
  monthlyRentCents: z.number().int().positive().max(maxDatabaseInteger),
  securityDepositCents: z.number().int().nonnegative().max(maxDatabaseInteger),
  tenantAllocations: z.array(leaseTenantAllocationSchema).max(50),
});

export const leaseTenantBillingStepSchema = leaseTenantBillingFieldsSchema.superRefine(validateLeaseTenantAllocations);

export const leaseAmendmentInputSchema = leaseTenantBillingFieldsSchema
  .omit({ securityDepositCents: true, allowPartialPayments: true })
  .extend({
    leaseId: idSchema,
    expectedRevision: z.number().int().nonnegative(),
    effectiveOn: z.iso.date(),
    endsOn: z.iso.date().nullable(),
    rentDueDay: z.number().int().min(1).max(31),
    reason: z.string().trim().min(1, "Enter a reason for the change.").max(1000),
  })
  .strict();

export const applyLeaseAmendmentInputSchema = leaseAmendmentInputSchema
  .extend({ previewToken: z.string().regex(/^[a-f0-9]{64}$/) })
  .strict();

export type LeaseAmendmentInput = z.infer<typeof leaseAmendmentInputSchema>;

export const leaseSchema = z.object({
  id: idSchema,
  propertyId: idSchema,
  unitId: idSchema,
  termType: leaseTermTypeSchema.nullable(),
  monthlyRentCents: z.number().int().positive().max(maxDatabaseInteger),
  rentDueDay: z.number().int().min(1).max(31),
  continueMonthToMonthAfterEnd: z.boolean(),
  startsOn: z.coerce.date(),
  endsOn: z.coerce.date().nullable(),
  status: leaseStatusSchema,
});

export const createLeaseInputSchema = leaseSchema
  .omit({ id: true })
  .extend({
    tenantIds: leaseTenantIdsSchema,
    rentChargeId: idSchema.nullable().optional(),
    termType: leaseTermTypeSchema.optional(),
    billingResponsibility: leaseBillingResponsibilitySchema.default("joint"),
    allowPartialPayments: z.boolean().default(true),
    rentDueDay: z.number().int().min(1).max(31).default(1),
    continueMonthToMonthAfterEnd: z.literal(false).default(false),
    securityDepositCents: z.number().int().nonnegative().max(maxDatabaseInteger).default(0),
    tenantAllocations: z.array(leaseTenantAllocationSchema).max(50).default([]),
  })
  .refine((lease) => !lease.endsOn || lease.endsOn >= lease.startsOn, {
    message: "Lease end date must be on or after the start date.",
    path: ["endsOn"],
  })
  .superRefine((lease, ctx) => {
    if (lease.status !== "draft" && !lease.termType) {
      ctx.addIssue({
        code: "custom",
        message: "A complete lease requires a term type.",
        path: ["termType"],
      });
    }
    if (lease.status !== "draft" && lease.termType === "fixed" && !lease.endsOn) {
      ctx.addIssue({
        code: "custom",
        message: "A fixed-term lease requires an end date.",
        path: ["endsOn"],
      });
    }
    if (lease.status !== "draft" && lease.termType === "month_to_month" && lease.endsOn) {
      ctx.addIssue({
        code: "custom",
        message: "A month-to-month lease cannot have an end date.",
        path: ["endsOn"],
      });
    }
    validateLeaseTenantAllocations(lease, ctx);
  });

export const invoiceByIdInputSchema = z.object({ id: idSchema });
export const invoiceListInputSchema = z.object({ tenantId: idSchema.optional() });
export const invoiceItemInputSchema = z.object({
  item: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).optional(),
  quantity: z.number().int().positive().max(maxDatabaseInteger),
  rateCents: z.number().int().nonnegative().max(maxDatabaseInteger),
});
export const invoiceChargeSchema = z.object({
  id: idSchema,
  name: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).nullable(),
  isDefault: z.boolean(),
});
export const createInvoiceChargeInputSchema = invoiceChargeSchema
  .omit({ id: true, isDefault: true })
  .extend({ description: z.string().trim().max(2000).nullable().optional() });
export const updateInvoiceChargeInputSchema = z.object({
  id: idSchema,
  name: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).nullable().optional(),
});
export const deleteInvoiceChargeInputSchema = z.object({ id: idSchema });
const invoiceItemsSchema = z
  .array(invoiceItemInputSchema)
  .min(1)
  .max(50)
  .refine((items) => items.reduce((total, item) => total + item.quantity * item.rateCents, 0) <= maxDatabaseInteger, {
    message: "Invoice total exceeds the maximum supported amount.",
  });
const receiptReconciliationSchema = z.literal(true).optional();

export const createManualInvoiceInputSchema = z.object({
  propertyId: idSchema,
  leaseId: idSchema,
  tenantId: idSchema.optional(),
  dueOn: z.coerce.date(),
  paidCents: z.number().int().nonnegative().max(maxDatabaseInteger),
  reconcileReceipt: receiptReconciliationSchema,
  items: invoiceItemsSchema,
});
export const recordInvoicePaymentInputSchema = z.object({
  id: idSchema,
  amountCents: z.number().int().positive(),
  paidOn: z.coerce.date(),
  paidByTenantId: idSchema,
  paymentMethod: invoicePaymentMethodSchema,
  reconcileReceipt: receiptReconciliationSchema,
});
export const recordInvoicePaymentsInputSchema = z.object({
  id: idSchema,
  reconcileReceipt: receiptReconciliationSchema,
  payments: z
    .array(recordInvoicePaymentInputSchema.omit({ id: true, reconcileReceipt: true }))
    .min(1)
    .max(50),
});

export const invoiceActionInvoiceSchema = z.object({
  id: idSchema,
  invoiceNumber: z.number(),
  amountCents: z.number().int().nonnegative(),
  balanceCents: z.number().int().nonnegative(),
  dueOn: z.union([z.date(), z.string()]),
  items: z.array(
    z.object({
      id: idSchema,
      item: z.string(),
      description: z.string().nullable(),
      quantity: z.number().int(),
      rateCents: z.number().int(),
    }),
  ),
  property: z.object({ name: z.string() }),
  tenant: z.object({ id: idSchema, firstName: z.string(), lastName: z.string() }),
  lease: z.object({
    unitLabel: z.string(),
    startsOn: z.union([z.date(), z.string()]),
    endsOn: z.union([z.date(), z.string(), z.null()]),
  }),
  payments: z.array(
    z.object({
      id: idSchema,
      amountCents: z.number().int(),
      paidOn: z.union([z.date(), z.string()]),
      paymentMethod: z.string(),
      tenant: z.object({ id: idSchema, firstName: z.string(), lastName: z.string() }),
    }),
  ),
});
export const updateInvoiceInputSchema = z.object({
  id: idSchema,
  dueOn: z.coerce.date(),
  items: invoiceItemsSchema,
});
export const deleteInvoiceInputSchema = z.object({ id: idSchema });
export const reverseInvoicePaymentInputSchema = z.object({
  id: idSchema,
  reason: z.string().trim().min(1, "Enter a reason for reversing the payment.").max(500),
});

export const createPropertyInputSchema = propertySchema
  .omit({
    id: true,
    occupiedUnits: true,
    status: true,
  })
  .extend({
    status: propertyOperationalStatusSchema
      .describe(
        "Manually managed operational status. Defaults to active on creation; omitted updates preserve the current status. Use archive/unarchive operations for archived properties.",
      )
      .optional(),
  });

export const updatePropertyInputSchema = createPropertyInputSchema.extend({
  id: idSchema,
});

export const propertyByIdInputSchema = z.object({
  id: idSchema,
});

export const createMaintenanceTicketInputSchema = z.object({
  ticketTitle: z.string().trim().min(1).max(200),
  propertyId: idSchema,
  unitIds: z.array(idSchema).max(50).default([]),
  categoryId: idSchema,
  description: z.string().trim().max(5000).optional(),
  requestedById: idSchema,
  requestedByType: z.enum(["tenant", "landlord"]),
  priority: z.enum(["low", "medium", "high", "urgent"]).default("medium"),
  isUrgent: z.boolean().default(false),
  consentToEnter: z.boolean().default(false),
});
export const updateMaintenanceTicketInputSchema = createMaintenanceTicketInputSchema.extend({ id: idSchema });

export const maintenanceTicketByIdInputSchema = z.object({ id: idSchema });
export const maintenanceTicketStatuses = [
  "new",
  "in_progress",
  "pending",
  "scheduled",
  "resolved",
  "closed",
  "canceled",
] as const;
export const activeMaintenanceTicketStatuses = ["new", "in_progress", "pending", "scheduled"] as const;
export const terminalMaintenanceTicketStatuses = ["resolved", "closed", "canceled"] as const;
export const maintenanceTicketStatusSchema = z.enum(maintenanceTicketStatuses);

export const maintenanceTicketCreatedWebhookType = "maintenance.ticket.created";
export const webhookDeliveryOutboxType = "webhook.deliver";
export const webhookDeliveryVersion = 1;

export const webhookDeliveryReferenceSchema = z.object({ organizationId: idSchema, attemptId: z.uuid() }).strict();

export const maintenanceTicketCreatedWebhookSchema = z
  .object({
    id: z.uuid(),
    type: z.literal(maintenanceTicketCreatedWebhookType),
    version: z.literal(1),
    occurredAt: z.iso.datetime(),
    test: z.boolean(),
    data: z
      .object({
        id: idSchema,
        ticketNumber: idSchema,
        title: z.string(),
        propertyId: idSchema,
        unitIds: z.array(idSchema),
        categoryId: idSchema.nullable(),
        priority: createMaintenanceTicketInputSchema.shape.priority.unwrap(),
        status: maintenanceTicketStatusSchema,
        createdAt: z.iso.datetime(),
      })
      .strict(),
  })
  .strict();
export type MaintenanceTicketCreatedWebhook = z.infer<typeof maintenanceTicketCreatedWebhookSchema>;

export const webhookEventTypeSchema = z.enum([maintenanceTicketCreatedWebhookType]);
export type WebhookEventType = z.infer<typeof webhookEventTypeSchema>;

const webhookDestinationInputSchema = z.string().trim().min(1).max(2048);
export const webhookSigningSecretSchema = z
  .string()
  .min(16, "Signing secrets must be at least 16 characters.")
  .refine((secret) => new TextEncoder().encode(secret).length <= 512, "Signing secrets must be at most 512 bytes.");

export const webhookEndpointIdInputSchema = z.object({ endpointId: z.uuid() }).strict();
export const webhookHistoryOutcomeSchema = z.enum(["all", "success", "failed"]);
export const webhookHistoryInputSchema = webhookEndpointIdInputSchema.extend({
  search: z.string().trim().max(36).optional(),
  eventType: webhookEventTypeSchema.optional(),
  outcome: webhookHistoryOutcomeSchema.default("all"),
  cursor: z.object({ createdAt: z.iso.datetime(), id: z.uuid() }).strict().optional(),
});
export const webhookAttemptInputSchema = webhookEndpointIdInputSchema.extend({ attemptId: z.uuid() });
export const resendWebhookDeliveryInputSchema = webhookEndpointIdInputSchema.extend({ deliveryId: z.uuid() });
export const createWebhookEndpointInputSchema = z
  .object({
    destination: webhookDestinationInputSchema,
    signingSecret: webhookSigningSecretSchema.optional(),
    eventType: webhookEventTypeSchema,
    enabled: z.boolean(),
  })
  .strict();
export const updateWebhookEndpointInputSchema = webhookEndpointIdInputSchema.extend(
  createWebhookEndpointInputSchema.partial().shape,
);

export const maintenanceDashboardFiltersSchema = z.object({
  propertyId: idSchema.optional().catch(undefined),
  unitId: idSchema.optional().catch(undefined),
  status: z.enum(["all", "open", ...maintenanceTicketStatuses]).catch("all"),
});

export function isActiveMaintenanceTicketStatus(status: string) {
  return activeMaintenanceTicketStatuses.includes(status as (typeof activeMaintenanceTicketStatuses)[number]);
}

export function isTerminalMaintenanceTicketStatus(status: string) {
  return terminalMaintenanceTicketStatuses.includes(status as (typeof terminalMaintenanceTicketStatuses)[number]);
}
export const updateMaintenanceTicketStatusInputSchema = z.object({
  id: idSchema,
  noteBody: z.string().trim().min(1).max(5000).optional(),
  status: maintenanceTicketStatusSchema,
});

export const applicationStatusInputSchema = z.object({
  label: z.string().trim().min(1).max(100),
  sortOrder: z.number().int().nonnegative().optional(),
  isActive: z.boolean().optional(),
});
export const updateApplicationStatusInputSchema = applicationStatusInputSchema.extend({ id: idSchema });
export const applicationStatusByIdInputSchema = z.object({ id: idSchema });
export const reorderApplicationStatusesInputSchema = z.object({
  ids: z.array(idSchema).min(1).max(100),
});

export const applicantSchema = z.object({
  firstName: z.string().trim().min(1),
  lastName: z.string().trim().min(1),
  email: z
    .string()
    .trim()
    .email()
    .max(254)
    .transform((email) => email.toLowerCase()),
  phone: z.string().trim().nullable().optional(),
  dateOfBirth: z.coerce.date().nullable().optional(),
  employment: z.string().trim().max(160).nullable().optional(),
  address: addressSchema.optional(),
});
export const createApplicationInputSchema = z.object({
  propertyId: idSchema,
  statusId: idSchema,
  annualIncomeCents: z.number().int().nonnegative().max(maxDatabaseInteger),
  requestedMoveInDate: z.coerce.date().nullable().optional(),
  applicant: applicantSchema,
});
export const updateApplicationInputSchema = createApplicationInputSchema.extend({ id: idSchema });
export const applicationByIdInputSchema = z.object({ id: idSchema });
export const setApplicationStatusInputSchema = z.object({
  id: idSchema,
  statusId: idSchema,
});

export const activitySubjectTypes = ["maintenance_ticket", "tenant", "property", "invoice", "lease"] as const;
export const activitySubjectTypeSchema = z.enum(activitySubjectTypes);
export const activityEventListInputSchema = z
  .object({
    subjectType: activitySubjectTypeSchema.optional(),
    subjectId: idSchema.optional(),
    propertyId: idSchema.optional(),
    limit: z.number().int().min(1).max(100).default(50),
  })
  .refine(({ subjectType, subjectId }) => Boolean(subjectType) === Boolean(subjectId), {
    message: "Subject type and subject ID must be provided together.",
    path: ["subjectId"],
  });
export const maintenanceImageUploadInputSchema = z.object({
  id: idSchema,
  contentType: z.enum(["image/jpeg", "image/png", "image/webp", "image/gif"]),
  fileSize: z.number().int().min(1).max(imageUploadMaxSizeBytes),
  fileName: z.string().trim().min(1).max(255),
});
export const maintenanceImageUploadCompleteInputSchema = z
  .object({
    id: idSchema,
    fileName: z.string().trim().min(1).max(255),
    contentType: z.enum(["image/jpeg", "image/png", "image/webp", "image/gif"]),
    objectKey: z.string().regex(/^organizations\/\d+\/maintenance\/\d+\/images\/[a-f0-9-]+\.(jpg|png|webp|gif)$/),
  })
  .refine(({ id, objectKey }) => new RegExp(`^organizations/\\d+/maintenance/${id}/images/`).test(objectKey), {
    message: "The image must belong to the selected maintenance ticket.",
    path: ["objectKey"],
  });
export const maintenanceAttachmentByIdInputSchema = z.object({ id: idSchema });

export const tenantByIdInputSchema = z.object({
  id: idSchema,
});
export const sendTenantPortalInvitationInputSchema = tenantByIdInputSchema.extend({
  email: requestEmailVerificationInputSchema.shape.email,
});

export const tenantImageResultSchema = z.object({
  id: idSchema,
  imageObjectKey: z.string().nullable(),
});

export const tenantImageUploadInputSchema = z.object({
  id: idSchema,
  contentType: z.enum(["image/jpeg", "image/png", "image/webp", "image/gif"]),
  fileSize: z.number().int().min(1).max(imageUploadMaxSizeBytes),
  fileName: z.string().trim().min(1).max(255),
});

export const tenantImageUploadCompleteInputSchema = z
  .object({
    id: idSchema,
    objectKey: z.string().regex(/^organizations\/\d+\/tenants\/\d+\/images\/[a-f0-9-]+\.(jpg|png|webp|gif)$/),
  })
  .strict();

export const updateEmergencyContactInputSchema = z.object({
  id: idSchema,
  firstName: z.string().trim().min(1),
  lastName: z.string().trim().optional(),
  phone: z.string().trim().optional(),
});

const tenantDetailsInputSchema = z.object({
  id: idSchema,
  firstName: z.string().trim().min(1),
  lastName: z.string().trim().min(1),
  email: z.string().trim().email(),
  phone: z.string().trim().optional(),
  emergencyContactFirstName: z.string().trim().optional(),
  emergencyContactLastName: z.string().trim().optional(),
  emergencyContactPhone: z.string().trim().optional(),
  accountStatus: z.enum(["activated", "invitation_pending", "disabled"]),
  insuranceStatus: z.enum(["active", "expired", "not_on_file"]),
});

export const createTenantInputSchema = tenantDetailsInputSchema.omit({ id: true });

export const updateTenantInputSchema = tenantDetailsInputSchema
  .extend({
    rentAgain: rentAgainSchema.nullable().optional(),
    rentAgainReason: z.string().trim().max(2000).nullable().optional(),
  })
  .superRefine((input, ctx) => {
    if (input.rentAgain === "REVIEW" && !input.rentAgainReason) {
      ctx.addIssue({
        code: "custom",
        path: ["rentAgainReason"],
        message: "A reason is required when the re-rental status is REVIEW.",
      });
    }
    if (input.rentAgain === undefined && input.rentAgainReason !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["rentAgain"],
        message: "Provide the re-rental status when updating its reason.",
      });
    }
    if (input.rentAgain === null && input.rentAgainReason) {
      ctx.addIssue({
        code: "custom",
        path: ["rentAgainReason"],
        message: "An unset re-rental status cannot have a reason.",
      });
    }
  });

export const tenantNotesInputSchema = z.object({
  id: idSchema,
  notes: legacyNotesSchema,
});

export const propertyNotesInputSchema = z.object({
  id: idSchema,
  notes: legacyNotesSchema,
});

export const propertyStatusInputSchema = z.object({
  id: idSchema,
});

export const propertyImageUploadInputSchema = z.object({
  id: idSchema,
  contentType: z.enum(["image/jpeg", "image/png", "image/webp", "image/gif"]),
  fileSize: z.number().int().min(1).max(imageUploadMaxSizeBytes),
  fileName: z.string().trim().min(1).max(255),
});

export const propertyImageUploadCompleteInputSchema = z.object({
  id: idSchema,
  objectKey: z.string().regex(/^organizations\/\d+\/properties\/\d+\/images\/[a-f0-9-]+\.(jpg|png|webp|gif)$/),
});

export type Address = z.infer<typeof addressSchema>;
export type Property = z.infer<typeof propertySchema>;
export type PropertyType = z.infer<typeof propertyTypeSchema>;
export type UnitType = z.infer<typeof unitTypeSchema>;
export type Option = z.infer<typeof optionSchema>;
export type UnitDetailsInput = z.infer<typeof unitDetailsInputSchema>;
export type CreateUnitInput = z.infer<typeof createUnitInputSchema>;
export type UpdateUnitInput = z.infer<typeof updateUnitInputSchema>;
export type NoteSubjectInput = z.infer<typeof noteSubjectInputSchema>;
export type Tenant = z.infer<typeof tenantSchema>;
export type Lease = z.infer<typeof leaseSchema>;
export type CreatePropertyInput = z.infer<typeof createPropertyInputSchema>;
export type UpdatePropertyInput = z.infer<typeof updatePropertyInputSchema>;
export type CreateMaintenanceTicketInput = z.infer<typeof createMaintenanceTicketInputSchema>;
export type CreateApplicationInput = z.infer<typeof createApplicationInputSchema>;
export type UpdateApplicationInput = z.infer<typeof updateApplicationInputSchema>;
export type MaintenanceImageUploadInput = z.infer<typeof maintenanceImageUploadInputSchema>;
export type MaintenanceImageUploadCompleteInput = z.infer<typeof maintenanceImageUploadCompleteInputSchema>;
export type PropertyImageUploadInput = z.infer<typeof propertyImageUploadInputSchema>;
export type PropertyImageUploadCompleteInput = z.infer<typeof propertyImageUploadCompleteInputSchema>;
export type ApplicationStatusInput = z.infer<typeof applicationStatusInputSchema>;
export type UpdateApplicationStatusInput = z.infer<typeof updateApplicationStatusInputSchema>;
export type ApplicationStatusByIdInput = z.infer<typeof applicationStatusByIdInputSchema>;
export type ReorderApplicationStatusesInput = z.infer<typeof reorderApplicationStatusesInputSchema>;
export type Applicant = z.infer<typeof applicantSchema>;
export type ApplicationByIdInput = z.infer<typeof applicationByIdInputSchema>;
export type SetApplicationStatusInput = z.infer<typeof setApplicationStatusInputSchema>;

export * from "./bug-report.ts";

export * from "./invoice-balances.ts";
export * from "./installation-license.ts";
