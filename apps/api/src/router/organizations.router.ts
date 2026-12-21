import { syncOrganizationLeaseReminders } from "@parcelis/jobs";
import {
  switchOrganizationInputSchema,
  updateOrganizationInputSchema,
  updateOrganizationLeasingSettingsInputSchema,
  saveOrganizationEmailSettingsInputSchema,
  organizationAvatarUploadCompleteInputSchema,
  organizationAvatarUploadInputSchema,
  deleteOrganizationAvatarInputSchema,
} from "@parcelis/schemas";
import { installationRecordId, Prisma } from "@parcelis/db";
import { TRPCError } from "@trpc/server";
import {
  createPropertyImageDownloadUrl,
  createOrganizationAvatarUploadUrl,
  deletePropertyImageObject,
} from "../modules/object-storage.config";
import { getInstallationMetadata } from "../modules/installation-metadata";
import { requireOrganizationAdministrator } from "../modules/authorization";
import { organizationProcedure, organizationProcedure as publicProcedure, router } from "./trpc";
import { sendSmtpTestEmail } from "@parcelis/email";
import {
  encryptEmailSettingsPassword,
  getOrganizationEmailConfig,
  isEmailSettingsEncryptionConfigured,
} from "../modules/email-settings";
import { verifyImageUpload } from "../modules/image-upload";

const organizationCardSelect = {
  id: true,
  name: true,
  slug: true,
  email: true,
  phone: true,
  addressLine1: true,
  addressLine2: true,
  city: true,
  region: true,
  postalCode: true,
} satisfies Prisma.OrganizationSelect;

export const organizationsRouter = router({
  installationIdentity: organizationProcedure.query(async ({ ctx }) => {
    requireOrganizationAdministrator(ctx.organization.role);

    const installation = await ctx.prisma.installation.findUnique({
      where: { id: installationRecordId },
      select: { installationId: true },
    });
    const { url, version } = getInstallationMetadata();
    return {
      installationId: installation?.installationId ?? null,
      installationUrl: url ?? null,
      releaseVersion: version ?? null,
    };
  }),
  list: publicProcedure.query(async ({ ctx }) => {
    if (ctx.user.role === "administrator") {
      const organizations = await ctx.prisma.organization.findMany({
        select: organizationCardSelect,
        orderBy: { name: "asc" },
      });
      return organizations.map((organization) => ({ organization, role: "administrator" as const }));
    }
    return ctx.prisma.organizationMembership.findMany({
      where: { userId: ctx.user.id },
      select: {
        role: true,
        organization: { select: organizationCardSelect },
      },
      orderBy: { organization: { name: "asc" } },
    });
  }),
  active: organizationProcedure.query(async ({ ctx }) => ({
    id: ctx.organization.organization.id,
    name: ctx.organization.organization.name,
    slug: ctx.organization.organization.slug,
    timeZone: ctx.organization.organization.timeZone,
    allowPartialPayments: ctx.organization.organization.allowPartialPayments,
    rentScheduleMonths: ctx.organization.organization.rentScheduleMonths,
    avatarObjectKey: ctx.organization.organization.avatarObjectKey,
    avatarUrl: await createPropertyImageDownloadUrl(ctx.organization.organization.avatarObjectKey),
    darkAvatarObjectKey: ctx.organization.organization.darkAvatarObjectKey,
    darkAvatarUrl: await createPropertyImageDownloadUrl(ctx.organization.organization.darkAvatarObjectKey),
    address: {
      line1: ctx.organization.organization.addressLine1,
      line2: ctx.organization.organization.addressLine2,
      city: ctx.organization.organization.city,
      region: ctx.organization.organization.region,
      postalCode: ctx.organization.organization.postalCode,
    },
    phone: ctx.organization.organization.phone,
    email: ctx.organization.organization.email,
    leaseStartReminderDays: ctx.organization.organization.leaseStartReminderDays,
    leaseExpirationReminderDays: ctx.organization.organization.leaseExpirationReminderDays,
    role: ctx.organization.role,
  })),
  switch: publicProcedure.input(switchOrganizationInputSchema).mutation(async ({ ctx, input }) => {
    const membership = await ctx.prisma.organizationMembership.findUnique({
      where: { userId_organizationId: { userId: ctx.user.id, organizationId: input.organizationId } },
      select: { organizationId: true },
    });
    if (!membership && ctx.user.role !== "administrator")
      throw new TRPCError({ code: "FORBIDDEN", message: "Organization access is required." });
    if (!membership) {
      const organization = await ctx.prisma.organization.findUnique({
        where: { id: input.organizationId },
        select: { id: true },
      });
      if (!organization) throw new TRPCError({ code: "NOT_FOUND", message: "Organization not found." });
    }
    const organizationId = membership?.organizationId ?? input.organizationId;
    return { organizationId };
  }),
  update: organizationProcedure.input(updateOrganizationInputSchema).mutation(async ({ ctx, input }) => {
    requireOrganizationAdministrator(ctx.organization.role);
    try {
      const organization = await (typeof ctx.prisma.$transaction === "function"
        ? ctx.prisma.$transaction(async (tx) => {
            const updated = await tx.organization.update({
              where: { id: ctx.organization.organizationId },
              data: {
                name: input.name,
                slug: input.slug,
                addressLine1: input.address?.line1 || null,
                addressLine2: input.address?.line2 || null,
                city: input.address?.city || null,
                region: input.address?.region || null,
                postalCode: input.address?.postalCode || null,
                phone: input.phone?.trim() || null,
                ...(input.email !== undefined ? { email: input.email } : {}),
                ...(input.timeZone ? { timeZone: input.timeZone } : {}),
              },
              select: {
                id: true,
                name: true,
                slug: true,
                addressLine1: true,
                addressLine2: true,
                city: true,
                region: true,
                postalCode: true,
                phone: true,
                email: true,
                timeZone: true,
                leaseStartReminderDays: true,
                leaseExpirationReminderDays: true,
              },
            });
            if (input.timeZone !== undefined) {
              await syncOrganizationLeaseReminders(tx, ctx.organization.organizationId);
            }
            return updated;
          })
        : (async (tx) => {
            const updated = await tx.organization.update({
              where: { id: ctx.organization.organizationId },
              data: {
                name: input.name,
                slug: input.slug,
                addressLine1: input.address?.line1 || null,
                addressLine2: input.address?.line2 || null,
                city: input.address?.city || null,
                region: input.address?.region || null,
                postalCode: input.address?.postalCode || null,
                phone: input.phone?.trim() || null,
                ...(input.email !== undefined ? { email: input.email } : {}),
                ...(input.timeZone ? { timeZone: input.timeZone } : {}),
              },
              select: {
                id: true,
                name: true,
                slug: true,
                addressLine1: true,
                addressLine2: true,
                city: true,
                region: true,
                postalCode: true,
                phone: true,
                email: true,
                timeZone: true,
                leaseStartReminderDays: true,
                leaseExpirationReminderDays: true,
              },
            });
            return updated;
          })(ctx.prisma as unknown as Prisma.TransactionClient));
      return {
        ...organization,
        address: {
          line1: organization.addressLine1,
          line2: organization.addressLine2,
          city: organization.city,
          region: organization.region,
          postalCode: organization.postalCode,
        },
      };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new TRPCError({ code: "CONFLICT", message: "An organization already uses this slug." });
      }
      throw error;
    }
  }),
  updateLeasingSettings: organizationProcedure
    .input(updateOrganizationLeasingSettingsInputSchema)
    .mutation(async ({ ctx, input }) => {
      requireOrganizationAdministrator(ctx.organization.role);
      const save = async (tx: Prisma.TransactionClient) => {
        const updated = await tx.organization.update({
          where: { id: ctx.organization.organizationId },
          data: {
            ...(input.allowPartialPayments !== undefined ? { allowPartialPayments: input.allowPartialPayments } : {}),
            ...(input.rentScheduleMonths !== undefined ? { rentScheduleMonths: input.rentScheduleMonths } : {}),
            ...(input.leaseStartReminderDays !== undefined
              ? { leaseStartReminderDays: input.leaseStartReminderDays }
              : {}),
            ...(input.leaseExpirationReminderDays !== undefined
              ? { leaseExpirationReminderDays: input.leaseExpirationReminderDays }
              : {}),
          },
          select: {
            allowPartialPayments: true,
            rentScheduleMonths: true,
            leaseStartReminderDays: true,
            leaseExpirationReminderDays: true,
          },
        });
        if (input.leaseStartReminderDays !== undefined || input.leaseExpirationReminderDays !== undefined) {
          await syncOrganizationLeaseReminders(tx, ctx.organization.organizationId);
        }
        return updated;
      };
      return input.leaseStartReminderDays !== undefined || input.leaseExpirationReminderDays !== undefined
        ? ctx.prisma.$transaction(save)
        : save(ctx.prisma);
    }),
  emailSettings: organizationProcedure.query(async ({ ctx }) => {
    requireOrganizationAdministrator(ctx.organization.role);
    const settings = await ctx.prisma.organizationEmailSettings.findUnique({
      where: { organizationId: ctx.organization.organizationId },
      select: {
        host: true,
        securityType: true,
        port: true,
        fromName: true,
        fromEmail: true,
        requireSignIn: true,
        username: true,
        passwordCipher: true,
      },
    });

    if (!settings) return null;
    const { passwordCipher: _passwordCipher, ...safeSettings } = settings;
    return { ...safeSettings, hasPassword: Boolean(_passwordCipher) };
  }),
  emailSettingsEncryptionStatus: organizationProcedure.query(({ ctx }) => {
    requireOrganizationAdministrator(ctx.organization.role);
    return { configured: isEmailSettingsEncryptionConfigured() };
  }),
  saveEmailSettings: organizationProcedure
    .input(saveOrganizationEmailSettingsInputSchema)
    .mutation(async ({ ctx, input }) => {
      requireOrganizationAdministrator(ctx.organization.role);
      const existing = await ctx.prisma.organizationEmailSettings.findUnique({
        where: { organizationId: ctx.organization.organizationId },
        select: { passwordCipher: true },
      });
      if (input.requireSignIn && !input.password && !existing?.passwordCipher) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Password is required when sign in is enabled." });
      }

      const settings = await ctx.prisma.organizationEmailSettings.upsert({
        where: { organizationId: ctx.organization.organizationId },
        create: {
          organizationId: ctx.organization.organizationId,
          host: input.host,
          securityType: input.securityType,
          port: input.port,
          fromName: input.fromName?.trim() || null,
          fromEmail: input.fromEmail,
          requireSignIn: input.requireSignIn,
          username: input.requireSignIn ? input.username : null,
          passwordCipher: input.requireSignIn && input.password ? encryptEmailSettingsPassword(input.password) : null,
        },
        update: {
          host: input.host,
          securityType: input.securityType,
          port: input.port,
          fromName: input.fromName?.trim() || null,
          fromEmail: input.fromEmail,
          requireSignIn: input.requireSignIn,
          username: input.requireSignIn ? input.username : null,
          ...(!input.requireSignIn
            ? { passwordCipher: null }
            : input.password
              ? { passwordCipher: encryptEmailSettingsPassword(input.password) }
              : {}),
        },
        select: {
          host: true,
          securityType: true,
          port: true,
          fromName: true,
          fromEmail: true,
          requireSignIn: true,
          username: true,
          passwordCipher: true,
        },
      });
      const { passwordCipher: _passwordCipher, ...safeSettings } = settings;
      return { ...safeSettings, hasPassword: Boolean(_passwordCipher) };
    }),
  deleteEmailSettings: organizationProcedure.mutation(async ({ ctx }) => {
    requireOrganizationAdministrator(ctx.organization.role);
    await ctx.prisma.organizationEmailSettings.deleteMany({
      where: { organizationId: ctx.organization.organizationId },
    });
    return { success: true };
  }),
  // Send a test email to verify the organization's SMTP settings
  sendTestEmail: organizationProcedure.mutation(async ({ ctx }) => {
    requireOrganizationAdministrator(ctx.organization.role);
    let emailConfig;
    try {
      emailConfig = await getOrganizationEmailConfig(ctx.prisma, ctx.organization.organizationId);
    } catch (error) {
      console.error("Failed to load SMTP settings for test email.", {
        error,
        organizationId: ctx.organization.organizationId,
      });
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: error instanceof Error ? error.message : "Unable to load SMTP settings.",
      });
    }
    if (!emailConfig) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "Save SMTP settings before sending a test email." });
    }

    try {
      await sendSmtpTestEmail({
        emailConfig,
        to: ctx.user.email,
      });
    } catch (error) {
      console.error("Failed to send SMTP test email.", { error, organizationId: ctx.organization.organizationId });
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: error instanceof Error ? error.message : "Unable to send a test email.",
      });
    }

    return { recipient: ctx.user.email };
  }),
  createAvatarUploadUrl: organizationProcedure.input(organizationAvatarUploadInputSchema).mutation(({ ctx, input }) => {
    requireOrganizationAdministrator(ctx.organization.role);
    return createOrganizationAvatarUploadUrl(input.contentType, ctx.organization.organizationId, input.variant);
  }),
  completeAvatarUpload: organizationProcedure
    .input(organizationAvatarUploadCompleteInputSchema)
    .mutation(async ({ ctx, input }) => {
      requireOrganizationAdministrator(ctx.organization.role);
      const objectKeyPrefix = `organizations/${ctx.organization.organizationId}/avatar/${input.variant}/`;
      if (!input.objectKey.startsWith(objectKeyPrefix)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Invalid organization avatar object key." });
      }
      await verifyImageUpload(input.objectKey);
      const currentOrganization = await ctx.prisma.organization.findUniqueOrThrow({
        where: { id: ctx.organization.organizationId },
        select: { avatarObjectKey: true, darkAvatarObjectKey: true },
      });
      const avatarField = input.variant === "dark" ? "darkAvatarObjectKey" : "avatarObjectKey";
      const previousObjectKey = currentOrganization[avatarField];
      const organization = await ctx.prisma.organization.update({
        where: { id: ctx.organization.organizationId },
        data: { [avatarField]: input.objectKey },
        select: { id: true, avatarObjectKey: true, darkAvatarObjectKey: true },
      });
      if (previousObjectKey && previousObjectKey !== input.objectKey) {
        await deletePropertyImageObject(previousObjectKey);
      }
      return organization;
    }),
  deleteAvatar: organizationProcedure.input(deleteOrganizationAvatarInputSchema).mutation(async ({ ctx, input }) => {
    requireOrganizationAdministrator(ctx.organization.role);
    const currentOrganization = await ctx.prisma.organization.findUniqueOrThrow({
      where: { id: ctx.organization.organizationId },
      select: { avatarObjectKey: true, darkAvatarObjectKey: true },
    });
    const avatarField = input.variant === "dark" ? "darkAvatarObjectKey" : "avatarObjectKey";
    const objectKey = currentOrganization[avatarField];
    const organization = await ctx.prisma.organization.update({
      where: { id: ctx.organization.organizationId },
      data: { [avatarField]: null },
      select: { id: true, avatarObjectKey: true, darkAvatarObjectKey: true },
    });
    if (objectKey) await deletePropertyImageObject(objectKey);
    return organization;
  }),
});
