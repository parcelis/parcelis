"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { toast } from "sonner";
import { Building2, CalendarClock, ClipboardCheck, Plus, Wrench } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Card, CardContent, CardHeader } from "@parcelis/ui";
import { isActiveMaintenanceTicketStatus, type CreatePropertyInput } from "@parcelis/schemas";
import { hasPermission } from "../../components/property-access";
import { formatCurrency } from "../../lib/format";
import { PropertyDrawer, initialPropertyFormState, type PropertyFormState } from "../../components/property-drawer";
import { createApiClient, queryKeys } from "../../components/api-client";
import { LoadingState } from "../../components/loading-state";
import { uploadPropertyImage } from "../../components/property-image-upload";
import { entityCreatedMessage } from "../../components/toast-messages";

function QueryState({
  allowed,
  pending,
  failed,
  requirement,
  retry,
  children,
}: {
  allowed: boolean;
  pending: boolean;
  failed: boolean;
  requirement: string;
  retry: () => void;
  children: React.ReactNode;
}) {
  if (failed) {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
        <span>Unable to load this information.</span>
        <Button size="sm" variant="secondary" onClick={retry}>
          Retry
        </Button>
      </div>
    );
  }
  if (pending) return <LoadingState label="Loading portfolio information" />;
  if (!allowed) return <p className="text-sm text-parcelis-gray">Requires {requirement}.</p>;
  return children;
}

function formatStatus(status: string) {
  return status
    .split("_")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

export default function Page() {
  const queryClient = useQueryClient();
  const organizationPath = usePathname().match(/^\/o\/[^/]+/)?.[0] ?? "";
  const apiClient = React.useMemo(() => createApiClient(organizationPath.split("/")[2]), [organizationPath]);
  const auth = useQuery({
    queryKey: [...queryKeys.auth.me, organizationPath],
    queryFn: () => apiClient.auth.me.query(),
  });
  const permissions = auth.data?.permissions;
  const canViewProperties = hasPermission(permissions, "properties", "view");
  const canCreateProperty = hasPermission(permissions, "properties", "create");
  const canViewLeases = hasPermission(permissions, "leases", "view");
  const canViewMaintenance = hasPermission(permissions, "maintenance", "view");
  const canViewUnits = hasPermission(permissions, "units", "view");
  const canViewOccupancy = canViewProperties && canViewLeases && canViewUnits;
  const canViewRent = canViewProperties && canViewLeases && hasPermission(permissions, "invoices", "view");
  const rentRoll = useQuery({
    queryKey: ["invoices", "rentRoll", organizationPath],
    queryFn: () => apiClient.properties.rentRoll.query(),
    enabled: canViewRent,
    refetchInterval: 60_000,
  });
  const renewals = useQuery({
    queryKey: [...queryKeys.leases.all, "renewalQueue", organizationPath],
    queryFn: () => apiClient.leases.renewalQueue.query(),
    enabled: canViewLeases,
    refetchInterval: 60_000,
  });
  const maintenance = useQuery({
    queryKey: queryKeys.maintenance.list(organizationPath),
    queryFn: () => apiClient.maintenance.list.query(),
    enabled: canViewMaintenance,
  });
  const openTickets = maintenance.data?.filter((ticket) => isActiveMaintenanceTicketStatus(ticket.status));
  const unacknowledged = openTickets
    ?.filter((ticket) => ticket.status === "new")
    .sort(
      (left, right) => new Date(left.createdAt).getTime() - new Date(right.createdAt).getTime() || left.id - right.id,
    );
  const priorityItems = [
    ...(canViewLeases && renewals.isSuccess
      ? (renewals.data ?? []).map((lease) => ({
          href: `/leases/${lease.id}`,
          label: `Lease #${lease.id}${lease.property ? ` · ${lease.property.name}` : ""}`,
          detail: `Ends ${new Date(lease.endsOn).toISOString().slice(0, 10)}`,
          icon: ClipboardCheck,
        }))
      : []),
    ...(canViewMaintenance && maintenance.isSuccess
      ? (unacknowledged ?? []).map((ticket) => ({
          href: `/maintenance/${ticket.id}`,
          label: ticket.title,
          detail: `${ticket.property.name} · ${new Date(ticket.createdAt).toISOString().slice(0, 10)}`,
          icon: Wrench,
        }))
      : []),
  ];
  function queryState(query: { isLoading: boolean; isError: boolean; refetch: () => unknown }) {
    return {
      pending: auth.isPending || query.isLoading,
      failed: auth.isError || query.isError,
      retry: () => {
        void (auth.isError ? auth.refetch() : query.refetch());
      },
    };
  }
  const propertiesQuery = useQuery({
    queryKey: [...queryKeys.properties.list, organizationPath],
    queryFn: () => apiClient.properties.list.query(),
    enabled: canViewProperties,
  });
  const createProperty = useMutation({
    mutationFn: async ({ imageFile, input }: { imageFile: File | null; input: CreatePropertyInput }) => {
      const property = await apiClient.properties.create.mutate(input);
      if (imageFile) await uploadPropertyImage(property.id, imageFile);
      return property;
    },
    onSuccess: async (property) => {
      setForm(initialPropertyFormState);
      setPropertyImageFile(null);
      setIsFormOpen(false);
      await queryClient.invalidateQueries({
        queryKey: queryKeys.properties.list,
      });
      toast.success(entityCreatedMessage("Property", property.name));
    },
  });
  const [isFormOpen, setIsFormOpen] = React.useState(false);
  const [form, setForm] = React.useState<PropertyFormState>(initialPropertyFormState);
  const [propertyImageFile, setPropertyImageFile] = React.useState<File | null>(null);

  const allProperties = propertiesQuery.data ?? [];
  const properties = allProperties.filter((property) => property.status !== "archived");
  const totalUnits = properties.reduce((sum, property) => sum + (property.actualUnitCount ?? 0), 0);
  const occupiedUnits = properties.reduce((sum, property) => sum + (property.occupiedUnits ?? 0), 0);
  const percent = (count: number, units: number) =>
    new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 1 }).format(count / units);
  const occupancy = totalUnits ? percent(occupiedUnits, totalUnits) : "No units yet";
  const leasingCount = properties.filter((property) => property.status === "leasing").length;
  const rentMonth =
    rentRoll.data &&
    new Intl.DateTimeFormat("en-US", {
      month: "long",
      timeZone: "UTC",
    }).format(new Date(`${rentRoll.data.month}-01`));

  return (
    <main className="flex-1">
      <PropertyDrawer
        error={createProperty.error}
        form={form}
        imageFile={propertyImageFile}
        isPending={createProperty.isPending}
        onFormChange={setForm}
        onImageChange={setPropertyImageFile}
        onOpenChange={setIsFormOpen}
        onSubmit={(input, imageFile) => createProperty.mutate({ imageFile, input })}
        open={isFormOpen}
      />

      <section className="transition-[padding] duration-200 lg:pl-[var(--parcelis-sidebar-width)]">
        <header className="parcelis-mobile-nav-header sticky top-0 z-10 flex min-h-16 items-center justify-between border-b border-parcelis-border bg-white/90 px-4 backdrop-blur md:px-8">
          <div className="ml-auto flex items-center gap-2">
            {canCreateProperty && (
              <Button className="min-w-40" onClick={() => setIsFormOpen(true)}>
                <Plus className="h-4 w-4" />
                Property
              </Button>
            )}
          </div>
        </header>
        <div className="parcelis-page-shell">
          <section className="mb-6 flex flex-col gap-5 lg:flex-row">
            <div className="rounded-lg bg-parcelis-charcoal p-6 text-white lg:min-w-0 lg:flex-[1.5_1_0%]">
              <p className="text-sm font-semibold uppercase tracking-[0.18em] text-parcelis-green">
                Parcelis command center
              </p>
              <h1 className="mt-5 max-w-3xl text-3xl font-bold tracking-normal md:text-5xl">
                Boutique operations, clean books, happier residents.
              </h1>
              <p className="mt-4 max-w-2xl text-base leading-7 text-white/75">
                Unify leasing, maintenance, rent collection, and owner reporting in a calm workspace built for modern
                property teams.
              </p>
              <div className="mt-6 flex flex-wrap gap-3">
                {canCreateProperty && (
                  <Button onClick={() => setIsFormOpen(true)}>
                    <Plus className="h-4 w-4" />
                    Add property
                  </Button>
                )}
                {canViewProperties && (
                  <Button asChild variant="secondary">
                    <Link href="/properties">View properties</Link>
                  </Button>
                )}
              </div>
            </div>
            <Card className="lg:min-w-0 lg:flex-[0.8_1_0%]">
              <CardHeader>
                <div className="flex items-center justify-between">
                  <h2 className="font-semibold text-parcelis-charcoal">
                    {rentMonth ? `${rentMonth} Rent Roll` : "Current Month Rent Roll"}
                  </h2>
                  <CalendarClock className="h-5 w-5 text-parcelis-green" />
                </div>
              </CardHeader>
              <CardContent>
                <QueryState
                  {...queryState(rentRoll)}
                  allowed={canViewRent}
                  requirement="Properties, Leases, and Invoices View"
                >
                  {rentRoll.data?.incomplete ? (
                    <p>This month’s rent roll needs review.</p>
                  ) : (
                    rentRoll.data && (
                      <div>
                        <p className="text-sm text-parcelis-gray">Expected rent</p>
                        <p className="text-4xl font-bold text-parcelis-charcoal">
                          {rentRoll.data.totals
                            .map(({ currency, cents }) => formatCurrency(cents, currency))
                            .join(" · ")}
                        </p>
                        <Link
                          className="mt-2 inline-block text-sm font-semibold text-parcelis-green underline"
                          href={`${organizationPath}/income?invoiceStatus=outstanding&rentMonth=${rentRoll.data.month}`}
                        >
                          View outstanding invoices
                        </Link>
                        {rentRoll.data.units ? (
                          <div className="mt-2 text-sm text-parcelis-gray">
                            <p>
                              Payment recorded for {rentRoll.data.units.paid} of {rentRoll.data.units.scheduled}{" "}
                              scheduled units
                            </p>
                            {rentRoll.data.units.hasUnassignedRent && (
                              <p>Expected rent includes charges without a unit assignment.</p>
                            )}
                          </div>
                        ) : (
                          <p className="text-sm text-parcelis-gray">Unit counts require Units View.</p>
                        )}
                        {rentRoll.data.totals.map(({ currency, cents, collectedCents }, _, totals) => (
                          <div className="mt-5" key={currency}>
                            {cents > 0 ? (
                              <>
                                <div aria-hidden="true" className="h-3 rounded-full bg-parcelis-porcelain">
                                  <div
                                    className="h-3 rounded-full bg-parcelis-green"
                                    style={{ width: `${Math.min((collectedCents / cents) * 100, 100)}%` }}
                                  />
                                </div>
                                <p className="mt-3 text-sm font-medium text-parcelis-charcoal">
                                  {percent(collectedCents, cents)} of {totals.length > 1 ? `${currency} ` : ""}expected
                                  rent collected
                                </p>
                              </>
                            ) : (
                              <p className="text-sm text-parcelis-gray">No rent scheduled for this month.</p>
                            )}
                          </div>
                        ))}
                      </div>
                    )
                  )}
                </QueryState>
              </CardContent>
            </Card>
          </section>
          <section aria-label="Portfolio metrics" className="flex flex-col gap-5 md:flex-row">
            <Card className="min-w-0 flex-1">
              <CardContent>
                <h2 className="text-sm font-medium text-parcelis-gray">Properties</h2>
                <QueryState {...queryState(propertiesQuery)} allowed={canViewProperties} requirement="Properties View">
                  <p className="mt-2 text-3xl font-bold text-parcelis-charcoal">{properties.length}</p>
                  <p className="mt-1 text-sm text-parcelis-gray">{leasingCount} marked as leasing</p>
                </QueryState>
              </CardContent>
            </Card>
            <Card className="min-w-0 flex-1">
              <CardContent>
                <h2 className="text-sm font-medium text-parcelis-gray">Occupancy</h2>
                <QueryState
                  {...queryState(propertiesQuery)}
                  allowed={canViewOccupancy}
                  requirement="Properties, Units, and Leases View"
                >
                  <p className="mt-2 text-3xl font-bold text-parcelis-charcoal">{occupancy}</p>
                  <p className="mt-1 text-sm text-parcelis-gray">
                    {occupiedUnits} of {totalUnits} units occupied
                  </p>
                </QueryState>
              </CardContent>
            </Card>
            <Card className="relative min-w-0 flex-1">
              <CardContent>
                <h2 className="text-sm font-medium text-parcelis-gray">
                  {canViewMaintenance && openTickets && !maintenance.isError ? (
                    <Link
                      className="after:absolute after:inset-0 hover:underline"
                      href={`${organizationPath}/maintenance?status=open`}
                    >
                      Open Work Orders
                    </Link>
                  ) : (
                    "Open Work Orders"
                  )}
                </h2>
                <QueryState {...queryState(maintenance)} allowed={canViewMaintenance} requirement="Maintenance View">
                  <p className="mt-2 text-3xl font-bold text-parcelis-charcoal">{openTickets?.length}</p>
                </QueryState>
              </CardContent>
            </Card>
          </section>
          <section className="mt-5 flex flex-col gap-5 lg:flex-row">
            <Card className="min-w-0 lg:flex-[1.25_1_0%]">
              <CardHeader>
                <h2 className="font-semibold text-parcelis-charcoal">Portfolio Snapshot</h2>
              </CardHeader>
              <CardContent className="overflow-x-auto p-0">
                <QueryState {...queryState(propertiesQuery)} allowed={canViewProperties} requirement="Properties View">
                  {properties.length === 0 ? (
                    <div className="min-h-48 p-5 text-sm text-parcelis-gray">
                      {allProperties.length > 0
                        ? "All properties are archived. You can find them in the Properties directory."
                        : canCreateProperty
                          ? "No properties yet. Add your first property to start the portfolio."
                          : "No properties yet."}
                    </div>
                  ) : (
                    <table className="w-full min-w-[620px] border-collapse text-left text-sm">
                      <thead className="bg-parcelis-porcelain text-xs uppercase text-parcelis-gray">
                        <tr>
                          <th className="px-5 py-3 font-semibold">Property</th>
                          <th className="px-5 py-3 font-semibold">Units</th>
                          <th className="px-5 py-3 font-semibold">Occupancy</th>
                          <th className="px-5 py-3 font-semibold">Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {properties.map((property) => (
                          <tr
                            className="border-t border-parcelis-border hover:bg-parcelis-porcelain/60"
                            key={property.id}
                          >
                            <td className="px-5 py-4">
                              <Link className="flex items-center gap-3" href={`/properties/${property.id}`}>
                                <div className="flex h-9 w-9 items-center justify-center rounded-md bg-parcelis-porcelain text-parcelis-charcoal">
                                  <Building2 className="h-4 w-4" />
                                </div>
                                <div>
                                  <div className="font-semibold text-parcelis-charcoal">{property.name}</div>
                                  <div className="text-parcelis-gray">
                                    {property.city}, {property.region}
                                  </div>
                                </div>
                              </Link>
                            </td>
                            <td className="px-5 py-4">{property.actualUnitCount ?? "Requires Units View"}</td>
                            <td className="px-5 py-4">
                              {property.occupiedUnits === null
                                ? "Requires Units and Leases View"
                                : property.actualUnitCount
                                  ? percent(property.occupiedUnits, property.actualUnitCount)
                                  : "No units yet"}
                            </td>
                            <td className="px-5 py-4">
                              <span className="rounded-md bg-parcelis-porcelain px-2 py-1 text-xs font-semibold text-parcelis-charcoal">
                                {formatStatus(property.status)}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </QueryState>
              </CardContent>
            </Card>
            <Card className="min-w-0 lg:flex-[0.75_1_0%]">
              <CardHeader>
                <h2 className="font-semibold text-parcelis-charcoal">Priority Queue</h2>
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                {priorityItems.length > 0 && (
                  <ul aria-label="Priority items" className="space-y-3">
                    {priorityItems.map(({ href, label, detail, icon: Icon }) => (
                      <li key={href}>
                        <Link
                          className="flex items-center gap-3 rounded-md border border-parcelis-border p-3 hover:bg-parcelis-porcelain"
                          href={`${organizationPath}${href}`}
                        >
                          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-parcelis-porcelain text-parcelis-green">
                            <Icon aria-hidden="true" className="h-4 w-4" />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block text-sm font-semibold text-parcelis-charcoal">{label}</span>
                            <span className="text-xs text-parcelis-gray">{detail}</span>
                          </span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
                <QueryState
                  allowed
                  pending={auth.isPending || renewals.isLoading || maintenance.isLoading}
                  failed={
                    auth.isError || (canViewLeases && renewals.isError) || (canViewMaintenance && maintenance.isError)
                  }
                  requirement=""
                  retry={() => {
                    if (auth.isError) void auth.refetch();
                    if (canViewLeases && renewals.isError) void renewals.refetch();
                    if (canViewMaintenance && maintenance.isError) void maintenance.refetch();
                  }}
                >
                  {priorityItems.length === 0 && (
                    <p className="text-sm text-parcelis-gray">No items in your priority queue.</p>
                  )}
                </QueryState>
              </CardContent>
            </Card>
          </section>
        </div>
      </section>
    </main>
  );
}
