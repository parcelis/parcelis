import assert from "node:assert/strict";
import test from "node:test";
import { Prisma } from "@parcelis/db";
import { appRouter } from "../../router/app.router";
import type { Context } from "../../router/context";

function duplicateLabelError() {
  return new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
    code: "P2002",
    clientVersion: Prisma.prismaVersion.client,
  });
}

function createCaller(prisma: unknown) {
  return appRouter.createCaller({
    prisma,
    session: { userId: 1, user: { id: 1, name: "Manager", role: "property_manager" } },
    organization: { organizationId: 7 },
  } as unknown as Context);
}

test("tags.create maps duplicate labels to conflict", async () => {
  const caller = createCaller({
    tag: {
      create: async () => {
        throw duplicateLabelError();
      },
    },
  });
  await assert.rejects(caller.tags.create({ label: "Priority" }), { code: "CONFLICT" });
});

test("amenities.update maps duplicate labels to conflict", async () => {
  const caller = createCaller({
    amenityType: {
      findFirstOrThrow: async () => ({ id: 3 }),
      update: async () => {
        throw duplicateLabelError();
      },
    },
  });
  await assert.rejects(caller.amenities.update({ id: 3, label: "Parking", sortOrder: 0 }), {
    code: "CONFLICT",
  });
});
