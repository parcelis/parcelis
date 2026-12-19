import {
  applicationStatusInputSchema,
  reorderApplicationStatusesInputSchema,
  updateApplicationStatusInputSchema,
} from "@parcelis/schemas";
import { Prisma } from "@parcelis/db";
import { TRPCError } from "@trpc/server";
import { router } from "./trpc";
import { permissionProcedure } from "./procedures";

export const applicationStatusesRouter = router({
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
});
