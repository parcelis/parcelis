"use client";

import {
  Badge,
  Button,
  Card,
  Checkbox,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@parcelis/ui";
import { payPalConnectionReturnInput } from "@parcelis/schemas";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Script from "next/script";
import { useEffect, useRef, useState } from "react";
import { apiClient } from "./api-client";
import { LoadingState } from "./loading-state";

export function PayPalSettings({ organizationId }: { organizationId: number }) {
  const [selected, setSelected] = useState(false);
  const queryClient = useQueryClient();
  const settingsKey = ["paypal", "settings", organizationId] as const;
  const settings = useQuery({
    queryKey: settingsKey,
    queryFn: () => apiClient.paypal.settings.query(),
  });
  const connect = useMutation({
    mutationFn: () => apiClient.paypal.connect.mutate(),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["paypal"] }),
  });
  const {
    mutate: refresh,
    isPending: refreshing,
    error: refreshError,
  } = useMutation({
    mutationFn: (input: Parameters<typeof apiClient.paypal.refresh.mutate>[0]) =>
      apiClient.paypal.refresh.mutate(input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["paypal"] }),
  });
  const returned = useRef(false);
  useEffect(() => {
    if (
      !returned.current &&
      settings.data?.configured &&
      new URLSearchParams(window.location.search).get("paypal") === "return"
    ) {
      returned.current = true;
      const params = new URLSearchParams(window.location.search);
      const result = payPalConnectionReturnInput.safeParse({
        trackingId: params.get("merchantId"),
        merchantId: params.get("merchantIdInPayPal"),
      });
      refresh(result.data);
    }
  }, [settings.data?.configured, refresh]);

  const account = settings.data;
  const environment = account?.environment;
  const status = !account?.configured
    ? "Setup required"
    : account.connected
      ? "Connected"
      : account.started
        ? "Pending"
        : "Not connected";
  const signupOrigin = environment === "sandbox" ? "https://www.sandbox.paypal.com" : "https://www.paypal.com";
  const error = settings.error ?? connect.error ?? refreshError;

  return (
    <Card>
      <Table aria-label="Connected accounts">
        <TableHeader className="bg-parcelis-porcelain text-parcelis-gray">
          <TableRow>
            <TableHead scope="col" className="w-12">
              <Checkbox
                aria-label="Select all accounts"
                checked={Boolean(account) && selected}
                disabled={!account}
                onCheckedChange={(checked) => setSelected(checked === true)}
              />
            </TableHead>
            <TableHead scope="col">Label</TableHead>
            <TableHead scope="col">Status</TableHead>
            <TableHead scope="col" className="whitespace-nowrap">
              Test Mode
            </TableHead>
            <TableHead scope="col" className="text-right">
              Actions
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {settings.isPending ? (
            <TableRow>
              <TableCell colSpan={5}>
                <LoadingState label="Loading PayPal settings…" />
              </TableCell>
            </TableRow>
          ) : null}
          {account ? (
            <TableRow className={selected ? "bg-parcelis-green/10" : "hover:bg-parcelis-porcelain/60"}>
              <TableCell>
                <Checkbox
                  aria-label="Select PayPal"
                  checked={selected}
                  onCheckedChange={(checked) => setSelected(checked === true)}
                />
              </TableCell>
              <TableCell className="font-medium">
                PayPal
                {account.cardsEnabled ? (
                  <p className="mt-1 text-xs font-normal text-parcelis-gray">Card payments enabled</p>
                ) : null}
              </TableCell>
              <TableCell>
                <Badge className="whitespace-nowrap" variant={account.connected ? "default" : "secondary"}>
                  {status}
                </Badge>
              </TableCell>
              <TableCell>{environment ? (environment === "sandbox" ? "Enabled" : "Disabled") : "—"}</TableCell>
              <TableCell>
                {account.configured ? (
                  <div className="flex justify-end gap-2 whitespace-nowrap">
                    {account.connected ? null : connect.data ? (
                      <>
                        <Script src={`${signupOrigin}/webapps/merchantboarding/js/lib/lightbox/partner.js`} />
                        <Button asChild size="sm">
                          <a data-paypal-button="true" href={connect.data.url} target="PPFrame" rel="noopener">
                            Continue to PayPal
                          </a>
                        </Button>
                      </>
                    ) : (
                      <Button size="sm" disabled={connect.isPending} onClick={() => connect.mutate()}>
                        {connect.isPending ? "Preparing…" : "Connect PayPal"}
                      </Button>
                    )}
                    <Button size="sm" disabled={refreshing} variant="secondary" onClick={() => refresh(undefined)}>
                      {refreshing ? "Checking…" : "Refresh status"}
                    </Button>
                  </div>
                ) : null}
              </TableCell>
            </TableRow>
          ) : null}
          {error ? (
            <TableRow>
              <TableCell colSpan={5}>
                <p className="text-sm text-red-700" role="alert">
                  {error.message}
                </p>
              </TableCell>
            </TableRow>
          ) : null}
        </TableBody>
      </Table>
    </Card>
  );
}
