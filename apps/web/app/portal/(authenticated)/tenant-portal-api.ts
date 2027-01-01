import type { AppRouter } from "@parcelis/api/router";
import { createTRPCProxyClient, httpLink, TRPCClientError, type TRPCClient } from "@trpc/client";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

export async function queryTenantPortal<Result>(
  query: (portal: TRPCClient<AppRouter>["tenantPortal"]) => Promise<Result>,
) {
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
    return await query(client.tenantPortal);
  } catch (error) {
    if (error instanceof TRPCClientError && error.data?.code === "UNAUTHORIZED") redirect("/portal/login");
    return null;
  }
}
