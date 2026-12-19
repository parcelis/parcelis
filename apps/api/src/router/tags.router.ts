import { createTagInputSchema } from "@parcelis/schemas";
import { organizationApiProcedure, router } from "./trpc";

export const tagsRouter = router({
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
});
