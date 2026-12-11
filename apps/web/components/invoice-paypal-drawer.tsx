"use client";

import { Button, Drawer, DrawerContent, DrawerFooter, DrawerHeader, DrawerTitle, Label, Select } from "@parcelis/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { usePathname } from "next/navigation";
import { useCallback, useState } from "react";
import { apiClient, queryKeys } from "./api-client";
import { LoadingState } from "./loading-state";
import { PayPalCheckout, usePayPalCheckout } from "./paypal-checkout";

export function InvoicePayPalDrawer({
  invoiceId,
  recipients,
  onClose,
}: {
  invoiceId: number;
  recipients: Array<{ tenant: { id: number; firstName: string; lastName: string } }>;
  onClose: () => void;
}) {
  const [tenantId, setTenantId] = useState(recipients.length === 1 ? (recipients[0]?.tenant.id ?? null) : null);
  const [copyStatus, setCopyStatus] = useState("");
  const queryClient = useQueryClient();
  const pathname = usePathname();
  const organization = useQuery({
    queryKey: [...queryKeys.organizations.active, pathname],
    queryFn: () => apiClient.organizations.active.query(),
  });
  const canRecover = organization.data?.role === "administrator" || organization.data?.role === "owner";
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
  const recoveryMessage = recovery.isSuccess
    ? recovery.data === "completed"
      ? "PayPal payment recorded."
      : recovery.data === "failed"
        ? "PayPal could not complete the payment."
        : recovery.data
          ? "PayPal is processing the payment."
          : "No PayPal payment is ready to record."
    : null;

  return (
    <Drawer
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DrawerContent aria-label="Make a Payment">
        <DrawerHeader>
          <DrawerTitle>Make a Payment</DrawerTitle>
          <p className="text-sm text-parcelis-gray">
            Open PayPal checkout or share a secure payment link with a tenant.
          </p>
        </DrawerHeader>
        <div className="flex flex-col gap-4 overflow-y-auto px-6 py-2">
          {!token ? (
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
              onClick={() => {
                const copy = navigator.clipboard?.writeText(new URL(`/pay/${token}`, window.location.origin).href);
                if (!copy) {
                  setCopyStatus("Unable to copy the payment link. Try again.");
                  return;
                }
                void copy
                  .then(() => setCopyStatus("Payment link copied. The link expires in seven days."))
                  .catch(() => setCopyStatus("Unable to copy the payment link. Try again."));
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
