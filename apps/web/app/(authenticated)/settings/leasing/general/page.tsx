"use client";

import Link from "next/link";
import * as React from "react";
import { usePathname } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Card, CardContent, Input, Label, SettingsPanel, SettingsPanelHeader, Switch } from "@parcelis/ui";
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
  const [rentScheduleMonths, setRentScheduleMonths] = React.useState("12");
  const [leaseExpirationReminderDays, setLeaseExpirationReminderDays] = React.useState("30");
  const savedLeaseExpirationReminderDays = organization?.leaseExpirationReminderDays;
  const organizationId = organization?.id;
  const savedRentScheduleMonths = organization?.rentScheduleMonths;
  React.useEffect(() => {
    if (savedRentScheduleMonths !== undefined) setRentScheduleMonths(String(savedRentScheduleMonths));
  }, [organizationId, savedRentScheduleMonths]);
  React.useEffect(() => {
    if (savedLeaseExpirationReminderDays !== undefined)
      setLeaseExpirationReminderDays(
        savedLeaseExpirationReminderDays === null ? "" : String(savedLeaseExpirationReminderDays),
      );
  }, [organizationId, savedLeaseExpirationReminderDays]);
  const canManage = organization?.role === "owner" || organization?.role === "administrator";
  const updateSettings = useMutation({
    mutationFn: (settings: {
      allowPartialPayments?: boolean;
      rentScheduleMonths?: number;
      leaseExpirationReminderDays?: number | null;
    }) => apiClient.organizations.updateLeasingSettings.mutate(settings),
    onSuccess: async (settings) => {
      queryClient.setQueryData<typeof organization>(organizationKey, (current) =>
        current ? { ...current, ...settings } : current,
      );
      await queryClient.invalidateQueries({ queryKey: queryKeys.organizations.active });
      await queryClient.invalidateQueries({ queryKey: queryKeys.leases.all });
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
                        <Label htmlFor="allow-partial-payments" className="text-base font-semibold">Allow partial invoice payments</Label>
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
                        onCheckedChange={(checked) => updateSettings.mutate({ allowPartialPayments: checked })}
                      />
                    </div>
                    <div className="flex flex-col gap-2 border-t border-parcelis-border pt-4">
                      <Label htmlFor="rent-schedule-months">Month-to-month rent schedule (months)</Label>
                      <p id="rent-schedule-months-help" className="text-sm text-parcelis-gray">
                        Choose how many months ahead to create rent invoices (1–24; default: 12). Changing this won’t
                        delete existing invoices.
                      </p>
                      <div className="flex flex-wrap items-center gap-3">
                        <Input
                          id="rent-schedule-months"
                          aria-describedby="rent-schedule-months-help"
                          className="w-24"
                          type="number"
                          min={1}
                          max={24}
                          step={1}
                          value={rentScheduleMonths}
                          disabled={!canManage || updateSettings.isPending}
                          onChange={(event) => setRentScheduleMonths(event.target.value)}
                        />
                        <Button
                          disabled={
                            !canManage ||
                            updateSettings.isPending ||
                            !Number.isInteger(Number(rentScheduleMonths)) ||
                            Number(rentScheduleMonths) < 1 ||
                            Number(rentScheduleMonths) > 24 ||
                            Number(rentScheduleMonths) === organization.rentScheduleMonths
                          }
                          onClick={() =>
                            updateSettings.mutate({
                              rentScheduleMonths: Number(rentScheduleMonths),
                            })
                          }
                        >
                          Save
                        </Button>
                      </div>
                    </div>
                    <div className="flex flex-col gap-2 border-t border-parcelis-border pt-4">
                      <Label htmlFor="renewal-notice-days">Lease renewal window (days)</Label>
                      <p id="renewal-notice-days-help" className="text-sm text-parcelis-gray">
                        Show leases approaching their end date in the Portfolio Priority Queue (1–365; default: 30).
                        Disable to hide renewal reminders from the queue.
                      </p>
                      <div className="flex flex-wrap items-center gap-3">
                        <Input
                          id="renewal-notice-days"
                          aria-describedby="renewal-notice-days-help"
                          className="w-24"
                          type="number"
                          min={1}
                          max={365}
                          step={1}
                          value={leaseExpirationReminderDays}
                          disabled={!canManage || updateSettings.isPending}
                          onChange={(event) => setLeaseExpirationReminderDays(event.target.value)}
                        />
                        <Button
                          disabled={
                            !canManage ||
                            updateSettings.isPending ||
                            !Number.isInteger(Number(leaseExpirationReminderDays)) ||
                            Number(leaseExpirationReminderDays) < 1 ||
                            Number(leaseExpirationReminderDays) > 365 ||
                            Number(leaseExpirationReminderDays) === organization.leaseExpirationReminderDays
                          }
                          onClick={() =>
                            updateSettings.mutate({ leaseExpirationReminderDays: Number(leaseExpirationReminderDays) })
                          }
                        >
                          Save
                        </Button>
                        {organization.leaseExpirationReminderDays !== null && (
                          <Button
                            variant="secondary"
                            disabled={!canManage || updateSettings.isPending}
                            onClick={() => updateSettings.mutate({ leaseExpirationReminderDays: null })}
                          >
                            Disable
                          </Button>
                        )}
                      </div>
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
