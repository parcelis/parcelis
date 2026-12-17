"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Card, CardContent, Label, SettingsPanel, SettingsPanelHeader, Switch } from "@parcelis/ui";
import { toast } from "sonner";
import { apiClient, queryKeys } from "../../../../../components/api-client";
import { LoadingState } from "../../../../../components/loading-state";
import { SettingsRail } from "../../../../../components/settings-rail";

export default function LeasingGeneralSettingsPage() {
  const queryClient = useQueryClient();
  const pathname = usePathname();
  const currentUserQuery = useQuery({ queryKey: queryKeys.auth.me, queryFn: () => apiClient.auth.me.query() });
  const permissions = currentUserQuery.data?.permissions;
  const organizationKey = [...queryKeys.organizations.active, pathname];
  const organizationQuery = useQuery({
    queryKey: organizationKey,
    queryFn: () => apiClient.organizations.active.query(),
  });
  const organization = organizationQuery.data;
  const canManage = organization?.role === "owner" || organization?.role === "administrator";
  const updateSettings = useMutation({
    mutationFn: (allowPartialPayments: boolean) =>
      apiClient.organizations.updateLeasingSettings.mutate({ allowPartialPayments }),
    onSuccess: async (settings) => {
      queryClient.setQueryData<typeof organization>(organizationKey, (current) =>
        current ? { ...current, ...settings } : current,
      );
      await queryClient.invalidateQueries({ queryKey: queryKeys.organizations.active });
      toast.success("Leasing settings saved.");
    },
  });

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
            <Card>
              <CardContent>
                {organizationQuery.isPending ? (
                  <LoadingState label="Loading leasing settings…" />
                ) : !organization ? (
                  <p role="alert" className="text-sm text-red-700">
                    Unable to load leasing settings. {organizationQuery.error?.message}
                  </p>
                ) : (
                  <div className="flex flex-col gap-3">
                    <div className="flex items-center justify-between gap-4">
                      <div>
                        <Label htmlFor="allow-partial-payments">Allow partial invoice payments</Label>
                        <p id="partial-payments-help" className="mt-1 text-sm text-parcelis-gray">
                          When enabled, each lease can allow partial payments. When disabled, new payments must cover
                          the full balance. Staff can still record receipts from outside Parcelis.
                        </p>
                      </div>
                      <Switch
                        id="allow-partial-payments"
                        aria-describedby="partial-payments-help"
                        checked={organization.allowPartialPayments}
                        disabled={!canManage || updateSettings.isPending}
                        onCheckedChange={(checked) => updateSettings.mutate(checked)}
                      />
                    </div>
                    {!canManage && (
                      <p className="text-sm text-parcelis-gray">
                        Only organization owners and administrators can edit this setting.
                      </p>
                    )}
                    {updateSettings.error && (
                      <p role="alert" className="text-sm text-red-700">
                        {updateSettings.error.message}
                      </p>
                    )}
                  </div>
                )}
              </CardContent>
            </Card>
          </SettingsPanel>
        </div>
      </section>
    </main>
  );
}
