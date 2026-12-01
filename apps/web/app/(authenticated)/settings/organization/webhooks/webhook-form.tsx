"use client";

import { useState, type FormEvent } from "react";
import { skipToken, useMutation, useQuery } from "@tanstack/react-query";
import {
  createWebhookEndpointInputSchema,
  maintenanceTicketCreatedWebhookType,
  updateWebhookEndpointInputSchema,
  webhookEventTypeSchema,
  type WebhookEventType,
} from "@parcelis/schemas";
import {
  Button,
  Checkbox,
  ChipSelect,
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
  Input,
  Label,
} from "@parcelis/ui";
import { toast } from "sonner";
import type { createApiClient } from "../../../../../components/api-client";

export const webhookEventLabels: Record<string, string | undefined> = {
  [maintenanceTicketCreatedWebhookType]: "Maintenance ticket created",
};
const triggerOptions = webhookEventTypeSchema.options.map((value) => ({
  value,
  label: webhookEventLabels[value] ?? value,
}));
export type WebhooksClient = ReturnType<typeof createApiClient>["webhookSettings"];
export type Endpoint = NonNullable<Awaited<ReturnType<WebhooksClient["get"]["query"]>>>;

export function WebhookForm({
  endpoint,
  organizationId,
  selectedEvent = maintenanceTicketCreatedWebhookType,
  client,
  onClose,
  onSaved,
}: {
  endpoint: Endpoint | null;
  organizationId: number;
  selectedEvent?: WebhookEventType;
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
                <p className="text-xs text-parcelis-gray">
                  The saved URL is unavailable. Enter a new URL to replace it.
                </p>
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
