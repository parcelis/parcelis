import assert from "node:assert/strict";
import test from "node:test";
import { appRouter } from "../../router/app.router";
import type { Context } from "../../router/context";

test("only organization owners and administrators can change their organization's partial payment setting", async () => {
  const settings = new Map([
    [7, true],
    [8, true],
  ]);
  const prisma = {
    organization: {
      update: async ({ where, data }: { where: { id: number }; data: { allowPartialPayments: boolean } }) => {
        settings.set(where.id, data.allowPartialPayments);
        return data;
      },
    },
  };
  const caller = (role: string) =>
    appRouter.createCaller({
      prisma,
      session: { user: { id: 11, role: "property_manager" } },
      organization: { organizationId: 7, role },
    } as unknown as Context);
  const disabled = { allowPartialPayments: false };

  await assert.rejects(caller("member").organizations.updateLeasingSettings(disabled), { code: "FORBIDDEN" });
  assert.equal(settings.get(7), true);
  const crossOrganizationInput = { ...disabled, organizationId: 8 };
  await assert.rejects(caller("owner").organizations.updateLeasingSettings(crossOrganizationInput), {
    code: "BAD_REQUEST",
  });
  assert.deepEqual(await caller("owner").organizations.updateLeasingSettings(disabled), disabled);
  assert.equal(settings.get(7), false);
  assert.equal(settings.get(8), true);
  await caller("administrator").organizations.updateLeasingSettings({ allowPartialPayments: true });
  assert.equal(settings.get(7), true);
});
