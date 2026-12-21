import type { PermissionAction, PermissionResource } from "@parcelis/schemas";

import { requirePrincipalPermission, requirePermission } from "../modules/permissions";

import { organizationApiProcedure, organizationProcedure } from "./trpc";

export function permissionProcedure(resource: PermissionResource, action: PermissionAction) {
  return organizationProcedure.use(async ({ ctx, next }) => {
    await requirePermission(ctx.prisma, ctx.user.role, resource, action);
    return next({ ctx });
  });
}

export function principalPermissionProcedure(resource: PermissionResource, action: PermissionAction) {
  return organizationApiProcedure.use(async ({ ctx, next }) => {
    await requirePrincipalPermission(ctx, resource, action);
    return next({ ctx });
  });
}
