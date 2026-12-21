"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  ArrowLeft,
  BadgeCheck,
  Building2,
  CalendarDays,
  CalendarRange,
  ChevronDown,
  CircleDollarSign,
  DoorOpen,
  PenLine,
  RefreshCw,
  UserRoundCog,
  UserRound,
  XCircle,
} from "lucide-react";
import { Button, Card, CardContent, CardHeader, DropdownMenuItem, DropdownMenuSeparator } from "@parcelis/ui";
import { apiClient, queryKeys } from "../../../../components/api-client";
import { EntityLifecycleControls } from "../../../../components/entity-lifecycle-controls";
import { hasPermission } from "../../../../components/property-access";
import { LoadingState } from "../../../../components/loading-state";
import { StickyNotePlusIcon } from "../../../../components/sticky-note-plus-icon";
import { TenantRecordDrawer } from "../../../../components/tenant-record-drawer";
import { LeaseAmendmentDrawer } from "../../../../components/lease-amendment-drawer";
import { LeaseTenantList } from "../../../../components/lease-tenant-list";
import { NotesDrawer } from "../../../../components/notes-drawer";
import { LeaseOperationDrawer, type LeaseOperation } from "../components/lease-operation-drawer";
import {
  getLeaseDraftLink,
  getLeaseLink,
  getPropertyLink,
  getTenantLink,
  getUnitLink,
} from "../../../../lib/entity-links";
import { formatDate as formatCalendarDate } from "../../../../lib/date";
import { formatCurrency, formatLeaseEndDate } from "../../../../lib/format";

function formatDate(value: Date | string | null) {
  return value ? formatCalendarDate(value) : "Not set";
}

function formatStatus(status: string) {
  if (status === "draft") return "Pending";
  if (status === "ended") return "Expired";
  return status
    .split("_")
    .map((part) => `${part[0] ?? ""}${part.slice(1)}`.replace(/^./, (character) => character.toUpperCase()))
    .join(" ");
}

function statusTone(status: string) {
  if (status === "active") return "text-parcelis-green";
  if (status === "notice" || status === "draft" || status === "scheduled") return "text-amber-400";
  return "text-red-400";
}

function dueDay(day: number | undefined) {
  if (!day) return "Not set";
  const suffix =
    day % 10 === 1 && day !== 11
      ? "st"
      : day % 10 === 2 && day !== 12
        ? "nd"
        : day % 10 === 3 && day !== 13
          ? "rd"
          : "th";
  return `${day}${suffix} of each month`;
}

function lifecycleLabel({ action, metadata }: LeaseLifecycleEvent) {
  const linkedSource = metadata && typeof metadata === "object" && "renewedFromId" in metadata;
  if (action === "lease.amended") return "Lease amended";
  if (action === "lease.renewal_started") return "Renewal draft created";
  if (action === "lease.renewal_finalized") return "Renewal finalized";
  if (action === "lease.created") return linkedSource ? "Renewal draft created" : "Lease created";
  if (action === "lease.finalized") return linkedSource ? "Renewal finalized" : "Lease finalized";
  if (action === "lease.activated") return "Lease started";
  if (action === "lease.expired") return "Lease ended";
  if (action === "lease.termination_recorded") {
    const outcome = metadata && typeof metadata === "object" && "outcome" in metadata ? metadata.outcome : null;
    if (outcome === "notice") return "Notice recorded";
    if (outcome === "cancellation") return "Lease canceled before move-in";
    return "Termination recorded";
  }
  if (action === "lease.activation_failed") return "Activation needs attention";
  if (action === "lease.expiration_failed") return "Expiration needs attention";
  if (action === "lease.rent_generation_failed") return "Rent generation needs attention";
  if (action === "lease.rent_generation_recovered") return "Rent generation recovered";
  if (action === "lease.rent_generation_retry_requested") return "Rent generation retry requested";
  return "Lease activity";
}

function lifecycleMessage(
  event: LeaseLifecycleEvent,
  startsOn: Date | string | null | undefined,
  currencyCode: string,
) {
  const metadata = event.metadata;
  const messages: string[] = [];
  if (typeof metadata === "object" && metadata !== null && !Array.isArray(metadata)) {
    if (
      "previousStatus" in metadata &&
      typeof metadata.previousStatus === "string" &&
      "nextStatus" in metadata &&
      typeof metadata.nextStatus === "string"
    ) {
      messages.push(`${formatStatus(metadata.previousStatus)} → ${formatStatus(metadata.nextStatus)}`);
    }
    if (event.action === "lease.amended") {
      if ("effectiveOn" in metadata && typeof metadata.effectiveOn === "string")
        messages.push(`Effective ${metadata.effectiveOn}`);
      if (event.actorLabel) messages.push(event.actorLabel);
      if ("reason" in metadata && typeof metadata.reason === "string") messages.push(metadata.reason);
      const before = "before" in metadata ? metadata.before : null;
      const after = "after" in metadata ? metadata.after : null;
      if (before && after && typeof before === "object" && typeof after === "object") {
        if (
          "monthlyRentCents" in before &&
          "monthlyRentCents" in after &&
          typeof before.monthlyRentCents === "number" &&
          typeof after.monthlyRentCents === "number" &&
          before.monthlyRentCents !== after.monthlyRentCents
        ) {
          messages.push(
            `Rent ${formatCurrency(before.monthlyRentCents, currencyCode)} → ${formatCurrency(after.monthlyRentCents, currencyCode)}`,
          );
        }
        if ("rentDueDay" in before && "rentDueDay" in after && before.rentDueDay !== after.rentDueDay) {
          messages.push(`Due day ${before.rentDueDay} → ${after.rentDueDay}`);
        }
        if (
          "tenantIds" in before &&
          "tenantIds" in after &&
          JSON.stringify(before.tenantIds) !== JSON.stringify(after.tenantIds)
        ) {
          messages.push("Residents changed");
        }
      }
    }
    if (event.action === "lease.termination_recorded") {
      if ("endsOn" in metadata && typeof metadata.endsOn === "string") {
        const label = "outcome" in metadata && metadata.outcome === "cancellation" ? "Recorded end date" : "Last day";
        messages.push(`${label}: ${metadata.endsOn.slice(0, 10)}`);
      }
      if (event.actorLabel) messages.push(event.actorLabel);
      if ("reason" in metadata && typeof metadata.reason === "string") messages.push(metadata.reason);
    }
    if ("renewalId" in metadata || "renewedFromId" in metadata) {
      if ("startsOn" in metadata && typeof metadata.startsOn === "string") {
        messages.push(`Start date: ${metadata.startsOn}`);
      }
      if ("endsOn" in metadata && typeof metadata.endsOn === "string") messages.push(`Last day: ${metadata.endsOn}`);
      if (event.actorLabel) messages.push(event.actorLabel);
      if ("reason" in metadata && typeof metadata.reason === "string") messages.push(metadata.reason);
    }
    if ("message" in metadata && typeof metadata.message === "string") messages.push(metadata.message);
  }
  if (event.action === "lease.activated") {
    const start =
      typeof metadata === "object" &&
      metadata !== null &&
      "startsOn" in metadata &&
      typeof metadata.startsOn === "string"
        ? metadata.startsOn
        : startsOn;
    if (start) {
      messages.push(
        `Start date: ${new Intl.DateTimeFormat("en-US", {
          month: "short",
          day: "numeric",
          year: "numeric",
          timeZone: "UTC",
        }).format(new Date(start))}`,
      );
    }
  }
  return messages.length ? messages.join(" · ") : null;
}

type LeaseLifecycleEvent = {
  id: number;
  action: string;
  metadata: unknown;
  actorLabel?: string | null;
  createdAt: Date | string | null;
};

export default function LeaseDetailPage() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const currentUserQuery = useQuery({
    queryKey: queryKeys.auth.me,
    queryFn: () => apiClient.auth.me.query(),
  });
  const params = useParams<{ id: string }>();
  const leaseId = Number(params.id);
  const [selectedTenantId, setSelectedTenantId] = useState<number | null>(null);
  const [isActivityOpen, setIsActivityOpen] = useState(false);
  const [operation, setOperation] = useState<LeaseOperation | null>(null);
  const [isNotesOpen, setIsNotesOpen] = useState(false);
  const [amendmentMode, setAmendmentMode] = useState<"terms" | "tenants" | null>(null);
  const [rentRetryPollUntil, setRentRetryPollUntil] = useState<number | null>(null);
  const canViewLease = hasPermission(currentUserQuery.data?.permissions, "leases", "view");
  const canEditLease = canViewLease && hasPermission(currentUserQuery.data?.permissions, "leases", "edit");
  const canRenewLease = canEditLease && hasPermission(currentUserQuery.data?.permissions, "leases", "create");
  const canViewNotes = canViewLease && hasPermission(currentUserQuery.data?.permissions, "lease_notes", "view");
  const leaseQuery = useQuery({
    enabled: canViewLease,
    queryKey: queryKeys.leases.byId(leaseId),
    queryFn: () => apiClient.leases.byId.query({ id: leaseId }),
    refetchInterval: () => (rentRetryPollUntil !== null && Date.now() < rentRetryPollUntil ? 5_000 : false),
  });
  const lifecycleQuery = useQuery({
    enabled: canViewLease && Boolean(leaseQuery.data),
    queryKey: ["leases", "lifecycleEvents", leaseId],
    queryFn: () => apiClient.leases.lifecycleEvents.query({ id: leaseId }),
  });
  const retryActivation = useMutation({
    mutationFn: () => apiClient.leases.retryActivation.mutate({ id: leaseId }),
    onSuccess: async () => {
      toast.success("Activation retry queued.");
      await queryClient.invalidateQueries({ queryKey: ["leases", "lifecycleEvents", leaseId] });
    },
    onError: (error) => toast.error(error.message),
  });
  const retryExpiration = useMutation({
    mutationFn: () => apiClient.leases.retryExpiration.mutate({ id: leaseId }),
    onSuccess: async () => {
      toast.success("Expiration retry queued.");
      await queryClient.invalidateQueries({ queryKey: ["leases", "lifecycleEvents", leaseId] });
    },
    onError: (error) => toast.error(error.message),
  });
  const retryRentGeneration = useMutation({
    mutationFn: () => apiClient.leases.retryRentGeneration.mutate({ id: leaseId }),
    onSuccess: async (result) => {
      const retryStatus: string = result.status;
      if (retryStatus === "failed") {
        toast.error("Rent generation retry could not be queued.");
        await queryClient.invalidateQueries({ queryKey: ["leases", "lifecycleEvents", leaseId] });
        return;
      }
      setRentRetryPollUntil(Date.now() + 120_000);
      toast.success("Rent generation retry queued.");
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.leases.byId(leaseId) }),
        queryClient.invalidateQueries({ queryKey: ["leases", "lifecycleEvents", leaseId] }),
      ]);
    },
    onError: (error) => toast.error(error.message),
  });
  const leaseRecord = canViewLease ? leaseQuery.data : null;
  useEffect(() => {
    if (rentRetryPollUntil === null) return;
    if (leaseQuery.data && !leaseQuery.data.rentGenerationFailure) {
      setRentRetryPollUntil(null);
      void queryClient.invalidateQueries({ queryKey: ["leases", "lifecycleEvents", leaseId] });
      return;
    }
    const timeout = window.setTimeout(() => setRentRetryPollUntil(null), Math.max(0, rentRetryPollUntil - Date.now()));
    return () => window.clearTimeout(timeout);
  }, [leaseId, leaseQuery.data, queryClient, rentRetryPollUntil]);
  const monthlyRent =
    leaseRecord?.monthlyRentCents == null
      ? "Not set"
      : formatCurrency(leaseRecord.monthlyRentCents, leaseRecord.currencyCode);
  const canAmend =
    canEditLease &&
    hasPermission(currentUserQuery.data?.permissions, "invoices", "view") &&
    hasPermission(currentUserQuery.data?.permissions, "invoices", "edit") &&
    Boolean(
      leaseRecord &&
      ["scheduled", "active", "notice"].includes(leaseRecord.status) &&
      !leaseRecord.archivedAt &&
      !leaseRecord.hasPendingAmendment,
    );
  const canViewTenants = hasPermission(currentUserQuery.data?.permissions, "tenants", "view");
  const lifecycleEvents: LeaseLifecycleEvent[] = lifecycleQuery.data ?? [];
  const successor = leaseRecord?.renewal;
  const renewalEligibility = leaseRecord?.renewalEligibility;
  const linkedRenewal = renewalEligibility?.linkedRenewal;
  function linkedRenewalHref(renewal: NonNullable<typeof linkedRenewal>) {
    if (renewal.archivedAt) return getLeaseLink(renewal.id);
    return renewal.status === "draft" ? getLeaseDraftLink(renewal.leaseDraftKey) : getLeaseLink(renewal.id);
  }
  function linkedRenewalLabel(renewal: NonNullable<typeof linkedRenewal>) {
    if (renewal.archivedAt) return "Open archived renewal";
    return renewal.status === "draft" ? "Resume renewal draft" : "Open renewal";
  }
  const successorLink = successor
    ? successor.status === "draft" && !successor.archivedAt
      ? getLeaseDraftLink(successor.leaseDraftKey)
      : getLeaseLink(successor.id)
    : null;
  const isMutable = Boolean(
    leaseRecord && !leaseRecord.archivedAt && leaseRecord.status !== "draft" && leaseRecord.status !== "ended",
  );
  const canRetryActivation =
    canEditLease &&
    leaseRecord?.status === "scheduled" &&
    lifecycleEvents.some((event) => event.action === "lease.activation_failed");
  const canRetryExpiration =
    canEditLease &&
    (leaseRecord?.status === "active" || leaseRecord?.status === "notice") &&
    lifecycleEvents.some((event) => event.action === "lease.expiration_failed");
  const unit = leaseRecord?.unit;
  const refreshLeaseData = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.leases.all }),
      queryClient.invalidateQueries({ queryKey: ["properties"] }),
      queryClient.invalidateQueries({ queryKey: queryKeys.tenants.all }),
    ]);
  };
  const returnToLeases = async () => {
    await refreshLeaseData();
    router.push("/leases");
  };

  return (
    <main className="flex-1">
      {amendmentMode && leaseRecord ? (
        <LeaseAmendmentDrawer
          mode={amendmentMode}
          lease={leaseRecord}
          canViewTenants={canViewTenants}
          onClose={() => setAmendmentMode(null)}
          onSaved={async () => {
            setAmendmentMode(null);
            toast.success("Lease amendment applied.");
            await Promise.all([
              refreshLeaseData(),
              queryClient.invalidateQueries({ queryKey: ["invoices"] }),
              queryClient.invalidateQueries({ queryKey: ["leases", "lifecycleEvents", leaseId] }),
            ]);
          }}
        />
      ) : null}
      <section className="transition-[padding] duration-200 lg:pl-[var(--parcelis-sidebar-width)]">
        <header className="parcelis-mobile-nav-header sticky top-0 z-10 flex min-h-16 flex-wrap items-center justify-between gap-3 border-b border-parcelis-border bg-white/90 px-4 py-3 backdrop-blur md:px-8">
          <div className="flex items-center gap-2">
            <Button asChild className="min-w-10 md:min-w-40" variant="secondary">
              <Link href="/leases">
                <ArrowLeft className="h-4 w-4" />
                <span className="sr-only md:not-sr-only">Leases</span>
              </Link>
            </Button>
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <div aria-label="Lease actions" className="flex items-center rounded-md shadow-sm" role="group">
              {canEditLease ? (
                <Button
                  disabled={!canAmend}
                  onClick={() => setAmendmentMode("terms")}
                  className="hidden rounded-r-none md:inline-flex"
                  variant="primary"
                >
                  <PenLine className="h-4 w-4" />
                  Edit Lease
                </Button>
              ) : null}
              {canRenewLease ? (
                linkedRenewal ? (
                  <Button
                    asChild
                    className={`hidden md:inline-flex ${canEditLease ? "rounded-none border-l-0" : "rounded-r-none"}`}
                    variant="secondary"
                  >
                    <Link href={linkedRenewalHref(linkedRenewal)}>
                      <RefreshCw className="h-4 w-4" />
                      {linkedRenewalLabel(linkedRenewal)}
                    </Link>
                  </Button>
                ) : (
                  <Button
                    disabled={!leaseRecord || !renewalEligibility?.allowed}
                    title={renewalEligibility?.reason}
                    onClick={() => setOperation("renew")}
                    className={`hidden md:inline-flex ${canEditLease ? "rounded-none border-l-0" : "rounded-r-none"}`}
                    variant="secondary"
                  >
                    <RefreshCw className="h-4 w-4" />
                    Renew Lease
                  </Button>
                )
              ) : null}
              <EntityLifecycleControls
                presentation="dropdown"
                hasLeadingAction={canEditLease || canRenewLease}
                archiveDescription="This hides the lease from the default lease directory while preserving its status, tenant assignments, and invoices. Archiving does not terminate the lease."
                canArchive={hasPermission(currentUserQuery.data?.permissions, "leases", "archive")}
                canDelete={hasPermission(currentUserQuery.data?.permissions, "leases", "delete")}
                cancelDeleteLabel="Keep Lease"
                deleteDescription="This permanently deletes a draft lease only when it has no invoices. Archive leases with history to retain their records."
                entityLabel="lease"
                isArchived={Boolean(leaseRecord?.archivedAt)}
                isAvailable={Boolean(leaseRecord)}
                onArchive={() => apiClient.leases.archive.mutate({ id: leaseId })}
                onArchiveSuccess={returnToLeases}
                onDelete={() => apiClient.leases.delete.mutate({ id: leaseId })}
                onDeleteSuccess={returnToLeases}
                onReactivate={() => apiClient.leases.reactivate.mutate({ id: leaseId })}
                onReactivateSuccess={refreshLeaseData}
              >
                {canEditLease ? (
                  <DropdownMenuItem
                    className="md:hidden"
                    disabled={!canAmend}
                    onSelect={() => setAmendmentMode("terms")}
                  >
                    <PenLine className="h-4 w-4" />
                    Edit Lease
                  </DropdownMenuItem>
                ) : null}
                {canRenewLease ? (
                  linkedRenewal ? (
                    <DropdownMenuItem asChild className="md:hidden">
                      <Link href={linkedRenewalHref(linkedRenewal)}>
                        <RefreshCw className="h-4 w-4" />
                        {linkedRenewalLabel(linkedRenewal)}
                      </Link>
                    </DropdownMenuItem>
                  ) : (
                    <DropdownMenuItem
                      className="md:hidden"
                      disabled={!leaseRecord || !renewalEligibility?.allowed}
                      onSelect={() => setOperation("renew")}
                    >
                      <RefreshCw className="h-4 w-4" />
                      <span className="flex flex-col">
                        <span>Renew Lease</span>
                        {!renewalEligibility?.allowed && renewalEligibility?.reason ? (
                          <span className="text-xs font-normal text-parcelis-gray">{renewalEligibility.reason}</span>
                        ) : null}
                      </span>
                    </DropdownMenuItem>
                  )
                ) : null}
                <p className="px-3 pb-1 pt-2 text-xs font-semibold uppercase tracking-wide text-parcelis-gray">
                  Tenant Management
                </p>
                <DropdownMenuItem disabled={!canAmend || !canViewTenants} onSelect={() => setAmendmentMode("tenants")}>
                  <UserRoundCog className="h-4 w-4 text-parcelis-green" />
                  Edit Tenants
                </DropdownMenuItem>
                {canViewNotes ? (
                  <DropdownMenuItem disabled={!leaseRecord} onSelect={() => setIsNotesOpen(true)}>
                    <StickyNotePlusIcon />
                    Notes
                  </DropdownMenuItem>
                ) : null}
                <DropdownMenuSeparator />
                <p className="px-3 pb-1 pt-2 text-xs font-semibold uppercase tracking-wide text-parcelis-gray">
                  Lease Actions
                </p>
                {canRetryActivation ? (
                  <DropdownMenuItem disabled={retryActivation.isPending} onSelect={() => retryActivation.mutate()}>
                    <RefreshCw className="h-4 w-4 text-parcelis-green" />
                    Retry activation
                  </DropdownMenuItem>
                ) : null}
                {canRetryExpiration ? (
                  <DropdownMenuItem disabled={retryExpiration.isPending} onSelect={() => retryExpiration.mutate()}>
                    <RefreshCw className="h-4 w-4 text-parcelis-green" />
                    Retry expiration
                  </DropdownMenuItem>
                ) : null}
                <DropdownMenuItem
                  disabled={!isMutable || !canEditLease}
                  onSelect={() => setOperation("terminate")}
                  className="text-red-600 focus:bg-red-50 focus:text-red-700 hover:bg-red-50"
                >
                  <XCircle className="h-4 w-4" />
                  Terminate
                </DropdownMenuItem>
              </EntityLifecycleControls>
            </div>
          </div>
        </header>
        <div className="parcelis-page-shell">
          {currentUserQuery.isLoading ? (
            <LoadingState label="Loading lease…" />
          ) : currentUserQuery.error ? (
            <div role="alert" className="space-y-3 rounded-lg border border-red-200 bg-red-50 p-5 text-sm text-red-700">
              <p>{currentUserQuery.error.message}</p>
              <Button
                variant="secondary"
                onClick={() => void currentUserQuery.refetch()}
                disabled={currentUserQuery.isFetching}
              >
                Retry
              </Button>
            </div>
          ) : !canViewLease ? (
            <p className="text-sm text-parcelis-gray">You do not have permission to view leases.</p>
          ) : leaseQuery.isLoading ? (
            <LoadingState label="Loading lease…" />
          ) : leaseQuery.error ? (
            <div className="min-h-48 rounded-lg border border-red-200 bg-red-50 p-5 text-sm font-medium text-red-700">
              {leaseQuery.error.message}
            </div>
          ) : !leaseRecord ? (
            <div className="min-h-48 rounded-lg border border-parcelis-border bg-white p-5 text-sm text-parcelis-gray">
              This lease could not be found.{" "}
              <Link className="font-semibold text-parcelis-green hover:underline" href="/leases">
                Return to leases
              </Link>
            </div>
          ) : (
            <>
              <section className="rounded-lg bg-parcelis-charcoal p-6 text-white">
                <div className="flex flex-col gap-5 md:flex-row md:items-center md:justify-between">
                  <div>
                    <p className="text-sm font-semibold uppercase tracking-[0.18em] text-parcelis-green">
                      Lease details
                    </p>
                    <h1 className="mt-5 text-2xl font-bold md:text-4xl">
                      {leaseRecord.property?.name ?? "Not set"} |{" "}
                      {leaseRecord.unit ? `Unit ${leaseRecord.unit.name}` : "Unit not set"}
                    </h1>
                    <p className="mt-3 text-md leading-6 text-white/75">
                      {formatDate(leaseRecord.startsOn)} ·{" "}
                      {formatLeaseEndDate(leaseRecord.endsOn, leaseRecord.termType)}
                    </p>
                  </div>
                  <div className="w-full rounded-md bg-white/10 p-4 md:w-52">
                    <div className="flex items-center gap-2 text-xs font-medium text-white/70">
                      <BadgeCheck className={`h-4 w-4 ${statusTone(leaseRecord.status)}`} />
                      Lease Status
                    </div>
                    <p className="mt-2 text-2xl font-bold text-white">
                      {formatStatus(leaseRecord.status)}
                      {leaseRecord.archivedAt ? " · Archived" : ""}
                    </p>
                  </div>
                </div>
              </section>
              {leaseRecord.hasPendingAmendment && leaseRecord.amendmentEffectiveOn ? (
                <p className="mt-4 text-sm text-parcelis-gray">
                  Lease amendment takes effect {new Date(leaseRecord.amendmentEffectiveOn).toISOString().slice(0, 10)}.
                </p>
              ) : null}
              {canRenewLease && !renewalEligibility?.allowed && renewalEligibility?.reason ? (
                <p className="mt-4 text-sm text-parcelis-gray">{renewalEligibility.reason}</p>
              ) : null}
              {(leaseRecord.termType === "month_to_month" || leaseRecord.continueMonthToMonthAfterEnd) && (
                <div className="mt-4 rounded-md border border-parcelis-border bg-white p-4 text-sm">
                  <p>
                    Rent generated through:{" "}
                    {leaseRecord.rentGeneratedThrough ? formatDate(leaseRecord.rentGeneratedThrough) : "Not available"}
                  </p>
                  {leaseRecord.rentGenerationFailure && (
                    <div className="mt-2 flex flex-wrap items-center gap-3" role="alert">
                      <p className="text-red-700">{leaseRecord.rentGenerationFailure}</p>
                      {canEditLease &&
                        ["active", "notice", "scheduled"].includes(leaseRecord.status) &&
                        hasPermission(currentUserQuery.data?.permissions, "invoices", "create") && (
                          <Button
                            variant="secondary"
                            disabled={retryRentGeneration.isPending || rentRetryPollUntil !== null}
                            onClick={() => retryRentGeneration.mutate()}
                          >
                            Retry rent generation
                          </Button>
                        )}
                    </div>
                  )}
                </div>
              )}
              <section className="mt-5 flex flex-col gap-5 md:flex-row">
                <Metric icon={CircleDollarSign} label="Monthly Rent" value={monthlyRent} />
                <Metric icon={CalendarDays} label="Rent Due" value={dueDay(leaseRecord.rentDueDay)} />
              </section>
              <section className="mt-5 flex flex-col gap-5 lg:flex-row">
                <Card className="flex-1">
                  <CardHeader>
                    <h2 className="font-semibold text-parcelis-charcoal">Lease Information</h2>
                  </CardHeader>
                  <CardContent className="flex flex-wrap gap-4">
                    <Detail icon={Building2} label="Property">
                      {leaseRecord.property ? (
                        <Link
                          className="font-semibold text-parcelis-green hover:underline"
                          href={getPropertyLink(leaseRecord.property.id)}
                        >
                          {leaseRecord.property.name}
                        </Link>
                      ) : (
                        "Not set"
                      )}
                    </Detail>
                    <Detail icon={DoorOpen} label="Unit">
                      {unit && leaseRecord.property ? (
                        <Link
                          className="font-semibold text-parcelis-green hover:underline"
                          href={getUnitLink(leaseRecord.property.id, unit.id)}
                        >
                          Unit {unit.name}
                        </Link>
                      ) : unit ? (
                        `Unit ${unit.name}`
                      ) : (
                        "Not set"
                      )}
                    </Detail>
                    <Detail icon={CalendarDays} label="Lease Start">
                      {formatDate(leaseRecord.startsOn)}
                    </Detail>
                    <Detail icon={CalendarRange} label="Lease End">
                      {formatLeaseEndDate(leaseRecord.endsOn, leaseRecord.termType)}
                    </Detail>
                    <Detail icon={CircleDollarSign} label="Monthly Rent">
                      {monthlyRent}
                    </Detail>
                    <Detail icon={CalendarDays} label="Rent Due Day">
                      {dueDay(leaseRecord.rentDueDay)}
                    </Detail>
                  </CardContent>
                </Card>
                <Card className="flex-1">
                  <CardHeader>
                    <h2 className="font-semibold text-parcelis-charcoal">Associated Tenants</h2>
                  </CardHeader>
                  <CardContent className="space-y-3">
                    {leaseRecord.tenants.map((tenant) => (
                      <article
                        aria-label={`${tenant.firstName} ${tenant.lastName}`}
                        className="rounded-md border border-parcelis-border transition hover:border-parcelis-green hover:bg-parcelis-porcelain"
                        key={tenant.id}
                      >
                        <div className="flex items-center justify-between gap-2">
                          {canViewTenants ? (
                            <Link
                              className="flex min-w-0 flex-1 items-center gap-3 p-3"
                              href={getTenantLink(tenant.id)}
                            >
                              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-parcelis-porcelain text-parcelis-green">
                                <UserRound className="h-4 w-4" />
                              </div>
                              <span className="min-w-0 break-words font-semibold text-parcelis-charcoal">
                                {tenant.firstName} {tenant.lastName}
                              </span>
                            </Link>
                          ) : (
                            <div className="flex min-w-0 flex-1 items-center gap-3 p-3">
                              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-parcelis-porcelain text-parcelis-green">
                                <UserRound className="h-4 w-4" />
                              </div>
                              <span className="min-w-0 break-words font-semibold text-parcelis-charcoal">
                                {tenant.firstName} {tenant.lastName}
                              </span>
                            </div>
                          )}
                          {canViewTenants ? (
                            <Button
                              aria-label={`Preview ${tenant.firstName} ${tenant.lastName}`}
                              className="mr-3 shrink-0"
                              onClick={() => setSelectedTenantId(tenant.id)}
                              size="sm"
                              type="button"
                              variant="secondary"
                            >
                              Preview
                            </Button>
                          ) : null}
                        </div>
                        {leaseRecord.tenants.length > 1 ? (
                          <div className="px-3 pb-3">
                            <LeaseTenantList
                              canLink={canViewTenants}
                              currentTenantId={tenant.id}
                              tenants={leaseRecord.tenants}
                            />
                          </div>
                        ) : null}
                      </article>
                    ))}
                  </CardContent>
                </Card>
              </section>
              <Card className="mt-5">
                <CardHeader className="border-b-0 p-0">
                  <Button
                    aria-controls="lease-activity"
                    aria-expanded={isActivityOpen}
                    className="h-auto w-full justify-between rounded-none px-5 py-4 text-left"
                    onClick={() => setIsActivityOpen((open) => !open)}
                    type="button"
                    variant="ghost"
                  >
                    <span className="font-semibold text-parcelis-charcoal">Lease activity</span>
                    <ChevronDown
                      className={`h-5 w-5 text-parcelis-gray transition-transform ${isActivityOpen ? "rotate-180" : ""}`}
                    />
                  </Button>
                </CardHeader>
                {isActivityOpen ? (
                  <CardContent className="border-t border-parcelis-border" id="lease-activity">
                    {leaseRecord.renewedFromId || (successor && successorLink) ? (
                      <div className="flex flex-wrap gap-x-4 gap-y-2 pb-3 text-sm">
                        {leaseRecord.renewedFromId ? (
                          <Link className="font-medium underline" href={getLeaseLink(leaseRecord.renewedFromId)}>
                            Previous lease #{leaseRecord.renewedFromId}
                          </Link>
                        ) : null}
                        {successor && successorLink ? (
                          <Link className="font-medium underline" href={successorLink}>
                            {successor.status === "draft" ? "Renewal draft" : "Renewal lease"} #{successor.id}
                          </Link>
                        ) : null}
                      </div>
                    ) : null}
                    {lifecycleQuery.isLoading ? (
                      <LoadingState label="Loading lease activity…" />
                    ) : lifecycleQuery.error ? (
                      <p className="text-sm text-red-700">{lifecycleQuery.error.message}</p>
                    ) : lifecycleEvents.length ? (
                      <ul className="divide-y divide-parcelis-border">
                        {lifecycleEvents.map((event) => {
                          const message = lifecycleMessage(event, leaseRecord.startsOn, leaseRecord.currencyCode);
                          return (
                            <li className="py-3" key={event.id}>
                              <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                                <span className="font-semibold text-parcelis-charcoal">{lifecycleLabel(event)}</span>
                                {event.createdAt ? (
                                  <time
                                    className="text-parcelis-gray"
                                    dateTime={new Date(event.createdAt).toISOString()}
                                  >
                                    {new Date(event.createdAt).toLocaleString()}
                                  </time>
                                ) : (
                                  <span className="text-parcelis-gray">Log timestamp unavailable</span>
                                )}
                              </div>
                              {message ? <p className="mt-1 text-sm text-parcelis-gray">{message}</p> : null}
                            </li>
                          );
                        })}
                      </ul>
                    ) : (
                      <p className="text-sm text-parcelis-gray">No lifecycle activity yet.</p>
                    )}
                  </CardContent>
                ) : null}
              </Card>
            </>
          )}
        </div>
      </section>
      {operation && leaseRecord ? (
        <LeaseOperationDrawer leaseId={leaseId} operation={operation} onClose={() => setOperation(null)} />
      ) : null}
      {isNotesOpen && leaseRecord ? (
        <NotesDrawer subject={{ leaseId }} subjectLabel={`Lease #${leaseId}`} open onOpenChange={setIsNotesOpen} />
      ) : null}
      <TenantRecordDrawer
        onOpenChange={(open) => {
          if (!open) setSelectedTenantId(null);
        }}
        open={selectedTenantId !== null}
        leaseId={leaseId}
        tenantId={selectedTenantId}
      />
    </main>
  );
}

function Metric({ icon: Icon, label, value }: { icon: typeof CalendarDays; label: string; value: string }) {
  return (
    <Card className="flex-1">
      <CardContent>
        <div className="flex items-center justify-between">
          <p className="text-sm font-medium text-parcelis-gray">{label}</p>
          <Icon className="h-4 w-4 text-parcelis-green" />
        </div>
        <p className="mt-2 text-xl font-bold text-parcelis-charcoal">{value}</p>
      </CardContent>
    </Card>
  );
}

function Detail({
  children,
  icon: Icon,
  label,
}: {
  children: React.ReactNode;
  icon: typeof CalendarDays;
  label: string;
}) {
  return (
    <div className="w-full rounded-md border border-parcelis-border p-4 sm:w-[calc(50%-0.5rem)]">
      <Icon className="h-4 w-4 text-parcelis-green" />
      <p className="mt-3 text-sm text-parcelis-gray">{label}</p>
      <div className="mt-1 text-sm text-parcelis-charcoal">{children}</div>
    </div>
  );
}
