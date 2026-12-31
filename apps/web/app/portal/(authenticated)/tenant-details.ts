import type { AppRouter } from "@parcelis/api/router";
import { createTRPCProxyClient, httpLink, TRPCClientError } from "@trpc/client";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

export async function getTenantPortalOverview() {
  const cookie = (await headers()).get("cookie");
  if (!cookie) redirect("/portal/login");

  const apiUrl = process.env.API_INTERNAL_URL || process.env.NEXT_PUBLIC_API_URL || "http://localhost:40010";
  const client = createTRPCProxyClient<AppRouter>({
    links: [
      httpLink({
        url: `${apiUrl}/trpc`,
        headers: { cookie },
        fetch: (url, options) => fetch(url, { ...options, cache: "no-store" }),
      }),
    ],
  });
  try {
    return await client.tenantPortal.overview.query();
  } catch (error) {
    if (error instanceof TRPCClientError && error.data?.code === "UNAUTHORIZED") redirect("/portal/login");
    return null;
  }
}

export type TenantPortalLease = NonNullable<Awaited<ReturnType<typeof getTenantPortalOverview>>>["leases"][number];
