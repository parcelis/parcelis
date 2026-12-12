"use client";

import { Button, Drawer, DrawerContent, DrawerFooter, DrawerHeader, DrawerTitle, Input, Label, Select } from "@parcelis/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { apiClient } from "./api-client";
import { LoadingState } from "./loading-state";
import { PayPalCheckout, usePayPalCheckout } from "./paypal-checkout";

function getRecoveryMessage(status: string | null) {
  switch (status) {
    case "completed":
      return "PayPal payment recorded.";
    case "failed":
      return "PayPal could not complete the payment.";
    case "partially_refunded":
      return "PayPal partially refunded the payment.";
    case "reversed":
      return "PayPal fully refunded or reversed the payment.";
    case "created":
    case "capturing":
    case "pending":
      return "PayPal is processing the payment.";
    default:
      return "No PayPal payment is ready to record.";
  }
}

export function InvoicePayPalDrawer({
  invoiceId,
  recipients,
  canRecover,
  statusOnly,
  onClose,
}: {
  invoiceId: number;
  recipients: Array<{ tenant: { id: number; firstName: string; lastName: string } }>;
  canRecover: boolean;
  statusOnly: boolean;
  onClose: () => void;
}) {
  const [tenantId, setTenantId] = useState(recipients.length === 1 ? (recipients[0]?.tenant.id ?? null) : null);
  const [copyStatus, setCopyStatus] = useState("");
  const [manualLink, setManualLink] = useState("");
  const queryClient = useQueryClient();
  const createLink = useMutation({
    mutationFn: (id: number) => apiClient.paypal.createLink.mutate({ invoiceId, tenantId: id }),
  });
  const token = createLink.data?.token ?? null;
  const { invoice, loading, error, retryable, refresh } = usePayPalCheckout(token);
  const onPaid = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ["invoices"] });
    void queryClient.invalidateQueries({ queryKey: ["activityEvents"] });
    void queryClient.invalidateQueries({ queryKey: ["properties", "list"] });
  }, [queryClient]);
  const recovery = useMutation({
    mutationFn: () => apiClient.paypal.recoverPayment.mutate({ invoiceId }),
    onSuccess: async () => {
      onPaid();
      await refresh();
    },
  });
  const recoveryMessage = recovery.isSuccess ? getRecoveryMessage(recovery.data) : null;
  const title = statusOnly ? "Check PayPal status" : "Make a Payment";

  return (
    <Drawer
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DrawerContent aria-label={title}>
        <DrawerHeader>
          <DrawerTitle>{title}</DrawerTitle>
          <p className="text-sm text-parcelis-gray">
            {statusOnly
              ? "Check for an existing PayPal payment on this invoice."
              : "Open PayPal checkout or share a secure payment link with a tenant."}
          </p>
        </DrawerHeader>
        <div className="flex flex-col gap-4 overflow-y-auto px-6 py-2">
          {!token && !statusOnly ? (
            <form
              className="flex flex-col gap-3"
              onSubmit={(event) => {
                event.preventDefault();
                if (tenantId) createLink.mutate(tenantId);
              }}
            >
              <Label className="flex flex-col items-start gap-2">
                Tenant
                <Select
                  className="w-full"
                  disabled={createLink.isPending}
                  value={tenantId ?? ""}
                  onChange={(event) => setTenantId(Number(event.target.value) || null)}
                >
                  <option value="">Select a tenant</option>
                  {recipients.map(({ tenant }) => (
                    <option key={tenant.id} value={tenant.id}>
                      {tenant.firstName} {tenant.lastName}
                    </option>
                  ))}
                </Select>
              </Label>
              <Button className="min-w-40 self-end" disabled={!tenantId || createLink.isPending} type="submit">
                {createLink.isPending ? "Preparing…" : "Continue"}
              </Button>
            </form>
          ) : null}
          {token && invoice ? (
            <PayPalCheckout token={token} invoice={invoice} refresh={refresh} onPaid={onPaid} />
          ) : null}
          {recovery.error ? (
            <p className="text-sm text-red-700" role="alert">
              {recovery.error.message}
            </p>
          ) : null}
          {recoveryMessage ? (
            <p className="text-sm" role="status">
              {recoveryMessage}
            </p>
          ) : null}
          {token && !invoice && loading ? <LoadingState label="Loading invoice…" /> : null}
          {createLink.error || error ? (
            <p className="text-sm text-red-700" role="alert">
              {createLink.error?.message ?? error}
            </p>
          ) : null}
          {retryable ? (
            <Button type="button" variant="secondary" className="min-w-40 self-start" onClick={() => void refresh()}>
              Retry
            </Button>
          ) : null}
          {copyStatus ? (
            <p className="text-sm" role="status">
              {copyStatus}
            </p>
          ) : null}
          {manualLink ? (
            <Label className="flex flex-col gap-2">
              Payment link
              <Input value={manualLink} readOnly onFocus={(event) => event.currentTarget.select()} />
            </Label>
          ) : null}
        </div>
        <DrawerFooter className="flex flex-wrap justify-around gap-2">
          <Button className="min-w-40" variant="secondary" onClick={onClose}>
            Close
          </Button>
          {canRecover && (!invoice || invoice.balanceCents > 0) ? (
            <Button
              className="min-w-40"
              disabled={recovery.isPending}
              variant="secondary"
              onClick={() => recovery.mutate()}
            >
              {recovery.isPending ? "Checking…" : "Check PayPal status"}
            </Button>
          ) : null}
          {token && invoice?.checkout ? (
            <Button
              className="min-w-40"
              variant="secondary"
              onClick={async () => {
                const url = new URL(`/pay/${token}`, window.location.origin).href;
                try {
                  await navigator.clipboard.writeText(url);
                  setCopyStatus("Payment link copied. The link expires in seven days.");
                  setManualLink("");
                } catch {
                  setCopyStatus("Unable to copy automatically. Select and copy the payment link below.");
                  setManualLink(url);
                }
              }}
            >
              Copy payment link
            </Button>
          ) : null}
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  );
}
