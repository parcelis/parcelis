import {
  createUserInputSchema,
  updateUserInputSchema,
  updateUserProfileByIdInputSchema,
  userProfileImageUploadCompleteInputSchema,
  userProfileImageUploadInputSchema,
  userAccountStatusInputSchema,
  deleteUserInputSchema,
} from "@parcelis/schemas";
import { Prisma, PrismaClient } from "@parcelis/db";
import { TRPCError } from "@trpc/server";
import {
  createUserProfileImageDownloadUrl,
  createUserProfileImageUploadUrl,
  deleteUserProfileImageObject,
} from "../modules/object-storage.config";
import { requireAdministrator, requireOrganizationAdministrator } from "../modules/authorization";
import {
  createEmailVerificationToken,
  getEmailVerificationTokenExpiration,
  getEmailVerificationUrl,
  hashEmailVerificationToken,
  hashPassword,
  lockUserIdentity,
} from "../modules/auth";
import { issuePasswordReset } from "../modules/password-reset";
import { requirePermission } from "../modules/permissions";
import { organizationProcedure, organizationProcedure as publicProcedure, router } from "./trpc";
import {
  consumeAdministratorPasswordResetRateLimit,
  consumeEmailSendRateLimit,
  getEmailSendRateLimitKey,
} from "../modules/login-rate-limit";
import { queueNotificationEmailOutboxEvent } from "../modules/notification-outbox";
import { verifyImageUpload } from "../modules/image-upload";
import { permissionProcedure } from "./procedures";

async function assertActiveAdministratorCanBeRemoved(prisma: PrismaClient | Prisma.TransactionClient, userId: number) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { role: true, accountStatus: true } });
  if (user?.role !== "administrator" || user.accountStatus !== "active") return;

  const activeAdministratorCount = await prisma.user.count({
    where: { role: "administrator", accountStatus: "active" },
  });
  if (activeAdministratorCount <= 1) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "At least one active administrator is required." });
  }
}

async function assertUserHasOrganizationMembership(
  prisma: PrismaClient | Prisma.TransactionClient,
  userId: number,
  organizationId: number,
) {
  const membership = await prisma.organizationMembership.findUnique({
    where: { userId_organizationId: { userId, organizationId } },
    select: { userId: true },
  });
  if (!membership) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Organization access is required." });
  }
}

async function transferSoleOrganizationOwnership(
  prisma: PrismaClient | Prisma.TransactionClient,
  userId: number,
  recoveryOwnerId: number,
  organizationId: number,
) {
  const membership = await prisma.organizationMembership.findUnique({
    where: { userId_organizationId: { userId, organizationId } },
    select: { role: true },
  });
  if (membership?.role !== "owner") return;
  const otherOwner = await prisma.organizationMembership.findFirst({
    where: { organizationId, role: "owner", userId: { not: userId } },
    select: { userId: true },
  });
  if (otherOwner) return;
  if (userId === recoveryOwnerId) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "A sole organization owner cannot delete their own account.",
    });
  }
  await prisma.organizationMembership.upsert({
    where: { userId_organizationId: { userId: recoveryOwnerId, organizationId } },
    create: { userId: recoveryOwnerId, organizationId, role: "owner" },
    update: { role: "owner" },
  });
}

async function assertNonAdministratorUser(prisma: PrismaClient | Prisma.TransactionClient, userId: number) {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { role: true } });
  if (user.role === "administrator") {
    throw new TRPCError({ code: "FORBIDDEN", message: "Only administrators can manage administrator accounts." });
  }
}

export const usersRouter = router({
  /** Lists accounts that can access this workspace. */
  list: permissionProcedure("users", "view").query(({ ctx }) => {
    return ctx.prisma.user.findMany({
      where: {
        organizationMemberships: {
          some: { organizationId: ctx.organization.organizationId },
        },
      },
      select: { id: true, name: true, email: true, phone: true, role: true, accountStatus: true },
      orderBy: { createdAt: "asc" },
    });
  }),
  create: permissionProcedure("users", "create")
    .input(createUserInputSchema)
    .mutation(async ({ ctx, input }) => {
      if (input.role === "administrator" && ctx.user.role !== "administrator") {
        throw new TRPCError({ code: "FORBIDDEN", message: "Only administrators can create administrator accounts." });
      }
      consumeEmailSendRateLimit(getEmailSendRateLimitKey(ctx.req.ip));
      const verificationToken = createEmailVerificationToken();
      try {
        const passwordHash = await hashPassword(input.password);
        const user = await ctx.prisma.$transaction(async (tx) => {
          const user = await tx.user.create({
            data: {
              name: input.name,
              email: input.email,
              phone: input.phone || null,
              passwordHash,
              role: input.role,
              defaultOrganizationId: ctx.organization.organizationId,
              accountStatus: "pending",
            },
            select: { id: true, name: true, email: true, phone: true, role: true, accountStatus: true },
          });
          await tx.organizationMembership.create({
            data: { userId: user.id, organizationId: ctx.organization.organizationId },
          });
          const createdToken = await tx.emailVerificationToken.create({
            data: {
              userId: user.id,
              tokenHash: hashEmailVerificationToken(verificationToken),
              expiresAt: getEmailVerificationTokenExpiration(),
            },
          });
          await queueNotificationEmailOutboxEvent(tx, {
            organizationId: ctx.organization.organizationId,
            recipientId: user.id,
            recipientType: "user",
            email: user.email,
            subject: "Verify your Parcelis email",
            body: `Verify your Parcelis email: ${getEmailVerificationUrl(verificationToken)}`,
            template: {
              kind: "account-verification",
              url: getEmailVerificationUrl(verificationToken),
            },
            idempotencyKey: `users.create:${user.id}:token:${createdToken.id}`,
          });
          return user;
        });
        return user;
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
          throw new TRPCError({ code: "CONFLICT", message: "An account already uses this email address." });
        }
        throw error;
      }
    }),
  profile: publicProcedure.input(deleteUserInputSchema).query(async ({ ctx, input }) => {
    if (input.id !== ctx.user.id) {
      await requirePermission(ctx.prisma, ctx.user.role, "users", "view");
      await assertUserHasOrganizationMembership(ctx.prisma, input.id, ctx.organization.organizationId);
    }
    const user = await ctx.prisma.user.findUniqueOrThrow({
      where: { id: input.id },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        profileImageObjectKey: true,
        role: true,
        accountStatus: true,
      },
    });
    const { profileImageObjectKey, ...profile } = user;
    return { ...profile, imageUrl: await createUserProfileImageDownloadUrl(profileImageObjectKey) };
  }),
  updateProfile: publicProcedure.input(updateUserProfileByIdInputSchema).mutation(async ({ ctx, input }) => {
    const isOwnProfile = input.id === ctx.user.id;
    if (!isOwnProfile) {
      await requirePermission(ctx.prisma, ctx.user.role, "users", "edit");
      await assertUserHasOrganizationMembership(ctx.prisma, input.id, ctx.organization.organizationId);
      if (ctx.user.role !== "administrator") await assertNonAdministratorUser(ctx.prisma, input.id);
    }
    if (input.email !== undefined) {
      const user = await ctx.prisma.user.findUnique({ where: { id: input.id }, select: { email: true } });
      if (!user) throw new TRPCError({ code: "NOT_FOUND", message: "User not found." });
      if (user.email.toLowerCase() !== input.email) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Change your sign-in email from your profile settings." });
      }
    }

    return ctx.prisma.user.update({
      where: { id: input.id },
      data: { name: input.name, phone: input.phone || null },
      select: { id: true, name: true, email: true, phone: true, role: true, accountStatus: true },
    });
  }),
  createProfileImageUploadUrl: publicProcedure
    .input(userProfileImageUploadInputSchema)
    .mutation(async ({ ctx, input }) => {
      if (input.id !== ctx.user.id) {
        requireOrganizationAdministrator(ctx.organization.role);
        await assertUserHasOrganizationMembership(ctx.prisma, input.id, ctx.organization.organizationId);
      }
      await ctx.prisma.user.findUniqueOrThrow({ where: { id: input.id }, select: { id: true } });
      return createUserProfileImageUploadUrl(input.contentType, input.id);
    }),
  completeProfileImageUpload: publicProcedure
    .input(userProfileImageUploadCompleteInputSchema)
    .mutation(async ({ ctx, input }) => {
      if (input.id !== ctx.user.id) {
        requireOrganizationAdministrator(ctx.organization.role);
        await assertUserHasOrganizationMembership(ctx.prisma, input.id, ctx.organization.organizationId);
      }
      const expectedObjectKeyPrefix = `users/${input.id}/profile/images/`;
      if (!input.objectKey.startsWith(expectedObjectKeyPrefix)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "The image must belong to the selected user." });
      }
      await verifyImageUpload(input.objectKey);
      const currentUser = await ctx.prisma.user.findUniqueOrThrow({
        where: { id: input.id },
        select: { profileImageObjectKey: true },
      });
      const user = await ctx.prisma.user.update({
        where: { id: input.id },
        data: { profileImageObjectKey: input.objectKey },
        select: { id: true, profileImageObjectKey: true },
      });
      if (currentUser.profileImageObjectKey && currentUser.profileImageObjectKey !== input.objectKey) {
        await deleteUserProfileImageObject(currentUser.profileImageObjectKey);
      }
      return user;
    }),
  deleteProfileImage: publicProcedure.input(deleteUserInputSchema).mutation(async ({ ctx, input }) => {
    if (input.id !== ctx.user.id) {
      requireOrganizationAdministrator(ctx.organization.role);
      await assertUserHasOrganizationMembership(ctx.prisma, input.id, ctx.organization.organizationId);
    }
    const currentUser = await ctx.prisma.user.findUniqueOrThrow({
      where: { id: input.id },
      select: { profileImageObjectKey: true },
    });
    const clearedProfileImage = await ctx.prisma.user.updateMany({
      where: { id: input.id, profileImageObjectKey: currentUser.profileImageObjectKey },
      data: { profileImageObjectKey: null },
    });
    if (clearedProfileImage.count && currentUser.profileImageObjectKey) {
      await deleteUserProfileImageObject(currentUser.profileImageObjectKey);
    }
    return ctx.prisma.user.findUniqueOrThrow({
      where: { id: input.id },
      select: { id: true, profileImageObjectKey: true },
    });
  }),
  update: permissionProcedure("users", "edit")
    .input(updateUserInputSchema)
    .mutation(async ({ ctx, input }) => {
      await assertUserHasOrganizationMembership(ctx.prisma, input.id, ctx.organization.organizationId);
      if (ctx.user.role !== "administrator") {
        if (input.role === "administrator") {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "Only administrators can assign the administrator role.",
          });
        }
        await assertNonAdministratorUser(ctx.prisma, input.id);
      }
      return ctx.prisma.$transaction(
        async (tx) => {
          const existingUser = await tx.user.findUnique({
            where: { id: input.id },
            select: { email: true },
          });
          if (!existingUser) throw new TRPCError({ code: "NOT_FOUND", message: "User not found." });
          if (input.email !== undefined && existingUser.email.toLowerCase() !== input.email) {
            throw new TRPCError({
              code: "FORBIDDEN",
              message: "Change your sign-in email from your profile settings.",
            });
          }
          if (input.role !== "administrator") await assertActiveAdministratorCanBeRemoved(tx, input.id);
          return tx.user.update({
            where: { id: input.id },
            data: { name: input.name, role: input.role, phone: input.phone || null },
            select: { id: true, name: true, email: true, phone: true, role: true, accountStatus: true },
          });
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    }),
  requestPasswordReset: organizationProcedure.input(deleteUserInputSchema).mutation(async ({ ctx, input }) => {
    requireAdministrator(ctx.user.role);
    await ctx.prisma.$transaction(async (tx) => {
      await lockUserIdentity(tx, input.id);
      await assertUserHasOrganizationMembership(tx, input.id, ctx.organization.organizationId);
      const user = await tx.user.findUnique({
        where: { id: input.id },
        select: { id: true, email: true, accountStatus: true, defaultOrganizationId: true },
      });
      if (user?.accountStatus !== "active") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Password reset links are available for active accounts.",
        });
      }
      if (!user.defaultOrganizationId) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "This account cannot receive an administrator-initiated password reset yet.",
        });
      }
      consumeAdministratorPasswordResetRateLimit(ctx.user.id, user.id);
      await issuePasswordReset(tx, user, user.defaultOrganizationId);
    });

    return { success: true as const };
  }),
  updateAccountStatus: permissionProcedure("users", "archive")
    .input(userAccountStatusInputSchema)
    .mutation(async ({ ctx, input }) => {
      await assertUserHasOrganizationMembership(ctx.prisma, input.id, ctx.organization.organizationId);
      if (ctx.user.role !== "administrator") await assertNonAdministratorUser(ctx.prisma, input.id);
      if (input.accountStatus === "disabled") {
        return ctx.prisma.$transaction(
          async (tx) => {
            await assertActiveAdministratorCanBeRemoved(tx, input.id);
            return tx.user.update({
              where: { id: input.id },
              data: { accountStatus: input.accountStatus },
              select: { id: true, accountStatus: true },
            });
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        );
      }
      const user = await ctx.prisma.user.findUniqueOrThrow({
        where: { id: input.id },
        select: { accountStatus: true },
      });
      if (user.accountStatus === "pending") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Pending accounts must be activated through email verification.",
        });
      }
      return ctx.prisma.user.update({
        where: { id: input.id },
        data: { accountStatus: input.accountStatus },
        select: { id: true, accountStatus: true },
      });
    }),
  delete: permissionProcedure("users", "delete")
    .input(deleteUserInputSchema)
    .mutation(async ({ ctx, input }) => {
      await assertUserHasOrganizationMembership(ctx.prisma, input.id, ctx.organization.organizationId);
      if (ctx.user.role !== "administrator") await assertNonAdministratorUser(ctx.prisma, input.id);
      return ctx.prisma.$transaction(
        async (tx) => {
          await assertActiveAdministratorCanBeRemoved(tx, input.id);
          await transferSoleOrganizationOwnership(tx, input.id, ctx.user.id, ctx.organization.organizationId);
          return tx.user.delete({ where: { id: input.id }, select: { id: true } });
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    }),
});
