import { queryTenantPortal } from "./tenant-portal-api";

export function getTenantPortalOverview() {
  return queryTenantPortal((portal) => portal.overview.query());
}

export type TenantPortalOverview = NonNullable<Awaited<ReturnType<typeof getTenantPortalOverview>>>;
export type TenantPortalLease = TenantPortalOverview["leases"][number];
