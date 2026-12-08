"use client";

import { Button, Card, CardContent, CardHeader } from "@parcelis/ui";
import { payPalConnectionReturnInput } from "@parcelis/schemas";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { usePathname } from "next/navigation";
import Script from "next/script";
import { useEffect, useRef } from "react";
import { apiClient, queryKeys } from "./api-client";
import { LoadingState } from "./loading-state";

export function PayPalSettings() {
  const pathname = usePathname();
  const queryClient = useQueryClient();
  const organization = useQuery({
    queryKey: [...queryKeys.organizations.active, pathname],
    queryFn: () => apiClient.organizations.active.query(),
  });
  const canManage = ["owner", "administrator"].includes(organization.data?.role ?? "");
  const settingsKey = ["paypal", "settings", organization.data?.id] as const;
  const settings = useQuery({
    queryKey: settingsKey,
    queryFn: () => apiClient.paypal.settings.query(),
    enabled: canManage,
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

  if (!canManage) return null;

  const account = settings.data;
  const environment = account?.environment;
  const signupOrigin = environment === "sandbox" ? "https://www.sandbox.paypal.com" : "https://www.paypal.com";
  return (
    <Card>
      <CardHeader>
        <h2 className="font-semibold">PayPal</h2>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {settings.isPending ? <LoadingState label="Loading PayPal settings…" /> : null}
        {settings.error ? (
          <p className="text-sm text-red-700" role="alert">
            {settings.error.message}
          </p>
        ) : null}
        {account ? (
          <>
            <p className="text-sm">
              {!account.configured
                ? "PayPal setup is required for this installation."
                : account.connected
                  ? `PayPal connected${environment === "sandbox" ? " in sandbox mode" : ""}.`
                  : account.started
                    ? "PayPal setup is pending."
                    : "Connect the PayPal account that will receive invoice payments."}
            </p>
            {account.cardsEnabled ? <p className="text-sm">Card payments are enabled.</p> : null}
            {account.configured ? (
              <div className="flex flex-wrap gap-2">
                {account.connected ? null : connect.data ? (
                  <>
                    <Script src={`${signupOrigin}/webapps/merchantboarding/js/lib/lightbox/partner.js`} />
                    <Button asChild className="min-w-40">
                      <a data-paypal-button="true" href={connect.data.url} target="PPFrame" rel="noopener">
                        Continue to PayPal
                      </a>
                    </Button>
                  </>
                ) : (
                  <Button className="min-w-40" disabled={connect.isPending} onClick={() => connect.mutate()}>
                    {connect.isPending ? "Preparing…" : "Connect PayPal"}
                  </Button>
                )}
                <Button
                  className="min-w-40"
                  disabled={refreshing}
                  variant="secondary"
                  onClick={() => refresh(undefined)}
                >
                  {refreshing ? "Checking…" : "Refresh status"}
                </Button>
              </div>
            ) : null}
          </>
        ) : null}
        {connect.error || refreshError ? (
          <p className="text-sm text-red-700" role="alert">
            {(connect.error ?? refreshError)?.message}
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}
