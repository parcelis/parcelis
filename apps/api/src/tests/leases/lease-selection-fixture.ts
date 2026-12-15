import assert from "node:assert/strict";
import type { Prisma } from "@parcelis/db";

export function withLeaseSelectionQueries<T extends object>(tx: T) {
  const { property, unit, tenant } = tx as {
    property?: { findFirstOrThrow: (input: { where: { organizationId: number; id: number } }) => unknown };
    unit?: { findFirstOrThrow: (input: { where: { propertyId: number; id: number } }) => unknown };
    tenant?: {
      findMany: (input: { where: { organizationId: number; id: { in: number[] } } }) => Promise<{ id: number }[]>;
    };
  };
  return {
    ...tx,
    async $queryRaw(strings: TemplateStringsArray, scopeId: number, ids: number | Prisma.Sql) {
      const sql = strings.join("?");
      if (sql.includes('FROM "Property"') && property && typeof ids === "number") {
        return [await property.findFirstOrThrow({ where: { organizationId: scopeId, id: ids } })];
      }
      if (sql.includes('FROM "Unit"') && unit && typeof ids === "number") {
        return [await unit.findFirstOrThrow({ where: { propertyId: scopeId, id: ids } })];
      }
      if (sql.includes('FROM "Tenant"') && tenant && typeof ids !== "number") {
        const tenantIds = ids.values as number[];
        const rows = await tenant.findMany({ where: { organizationId: scopeId, id: { in: tenantIds } } });
        return rows.filter(({ id }) => tenantIds.includes(id));
      }
      assert.fail(`Unexpected lease eligibility query: ${sql}`);
    },
  };
}
