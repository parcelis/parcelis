"use client";

import { Suspense, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { EllipsisVertical, Pencil, ScrollText, Trash2 } from "lucide-react";
import { maintenanceTicketCreatedWebhookType, webhookEventTypeSchema, type WebhookEventType } from "@parcelis/schemas";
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
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@parcelis/ui";
import { toast } from "sonner";
import { createApiClient } from "../../../../../components/api-client";
import { LoadingState } from "../../../../../components/loading-state";
import { formatDate } from "../../../../../lib/date";

import { WebhookForm, webhookEventLabels, type Endpoint } from "./webhook-form";
import { WebhookSettingsLayout } from "./webhook-settings-layout";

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
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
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
                      {endpoint.eventTypes.map((type) => webhookEventLabels[type] ?? type).join(", ") || "None"}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      <time dateTime={new Date(endpoint.createdAt).toISOString()}>
                        {formatDate(endpoint.createdAt)}
                      </time>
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
                          <DropdownMenuItem asChild>
                            <Link href={`/o/${slug}/settings/organization/webhooks/logs`}>
                              <ScrollText className="h-4 w-4" aria-hidden="true" />
                              Logs
                            </Link>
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
  const searchParams = useSearchParams();
  const selectedEvent =
    webhookEventTypeSchema.safeParse(searchParams.get("event")).data ?? maintenanceTicketCreatedWebhookType;

  return (
    <WebhookSettingsLayout title="Webhooks" description="Send organization events to an HTTPS receiver.">
      {({ organizationId, slug }) => (
        <WebhookSettings
          key={organizationId}
          organizationId={organizationId}
          slug={slug}
          selectedEvent={selectedEvent}
        />
      )}
    </WebhookSettingsLayout>
  );
}

export default function OrganizationWebhooksPage() {
  return (
    <Suspense fallback={<LoadingState label="Loading webhook settings…" />}>
      <OrganizationWebhooksContent />
    </Suspense>
  );
}
