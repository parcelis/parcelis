import { supportsPermissionAction, updateRolePermissionsInputSchema, userRoleValues } from "@parcelis/schemas";
import { type UserRole } from "@parcelis/db";
import { TRPCError } from "@trpc/server";
import { requireAdministrator } from "../modules/authorization";
import { getRolePermissions, isPermissionResourceEnabled } from "../modules/permissions";
import { organizationProcedure as publicProcedure, router } from "./trpc";

export const rolesRouter = router({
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
});
