"use client";

import { useEffect, useId, useState } from "react";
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
import { leaseEditInputSchema, leaseRenewInputSchema, leaseTerminateInputSchema } from "@parcelis/schemas";
import { apiClient } from "@/components/api-client";
import { LoadingState } from "@/components/loading-state";
import { getLeaseDraftLink, getLeaseLink } from "@/lib/entity-links";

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
}: {
  lease: Lease;
  operation: LeaseOperation;
  onClose: () => void;
  onPendingChange: (pending: boolean) => void;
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
        return apiClient.leaseOperations.renew.mutate(leaseRenewInputSchema.parse({ ...base, startsOn: date, reason }));
      } else {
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
  const error = mutation.error?.message;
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
              allocations are preserved; use a renewal to agree new terms or Terminate to record an earlier end.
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
            {lease.termType === "fixed" && lease.status !== "notice" ? (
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
                  <p>The linked renewal is archived. Unarchive it from its details before continuing.</p>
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
                    onChange={(event) => setDate(event.target.value)}
                  />
                </div>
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
              Record an end date and reason. Future notice ends the lease after its final day through the existing
              lifecycle worker. A scheduled lease can be canceled before move-in.
            </p>
            <div>
              <Label htmlFor={`${id}-date`}>Last day of lease</Label>
              <Input
                id={`${id}-date`}
                type="date"
                required
                disabled={pending}
                value={date}
                onChange={(event) => setDate(event.target.value)}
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
                Keep the existing final-period rent charge. Eligible unissued, unpaid rent for later periods will be
                voided. Resolve any later charges that need billing review before saving the lease end.
              </span>
            </label>
          </>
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
            (operation === "terminate" && !confirmed) ||
            (operation === "renew" && Boolean(lease.renewal?.archivedAt))
          }
          type="submit"
          variant="primary"
        >
          {pending
            ? "Saving…"
            : operation === "renew"
              ? "Continue to renewal"
              : operation === "terminate"
                ? "Confirm termination"
                : "Save changes"}
        </Button>
      </DrawerFooter>
    </form>
  );
}
