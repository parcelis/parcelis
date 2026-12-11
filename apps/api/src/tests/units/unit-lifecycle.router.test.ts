import assert from "node:assert/strict";
import test from "node:test";
import { appRouter } from "../../router/app.router";
import type { Context } from "../../router/context";

for (const action of ["archive", "reactivate"] as const) {
  test(`${action} requires units.archive permission before accessing a unit`, async () => {
    let databaseAccessed = false;
    const caller = appRouter.createCaller({
      prisma: {
        rolePermission: { findUnique: async () => ({ canView: true, canArchive: false }) },
        $transaction: async () => {
          databaseAccessed = true;
        },
      },
      session: { user: { id: 1, role: "property_manager" } },
      organization: { organizationId: 7 },
    } as unknown as Context);
    await assert.rejects(caller.units[action]({ id: 2 }), { code: "FORBIDDEN" });
    assert.equal(databaseAccessed, false);
  });
}
