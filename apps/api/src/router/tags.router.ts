import { createTagInputSchema } from "@parcelis/schemas";
import { Prisma } from "@parcelis/db";
import { TRPCError } from "@trpc/server";
import { organizationApiProcedure, router } from "./trpc";

export const tagsRouter = router({
  list: organizationApiProcedure.query(({ ctx }) =>
    ctx.prisma.tag.findMany({
      where: { organizationId: ctx.organizationScope.organizationId },
      orderBy: [{ sortOrder: "asc" }, { label: "asc" }],
      select: { id: true, label: true, sortOrder: true },
    }),
  ),
  create: organizationApiProcedure.input(createTagInputSchema).mutation(async ({ ctx, input }) => {
    try {
      return await ctx.prisma.tag.create({
        data: { organizationId: ctx.organizationScope.organizationId, label: input.label },
        select: { id: true, label: true, sortOrder: true },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new TRPCError({ code: "CONFLICT", message: "A tag already uses this label." });
      }
      throw error;
    }
  }),
});
