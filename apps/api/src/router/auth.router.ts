import { randomUUID } from "node:crypto";
import {
  authRegisterInputSchema,
  cancelEmailChangeInputSchema,
  changeEmailInputSchema,
  changePasswordInputSchema,
  confirmEmailChangeInputSchema,
  requestEmailVerificationInputSchema,
  requestPasswordResetInputSchema,
  resetPasswordInputSchema,
  updateUserProfileInputSchema,
  verifyEmailInputSchema,
} from "@parcelis/schemas";
import {
  getFirstRunSetup,
  initializeInstallationIdentity,
  Prisma,
  seedOrganizationBootstrapData,
  seedOrganizationDemoData,
} from "@parcelis/db";
import { TRPCError } from "@trpc/server";
import { sendPasswordResetEmail, sendVerificationEmail } from "@parcelis/email";
import {
  createEmailVerificationToken,
  getEmailChangeUrl,
  getEmailVerificationTokenExpiration,
  getEmailVerificationUrl,
  hashEmailVerificationToken,
  hashPassword,
  hashPasswordResetToken,
  lockUserIdentity,
  verifyPassword,
} from "../modules/auth";
import { queueNotificationEmailOutboxEvent } from "../modules/notification-outbox";
import { issuePasswordReset } from "../modules/password-reset";
import {
  clearLoginRateLimit,
  consumeEmailChangeRateLimit,
  consumeEmailVerificationRateLimit,
  consumeEmailSendRateLimit,
  consumeLoginRateLimit,
  consumePasswordResetRateLimit,
  consumeRegistrationRateLimit,
  getLoginRateLimitKey,
  getPasswordChangeRateLimitKey,
  getEmailVerificationRateLimitKey,
  getEmailSendRateLimitKey,
  getPasswordResetRateLimitKey,
} from "../modules/login-rate-limit";
import { protectedProcedure, publicProcedure, router } from "./trpc";
import { createUserProfileImageDownloadUrl } from "../modules/object-storage.config";
import { getRolePermissions } from "../modules/permissions";

const invalidPasswordResetToken = new TRPCError({
  code: "BAD_REQUEST",
  message: "This password reset link is invalid or has expired.",
});

const invalidEmailVerificationToken = new TRPCError({
  code: "BAD_REQUEST",
  message: "This email verification link is invalid or has expired.",
});

const invalidEmailChangeToken = new TRPCError({
  code: "BAD_REQUEST",
  message: "This email change link is invalid or has expired. Request a new link from Profile.",
});

const emailAlreadyUsed = new TRPCError({
  code: "CONFLICT",
  message: "An account already uses this email address.",
});

type AccountEmailRecipient = { id: number; email: string; defaultOrganizationId: number | null };

const firstRunSetupClosedError = new TRPCError({
  code: "CONFLICT",
  message: "This installation is already set up. Sign in with an existing account.",
});

async function getPublicFirstRunSetup(prisma: Prisma.TransactionClient) {
  const setup = await getFirstRunSetup(prisma);
  return setup?.pendingAdministratorId ? null : setup;
}

async function getAccountEmailOrganization(tx: Prisma.TransactionClient, user: AccountEmailRecipient) {
  const organizationId =
    user.defaultOrganizationId ??
    (
      await tx.organizationMembership.findFirst({
        where: { userId: user.id },
        orderBy: { organizationId: "asc" },
        select: { organizationId: true },
      })
    )?.organizationId;
  if (!organizationId) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "Contact your Parcelis administrator to set up an organization for this account.",
    });
  }

  return organizationId;
}

async function queuePasswordChangeNotice(
  tx: Prisma.TransactionClient,
  user: AccountEmailRecipient,
  idempotencyKey: string,
) {
  await queueNotificationEmailOutboxEvent(tx, {
    organizationId: await getAccountEmailOrganization(tx, user),
    recipientId: user.id,
    recipientType: "user",
    email: user.email,
    subject: "Your Parcelis password changed",
    body: "Your Parcelis password changed. If you did not make this change, reset your password and contact your Parcelis administrator.",
    template: { kind: "password-change-notice" },
    idempotencyKey,
  });
}

export const authRouter = router({
  setupStatus: publicProcedure.query(async ({ ctx }) => ({
    available: Boolean(await getPublicFirstRunSetup(ctx.prisma)),
  })),

  register: publicProcedure.input(authRegisterInputSchema).mutation(async ({ ctx, input }) => {
    const rateLimitKey = getLoginRateLimitKey(ctx.req.ip, input.email, "registration");
    consumeLoginRateLimit(rateLimitKey);
    consumeRegistrationRateLimit(ctx.req.ip);
    if (!(await getPublicFirstRunSetup(ctx.prisma))) throw firstRunSetupClosedError;
    consumeEmailSendRateLimit(getEmailSendRateLimitKey(ctx.req.ip));
    const passwordHash = await hashPassword(input.password);
    let user;
    const verificationToken = createEmailVerificationToken();
    try {
      user = await ctx.prisma.$transaction(
        async (tx) => {
          const setup = await getPublicFirstRunSetup(tx);
          if (!setup) throw firstRunSetupClosedError;

          if (input.setupMode === "fresh" && setup.organizationId !== null) {
            const populatedOrganization = await tx.organization.findFirst({
              where: {
                id: setup.organizationId,
                OR: [
                  { properties: { some: {} } },
                  { tenants: { some: {} } },
                  { leases: { some: {} } },
                  { invoices: { some: {} } },
                ],
              },
              select: { id: true },
            });
            if (populatedOrganization) {
              throw new TRPCError({
                code: "PRECONDITION_FAILED",
                message:
                  "This installation already has organization data. For a fresh install, use a separate installation with an empty database.",
              });
            }
          }

          const createdUser = await tx.user.create({
            data: { email: input.email, passwordHash, accountStatus: "pending", role: "administrator" },
            select: { id: true, email: true },
          });
          const organizationData = { name: "My organization", slug: `organization-${createdUser.id}`, seedKey: null };
          const organization =
            setup.organizationId === null
              ? await tx.organization.create({ data: organizationData, select: { id: true } })
              : await tx.organization.update({
                  where: { id: setup.organizationId },
                  data: organizationData,
                  select: { id: true },
                });
          const { defaultInvoiceCharge } = await seedOrganizationBootstrapData(tx, organization.id);
          if (input.setupMode === "demo") {
            await seedOrganizationDemoData(tx, {
              organizationId: organization.id,
              defaultInvoiceChargeId: defaultInvoiceCharge.id,
            });
          }
          await tx.organizationMembership.create({
            data: { userId: createdUser.id, organizationId: organization.id, role: "owner" },
          });
          await tx.user.update({ where: { id: createdUser.id }, data: { defaultOrganizationId: organization.id } });
          const createdToken = await tx.emailVerificationToken.create({
            data: {
              userId: createdUser.id,
              tokenHash: hashEmailVerificationToken(verificationToken),
              expiresAt: getEmailVerificationTokenExpiration(),
            },
          });
          await queueNotificationEmailOutboxEvent(tx, {
            organizationId: organization.id,
            recipientId: createdUser.id,
            recipientType: "user",
            email: createdUser.email,
            subject: "Verify your Parcelis email",
            body: `Verify your Parcelis email: ${getEmailVerificationUrl(verificationToken)}`,
            template: {
              kind: "account-verification",
              url: getEmailVerificationUrl(verificationToken),
            },
            idempotencyKey: `auth.register:${createdUser.id}:token:${createdToken.id}`,
          });
          await initializeInstallationIdentity(tx);
          return { ...createdUser, organizationId: organization.id };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && ["P2002", "P2034"].includes(error.code)) {
        throw firstRunSetupClosedError;
      }
      throw error;
    }
    clearLoginRateLimit(rateLimitKey);
    return { user };
  }),

  verifyEmail: publicProcedure.input(verifyEmailInputSchema).mutation(async ({ ctx, input }) => {
    const tokenHash = hashEmailVerificationToken(input.token);
    const verificationToken = await ctx.prisma.emailVerificationToken.findUnique({
      where: { tokenHash },
      select: { id: true, userId: true, expiresAt: true, usedAt: true, user: { select: { accountStatus: true } } },
    });
    if (
      !verificationToken ||
      verificationToken.usedAt ||
      verificationToken.expiresAt <= new Date() ||
      verificationToken.user.accountStatus !== "pending"
    ) {
      throw invalidEmailVerificationToken;
    }

    await ctx.prisma.$transaction(async (tx) => {
      await lockUserIdentity(tx, verificationToken.userId);
      const usedAt = new Date();
      const consumedToken = await tx.emailVerificationToken.updateMany({
        where: { id: verificationToken.id, usedAt: null, expiresAt: { gt: usedAt } },
        data: { usedAt },
      });
      if (!consumedToken.count) {
        throw invalidEmailVerificationToken;
      }

      const activatedUser = await tx.user.updateMany({
        where: { id: verificationToken.userId, accountStatus: "pending" },
        data: { accountStatus: "active" },
      });
      if (!activatedUser.count) {
        throw invalidEmailVerificationToken;
      }

      await tx.emailVerificationToken.deleteMany({ where: { userId: verificationToken.userId } });
    });

    return { success: true };
  }),

  requestEmailVerification: publicProcedure
    .input(requestEmailVerificationInputSchema)
    .mutation(async ({ ctx, input }) => {
      const rateLimitKey = getEmailVerificationRateLimitKey(ctx.req.ip, input.email);
      consumeEmailVerificationRateLimit(rateLimitKey);
      consumeEmailSendRateLimit(getEmailSendRateLimitKey(ctx.req.ip));

      const user = await ctx.prisma.user.findUnique({
        where: { email: input.email },
        select: { id: true, accountStatus: true },
      });
      const token = createEmailVerificationToken();

      if (user?.accountStatus === "pending") {
        void (async () => {
          try {
            let shouldSendDirectly = false;
            await ctx.prisma.$transaction(async (tx) => {
              await lockUserIdentity(tx, user.id);
              const currentUser = await tx.user.findUnique({
                where: { id: user.id },
                select: { accountStatus: true, email: true, defaultOrganizationId: true },
              });
              if (currentUser?.accountStatus !== "pending" || currentUser.email !== input.email) return;

              const now = new Date();
              await tx.emailVerificationToken.deleteMany({
                where: {
                  userId: user.id,
                  OR: [{ expiresAt: { lte: now } }, { usedAt: { not: null } }],
                },
              });
              const createdToken = await tx.emailVerificationToken.create({
                data: {
                  userId: user.id,
                  tokenHash: hashEmailVerificationToken(token),
                  expiresAt: getEmailVerificationTokenExpiration(),
                },
              });

              if (currentUser.defaultOrganizationId) {
                await queueNotificationEmailOutboxEvent(tx, {
                  organizationId: currentUser.defaultOrganizationId,
                  recipientId: user.id,
                  recipientType: "user",
                  email: currentUser.email,
                  subject: "Verify your Parcelis email",
                  body: `Verify your Parcelis email: ${getEmailVerificationUrl(token)}`,
                  template: { kind: "account-verification", url: getEmailVerificationUrl(token) },
                  idempotencyKey: `auth.request-email-verification:${user.id}:token:${createdToken.id}`,
                });
              } else {
                shouldSendDirectly = true;
              }
            });

            if (shouldSendDirectly) {
              await sendVerificationEmail({
                to: input.email,
                verificationUrl: getEmailVerificationUrl(token),
              });
            }
          } catch {
            console.error("Unable to create email verification token or enqueue notification email.");
          }
        })();
      }

      return { success: true };
    }),

  requestPasswordReset: publicProcedure.input(requestPasswordResetInputSchema).mutation(async ({ ctx, input }) => {
    const rateLimitKey = getPasswordResetRateLimitKey(ctx.req.ip, input.email);
    consumePasswordResetRateLimit(rateLimitKey);

    const user = await ctx.prisma.user.findUnique({
      where: { email: input.email },
      select: { id: true, email: true, accountStatus: true },
    });

    if (user?.accountStatus === "active") {
      void (async () => {
        try {
          const directResetUrl = await ctx.prisma.$transaction(async (tx) => {
            await lockUserIdentity(tx, user.id);
            const currentUser = await tx.user.findUnique({
              where: { id: user.id },
              select: { accountStatus: true, email: true, defaultOrganizationId: true },
            });
            if (currentUser?.accountStatus !== "active" || currentUser.email !== user.email) return;

            return issuePasswordReset(tx, { id: user.id, ...currentUser }, currentUser.defaultOrganizationId);
          });

          if (directResetUrl) {
            await sendPasswordResetEmail({ to: user.email, resetUrl: directResetUrl });
          }
        } catch {
          console.error("Unable to create password reset token or enqueue reset email notification.");
        }
      })();
    }

    return { success: true };
  }),

  resetPassword: publicProcedure.input(resetPasswordInputSchema).mutation(async ({ ctx, input }) => {
    const tokenHash = hashPasswordResetToken(input.token);
    const passwordResetToken = await ctx.prisma.passwordResetToken.findUnique({
      where: { tokenHash },
      select: { id: true, userId: true, expiresAt: true, usedAt: true, user: { select: { accountStatus: true } } },
    });
    if (
      !passwordResetToken ||
      passwordResetToken.usedAt ||
      passwordResetToken.expiresAt <= new Date() ||
      passwordResetToken.user.accountStatus !== "active"
    ) {
      throw invalidPasswordResetToken;
    }

    const passwordHash = await hashPassword(input.password);
    await ctx.prisma.$transaction(async (tx) => {
      await lockUserIdentity(tx, passwordResetToken.userId);
      const usedAt = new Date();
      const [updatedUser] = await tx.user.updateManyAndReturn({
        where: { id: passwordResetToken.userId, accountStatus: "active" },
        data: { passwordHash, passwordChangedAt: usedAt },
        select: { id: true, email: true, defaultOrganizationId: true },
      });
      if (!updatedUser) throw invalidPasswordResetToken;

      const consumedToken = await tx.passwordResetToken.updateMany({
        where: { id: passwordResetToken.id, usedAt: null, expiresAt: { gt: new Date() } },
        data: { usedAt },
      });
      if (!consumedToken.count) throw invalidPasswordResetToken;

      await tx.pendingEmailChange.deleteMany({ where: { userId: passwordResetToken.userId } });
      await queuePasswordChangeNotice(tx, updatedUser, `auth.reset-password:notice:${passwordResetToken.id}`);
    });

    return { success: true };
  }),

  changePassword: protectedProcedure.input(changePasswordInputSchema).mutation(async ({ ctx, input }) => {
    const rateLimitKey = getPasswordChangeRateLimitKey(ctx.req.ip, ctx.user.id);
    consumeLoginRateLimit(rateLimitKey);
    const user = await ctx.prisma.user.findUnique({
      where: { id: ctx.user.id },
      select: { email: true, passwordHash: true },
    });
    const demoLoginEmail = process.env.DEMO_LOGIN_EMAIL?.trim().toLowerCase();
    if (demoLoginEmail && user?.email.toLowerCase() === demoLoginEmail) {
      throw new TRPCError({ code: "FORBIDDEN", message: "The public demo account password cannot be changed." });
    }
    if (!user || !(await verifyPassword(user.passwordHash, input.currentPassword))) {
      throw new TRPCError({ code: "UNAUTHORIZED", message: "Current password is incorrect." });
    }

    const passwordHash = await hashPassword(input.newPassword);
    const changeId = randomUUID();
    await ctx.prisma.$transaction(async (tx) => {
      await lockUserIdentity(tx, ctx.user.id);
      const [updatedUser] = await tx.user.updateManyAndReturn({
        where: { id: ctx.user.id, passwordHash: user.passwordHash, accountStatus: "active" },
        data: { passwordHash, passwordChangedAt: new Date() },
        select: { id: true, email: true, defaultOrganizationId: true },
      });
      if (!updatedUser) {
        throw new TRPCError({ code: "UNAUTHORIZED", message: "Please sign in and try again." });
      }
      await tx.pendingEmailChange.deleteMany({ where: { userId: ctx.user.id } });
      await queuePasswordChangeNotice(tx, updatedUser, `auth.change-password:notice:${ctx.user.id}:${changeId}`);
    });
    clearLoginRateLimit(rateLimitKey);
    return { success: true };
  }),

  pendingEmailChange: protectedProcedure.query(({ ctx }) =>
    ctx.prisma.pendingEmailChange
      .findUnique({
        where: { userId: ctx.user.id },
        select: { email: true, expiresAt: true, revision: true },
      })
      .then((pending) =>
        pending ? { email: pending.email, expiresAt: pending.expiresAt, revision: pending.revision } : null,
      ),
  ),

  changeEmail: protectedProcedure.input(changeEmailInputSchema).mutation(async ({ ctx, input }) => {
    const userId = ctx.user.id;
    const passwordRateLimitKey = consumeEmailChangeRateLimit("password", userId);
    const account = await ctx.prisma.user.findUnique({
      where: { id: userId },
      select: { passwordHash: true },
    });
    if (!account || !(await verifyPassword(account.passwordHash, input.currentPassword))) {
      throw new TRPCError({ code: "UNAUTHORIZED", message: "Current password is incorrect." });
    }
    clearLoginRateLimit(passwordRateLimitKey);
    consumeEmailChangeRateLimit("send", userId);

    const token = createEmailVerificationToken();
    const tokenHash = hashEmailVerificationToken(token);

    return ctx.prisma.$transaction(async (tx) => {
      await lockUserIdentity(tx, userId);
      const user = await tx.user.findUnique({
        where: { id: userId },
        select: { id: true, email: true, passwordHash: true, accountStatus: true, defaultOrganizationId: true },
      });
      if (user?.accountStatus !== "active" || user.passwordHash !== account.passwordHash) {
        throw new TRPCError({ code: "UNAUTHORIZED", message: "Please sign in and try again." });
      }
      if (user.email.toLowerCase() === input.email) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Enter a different email address." });
      }
      const emailPattern = input.email.replace(/[\\%_]/g, "\\$&");
      const existing = await tx.user.findFirst({
        where: { email: { equals: emailPattern, mode: "insensitive" } },
        select: { id: true },
      });
      if (existing) throw emailAlreadyUsed;

      consumeEmailSendRateLimit(getEmailSendRateLimitKey(ctx.req.ip));
      const expiresAt = getEmailVerificationTokenExpiration();
      const revision = randomUUID();
      await tx.pendingEmailChange.upsert({
        where: { userId },
        create: { userId, email: input.email, expiresAt, tokenHash, revision },
        update: { email: input.email, expiresAt, tokenHash, revision },
      });

      await queueNotificationEmailOutboxEvent(tx, {
        organizationId: await getAccountEmailOrganization(tx, user),
        recipientId: userId,
        recipientType: "user",
        email: input.email,
        subject: "Confirm your Parcelis email change",
        body: "Confirm your new Parcelis sign-in email within 24 hours.",
        template: { kind: "email-change-verification", url: getEmailChangeUrl(token) },
        idempotencyKey: `auth.email-change:verify:${userId}:${tokenHash}`,
      });
      return { email: input.email, expiresAt, revision };
    });
  }),

  cancelEmailChange: protectedProcedure.input(cancelEmailChangeInputSchema).mutation(async ({ ctx, input }) => {
    await ctx.prisma.$transaction(async (tx) => {
      await lockUserIdentity(tx, ctx.user.id);
      const pending = await tx.pendingEmailChange.findUnique({
        where: { userId: ctx.user.id },
        select: { revision: true },
      });
      if (!pending) return;
      if (pending.revision !== input.revision) {
        throw new TRPCError({
          code: "CONFLICT",
          message: "The pending email change was updated. Refresh Profile and try again.",
        });
      }
      await tx.pendingEmailChange.deleteMany({ where: { userId: ctx.user.id, revision: pending.revision } });
    });
    return { success: true };
  }),

  confirmEmailChange: protectedProcedure.input(confirmEmailChangeInputSchema).mutation(async ({ ctx, input }) => {
    const userId = ctx.user.id;
    consumeEmailChangeRateLimit("confirm", userId);
    const tokenHash = hashEmailVerificationToken(input.token);

    try {
      return await ctx.prisma.$transaction(async (tx) => {
        await lockUserIdentity(tx, userId);
        const pending = await tx.pendingEmailChange.findUnique({ where: { userId } });
        if (pending?.tokenHash !== tokenHash || pending.expiresAt <= new Date()) throw invalidEmailChangeToken;

        const user = await tx.user.findUnique({
          where: { id: userId },
          select: { id: true, email: true, accountStatus: true, defaultOrganizationId: true },
        });
        if (user?.accountStatus !== "active") throw invalidEmailChangeToken;

        const updated = await tx.user.updateMany({
          where: { id: userId, accountStatus: "active" },
          data: { email: pending.email },
        });
        if (!updated.count) throw invalidEmailChangeToken;

        await tx.pendingEmailChange.delete({ where: { userId } });
        await tx.passwordResetToken.deleteMany({ where: { userId } });
        await queueNotificationEmailOutboxEvent(tx, {
          organizationId: await getAccountEmailOrganization(tx, user),
          recipientId: userId,
          recipientType: "user",
          email: user.email,
          subject: "Your Parcelis sign-in email changed",
          body: "Your Parcelis sign-in email changed. If you did not make this change, contact your Parcelis administrator.",
          template: { kind: "email-change-notice" },
          idempotencyKey: `auth.email-change:notice:${userId}:${pending.revision}`,
        });

        return { email: pending.email };
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw emailAlreadyUsed;
      }
      throw error;
    }
  }),

  updateProfile: protectedProcedure.input(updateUserProfileInputSchema).mutation(async ({ ctx, input }) => {
    return ctx.prisma.user.update({
      where: { id: ctx.user.id },
      data: { name: input.name, phone: input.phone || null },
      select: { id: true, name: true, email: true, phone: true, role: true, accountStatus: true },
    });
  }),

  me: protectedProcedure.query(async ({ ctx }) => {
    const { profileImageObjectKey, ...user } = ctx.user;
    return {
      user: { ...user, imageUrl: await createUserProfileImageDownloadUrl(profileImageObjectKey) },
      organizationRole: ctx.organization?.role,
      permissions: await getRolePermissions(ctx.prisma, ctx.user.role),
    };
  }),
});
