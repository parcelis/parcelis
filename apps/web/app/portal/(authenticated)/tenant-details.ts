import { queryTenantPortal } from "./tenant-portal-api";

export function getTenantPortalOverview() {
  return queryTenantPortal((portal) => portal.overview.query());
}

export type TenantPortalLease = NonNullable<Awaited<ReturnType<typeof getTenantPortalOverview>>>["leases"][number];
