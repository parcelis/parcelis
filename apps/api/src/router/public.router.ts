import {
  createPropertyInputSchema,
  createTagInputSchema,
  createUnitInputSchema,
  leaseStatusSchema,
  propertyByIdInputSchema,
  propertyImageUploadCompleteInputSchema,
  propertyImageUploadInputSchema,
  tenantByIdInputSchema,
  tenantImageUploadCompleteInputSchema,
  tenantImageResultSchema,
  tenantImageUploadInputSchema,
  propertyNotesInputSchema,
  propertyStatusInputSchema,
  propertyUnitMetricsSchema,
  listUnitsInputSchema,
  updateAmenityInputSchema,
  updatePropertyInputSchema,
  unitByIdInputSchema,
  updateUnitInputSchema,
} from "@parcelis/schemas";
import { z } from "zod";
import { appRouter } from "./app.router";
import { getApiHealth } from "../modules/health";
import { publicProcedure, router } from "./trpc";

const objectSchema = z.object({}).passthrough();
const dataObjectSchema = z.object({ data: objectSchema });
const tenantImageResponseSchema = z.object({ data: tenantImageResultSchema });
const dataListSchema = z.object({ data: z.array(objectSchema) });
const propertyListResponseSchema = z.object({ data: z.array(propertyUnitMetricsSchema.passthrough()) });
const propertyByIdResponseSchema = z.object({
  data: propertyUnitMetricsSchema
    .extend({
      unitStatuses: z
        .array(z.union([z.literal("vacant"), leaseStatusSchema]))
        .describe("Unit status values available for filtering."),
    })
    .passthrough()
    .nullable(),
});

export const publicRouter = router({
  health: publicProcedure
    .meta({ openapi: { protect: false, method: "GET", path: "/health", tags: ["System"] } })
    .output(dataObjectSchema)
    .query(getApiHealth),
  properties: router({
    list: publicProcedure
      .meta({
        openapi: { protect: true, method: "GET", path: "/properties", tags: ["Properties"] },
      })
      .output(propertyListResponseSchema)
      .query(async ({ ctx }) => ({
        data: await appRouter.createCaller(ctx).properties.list(),
      })),
    byId: publicProcedure
      .meta({
        openapi: { protect: true, method: "GET", path: "/properties/{id}", tags: ["Properties"] },
      })
      .input(propertyByIdInputSchema)
      .output(propertyByIdResponseSchema)
      .query(async ({ ctx, input }) => ({
        data: await appRouter.createCaller(ctx).properties.byId(input),
      })),
    create: publicProcedure
      .meta({
        openapi: { protect: true, method: "POST", path: "/properties", tags: ["Properties"] },
      })
      .input(createPropertyInputSchema)
      .output(dataObjectSchema)
      .mutation(async ({ ctx, input }) => ({
        data: await appRouter.createCaller(ctx).properties.create(input),
      })),
    update: publicProcedure
      .meta({
        openapi: { protect: true, method: "PUT", path: "/properties/{id}", tags: ["Properties"] },
      })
      .input(updatePropertyInputSchema)
      .output(dataObjectSchema)
      .mutation(async ({ ctx, input }) => ({
        data: await appRouter.createCaller(ctx).properties.update(input),
      })),
    createImageUploadUrl: publicProcedure
      .meta({
        openapi: { protect: true, method: "POST", path: "/properties/{id}/image-upload-url", tags: ["Properties"] },
      })
      .input(propertyImageUploadInputSchema)
      .output(dataObjectSchema)
      .mutation(async ({ ctx, input }) => ({
        data: await appRouter.createCaller(ctx).properties.createImageUploadUrl(input),
      })),
    completeImageUpload: publicProcedure
      .meta({
        openapi: { protect: true, method: "POST", path: "/properties/{id}/image", tags: ["Properties"] },
      })
      .input(propertyImageUploadCompleteInputSchema)
      .output(dataObjectSchema)
      .mutation(async ({ ctx, input }) => ({
        data: await appRouter.createCaller(ctx).properties.completeImageUpload(input),
      })),
    deleteImage: publicProcedure
      .meta({
        openapi: { protect: true, method: "DELETE", path: "/properties/{id}/image", tags: ["Properties"] },
      })
      .input(propertyByIdInputSchema)
      .output(dataObjectSchema)
      .mutation(async ({ ctx, input }) => ({
        data: await appRouter.createCaller(ctx).properties.deleteImage(input),
      })),
    archive: publicProcedure
      .meta({
        openapi: {
          protect: true,
          method: "PATCH",
          path: "/properties/{id}/archive",
          tags: ["Properties"],
          description:
            "Archives the property and blocks new lease assignments to its units. Existing leases and outstanding invoices remain in effect.",
        },
      })
      .input(propertyByIdInputSchema)
      .output(dataObjectSchema)
      .mutation(async ({ ctx, input }) => ({
        data: await appRouter.createCaller(ctx).properties.archive(input),
      })),
    inactivate: publicProcedure
      .meta({
        openapi: {
          protect: true,
          method: "POST",
          path: "/properties/{id}/inactive",
          tags: ["Properties"],
          description:
            "Archives the property and blocks new lease assignments to its units. Existing leases and outstanding invoices remain in effect.",
        },
      })
      .input(propertyStatusInputSchema)
      .output(dataObjectSchema)
      .mutation(async ({ ctx, input }) => ({
        data: await appRouter.createCaller(ctx).properties.inactivate(input),
      })),
    reactivate: publicProcedure
      .meta({
        openapi: {
          protect: true,
          method: "POST",
          path: "/properties/{id}/reactivate",
          tags: ["Properties"],
          description:
            "Restores the property to active status. Its unarchived units become eligible for new leases, subject to normal lease checks.",
        },
      })
      .input(propertyStatusInputSchema)
      .output(dataObjectSchema)
      .mutation(async ({ ctx, input }) => ({
        data: await appRouter.createCaller(ctx).properties.reactivate(input),
      })),
    delete: publicProcedure
      .meta({
        openapi: { protect: true, method: "DELETE", path: "/properties/{id}", tags: ["Properties"] },
      })
      .input(propertyByIdInputSchema)
      .output(dataObjectSchema)
      .mutation(async ({ ctx, input }) => ({
        data: await appRouter.createCaller(ctx).properties.delete(input),
      })),
    updateNotes: publicProcedure
      .meta({
        openapi: { protect: true, method: "PATCH", path: "/properties/{id}/notes", tags: ["Properties"] },
      })
      .input(propertyNotesInputSchema)
      .output(dataObjectSchema)
      .mutation(async ({ ctx, input }) => ({
        data: await appRouter.createCaller(ctx).properties.updateNotes(input),
      })),
  }),
  tenants: router({
    createImageUploadUrl: publicProcedure
      .meta({
        openapi: { protect: true, method: "POST", path: "/tenants/{id}/image-upload-url", tags: ["Tenants"] },
      })
      .input(tenantImageUploadInputSchema)
      .output(dataObjectSchema)
      .mutation(async ({ ctx, input }) => ({
        data: await appRouter.createCaller(ctx).tenants.createImageUploadUrl(input),
      })),
    completeImageUpload: publicProcedure
      .meta({
        openapi: { protect: true, method: "POST", path: "/tenants/{id}/image", tags: ["Tenants"] },
      })
      .input(tenantImageUploadCompleteInputSchema)
      .output(tenantImageResponseSchema)
      .mutation(async ({ ctx, input }) => ({
        data: await appRouter.createCaller(ctx).tenants.completeImageUpload(input),
      })),
    deleteImage: publicProcedure
      .meta({
        openapi: { protect: true, method: "DELETE", path: "/tenants/{id}/image", tags: ["Tenants"] },
      })
      .input(tenantByIdInputSchema)
      .output(tenantImageResponseSchema)
      .mutation(async ({ ctx, input }) => ({
        data: await appRouter.createCaller(ctx).tenants.deleteImage(input),
      })),
  }),
  tags: router({
    list: publicProcedure
      .meta({ openapi: { protect: true, method: "GET", path: "/tags", tags: ["Tags"] } })
      .output(dataListSchema)
      .query(async ({ ctx }) => ({
        data: await appRouter.createCaller(ctx).tags.list(),
      })),
    create: publicProcedure
      .meta({ openapi: { protect: true, method: "POST", path: "/tags", tags: ["Tags"] } })
      .input(createTagInputSchema)
      .output(dataObjectSchema)
      .mutation(async ({ ctx, input }) => ({
        data: await appRouter.createCaller(ctx).tags.create(input),
      })),
  }),
  unitOptions: router({
    list: publicProcedure
      .meta({
        openapi: { protect: true, method: "GET", path: "/unit-options", tags: ["Unit options"] },
      })
      .output(dataObjectSchema)
      .query(async ({ ctx }) => ({
        data: await appRouter.createCaller(ctx).unitOptions.list(),
      })),
  }),
  amenities: router({
    list: publicProcedure
      .meta({
        openapi: { protect: true, method: "GET", path: "/amenities", tags: ["Amenities"] },
      })
      .output(dataListSchema)
      .query(async ({ ctx }) => ({
        data: await appRouter.createCaller(ctx).amenities.list(),
      })),
    update: publicProcedure
      .meta({
        openapi: { protect: true, method: "PUT", path: "/amenities/{id}", tags: ["Amenities"] },
      })
      .input(updateAmenityInputSchema)
      .output(dataObjectSchema)
      .mutation(async ({ ctx, input }) => ({
        data: await appRouter.createCaller(ctx).amenities.update(input),
      })),
  }),
  units: router({
    list: publicProcedure
      .meta({ openapi: { protect: true, method: "GET", path: "/units", tags: ["Units"] } })
      .input(listUnitsInputSchema)
      .output(dataListSchema)
      .query(async ({ ctx, input }) => ({
        data: await appRouter.createCaller(ctx).units.list(input),
      })),
    byId: publicProcedure
      .meta({
        openapi: { protect: true, method: "GET", path: "/units/{id}", tags: ["Units"] },
      })
      .input(unitByIdInputSchema)
      .output(z.object({ data: objectSchema.nullable() }))
      .query(async ({ ctx, input }) => ({
        data: await appRouter.createCaller(ctx).units.byId(input),
      })),
    create: publicProcedure
      .meta({ openapi: { protect: true, method: "POST", path: "/units", tags: ["Units"] } })
      .input(createUnitInputSchema)
      .output(dataObjectSchema)
      .mutation(async ({ ctx, input }) => ({
        data: await appRouter.createCaller(ctx).units.create(input),
      })),
    update: publicProcedure
      .meta({
        openapi: { protect: true, method: "PATCH", path: "/units/{id}", tags: ["Units"] },
      })
      .input(updateUnitInputSchema)
      .output(dataObjectSchema)
      .mutation(async ({ ctx, input }) => ({
        data: await appRouter.createCaller(ctx).units.update(input),
      })),
    archive: publicProcedure
      .meta({
        openapi: {
          protect: true,
          method: "POST",
          path: "/units/{id}/archive",
          tags: ["Units"],
          description:
            "Archives the unit and blocks new lease assignments. Existing leases and outstanding invoices remain in effect.",
        },
      })
      .input(unitByIdInputSchema)
      .output(dataObjectSchema)
      .mutation(async ({ ctx, input }) => ({ data: await appRouter.createCaller(ctx).units.archive(input) })),
    reactivate: publicProcedure
      .meta({
        openapi: {
          protect: true,
          method: "POST",
          path: "/units/{id}/reactivate",
          tags: ["Units"],
          description:
            "Restores eligibility for new leases when the property's status and normal lease checks allow it.",
        },
      })
      .input(unitByIdInputSchema)
      .output(dataObjectSchema)
      .mutation(async ({ ctx, input }) => ({ data: await appRouter.createCaller(ctx).units.reactivate(input) })),
    delete: publicProcedure
      .meta({
        openapi: { protect: true, method: "DELETE", path: "/units/{id}", tags: ["Units"] },
      })
      .input(unitByIdInputSchema)
      .output(dataObjectSchema)
      .mutation(async ({ ctx, input }) => ({
        data: await appRouter.createCaller(ctx).units.delete(input),
      })),
  }),
});
