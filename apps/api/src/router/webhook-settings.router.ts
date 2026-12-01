import {
  Prisma,
  WebhookEncryptionConfigurationError,
  WebhookEndpointChangedError,
  configureWebhookEndpoint,
  openWebhookDestination,
  parseWebhookDestination,
  queueMaintenanceTicketWebhookTest,
  resendFailedWebhookDelivery,
} from "@parcelis/db";
import {
  createWebhookEndpointInputSchema,
  maintenanceTicketCreatedWebhookSchema,
  resendWebhookDeliveryInputSchema,
  updateWebhookEndpointInputSchema,
  webhookAttemptInputSchema,
  webhookEndpointIdInputSchema,
  webhookHistoryInputSchema,
} from "@parcelis/schemas";
import { TRPCError } from "@trpc/server";
import { requireOrganizationAdministrator } from "../modules/authorization";
import { organizationProcedure, router } from "./trpc";

const manageWebhook = organizationProcedure.use(({ ctx, next }) => {
  requireOrganizationAdministrator(ctx.organization.role);
  return next({ ctx });
});

const deliveryResult = {
  status: true,
  createdAt: true,
  attempts: {
    orderBy: { number: "desc" },
    take: 1,
    select: { status: true, httpStatus: true, error: true, finishedAt: true },
  },
} as const satisfies Prisma.WebhookDeliverySelect;

const historyPageSize = 25;
const attemptMetadata = {
  id: true,
  status: true,
  createdAt: true,
  startedAt: true,
  finishedAt: true,
  durationMs: true,
  httpStatus: true,
  error: true,
  number: true,
  delivery: { select: { id: true, eventType: true, kind: true } },
} as const satisfies Prisma.WebhookAttemptSelect;

async function saveEndpoint(
  prisma: Parameters<typeof configureWebhookEndpoint>[0],
  input: Parameters<typeof configureWebhookEndpoint>[1],
) {
  if (input.destination !== undefined) {
    try {
      parseWebhookDestination(input.destination);
    } catch {
      throw new TRPCError({ code: "BAD_REQUEST", message: "Enter a public HTTPS webhook URL." });
    }
  }

  try {
    await configureWebhookEndpoint(prisma, input);
  } catch (error) {
    if (error instanceof WebhookEncryptionConfigurationError) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message:
          "Webhook encryption is unavailable. Ask your deployment administrator to check WEBHOOK_ENDPOINT_ENCRYPTION_KEY.",
      });
    }
    if (
      error instanceof WebhookEndpointChangedError ||
      (error instanceof Prisma.PrismaClientKnownRequestError && ["P2002", "P2025", "P2034"].includes(error.code))
    ) {
      throw new TRPCError({ code: "CONFLICT", message: "Webhook settings changed. Refresh and try again." });
    }
    throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Webhook settings could not be saved." });
  }
}

export const webhookSettingsRouter = router({
  get: manageWebhook.query(async ({ ctx }) => {
    const organizationId = ctx.organization.organizationId;
    const endpoint = await ctx.prisma.webhookEndpoint.findUnique({ where: { organizationId } });
    if (!endpoint) return null;

    let maskedDestination = "Unavailable";
    try {
      maskedDestination = `${openWebhookDestination(endpoint).origin}/••••`;
    } catch {
      // Allow administrators to replace a destination that can no longer be decrypted.
    }

    return {
      id: endpoint.id,
      enabled: endpoint.enabled,
      eventTypes: endpoint.eventTypes,
      maskedDestination,
      createdAt: endpoint.createdAt,
    };
  }),
  destination: manageWebhook.input(webhookEndpointIdInputSchema).query(async ({ ctx, input }) => {
    const endpoint = await ctx.prisma.webhookEndpoint.findUnique({
      where: { id: input.endpointId, organizationId: ctx.organization.organizationId },
    });
    if (!endpoint) throw new TRPCError({ code: "NOT_FOUND", message: "Webhook endpoint not found." });

    try {
      return { destination: openWebhookDestination(endpoint).href };
    } catch {
      return { destination: null };
    }
  }),
  deliveryResults: manageWebhook.input(webhookEndpointIdInputSchema).query(async ({ ctx, input }) => {
    const organizationId = ctx.organization.organizationId;
    const endpoint = await ctx.prisma.webhookEndpoint.findUnique({
      where: { id: input.endpointId, organizationId },
      select: { destinationId: true },
    });
    if (!endpoint) throw new TRPCError({ code: "NOT_FOUND", message: "Webhook endpoint not found." });

    const where = { organizationId, endpointId: input.endpointId, destinationId: endpoint.destinationId };
    const orderBy = [{ createdAt: "desc" }, { id: "desc" }] satisfies Prisma.WebhookDeliveryOrderByWithRelationInput[];
    const [latestProduction, latestTest] = await Promise.all([
      ctx.prisma.webhookDelivery.findFirst({
        where: { ...where, kind: "production" },
        orderBy,
        select: deliveryResult,
      }),
      ctx.prisma.webhookDelivery.findFirst({ where: { ...where, kind: "test" }, orderBy, select: deliveryResult }),
    ]);
    return { latestProduction, latestTest };
  }),
  history: manageWebhook.input(webhookHistoryInputSchema).query(async ({ ctx, input }) => {
    const organizationId = ctx.organization.organizationId;
    const endpoint = await ctx.prisma.webhookEndpoint.findUnique({
      where: { id: input.endpointId, organizationId },
      select: { id: true },
    });
    if (!endpoint) throw new TRPCError({ code: "NOT_FOUND", message: "Webhook endpoint not found." });

    const search = input.search?.toLowerCase().replace(/[\\%_]/g, "\\$&");
    const cursorDate = input.cursor && new Date(input.cursor.createdAt);
    const attempts = await ctx.prisma.webhookAttempt.findMany({
      where: {
        organizationId,
        delivery: { endpointId: endpoint.id, eventType: input.eventType },
        createdAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) },
        status:
          input.outcome === "success"
            ? "sent"
            : input.outcome === "failed"
              ? { in: ["failed", "retrying"] }
              : undefined,
        AND: [
          ...(search ? [{ OR: [{ id: { contains: search } }, { deliveryId: { contains: search } }] }] : []),
          ...(input.cursor && cursorDate
            ? [{ OR: [{ createdAt: { lt: cursorDate } }, { createdAt: cursorDate, id: { lt: input.cursor.id } }] }]
            : []),
        ],
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: historyPageSize + 1,
      select: attemptMetadata,
    });
    const items = attempts.slice(0, historyPageSize);
    const last = items.at(-1);
    const nextCursor =
      last && attempts.length > historyPageSize ? { createdAt: last.createdAt.toISOString(), id: last.id } : null;
    return { items, nextCursor };
  }),
  attempt: manageWebhook.input(webhookAttemptInputSchema).query(async ({ ctx, input }) => {
    const organizationId = ctx.organization.organizationId;
    const endpoint = await ctx.prisma.webhookEndpoint.findUnique({
      where: { id: input.endpointId, organizationId },
      select: { id: true, destinationId: true, enabled: true, eventTypes: true },
    });
    if (!endpoint) throw new TRPCError({ code: "NOT_FOUND", message: "Webhook endpoint not found." });

    const attempt = await ctx.prisma.webhookAttempt.findFirst({
      where: { id: input.attemptId, organizationId, delivery: { endpointId: endpoint.id } },
      select: {
        ...attemptMetadata,
        delivery: { select: { ...attemptMetadata.delivery.select, destinationId: true, status: true } },
      },
    });
    if (!attempt) throw new TRPCError({ code: "NOT_FOUND", message: "Webhook attempt not found." });

    const {
      delivery: { destinationId, status, ...delivery },
      ...metadata
    } = attempt;
    const canResend =
      attempt.status === "failed" &&
      status === "failed" &&
      endpoint.enabled &&
      destinationId === endpoint.destinationId &&
      endpoint.eventTypes.includes(delivery.eventType);
    const sample =
      delivery.kind === "test"
        ? await ctx.prisma.webhookDelivery.findFirst({
            where: { id: delivery.id, endpointId: endpoint.id, organizationId, kind: "test" },
            select: { snapshot: true, schemaVersion: true, occurredAt: true },
          })
        : null;
    const parsed =
      sample &&
      maintenanceTicketCreatedWebhookSchema.safeParse({
        id: delivery.id,
        type: delivery.eventType,
        version: sample.schemaVersion,
        occurredAt: sample.occurredAt.toISOString(),
        test: true,
        data: sample.snapshot,
      });
    return { ...metadata, delivery, canResend, sample: parsed?.success ? parsed.data : null };
  }),
  resend: manageWebhook.input(resendWebhookDeliveryInputSchema).mutation(async ({ ctx, input }) => {
    const queued = await resendFailedWebhookDelivery(ctx.prisma, {
      ...input,
      organizationId: ctx.organization.organizationId,
    });
    if (!queued)
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "Only failed deliveries to the original, enabled webhook destination can be resent.",
      });
  }),
  create: manageWebhook.input(createWebhookEndpointInputSchema).mutation(async ({ ctx, input }) => {
    const { eventType, ...settings } = input;
    await saveEndpoint(ctx.prisma, {
      ...settings,
      organizationId: ctx.organization.organizationId,
      expectedEndpointId: null,
      eventTypes: [eventType],
    });
  }),
  update: manageWebhook.input(updateWebhookEndpointInputSchema).mutation(async ({ ctx, input }) => {
    const { endpointId, eventType, ...settings } = input;
    await saveEndpoint(ctx.prisma, {
      ...settings,
      organizationId: ctx.organization.organizationId,
      expectedEndpointId: endpointId,
      eventTypes: eventType === undefined ? undefined : [eventType],
    });
  }),
  sendTest: manageWebhook.input(webhookEndpointIdInputSchema).mutation(async ({ ctx, input }) => {
    const delivery = await queueMaintenanceTicketWebhookTest(
      ctx.prisma,
      ctx.organization.organizationId,
      input.endpointId,
    );
    if (!delivery) {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "An enabled webhook subscription is required." });
    }
  }),
  delete: manageWebhook.input(webhookEndpointIdInputSchema).mutation(async ({ ctx, input }) => {
    const deleted = await ctx.prisma.webhookEndpoint.deleteMany({
      where: { id: input.endpointId, organizationId: ctx.organization.organizationId },
    });
    if (!deleted.count) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Webhook endpoint not found." });
    }
  }),
});
