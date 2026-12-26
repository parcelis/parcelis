import type { AppRouter } from "@parcelis/api/router";
import { Button } from "@parcelis/ui";
import { createTRPCProxyClient, httpLink, TRPCClientError } from "@trpc/client";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { PortalSignOutButton } from "./sign-out-button";

async function loadOverview() {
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

export default async function PortalDashboardPage() {
  const overview = await loadOverview();

  return (
    <main className="flex-1 transition-[padding] duration-200 lg:pl-[var(--parcelis-sidebar-width)]">
      <header className="parcelis-mobile-nav-header sticky top-0 z-10 flex min-h-16 items-center justify-between gap-3 border-b border-parcelis-border bg-white/90 px-4 backdrop-blur md:px-8">
        <h1 className="text-lg font-semibold text-parcelis-charcoal">Tenant portal</h1>
        <PortalSignOutButton />
      </header>
      <div className="parcelis-page-shell">
        {overview ? (
          <section className="flex flex-col gap-4">
            <h2 className="text-xl font-semibold text-parcelis-charcoal">Welcome, {overview.name}</h2>
            <div className="flex flex-col gap-2">
              <h3 className="font-semibold text-parcelis-charcoal">Linked tenant profiles</h3>
              {overview.profiles.length ? (
                <ul className="flex flex-col divide-y divide-parcelis-border rounded-lg border border-parcelis-border">
                  {overview.profiles.map((profile) => (
                    <li key={profile.id} className="flex flex-col gap-1 p-4 text-sm">
                      <span className="font-medium text-parcelis-charcoal">
                        {profile.firstName} {profile.lastName}
                      </span>
                      <span className="text-parcelis-gray">{profile.organization.name}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-parcelis-gray">You have no linked tenant profiles.</p>
              )}
            </div>
          </section>
        ) : (
          <div className="flex flex-col items-start gap-3">
            <p role="alert" className="text-sm text-destructive">
              Could not load your tenant profiles.
            </p>
            <Button variant="secondary" asChild>
              <a href="/portal">Try again</a>
            </Button>
          </div>
        )}
      </div>
    </main>
  );
}
