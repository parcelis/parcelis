"use client";

import { centsFromPayPal, payPalUsesWholeUnits, type PayPalCheckoutMethod } from "@parcelis/schemas";
import { Button, Card, CardContent, CardHeader, Input, Label } from "@parcelis/ui";
import Image from "next/image";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { formatCurrency } from "../lib/format";
import { apiClient } from "./api-client";
import { LoadingState } from "./loading-state";

type Checkout = Awaited<ReturnType<typeof apiClient.paypal.checkout.mutate>>;
type PayPalCallbacks = {
  createOrder: () => Promise<string>;
  onClick?: (data: { fundingSource: string }) => void;
  onApprove: (result: { orderID: string }) => Promise<void>;
  onError: () => void;
  onCancel?: () => void;
};
type PayPalButtons = {
  isEligible: () => boolean;
  render: (container: HTMLElement) => Promise<void>;
  close: () => Promise<void>;
};
type PayPalCardField = { render: (container: HTMLElement) => Promise<void> };
type PayPalCardFields = {
  isEligible: () => boolean;
  NumberField: () => PayPalCardField;
  ExpiryField: () => PayPalCardField;
  CVVField: () => PayPalCardField;
  submit: () => Promise<void>;
};
type PayPalSdk = {
  Buttons: (options: PayPalCallbacks & { fundingSource?: string }) => PayPalButtons;
  CardFields?: (options: PayPalCallbacks) => PayPalCardFields;
};

export function usePayPalCheckout(token: string | null) {
  const requestNumber = useRef(0);
  const [state, setState] = useState<{
    token: string;
    invoice?: Checkout;
    error?: string;
    retryable?: boolean;
    loading: boolean;
  }>();

  const refresh = useCallback(async () => {
    if (!token) return false;
    const request = ++requestNumber.current;
    setState((previous) => ({
      token,
      invoice: previous?.token === token ? previous.invoice : undefined,
      loading: true,
    }));
    try {
      const invoice = await apiClient.paypal.checkout.mutate({ token });
      if (requestNumber.current !== request) return false;
      setState({ token, invoice, loading: false });
      return true;
    } catch (error) {
      if (requestNumber.current === request) {
        const message = error instanceof Error ? error.message : "Unable to load this invoice.";
        const terminal =
          message.toLowerCase().includes("invalid") ||
          message.toLowerCase().includes("expired") ||
          message.toLowerCase().includes("not found");
        setState((previous) => {
          const invoice = terminal || previous?.token !== token ? undefined : previous.invoice;
          return {
            token,
            invoice,
            loading: false,
            error: terminal ? message : invoice ? undefined : "Unable to load this invoice. Try again.",
            retryable: !terminal && !invoice,
          };
        });
      }
      return false;
    }
  }, [token]);

  useEffect(() => {
    if (token) void refresh();
    return () => {
      requestNumber.current += 1;
    };
  }, [token, refresh]);

  const current = state?.token === token ? state : undefined;
  return {
    invoice: current?.invoice,
    error: current?.error,
    retryable: current?.retryable,
    loading: current?.loading ?? Boolean(token),
    refresh,
  };
}

function PayPalMethods({
  token,
  invoice,
  amountCents,
  onPayment,
  onRefresh,
}: {
  token: string;
  invoice: Checkout & { checkout: NonNullable<Checkout["checkout"]> };
  amountCents: number;
  onPayment: (orderId: string) => Promise<void>;
  onRefresh: () => Promise<boolean>;
}) {
  const namespace = `parcelisPayPal${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const wallet = useRef<HTMLDivElement>(null);
  const cardNumber = useRef<HTMLDivElement>(null);
  const cardExpiry = useRef<HTMLDivElement>(null);
  const cardCvv = useRef<HTMLDivElement>(null);
  const cardForm = useRef<PayPalCardFields>(null);
  const callbacks = useRef({ amountCents, onPayment, onRefresh });
  useEffect(() => {
    callbacks.current = { amountCents, onPayment, onRefresh };
  }, [amountCents, onPayment, onRefresh]);
  const [ready, setReady] = useState(false);
  const [cardsReady, setCardsReady] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);

  const { clientId, merchantId, attributionId, cardsEnabled, payPalEnabled, venmoEnabled, creditEnabled, environment } =
    invoice.checkout;
  const { currency, balanceCents } = invoice;
  useEffect(() => {
    let active = true;
    let script: HTMLScriptElement | undefined;
    const buttons: PayPalButtons[] = [];
    cardForm.current = null;
    setReady(false);
    setCardsReady(false);
    const walletContainer = wallet.current;
    const numberContainer = cardNumber.current;
    const expiryContainer = cardExpiry.current;
    const cvvContainer = cardCvv.current;

    function createCallbacks(method: "wallet" | "card"): PayPalCallbacks {
      let selectedMethod: PayPalCheckoutMethod = method;
      return {
        onClick: ({ fundingSource }) => {
          if (method === "wallet") selectedMethod = fundingSource === "venmo" ? "venmo" : method;
        },
        createOrder: async () => {
          if (!active) throw new Error("Checkout closed.");
          setError("");
          try {
            return (
              await apiClient.paypal.createOrder.mutate({
                token,
                amountCents: callbacks.current.amountCents,
                invoiceBalanceCents: balanceCents,
                method: selectedMethod,
              })
            ).orderId;
          } catch (error) {
            if (active) setError(error instanceof Error ? error.message : "Unable to start the payment.");
            throw error;
          }
        },
        onApprove: async ({ orderID }) => {
          await callbacks.current.onPayment(orderID);
        },
        onError: () => {
          if (active) setError((message) => message || "PayPal checkout could not complete. Please try again.");
        },
        onCancel: () => {
          if (active) setError("");
        },
      };
    }

    async function load() {
      const clientToken = cardsEnabled ? await apiClient.paypal.cardToken.mutate({ token }).catch(() => null) : null;
      if (!active || !walletContainer) return;
      const url = new URL("https://www.paypal.com/sdk/js");
      const venmoAvailable = venmoEnabled && currency === "USD";
      const disabledFunding = [
        "paylater",
        "credit",
        ...(cardsEnabled || !creditEnabled ? ["card"] : []),
        ...(!venmoAvailable ? ["venmo"] : []),
      ];
      const components = ["buttons"];
      if (!payPalEnabled) components.push("funding-eligibility");
      if (clientToken) components.push("card-fields");
      url.search = new URLSearchParams({
        "client-id": clientId,
        "merchant-id": merchantId,
        currency,
        intent: "capture",
        components: components.join(","),
        "disable-funding": disabledFunding.join(","),
      }).toString();
      if (venmoAvailable) {
        url.searchParams.set("enable-funding", "venmo");
        if (environment === "sandbox") url.searchParams.set("buyer-country", "US");
      }
      script = document.createElement("script");
      script.src = url.href;
      script.async = true;
      script.referrerPolicy = "origin";
      script.dataset.namespace = namespace;
      script.dataset.partnerAttributionId = attributionId;
      if (clientToken) script.dataset.clientToken = clientToken;

      await new Promise<void>((resolve, reject) => {
        if (!script) return;
        const onLoad = () => {
          script?.removeEventListener("load", onLoad);
          script?.removeEventListener("error", onError);
          resolve();
        };
        const onError = () => {
          script?.removeEventListener("load", onLoad);
          script?.removeEventListener("error", onError);
          reject(new Error("Unable to load PayPal."));
        };
        script.addEventListener("load", onLoad, { once: true });
        script.addEventListener("error", onError, { once: true });
        document.head.appendChild(script);
      });
      if (!active) return;

      const sdk = (window as unknown as Record<string, PayPalSdk | undefined>)[namespace];
      if (!sdk) throw new Error("PayPal checkout is unavailable.");
      const fundingSources = payPalEnabled
        ? [undefined]
        : [
            ...(venmoAvailable ? ["venmo"] : []),
            ...(creditEnabled && !cardsEnabled ? ["card"] : []),
          ];
      for (const fundingSource of fundingSources) {
        if (!active) return;
        const button = sdk.Buttons({ ...createCallbacks("wallet"), ...(fundingSource ? { fundingSource } : {}) });
        if (!button.isEligible()) continue;
        const container = document.createElement("div");
        walletContainer.appendChild(container);
        buttons.push(button);
        await button.render(container);
      }
      if (!active) return;

      if (clientToken && sdk.CardFields && numberContainer && expiryContainer && cvvContainer) {
        const form = sdk.CardFields(createCallbacks("card"));
        if (form.isEligible()) {
          try {
            await Promise.all([
              form.NumberField().render(numberContainer),
              form.ExpiryField().render(expiryContainer),
              form.CVVField().render(cvvContainer),
            ]);
            if (active) {
              cardForm.current = form;
              setCardsReady(true);
            }
          } catch {
            if (!buttons.length) throw new Error("Unable to load the card form.");
          }
        }
      }
      if (!active) return;
      if (!buttons.length && !cardForm.current) throw new Error("No payment method is available.");
      setReady(true);
    }

    void load().catch((error: unknown) => {
      if (active) setError(error instanceof Error ? error.message : "Unable to load PayPal.");
    });
    return () => {
      active = false;
      for (const button of buttons) void button.close().catch(() => {});
      walletContainer?.replaceChildren();
      numberContainer?.replaceChildren();
      expiryContainer?.replaceChildren();
      cvvContainer?.replaceChildren();
      cardForm.current = null;
      script?.remove();
      delete (window as unknown as Record<string, PayPalSdk | undefined>)[namespace];
    };
  }, [
    attributionId,
    balanceCents,
    cardsEnabled,
    creditEnabled,
    clientId,
    currency,
    environment,
    merchantId,
    namespace,
    payPalEnabled,
    token,
    venmoEnabled,
    version,
  ]);

  return (
    <div className="flex flex-col gap-3">
      {!ready && !error ? <LoadingState label="Loading payment options…" /> : null}
      <div ref={wallet} className="flex flex-col gap-2 scheme-light" />
      <form
        className={cardsReady ? "flex flex-col gap-3" : "h-0 overflow-hidden"}
        aria-hidden={!cardsReady}
        inert={!cardsReady}
        onSubmit={(event) => {
          event.preventDefault();
          if (!cardForm.current) return;
          setSubmitting(true);
          setError("");
          void cardForm.current
            .submit()
            .catch(() => setError((message) => message || "Check the card details and try again."))
            .finally(() => setSubmitting(false));
        }}
      >
        <div>
          <p className="mb-1 text-sm font-medium">Card number</p>
          <div className="min-h-11 rounded-md border border-parcelis-border bg-white" ref={cardNumber} />
        </div>
        <div className="flex gap-3">
          <div className="min-w-0 flex-1">
            <p className="mb-1 text-sm font-medium">Expiration</p>
            <div className="min-h-11 rounded-md border border-parcelis-border bg-white" ref={cardExpiry} />
          </div>
          <div className="min-w-0 flex-1">
            <p className="mb-1 text-sm font-medium">Security code</p>
            <div className="min-h-11 rounded-md border border-parcelis-border bg-white" ref={cardCvv} />
          </div>
        </div>
        <Button className="min-w-40 self-end" disabled={!cardsReady || submitting} type="submit">
          {submitting ? "Processing…" : `Pay ${formatCurrency(amountCents, currency)}`}
        </Button>
      </form>
      {error ? (
        <p className="text-sm text-red-700" role="alert">
          {error}
        </p>
      ) : null}
      {error ? (
        <Button
          type="button"
          variant="secondary"
          onClick={() => {
            setError("");
            setReady(false);
            setCardsReady(false);
            setVersion((current) => current + 1);
            void callbacks.current.onRefresh();
          }}
        >
          Refresh payment options
        </Button>
      ) : null}
    </div>
  );
}

export function PayPalCheckout({
  token,
  invoice,
  refresh,
  onPaid,
  showSummary = true,
}: {
  token: string;
  invoice: Checkout;
  refresh: () => Promise<boolean>;
  onPaid?: () => void;
  showSummary?: boolean;
}) {
  const [confirmationError, setConfirmationError] = useState<{ orderId: string; message: string } | null>(null);
  const [awaitingRefresh, setAwaitingRefresh] = useState<{ completed: boolean }>();
  const [confirming, setConfirming] = useState(false);
  const [customAmount, setCustomAmount] = useState<{ balanceCents: number; value: string }>();
  const amountId = useId();
  const { order, checkout, balanceCents, currency, allowPartialPayments } = invoice;
  const wholeUnits = payPalUsesWholeUnits(currency);
  const paymentAmount =
    allowPartialPayments && customAmount?.balanceCents === balanceCents
      ? customAmount.value
      : (balanceCents / 100).toFixed(wholeUnits ? 0 : 2);
  const amountCents = centsFromPayPal(paymentAmount.trim().replace(/^\./, "0."));
  const validAmount =
    amountCents !== null && amountCents > 0 && amountCents <= balanceCents && (!wholeUnits || amountCents % 100 === 0);
  const pending = order?.status === "capturing" || order?.status === "pending";
  const confirm = useCallback(
    async (orderId: string) => {
      setConfirming(true);
      setConfirmationError(null);
      setAwaitingRefresh(undefined);
      try {
        const { status } = await apiClient.paypal.confirm.mutate({ token, orderId });
        if (status === "completed" || status === "pending" || status === "capturing") {
          setAwaitingRefresh({ completed: status === "completed" });
        }
        if (status === "failed")
          setConfirmationError({ orderId, message: "PayPal could not complete the payment. Try again." });
      } catch {
        setConfirmationError({
          orderId,
          message: "Unable to confirm the payment. Check its status before paying again.",
        });
      } finally {
        if (await refresh()) setAwaitingRefresh(undefined);
        setConfirming(false);
      }
    },
    [refresh, token],
  );

  useEffect(() => {
    if (order?.status === "completed") onPaid?.();
  }, [onPaid, order?.id, order?.status]);

  const shouldPoll = Boolean(pending || checkout || invoice.processing || awaitingRefresh) && !confirming;
  useEffect(() => {
    if (!shouldPoll) return;
    let active = true;
    let timer: number;

    function schedulePoll() {
      timer = window.setTimeout(async () => {
        const refreshed = await refresh();
        if (active) {
          if (refreshed) setAwaitingRefresh(undefined);
          schedulePoll();
        }
      }, 5000);
    }

    schedulePoll();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [refresh, shouldPoll]);

  return (
    <div className="flex flex-col gap-4">
      {checkout?.environment === "sandbox" ? <p className="text-sm font-medium">PayPal sandbox test payment</p> : null}
      {showSummary ? (
        <dl className="flex flex-col gap-2 rounded-md border border-parcelis-border p-4 text-sm">
          <div className="flex justify-between gap-2">
            <dt>Invoice</dt>
            <dd className="font-medium">{invoice.invoiceNumber}</dd>
          </div>
          <div className="flex justify-between gap-2">
            <dt>Pay to</dt>
            <dd className="text-right font-medium">{invoice.recipientName}</dd>
          </div>
          <div className="flex justify-between gap-2">
            <dt>Balance due</dt>
            <dd className="font-medium">{formatCurrency(invoice.balanceCents, invoice.currency)}</dd>
          </div>
        </dl>
      ) : null}
      {!awaitingRefresh && order?.status === "completed" ? (
        <div className="flex flex-col gap-1 text-sm" role="status">
          <p className="font-semibold">Payment received</p>
          <p>{formatCurrency(order.amountCents, invoice.currency)} paid through PayPal.</p>
          {order.captureId ? <p>PayPal receipt {order.captureId}</p> : null}
        </div>
      ) : null}
      {order?.status === "reversed" || order?.status === "partially_refunded" ? (
        <p className="text-sm" role="status">
          PayPal {order.status === "reversed" ? "returned" : "partially refunded"} your payment.
        </p>
      ) : null}
      {confirmationError && !(order?.id === confirmationError.orderId && order.status === "completed") ? (
        <p className="text-sm text-red-700" role="alert">
          {confirmationError.message}
        </p>
      ) : null}
      {confirming ? (
        <LoadingState label="Confirming payment…" />
      ) : awaitingRefresh ? (
        <p className="text-sm" role="status">
          {awaitingRefresh.completed ? "Payment received. Updating the invoice balance…" : "PayPal is processing your payment."}
        </p>
      ) : pending ? (
        <p className="text-sm" role="status">
          PayPal is processing your {formatCurrency(order.amountCents, currency)} payment.
        </p>
      ) : checkout ? (
        <>
          {allowPartialPayments ? (
            <div className="flex flex-col gap-2">
              <Label htmlFor={amountId}>Amount to pay ({currency})</Label>
              <Input
                aria-invalid={!validAmount}
                aria-describedby={`${amountId}-details`}
                id={amountId}
                inputMode={wholeUnits ? "numeric" : "decimal"}
                value={paymentAmount}
                onChange={(event) => setCustomAmount({ balanceCents, value: event.target.value })}
              />
              <p
                className={validAmount ? "text-sm text-parcelis-gray" : "text-sm text-red-700 dark:text-red-300"}
                id={`${amountId}-details`}
                aria-live="polite"
              >
                {validAmount
                  ? amountCents < balanceCents
                    ? `${formatCurrency(balanceCents - amountCents, currency)} will remain due.`
                    : "You can enter a smaller amount."
                  : `Enter ${wholeUnits ? "a whole amount" : "an amount"} from ${formatCurrency(wholeUnits ? 100 : 1, currency)} to ${formatCurrency(balanceCents, currency)}.`}
              </p>
            </div>
          ) : null}
          {validAmount ? (
            <PayPalMethods
              token={token}
              invoice={{ ...invoice, checkout }}
              amountCents={amountCents}
              onPayment={confirm}
              onRefresh={refresh}
            />
          ) : null}
        </>
      ) : order?.status !== "completed" ? (
        <p className="text-sm" role="status">
          {invoice.invoiceStatus === "void"
            ? "This invoice was canceled."
            : invoice.balanceCents === 0
              ? "This invoice is paid."
              : invoice.processing
                ? "A payment is already in progress."
                : "Online payment is unavailable."}
        </p>
      ) : null}
    </div>
  );
}

export function TenantPayPalInvoice({ token }: { token: string }) {
  const { invoice, loading, error, retryable, refresh } = usePayPalCheckout(token);
  return (
    <main className="relative min-h-dvh bg-parcelis-porcelain px-4 py-8 text-parcelis-charcoal dark:bg-[#071b2f] dark:text-white sm:px-6 sm:py-14">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-[url('/brand/parcelis-light-background.svg')] bg-cover bg-center opacity-25 dark:bg-[url('/brand/parcelis-dark-background.svg')]"
      />
      <div className="relative mx-auto flex w-full max-w-lg flex-col gap-7">
        <header>
          <Image
            alt="Parcelis"
            className="h-auto w-40 dark:hidden"
            src="/brand/parcelis-fullmark-light.svg"
            width={9792}
            height={2500}
          />
          <Image
            alt="Parcelis"
            className="hidden h-auto w-40 dark:block"
            src="/brand/parcelis-fullmark-dark.svg"
            width={9792}
            height={2500}
          />
        </header>
        <Card className="border-t-2 border-t-parcelis-green dark:bg-parcelis-slate" aria-labelledby="payment-title">
          <CardHeader className="flex flex-col gap-5 px-5 py-6 sm:px-7">
            <h1 id="payment-title" className="text-xl font-semibold sm:text-2xl">
              {invoice ? `Invoice ${invoice.invoiceNumber}` : "Invoice payment"}
            </h1>
            {invoice ? (
              <dl className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
                <div className="min-w-0">
                  <dt className="text-sm text-parcelis-gray">Pay to</dt>
                  <dd className="break-words font-medium">{invoice.recipientName}</dd>
                </div>
                <div className="shrink-0 sm:text-right">
                  <dt className="text-sm text-parcelis-gray">Balance due</dt>
                  <dd className="text-3xl font-semibold tracking-tight tabular-nums">
                    {formatCurrency(invoice.balanceCents, invoice.currency)}
                  </dd>
                </div>
              </dl>
            ) : null}
          </CardHeader>
          <CardContent className="flex flex-col gap-4 px-5 py-6 sm:px-7">
            {loading && !invoice ? <LoadingState label="Loading invoice…" /> : null}
            {error ? (
              <p role="alert" className="text-sm text-red-700 dark:text-red-300">
                {error}
              </p>
            ) : null}
            {retryable ? (
              <Button type="button" variant="secondary" className="min-w-40 self-start" onClick={() => void refresh()}>
                Retry
              </Button>
            ) : null}
            {invoice ? <PayPalCheckout token={token} invoice={invoice} refresh={refresh} showSummary={false} /> : null}
          </CardContent>
        </Card>
      </div>
    </main>
  );
}
