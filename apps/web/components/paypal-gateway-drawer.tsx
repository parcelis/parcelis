"use client";

import {
  Button,
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
  Input,
  Label,
  Select,
  Switch,
} from "@parcelis/ui";
import { payPalGatewaySettingsInput } from "@parcelis/schemas";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState, type FormEvent } from "react";
import { FaPaypal } from "react-icons/fa";
import { apiClient } from "./api-client";
import { GatewaySettingsSection, GatewaySettingsTabs } from "./gateway-settings-layout";
import { LoadingState } from "./loading-state";

const credentialFields = [
  { name: "clientId", label: "Client ID" },
  { name: "partnerMerchantId", label: "Partner merchant ID" },
  { name: "partnerAttributionId", label: "Partner attribution ID" },
] as const;

const sectionTabs = [
  { key: "connection", label: "Connection" },
  { key: "settings", label: "Settings" },
  { key: "credentials", label: "Credentials" },
  { key: "webhooks", label: "Webhooks" },
] as const;
type SectionTab = (typeof sectionTabs)[number]["key"];
type MethodEdits = Partial<
  Pick<
    Awaited<ReturnType<typeof apiClient.paypal.gatewaySettings.query>>,
    "cardsEnabled" | "payPalEnabled" | "venmoEnabled" | "creditEnabled"
  >
>;

export function PayPalGatewayDrawer({
  organizationId,
  isSetup,
  onClose,
}: {
  organizationId: number;
  isSetup: boolean;
  onClose: () => void;
}) {
  const [activeTab, setActiveTab] = useState<SectionTab>("connection");
  const sectionsId = useId();
  const [methodEdits, setMethodEdits] = useState<MethodEdits>({});
  const [friendlyNameEdit, setFriendlyNameEdit] = useState<string>();
  const queryClient = useQueryClient();
  const settings = useQuery({
    queryKey: ["paypal", "gateway-settings", organizationId],
    queryFn: () => apiClient.paypal.gatewaySettings.query(),
  });
  const saved = settings.data;
  const methodSettings = saved && { ...saved, ...methodEdits };
  const save = useMutation({
    mutationFn: (formData: FormData) => {
      const friendlyName = String(formData.get("friendlyName") ?? "").trim();
      const input = payPalGatewaySettingsInput.parse({
        ...Object.fromEntries(formData),
        friendlyName: friendlyName === saved?.friendlyName ? undefined : friendlyName || null,
        clientSecret: String(formData.get("clientSecret") ?? "").trim() || undefined,
        cardsEnabled: formData.get("cardsEnabled") === "true",
        payPalEnabled: formData.get("payPalEnabled") === "true",
        venmoEnabled: formData.get("venmoEnabled") === "true",
        creditEnabled: formData.get("creditEnabled") === "true",
        tokenizeEnabled: formData.get("tokenizeEnabled") === "true",
      });
      return apiClient.paypal.saveGatewaySettings.mutate(input);
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["paypal"] });
      onClose();
    },
  });
  const error = settings.error?.message ?? save.error?.message ?? saved?.clientSecretError;

  function panelProps(tab: SectionTab) {
    return {
      id: `${sectionsId}-${tab}`,
      role: "region",
      "aria-labelledby": `${sectionsId}-${tab}-button`,
      hidden: activeTab !== tab,
      className: "pt-4",
    };
  }

  function editMethod(method: keyof MethodEdits, enabled: boolean) {
    setMethodEdits((current) => {
      const next = { ...current };
      if (enabled === saved?.[method]) delete next[method];
      else next[method] = enabled;
      return next;
    });
  }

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
            {error ? (
              <p className="mb-4 text-sm text-red-700" role="alert">
                {error}
              </p>
            ) : null}
            {saved && methodSettings ? (
              <fieldset disabled={save.isPending}>
                <GatewaySettingsTabs id={sectionsId} tabs={sectionTabs} activeTab={activeTab} onChange={setActiveTab} />
                <div {...panelProps("connection")}>
                  <GatewaySettingsSection
                    title="Connection"
                    description="Set a friendly label for this gateway and choose the connection mode."
                  >
                    <div className="flex flex-col gap-2">
                      <Label htmlFor="paypal-friendly-name">Friendly name</Label>
                      <Input
                        id="paypal-friendly-name"
                        name="friendlyName"
                        value={friendlyNameEdit ?? saved.friendlyName}
                        onChange={(event) => setFriendlyNameEdit(event.target.value)}
                        maxLength={64}
                        placeholder="PayPal"
                        autoComplete="off"
                        spellCheck={false}
                      />
                    </div>
                    <div className="flex flex-col gap-2">
                      <Label htmlFor="paypal-environment">Mode</Label>
                      <Select id="paypal-environment" name="environment" defaultValue={saved.environment}>
                        <option value="sandbox">Sandbox (test mode)</option>
                        <option value="live">Live</option>
                      </Select>
                    </div>
                    <p className="text-sm text-parcelis-gray">
                      Changing the PayPal app or mode requires reconnecting and issuing new payment links.
                    </p>
                  </GatewaySettingsSection>
                </div>
                <div {...panelProps("settings")}>
                  <GatewaySettingsSection
                    title="Payment methods"
                    description="Choose which checkout methods are available for this PayPal connection."
                  >
                    <input type="hidden" name="cardsEnabled" value={String(methodSettings.cardsEnabled)} />
                    <input type="hidden" name="payPalEnabled" value={String(methodSettings.payPalEnabled)} />
                    <input type="hidden" name="venmoEnabled" value={String(methodSettings.venmoEnabled)} />
                    <input type="hidden" name="creditEnabled" value={String(methodSettings.creditEnabled)} />
                    <input type="hidden" name="tokenizeEnabled" value="false" />
                    <div className="flex items-center justify-between gap-4">
                      <div className="space-y-1">
                        <Label htmlFor="paypal-method-paypal">PayPal</Label>
                        <p className="text-sm text-parcelis-gray">Show wallet checkout with PayPal funding.</p>
                      </div>
                      <Switch
                        id="paypal-method-paypal"
                        checked={methodSettings.payPalEnabled}
                        onCheckedChange={(checked) => editMethod("payPalEnabled", checked)}
                      />
                    </div>
                    <div className="flex items-center justify-between gap-4">
                      <div className="space-y-1">
                        <Label htmlFor="paypal-method-venmo">Venmo</Label>
                        <p className="text-sm text-parcelis-gray">Enable Venmo when the invoice currency is USD.</p>
                      </div>
                      <Switch
                        id="paypal-method-venmo"
                        checked={methodSettings.venmoEnabled}
                        onCheckedChange={(checked) => editMethod("venmoEnabled", checked)}
                      />
                    </div>
                    <div className="flex items-center justify-between gap-4">
                      <div className="space-y-1">
                        <Label htmlFor="paypal-method-credit">Credit card (wallet)</Label>
                        <p className="text-sm text-parcelis-gray">Allow credit card funding in the PayPal wallet button.</p>
                      </div>
                      <Switch
                        id="paypal-method-credit"
                        checked={methodSettings.creditEnabled}
                        onCheckedChange={(checked) => editMethod("creditEnabled", checked)}
                      />
                    </div>
                    <div className="flex items-center justify-between gap-4">
                      <div className="space-y-1">
                        <Label htmlFor="paypal-method-advanced-cards">Advanced card payments</Label>
                        <p className="text-sm text-parcelis-gray">
                          {saved.cardProcessingApproved === false
                            ? "PayPal has not approved advanced cards for this account. Refresh the account status after PayPal approves it."
                            : "Show PayPal advanced card fields at checkout."}
                        </p>
                      </div>
                      <Switch
                        id="paypal-method-advanced-cards"
                        checked={methodSettings.cardsEnabled}
                        disabled={!methodSettings.cardsEnabled && saved.cardProcessingApproved === false}
                        onCheckedChange={(checked) => editMethod("cardsEnabled", checked)}
                      />
                    </div>
                    <div className="flex items-center justify-between gap-4">
                      <div className="space-y-1">
                        <Label htmlFor="paypal-method-tokenize">Tokenize Payments</Label>
                        <p className="text-sm text-parcelis-gray">
                          Not available yet. This will stay disabled until tokenization support is implemented.
                        </p>
                      </div>
                      <Switch
                        id="paypal-method-tokenize"
                        checked={false}
                        disabled
                      />
                    </div>
                  </GatewaySettingsSection>
                </div>
                <div {...panelProps("credentials")}>
                  <GatewaySettingsSection
                    title="API credentials"
                    description="Enter the PayPal platform credentials for this organization. Environment overrides take precedence when set."
                  >
                    {credentialFields.map(({ name, label }) => (
                      <div className="flex flex-col gap-2" key={name}>
                        <Label htmlFor={`paypal-${name}`}>{label}</Label>
                        <Input
                          id={`paypal-${name}`}
                          name={name}
                          aria-required="true"
                          defaultValue={saved[name]}
                          maxLength={512}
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
                        aria-required={!saved.hasClientSecret}
                        type="password"
                        maxLength={512}
                        autoComplete="new-password"
                      />
                      {saved.hasClientSecret ? (
                        <p className="text-sm text-parcelis-gray">Leave blank to keep the existing secret.</p>
                      ) : null}
                    </div>
                  </GatewaySettingsSection>
                </div>
                <div {...panelProps("webhooks")}>
                  <GatewaySettingsSection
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
                        aria-required="true"
                        defaultValue={saved.webhookId}
                        maxLength={512}
                        autoComplete="off"
                        spellCheck={false}
                      />
                    </div>
                  </GatewaySettingsSection>
                </div>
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
