"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import {
  DEFAULT_LEASE_START_REMINDER_DAYS,
  DEFAULT_LEASE_EXPIRATION_REMINDER_DAYS,
  updateOrganizationLeasingSettingsInputSchema,
  type UpdateOrganizationLeasingSettingsInput,
} from "@parcelis/schemas";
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
  const [rentScheduleMonths, setRentScheduleMonths] = useState("12");
  const organizationId = organization?.id;
  const savedRentScheduleMonths = organization?.rentScheduleMonths;
  useEffect(() => {
    if (savedRentScheduleMonths !== undefined) setRentScheduleMonths(String(savedRentScheduleMonths));
  }, [organizationId, savedRentScheduleMonths]);
  const canManage = organization?.role === "owner" || organization?.role === "administrator";
  const [reminders, setReminders] = useState<{ start: string | null; expiration: string | null }>({
    start: String(DEFAULT_LEASE_START_REMINDER_DAYS),
    expiration: String(DEFAULT_LEASE_EXPIRATION_REMINDER_DAYS),
  });
  const baseline = useRef(reminders);
  const loadedOrganization = useRef<number | null>(null);
  useEffect(() => {
    if (!organization) return;
    const previous = baseline.current;
    const next = {
      start: organization.leaseStartReminderDays === null ? null : String(organization.leaseStartReminderDays),
      expiration:
        organization.leaseExpirationReminderDays === null ? null : String(organization.leaseExpirationReminderDays),
    };
    const switched = loadedOrganization.current !== organization.id;
    loadedOrganization.current = organization.id;
    baseline.current = next;
    setReminders((current) => ({
      start: switched || current.start === previous.start ? next.start : current.start,
      expiration: switched || current.expiration === previous.expiration ? next.expiration : current.expiration,
    }));
  }, [organization]);
  const hasReminderChanges =
    reminders.start !== baseline.current.start || reminders.expiration !== baseline.current.expiration;
  const updateSettings = useMutation({
    mutationFn: (input: UpdateOrganizationLeasingSettingsInput) =>
      apiClient.organizations.updateLeasingSettings.mutate(input),
    onSuccess: async (settings, input) => {
      const saved: Partial<typeof reminders> = {};
      if (input.leaseStartReminderDays !== undefined)
        saved.start = settings.leaseStartReminderDays === null ? null : String(settings.leaseStartReminderDays);
      if (input.leaseExpirationReminderDays !== undefined)
        saved.expiration =
          settings.leaseExpirationReminderDays === null ? null : String(settings.leaseExpirationReminderDays);
      baseline.current = { ...baseline.current, ...saved };
      setReminders((current) => ({ ...current, ...saved }));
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
            <Card>
              <CardContent>
                <h2 className="font-semibold text-parcelis-charcoal">Lease admin reminders</h2>
                <p className="mt-1 text-sm text-parcelis-gray">
                  Notify active organization owners and administrators before scheduled leases start or fixed-term
                  leases expire. Dates use the timezone configured in Organization Settings.
                </p>
                {organizationQuery.isPending ? (
                  <LoadingState label="Loading reminders…" />
                ) : organization ? (
                  <form
                    className="mt-4 flex flex-col gap-6"
                    onSubmit={(event) => {
                      event.preventDefault();
                      const input: UpdateOrganizationLeasingSettingsInput = {};
                      if (reminders.start !== baseline.current.start)
                        input.leaseStartReminderDays = reminders.start === null ? null : Number(reminders.start);
                      if (reminders.expiration !== baseline.current.expiration)
                        input.leaseExpirationReminderDays =
                          reminders.expiration === null ? null : Number(reminders.expiration);
                      const parsed = updateOrganizationLeasingSettingsInputSchema.safeParse(input);
                      if (!parsed.success) {
                        toast.error(parsed.error.issues[0]?.message ?? "Check reminder settings.");
                        return;
                      }
                      updateSettings.mutate(parsed.data);
                    }}
                  >
                    {(
                      [
                        {
                          key: "start",
                          label: "Lease start reminder",
                          defaultDays: DEFAULT_LEASE_START_REMINDER_DAYS,
                          field: "leaseStartReminderDays",
                        },
                        {
                          key: "expiration",
                          label: "Lease expiration reminder",
                          defaultDays: DEFAULT_LEASE_EXPIRATION_REMINDER_DAYS,
                          field: "leaseExpirationReminderDays",
                        },
                      ] as const
                    ).map(({ key, label, defaultDays, field }) => (
                      <div key={key} className="flex flex-col gap-2">
                        <div className="flex items-center justify-between gap-4">
                          <div>
                            <Label htmlFor={`lease-${key}-reminder-enabled`}>{label}</Label>
                            <p id={`lease-${key}-reminder-help`} className="mt-1 text-xs text-parcelis-gray">
                              Default: {defaultDays} days before {key === "start" ? "start" : "expiration"}.
                              {key === "expiration"
                                ? " Also sets how early leases appear in the Portfolio Priority Queue. Disabling it hides them from the queue."
                                : null}
                            </p>
                          </div>
                          <Switch
                            id={`lease-${key}-reminder-enabled`}
                            aria-describedby={`lease-${key}-reminder-help`}
                            checked={canManage ? reminders[key] !== null : organization[field] !== null}
                            disabled={!canManage || updateSettings.isPending}
                            onCheckedChange={(checked) =>
                              setReminders((current) => ({ ...current, [key]: checked ? String(defaultDays) : null }))
                            }
                          />
                        </div>
                        {canManage ? (
                          reminders[key] !== null ? (
                            <Label className="flex items-center gap-2" htmlFor={`lease-${key}-reminder-days`}>
                              <Input
                                className="w-28"
                                id={`lease-${key}-reminder-days`}
                                aria-label={`${label} lead days`}
                                type="number"
                                min={1}
                                max={365}
                                step={1}
                                required
                                disabled={updateSettings.isPending}
                                value={reminders[key] ?? ""}
                                onChange={(event) =>
                                  setReminders((current) => ({ ...current, [key]: event.target.value }))
                                }
                              />
                              <span className="text-sm text-parcelis-gray">
                                days before {key === "start" ? "start" : "end"} date
                              </span>
                            </Label>
                          ) : (
                            <p className="text-sm text-parcelis-gray">Disabled</p>
                          )
                        ) : (
                          <p className="text-sm text-parcelis-gray">
                            {organization[field] === null
                              ? "Disabled"
                              : `${organization[field]} days before ${key === "start" ? "start" : "expiration"}`}
                          </p>
                        )}
                      </div>
                    ))}
                    {canManage ? (
                      <Button
                        className="min-w-40 self-start"
                        disabled={!hasReminderChanges || updateSettings.isPending}
                        type="submit"
                      >
                        Save reminders
                      </Button>
                    ) : (
                      <p className="text-sm text-parcelis-gray">
                        Only organization owners and administrators can edit reminder settings.
                      </p>
                    )}
                  </form>
                ) : (
                  <p role="alert" className="mt-4 text-sm text-red-700">
                    Unable to load reminder settings.
                  </p>
                )}
              </CardContent>
            </Card>
          </SettingsPanel>
        </div>
      </section>
    </main>
  );
}
