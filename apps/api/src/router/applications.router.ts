import {
  applicationByIdInputSchema,
  createApplicationInputSchema,
  setApplicationStatusInputSchema,
  updateApplicationInputSchema,
} from "@parcelis/schemas";
import { TRPCError } from "@trpc/server";
import { router } from "./trpc";
import { permissionProcedure } from "./procedures";

function getApplicantData(applicant: {
  firstName: string;
  lastName: string;
  email: string;
  phone?: string | null;
  dateOfBirth?: Date | null;
  employment?: string | null;
  address?: { line1: string; line2?: string | null; city: string; region: string; postalCode: string };
}) {
  return {
    firstName: applicant.firstName,
    lastName: applicant.lastName,
    email: applicant.email,
    phone: applicant.phone ?? null,
    dateOfBirth: applicant.dateOfBirth ?? null,
    employment: applicant.employment ?? null,
    addressLine1: applicant.address?.line1 ?? null,
    addressLine2: applicant.address?.line2 ?? null,
    city: applicant.address?.city ?? null,
    region: applicant.address?.region ?? null,
    postalCode: applicant.address?.postalCode ?? null,
  };
}

export const applicationsRouter = router({
  list: permissionProcedure("applications", "view").query(({ ctx }) =>
    ctx.prisma.application.findMany({
      where: { organizationId: ctx.organization.organizationId, archivedAt: null },
      orderBy: [{ submittedOn: "desc" }, { id: "desc" }],
      include: {
        property: { select: { id: true, name: true } },
        applicant: true,
        status: { select: { id: true, label: true } },
      },
    }),
  ),
  byId: permissionProcedure("applications", "view")
    .input(applicationByIdInputSchema)
    .query(({ ctx, input }) =>
      ctx.prisma.application.findFirst({
        where: { id: input.id, organizationId: ctx.organization.organizationId },
        include: {
          property: { select: { id: true, name: true, city: true, region: true } },
          applicant: true,
          status: { select: { id: true, label: true } },
        },
      }),
    ),
  create: permissionProcedure("applications", "create")
    .input(createApplicationInputSchema)
    .mutation(async ({ ctx, input }) => {
      const [property, status] = await Promise.all([
        ctx.prisma.property.findFirst({
          where: { id: input.propertyId, organizationId: ctx.organization.organizationId },
          select: { id: true },
        }),
        ctx.prisma.applicationStatus.findFirst({
          where: { id: input.statusId, organizationId: ctx.organization.organizationId, isActive: true },
          select: { id: true },
        }),
      ]);
      if (!property) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Selected property must belong to the active organization.",
        });
      }
      if (!status) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Selected status must belong to the active organization.",
        });
      }

      return ctx.prisma.$transaction(async (tx) => {
        const applicant = await tx.applicant.create({
          data: { organizationId: ctx.organization.organizationId, ...getApplicantData(input.applicant) },
        });

        return tx.application.create({
          data: {
            organizationId: ctx.organization.organizationId,
            propertyId: input.propertyId,
            statusId: input.statusId,
            annualIncomeCents: input.annualIncomeCents,
            requestedMoveInDate: input.requestedMoveInDate,
            applicantId: applicant.id,
          },
        });
      });
    }),
  update: permissionProcedure("applications", "edit")
    .input(updateApplicationInputSchema)
    .mutation(async ({ ctx, input }) => {
      const application = await ctx.prisma.application.findFirstOrThrow({
        where: { id: input.id, organizationId: ctx.organization.organizationId },
        select: { applicantId: true, statusId: true },
      });
      const [property, status] = await Promise.all([
        ctx.prisma.property.findFirst({
          where: { id: input.propertyId, organizationId: ctx.organization.organizationId },
          select: { id: true },
        }),
        ctx.prisma.applicationStatus.findFirst({
          where: {
            id: input.statusId,
            organizationId: ctx.organization.organizationId,
            OR: [{ isActive: true }, { id: application.statusId }],
          },
          select: { id: true },
        }),
      ]);
      if (!property) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Selected property must belong to the active organization.",
        });
      }
      if (!status) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Selected status must belong to the active organization.",
        });
      }

      const applicantData = getApplicantData(input.applicant);
      return ctx.prisma.$transaction(async (tx) => {
        const applicantUsageCount = await tx.application.count({
          where: { organizationId: ctx.organization.organizationId, applicantId: application.applicantId },
        });
        const applicant =
          applicantUsageCount > 1
            ? await tx.applicant.create({
                data: { organizationId: ctx.organization.organizationId, ...applicantData },
              })
            : await tx.applicant.update({ where: { id: application.applicantId }, data: applicantData });
        return tx.application.update({
          where: { id: input.id },
          data: {
            propertyId: input.propertyId,
            statusId: input.statusId,
            annualIncomeCents: input.annualIncomeCents,
            requestedMoveInDate: input.requestedMoveInDate,
            applicantId: applicant.id,
          },
        });
      });
    }),
  updateStatus: permissionProcedure("applications", "edit")
    .input(setApplicationStatusInputSchema)
    .mutation(async ({ ctx, input }) => {
      const application = await ctx.prisma.application.findFirstOrThrow({
        where: { id: input.id, organizationId: ctx.organization.organizationId },
        select: { id: true, statusId: true },
      });
      const status = await ctx.prisma.applicationStatus.findFirst({
        where: {
          id: input.statusId,
          organizationId: ctx.organization.organizationId,
          OR: [{ isActive: true }, { id: application.statusId }],
        },
        select: { id: true },
      });
      if (!status) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Selected status must belong to the active organization.",
        });
      }
      return ctx.prisma.application.update({ where: { id: input.id }, data: { statusId: input.statusId } });
    }),
  archive: permissionProcedure("applications", "archive")
    .input(applicationByIdInputSchema)
    .mutation(async ({ ctx, input }) => {
      await ctx.prisma.application.findFirstOrThrow({
        where: { id: input.id, organizationId: ctx.organization.organizationId, archivedAt: null },
        select: { id: true },
      });
      return ctx.prisma.application.update({ where: { id: input.id }, data: { archivedAt: new Date() } });
    }),
  reactivate: permissionProcedure("applications", "archive")
    .input(applicationByIdInputSchema)
    .mutation(async ({ ctx, input }) => {
      await ctx.prisma.application.findFirstOrThrow({
        where: { id: input.id, organizationId: ctx.organization.organizationId },
        select: { id: true },
      });
      return ctx.prisma.application.update({ where: { id: input.id }, data: { archivedAt: null } });
    }),
  delete: permissionProcedure("applications", "delete")
    .input(applicationByIdInputSchema)
    .mutation(async ({ ctx, input }) => {
      await ctx.prisma.$transaction(async (tx) => {
        const application = await tx.application.findFirstOrThrow({
          where: { id: input.id, organizationId: ctx.organization.organizationId },
          select: { applicantId: true },
        });
        await tx.application.delete({ where: { id: input.id } });
        await tx.applicant.deleteMany({
          where: {
            id: application.applicantId,
            organizationId: ctx.organization.organizationId,
            applications: { none: {} },
          },
        });
      });
    }),
});
