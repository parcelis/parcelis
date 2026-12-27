import { Prisma, type PrismaClient } from "@parcelis/db";
import { requestEmailVerificationInputSchema } from "@parcelis/schemas";
import { TRPCError } from "@trpc/server";
import { createRecoveryToken, getAccountTokenUrl, hashPassword, hashRecoveryToken } from "../modules/auth";
import { queueNotificationEmailOutboxEvent } from "../modules/notification-outbox";

const inviteLifetimeMs = 24 * 60 * 60 * 1000;
const resendDelayMs = 60 * 1000;
const serializable = { isolationLevel: Prisma.TransactionIsolationLevel.Serializable } as const;

function invalidInvitation() {
  return new TRPCError({
    code: "NOT_FOUND",
    message: "This invitation is no longer valid. Ask your property manager to send a new one.",
  });
}

function handleInvitationWriteConflict(error: unknown): never {
  if (error instanceof Prisma.PrismaClientKnownRequestError && ["P2002", "P2034"].includes(error.code)) {
    throw new TRPCError({ code: "CONFLICT", message: "The invitation changed. Please try again." });
  }
  throw error;
}

export async function sendTenantPortalInvitation(
  prisma: PrismaClient,
  organization: { id: number; name: string },
  input: { id: number; email: string },
) {
  const token = createRecoveryToken();
  const url = getAccountTokenUrl("/portal/invite", token);

  try {
    return await prisma.$transaction(async (tx) => {
      const tenant = await tx.tenant.findUnique({
        where: { organizationId_id: { organizationId: organization.id, id: input.id } },
        select: {
          email: true,
          archivedAt: true,
          accountStatus: true,
          portalAccountId: true,
          portalInvitation: { select: { email: true, createdAt: true } },
        },
      });
      if (!tenant) throw new TRPCError({ code: "NOT_FOUND", message: "Tenant not found." });
      if (tenant.archivedAt || tenant.accountStatus === "disabled" || tenant.portalAccountId !== null) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "This tenant cannot receive a portal invitation.",
        });
      }

      const credentials = requestEmailVerificationInputSchema.safeParse({ email: tenant.email });
      if (!credentials.success || credentials.data.email !== input.email) {
        throw new TRPCError({ code: "CONFLICT", message: "The tenant email changed. Refresh and try again." });
      }
      const { email } = credentials.data;
      const now = Date.now();
      if (
        tenant.portalInvitation?.email === email &&
        now - tenant.portalInvitation.createdAt.getTime() < resendDelayMs
      ) {
        throw new TRPCError({
          code: "TOO_MANY_REQUESTS",
          message: "Wait one minute before sending another invitation.",
        });
      }

      await tx.tenant.update({
        where: { organizationId_id: { organizationId: organization.id, id: input.id } },
        data: { accountStatus: "invitation_pending" },
      });
      await tx.tenantPortalInvitation.deleteMany({ where: { organizationId: organization.id, tenantId: input.id } });
      const invitation = await tx.tenantPortalInvitation.create({
        data: {
          organizationId: organization.id,
          tenantId: input.id,
          email,
          tokenHash: hashRecoveryToken(token),
          expiresAt: new Date(now + inviteLifetimeMs),
        },
        select: { id: true },
      });
      await queueNotificationEmailOutboxEvent(tx, {
        organizationId: organization.id,
        recipientId: input.id,
        recipientType: "tenant",
        email,
        subject: "You're invited to the Parcelis tenant portal",
        body: "Open your invitation to access the Parcelis tenant portal.",
        template: {
          kind: "tenant-portal-invitation",
          url,
          organizationName: organization.name,
          invitationId: invitation.id,
        },
        idempotencyKey: `tenant-portal:invitation:${invitation.id}`,
      });
      return { email };
    }, serializable);
  } catch (error) {
    return handleInvitationWriteConflict(error);
  }
}

async function getActiveInvitation(prisma: Prisma.TransactionClient, tokenHash: string) {
  const invitation = await prisma.tenantPortalInvitation.findUnique({
    where: { tokenHash, expiresAt: { gt: new Date() } },
    include: {
      tenant: {
        select: {
          firstName: true,
          lastName: true,
          email: true,
          accountStatus: true,
          archivedAt: true,
          portalAccountId: true,
          organization: { select: { name: true } },
        },
      },
    },
  });
  const tenant = invitation?.tenant;
  if (
    !invitation ||
    tenant?.accountStatus !== "invitation_pending" ||
    tenant.archivedAt ||
    tenant.portalAccountId !== null ||
    tenant.email.toLowerCase() !== invitation.email
  ) {
    throw invalidInvitation();
  }
  return invitation;
}

async function getInvitedAccount(prisma: Prisma.TransactionClient, email: string) {
  const account = await prisma.tenantPortalAccount.findUnique({
    where: { email },
    select: { accountStatus: true, id: true },
  });
  if (account && account.accountStatus !== "active") {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "This portal account is unavailable. Contact your property manager.",
    });
  }
  return account;
}

export async function getTenantPortalInvitationDetails(
  prisma: PrismaClient,
  token: string,
  signedInAccountId?: number,
) {
  const invitation = await getActiveInvitation(prisma, hashRecoveryToken(token));
  const account = await getInvitedAccount(prisma, invitation.email);
  return {
    email: invitation.email,
    organizationName: invitation.tenant.organization.name,
    needsPassword: !account,
    signedIn: Boolean(account && account.id === signedInAccountId),
  };
}

export async function acceptTenantPortalInvitation(
  prisma: PrismaClient,
  input: { token: string; password?: string },
  signedInAccountId?: number,
) {
  const tokenHash = hashRecoveryToken(input.token);
  const preview = await getActiveInvitation(prisma, tokenHash);
  const existingAccount = await getInvitedAccount(prisma, preview.email);

  function requireAcceptableAccount(account: { id: number } | null) {
    if (account && account.id !== signedInAccountId) {
      throw new TRPCError({
        code: "UNAUTHORIZED",
        message: "Sign in with the invited email to accept this invitation.",
      });
    }
  }

  requireAcceptableAccount(existingAccount);
  const passwordHash = !existingAccount && input.password ? await hashPassword(input.password) : null;
  try {
    return await prisma.$transaction(async (tx) => {
      const invitation = await getActiveInvitation(tx, tokenHash);
      let account = await getInvitedAccount(tx, invitation.email);
      requireAcceptableAccount(account);
      const createdAccount = !account;
      if (!account) {
        if (!passwordHash) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Set a password to activate your tenant portal account.",
          });
        }
        account = await tx.tenantPortalAccount.create({
          data: {
            email: invitation.email,
            name: `${invitation.tenant.firstName} ${invitation.tenant.lastName}`,
            accountStatus: "active",
            passwordHash,
          },
          select: { id: true, accountStatus: true },
        });
      }
      await tx.tenant.update({
        where: {
          organizationId_id: { organizationId: invitation.organizationId, id: invitation.tenantId },
          accountStatus: "invitation_pending",
          archivedAt: null,
          portalAccountId: null,
          email: { equals: invitation.email, mode: "insensitive" },
        },
        data: { portalAccountId: account.id, accountStatus: "activated" },
      });
      await tx.tenantPortalInvitation.delete({ where: { id: invitation.id, expiresAt: { gt: new Date() } } });
      return { createdAccount };
    }, serializable);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") throw invalidInvitation();
    return handleInvitationWriteConflict(error);
  }
}
