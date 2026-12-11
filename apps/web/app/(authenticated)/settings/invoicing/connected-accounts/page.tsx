"use client";

import { Button, SettingsPanel, SettingsPanelHeader } from "@parcelis/ui";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { apiClient, queryKeys } from "../../../../../components/api-client";
import { LoadingState } from "../../../../../components/loading-state";
import { PayPalSettings } from "../../../../../components/paypal-settings";
import { SettingsRail } from "../../../../../components/settings-rail";

export default function ConnectedAccountsPage() {
  const pathname = usePathname();
  const currentUserQuery = useQuery({
    queryKey: queryKeys.auth.me,
    queryFn: () => apiClient.auth.me.query(),
  });
  const organizationQuery = useQuery({
    queryKey: [...queryKeys.organizations.active, pathname],
    queryFn: () => apiClient.organizations.active.query(),
  });
  const organization = organizationQuery.data;

  return (
    <main className="flex-1">
      <section className="transition-[padding] duration-200 lg:pl-[var(--parcelis-sidebar-width)]">
        <header className="parcelis-mobile-nav-header sticky top-0 z-10 flex min-h-16 items-center justify-between border-b border-parcelis-border bg-white/90 px-4 backdrop-blur md:px-8">
          <Button asChild className="min-w-40" variant="secondary">
            <Link href="/">Portfolio</Link>
          </Button>
        </header>
        <div className="parcelis-page-shell">
          <SettingsPanel
            navigation={
              <SettingsRail
                active="connected-accounts"
                canManageInvoicing={currentUserQuery.data?.permissions.invoices.view ?? false}
                canManageRoles={currentUserQuery.data?.user.role === "administrator"}
                canManageUsers={currentUserQuery.data?.permissions.users.view ?? false}
              />
            }
            header={
              <SettingsPanelHeader
                title="Connected Accounts"
                description="Manage accounts that receive invoice payments."
              />
            }
          >
            {organizationQuery.isPending ? (
              <LoadingState label="Loading organization…" />
            ) : organizationQuery.isError ? (
              <p className="text-sm text-red-700" role="alert">
                Connected accounts could not be loaded.
              </p>
            ) : organization && ["owner", "administrator"].includes(organization.role) ? (
              <PayPalSettings key={organization.id} organizationId={organization.id} />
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
