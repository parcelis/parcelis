"use client";

import { useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import {
  getBillingCalendarDate,
  leaseAmendmentInputSchema,
  leaseTenantBillingStepSchema,
  type LeaseAmendmentInput,
} from "@parcelis/schemas";
import {
  Button,
  Checkbox,
  DatePicker,
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
  Input,
  Label,
  Select,
  Textarea,
} from "@parcelis/ui";
import { formatCurrency } from "../lib/format";
import { LoadingState } from "./loading-state";
import { apiClient, queryKeys } from "./api-client";

type Lease = NonNullable<Awaited<ReturnType<typeof apiClient.leases.byId.query>>>;
type Preview = Awaited<ReturnType<typeof apiClient.leases.previewAmendment.query>>;

function cents(value: string) {
  return /^(?:\d+|\d*\.\d{1,2})$/.test(value.trim()) ? Math.round(Number(value) * 100) : undefined;
}

function dollars(value: number | null) {
  return value === null ? "" : (value / 100).toFixed(2);
}

const dateValue = (value: Date | string | null) => (value ? new Date(value).toISOString().slice(0, 10) : "");

export function LeaseTenantAmendmentDrawer({
  leaseId,
  onClose,
  onSaved,
}: {
  leaseId: number;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const leaseQuery = useQuery({
    queryKey: queryKeys.leases.byId(leaseId),
    queryFn: () => apiClient.leases.byId.query({ id: leaseId }),
    staleTime: 0,
  });
  const lease = leaseQuery.isFetchedAfterMount && !leaseQuery.isError ? leaseQuery.data : undefined;
  if (lease && !lease.hasPendingAmendment) {
    return <LeaseAmendmentDrawer lease={lease} mode="tenants" canViewTenants onClose={onClose} onSaved={onSaved} />;
  }
  return (
    <Drawer
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DrawerContent className="text-left" size="sm">
        <DrawerHeader className="flex items-center gap-3">
          <DrawerClose />
          <DrawerTitle>Edit Tenants</DrawerTitle>
        </DrawerHeader>
        {leaseQuery.isPending || (!leaseQuery.isError && !leaseQuery.isFetchedAfterMount) ? (
          <LoadingState label="Loading lease…" />
        ) : (
          <div className="flex flex-col items-start gap-3 p-6" role="alert">
            <p>
              {lease?.hasPendingAmendment
                ? "A lease amendment is pending. Wait for it to take effect before editing residents."
                : (leaseQuery.error?.message ?? "Lease not found.")}
            </p>
            {leaseQuery.error ? (
              <Button className="min-w-40" variant="secondary" onClick={() => void leaseQuery.refetch()}>
                Retry
              </Button>
            ) : null}
          </div>
        )}
      </DrawerContent>
    </Drawer>
  );
}

export function LeaseAmendmentDrawer({
  lease,
  mode,
  canViewTenants,
  onClose,
  onSaved,
}: {
  lease: Lease;
  mode: "terms" | "tenants";
  canViewTenants: boolean;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const [showValidation, setShowValidation] = useState(false);
  const organization = useQuery({
    queryKey: queryKeys.organizations.active,
    queryFn: () => apiClient.organizations.active.query(),
  });
  const today = organization.data?.timeZone ? getBillingCalendarDate(organization.data.timeZone) : null;
  const [expectedRevision] = useState(lease.revision);
  const [effectiveOn, setEffectiveOn] = useState("");
  const [endsOn, setEndsOn] = useState(dateValue(lease.endsOn));
  const [monthlyRent, setMonthlyRent] = useState(dollars(lease.monthlyRentCents));
  const [rentDueDay, setRentDueDay] = useState(String(lease.rentDueDay));
  const [responsibility, setResponsibility] = useState(lease.billingResponsibility ?? "joint");
  const [tenantIds, setTenantIds] = useState(lease.tenants.map(({ id }) => id));
  const [shares, setShares] = useState(
    Object.fromEntries(
      lease.tenantAllocations.map((allocation) => [
        allocation.tenantId,
        { rent: dollars(allocation.rentShareCents), deposit: dollars(allocation.depositShareCents) },
      ]),
    ),
  );
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [review, setReview] = useState<{ input: LeaseAmendmentInput; preview: Preview } | null>(null);
  const residents = useQuery({
    enabled: mode === "tenants" && canViewTenants,
    queryKey: queryKeys.tenants.list,
    queryFn: () => apiClient.tenants.list.query(),
  });
  const choices = new Map(lease.tenants.map((tenant) => [tenant.id, tenant]));
  if (mode === "tenants") {
    for (const tenant of residents.data ?? []) if (!tenant.archivedAt) choices.set(tenant.id, tenant);
  }
  const preview = useMutation({
    mutationFn: (input: LeaseAmendmentInput) => apiClient.leases.previewAmendment.query(input),
    onSuccess: (result, input) => setReview({ input, preview: result }),
    onError: (failure) => setError(failure.message),
  });
  const apply = useMutation({
    mutationFn: (value: NonNullable<typeof review>) =>
      apiClient.leases.applyAmendment.mutate({ ...value.input, previewToken: value.preview.previewToken }),
    onSuccess: onSaved,
    onError: (failure) => setError(failure.message),
  });
  const pending = preview.isPending || apply.isPending;
  const money = (value: number | null) => (value === null ? "—" : formatCurrency(value, lease.currencyCode));

  const input = {
    leaseId: lease.id,
    expectedRevision,
    effectiveOn,
    endsOn: endsOn || null,
    monthlyRentCents: cents(monthlyRent),
    rentDueDay: Number(rentDueDay),
    ...(canViewTenants
      ? {
          billingResponsibility: responsibility,
          tenantIds,
          tenantAllocations:
            responsibility === "joint"
              ? []
              : tenantIds.map((tenantId) => ({
                  tenantId,
                  rentShareCents: cents(shares[tenantId]?.rent ?? ""),
                  depositShareCents: cents(shares[tenantId]?.deposit || "0"),
                })),
        }
      : {
          billingResponsibility: lease.billingResponsibility ?? "joint",
          tenantIds: lease.tenants.map(({ id }) => id),
          tenantAllocations: lease.tenantAllocations,
        }),
    reason,
  };
  const result = leaseAmendmentInputSchema.safeParse(input);
  const validation: Record<string, string> = {};
  const recordIssues = (issues: ReadonlyArray<{ path: PropertyKey[]; message: string }>) => {
    for (const issue of issues) {
      const key = issue.path.join(".");
      validation[key] ??= issue.message;
    }
  };
  if (!result.success) recordIssues(result.error.issues);
  if (!effectiveOn) validation.effectiveOn = "Select an effective date.";
  if (cents(monthlyRent) === undefined || cents(monthlyRent) === 0)
    validation.monthlyRentCents = "Enter a positive monthly rent with up to two decimal places.";
  if (result.success) {
    const billing = leaseTenantBillingStepSchema.safeParse({
      ...result.data,
      securityDepositCents: lease.securityDepositCents,
      // This setting does not affect the shared allocation checks.
      allowPartialPayments: false,
    });
    if (!billing.success) recordIssues(billing.error.issues);
    const before = {
      endsOn: dateValue(lease.endsOn) || null,
      monthlyRentCents: lease.monthlyRentCents,
      rentDueDay: lease.rentDueDay,
      billingResponsibility: lease.billingResponsibility ?? "joint",
      tenantIds: lease.tenants.map(({ id }) => id).sort((a, b) => a - b),
      tenantAllocations: [...lease.tenantAllocations].sort((a, b) => a.tenantId - b.tenantId),
    };
    const after = {
      endsOn: result.data.endsOn,
      monthlyRentCents: result.data.monthlyRentCents,
      rentDueDay: result.data.rentDueDay,
      billingResponsibility: result.data.billingResponsibility,
      tenantIds: [...result.data.tenantIds].sort((a, b) => a - b),
      tenantAllocations: [...result.data.tenantAllocations].sort((a, b) => a.tenantId - b.tenantId),
    };
    if (JSON.stringify(before) === JSON.stringify(after))
      validation.form = "Change at least one lease term or resident before previewing.";
  }
  const startsOn = dateValue(lease.startsOn);
  const priorEffective = dateValue(lease.amendmentEffectiveOn);
  function effectiveDateError(date: string) {
    if (!today) return "The organization's date settings are not available yet.";
    if (date < today) return "The effective date cannot be in the past.";
    if (date < startsOn) return "The effective date cannot precede the lease start.";
    if (date !== startsOn && !date.endsWith("-01"))
      return "Choose the lease start date or the first day of a billing month.";
    if (priorEffective && (priorEffective > today || date <= priorEffective))
      return "Choose a date after the previous amendment has taken effect.";
    if (lease.endsOn && date.slice(0, 7) > dateValue(lease.endsOn).slice(0, 7))
      return "Choose an effective date within the existing lease term.";
    return null;
  }
  if (effectiveOn) {
    const message = effectiveDateError(effectiveOn);
    if (message) validation.effectiveOn = message;
  }
  if (lease.termType === "fixed" && !endsOn) validation.endsOn = "Select an end date for this fixed-term lease.";
  else if (endsOn && effectiveOn && endsOn < effectiveOn)
    validation.endsOn = "The end date cannot precede the effective date.";
  if (validation.rentDueDay) validation.rentDueDay = "Enter a whole-number rent due day from 1 to 31.";
  for (const index of input.tenantAllocations.keys()) {
    const rentKey = `tenantAllocations.${index}.rentShareCents`;
    const depositKey = `tenantAllocations.${index}.depositShareCents`;
    if (validation[rentKey]) validation[rentKey] = "Enter a positive rent share with up to two decimal places.";
    if (validation[depositKey])
      validation[depositKey] = "Enter a valid deposit share of zero or more, with up to two decimal places.";
  }
  const fieldErrors = showValidation ? validation : {};
  function fieldProps(key: string) {
    return {
      "aria-invalid": Boolean(fieldErrors[key]),
      "aria-describedby": fieldErrors[key] ? `amendment-error-${key}` : undefined,
    };
  }
  function fieldError(key: string) {
    return fieldErrors[key] ? (
      <p id={`amendment-error-${key}`} role="alert" className="text-sm text-red-700">
        {fieldErrors[key]}
      </p>
    ) : null;
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setError("");
    if (review) {
      apply.mutate(review);
      return;
    }
    setShowValidation(true);
    if (!result.success || Object.keys(validation).length > 0) {
      requestAnimationFrame(() => formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
      return;
    }
    preview.mutate(result.data);
  }

  return (
    <Drawer
      open
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
    >
      <DrawerContent className="text-left" size={mode === "tenants" ? "sm" : "md"}>
        <DrawerHeader className="flex items-center gap-3">
          <DrawerClose disabled={pending} />
          <DrawerTitle>{mode === "terms" ? "Edit Lease" : "Edit Tenants"}</DrawerTitle>
        </DrawerHeader>
        <form
          ref={formRef}
          noValidate
          onChange={() => setError("")}
          onSubmit={submit}
          className="flex min-h-0 flex-1 flex-col"
        >
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">
            {review ? (
              <>
                <h3 className="font-semibold text-parcelis-charcoal">Invoice preview</h3>
                <p className="text-sm text-parcelis-gray">
                  Effective {review.input.effectiveOn}. Review the changes before applying.
                </p>
                {review.preview.changes.length === 0 ? (
                  <p className="text-sm">No existing invoices will change.</p>
                ) : (
                  <ul className="flex flex-col divide-y divide-parcelis-border rounded-md border border-parcelis-border">
                    {review.preview.changes.map((change) => (
                      <li
                        className="flex flex-wrap justify-between gap-x-3 gap-y-1 px-3 py-2 text-sm"
                        key={change.sourceKey}
                      >
                        <span>
                          {change.invoiceNumber === null ? "New invoice" : `Invoice #${change.invoiceNumber}`} ·{" "}
                          {change.periodStartsOn}
                        </span>
                        <span>
                          {change.afterCents === null
                            ? "Remove"
                            : `${money(change.beforeCents)} → ${money(change.afterCents)}`}
                        </span>
                        {change.dueOn ? (
                          <span className="w-full text-parcelis-gray">
                            Due{" "}
                            {change.beforeDueOn && change.beforeDueOn !== change.dueOn
                              ? `${change.beforeDueOn} → `
                              : ""}
                            {change.dueOn}
                          </span>
                        ) : null}
                        {canViewTenants && change.recipientTenantIds.length ? (
                          <span className="w-full text-parcelis-gray">
                            {change.recipientTenantIds
                              .map((id) => {
                                const tenant = choices.get(id);
                                return tenant ? `${tenant.firstName} ${tenant.lastName}` : `Tenant #${id}`;
                              })
                              .join(", ")}
                          </span>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                )}
              </>
            ) : (
              <fieldset className="flex flex-col gap-4" disabled={pending}>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="amendment-effective-on">Effective date</Label>
                  <DatePicker
                    id="amendment-effective-on"
                    {...fieldProps("effectiveOn")}
                    aria-describedby={[
                      "amendment-effective-on-description",
                      fieldProps("effectiveOn")["aria-describedby"],
                    ]
                      .filter(Boolean)
                      .join(" ")}
                    disabled={pending || !today}
                    disabledDates={(date) => Boolean(effectiveDateError(date.toISOString().slice(0, 10)))}
                    value={effectiveOn}
                    onChange={(value) => {
                      setEffectiveOn(value);
                      setError("");
                    }}
                  />
                  {fieldError("effectiveOn")}
                  <p id="amendment-effective-on-description" className="text-xs text-parcelis-gray">
                    Choose the lease start date or the first day of a future billing month.
                  </p>
                </div>
                {mode === "terms" ? (
                  <div className="flex flex-wrap gap-4">
                    <div className="flex min-w-32 flex-1 flex-col gap-1.5">
                      <Label htmlFor="amendment-rent">Monthly rent</Label>
                      <Input
                        className="aria-invalid:border-red-700"
                        id="amendment-rent"
                        {...fieldProps("monthlyRentCents")}
                        disabled={!canViewTenants && responsibility === "individual"}
                        inputMode="decimal"
                        required
                        value={monthlyRent}
                        onChange={(event) => setMonthlyRent(event.target.value)}
                      />
                      {fieldError("monthlyRentCents")}
                    </div>
                    <div className="flex min-w-32 flex-1 flex-col gap-1.5">
                      <Label htmlFor="amendment-due-day">Rent due day</Label>
                      <Input
                        className="aria-invalid:border-red-700"
                        id="amendment-due-day"
                        {...fieldProps("rentDueDay")}
                        type="number"
                        min={1}
                        max={31}
                        required
                        value={rentDueDay}
                        onChange={(event) => setRentDueDay(event.target.value)}
                      />
                      {fieldError("rentDueDay")}
                    </div>
                    {lease.termType === "fixed" ? (
                      <div className="flex min-w-36 flex-1 flex-col gap-1.5">
                        <Label htmlFor="amendment-ends-on">Lease end date</Label>
                        <DatePicker
                          id="amendment-ends-on"
                          {...fieldProps("endsOn")}
                          disabled={pending}
                          disabledDates={(date) =>
                            Boolean(effectiveOn && date.toISOString().slice(0, 10) < effectiveOn)
                          }
                          value={endsOn}
                          onChange={(value) => {
                            setEndsOn(value);
                            setError("");
                          }}
                        />
                        {fieldError("endsOn")}
                      </div>
                    ) : null}
                  </div>
                ) : canViewTenants ? (
                  <fieldset className="flex flex-col gap-2" tabIndex={-1} {...fieldProps("tenantIds")}>
                    <legend className="mb-2 text-sm font-medium">Residents</legend>
                    {residents.isLoading ? (
                      <p role="status" className="text-sm">
                        Loading residents…
                      </p>
                    ) : null}
                    {residents.error ? (
                      <p role="alert" className="text-sm text-red-700">
                        {residents.error.message}{" "}
                        <Button type="button" variant="secondary" onClick={() => void residents.refetch()}>
                          Retry
                        </Button>
                      </p>
                    ) : null}
                    {choices.size === 0 && !residents.isLoading && !residents.error ? (
                      <p className="text-sm">No eligible residents found.</p>
                    ) : null}
                    <div className="flex max-h-48 flex-col gap-2 overflow-y-auto">
                      {[...choices.values()].map((tenant) => (
                        <Label key={tenant.id} className="flex items-center gap-2">
                          <Checkbox
                            checked={tenantIds.includes(tenant.id)}
                            onCheckedChange={(checked) => {
                              setError("");
                              setTenantIds((current) =>
                                checked === true ? [...current, tenant.id] : current.filter((id) => id !== tenant.id),
                              );
                            }}
                          />
                          {tenant.firstName} {tenant.lastName}
                        </Label>
                      ))}
                    </div>
                    {fieldError("tenantIds")}
                  </fieldset>
                ) : null}
                {canViewTenants ? (
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="amendment-responsibility">Billing responsibility</Label>
                    <Select
                      id="amendment-responsibility"
                      value={responsibility}
                      onChange={(event) =>
                        setResponsibility(event.target.value === "individual" ? "individual" : "joint")
                      }
                    >
                      <option value="joint">Joint</option>
                      <option value="individual">Individual</option>
                    </Select>
                  </div>
                ) : null}
                {canViewTenants && responsibility === "individual"
                  ? tenantIds.map((id) => {
                      const tenant = choices.get(id);
                      return (
                        <fieldset
                          className="flex flex-wrap gap-3 rounded-md border border-parcelis-border p-3"
                          key={id}
                          tabIndex={-1}
                          {...fieldProps("tenantAllocations")}
                        >
                          <legend className="px-1 text-sm font-medium">
                            {tenant ? `${tenant.firstName} ${tenant.lastName}` : `Tenant #${id}`}
                          </legend>
                          {(["rent", "deposit"] as const).map((field) =>
                            field === "deposit" && lease.securityDepositCents === 0 ? null : (
                              <div className="flex min-w-32 flex-1 flex-col gap-1.5" key={field}>
                                <Label htmlFor={`amendment-${field}-${id}`}>
                                  {field === "rent" ? "Rent share" : "Deposit share"}
                                </Label>
                                <Input
                                  className="aria-invalid:border-red-700"
                                  id={`amendment-${field}-${id}`}
                                  {...fieldProps(
                                    `tenantAllocations.${tenantIds.indexOf(id)}.${field === "rent" ? "rentShareCents" : "depositShareCents"}`,
                                  )}
                                  inputMode="decimal"
                                  required={field === "rent"}
                                  value={shares[id]?.[field] ?? ""}
                                  onChange={(event) => {
                                    const value = event.target.value;
                                    setShares((current) => ({
                                      ...current,
                                      [id]: { rent: "", deposit: "", ...current[id], [field]: value },
                                    }));
                                  }}
                                />
                                {fieldError(
                                  `tenantAllocations.${tenantIds.indexOf(id)}.${field === "rent" ? "rentShareCents" : "depositShareCents"}`,
                                )}
                              </div>
                            ),
                          )}
                        </fieldset>
                      );
                    })
                  : null}
                {fieldError("tenantAllocations")}
                {fieldError("securityDepositCents")}
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="amendment-reason">Reason for change</Label>
                  <Textarea
                    className="aria-invalid:border-red-700"
                    id="amendment-reason"
                    {...fieldProps("reason")}
                    required
                    maxLength={1000}
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                  />
                  {fieldError("reason")}
                </div>
              </fieldset>
            )}
            {!review ? fieldError("form") : null}
            {!review && organization.isPending ? (
              <p role="status" className="text-sm text-parcelis-gray">
                Loading date settings…
              </p>
            ) : null}
            {!review && !today && !organization.isPending ? (
              <p role="alert" className="text-sm text-red-700">
                Unable to load organization date settings.{" "}
                <Button type="button" variant="secondary" onClick={() => void organization.refetch()}>
                  Retry
                </Button>
              </p>
            ) : null}
            {error ? (
              <p role="alert" className="rounded-md bg-red-50 p-3 text-sm text-red-700">
                {error}
              </p>
            ) : null}
          </div>
          <DrawerFooter className="flex flex-wrap items-center justify-between gap-3">
            <Button
              className="min-w-40"
              disabled={pending}
              variant="secondary"
              onClick={() => {
                if (!review) return onClose();
                setReview(null);
                setError("");
              }}
              type="button"
            >
              {review ? "Back" : "Cancel"}
            </Button>
            <Button
              className="ml-auto min-w-40"
              disabled={
                pending ||
                (!review && (!today || (mode === "tenants" && (residents.isPending || Boolean(residents.error)))))
              }
              type="submit"
            >
              {apply.isPending
                ? "Applying…"
                : preview.isPending
                  ? "Loading preview…"
                  : review
                    ? "Apply amendment"
                    : "Preview invoices"}
              {!review ? <ChevronRight className="h-4 w-4" /> : null}
            </Button>
          </DrawerFooter>
        </form>
      </DrawerContent>
    </Drawer>
  );
}
