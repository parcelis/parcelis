import { outboxEventByIdInputSchema, outboxEventListInputSchema } from "@parcelis/schemas";
import { type UserRole, replayFailedOutboxEvent } from "@parcelis/db";
import { TRPCError } from "@trpc/server";
import { requireAdministrator } from "../modules/authorization";
import { organizationProcedure as publicProcedure, router } from "./trpc";

export const outboxEventsRouter = router({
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
});
