import {
  Prisma,
  WebhookEncryptionConfigurationError,
  WebhookEndpointChangedError,
  configureWebhookEndpoint,
  openWebhookDestination,
  parseWebhookDestination,
  queueMaintenanceTicketWebhookTest,
} from "@parcelis/db";
import {
  createWebhookEndpointInputSchema,
  updateWebhookEndpointInputSchema,
  webhookEndpointIdInputSchema,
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
        message: "Webhook encryption is unavailable. Ask your deployment administrator to check WEBHOOK_ENDPOINT_ENCRYPTION_KEY.",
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
      ctx.prisma.webhookDelivery.findFirst({ where: { ...where, kind: "production" }, orderBy, select: deliveryResult }),
      ctx.prisma.webhookDelivery.findFirst({ where: { ...where, kind: "test" }, orderBy, select: deliveryResult }),
    ]);
    return { latestProduction, latestTest };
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
