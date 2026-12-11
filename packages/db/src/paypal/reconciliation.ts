import type { PrismaClient } from "@prisma/client";
import type { PayPalConnection } from "./client.ts";
import { PayPalCheckoutError, payPalUnresolvedStatuses, recoverOrder } from "./ledger.ts";

export const payPalCheckIntervalMs = 30_000;
export const payPalReviewAgeMs = 24 * 60 * 60_000;
const approvalWindowMs = 12 * 60 * 60_000;
const claimDurationMs = 2 * 60_000;
const batchSize = 10;
const retryDelaysMs = [60_000, 5 * 60_000];

type ResolveConnection = (organizationId: number) => Promise<PayPalConnection | null>;

export async function reconcileDuePayPalOrders(
  prisma: PrismaClient,
  connection: PayPalConnection | ResolveConnection,
  now = new Date(),
) {
  const orders = await prisma.invoicePaymentAttempt.findMany({
    where: {
      gateway: "paypal",
      ...(typeof connection === "function" ? {} : { gatewayEnvironment: connection.environment }),
      status: { in: payPalUnresolvedStatuses },
      nextCheckAt: { lte: now },
    },
    orderBy: [{ nextCheckAt: "asc" }, { id: "asc" }],
    take: batchSize,
    select: {
      id: true,
      linkId: true,
      gatewayAccountId: true,
      status: true,
      gatewayEnvironment: true,
      checkAttempts: true,
      nextCheckAt: true,
      createdAt: true,
      link: { select: { expiresAt: true, organizationId: true } },
    },
  });

  const claimUntil = new Date(now.getTime() + claimDurationMs);
  const outcomes = await Promise.all(
    orders.map(async (order) => {
      const claim = await prisma.invoicePaymentAttempt.updateMany({
        where: { id: order.id, nextCheckAt: order.nextCheckAt, status: order.status },
        data: { nextCheckAt: claimUntil },
      });
      if (!claim.count) return { checked: false, skipped: true, failed: false };

      const age = now.getTime() - order.createdAt.getTime();
      const expiredLink = order.status === "created" && order.link.expiresAt <= now;
      let failed = false;
      let stop = expiredLink;
      if (!stop) {
        try {
          const config = typeof connection === "function" ? await connection(order.link.organizationId) : connection;
          if (!config || order.gatewayEnvironment !== config.environment) {
            throw new Error("PayPal credentials for this order are unavailable.");
          }
          const status = await recoverOrder(prisma, config, order);
          stop = status !== null ? !payPalUnresolvedStatuses.includes(status) : age >= approvalWindowMs;
        } catch (error) {
          stop = error instanceof PayPalCheckoutError && !error.retryable;
          failed = !stop;
        }
      }
      const delay = age >= payPalReviewAgeMs ? 60 * 60_000 : (retryDelaysMs[order.checkAttempts] ?? 15 * 60_000);
      await prisma.invoicePaymentAttempt.updateMany({
        where: {
          id: order.id,
          nextCheckAt: claimUntil,
          status: stop && order.status === "created" ? "created" : { in: payPalUnresolvedStatuses },
        },
        data: { nextCheckAt: stop ? null : new Date(now.getTime() + delay), checkAttempts: { increment: 1 } },
      });
      return { checked: true, skipped: false, failed };
    }),
  );

  return {
    checked: outcomes.filter((outcome) => outcome.checked).length,
    skipped: outcomes.filter((outcome) => outcome.skipped).length,
    failed: outcomes.filter((outcome) => outcome.failed).length,
  };
}
