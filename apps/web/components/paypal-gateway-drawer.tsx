"use client";

import {
  Button,
  Checkbox,
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
  Input,
  Label,
  Select,
} from "@parcelis/ui";
import { payPalGatewaySettingsInput } from "@parcelis/schemas";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { FormEvent, ReactNode } from "react";
import { FaPaypal } from "react-icons/fa";
import { apiClient } from "./api-client";
import { LoadingState } from "./loading-state";

const credentialFields = [
  { name: "clientId", label: "Client ID" },
  { name: "partnerMerchantId", label: "Partner merchant ID" },
  { name: "partnerAttributionId", label: "Partner attribution ID" },
] as const;

function SettingsSection({
  title,
  description,
  controlId,
  children,
}: {
  title: string;
  description?: string;
  controlId?: string;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-4 py-5 first:pt-0 sm:flex-row sm:gap-8">
      <div className="flex flex-col gap-1 sm:w-1/3">
        {controlId ? (
          <Label htmlFor={controlId} className="text-base font-semibold">
            {title}
          </Label>
        ) : (
          <h3 className="font-semibold text-parcelis-charcoal">{title}</h3>
        )}
        {description ? <p className="text-sm text-parcelis-gray">{description}</p> : null}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-4">{children}</div>
    </section>
  );
}

export function PayPalGatewayDrawer({
  organizationId,
  isSetup,
  onClose,
}: {
  organizationId: number;
  isSetup: boolean;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const settings = useQuery({
    queryKey: ["paypal", "gateway-settings", organizationId],
    queryFn: () => apiClient.paypal.gatewaySettings.query(),
  });
  const save = useMutation({
    mutationFn: (formData: FormData) => {
      const input = payPalGatewaySettingsInput.parse({
        ...Object.fromEntries(formData),
        clientSecret: String(formData.get("clientSecret") ?? "").trim() || undefined,
        cardsEnabled: formData.has("cardsEnabled"),
      });
      return apiClient.paypal.saveGatewaySettings.mutate(input);
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["paypal"] });
      onClose();
    },
  });
  const saved = settings.data;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    save.mutate(new FormData(event.currentTarget));
  }

  return (
    <Drawer
      open
      onOpenChange={(open) => {
        if (!open && !save.isPending) onClose();
      }}
    >
      <DrawerContent size="lg" aria-labelledby="paypal-gateway-title">
        <DrawerHeader className="flex items-start justify-between gap-3">
          <DrawerTitle id="paypal-gateway-title" className="flex min-w-0 items-center gap-3">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-md border border-parcelis-border bg-white text-[#003087]">
              <FaPaypal aria-hidden="true" className="size-5" />
            </span>
            {isSetup ? "Set up PayPal gateway" : "Edit PayPal gateway"}
          </DrawerTitle>
          <DrawerClose disabled={save.isPending} />
        </DrawerHeader>
        <form className="flex min-h-0 flex-1 flex-col" onSubmit={submit}>
          <div className="flex-1 overflow-y-auto px-4 py-6 md:px-6">
            {settings.isPending ? <LoadingState label="Loading gateway settings…" /> : null}
            {settings.error || save.error ? (
              <p className="mb-4 text-sm text-red-700" role="alert">
                {(settings.error ?? save.error)?.message}
              </p>
            ) : null}
            {saved ? (
              <fieldset disabled={save.isPending} className="divide-y divide-parcelis-border">
                <SettingsSection
                  title="Connection"
                  description="Changing the PayPal app or mode requires reconnecting and issuing new payment links."
                >
                  <div className="flex flex-col gap-2">
                    <Label htmlFor="paypal-environment">Mode</Label>
                    <Select id="paypal-environment" name="environment" defaultValue={saved.environment}>
                      <option value="sandbox">Sandbox (test mode)</option>
                      <option value="live">Live</option>
                    </Select>
                  </div>
                </SettingsSection>
                <SettingsSection title="Enable card payments" controlId="paypal-cards-enabled">
                  <Checkbox id="paypal-cards-enabled" name="cardsEnabled" defaultChecked={saved.cardsEnabled} />
                </SettingsSection>
                <SettingsSection
                  title="API credentials"
                  description="Enter the PayPal platform credentials for this organization. Environment overrides take precedence when set."
                >
                  {credentialFields.map(({ name, label }) => (
                    <div className="flex flex-col gap-2" key={name}>
                      <Label htmlFor={`paypal-${name}`}>{label}</Label>
                      <Input
                        id={`paypal-${name}`}
                        name={name}
                        defaultValue={saved[name]}
                        maxLength={512}
                        required
                        autoComplete="off"
                        spellCheck={false}
                      />
                    </div>
                  ))}
                  <div className="flex flex-col gap-2">
                    <Label htmlFor="paypal-client-secret">Client secret</Label>
                    <Input
                      id="paypal-client-secret"
                      name="clientSecret"
                      type="password"
                      required={!saved.hasClientSecret}
                      maxLength={512}
                      autoComplete="new-password"
                    />
                    {saved.hasClientSecret ? (
                      <p className="text-sm text-parcelis-gray">Leave blank to keep the existing secret.</p>
                    ) : null}
                  </div>
                </SettingsSection>
                <SettingsSection
                  title="Webhooks"
                  description="Register the organization’s webhook URL in the PayPal app, then enter its webhook ID."
                >
                  {saved.webhookUrl ? (
                    <div className="flex flex-col gap-2">
                      <Label htmlFor="paypal-webhook-url">Webhook URL</Label>
                      <Input
                        id="paypal-webhook-url"
                        value={saved.webhookUrl}
                        readOnly
                        onFocus={(event) => event.currentTarget.select()}
                      />
                    </div>
                  ) : null}
                  <div className="flex flex-col gap-2">
                    <Label htmlFor="paypal-webhook-id">Webhook ID</Label>
                    <Input
                      id="paypal-webhook-id"
                      name="webhookId"
                      defaultValue={saved.webhookId}
                      maxLength={512}
                      required
                      autoComplete="off"
                      spellCheck={false}
                    />
                  </div>
                </SettingsSection>
              </fieldset>
            ) : null}
          </div>
          <DrawerFooter className="flex items-center justify-between gap-3">
            <Button type="button" variant="secondary" className="min-w-40" onClick={onClose} disabled={save.isPending}>
              Cancel
            </Button>
            <Button type="submit" className="min-w-40" disabled={!saved || save.isPending}>
              {save.isPending ? "Saving…" : "Save changes"}
            </Button>
          </DrawerFooter>
        </form>
      </DrawerContent>
    </Drawer>
  );
}
