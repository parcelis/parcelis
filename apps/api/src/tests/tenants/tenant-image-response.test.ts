import assert from "node:assert/strict";
import test from "node:test";
import { S3Client } from "@aws-sdk/client-s3";
import { Prisma, type PrismaClient } from "@parcelis/db";
import { appRouter } from "../../router/app.router";
import type { Context } from "../../router/context";
import { handleRestRequest } from "../../router/rest-handler";
import { hashApiToken } from "../../modules/api-tokens";

const token = `pcls_api_${"A".repeat(43)}`;
const objectKey = "organizations/3/tenants/42/images/12345678-1234-1234-1234-123456789abc.png";
function fixture(tokenOrganizationId = 3) {
  const tenant = {
    id: 42,
    organizationId: 3,
    imageObjectKey: null as string | null,
    rentAgain: "REVIEW",
    rentAgainReason: "Private assessment",
    rentAgainChangedById: 7,
    rentAgainChangedByName: "Private author",
    rentAgainChangedAt: new Date(),
    email: "private@example.test",
  };
  let writes = 0;
  const prisma = {
    apiToken: {
      findUnique: async ({ where }: { where: { tokenHash: string } }) =>
        where.tokenHash === hashApiToken(token)
          ? {
              id: "image-token",
              name: "Images",
              organizationId: tokenOrganizationId,
              organization: { id: tokenOrganizationId, slug: "image-test" },
              expiresAt: null,
              revokedAt: null,
            }
          : null,
      updateMany: async () => ({ count: 1 }),
    },
    tenant: {
      findFirstOrThrow: async ({ where }: { where: { id: number; organizationId: number } }) => {
        if (where.id !== tenant.id || where.organizationId !== tenant.organizationId) {
          throw new Prisma.PrismaClientKnownRequestError("Tenant not found", {
            code: "P2025",
            clientVersion: Prisma.prismaVersion.client,
          });
        }
        return { imageObjectKey: tenant.imageObjectKey };
      },
      update: async ({ data, select }: { data: { imageObjectKey: string | null }; select: unknown }) => {
        assert.deepEqual(select, { id: true, imageObjectKey: true });
        tenant.imageObjectKey = data.imageObjectKey;
        writes++;
        // Return extra fields deliberately to verify output validation also prevents leakage.
        return { ...tenant };
      },
    },
  };
  return { prisma: prisma as unknown as PrismaClient, writes: () => writes };
}
for (const action of ["completeImageUpload", "deleteImage"] as const) {
  test(`${action} returns only image fields to staff`, async (t) => {
    t.mock.method(S3Client.prototype, "send", async () => ({ ContentLength: 10 }));
    const { prisma } = fixture();
    const caller = appRouter.createCaller({
      prisma,
      session: { user: { id: 7, role: "administrator" } },
      organization: { organizationId: 3 },
    } as unknown as Context);
    const result =
      action === "deleteImage"
        ? await caller.tenants.deleteImage({ id: 42 })
        : await caller.tenants.completeImageUpload({ id: 42, objectKey });
    assert.deepEqual(result, { id: 42, imageObjectKey: action === "deleteImage" ? null : objectKey });
  });
  test(`${action} REST token response excludes assessment and author fields`, async (t) => {
    const send = t.mock.method(S3Client.prototype, "send", async () => ({ ContentLength: 10 }));
    const { prisma, writes } = fixture();
    const response = await handleRestRequest(
      prisma,
      new Request("http://localhost/api/v1/tenants/42/image", {
        method: action === "deleteImage" ? "DELETE" : "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        ...(action === "completeImageUpload" ? { body: JSON.stringify({ objectKey }) } : {}),
      }),
    );
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      data: { id: 42, imageObjectKey: action === "deleteImage" ? null : objectKey },
    });
    assert.equal(writes(), 1);
    assert.equal(send.mock.callCount(), action === "deleteImage" ? 0 : 1);
  });
  test(`${action} REST token cannot change another organization's tenant image`, async () => {
    const { prisma, writes } = fixture(4);
    const response = await handleRestRequest(
      prisma,
      new Request("http://localhost/api/v1/tenants/42/image", {
        method: action === "deleteImage" ? "DELETE" : "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        ...(action === "completeImageUpload"
          ? { body: JSON.stringify({ objectKey: objectKey.replace("organizations/3/", "organizations/4/") }) }
          : {}),
      }),
    );
    assert.equal(response.status, 404);
    assert.equal(writes(), 0);
  });
}
