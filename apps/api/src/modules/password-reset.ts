import type { Prisma } from "@parcelis/db";
import {
  createPasswordResetToken,
  getLoginTokenUrl,
  getPasswordResetTokenExpiration,
  hashPasswordResetToken,
} from "./auth";
import { queueNotificationEmailOutboxEvent } from "./notification-outbox";

export async function issuePasswordReset(
  tx: Prisma.TransactionClient,
  user: { id: number; email: string },
  organizationId: number | null,
) {
  const token = createPasswordResetToken();
  const url = getLoginTokenUrl("reset", token);

  await tx.passwordResetToken.deleteMany({ where: { userId: user.id } });
  const createdToken = await tx.passwordResetToken.create({
    data: {
      userId: user.id,
      tokenHash: hashPasswordResetToken(token),
      expiresAt: getPasswordResetTokenExpiration(),
    },
  });

  if (organizationId === null) return url;

  await queueNotificationEmailOutboxEvent(tx, {
    organizationId,
    recipientId: user.id,
    recipientType: "user",
    email: user.email,
    subject: "Reset your Parcelis password",
    body: `Reset your Parcelis password: ${url}`,
    template: { kind: "password-reset", url },
    idempotencyKey: `auth.request-password-reset:${user.id}:token:${createdToken.id}`,
  });
}
