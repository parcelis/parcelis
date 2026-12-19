"use client";

import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  Button,
  Checkbox,
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
  Input,
  Label,
  Textarea,
} from "@parcelis/ui";
import {
  getRenewalDateGuidance,
  leaseEditInputSchema,
  leaseRenewInputSchema,
  leaseTerminateInputSchema,
} from "@parcelis/schemas";
import { apiClient } from "@/components/api-client";
import { LoadingState } from "@/components/loading-state";
import { getLeaseDraftLink, getLeaseLink } from "@/lib/entity-links";
import { formatDate } from "./lease-presentation";

export type LeaseOperation = "edit" | "renew" | "terminate";
const titles: Record<LeaseOperation, string> = {
  edit: "Edit Lease",
  renew: "Renew Lease",
  terminate: "Terminate Lease",
};
type Lease = Awaited<ReturnType<typeof apiClient.leaseOperations.details.query>>;

export function LeaseOperationDrawer({
  leaseId,
  operation,
  onClose,
}: {
  leaseId: number;
  operation: LeaseOperation;
  onClose: () => void;
}) {
  const [pending, setPending] = useState(false);
  const leaseQuery = useQuery({
    queryKey: ["leases", "operations", leaseId],
    queryFn: () => apiClient.leaseOperations.details.query({ id: leaseId }),
    staleTime: 0,
  });
  return (
    <Drawer
      open
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
    >
      <DrawerContent size="lg">
        <DrawerHeader>
          <DrawerClose disabled={pending} />
          <DrawerTitle>
            {titles[operation]} · #{leaseId}
          </DrawerTitle>
        </DrawerHeader>
        {leaseQuery.isPending ? (
          <LoadingState label="Loading lease…" />
        ) : leaseQuery.error && !leaseQuery.data ? (
          <div className="p-6" role="alert">
            <p className="text-red-700">{leaseQuery.error.message}</p>
            <Button onClick={() => void leaseQuery.refetch()} variant="secondary">
              Retry
            </Button>
          </div>
        ) : leaseQuery.data ? (
          <LeaseOperationForm
            key={`${operation}-${leaseQuery.data.revision}`}
            lease={leaseQuery.data}
            operation={operation}
            onClose={onClose}
            onPendingChange={setPending}
            onRefreshDetails={() => leaseQuery.refetch()}
            refreshing={leaseQuery.isFetching}
            refreshError={leaseQuery.error?.message}
          />
        ) : null}
      </DrawerContent>
    </Drawer>
  );
}

function LeaseOperationForm({
  lease,
  operation,
  onClose,
  onPendingChange,
  onRefreshDetails,
  refreshing,
  refreshError,
}: {
  lease: Lease;
  operation: LeaseOperation;
  onClose: () => void;
  onPendingChange: (pending: boolean) => void;
  onRefreshDetails: () => Promise<unknown>;
  refreshing: boolean;
  refreshError?: string;
}) {
  const id = useId();
  const queryClient = useQueryClient();
  const router = useRouter();
  const [allowPartialPayments, setAllowPartialPayments] = useState(lease.allowPartialPayments);
  const canSetPartialPayments = lease.organizationAllowsPartialPayments;
  const [continueMonthToMonth, setContinueMonthToMonth] = useState(lease.continueMonthToMonthAfterEnd);
  const [date, setDate] = useState(() => {
    if (!lease.endsOn) return "";
    const value = new Date(lease.endsOn);
    if (operation === "renew") value.setUTCDate(value.getUTCDate() + 1);
    return value.toISOString().slice(0, 10);
  });
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [residentsStaying, setResidentsStaying] = useState(false);
  const [agreedStart, setAgreedStart] = useState(false);
  const previousToday = useRef(lease.today);
  const startsOn = lease.startsOn ? new Date(lease.startsOn).toISOString().slice(0, 10) : null;
  const isCancellation = Boolean(
    lease.status === "scheduled" && startsOn && lease.today < startsOn && date && date < startsOn,
  );
  const isLaterEnd = Boolean(
    lease.endsOn && !lease.continueMonthToMonthAfterEnd && date > new Date(lease.endsOn).toISOString().slice(0, 10),
  );
  const hasPendingAmendment = Boolean(
    lease.amendmentEffectiveOn && new Date(lease.amendmentEffectiveOn).toISOString().slice(0, 10) > lease.today,
  );
  const renewalLink = lease.renewal
    ? lease.renewal.status === "draft" && !lease.renewal.archivedAt
      ? getLeaseDraftLink(lease.renewal.leaseDraftKey)
      : getLeaseLink(lease.renewal.id)
    : null;
  const renewGuidance =
    operation === "renew" && !lease.renewal
      ? getRenewalDateGuidance({
          status: lease.status,
          termType: lease.termType,
          endsOn: lease.endsOn,
          startsOn: date,
          today: lease.today,
        })
      : null;
  const isNoticeRenewal = operation === "renew" && lease.status === "notice";
  const isEndedRenewal = operation === "renew" && lease.status === "ended";
  const endBlocked = operation === "terminate" && (Boolean(lease.renewal) || hasPendingAmendment);
  const mutation = useMutation({
    mutationFn: async () => {
      const base = { id: lease.id, expectedRevision: lease.revision };
      if (operation === "edit") {
        await apiClient.leaseOperations.edit.mutate(
          leaseEditInputSchema.parse({
            ...base,
            endsOn: lease.endsOn,
            allowPartialPayments: !allowPartialPayments || canSetPartialPayments ? allowPartialPayments : undefined,
            continueMonthToMonthAfterEnd: continueMonthToMonth,
          }),
        );
      } else if (operation === "renew") {
        if (lease.renewal) return lease.renewal;
        if (renewGuidance?.blockedMessage) throw new Error(renewGuidance.blockedMessage);
        if (isNoticeRenewal && !residentsStaying) throw new Error("Confirm the residents are staying.");
        if (isEndedRenewal && !agreedStart) throw new Error("Confirm the agreed start date.");
        return apiClient.leaseOperations.renew.mutate(leaseRenewInputSchema.parse({ ...base, startsOn: date, reason }));
      } else {
        if (endBlocked) throw new Error("Resolve the linked renewal or pending amendment before recording the end.");
        if (!confirmed) throw new Error("Confirm the final-period policy before terminating.");
        await apiClient.leaseOperations.terminate.mutate(
          leaseTerminateInputSchema.parse({
            ...base,
            endsOn: `${date}T00:00:00.000Z`,
            reason,
            finalPeriodPolicy: "full_period",
          }),
        );
      }
      return null;
    },
    onSuccess: async (renewal) => {
      if (operation !== "renew") toast.success("Lease updated.");
      else if (!lease.renewal) toast.success("Renewal draft ready for review.");
      onClose();
      if (renewal)
        router.push(renewal.status === "draft" ? getLeaseDraftLink(renewal.leaseDraftKey) : getLeaseLink(renewal.id));
      await Promise.all(
        ["leases", "properties", "tenants", "invoices"].map((key) =>
          queryClient.invalidateQueries({ queryKey: [key] }),
        ),
      );
    },
  });
  const pending = mutation.isPending;
  useEffect(() => {
    onPendingChange(pending);
    return () => onPendingChange(false);
  }, [onPendingChange, pending]);
  useEffect(() => {
    if (operation !== "terminate") return;
    if (previousToday.current === lease.today) return;
    previousToday.current = lease.today;
    setConfirmed(false);
  }, [lease.today, operation]);
  const error = mutation.error?.message;
  const canRefreshDetails =
    Boolean(refreshError) ||
    (operation === "terminate" &&
      (endBlocked || Boolean(error && /billing review|protected billing history/i.test(error))));
  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        mutation.mutate();
      }}
    >
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-6">
        {operation === "edit" ? (
          <>
            <p className="text-sm text-parcelis-gray">
              Update payment and continuation settings. Contract dates, rent, deposits, and individual billing
              allocations are preserved. Use Renew Lease to agree new terms or Terminate Lease to record or correct an
              end.
            </p>
            <label className="flex items-center gap-3">
              <Checkbox
                checked={allowPartialPayments}
                disabled={pending || (!canSetPartialPayments && !allowPartialPayments)}
                aria-describedby={canSetPartialPayments ? undefined : `${id}-partial-payments-help`}
                onCheckedChange={(value) => setAllowPartialPayments(value === true)}
              />
              Allow partial payments
            </label>
            {!canSetPartialPayments && (
              <p id={`${id}-partial-payments-help`} className="text-sm text-parcelis-gray">
                {allowPartialPayments
                  ? "Partial payments are off for this organization. Clear this setting to keep them off for this lease if the organization enables them again."
                  : "Enable partial payments in Settings → Leasing → General before turning them on for this lease."}
              </p>
            )}
            {lease.termType === "fixed" && !lease.hasRecordedEnd && !lease.renewal ? (
              <label className="flex items-center gap-3">
                <Checkbox
                  checked={continueMonthToMonth}
                  disabled={pending}
                  onCheckedChange={(value) => setContinueMonthToMonth(value === true)}
                />
                Continue month to month after the fixed term
              </label>
            ) : null}
          </>
        ) : null}
        {operation === "renew" ? (
          <>
            {lease.renewal ? (
              lease.renewal.archivedAt ? (
                <div className="flex flex-col items-start gap-3">
                  <p>
                    The linked renewal is archived
                    {lease.renewal.archivedAt ? ` (archived on ${formatDate(lease.renewal.archivedAt)})` : ""}.
                    Unarchive it from its details before continuing.
                  </p>
                  <Button asChild className="min-w-40" variant="secondary">
                    <Link href={getLeaseLink(lease.renewal.id)}>Open archived renewal</Link>
                  </Button>
                </div>
              ) : (
                <p>
                  A renewal already exists. Continue to its {lease.renewal.status === "draft" ? "draft" : "details"}.
                </p>
              )
            ) : (
              <>
                {!lease.renewalEligibility.allowed && lease.renewalEligibility.reason ? (
                  <p role="alert" className="text-sm text-red-700">
                    {lease.renewalEligibility.reason}
                  </p>
                ) : null}
                {isNoticeRenewal ? (
                  <div className="rounded-md border border-parcelis-border p-4 text-sm">
                    <p className="font-semibold text-parcelis-charcoal">Lease on notice</p>
                    <p className="mt-1 text-parcelis-gray">
                      {lease.termType === "fixed" ? "Fixed term" : "Month-to-month"} · Recorded final day:{" "}
                      {formatDate(lease.endsOn)}
                    </p>
                  </div>
                ) : null}
                {isEndedRenewal ? (
                  <p className="text-sm text-parcelis-gray">Prior lease end date: {formatDate(lease.endsOn)}</p>
                ) : null}
                <p className="text-sm text-parcelis-gray">
                  Review the dates, residents, and billing settings in the renewal draft before creating invoices.
                </p>
                <div>
                  <Label htmlFor={`${id}-date`}>Renewal start date</Label>
                  <Input
                    id={`${id}-date`}
                    type="date"
                    required
                    disabled={pending}
                    value={date}
                    onChange={(event) => {
                      setDate(event.target.value);
                      setAgreedStart(false);
                    }}
                  />
                </div>
                {isNoticeRenewal ? (
                  <label className="flex items-start gap-3">
                    <Checkbox
                      checked={residentsStaying}
                      disabled={pending}
                      onCheckedChange={(value) => setResidentsStaying(value === true)}
                    />
                    <span>The residents are staying under a new lease.</span>
                  </label>
                ) : null}
                {isEndedRenewal ? (
                  <label className="flex items-start gap-3">
                    <Checkbox
                      checked={agreedStart}
                      disabled={pending}
                      onCheckedChange={(value) => setAgreedStart(value === true)}
                    />
                    <span>I confirm the agreed start date is {date ? formatDate(date) : "the selected date"}.</span>
                  </label>
                ) : null}
                {renewGuidance?.blockedMessage ? (
                  <p role="alert" className="text-sm text-red-700">
                    {renewGuidance.blockedMessage}
                  </p>
                ) : null}
                {renewGuidance?.gap ? (
                  <p role="alert" className="rounded-md bg-amber-50 p-3 text-sm text-amber-800">
                    The unit will be vacant from {formatDate(renewGuidance.gap.from)} through{" "}
                    {formatDate(renewGuidance.gap.to)}.
                  </p>
                ) : null}
                {renewGuidance?.backdated && renewGuidance.backdatedAllowed ? (
                  <p role="alert" className="rounded-md bg-amber-50 p-3 text-sm text-amber-800">
                    This start date is in the past. It creates backdated rent charges and needs billing review at
                    finalization.
                  </p>
                ) : null}
                <div>
                  <Label htmlFor={`${id}-reason`}>Renewal reason</Label>
                  <Textarea
                    id={`${id}-reason`}
                    required
                    maxLength={2000}
                    disabled={pending}
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                  />
                </div>
              </>
            )}
          </>
        ) : null}
        {operation === "terminate" ? (
          <>
            <p className="text-sm text-parcelis-gray">
              Record the final day and reason. A lease on notice occupies the unit through its final day. To cancel
              before move-in, select a date before the scheduled start.
            </p>
            {renewalLink ? (
              <p role="alert" className="text-sm text-red-700">
                Resolve the{" "}
                <Link className="underline" href={renewalLink}>
                  linked renewal
                </Link>{" "}
                before changing the lease end.
              </p>
            ) : hasPendingAmendment ? (
              <p role="alert" className="text-sm text-red-700">
                A lease amendment is pending. Resolve it before recording the end.
              </p>
            ) : null}
            <div>
              <Label htmlFor={`${id}-date`}>Last day of lease</Label>
              <Input
                id={`${id}-date`}
                type="date"
                required
                disabled={pending}
                value={date}
                onChange={(event) => {
                  setDate(event.target.value);
                  setConfirmed(false);
                }}
              />
            </div>
            <div>
              <Label htmlFor={`${id}-reason`}>Reason</Label>
              <Textarea
                id={`${id}-reason`}
                required
                maxLength={2000}
                disabled={pending}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
              />
            </div>
            <label className="flex items-start gap-3 rounded-md border border-parcelis-border p-4">
              <Checkbox
                checked={confirmed}
                disabled={pending}
                onCheckedChange={(value) => setConfirmed(value === true)}
              />
              <span>
                {isLaterEnd
                  ? "Review rent for the added periods. Eligible voided rent may be restored, and missing rent may be added."
                  : isCancellation
                    ? "Review all generated rent for this canceled lease. Eligible unissued, unpaid charges will be voided."
                    : "Keep the existing rent charge for the final billing period. Eligible unissued, unpaid rent for later periods will be voided."}{" "}
                If billing history is protected, reconcile the invoice or keep the lease through that billed period.
              </span>
            </label>
          </>
        ) : null}
        {refreshError ? (
          <p role="alert" className="rounded-md bg-red-50 p-3 text-sm text-red-700">
            Could not refresh lease details. {refreshError}
          </p>
        ) : null}
        {canRefreshDetails ? (
          <Button
            className="min-w-40 self-start"
            disabled={pending || refreshing}
            onClick={() => void onRefreshDetails()}
            type="button"
            variant="secondary"
          >
            {refreshing ? "Refreshing…" : "Refresh details"}
          </Button>
        ) : null}
        {error ? (
          <p role="alert" className="rounded-md bg-red-50 p-3 text-sm text-red-700">
            {error}
          </p>
        ) : null}
      </div>
      <DrawerFooter className="flex justify-between gap-3">
        <Button className="min-w-40" disabled={pending} onClick={onClose} type="button" variant="secondary">
          Cancel
        </Button>
        <Button
          className="min-w-40"
          disabled={
            pending ||
            (operation === "terminate" && (!confirmed || endBlocked)) ||
            (operation === "renew" &&
              (Boolean(lease.renewal?.archivedAt) ||
                (!lease.renewal &&
                  (!lease.renewalEligibility.allowed ||
                    Boolean(renewGuidance?.blockedMessage) ||
                    (isNoticeRenewal && !residentsStaying) ||
                    (isEndedRenewal && !agreedStart)))))
          }
          type="submit"
          variant="primary"
        >
          {pending
            ? "Saving…"
            : operation === "renew"
              ? lease.renewal && !lease.renewal.archivedAt
                ? lease.renewal.status === "draft"
                  ? "Resume renewal draft"
                  : "Open renewal"
                : "Continue to renewal"
              : operation === "terminate"
                ? "Confirm termination"
                : "Save changes"}
        </Button>
      </DrawerFooter>
    </form>
  );
}
