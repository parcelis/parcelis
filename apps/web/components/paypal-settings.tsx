"use client";

import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Badge,
  Button,
  Card,
  CardHeader,
  Checkbox,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Label,
  Select,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@parcelis/ui";
import { payPalConnectionReturnInput } from "@parcelis/schemas";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, EllipsisVertical, Filter, LoaderCircle, Pencil, Plus, RefreshCw, Trash2 } from "lucide-react";
import Script from "next/script";
import { useEffect, useId, useRef, useState } from "react";
import { FaPaypal } from "react-icons/fa";
import { apiClient } from "./api-client";
import { LoadingState } from "./loading-state";
import { PayPalGatewayDrawer } from "./paypal-gateway-drawer";

const initialFilters = { status: "", testMode: "" };

export function PayPalSettings({ organizationId }: { organizationId: number }) {
  const providerStatusId = useId();
  const [selected, setSelected] = useState(false);
  const [isFilterOpen, setIsFilterOpen] = useState(false);
  const [draftFilters, setDraftFilters] = useState(initialFilters);
  const [appliedFilters, setAppliedFilters] = useState(initialFilters);
  const [isEditOpen, setIsEditOpen] = useState(false);
  const [pendingAction, setPendingAction] = useState<{ action: "archive" | "delete"; gatewayId: string }>();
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
  const lifecycle = useMutation({
    mutationFn: ({ action, gatewayId }: NonNullable<typeof pendingAction>) =>
      apiClient.paypal[action].mutate({ gatewayId }),
    onSuccess: async () => {
      connect.reset();
      setSelected(false);
      setPendingAction(undefined);
      await queryClient.invalidateQueries({ queryKey: ["paypal"] });
    },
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
      if (result.success) refresh(result.data);
    }
  }, [settings.data?.configured, refresh]);

  const account = settings.data;
  const gatewayLabel = account?.friendlyName?.trim() || "PayPal";
  const environment = account?.environment;
  const gatewayEnvironment = account?.gatewayEnvironment;
  const canUseGateway = account?.configured && gatewayEnvironment === environment && !account.archived;
  const status = account?.archived
    ? "Archived"
    : account?.connected
      ? "Connected"
      : canUseGateway
        ? "Pending"
        : "Unavailable";
  const signupOrigin = environment === "sandbox" ? "https://www.sandbox.paypal.com" : "https://www.paypal.com";
  const matchesFilters =
    (!appliedFilters.status || appliedFilters.status === status) &&
    (!appliedFilters.testMode || appliedFilters.testMode === gatewayEnvironment);
  const activeFilterCount = Object.values(appliedFilters).filter(Boolean).length;
  const gatewayId = account?.gatewayId;
  const hasActiveGateway = Boolean(gatewayId && canUseGateway);
  const onboardingUrl =
    canUseGateway && !account?.connected && gatewayId === connect.data?.gatewayId ? connect.data?.url : undefined;
  const showAccount = Boolean(gatewayId) && matchesFilters;
  const error = settings.error ?? connect.error ?? refreshError;
  const deleting = pendingAction?.action === "delete";

  function selectPayPal() {
    if (connect.isPending || lifecycle.isPending) return;
    if (!account?.configured || hasActiveGateway) {
      setIsEditOpen(true);
      return;
    }
    connect.mutate();
  }

  function applyFilters(filters: typeof initialFilters) {
    setDraftFilters(filters);
    setAppliedFilters(filters);
    setSelected(false);
    setIsFilterOpen(false);
  }

  return (
    <>
      <Card>
        <CardHeader className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              aria-expanded={isFilterOpen}
              onClick={() => {
                setDraftFilters(appliedFilters);
                setIsFilterOpen((open) => !open);
              }}
            >
              <Filter className="h-4 w-4" />
              Filters{activeFilterCount > 0 ? ` (${activeFilterCount})` : ""}
            </Button>
            <Dialog>
              <DialogTrigger asChild>
                <Button type="button" className="min-w-40" variant={onboardingUrl ? "secondary" : "primary"}>
                  {connect.isPending ? (
                    <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
                  ) : (
                    <Plus className="h-4 w-4" aria-hidden="true" />
                  )}
                  Add Gateway
                </Button>
              </DialogTrigger>
              <DialogContent className="w-[calc(100%-2rem)] max-w-sm">
                <DialogHeader>
                  <DialogTitle>Add Gateway</DialogTitle>
                  <DialogDescription>Choose a payment provider.</DialogDescription>
                </DialogHeader>
                <div className="relative flex items-center">
                  <DialogClose asChild>
                    <Button
                      type="button"
                      variant="secondary"
                      className={`h-auto w-full justify-start gap-3 px-4 py-3 text-left ${account?.connected ? "pr-28" : ""}`}
                      aria-describedby={account?.connected ? providerStatusId : undefined}
                      disabled={connect.isPending || lifecycle.isPending}
                      onClick={selectPayPal}
                    >
                      <FaPaypal aria-hidden="true" className="size-8 shrink-0 text-[#003087]" />
                      <span className="flex min-w-0 flex-col gap-0.5">
                        <span>PayPal</span>
                        <span className="text-xs font-normal text-parcelis-gray">
                          {hasActiveGateway ? "Manage existing gateway" : "Connect a PayPal gateway"}
                        </span>
                      </span>
                    </Button>
                  </DialogClose>
                  {account?.connected ? (
                    <Badge id={providerStatusId} className="pointer-events-none absolute right-4">
                      Connected
                    </Badge>
                  ) : null}
                </div>
              </DialogContent>
            </Dialog>
            {onboardingUrl ? (
              <div>
                <Script src={`${signupOrigin}/webapps/merchantboarding/js/lib/lightbox/partner.js`} />
                <Button asChild className="min-w-40">
                  <a data-paypal-button="true" href={onboardingUrl} target="PPFrame" rel="noopener">
                    Continue to PayPal
                  </a>
                </Button>
              </div>
            ) : null}
          </div>
          {isFilterOpen ? (
            <div className="ml-auto w-full max-w-sm rounded-lg border border-parcelis-border bg-white p-5 shadow-lg">
              <div className="flex flex-col gap-4 sm:flex-row">
                <div className="flex min-w-0 flex-1 flex-col gap-2">
                  <Label htmlFor="gateway-status-filter">Status</Label>
                  <Select
                    id="gateway-status-filter"
                    value={draftFilters.status}
                    onChange={(event) => setDraftFilters({ ...draftFilters, status: event.target.value })}
                  >
                    <option value="">All statuses</option>
                    <option>Connected</option>
                    <option>Pending</option>
                    <option>Archived</option>
                    <option>Unavailable</option>
                  </Select>
                </div>
                <div className="flex min-w-0 flex-1 flex-col gap-2">
                  <Label htmlFor="gateway-test-mode-filter">Test Mode</Label>
                  <Select
                    id="gateway-test-mode-filter"
                    value={draftFilters.testMode}
                    onChange={(event) => setDraftFilters({ ...draftFilters, testMode: event.target.value })}
                  >
                    <option value="">All modes</option>
                    <option value="sandbox">Enabled</option>
                    <option value="live">Disabled</option>
                  </Select>
                </div>
              </div>
              <div className="mt-5 flex items-center justify-between gap-2 border-t border-parcelis-border pt-4">
                <Button
                  type="button"
                  variant="ghost"
                  className="text-red-600 hover:underline"
                  onClick={() => applyFilters(initialFilters)}
                >
                  Clear Filters
                </Button>
                <Button type="button" onClick={() => applyFilters(draftFilters)}>
                  Apply Filters
                </Button>
              </div>
            </div>
          ) : null}
        </CardHeader>
        <Table aria-label="Connected accounts" className="[&_td]:px-2 [&_th]:px-2 sm:[&_td]:px-4 sm:[&_th]:px-4">
          <TableHeader className="bg-parcelis-porcelain text-parcelis-gray">
            <TableRow>
              <TableHead scope="col" className="w-10 sm:w-12">
                <Checkbox
                  aria-label="Select all accounts"
                  checked={showAccount && selected}
                  disabled={!showAccount}
                  onCheckedChange={(checked) => setSelected(checked === true)}
                />
              </TableHead>
              <TableHead scope="col">Label</TableHead>
              <TableHead scope="col">Status</TableHead>
              <TableHead scope="col" className="whitespace-nowrap">
                Test Mode
              </TableHead>
              <TableHead scope="col" className="text-right">
                <span className="sr-only sm:not-sr-only">Actions</span>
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
            {account && gatewayId && matchesFilters ? (
              <TableRow className={selected ? "bg-parcelis-green/10" : "hover:bg-parcelis-porcelain/60"}>
                <TableCell>
                  <Checkbox
                    aria-label="Select PayPal"
                    checked={selected}
                    onCheckedChange={(checked) => setSelected(checked === true)}
                  />
                </TableCell>
                <TableCell className="font-medium">
                  {gatewayLabel}
                  {gatewayLabel !== "PayPal" ? (
                    <p className="mt-1 text-xs font-normal text-parcelis-gray">PayPal</p>
                  ) : null}
                  {account.cardsEnabled ? (
                    <p className="mt-1 text-xs font-normal text-parcelis-gray">Card payments enabled</p>
                  ) : null}
                </TableCell>
                <TableCell>
                  <Badge className="whitespace-nowrap" variant={account.connected ? "default" : "secondary"}>
                    {status}
                  </Badge>
                </TableCell>
                <TableCell>{gatewayEnvironment === "sandbox" ? "Enabled" : "Disabled"}</TableCell>
                <TableCell className="text-right">
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        className="w-8 px-0"
                        aria-label="PayPal actions"
                        disabled={lifecycle.isPending || connect.isPending}
                      >
                        <EllipsisVertical className="h-4 w-4" aria-hidden="true" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onSelect={() => setIsEditOpen(true)}>
                        <Pencil className="h-4 w-4" aria-hidden="true" />
                        Edit
                      </DropdownMenuItem>
                      {!account.connected && canUseGateway && !connect.data ? (
                        <DropdownMenuItem onSelect={() => connect.mutate()}>Continue setup</DropdownMenuItem>
                      ) : null}
                      <DropdownMenuItem disabled={!canUseGateway || refreshing} onSelect={() => refresh(undefined)}>
                        <RefreshCw className="h-4 w-4" aria-hidden="true" />
                        {refreshing ? "Checking…" : "Refresh status"}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        disabled={account.archived}
                        onSelect={() => setPendingAction({ action: "archive", gatewayId })}
                      >
                        <Archive className="h-4 w-4" aria-hidden="true" />
                        Archive
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        className="text-red-700 focus:bg-red-50 focus:text-red-700"
                        onSelect={() => setPendingAction({ action: "delete", gatewayId })}
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                        Delete
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </TableCell>
              </TableRow>
            ) : account ? (
              <TableRow>
                <TableCell colSpan={5} className="text-parcelis-gray">
                  {gatewayId
                    ? "No gateways match the selected filters."
                    : account.configured
                      ? "No payment gateway connected."
                      : "PayPal setup is required for this installation."}
                </TableCell>
              </TableRow>
            ) : null}
            {error ? (
              <TableRow>
                <TableCell colSpan={5}>
                  <p role="alert" className="text-sm text-red-700">
                    {error.message}
                  </p>
                </TableCell>
              </TableRow>
            ) : null}
          </TableBody>
        </Table>
      </Card>
      {isEditOpen ? (
        <PayPalGatewayDrawer
          organizationId={organizationId}
          isSetup={!gatewayId}
          onClose={() => setIsEditOpen(false)}
        />
      ) : null}
      <AlertDialog
        open={Boolean(pendingAction)}
        onOpenChange={(open) => {
          if (!open && !lifecycle.isPending) {
            setPendingAction(undefined);
            lifecycle.reset();
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{deleting ? "Delete PayPal gateway?" : "Archive PayPal gateway?"}</AlertDialogTitle>
            <AlertDialogDescription>
              This stops new payments through this gateway. Parcelis keeps invoice payment history.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {lifecycle.error ? (
            <p role="alert" className="text-sm text-red-700">
              {lifecycle.error.message}
            </p>
          ) : null}
          <AlertDialogFooter className="justify-between">
            <Button
              className="min-w-40"
              variant="secondary"
              disabled={lifecycle.isPending}
              onClick={() => {
                setPendingAction(undefined);
                lifecycle.reset();
              }}
            >
              Cancel
            </Button>
            <Button
              className="min-w-40"
              variant={deleting ? "destructive" : "primary"}
              disabled={lifecycle.isPending || !pendingAction}
              onClick={() => {
                if (pendingAction) lifecycle.mutate(pendingAction);
              }}
            >
              {deleting ? "Delete gateway" : "Archive gateway"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
