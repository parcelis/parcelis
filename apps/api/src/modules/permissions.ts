import type { Context } from "../router/context";
import { TRPCError } from "@trpc/server";
import {
  getFeatureFlags,
  isApplicationResource,
  permissionActionValues,
  permissionResourceValues,
  supportsPermissionAction,
  type PermissionAction,
  type PermissionFlags,
  type PermissionResource,
  type UserRole,
} from "@parcelis/schemas";
import type { PrismaClient } from "@parcelis/db";

const actionFields = {
  view: "canView",
  create: "canCreate",
  edit: "canEdit",
  archive: "canArchive",
  delete: "canDelete",
} as const;

function getUserRole(role: string): UserRole {
  if (
    role === "administrator" ||
    role === "property_manager" ||
    role === "lease_manager" ||
    role === "maintenance" ||
    role === "property_owner" ||
    role === "resident_manager"
  ) {
    return role;
  }
  throw new TRPCError({ code: "FORBIDDEN", message: "Your role does not have permission to access this resource." });
}

export function requireAdministrator(role: string) {
  if (role !== "administrator") {
    throw new TRPCError({ code: "FORBIDDEN", message: "Administrator access is required." });
  }
}

export function isPermissionResourceEnabled(resource: PermissionResource) {
  return !isApplicationResource(resource) || getFeatureFlags(process.env).applications;
}

export async function getRolePermissions(prisma: Pick<PrismaClient, "rolePermission">, role: string) {
  const userRole = getUserRole(role);
  const rows = userRole === "administrator" ? [] : await prisma.rolePermission.findMany({ where: { role: userRole } });

  return Object.fromEntries(
    permissionResourceValues.map((resource) => {
      const row = rows.find((permission) => permission.resource === resource);
      const resourceEnabled = isPermissionResourceEnabled(resource);
      const enabled = userRole === "administrator";
      return [
        resource,
        Object.fromEntries(
          permissionActionValues.flatMap((action) =>
            supportsPermissionAction(resource, action)
              ? [[action, resourceEnabled && (enabled || Boolean(row?.[actionFields[action]]))]]
              : [],
          ),
        ) as PermissionFlags,
      ];
    }),
  ) as Record<PermissionResource, PermissionFlags>;
}

export function requireSupportedPermission(resource: PermissionResource, action: PermissionAction) {
  if (!isPermissionResourceEnabled(resource)) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Applications are disabled." });
  }
  if (!supportsPermissionAction(resource, action)) {
    const resourceLabel = resource.replaceAll("_", " ");
    throw new TRPCError({
      code: "FORBIDDEN",
      message: `Permission denied: you cannot ${action} ${resourceLabel}.`,
    });
  }
}

export async function requirePermission(
  prisma: Pick<PrismaClient, "rolePermission">,
  role: string,
  resource: PermissionResource,
  action: PermissionAction,
) {
  requireSupportedPermission(resource, action);

  const userRole = getUserRole(role);
  if (userRole === "administrator") return;

  const permission = await prisma.rolePermission.findUnique({
    where: { role_resource: { role: userRole, resource } },
  });

  if (!permission?.[actionFields[action]]) {
    const resourceLabel = resource.replaceAll("_", " ");
    throw new TRPCError({
      code: "FORBIDDEN",
      message: `Permission denied: you cannot ${action} ${resourceLabel}.`,
    });
  }
}

type NoteSubject = {
  propertyId?: number | null;
  unitId?: number | null;
  tenantId?: number | null;
  maintenanceTicketId?: number | null;
  applicationId?: number | null;
  invoiceId?: number | null;
  leaseId?: number | null;
};

export async function requireNotePermission(
  prisma: PrismaClient,
  role: string,
  subject: NoteSubject,
  action: Exclude<PermissionAction, "archive">,
) {
  const access: { parent: PermissionResource; notes: PermissionResource } | null = subject.propertyId
    ? { parent: "properties", notes: "property_notes" }
    : subject.unitId
      ? { parent: "units", notes: "unit_notes" }
      : subject.tenantId
        ? { parent: "tenants", notes: "tenant_notes" }
        : subject.applicationId
          ? { parent: "applications", notes: "application_notes" }
          : subject.maintenanceTicketId
            ? { parent: "maintenance", notes: "maintenance_notes" }
            : subject.leaseId
              ? { parent: "leases", notes: "lease_notes" }
              : subject.invoiceId
                ? { parent: "invoices", notes: "invoice_notes" }
                : null;

  if (!access) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "A note must belong to a supported record." });
  }

  await requirePermission(prisma, role, access.notes, action);
  await requirePermission(prisma, role, access.parent, "view");
}

export async function requirePrincipalPermission(
  ctx: Pick<Context, "prisma" | "principal" | "session">,
  resource: PermissionResource,
  action: PermissionAction,
) {
  if (ctx.principal?.kind === "api-token") {
    requireSupportedPermission(resource, action);
    return;
  }
  if (!ctx.session) throw new TRPCError({ code: "UNAUTHORIZED" });
  await requirePermission(ctx.prisma, ctx.session.user.role, resource, action);
}

export async function getPrincipalPermissions(ctx: Pick<Context, "prisma" | "principal" | "session">) {
  if (ctx.principal?.kind !== "api-token") {
    if (!ctx.session) throw new TRPCError({ code: "UNAUTHORIZED" });
    return getRolePermissions(ctx.prisma, ctx.session.user.role);
  }
  return Object.fromEntries(
    permissionResourceValues.map((resource) => [
      resource,
      Object.fromEntries(
        permissionActionValues.flatMap((action) =>
          supportsPermissionAction(resource, action) ? [[action, isPermissionResourceEnabled(resource)]] : [],
        ),
      ) as PermissionFlags,
    ]),
  ) as Record<PermissionResource, PermissionFlags>;
}
