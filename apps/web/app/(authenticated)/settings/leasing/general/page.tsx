"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { Button, SettingsPanel, SettingsPanelHeader } from "@parcelis/ui";
import { apiClient, queryKeys } from "../../../../../components/api-client";
import { SettingsRail } from "../../../../../components/settings-rail";

export default function LeasingGeneralSettingsPage() {
  const currentUserQuery = useQuery({ queryKey: queryKeys.auth.me, queryFn: () => apiClient.auth.me.query() });
  const permissions = currentUserQuery.data?.permissions;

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
                active="leasing"
                canManageInvoicing={permissions?.invoices.view}
                canManageRoles={currentUserQuery.data?.user.role === "administrator"}
                canManageUsers={permissions?.users.view}
              />
            }
            header={<SettingsPanelHeader title="Leasing" description={null} />}
          >
            {null}
          </SettingsPanel>
        </div>
      </section>
    </main>
  );
}
