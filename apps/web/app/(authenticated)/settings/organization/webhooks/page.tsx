"use client";

import { Suspense, useMemo, useState, type FormEvent } from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { EllipsisVertical, Pencil, ScrollText, Trash2 } from "lucide-react";
import {
  createWebhookEndpointInputSchema,
  maintenanceTicketCreatedWebhookType,
  updateWebhookEndpointInputSchema,
  webhookEventTypeSchema,
  type WebhookEventType,
} from "@parcelis/schemas";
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
  CardContent,
  Checkbox,
  ChipSelect,
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Input,
  Label,
  SettingsPanel,
  SettingsPanelHeader,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@parcelis/ui";
import { toast } from "sonner";
import { apiClient, createApiClient, queryKeys } from "../../../../../components/api-client";
import { LoadingState } from "../../../../../components/loading-state";
import { SettingsRail } from "../../../../../components/settings-rail";
import { formatDate } from "../../../../../lib/date";

const events: Record<WebhookEventType, string> = {
  [maintenanceTicketCreatedWebhookType]: "Maintenance ticket created",
};
const triggerOptions = webhookEventTypeSchema.options.map((value) => ({ value, label: events[value] }));

type WebhooksClient = ReturnType<typeof createApiClient>["webhookSettings"];
type Endpoint = NonNullable<Awaited<ReturnType<WebhooksClient["get"]["query"]>>>;
type Delivery = Awaited<ReturnType<WebhooksClient["deliveryResults"]["query"]>>["latestProduction"];

const deliveryLabels = { queued: "Queued", sent: "Delivered", failed: "Failed", canceled: "Canceled" };
const deliveryErrors = {
  endpoint_unavailable: "The webhook was paused, changed, or deleted.",
  invalid_configuration: "Check the webhook settings.",
  invalid_destination: "The destination must resolve to a public address.",
  network_error: "The receiver could not be reached.",
  timeout: "The receiver timed out.",
  http_error: "The receiver rejected the request.",
  interrupted: "The delivery attempt was interrupted.",
};

function DeliveryResult({ delivery }: { delivery: Delivery }) {
  if (!delivery) return <span className="text-parcelis-gray">No deliveries yet.</span>;

  const attempt = delivery.attempts[0];
  const status = attempt?.status === "sending" ? "Sending" : deliveryLabels[delivery.status];
  const details = delivery.status === "queued" ? null : attempt?.error && deliveryErrors[attempt.error];
  const timestamp = attempt?.finishedAt ?? delivery.createdAt;

  return (
    <span className={delivery.status === "failed" ? "text-red-700" : undefined}>
      {status}
      {attempt?.httpStatus ? ` (HTTP ${attempt.httpStatus})` : ""}
      {details ? ` · ${details}` : ""}
      {" · "}
      <time dateTime={new Date(timestamp).toISOString()}>{new Date(timestamp).toLocaleString()}</time>
    </span>
  );
}

function WebhookDeliveryResults({
  endpoint,
  organizationId,
  client,
  onClose,
}: {
  endpoint: Endpoint;
  organizationId: number;
  client: WebhooksClient;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const queryKey = ["webhookSettings", organizationId, "deliveryResults", endpoint.id] as const;
  const results = useQuery({
    queryKey,
    queryFn: () => client.deliveryResults.query({ endpointId: endpoint.id }),
    refetchInterval: ({ state }) => {
      if (state.data?.latestTest?.status === "queued" || state.data?.latestProduction?.status === "queued") {
        return 2_000;
      }
      return endpoint.enabled ? 15_000 : false;
    },
  });
  const sendTest = useMutation({
    mutationFn: () => client.sendTest.mutate({ endpointId: endpoint.id }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey });
      toast.success("Test delivery queued.");
    },
  });

  return (
    <Drawer open onOpenChange={(open) => !open && onClose()}>
      <DrawerContent aria-labelledby="webhook-delivery-results-title">
        <DrawerHeader className="flex items-start justify-between gap-3">
          <DrawerTitle id="webhook-delivery-results-title">Webhook delivery results</DrawerTitle>
          <DrawerClose />
        </DrawerHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-6 text-sm md:px-6">
          {results.isPending ? <LoadingState label="Loading delivery results…" /> : null}
          {results.isError ? (
            <div className="flex flex-wrap items-center gap-3" role="alert">
              <p className="text-red-700">Webhook delivery results could not be loaded.</p>
              <Button size="sm" variant="secondary" onClick={() => void results.refetch()}>
                Retry
              </Button>
            </div>
          ) : null}
          {results.data ? (
            <dl className="flex flex-col gap-4">
              <div className="flex flex-col gap-1">
                <dt className="font-medium">Latest production delivery</dt>
                <dd>
                  <DeliveryResult delivery={results.data.latestProduction} />
                </dd>
              </div>
              <div className="flex flex-col gap-1">
                <dt className="font-medium">Latest test delivery</dt>
                <dd aria-live="polite">
                  <DeliveryResult delivery={results.data.latestTest} />
                </dd>
              </div>
            </dl>
          ) : null}
          {sendTest.isError ? (
            <p className="text-red-700" role="alert">
              {sendTest.error.message}
            </p>
          ) : null}
        </div>
        <DrawerFooter className="flex flex-wrap items-center justify-end gap-3">
          {!endpoint.enabled ? (
            <p id="webhook-test-disabled" className="mr-auto text-sm text-parcelis-gray">
              This webhook is paused. Enable it in Edit to send a test.
            </p>
          ) : null}
          <Button
            aria-describedby={!endpoint.enabled ? "webhook-test-disabled" : undefined}
            className="min-w-40"
            disabled={!endpoint.enabled || sendTest.isPending}
            onClick={() => sendTest.mutate()}
          >
            {sendTest.isPending ? "Sending…" : "Send test"}
          </Button>
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  );
}

function WebhookForm({
  endpoint,
  organizationId,
  selectedEvent,
  client,
  onClose,
  onSaved,
}: {
  endpoint: Endpoint | null;
  organizationId: number;
  selectedEvent: WebhookEventType;
  client: WebhooksClient;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [destination, setDestination] = useState<string>();
  const destinationQuery = useQuery({
    queryKey: ["webhookEditDestination", organizationId, endpoint?.id],
    queryFn: endpoint ? ({ signal }) => client.destination.query({ endpointId: endpoint.id }, { signal }) : skipToken,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
  const savedDestination = destinationQuery.data?.destination ?? "";
  const destinationLoading = endpoint !== null && destinationQuery.isPending;
  const [signingSecret, setSigningSecret] = useState("");
  const [showSecret, setShowSecret] = useState(false);
  const [enabled, setEnabled] = useState(endpoint?.enabled ?? true);
  const [eventType, setEventType] = useState<WebhookEventType | null>(
    webhookEventTypeSchema.safeParse(endpoint?.eventTypes[0]).data ?? selectedEvent,
  );
  const [triggerError, setTriggerError] = useState(false);
  const save = useMutation({
    mutationFn: async (eventType: WebhookEventType) => {
      const settings = { eventType, enabled, signingSecret: signingSecret || undefined };
      const replacement = destination?.trim();
      if (endpoint) {
        await client.update.mutate(
          updateWebhookEndpointInputSchema.parse({
            ...settings,
            endpointId: endpoint.id,
            destination: replacement && replacement !== savedDestination ? replacement : undefined,
          }),
        );
      } else {
        await client.create.mutate(createWebhookEndpointInputSchema.parse({ ...settings, destination: replacement }));
      }
    },
    onSuccess: async () => {
      await onSaved();
      toast.success(endpoint ? "Webhook updated." : "Webhook created.");
      onClose();
    },
    onError: (_error) => {
      void onSaved();
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (save.isPending || destinationLoading) return;
    if (!eventType) {
      setTriggerError(true);
      return;
    }
    save.mutate(eventType);
  }

  return (
    <Drawer
      open
      onOpenChange={(open) => {
        if (!open && !save.isPending) onClose();
      }}
    >
      <DrawerContent size="sm" aria-labelledby="webhook-form-title">
        <DrawerHeader className="flex items-start justify-between gap-3">
          <DrawerTitle id="webhook-form-title">{endpoint ? "Edit webhook" : "Create webhook"}</DrawerTitle>
          <DrawerClose disabled={save.isPending} />
        </DrawerHeader>
        <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col">
          <div className="flex flex-1 flex-col gap-5 overflow-y-auto px-4 py-6 md:px-6">
            {save.isError ? (
              <p className="text-sm text-red-700" role="alert">
                {save.error.message}
              </p>
            ) : null}
            <div className="flex flex-col gap-2">
              <Label htmlFor="webhook-destination">Webhook URL</Label>
              <Input
                id="webhook-destination"
                type="url"
                value={destination ?? savedDestination}
                placeholder={destinationLoading ? "Loading saved URL…" : "https://receiver.example.com/webhook"}
                onChange={(event) => {
                  setDestination(event.target.value);
                  if (save.isError) save.reset();
                }}
                autoComplete="off"
                spellCheck={false}
                required={!endpoint || Boolean(savedDestination)}
                disabled={save.isPending || destinationLoading}
                maxLength={2048}
              />
              {destinationQuery.isError ? (
                <div className="flex flex-wrap items-center gap-2" role="alert">
                  <p className="text-xs text-red-700">The saved URL could not be loaded.</p>
                  <Button size="sm" type="button" variant="secondary" onClick={() => void destinationQuery.refetch()}>
                    Retry
                  </Button>
                </div>
              ) : destinationQuery.isSuccess && !savedDestination ? (
                <p className="text-xs text-parcelis-gray">The saved URL is unavailable. Enter a new URL to replace it.</p>
              ) : null}
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="webhook-event" className="flex items-center gap-1">
                Trigger event
                <span aria-hidden="true" className="text-red-700">
                  *
                </span>
              </Label>
              <ChipSelect
                id="webhook-event"
                options={triggerOptions}
                value={eventType}
                disabled={save.isPending}
                placeholder="Search for an event…"
                required
                invalid={triggerError}
                describedBy={triggerError ? "webhook-trigger-error" : undefined}
                onChange={(value) => {
                  setEventType(value);
                  setTriggerError(false);
                }}
              />
              {triggerError ? (
                <p id="webhook-trigger-error" className="text-xs text-red-700" role="alert">
                  Select a trigger event.
                </p>
              ) : null}
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="webhook-secret">Signing secret (optional)</Label>
              <Input
                id="webhook-secret"
                type={showSecret ? "text" : "password"}
                value={signingSecret}
                onChange={(event) => setSigningSecret(event.target.value)}
                autoComplete="new-password"
                spellCheck={false}
                disabled={save.isPending}
                minLength={16}
                maxLength={512}
              />
              <p className="text-xs text-parcelis-gray">
                {endpoint
                  ? "Leave blank to keep your current signing settings. Use at least 16 characters to set a new secret."
                  : "Leave blank to send unsigned. To sign deliveries, use at least 16 characters and copy the secret to your receiver."}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={save.isPending}
                  onClick={() => {
                    const bytes = crypto.getRandomValues(new Uint8Array(32));
                    setSigningSecret(Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(""));
                    setShowSecret(true);
                  }}
                >
                  Generate secret
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={save.isPending || !signingSecret}
                  onClick={() => setShowSecret(!showSecret)}
                >
                  {showSecret ? "Hide secret" : "Show secret"}
                </Button>
              </div>
            </div>
            <Label htmlFor="webhook-enabled" className="flex items-center gap-2">
              <Checkbox
                id="webhook-enabled"
                checked={enabled}
                disabled={save.isPending}
                onCheckedChange={(checked) => setEnabled(checked === true)}
              />
              Enable webhook
            </Label>
          </div>
          <DrawerFooter className="flex items-center justify-between gap-3">
            <Button type="button" variant="secondary" className="min-w-40" onClick={onClose} disabled={save.isPending}>
              Cancel
            </Button>
            <Button type="submit" className="min-w-40" disabled={save.isPending || destinationLoading}>
              {save.isPending ? "Saving…" : "Save webhook"}
            </Button>
          </DrawerFooter>
        </form>
      </DrawerContent>
    </Drawer>
  );
}

function WebhookSettings({
  organizationId,
  slug,
  selectedEvent,
}: {
  organizationId: number;
  slug: string;
  selectedEvent: WebhookEventType;
}) {
  const client = useMemo(() => createApiClient(slug).webhookSettings, [slug]);
  const queryClient = useQueryClient();
  const queryKey = ["webhookSettings", organizationId] as const;
  const settings = useQuery({
    queryKey,
    queryFn: () => client.get.query(),
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey });
  const endpoint = settings.data;
  const [form, setForm] = useState<{ endpoint: Endpoint | null } | null>(null);
  const [resultsEndpointId, setResultsEndpointId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  if (resultsEndpointId !== null && resultsEndpointId !== endpoint?.id) {
    setResultsEndpointId(null);
  }

  const remove = useMutation({
    mutationFn: (endpointId: string) => client.delete.mutate({ endpointId }),
    onSuccess: async () => {
      await refresh();
      setDeleteTarget(null);
      toast.success("Webhook deleted.");
    },
    onError: () => {
      void refresh();
    },
  });

  return (
    <>
      <Card>
        <CardContent className="flex flex-col gap-4 text-sm">
          {settings.isSuccess && !endpoint ? (
            <Button className="min-w-40 self-end" onClick={() => setForm({ endpoint: null })}>
              Create webhook
            </Button>
          ) : null}
          {settings.isPending ? <LoadingState label="Loading webhook settings…" /> : null}
          {settings.isError ? (
            <div className="flex flex-wrap items-center gap-3" role="alert">
              <p className="text-red-700">Webhook settings could not be loaded.</p>
              <Button size="sm" variant="secondary" onClick={() => void settings.refetch()}>
                Retry
              </Button>
            </div>
          ) : null}
          {settings.isSuccess ? (
            <Table aria-label="Outbound webhooks">
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">Webhook</TableHead>
                  <TableHead scope="col">Status</TableHead>
                  <TableHead scope="col">Event</TableHead>
                  <TableHead scope="col">Created</TableHead>
                  <TableHead scope="col" className="text-right">
                    Actions
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {endpoint ? (
                  <TableRow>
                    <TableCell className="min-w-40 break-all font-medium">{endpoint.maskedDestination}</TableCell>
                    <TableCell>
                      <Badge variant={endpoint.enabled ? "default" : "secondary"}>
                        {endpoint.enabled ? "Enabled" : "Paused"}
                      </Badge>
                    </TableCell>
                    <TableCell className="min-w-40">
                      {endpoint.eventTypes.map((type) => events[type as WebhookEventType] ?? type).join(", ") || "None"}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      <time dateTime={new Date(endpoint.createdAt).toISOString()}>{formatDate(endpoint.createdAt)}</time>
                    </TableCell>
                    <TableCell className="text-right">
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            className="w-8 px-0"
                            aria-label="Webhook actions"
                          >
                            <EllipsisVertical className="h-4 w-4" aria-hidden="true" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem onSelect={() => setResultsEndpointId(endpoint.id)}>
                            <ScrollText className="h-4 w-4" aria-hidden="true" />
                            Logs
                          </DropdownMenuItem>
                          <DropdownMenuItem onSelect={() => setForm({ endpoint })}>
                            <Pencil className="h-4 w-4" aria-hidden="true" />
                            Edit
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            className="text-red-700 hover:bg-red-50 focus:bg-red-50"
                            onSelect={() => setDeleteTarget(endpoint.id)}
                          >
                            <Trash2 className="h-4 w-4" aria-hidden="true" />
                            Delete
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </TableCell>
                  </TableRow>
                ) : (
                  <TableRow>
                    <TableCell colSpan={5} className="text-parcelis-gray">
                      No webhook configured.
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          ) : null}
        </CardContent>
      </Card>
      {endpoint && endpoint.id === resultsEndpointId ? (
        <WebhookDeliveryResults
          endpoint={endpoint}
          organizationId={organizationId}
          client={client}
          onClose={() => setResultsEndpointId(null)}
        />
      ) : null}
      {form ? (
        <WebhookForm
          endpoint={form.endpoint}
          organizationId={organizationId}
          selectedEvent={selectedEvent}
          client={client}
          onClose={() => setForm(null)}
          onSaved={refresh}
        />
      ) : null}
      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open && !remove.isPending) {
            setDeleteTarget(null);
            remove.reset();
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete webhook?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes the webhook configuration and stops future deliveries.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {remove.isError ? (
            <p className="text-sm text-red-700" role="alert">
              {remove.error.message}
            </p>
          ) : null}
          <AlertDialogFooter className="justify-between">
            <Button
              className="min-w-40"
              variant="secondary"
              disabled={remove.isPending}
              onClick={() => {
                setDeleteTarget(null);
                remove.reset();
              }}
            >
              Cancel
            </Button>
            <Button
              className="min-w-40"
              variant="destructive"
              disabled={remove.isPending}
              onClick={() => {
                if (deleteTarget) remove.mutate(deleteTarget);
              }}
            >
              {remove.isPending ? "Deleting…" : "Delete webhook"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function OrganizationWebhooksContent() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const selectedEvent =
    webhookEventTypeSchema.safeParse(searchParams.get("event")).data ?? maintenanceTicketCreatedWebhookType;
  const routeClient = useMemo(() => createApiClient(pathname.match(/^\/o\/([^/]+)/)?.[1]), [pathname]);
  const organizationQuery = useQuery({
    queryKey: [...queryKeys.organizations.active, pathname],
    queryFn: () => routeClient.organizations.active.query(),
  });
  const currentUser = useQuery({ queryKey: queryKeys.auth.me, queryFn: () => apiClient.auth.me.query() });
  const organization = organizationQuery.data;

  return (
    <main className="flex-1">
      <section className="transition-[padding] duration-200 lg:pl-[var(--parcelis-sidebar-width)]">
        <header className="parcelis-mobile-nav-header sticky top-0 z-10 flex min-h-16 items-center border-b border-parcelis-border bg-white/90 px-4 backdrop-blur md:px-8">
          <Button asChild className="min-w-40" variant="secondary">
            <Link href="/">Portfolio</Link>
          </Button>
        </header>
        <div className="parcelis-page-shell">
          <SettingsPanel
            navigation={
              <SettingsRail
                active="webhooks"
                canManageRoles={currentUser.data?.user.role === "administrator"}
                canManageUsers={currentUser.data?.permissions.users.view ?? false}
                canManageInvoicing={currentUser.data?.permissions.invoices.view ?? false}
              />
            }
            header={
              <SettingsPanelHeader title="Webhooks" description="Send organization events to an HTTPS receiver." />
            }
          >
            {organizationQuery.isPending ? (
              <LoadingState label="Loading organization…" />
            ) : organizationQuery.isError ? (
              <p className="text-sm text-red-700" role="alert">
                Organization settings could not be loaded.
              </p>
            ) : organization && ["owner", "administrator"].includes(organization.role) ? (
              <WebhookSettings
                key={organization.id}
                organizationId={organization.id}
                slug={organization.slug}
                selectedEvent={selectedEvent}
              />
            ) : (
              <p className="text-sm text-parcelis-gray" role="alert">
                Organization owner or administrator access is required.
              </p>
            )}
          </SettingsPanel>
        </div>
      </section>
    </main>
  );
}

export default function OrganizationWebhooksPage() {
  return (
    <Suspense fallback={<LoadingState label="Loading webhook settings…" />}>
      <OrganizationWebhooksContent />
    </Suspense>
  );
}
