"use client";

import { useMemo, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { Button, SettingsPanel, SettingsPanelHeader } from "@parcelis/ui";
import { apiClient, createApiClient, queryKeys } from "../../../../../components/api-client";
import { LoadingState } from "../../../../../components/loading-state";
import { SettingsRail } from "../../../../../components/settings-rail";

export function WebhookSettingsLayout({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: (organization: { organizationId: number; slug: string }) => ReactNode;
}) {
  const pathname = usePathname();
  const routeClient = useMemo(() => createApiClient(pathname.match(/^\/o\/([^/]+)/)?.[1]), [pathname]);
  const organizationQuery = useQuery({
    queryKey: [...queryKeys.organizations.active, pathname],
    queryFn: () => routeClient.organizations.active.query(),
  });
  const currentUser = useQuery({ queryKey: queryKeys.auth.me, queryFn: () => apiClient.auth.me.query() });
  const organization = organizationQuery.data;

  return (
    <main className="flex-1">
      <section className="transition-[padding] duration-200 lg:pl-[var(--parcelis-sidebar-width)]">
        <header className="parcelis-mobile-nav-header sticky top-0 z-10 flex min-h-16 items-center border-b border-parcelis-border bg-white/90 px-4 backdrop-blur md:px-8">
          <Button asChild className="min-w-40" variant="secondary">
            <Link href="/">Portfolio</Link>
          </Button>
        </header>
        <div className="parcelis-page-shell">
          <SettingsPanel
            navigation={
              <SettingsRail
                active="webhooks"
                canManageRoles={currentUser.data?.user.role === "administrator"}
                canManageUsers={currentUser.data?.permissions.users.view ?? false}
                canManageInvoicing={currentUser.data?.permissions.invoices.view ?? false}
              />
            }
            header={<SettingsPanelHeader title={title} description={description} />}
          >
            {organizationQuery.isPending ? (
              <LoadingState label="Loading organization…" />
            ) : organizationQuery.isError ? (
              <p className="text-sm text-red-700" role="alert">
                Organization settings could not be loaded.
              </p>
            ) : organization && ["owner", "administrator"].includes(organization.role) ? (
              children({ organizationId: organization.id, slug: organization.slug })
            ) : (
              <p className="text-sm text-parcelis-gray" role="alert">
                Organization owner or administrator access is required.
              </p>
            )}
          </SettingsPanel>
        </div>
      </section>
    </main>
  );
}
