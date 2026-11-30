"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Pencil, RotateCw, Terminal } from "lucide-react";
import { webhookEventTypeSchema, webhookHistoryOutcomeSchema } from "@parcelis/schemas";
import {
  Badge,
  Button,
  Card,
  CardContent,
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
  Input,
  Label,
  Select,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  ToggleGroup,
  ToggleGroupItem,
} from "@parcelis/ui";
import { toast } from "sonner";
import { createApiClient } from "../../../../../../components/api-client";
import { LoadingState } from "../../../../../../components/loading-state";
import { WebhookSettingsLayout } from "../webhook-settings-layout";
import { WebhookForm, webhookEventLabels, type Endpoint, type WebhooksClient } from "../webhook-form";

type HistoryInput = Parameters<WebhooksClient["history"]["query"]>[0];
type Filters = Pick<HistoryInput, "search" | "eventType" | "outcome">;
type Cursor = NonNullable<HistoryInput["cursor"]>;
type Attempt = Awaited<ReturnType<WebhooksClient["history"]["query"]>>["items"][number];
type LatestResult = Awaited<ReturnType<WebhooksClient["deliveryResults"]["query"]>>["latestProduction"];

const defaultFilters: Filters = { outcome: "all" };
const attemptStatus = {
  queued: "Queued",
  sending: "Sending",
  retrying: "Retry scheduled",
  sent: "Delivered",
  failed: "Failed",
  canceled: "Canceled",
};
const deliveryErrors = {
  endpoint_unavailable: "The webhook was paused, changed, or deleted.",
  invalid_configuration: "Check the webhook settings.",
  invalid_destination: "The destination must resolve to a public address.",
  network_error: "The receiver could not be reached.",
  timeout: "The receiver timed out.",
  http_error: "The receiver rejected the request.",
  interrupted: "The delivery attempt was interrupted.",
};

function Timestamp({ value }: { value: string | Date | null }) {
  if (!value) return <span className="text-parcelis-gray">—</span>;
  const time = new Date(value);
  return <time dateTime={time.toISOString()}>{time.toLocaleString()}</time>;
}

function Status({ status, httpStatus }: Pick<Attempt, "status" | "httpStatus">) {
  return (
    <Badge
      variant={status === "sent" ? "default" : "secondary"}
      className={status === "failed" ? "text-red-700" : undefined}
    >
      {attemptStatus[status]}
      {httpStatus !== null ? ` · ${httpStatus}` : ""}
    </Badge>
  );
}

function LatestStatus({ result }: { result: LatestResult }) {
  if (!result) return <span className="text-parcelis-gray">No deliveries yet</span>;
  const attempt = result.attempts[0];
  return <Status status={attempt?.status ?? result.status} httpStatus={attempt?.httpStatus ?? null} />;
}

function AttemptDetails({
  attemptId,
  endpoint,
  organizationId,
  client,
  onClose,
  onResent,
}: {
  attemptId: string;
  endpoint: Endpoint;
  organizationId: number;
  client: WebhooksClient;
  onClose: () => void;
  onResent: () => Promise<void>;
}) {
  const input = { endpointId: endpoint.id, attemptId };
  const detail = useQuery({
    queryKey: ["webhookSettings", organizationId, "attempt", endpoint.id, attemptId],
    queryFn: () => client.attempt.query(input),
  });
  const resend = useMutation({
    mutationFn: (deliveryId: string) => client.resend.mutate({ endpointId: endpoint.id, deliveryId }),
    onSuccess: async () => {
      await onResent();
      onClose();
      toast.success("Webhook delivery queued.");
    },
    onError: () => {
      void detail.refetch();
    },
  });
  const attempt = detail.data;

  return (
    <Drawer
      open
      onOpenChange={(open) => {
        if (!open && !resend.isPending) onClose();
      }}
    >
      <DrawerContent aria-labelledby="webhook-attempt-title">
        <DrawerHeader className="flex items-center justify-between gap-3">
          <DrawerTitle id="webhook-attempt-title">Delivery attempt</DrawerTitle>
          <DrawerClose disabled={resend.isPending} />
        </DrawerHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-5 text-sm md:p-6">
          {detail.isPending ? <LoadingState label="Loading delivery attempt…" /> : null}
          {detail.isError ? (
            <div className="flex flex-wrap items-center gap-3" role="alert">
              <p className="text-red-700">Delivery attempt could not be loaded.</p>
              <Button size="sm" variant="secondary" onClick={() => void detail.refetch()}>
                Retry
              </Button>
            </div>
          ) : null}
          {attempt ? (
            <>
              <dl className="flex flex-col gap-3">
                <div>
                  <dt className="font-medium">Status</dt>
                  <dd className="mt-1">
                    <Status {...attempt} />
                  </dd>
                </div>
                <div>
                  <dt className="font-medium">Event</dt>
                  <dd>
                    {attempt.delivery.eventType} · {attempt.delivery.kind === "test" ? "Test" : "Production"}
                  </dd>
                </div>
                <div>
                  <dt className="font-medium">Event ID</dt>
                  <dd className="break-all font-mono text-xs">{attempt.delivery.id}</dd>
                </div>
                <div>
                  <dt className="font-medium">Attempt ID</dt>
                  <dd className="break-all font-mono text-xs">{attempt.id}</dd>
                </div>
                <div>
                  <dt className="font-medium">Attempt number</dt>
                  <dd>{attempt.number}</dd>
                </div>
                <div>
                  <dt className="font-medium">Queued</dt>
                  <dd>
                    <Timestamp value={attempt.createdAt} />
                  </dd>
                </div>
                <div>
                  <dt className="font-medium">Sent</dt>
                  <dd>
                    <Timestamp value={attempt.startedAt} />
                  </dd>
                </div>
                <div>
                  <dt className="font-medium">Finished</dt>
                  <dd>
                    <Timestamp value={attempt.finishedAt} />
                  </dd>
                </div>
                <div>
                  <dt className="font-medium">Duration</dt>
                  <dd>{attempt.durationMs === null ? "—" : `${attempt.durationMs} ms`}</dd>
                </div>
                <div>
                  <dt className="font-medium">Request</dt>
                  <dd>HTTPS POST · application/json</dd>
                </div>
                {attempt.error ? (
                  <div>
                    <dt className="font-medium">Error</dt>
                    <dd>{deliveryErrors[attempt.error]}</dd>
                  </div>
                ) : null}
              </dl>
              {attempt.sample ? (
                <section className="flex flex-col gap-2">
                  <h3 className="font-medium">Synthetic test payload</h3>
                  <pre className="overflow-x-auto rounded-md border border-parcelis-border bg-white p-3 text-xs">
                    {JSON.stringify(attempt.sample, null, 2)}
                  </pre>
                </section>
              ) : null}
            </>
          ) : null}
          {resend.isError ? (
            <p className="text-red-700" role="alert">
              {resend.error.message}
            </p>
          ) : null}
        </div>
        <DrawerFooter className="flex flex-wrap items-center justify-between gap-3">
          <Button className="min-w-40" variant="secondary" disabled={resend.isPending} onClick={onClose}>
            Close
          </Button>
          {attempt?.canResend && endpoint.enabled ? (
            <Button className="min-w-40" disabled={resend.isPending} onClick={() => resend.mutate(attempt.delivery.id)}>
              <RotateCw className="h-4 w-4" aria-hidden="true" />
              {resend.isPending ? "Queueing…" : "Resend delivery"}
            </Button>
          ) : null}
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  );
}

function History({
  organizationId,
  slug,
  endpoint,
  client,
}: {
  organizationId: number;
  slug: string;
  endpoint: Endpoint;
  client: WebhooksClient;
}) {
  const queryClient = useQueryClient();
  const queryKey = ["webhookSettings", organizationId] as const;
  const refresh = () => queryClient.invalidateQueries({ queryKey });
  const [filters, setFilters] = useState<Filters>(defaultFilters);
  const [search, setSearch] = useState("");
  const [cursors, setCursors] = useState<Cursor[]>([]);
  const [attemptId, setAttemptId] = useState<string>();
  const [editing, setEditing] = useState(false);
  const cursor = cursors.at(-1);

  function changeFilters(next: Filters) {
    setFilters(next);
    setCursors([]);
  }

  const history = useQuery({
    queryKey: [...queryKey, "history", endpoint.id, filters, cursor],
    queryFn: () => client.history.query({ ...filters, endpointId: endpoint.id, cursor }),
    refetchInterval: ({ state }) => {
      if (cursor) return false;
      return state.data?.items.some(({ status }) => status === "queued" || status === "sending") ? 2_000 : 15_000;
    },
  });
  const latest = useQuery({
    queryKey: [...queryKey, "deliveryResults", endpoint.id],
    queryFn: () => client.deliveryResults.query({ endpointId: endpoint.id }),
    refetchInterval: ({ state }) =>
      state.data?.latestTest?.status === "queued" || state.data?.latestProduction?.status === "queued" ? 2_000 : 15_000,
  });
  async function showNewest() {
    setSearch("");
    changeFilters(defaultFilters);
    await refresh();
  }
  const sendTest = useMutation({
    mutationFn: () => client.sendTest.mutate({ endpointId: endpoint.id }),
    onSuccess: async () => {
      await showNewest();
      toast.success("Test delivery queued.");
    },
  });

  return (
    <>
      <Button asChild variant="secondary" className="min-w-40 self-start">
        <Link href={`/o/${slug}/settings/organization/webhooks`}>
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Webhooks
        </Link>
      </Button>
      <Card>
        <CardContent className="flex min-w-0 flex-col gap-5">
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-parcelis-border pb-4">
            <div className="flex min-w-0 flex-col gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="break-all text-sm font-medium">{endpoint.maskedDestination}</span>
                <Badge variant={endpoint.enabled ? "default" : "secondary"}>
                  {endpoint.enabled ? "Enabled" : "Paused"}
                </Badge>
              </div>
              {latest.data ? (
                <dl className="flex flex-wrap gap-x-5 gap-y-2 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <dt>Latest production</dt>
                    <dd>
                      <LatestStatus result={latest.data.latestProduction} />
                    </dd>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <dt>Latest test</dt>
                    <dd aria-live="polite">
                      <LatestStatus result={latest.data.latestTest} />
                    </dd>
                  </div>
                </dl>
              ) : null}
              {!endpoint.enabled ? (
                <p id="paused-webhook-test" className="text-sm text-parcelis-gray">
                  Enable this webhook in Edit to send a test.
                </p>
              ) : null}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="secondary"
                className="min-w-40"
                disabled={!endpoint.enabled || sendTest.isPending}
                aria-describedby={!endpoint.enabled ? "paused-webhook-test" : undefined}
                onClick={() => sendTest.mutate()}
              >
                <Terminal className="h-4 w-4" aria-hidden="true" />
                {sendTest.isPending ? "Sending…" : "Send test"}
              </Button>
              <Button className="min-w-40" onClick={() => setEditing(true)}>
                <Pencil className="h-4 w-4" aria-hidden="true" />
                Edit
              </Button>
            </div>
          </div>
          {sendTest.isError ? (
            <p className="text-sm text-red-700" role="alert">
              {sendTest.error.message}
            </p>
          ) : null}
          <div className="flex flex-wrap items-end gap-3">
            <form
              className="flex min-w-48 flex-1 items-end gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                changeFilters({ ...filters, search: search.trim() || undefined });
              }}
            >
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <Label htmlFor="webhook-history-search">Search by ID</Label>
                <Input
                  id="webhook-history-search"
                  type="search"
                  placeholder="Event or attempt ID"
                  maxLength={36}
                  value={search}
                  onChange={(event) => {
                    setSearch(event.target.value);
                    if (!event.target.value && filters.search) changeFilters({ ...filters, search: undefined });
                  }}
                />
              </div>
              <Button variant="secondary" type="submit">
                Search
              </Button>
            </form>
            <div className="flex min-w-40 flex-col gap-1">
              <Label htmlFor="webhook-history-event">Event</Label>
              <Select
                id="webhook-history-event"
                value={filters.eventType ?? ""}
                onChange={(event) => {
                  changeFilters({ ...filters, eventType: webhookEventTypeSchema.safeParse(event.target.value).data });
                }}
              >
                <option value="">All events</option>
                {webhookEventTypeSchema.options.map((event) => (
                  <option key={event} value={event}>
                    {webhookEventLabels[event] ?? event}
                  </option>
                ))}
              </Select>
            </div>
            <ToggleGroup
              aria-label="Delivery status"
              value={filters.outcome ?? "all"}
              onValueChange={(value) => {
                changeFilters({ ...filters, outcome: webhookHistoryOutcomeSchema.parse(value) });
              }}
            >
              <ToggleGroupItem value="all">All</ToggleGroupItem>
              <ToggleGroupItem value="success">Success</ToggleGroupItem>
              <ToggleGroupItem value="failed">Failed</ToggleGroupItem>
            </ToggleGroup>
          </div>
          {history.isPending ? <LoadingState label="Loading webhook deliveries…" /> : null}
          {history.isError ? (
            <div className="flex flex-wrap items-center gap-3" role="alert">
              <p className="text-sm text-red-700">Webhook deliveries could not be loaded.</p>
              <Button size="sm" variant="secondary" onClick={() => void history.refetch()}>
                Retry
              </Button>
            </div>
          ) : null}
          {history.data ? (
            <>
              <div className="min-w-0 overflow-hidden rounded-md border border-parcelis-border">
                <Table aria-label="Webhook delivery attempts">
                  <TableHeader className="bg-parcelis-porcelain">
                    <TableRow>
                      <TableHead scope="col">Status</TableHead>
                      <TableHead scope="col">Event</TableHead>
                      <TableHead scope="col">Sent</TableHead>
                      <TableHead scope="col" className="text-right">
                        Actions
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {history.data.items.map((attempt) => (
                      <TableRow key={attempt.id}>
                        <TableCell className="whitespace-nowrap">
                          <Status {...attempt} />
                        </TableCell>
                        <TableCell className="min-w-56">
                          <div className="flex flex-col gap-1">
                            <span className="font-medium">
                              {webhookEventLabels[attempt.delivery.eventType] ?? attempt.delivery.eventType}
                            </span>
                            <span className="break-all font-mono text-xs text-parcelis-gray">
                              {attempt.delivery.id}
                            </span>
                            <span className="text-xs text-parcelis-gray">
                              {attempt.delivery.kind === "test" ? "Test" : "Production"} · Attempt {attempt.number}
                            </span>
                          </div>
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          <Timestamp value={attempt.startedAt} />
                        </TableCell>
                        <TableCell className="text-right">
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => setAttemptId(attempt.id)}
                            aria-label={`Details for attempt ${attempt.number} of event ${attempt.delivery.id}`}
                          >
                            Details
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                    {history.data.items.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={4} className="text-parcelis-gray">
                          No delivery attempts match these filters in the last 24 hours.
                        </TableCell>
                      </TableRow>
                    ) : null}
                  </TableBody>
                </Table>
              </div>
              {cursors.length || history.data.nextCursor ? (
                <nav className="flex flex-wrap items-center justify-between gap-3" aria-label="Delivery history pages">
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={!cursor || history.isFetching}
                    onClick={() => setCursors(cursors.slice(0, -1))}
                  >
                    Previous
                  </Button>
                  <span className="text-sm text-parcelis-gray">Page {cursors.length + 1}</span>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={!history.data.nextCursor || history.isFetching}
                    onClick={() => {
                      if (history.data.nextCursor) setCursors([...cursors, history.data.nextCursor]);
                    }}
                  >
                    Next
                  </Button>
                </nav>
              ) : null}
            </>
          ) : null}
        </CardContent>
      </Card>
      {attemptId ? (
        <AttemptDetails
          attemptId={attemptId}
          organizationId={organizationId}
          endpoint={endpoint}
          client={client}
          onClose={() => setAttemptId(undefined)}
          onResent={showNewest}
        />
      ) : null}
      {editing ? (
        <WebhookForm
          endpoint={endpoint}
          organizationId={organizationId}
          client={client}
          onClose={() => setEditing(false)}
          onSaved={refresh}
        />
      ) : null}
    </>
  );
}

function WebhookHistoryContent({ organizationId, slug }: { organizationId: number; slug: string }) {
  const client = useMemo(() => createApiClient(slug).webhookSettings, [slug]);
  const endpoint = useQuery({ queryKey: ["webhookSettings", organizationId], queryFn: () => client.get.query() });
  if (endpoint.isPending) return <LoadingState label="Loading webhook settings…" />;
  if (endpoint.isError)
    return (
      <div className="flex flex-wrap items-center gap-3" role="alert">
        <p className="text-sm text-red-700">Webhook settings could not be loaded.</p>
        <Button size="sm" variant="secondary" onClick={() => void endpoint.refetch()}>
          Retry
        </Button>
      </div>
    );
  return endpoint.data ? (
    <History
      key={endpoint.data.id}
      organizationId={organizationId}
      slug={slug}
      endpoint={endpoint.data}
      client={client}
    />
  ) : (
    <div className="flex flex-col gap-3 text-sm">
      <p>No webhook configured.</p>
      <Button asChild variant="secondary" className="min-w-40 self-start">
        <Link href={`/o/${slug}/settings/organization/webhooks`}>
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Webhooks
        </Link>
      </Button>
    </div>
  );
}

export default function WebhookHistoryPage() {
  return (
    <WebhookSettingsLayout title="Webhook logs" description="Delivery attempts from the last 24 hours.">
      {({ organizationId, slug }) => (
        <WebhookHistoryContent key={organizationId} organizationId={organizationId} slug={slug} />
      )}
    </WebhookSettingsLayout>
  );
}
