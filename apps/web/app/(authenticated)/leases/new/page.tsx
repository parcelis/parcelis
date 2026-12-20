"use client";

import * as React from "react";
import Image from "next/image";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import {
  ArrowLeft,
  Building2,
  CalendarDays,
  CalendarRange,
  Check,
  ChevronDown,
  ChevronRight,
  DoorOpen,
  FileText,
  Mail,
  Phone,
  Plus,
  Search,
  TriangleAlert,
  UserRound,
} from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  AlertDescription,
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertTitle,
  Button,
  Calendar,
  Card,
  CardContent,
  CardHeader,
  Checkbox,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Input,
  Label,
  Popover,
  PopoverContent,
  PopoverTrigger,
  RadioGroup,
  RadioGroupItem,
  Select,
  Spinner,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Textarea,
  ToggleGroup,
  ToggleGroupItem,
} from "@parcelis/ui";
import {
  getBillingCalendarDate,
  getLeaseDepositObligations,
  invoicePaymentMethods,
  leasePropertyStepSchema,
  leaseDepositTermsSchema,
  leaseTenantBillingStepSchema,
  leaseTermsStepSchema,
  planLeaseDeposits,
  planLeaseRentCharges,
  type CreatePropertyInput,
  type LeaseDepositTerms,
} from "@parcelis/schemas";
import { apiClient, queryKeys } from "../../../../components/api-client";
import { LeaseCreationStepper, leaseCreationSteps } from "../../../../components/lease-creation-stepper";
import { formatCurrency as formatMoney } from "../../../../lib/format";
import { hasPermission } from "../../../../components/property-access";
import { LoadingState } from "../../../../components/loading-state";
import {
  initialPropertyFormState,
  PropertyDrawer,
  type PropertyFormState,
} from "../../../../components/property-drawer";
import { uploadPropertyImage } from "../../../../components/property-image-upload";
import { entityCreatedMessage } from "../../../../components/toast-messages";
import { TenantDrawer, initialTenantFormState, type TenantFormState } from "../../../../components/tenant-drawer";
import { uploadTenantImage } from "../../../../components/tenant-image-upload";
import { getInvoiceLink, getLeaseLink } from "../../../../lib/entity-links";

type LeaseDraft = {
  version: 6;
  currentStep: string;
  propertyId: number | null;
  unitId: number | null;
  tenantIds: number[];
  termType: "fixed" | "month_to_month";
  startsOn: string;
  endsOn: string;
  monthlyRentCents: number | null;
  rentChargeId: number | null;
  securityDepositCents: number | null;
  depositTerms: LeaseDepositTerms[];
  renewalDepositTreatment: "carry_over" | "new_charge" | null;
  rentDueDay: number;
  billingResponsibility: "joint" | "individual";
  allowPartialPayments: boolean;
  tenantAllocations: Array<{
    tenantId: number;
    rentShareCents: number;
    depositShareCents: number;
  }>;
};

type LeaseDraftIdentity = {
  leaseDraftKey: string;
  leaseId: number | null;
  revision: number;
};

const initialLeaseDraft: LeaseDraft = {
  version: 6,
  currentStep: leaseCreationSteps[0]?.id ?? "property",
  propertyId: null,
  unitId: null,
  tenantIds: [],
  termType: "fixed",
  startsOn: "",
  endsOn: "",
  monthlyRentCents: null,
  rentChargeId: null,
  securityDepositCents: null,
  depositTerms: [],
  renewalDepositTreatment: null,
  rentDueDay: 1,
  billingResponsibility: "joint",
  allowPartialPayments: true,
  tenantAllocations: [],
};

function formatCurrency(cents: number, currency = "USD") {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    maximumFractionDigits: 0,
  }).format(cents / 100);
}

function updateDepositBilling(
  draft: LeaseDraft,
  update: Partial<Pick<LeaseDraft, "securityDepositCents" | "tenantAllocations">>,
): LeaseDraft {
  const next = { ...draft, ...update };
  const previousAmounts = new Map(
    getLeaseDepositObligations(draft).map(({ tenantId, amountCents }) => [tenantId, amountCents]),
  );
  const nextAmounts = new Map(
    getLeaseDepositObligations(next).map(({ tenantId, amountCents }) => [tenantId, amountCents]),
  );
  return {
    ...next,
    depositTerms: draft.depositTerms.flatMap((terms) => {
      const amount = nextAmounts.get(terms.tenantId);
      if (amount === undefined) return [];
      return [amount === previousAmounts.get(terms.tenantId) ? terms : { ...terms, payment: null }];
    }),
  };
}

type LeaseDraftSaveError = {
  kind: "conflict" | "other";
  message: string;
};

function getLeaseDraftSaveError(error: Error): LeaseDraftSaveError {
  const code = (error as Error & { data?: { code?: string } }).data?.code;
  return {
    kind: code === "CONFLICT" ? "conflict" : "other",
    message:
      code === "CONFLICT"
        ? "This lease draft changed in another session. Reload the draft before continuing."
        : error.message,
  };
}
// Extracts the relevant data from a LeaseDraft for saving to the server.
function getLeaseDraftSaveData(draft: LeaseDraft, defaultRentChargeId: number | null, canSetPartialPayments: boolean) {
  return {
    propertyId: draft.propertyId,
    unitId: draft.unitId,
    tenantIds: draft.tenantIds,
    termType: draft.termType,
    startsOn: draft.startsOn,
    endsOn: draft.endsOn,
    monthlyRentCents: draft.monthlyRentCents,
    rentChargeId: draft.rentChargeId ?? defaultRentChargeId,
    securityDepositCents: draft.securityDepositCents,
    depositTerms: draft.depositTerms,
    renewalDepositTreatment: draft.renewalDepositTreatment,
    rentDueDay: draft.rentDueDay,
    billingResponsibility: draft.billingResponsibility,
    allowPartialPayments: !draft.allowPartialPayments || canSetPartialPayments ? draft.allowPartialPayments : undefined,
    ...(draft.billingResponsibility === "individual"
      ? { tenantAllocations: synchronizeTenantAllocations(draft.tenantIds, draft.tenantAllocations) }
      : {}),
    draftStep: draft.currentStep,
  };
}

function getLeaseDraftSaveFingerprint(
  draft: LeaseDraft,
  defaultRentChargeId: number | null,
  canSetPartialPayments: boolean,
) {
  return JSON.stringify(getLeaseDraftSaveData(draft, defaultRentChargeId, canSetPartialPayments));
}

function formatCurrencyExact(cents: number, currency: string) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(cents / 100);
}

function formatCurrencyInput(cents: number | null) {
  return cents === null ? "" : (cents / 100).toFixed(2);
}

function parseCurrencyInput(value: string) {
  if (!value) return null;
  const amount = Number(value);
  return Number.isFinite(amount) && amount >= 0 ? Math.round(amount * 100) : null;
}

function parseDateInput(value: string) {
  if (!value) return undefined;
  const [year, month, day] = value.split("-").map(Number);
  if (!year || !month || !day) return undefined;
  return new Date(year, month - 1, day);
}

function formatDateInput(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function formatDateLabel(date: Date) {
  return new Intl.DateTimeFormat("en-US", { day: "numeric", month: "long", year: "numeric" }).format(date);
}

function formatCalendarDateLabel(value: string) {
  return formatDateLabel(parseDateInput(value) ?? new Date(value));
}

function formatDayOfMonth(day: number) {
  const remainder = day % 100;
  if (remainder >= 11 && remainder <= 13) return `${day}th`;
  const suffix = day % 10 === 1 ? "st" : day % 10 === 2 ? "nd" : day % 10 === 3 ? "rd" : "th";
  return `${day}${suffix}`;
}

function formatPercentage(cents: number, totalCents: number | null) {
  if (!totalCents) return "0";
  return ((cents / totalCents) * 100).toFixed(2);
}

function parsePercentageInput(value: string, totalCents: number | null) {
  if (!value || !totalCents) return 0;
  const percentage = Number(value);
  return Number.isFinite(percentage) && percentage >= 0 ? Math.round((percentage / 100) * totalCents) : 0;
}

function splitCentsEvenly(totalCents: number | null, count: number) {
  if (!totalCents || count === 0) return Array.from({ length: count }, () => 0);
  const baseShareCents = Math.floor(totalCents / count);
  const remainderCents = totalCents % count;

  return Array.from({ length: count }, (_, index) => baseShareCents + (index < remainderCents ? 1 : 0));
}

function createEqualTenantAllocations(
  tenantIds: number[],
  monthlyRentCents: number | null,
  securityDepositCents: number | null,
): LeaseDraft["tenantAllocations"] {
  const rentShares = splitCentsEvenly(monthlyRentCents, tenantIds.length);
  const depositShares = splitCentsEvenly(securityDepositCents, tenantIds.length);

  return tenantIds.map((tenantId, index) => ({
    tenantId,
    rentShareCents: rentShares[index] ?? 0,
    depositShareCents: depositShares[index] ?? 0,
  }));
}

function synchronizeTenantAllocations(tenantIds: number[], allocations: LeaseDraft["tenantAllocations"]) {
  const allocationsByTenantId = new Map(allocations.map((allocation) => [allocation.tenantId, allocation]));

  return tenantIds.map(
    (tenantId) =>
      allocationsByTenantId.get(tenantId) ?? {
        tenantId,
        rentShareCents: 0,
        depositShareCents: 0,
      },
  );
}

function PropertySelector({
  onValueChange,
  error,
  value,
}: {
  error: string | null;
  onValueChange: (selection: { propertyId: number; unitId: number; monthlyRentCents: number }) => void;
  value: number | null;
}) {
  const [expandedPropertyIds, setExpandedPropertyIds] = React.useState<Set<number>>(() => new Set());
  const [availabilityFilter, setAvailabilityFilter] = React.useState<"available" | "all">("available");
  const [groupByProperty, setGroupByProperty] = React.useState(true);
  const propertiesQuery = useQuery({
    queryKey: queryKeys.properties.list,
    queryFn: () => apiClient.properties.list.query(),
  });

  if (propertiesQuery.isLoading) return <LoadingState label="Loading available properties" />;
  if (propertiesQuery.error) {
    return <div className="p-6 text-sm font-medium text-red-700">{propertiesQuery.error.message}</div>;
  }

  const propertyGroups = (propertiesQuery.data ?? []).flatMap((property) => {
    if (property.status === "archived") return [];
    const units = property.units
      .filter((unit) => !unit.archivedAt)
      .map((unit) => ({ ...unit, isAvailable: !unit.isOccupied }))
      .filter((unit) => availabilityFilter === "all" || unit.isAvailable);
    return units.length > 0 ? [{ property, units }] : [];
  });

  function toggleProperty(propertyId: number) {
    setExpandedPropertyIds((current) => {
      const next = new Set(current);
      if (next.has(propertyId)) next.delete(propertyId);
      else next.add(propertyId);
      return next;
    });
  }

  return (
    <div className="w-full text-left">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-parcelis-border px-5 py-4">
        <div className="hidden items-center gap-2 md:flex">
          <ToggleGroup
            aria-label="Property availability"
            onValueChange={(nextValue) => setAvailabilityFilter(nextValue as "available" | "all")}
            value={availabilityFilter}
          >
            <ToggleGroupItem value="available">Available</ToggleGroupItem>
            <ToggleGroupItem value="all">All Properties</ToggleGroupItem>
          </ToggleGroup>
          <Button onClick={() => setGroupByProperty((current) => !current)} type="button" variant="secondary">
            {groupByProperty ? "Grouped By Property" : "Not Grouped"}
          </Button>
        </div>
        <div className="flex w-full md:hidden">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button className="w-full justify-between" type="button" variant="secondary">
                View options
                <ChevronDown className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="min-w-56">
              <p className="px-3 pb-1 pt-2 text-xs font-semibold uppercase tracking-wide text-parcelis-gray">
                Availability
              </p>
              <DropdownMenuItem onSelect={() => setAvailabilityFilter("available")}>
                <Check className={`h-4 w-4 ${availabilityFilter === "available" ? "opacity-100" : "opacity-0"}`} />
                Available
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setAvailabilityFilter("all")}>
                <Check className={`h-4 w-4 ${availabilityFilter === "all" ? "opacity-100" : "opacity-0"}`} />
                All properties
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <p className="px-3 pb-1 pt-2 text-xs font-semibold uppercase tracking-wide text-parcelis-gray">View</p>
              <DropdownMenuItem onSelect={() => setGroupByProperty(true)}>
                <Check className={`h-4 w-4 ${groupByProperty ? "opacity-100" : "opacity-0"}`} />
                Grouped by property
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setGroupByProperty(false)}>
                <Check className={`h-4 w-4 ${!groupByProperty ? "opacity-100" : "opacity-0"}`} />
                List view
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      {error ? (
        <Alert className="rounded-none border-x-0" variant="destructive">
          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <AlertTitle>{error}</AlertTitle>
        </Alert>
      ) : null}
      {propertyGroups.length === 0 ? (
        <div className="p-6 text-sm text-parcelis-gray">
          {availabilityFilter === "available" ? "No available properties were found." : "No properties were found."}
        </div>
      ) : (
        <div className="overflow-x-auto">
          <Table className="min-w-[720px] border-collapse">
            <TableHeader className="bg-parcelis-porcelain text-xs uppercase text-parcelis-gray">
              <TableRow className="border-0">
                <TableHead className="w-1/2 px-5 py-3 font-semibold">Property / Unit</TableHead>
                <TableHead className="px-5 py-3 font-semibold">Address</TableHead>
                <TableHead className="px-5 py-3 text-right font-semibold">Monthly Rent</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {groupByProperty
                ? propertyGroups.map(({ property, units }) => {
                    const isExpanded = expandedPropertyIds.has(property.id);
                    const rents = units.map((unit) => unit.marketRateCents);
                    const minimumRent = Math.min(...rents);
                    const maximumRent = Math.max(...rents);
                    const availableUnitCount = units.filter((unit) => unit.isAvailable).length;
                    return (
                      <React.Fragment key={property.id}>
                        <TableRow
                          className="cursor-pointer border-t border-parcelis-border transition-colors hover:bg-parcelis-porcelain/60"
                          onClick={() => toggleProperty(property.id)}
                        >
                          <TableCell className="px-5 py-4">
                            <div className="flex items-center gap-4">
                              <button
                                aria-expanded={isExpanded}
                                aria-label={`${isExpanded ? "Collapse" : "Expand"} ${property.name} units`}
                                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-parcelis-border text-parcelis-gray hover:bg-white"
                                onClick={(event) => {
                                  event.stopPropagation();
                                  toggleProperty(property.id);
                                }}
                                type="button"
                              >
                                <ChevronRight
                                  className={`h-4 w-4 transition-transform ${isExpanded ? "rotate-90" : ""}`}
                                />
                              </button>
                              <span className="relative flex h-14 w-20 shrink-0 items-center justify-center overflow-hidden rounded-md bg-parcelis-porcelain text-parcelis-charcoal">
                                {property.imageUrl ? (
                                  <Image
                                    alt={`${property.name} property`}
                                    className="object-cover"
                                    fill
                                    sizes="80px"
                                    src={property.imageUrl}
                                    unoptimized
                                  />
                                ) : (
                                  <Building2 className="h-5 w-5" />
                                )}
                              </span>
                              <span className="min-w-0">
                                <span className="block font-semibold text-parcelis-charcoal">{property.name}</span>
                                <span className="block text-sm text-parcelis-gray">
                                  {availabilityFilter === "all"
                                    ? `${availableUnitCount} of ${units.length} available`
                                    : `${units.length} available ${units.length === 1 ? "unit" : "units"}`}
                                </span>
                              </span>
                            </div>
                          </TableCell>
                          <TableCell className="max-w-72 whitespace-normal px-5 py-4 text-parcelis-gray">
                            {property.line1}
                            {property.line2 ? `, ${property.line2}` : ""}, {property.city}, {property.region}{" "}
                            {property.postalCode}
                          </TableCell>
                          <TableCell className="px-5 py-4 text-right font-semibold text-parcelis-charcoal">
                            {minimumRent === maximumRent
                              ? formatCurrency(minimumRent)
                              : `${formatCurrency(minimumRent)}–${formatCurrency(maximumRent)}`}
                          </TableCell>
                        </TableRow>
                        {isExpanded
                          ? units.map((unit) => {
                              const isSelected = value === unit.id;
                              return (
                                <TableRow
                                  aria-selected={isSelected}
                                  className={`border-t border-parcelis-border transition-colors ${
                                    unit.isAvailable ? "cursor-pointer hover:bg-parcelis-porcelain/80" : "opacity-60"
                                  } ${isSelected ? "bg-parcelis-green/10" : "bg-parcelis-porcelain/45"}`}
                                  key={unit.id}
                                  onClick={() => {
                                    if (unit.isAvailable) {
                                      onValueChange({
                                        propertyId: property.id,
                                        unitId: unit.id,
                                        monthlyRentCents: unit.marketRateCents,
                                      });
                                    }
                                  }}
                                >
                                  <TableCell className="px-5 py-3">
                                    <label
                                      className={`flex items-center gap-3 pl-12 ${
                                        unit.isAvailable ? "cursor-pointer" : "cursor-not-allowed"
                                      }`}
                                      onClick={(event) => event.stopPropagation()}
                                    >
                                      <input
                                        checked={isSelected}
                                        className="h-4 w-4 accent-parcelis-green"
                                        disabled={!unit.isAvailable}
                                        name="lease-unit"
                                        onChange={() =>
                                          onValueChange({
                                            propertyId: property.id,
                                            unitId: unit.id,
                                            monthlyRentCents: unit.marketRateCents,
                                          })
                                        }
                                        type="radio"
                                        value={unit.id}
                                      />
                                      <span className="flex h-9 w-9 items-center justify-center rounded-md bg-white text-parcelis-charcoal">
                                        <DoorOpen className="h-4 w-4" />
                                      </span>
                                      <span>
                                        <span className="block font-semibold text-parcelis-charcoal">
                                          Unit {unit.name}
                                        </span>
                                        {!unit.isAvailable ? (
                                          <span className="block text-xs text-parcelis-gray">Unavailable</span>
                                        ) : null}
                                      </span>
                                    </label>
                                  </TableCell>
                                  <TableCell className="max-w-72 whitespace-normal px-5 py-3 text-parcelis-gray">
                                    {property.line1}
                                    {property.line2 ? `, ${property.line2}` : ""}, {property.city}, {property.region}{" "}
                                    {property.postalCode}
                                  </TableCell>
                                  <TableCell className="px-5 py-3 text-right font-semibold text-parcelis-charcoal">
                                    {formatCurrency(unit.marketRateCents)}
                                  </TableCell>
                                </TableRow>
                              );
                            })
                          : null}
                      </React.Fragment>
                    );
                  })
                : propertyGroups.flatMap(({ property, units }) =>
                    units.map((unit) => {
                      const isSelected = value === unit.id;
                      return (
                        <TableRow
                          aria-selected={isSelected}
                          className={`border-t border-parcelis-border transition-colors ${
                            unit.isAvailable ? "cursor-pointer hover:bg-parcelis-porcelain/60" : "opacity-60"
                          } ${isSelected ? "bg-parcelis-green/10" : ""}`}
                          key={unit.id}
                          onClick={() => {
                            if (unit.isAvailable) {
                              onValueChange({
                                propertyId: property.id,
                                unitId: unit.id,
                                monthlyRentCents: unit.marketRateCents,
                              });
                            }
                          }}
                        >
                          <TableCell className="px-5 py-4">
                            <label
                              className={`flex items-center gap-4 ${unit.isAvailable ? "cursor-pointer" : "cursor-not-allowed"}`}
                              onClick={(event) => event.stopPropagation()}
                            >
                              <input
                                checked={isSelected}
                                className="h-4 w-4 accent-parcelis-green"
                                disabled={!unit.isAvailable}
                                name="lease-unit"
                                onChange={() =>
                                  onValueChange({
                                    propertyId: property.id,
                                    unitId: unit.id,
                                    monthlyRentCents: unit.marketRateCents,
                                  })
                                }
                                type="radio"
                                value={unit.id}
                              />
                              <span className="relative flex h-14 w-20 shrink-0 items-center justify-center overflow-hidden rounded-md bg-parcelis-porcelain text-parcelis-charcoal">
                                {property.imageUrl ? (
                                  <Image
                                    alt={`${property.name} property`}
                                    className="object-cover"
                                    fill
                                    sizes="80px"
                                    src={property.imageUrl}
                                    unoptimized
                                  />
                                ) : (
                                  <Building2 className="h-5 w-5" />
                                )}
                              </span>
                              <span className="min-w-0">
                                <span className="block font-semibold text-parcelis-charcoal">{property.name}</span>
                                <span className="block text-sm text-parcelis-gray">
                                  Unit {unit.name}
                                  {unit.isAvailable ? "" : " · Unavailable"}
                                </span>
                              </span>
                            </label>
                          </TableCell>
                          <TableCell className="max-w-72 whitespace-normal px-5 py-4 text-parcelis-gray">
                            {property.line1}
                            {property.line2 ? `, ${property.line2}` : ""}, {property.city}, {property.region}{" "}
                            {property.postalCode}
                          </TableCell>
                          <TableCell className="px-5 py-4 text-right font-semibold text-parcelis-charcoal">
                            {formatCurrency(unit.marketRateCents)}
                          </TableCell>
                        </TableRow>
                      );
                    }),
                  )}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}

function ResidentsSelector({
  currencyCode,
  allowPartialPayments,
  billingResponsibility,
  canSetPartialPayments,
  partialPaymentsPolicyStatus,
  partialPaymentsPolicyError,
  onRetryPartialPaymentsPolicyLookup,
  error,
  onAllowPartialPaymentsChange,
  onBillingResponsibilityChange,
  onMonthlyRentCentsChange,
  charges,
  rentChargeId,
  onRentChargeChange,
  onSecurityDepositCentsChange,
  onTenantAllocationsChange,
  onValueChange,
  monthlyRentCents,
  securityDepositCents,
  tenantAllocations,
  value,
}: {
  currencyCode: string;
  allowPartialPayments: boolean;
  billingResponsibility: LeaseDraft["billingResponsibility"];
  canSetPartialPayments: boolean;
  partialPaymentsPolicyStatus: "loading" | "error" | "ready";
  partialPaymentsPolicyError: string | null;
  onRetryPartialPaymentsPolicyLookup: () => void;
  error?: string | null;
  onAllowPartialPaymentsChange: (allowPartialPayments: boolean) => void;
  onBillingResponsibilityChange: (billingResponsibility: LeaseDraft["billingResponsibility"]) => void;
  onMonthlyRentCentsChange: (monthlyRentCents: number | null) => void;
  charges: Array<{ id: number; name: string; description: string | null; isDefault: boolean }>;
  rentChargeId: number | null;
  onRentChargeChange: (id: number) => void;
  onSecurityDepositCentsChange: (securityDepositCents: number | null) => void;
  onTenantAllocationsChange: (tenantAllocations: LeaseDraft["tenantAllocations"]) => void;
  onValueChange: (tenantIds: number[]) => void;
  monthlyRentCents: number | null;
  securityDepositCents: number | null;
  tenantAllocations: LeaseDraft["tenantAllocations"];
  value: number[];
}) {
  const formatAmount = (cents: number) => formatCurrency(cents, currencyCode);
  const formatExactAmount = (cents: number) => formatCurrencyExact(cents, currencyCode);
  const [search, setSearch] = React.useState("");
  const [isSearchOpen, setIsSearchOpen] = React.useState(false);
  const searchInputRef = React.useRef<HTMLInputElement>(null);
  const [availabilityFilter, setAvailabilityFilter] = React.useState<"available" | "all">("available");
  const [rentAllocationMode, setRentAllocationMode] = React.useState<"percentage" | "amount">("percentage");
  const [depositAllocationMode, setDepositAllocationMode] = React.useState<"percentage" | "amount">("percentage");
  const [allocationInputs, setAllocationInputs] = React.useState<Record<string, string>>({});
  const [monthlyRentInput, setMonthlyRentInput] = React.useState(() => formatCurrencyInput(monthlyRentCents));
  const [securityDepositInput, setSecurityDepositInput] = React.useState(() =>
    formatCurrencyInput(securityDepositCents),
  );
  const tenantsQuery = useQuery({
    queryKey: queryKeys.tenants.list,
    queryFn: () => apiClient.tenants.list.query(),
  });

  React.useEffect(() => {
    setMonthlyRentInput(formatCurrencyInput(monthlyRentCents));
  }, [monthlyRentCents]);

  React.useEffect(() => {
    setSecurityDepositInput(formatCurrencyInput(securityDepositCents));
  }, [securityDepositCents]);

  React.useEffect(() => {
    if (isSearchOpen) searchInputRef.current?.focus();
  }, [isSearchOpen]);

  const tenants = (tenantsQuery.data ?? []).filter((tenant) => tenant.tenantStatus !== "archived");
  const query = search.trim().toLowerCase();
  const filteredTenants = tenants
    .filter((tenant) =>
      [tenant.firstName, tenant.lastName, tenant.email, tenant.phone ?? ""].some((field) =>
        field.toLowerCase().includes(query),
      ),
    )
    .filter(
      (tenant) =>
        availabilityFilter === "all" ||
        value.includes(tenant.id) ||
        !tenant.leases.some((lease) => lease.status === "active" || lease.status === "notice"),
    );
  const selectedTenants = tenants.filter((tenant) => value.includes(tenant.id));
  const selectedAllocations = synchronizeTenantAllocations(value, tenantAllocations);
  const displayedAllocations =
    billingResponsibility === "joint"
      ? createEqualTenantAllocations(value, monthlyRentCents, securityDepositCents)
      : selectedAllocations;
  const allocatedRentCents = displayedAllocations.reduce((total, allocation) => total + allocation.rentShareCents, 0);
  const allocatedDepositCents = displayedAllocations.reduce(
    (total, allocation) => total + allocation.depositShareCents,
    0,
  );
  const billingValidationMessages = [
    ...(monthlyRentCents === null || monthlyRentCents <= 0 ? ["Enter a monthly rent amount greater than $0."] : []),
    ...(securityDepositCents === null ? ["Enter the security deposit amount."] : []),
    ...(billingResponsibility === "individual" &&
    displayedAllocations.some((allocation) => allocation.rentShareCents <= 0)
      ? ["Each tenant must have a rent allocation greater than $0.00."]
      : []),
    ...(billingResponsibility === "individual" && monthlyRentCents !== null && allocatedRentCents !== monthlyRentCents
      ? [
          `Rent allocations total ${formatExactAmount(allocatedRentCents)}; ${formatExactAmount(
            monthlyRentCents,
          )} is required.`,
        ]
      : []),
    ...(billingResponsibility === "individual" &&
    securityDepositCents !== null &&
    allocatedDepositCents !== securityDepositCents
      ? [
          `Deposit allocations total ${formatExactAmount(allocatedDepositCents)}; ${formatExactAmount(
            securityDepositCents,
          )} is required.`,
        ]
      : []),
  ];

  function toggleResidentSelection(tenantId: number) {
    onValueChange(value.includes(tenantId) ? value.filter((id) => id !== tenantId) : [...value, tenantId]);
  }

  function updateTenantAllocation(
    tenantId: number,
    field: "rentShareCents" | "depositShareCents",
    inputValue: string,
    mode: "percentage" | "amount",
  ) {
    const totalCents = field === "rentShareCents" ? monthlyRentCents : securityDepositCents;
    const shareCents =
      mode === "percentage" ? parsePercentageInput(inputValue, totalCents) : (parseCurrencyInput(inputValue) ?? 0);

    onTenantAllocationsChange(
      synchronizeTenantAllocations(value, tenantAllocations).map((allocation) =>
        allocation.tenantId === tenantId ? { ...allocation, [field]: shareCents } : allocation,
      ),
    );
  }

  if (tenantsQuery.isLoading) return <LoadingState label="Loading tenants" />;
  if (tenantsQuery.error) {
    return <div className="p-6 text-sm font-medium text-red-700">{tenantsQuery.error.message}</div>;
  }

  return (
    <div className="w-full text-left">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-parcelis-border px-5 py-4">
        <div className="flex w-full flex-wrap items-center justify-between gap-2 md:w-auto md:justify-start">
          <ToggleGroup
            aria-label="Tenant availability"
            onValueChange={(nextValue) => setAvailabilityFilter(nextValue as "available" | "all")}
            value={availabilityFilter}
          >
            <ToggleGroupItem value="available">Available</ToggleGroupItem>
            <ToggleGroupItem value="all">All Tenants</ToggleGroupItem>
          </ToggleGroup>
          <Button
            aria-expanded={isSearchOpen}
            aria-label="Search tenants"
            className="h-10 w-10 px-0 md:hidden"
            onClick={() => setIsSearchOpen((open) => !open)}
            type="button"
            variant="secondary"
          >
            <Search className="h-4 w-4" />
          </Button>
          <label
            className={`${isSearchOpen ? "flex w-full" : "hidden"} h-10 items-center gap-2 rounded-md border border-parcelis-border bg-white px-3 text-sm text-parcelis-gray md:flex md:min-w-80`}
          >
            <Search className="h-4 w-4" />
            <Input
              aria-label="Search tenants"
              className="h-auto min-w-0 flex-1 border-0 bg-transparent p-0 focus:border-transparent"
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search tenants"
              ref={searchInputRef}
              value={search}
            />
          </label>
        </div>
        <div className="flex items-center gap-5">
          <span className="text-sm font-semibold text-parcelis-charcoal">
            {value.length} {value.length === 1 ? "resident" : "residents"} selected
          </span>
        </div>
      </div>
      {error && value.length === 0 ? (
        <Alert className="rounded-none border-x-0" variant="destructive">
          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <AlertTitle>{error}</AlertTitle>
        </Alert>
      ) : null}
      {filteredTenants.length === 0 ? (
        <div className="p-6 text-sm text-parcelis-gray">
          {tenants.length === 0
            ? "No tenants yet."
            : availabilityFilter === "available" && !query
              ? "No available tenants were found."
              : "No tenants match your search."}
        </div>
      ) : (
        <div className="overflow-x-auto">
          <Table className="min-w-[860px] border-collapse">
            <TableHeader className="bg-parcelis-porcelain text-xs uppercase text-parcelis-gray">
              <TableRow className="border-0">
                <TableHead className="w-16 px-5 py-3 font-semibold">Select</TableHead>
                <TableHead className="w-72 px-5 py-3 font-semibold">Tenant</TableHead>
                <TableHead className="w-72 px-5 py-3 font-semibold">Contact</TableHead>
                <TableHead className="px-5 py-3 font-semibold">Current Lease</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredTenants.map((tenant) => {
                const isSelected = value.includes(tenant.id);
                const currentLease = tenant.leases.find(
                  (lease) => lease.status === "active" || lease.status === "notice",
                );
                return (
                  <TableRow
                    aria-selected={isSelected}
                    className={`border-t border-parcelis-border ${
                      isSelected ? "bg-parcelis-green/10" : "hover:bg-parcelis-porcelain/60"
                    }`}
                    key={tenant.id}
                  >
                    <TableCell className="px-5 py-4">
                      <Checkbox
                        aria-label={`Select ${tenant.firstName} ${tenant.lastName}`}
                        checked={isSelected}
                        onCheckedChange={() => toggleResidentSelection(tenant.id)}
                      />
                    </TableCell>
                    <TableCell className="px-5 py-4">
                      <div className="flex items-center gap-3">
                        <span className="relative flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full bg-parcelis-porcelain text-parcelis-green">
                          {tenant.imageUrl ? (
                            <Image
                              alt={`${tenant.firstName} ${tenant.lastName}`}
                              className="object-cover"
                              fill
                              sizes="40px"
                              src={tenant.imageUrl}
                              unoptimized
                            />
                          ) : (
                            <UserRound className="h-4 w-4" />
                          )}
                        </span>
                        <span className="font-semibold text-parcelis-charcoal">
                          {tenant.firstName} {tenant.lastName}
                        </span>
                      </div>
                    </TableCell>
                    <TableCell className="px-5 py-4 text-sm text-parcelis-gray">
                      <span className="flex items-center gap-2">
                        <Mail className="h-4 w-4 text-parcelis-green" />
                        {tenant.email}
                      </span>
                      {tenant.phone ? (
                        <span className="mt-1 flex items-center gap-2">
                          <Phone className="h-4 w-4 text-parcelis-green" />
                          {tenant.phone}
                        </span>
                      ) : null}
                    </TableCell>
                    <TableCell className="px-5 py-4 text-sm text-parcelis-gray">
                      {currentLease ? (
                        <>
                          <span className="block font-medium text-parcelis-charcoal">
                            {currentLease.property?.name ?? "Property not set"}
                          </span>
                          <span>Unit {currentLease.unitLabel}</span>
                        </>
                      ) : (
                        "No current lease"
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
      <section className="border-t border-parcelis-border px-5 py-8 md:px-6">
        <p className="text-sm font-semibold uppercase tracking-[0.14em] text-parcelis-green">Resident billing</p>
        <div className="mt-5 flex flex-col gap-8 xl:flex-row xl:gap-10">
          <div className="min-w-0 flex-1">
            <div className="flex flex-col gap-4 sm:flex-row">
              <label className="flex flex-1 flex-col gap-2 text-sm font-semibold text-parcelis-charcoal">
                Monthly rent ({currencyCode})
                <Input
                  inputMode="decimal"
                  onBlur={() => onMonthlyRentCentsChange(parseCurrencyInput(monthlyRentInput))}
                  onChange={(event) => setMonthlyRentInput(event.target.value)}
                  placeholder="0.00"
                  type="text"
                  value={monthlyRentInput}
                />
              </label>
              <label className="flex flex-1 flex-col gap-2 text-sm font-semibold text-parcelis-charcoal">
                Security deposit ({currencyCode})
                <Input
                  inputMode="decimal"
                  onBlur={() => onSecurityDepositCentsChange(parseCurrencyInput(securityDepositInput))}
                  onChange={(event) => setSecurityDepositInput(event.target.value)}
                  placeholder="0.00"
                  type="text"
                  value={securityDepositInput}
                />
              </label>
            </div>

            <div className="mt-8">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h2 className="text-xl font-bold text-parcelis-charcoal">Tenant allocations</h2>
                  <p className="mt-2 text-sm leading-6 text-parcelis-gray">
                    {billingResponsibility === "individual"
                      ? "Set each tenant’s rent and deposit share."
                      : "All selected tenants share a single invoice and balance."}
                  </p>
                </div>
                {billingResponsibility === "individual" && selectedTenants.length > 0 ? (
                  <Button
                    onClick={() =>
                      onTenantAllocationsChange(
                        createEqualTenantAllocations(value, monthlyRentCents, securityDepositCents),
                      )
                    }
                    size="sm"
                    type="button"
                    variant="secondary"
                  >
                    Reset to equal shares
                  </Button>
                ) : null}
              </div>

              {selectedTenants.length > 0 ? (
                <div className="mt-5 overflow-x-auto rounded-md border border-parcelis-border bg-white">
                  <Table className="min-w-[620px] border-collapse">
                    <TableHeader className="bg-parcelis-porcelain text-xs uppercase text-parcelis-gray">
                      <TableRow className="border-0">
                        <TableHead className="px-4 py-3 font-semibold">Tenant</TableHead>
                        <TableHead className="px-4 py-3 font-semibold">
                          <span className="flex items-center justify-between gap-3">
                            Rent
                            <ToggleGroup
                              aria-label="Rent allocation input mode"
                              onValueChange={(nextValue) => setRentAllocationMode(nextValue as "percentage" | "amount")}
                              value={rentAllocationMode}
                            >
                              <ToggleGroupItem value="percentage">%</ToggleGroupItem>
                              <ToggleGroupItem value="amount">{currencyCode}</ToggleGroupItem>
                            </ToggleGroup>
                          </span>
                        </TableHead>
                        <TableHead className="px-4 py-3 font-semibold">
                          <span className="flex items-center justify-between gap-3">
                            Deposit
                            <ToggleGroup
                              aria-label="Deposit allocation input mode"
                              onValueChange={(nextValue) =>
                                setDepositAllocationMode(nextValue as "percentage" | "amount")
                              }
                              value={depositAllocationMode}
                            >
                              <ToggleGroupItem value="percentage">%</ToggleGroupItem>
                              <ToggleGroupItem value="amount">{currencyCode}</ToggleGroupItem>
                            </ToggleGroup>
                          </span>
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {selectedTenants.map((tenant) => {
                        const allocation = displayedAllocations.find((item) => item.tenantId === tenant.id)!;
                        const rentInputKey = `${tenant.id}:rent:${rentAllocationMode}`;
                        const depositInputKey = `${tenant.id}:deposit:${depositAllocationMode}`;
                        const rentInputValue =
                          allocationInputs[rentInputKey] ??
                          (rentAllocationMode === "percentage"
                            ? formatPercentage(allocation.rentShareCents, monthlyRentCents)
                            : formatCurrencyInput(allocation.rentShareCents));
                        const depositInputValue =
                          allocationInputs[depositInputKey] ??
                          (depositAllocationMode === "percentage"
                            ? formatPercentage(allocation.depositShareCents, securityDepositCents)
                            : formatCurrencyInput(allocation.depositShareCents));
                        return (
                          <TableRow key={tenant.id}>
                            <TableCell className="px-4 py-3 font-semibold text-parcelis-charcoal">
                              {tenant.firstName} {tenant.lastName}
                            </TableCell>
                            <TableCell className="px-4 py-3">
                              {billingResponsibility === "individual" ? (
                                <Input
                                  inputMode="decimal"
                                  onBlur={() => {
                                    updateTenantAllocation(
                                      tenant.id,
                                      "rentShareCents",
                                      rentInputValue,
                                      rentAllocationMode,
                                    );
                                    setAllocationInputs((current) => {
                                      const { [rentInputKey]: _removed, ...remaining } = current;
                                      return remaining;
                                    });
                                  }}
                                  onChange={(event) =>
                                    setAllocationInputs((current) => ({
                                      ...current,
                                      [rentInputKey]: event.target.value,
                                    }))
                                  }
                                  type="text"
                                  value={rentInputValue}
                                />
                              ) : (
                                <span className="block py-2 font-semibold text-parcelis-charcoal">
                                  {rentAllocationMode === "percentage"
                                    ? `${formatPercentage(allocation.rentShareCents, monthlyRentCents)}%`
                                    : formatAmount(allocation.rentShareCents)}
                                </span>
                              )}
                            </TableCell>
                            <TableCell className="px-4 py-3">
                              {billingResponsibility === "individual" ? (
                                <Input
                                  inputMode="decimal"
                                  onBlur={() => {
                                    updateTenantAllocation(
                                      tenant.id,
                                      "depositShareCents",
                                      depositInputValue,
                                      depositAllocationMode,
                                    );
                                    setAllocationInputs((current) => {
                                      const { [depositInputKey]: _removed, ...remaining } = current;
                                      return remaining;
                                    });
                                  }}
                                  onChange={(event) =>
                                    setAllocationInputs((current) => ({
                                      ...current,
                                      [depositInputKey]: event.target.value,
                                    }))
                                  }
                                  type="text"
                                  value={depositInputValue}
                                />
                              ) : (
                                <span className="block py-2 font-semibold text-parcelis-charcoal">
                                  {depositAllocationMode === "percentage"
                                    ? `${formatPercentage(allocation.depositShareCents, securityDepositCents)}%`
                                    : formatAmount(allocation.depositShareCents)}
                                </span>
                              )}
                            </TableCell>
                          </TableRow>
                        );
                      })}
                      <TableRow className="bg-parcelis-porcelain/60 dark:bg-parcelis-charcoal/55">
                        <TableCell className="px-4 py-3 font-semibold text-parcelis-charcoal dark:text-white">
                          Total
                        </TableCell>
                        <TableCell className="px-4 py-3 font-semibold text-parcelis-charcoal dark:text-white">
                          {rentAllocationMode === "percentage"
                            ? `${formatPercentage(allocatedRentCents, monthlyRentCents)}%`
                            : formatAmount(allocatedRentCents)}
                        </TableCell>
                        <TableCell className="px-4 py-3 font-semibold text-parcelis-charcoal dark:text-white">
                          {depositAllocationMode === "percentage"
                            ? `${formatPercentage(allocatedDepositCents, securityDepositCents)}%`
                            : formatAmount(allocatedDepositCents)}
                        </TableCell>
                      </TableRow>
                    </TableBody>
                  </Table>
                </div>
              ) : (
                <div className="mt-5 rounded-md border border-parcelis-border bg-white p-4 text-sm text-parcelis-gray">
                  Select at least one tenant to view allocations.
                </div>
              )}
              {billingValidationMessages.length > 0 ? (
                <Alert className="mt-4" variant="destructive">
                  <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
                  <div>
                    <AlertTitle>Complete tenant billing</AlertTitle>
                    <AlertDescription className="mt-1">
                      <ul className="list-disc space-y-1 pl-4">
                        {billingValidationMessages.map((message) => (
                          <li key={message}>{message}</li>
                        ))}
                      </ul>
                    </AlertDescription>
                  </div>
                </Alert>
              ) : null}
            </div>
          </div>

          <div className="xl:w-[30rem] xl:shrink-0 xl:border-l xl:border-parcelis-border xl:pl-10">
            <h2 className="text-xl font-bold text-parcelis-charcoal">Billing responsibility</h2>
            <RadioGroup
              className="mt-5 gap-5"
              onValueChange={(nextValue) => {
                if (nextValue === "joint" || nextValue === "individual") {
                  onBillingResponsibilityChange(nextValue);
                }
              }}
              value={billingResponsibility}
            >
              <label className="flex cursor-pointer items-start gap-3 rounded-md p-2 transition-colors hover:bg-parcelis-porcelain">
                <RadioGroupItem className="mt-0.5" value="joint" />
                <span>
                  <span className="block font-semibold text-parcelis-charcoal">
                    All tenants are equally responsible.
                  </span>
                  <span className="mt-1 block text-sm leading-6 text-parcelis-gray">
                    We’ll create one shared invoice. Every tenant can view the full amount and pay against the same
                    balance.
                  </span>
                </span>
              </label>

              <label className="flex cursor-pointer items-start gap-3 rounded-md p-2 transition-colors hover:bg-parcelis-porcelain">
                <RadioGroupItem className="mt-0.5" value="individual" />
                <span>
                  <span className="block font-semibold text-parcelis-charcoal">
                    Each tenant is responsible for their own portion.
                  </span>
                  <span className="mt-1 block text-sm leading-6 text-parcelis-gray">
                    We’ll create a separate invoice for each tenant based on their rent and deposit allocation.
                  </span>
                </span>
              </label>
            </RadioGroup>

            <div className="mt-8 flex items-center justify-between gap-4 border-t border-parcelis-border pt-6">
              <div>
                <Label htmlFor="lease-partial-payments" className="font-semibold text-parcelis-charcoal">
                  Partial payments
                </Label>
                {partialPaymentsPolicyStatus === "error" ? (
                  <div
                    className="mt-2 flex flex-wrap items-center gap-2 text-sm text-red-700"
                    id="lease-partial-payments-help"
                  >
                    <span>{partialPaymentsPolicyError ?? "Unable to load the partial payments policy."}</span>
                    <Button onClick={onRetryPartialPaymentsPolicyLookup} size="sm" type="button" variant="secondary">
                      Retry
                    </Button>
                  </div>
                ) : (
                  <p id="lease-partial-payments-help" className="mt-1 text-sm leading-6 text-parcelis-gray">
                    {partialPaymentsPolicyStatus === "loading"
                      ? "Checking organization partial payments policy…"
                      : canSetPartialPayments
                        ? "Tenants may submit partial invoice payments."
                        : "Partial payments must be enabled in Settings → Leasing → General."}
                  </p>
                )}
              </div>
              <Switch
                id="lease-partial-payments"
                aria-describedby="lease-partial-payments-help"
                checked={allowPartialPayments}
                disabled={partialPaymentsPolicyStatus !== "ready" || !canSetPartialPayments}
                onCheckedChange={onAllowPartialPaymentsChange}
              />
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}

type RenewalDepositReview = {
  securityDepositCents: number;
  currencyCode: string | null;
  organization: { currencyCode: string };
  invoices: Array<{
    id: number;
    invoiceNumber: number;
    amountCents: number;
    balanceCents: number;
    currencyCode: string;
  }>;
};

type RenewalGuidance = {
  nextDay: string | null;
  blockedMessage: string | null;
  gap: { from: string; to: string } | null;
  backdated: boolean;
  backdatedAllowed: boolean;
};

type RenewalSourceSummary = {
  id: number;
  status: string;
  startsOn: string | null;
  endsOn: string | null;
  property: { id: number; name: string } | null;
  unit: { id: number; name: string } | null;
  currencyCode: string;
};

type RenewalContext = {
  source: RenewalSourceSummary;
  reason: string | null;
  today: string;
  guidance: RenewalGuidance;
  depositInvoices: Array<{
    id: number;
    invoiceNumber: number;
    amountCents: number;
    balanceCents: number;
    currencyCode: string;
    payments: Array<{ id: number; amountCents: number; paidOn: string; paymentMethod: string }>;
  }> | null;
  permissions: { invoicesView: boolean; invoicesCreate: boolean; invoicesEdit: boolean };
  requiredConfirmations: {
    residentsStaying: boolean;
    agreedStartDate: boolean;
    backdatedCharges: boolean;
  };
};

type RenewalPreview = {
  leaseId: number;
  revision: number;
  startsOn: string | null;
  endsOn: string | null;
  reason: string | null;
  today: string;
  guidance: RenewalGuidance;
  source: RenewalSourceSummary;
  plannedRentInvoices: Array<{
    sourceKey: string;
    periodStartsOn: string;
    periodEndsOn: string;
    dueOn: string;
    amountCents: number;
    pastDue: boolean;
  }>;
  periodCount: number;
  rentTotalCents: number;
  sourceInvoices: Array<{
    id: number;
    invoiceNumber: number;
    isSecurityDeposit: boolean;
    amountCents: number;
    balanceCents: number;
    dueOn: string;
    status: string;
    currencyCode: string;
  }> | null;
  conflicts: Array<{
    code: string;
    message: string;
    leaseId?: number;
    invoiceId?: number;
    invoiceNumber?: number | null;
  }>;
  deposit: {
    treatment: "carry_over" | "new_charge" | null;
    carriedDepositCents: number;
    newDepositCents: number;
    newDepositCount: number;
  };
  requiredConfirmations: {
    residentsStaying: boolean;
    agreedStartDate: boolean;
    backdatedCharges: boolean;
    newDepositCharge: boolean;
    renewalReason: boolean;
  };
  permissions: { invoicesView: boolean };
};

function SourceDepositHistory({ deposit }: { deposit: RenewalDepositReview | null }) {
  if (!deposit) {
    return <p className="text-sm text-parcelis-gray">Source deposit details are hidden.</p>;
  }
  return (
    <div className="flex flex-col gap-2 text-sm">
      <h3 className="font-semibold">Source lease deposit</h3>
      {deposit.invoices.length ? (
        <ul className="flex flex-col gap-2">
          {deposit.invoices.map((invoice) => (
            <li key={invoice.id}>
              Invoice #{invoice.invoiceNumber} ·{" "}
              {formatMoney(invoice.amountCents - invoice.balanceCents, invoice.currencyCode)} recorded as received ·{" "}
              {formatMoney(invoice.balanceCents, invoice.currencyCode)} outstanding
            </li>
          ))}
        </ul>
      ) : deposit.securityDepositCents > 0 ? (
        <p>
          {formatMoney(
            deposit.securityDepositCents,
            deposit.currencyCode ?? deposit.organization.currencyCode ?? "USD",
          )}{" "}
          in the source terms. No open or paid deposit invoices found.
        </p>
      ) : (
        <p>No deposit recorded.</p>
      )}
    </div>
  );
}

function RenewalDepositSection({
  currencyCode,
  deposit,
  onTreatmentChange,
  securityDepositCents,
  sourceDepositCents,
  treatment,
}: {
  currencyCode: string;
  deposit: RenewalDepositReview | null;
  onTreatmentChange: (treatment: "carry_over" | "new_charge") => void;
  securityDepositCents: number | null;
  sourceDepositCents: number;
  treatment: LeaseDraft["renewalDepositTreatment"];
}) {
  if (treatment === null && sourceDepositCents <= 0) return null;
  const selected = treatment ?? "new_charge";
  const carriedDepositCents = sourceDepositCents || (securityDepositCents ?? 0);
  return (
    <section className="flex flex-col gap-4 border-t border-parcelis-border pt-6">
      <div>
        <h3 className="text-lg font-semibold text-parcelis-charcoal dark:text-white">Renewal security deposit</h3>
        <p className="mt-1 text-sm text-parcelis-gray">
          Choose how this renewal handles the existing security deposit.
        </p>
      </div>
      <SourceDepositHistory deposit={deposit} />
      <RadioGroup
        className="flex flex-col gap-3 md:flex-row"
        onValueChange={(value) => onTreatmentChange(value as "carry_over" | "new_charge")}
        value={selected}
      >
        <label
          className={`flex flex-1 cursor-pointer items-start gap-3 rounded-lg border p-4 ${
            selected === "carry_over"
              ? "border-parcelis-green bg-parcelis-green/10"
              : "border-parcelis-border hover:bg-parcelis-porcelain/60"
          }`}
        >
          <RadioGroupItem className="mt-1" value="carry_over" />
          <span className="flex flex-1 flex-col gap-1">
            <span className="font-semibold text-parcelis-charcoal">Carry over the existing deposit</span>
            <span className="text-sm leading-5 text-parcelis-gray">
              Keep the existing deposit invoices and balances on the source lease. No new deposit invoice is created.
            </span>
          </span>
        </label>
        <label
          className={`flex flex-1 cursor-pointer items-start gap-3 rounded-lg border p-4 ${
            selected === "new_charge"
              ? "border-parcelis-green bg-parcelis-green/10"
              : "border-parcelis-border hover:bg-parcelis-porcelain/60"
          }`}
        >
          <RadioGroupItem className="mt-1" value="new_charge" />
          <span className="flex flex-1 flex-col gap-1">
            <span className="font-semibold text-parcelis-charcoal">Create a new deposit charge</span>
            <span className="text-sm leading-5 text-parcelis-gray">
              Create a second deposit charge and set new deposit terms.
            </span>
          </span>
        </label>
      </RadioGroup>
      {selected === "new_charge" ? (
        <p role="alert" className="rounded-md bg-amber-50 p-3 text-sm text-amber-800">
          This creates a second deposit charge. The source lease’s deposit invoices and balances stay unchanged.
        </p>
      ) : (
        <p className="text-sm text-parcelis-gray">
          {formatMoney(carriedDepositCents, currencyCode)} is carried to this lease for the record.
        </p>
      )}
    </section>
  );
}

function SecurityDepositTerms({
  currencyCode,
  draft,
  onChange,
  canRecordPayment,
}: {
  currencyCode: string;
  draft: LeaseDraft;
  onChange: (terms: LeaseDepositTerms) => void;
  canRecordPayment: boolean;
}) {
  const formatExactAmount = (cents: number) => formatCurrencyExact(cents, currencyCode);
  const deposits = getLeaseDepositObligations(draft);
  const [collectedAmounts, setCollectedAmounts] = React.useState<Record<string, string | undefined>>({});
  const tenantsQuery = useQuery({ queryKey: queryKeys.tenants.list, queryFn: () => apiClient.tenants.list.query() });
  const tenantName = (id: number) => {
    const tenant = tenantsQuery.data?.find((tenant) => tenant.id === id);
    return tenant ? `${tenant.firstName} ${tenant.lastName}` : `Resident #${id}`;
  };

  if (!deposits.length) return null;

  return (
    <section className="flex flex-col gap-4 border-t border-parcelis-border pt-6">
      <h3 className="text-lg font-semibold text-parcelis-charcoal dark:text-white">Security deposits</h3>
      {deposits.map(({ tenantId, amountCents, recipientTenantIds }) => {
        const depositKey = tenantId ?? "joint";
        const terms = draft.depositTerms.find((entry) => entry.tenantId === tenantId) ?? {
          tenantId,
          dueOn: null,
          payment: null,
        };
        const { payment } = terms;
        const updatePayment = (update: Partial<NonNullable<LeaseDepositTerms["payment"]>>) => {
          if (payment) onChange({ ...terms, payment: { ...payment, ...update } });
        };
        return (
          <fieldset className="flex flex-col gap-4 rounded-lg border border-parcelis-border p-4" key={depositKey}>
            <legend className="px-1 text-sm font-semibold">
              {tenantId === null ? "Shared deposit" : tenantName(tenantId)} · {formatExactAmount(amountCents)}
            </legend>
            <div className="flex flex-wrap items-end gap-4">
              <label className="flex flex-col gap-2 text-sm font-medium">
                Due date
                <Input
                  type="date"
                  min="0001-01-01"
                  max="9999-12-31"
                  value={terms.dueOn ?? ""}
                  onChange={(event) => onChange({ ...terms, dueOn: event.target.value || null })}
                />
              </label>
              <label className="flex min-h-10 items-center gap-2 text-sm font-medium">
                <Checkbox
                  checked={payment !== null}
                  disabled={!canRecordPayment && payment === null}
                  onCheckedChange={(checked) => {
                    setCollectedAmounts((current) => ({ ...current, [depositKey]: undefined }));
                    onChange({
                      ...terms,
                      payment:
                        checked === true
                          ? {
                              paidByTenantId: recipientTenantIds.length === 1 ? recipientTenantIds[0]! : null,
                              amountCents,
                              paidOn: null,
                              paymentMethod: null,
                            }
                          : null,
                    });
                  }}
                />
                Already collected
              </label>
            </div>
            {payment ? (
              <div className="flex flex-wrap gap-4">
                <label className="flex flex-col gap-2 text-sm font-medium">
                  Paid by
                  <Select
                    value={payment.paidByTenantId ?? ""}
                    onChange={(event) => updatePayment({ paidByTenantId: Number(event.target.value) || null })}
                  >
                    <option value="">Select a resident</option>
                    {recipientTenantIds.map((id) => (
                      <option key={id} value={id}>
                        {tenantName(id)}
                      </option>
                    ))}
                  </Select>
                </label>
                <label className="flex flex-col gap-2 text-sm font-medium">
                  Amount collected
                  <Input
                    type="number"
                    min="0.01"
                    step="0.01"
                    max={(amountCents / 100).toFixed(2)}
                    value={collectedAmounts[depositKey] ?? formatCurrencyInput(payment.amountCents)}
                    onChange={(event) => {
                      const value = event.target.value;
                      setCollectedAmounts((current) => ({ ...current, [depositKey]: value }));
                      const cents = parseCurrencyInput(value);
                      updatePayment({ amountCents: cents && cents <= 2_147_483_647 ? cents : null });
                    }}
                  />
                </label>
                <label className="flex flex-col gap-2 text-sm font-medium">
                  Payment date
                  <Input
                    type="date"
                    min="0001-01-01"
                    max="9999-12-31"
                    value={payment.paidOn ?? ""}
                    onChange={(event) => updatePayment({ paidOn: event.target.value || null })}
                  />
                </label>
                <label className="flex flex-col gap-2 text-sm font-medium">
                  Payment method
                  <Select
                    value={payment.paymentMethod ?? ""}
                    onChange={(event) =>
                      updatePayment({
                        paymentMethod: (event.target.value || null) as NonNullable<
                          LeaseDepositTerms["payment"]
                        >["paymentMethod"],
                      })
                    }
                  >
                    <option value="">Select a method</option>
                    {Object.entries(invoicePaymentMethods).map(([method, label]) => (
                      <option key={method} value={method}>
                        {label}
                      </option>
                    ))}
                  </Select>
                </label>
              </div>
            ) : null}
          </fieldset>
        );
      })}
    </section>
  );
}

function LeaseTermsSelector({
  children,
  charges,
  rentChargeId,
  onRentChargeChange,
  error,
  endsOn,
  onEndsOnChange,
  onRentDueDayChange,
  onStartsOnChange,
  onTermTypeChange,
  propertyId,
  rentDueDay,
  startsOn,
  termType,
  unitId,
}: {
  children: React.ReactNode;
  charges: Array<{ id: number; name: string; description: string | null; isDefault: boolean }>;
  rentChargeId: number | null;
  onRentChargeChange: (id: number) => void;
  error: string | null;
  endsOn: string;
  onEndsOnChange: (endsOn: string) => void;
  onRentDueDayChange: (rentDueDay: number) => void;
  onStartsOnChange: (startsOn: string) => void;
  onTermTypeChange: (termType: LeaseDraft["termType"]) => void;
  propertyId: number | null;
  rentDueDay: number;
  startsOn: string;
  termType: LeaseDraft["termType"];
  unitId: number | null;
}) {
  const [isEndDatePickerOpen, setIsEndDatePickerOpen] = React.useState(false);
  const [isStartDatePickerOpen, setIsStartDatePickerOpen] = React.useState(false);
  const endDate = parseDateInput(endsOn);
  const today = new Date();
  const leaseEndMonth = new Date(today.getFullYear() + 7, today.getMonth(), 1);
  const leaseEndDate = new Date(today.getFullYear() + 7, today.getMonth() + 1, 0);
  const startDate = parseDateInput(startsOn);
  const propertiesQuery = useQuery({
    queryKey: queryKeys.properties.list,
    queryFn: () => apiClient.properties.list.query(),
  });
  const selectedProperty = propertiesQuery.data?.find((property) => property.id === propertyId);
  const selectedUnit = selectedProperty?.units.find((unit) => unit.id === unitId);

  return (
    <div className="flex flex-1 flex-col gap-6 p-5 md:p-6">
      <div>
        <h2 className="text-xl font-bold text-parcelis-charcoal">Lease terms</h2>
        <p className="mt-1 text-sm text-parcelis-gray">Choose how long this lease will run.</p>
      </div>
      {error ? (
        <Alert variant="destructive">
          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <AlertTitle>{error}</AlertTitle>
        </Alert>
      ) : null}

      <section className="flex flex-col gap-4 rounded-lg border border-parcelis-border bg-parcelis-porcelain/40 p-4 dark:bg-parcelis-charcoal/55">
        <h3 className="text-sm font-semibold text-parcelis-charcoal dark:text-white">Selected property</h3>
        <div className="flex flex-col gap-4 md:flex-row">
          <div className="flex flex-1 flex-col gap-2">
            <label className="text-sm font-medium text-parcelis-charcoal dark:text-white" htmlFor="lease-property">
              Property
            </label>
            <Input
              className="bg-white dark:bg-parcelis-slate dark:text-white"
              id="lease-property"
              readOnly
              value={selectedProperty?.name ?? "Loading property…"}
            />
          </div>
          <div className="flex flex-1 flex-col gap-2">
            <label className="text-sm font-medium text-parcelis-charcoal dark:text-white" htmlFor="lease-unit">
              Unit
            </label>
            <Input
              className="bg-white dark:bg-parcelis-slate dark:text-white"
              id="lease-unit"
              readOnly
              value={selectedUnit?.name ?? "Loading unit…"}
            />
          </div>
        </div>
      </section>

      <RadioGroup
        className="flex flex-col gap-3 md:flex-row"
        onValueChange={(value) => onTermTypeChange(value as LeaseDraft["termType"])}
        value={termType}
      >
        <label
          className={`flex flex-1 cursor-pointer items-start gap-4 rounded-lg border p-4 transition-colors ${
            termType === "fixed"
              ? "border-parcelis-green bg-parcelis-green/10"
              : "border-parcelis-border hover:bg-parcelis-porcelain/60"
          }`}
        >
          <span
            className={`flex size-30 shrink-0 items-center justify-center rounded-md ${
              termType === "fixed" ? "bg-parcelis-green text-white" : "bg-parcelis-porcelain text-parcelis-gray"
            }`}
          >
            <CalendarRange className="size-25" />
          </span>
          <span className="flex flex-1 flex-col gap-1">
            <span className="font-semibold text-parcelis-charcoal">Fixed term</span>
            <span className="text-sm leading-5 text-parcelis-gray">
              This lease runs for a fixed term, starting on the date below and ending on the date below.
            </span>
          </span>
          <RadioGroupItem className="mt-1" value="fixed" />
        </label>
        <label
          className={`flex flex-1 cursor-pointer items-start gap-4 rounded-lg border p-4 transition-colors ${
            termType === "month_to_month"
              ? "border-parcelis-green bg-parcelis-green/10"
              : "border-parcelis-border hover:bg-parcelis-porcelain/60"
          }`}
        >
          <span
            className={`flex size-30 shrink-0 items-center justify-center rounded-md ${
              termType === "month_to_month"
                ? "bg-parcelis-green text-white"
                : "bg-parcelis-porcelain text-parcelis-gray"
            }`}
          >
            <CalendarDays className="size-25" />
          </span>
          <span className="flex flex-1 flex-col gap-1">
            <span className="font-semibold text-parcelis-charcoal">Month-to-month</span>
            <span className="text-sm leading-5 text-parcelis-gray">
              This lease begins on the start date below and automatically renews on a month-to-month basis until
              terminated.
            </span>
          </span>
          <RadioGroupItem className="mt-1" value="month_to_month" />
        </label>
      </RadioGroup>

      <div className="flex flex-col gap-4 md:flex-row">
        <div className="flex w-full flex-col gap-2 md:max-w-sm">
          <label className="text-sm font-semibold text-parcelis-charcoal" htmlFor="lease-start-date">
            Lease start date
          </label>
          <Popover onOpenChange={setIsStartDatePickerOpen} open={isStartDatePickerOpen}>
            <PopoverTrigger asChild>
              <Button
                aria-describedby="lease-start-date-description"
                className="justify-start font-normal"
                id="lease-start-date"
                type="button"
                variant="secondary"
              >
                <CalendarDays className="size-4 text-parcelis-gray" />
                {startDate ? formatDateLabel(startDate) : "Select a start date"}
              </Button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-auto p-0">
              <Calendar
                disabled={{ after: leaseEndDate }}
                endMonth={leaseEndMonth}
                mode="single"
                onSelect={(date) => {
                  if (!date) return;
                  onStartsOnChange(formatDateInput(date));
                  setIsStartDatePickerOpen(false);
                }}
                selected={startDate}
              />
            </PopoverContent>
          </Popover>
          <p className="text-sm text-parcelis-gray" id="lease-start-date-description">
            The first day of the lease term.
          </p>
        </div>

        {termType === "fixed" ? (
          <div className="flex w-full flex-col gap-2 md:max-w-sm">
            <label className="text-sm font-semibold text-parcelis-charcoal" htmlFor="lease-end-date">
              Lease end date
            </label>
            <Popover onOpenChange={setIsEndDatePickerOpen} open={isEndDatePickerOpen}>
              <PopoverTrigger asChild>
                <Button
                  aria-describedby="lease-end-date-description"
                  className="justify-start font-normal"
                  id="lease-end-date"
                  type="button"
                  variant="secondary"
                >
                  <CalendarDays className="size-4 text-parcelis-gray" />
                  {endDate ? formatDateLabel(endDate) : "Select an end date"}
                </Button>
              </PopoverTrigger>
              <PopoverContent align="start" className="w-auto p-0">
                <Calendar
                  disabled={startDate ? [{ before: startDate }, { after: leaseEndDate }] : { after: leaseEndDate }}
                  endMonth={leaseEndMonth}
                  mode="single"
                  onSelect={(date) => {
                    if (!date) return;
                    onEndsOnChange(formatDateInput(date));
                    setIsEndDatePickerOpen(false);
                  }}
                  selected={endDate}
                />
              </PopoverContent>
            </Popover>
            <p className="text-sm text-parcelis-gray" id="lease-end-date-description">
              The last day of the lease term.
            </p>
          </div>
        ) : null}
      </div>
      <div className="flex max-w-sm flex-col gap-2">
        <label className="text-sm font-semibold text-parcelis-charcoal dark:text-white" htmlFor="rent-invoice-charge">
          Rent invoice item
        </label>
        <Select
          id="rent-invoice-charge"
          value={rentChargeId ?? ""}
          onChange={(event) => onRentChargeChange(Number(event.target.value))}
        >
          {charges.map((charge) => (
            <option key={charge.id} value={charge.id}>
              {charge.name}
            </option>
          ))}
        </Select>
        <p className="text-sm text-parcelis-gray">
          {charges.find((charge) => charge.id === rentChargeId)?.description || "No default description"}
        </p>
      </div>
      <div className="flex max-w-sm flex-col gap-2">
        <label className="text-sm font-semibold text-parcelis-charcoal dark:text-white" htmlFor="lease-rent-due-day">
          Rent due day
        </label>
        <Select
          id="lease-rent-due-day"
          onChange={(event) => onRentDueDayChange(Number(event.target.value))}
          value={rentDueDay}
        >
          {Array.from({ length: 31 }, (_, index) => index + 1).map((day) => (
            <option key={day} value={day}>
              {formatDayOfMonth(day)} of each month
            </option>
          ))}
        </Select>
        <p className="text-sm text-parcelis-gray">Rent is due on this day each month.</p>
      </div>
      {children}
    </div>
  );
}

function LeaseReviewPropertyAndUnit({
  currencyCode,
  allowPartialPayments,
  billingResponsibility,
  depositTerms,
  renewalDepositTreatment,
  endsOn,
  monthlyRentCents,
  onEdit,
  partialPaymentsReviewValue,
  propertyId,
  rentDueDay,
  rentScheduleMonths,
  securityDepositCents,
  startsOn,
  tenantIds,
  tenantAllocations,
  termType,
  unitId,
}: {
  currencyCode: string;
  allowPartialPayments: boolean;
  billingResponsibility: LeaseDraft["billingResponsibility"];
  depositTerms: LeaseDepositTerms[];
  renewalDepositTreatment?: LeaseDraft["renewalDepositTreatment"];
  endsOn: string;
  monthlyRentCents: number | null;
  onEdit: (stepId: "property" | "residents" | "terms") => void;
  partialPaymentsReviewValue: string;
  propertyId: number | null;
  rentDueDay: number;
  rentScheduleMonths: number | undefined;
  securityDepositCents: number | null;
  startsOn: string;
  tenantIds: number[];
  tenantAllocations: LeaseDraft["tenantAllocations"];
  termType: LeaseDraft["termType"];
  unitId: number | null;
}) {
  const formatAmount = (cents: number) => formatCurrency(cents, currencyCode);
  const formatExactAmount = (cents: number) => formatCurrencyExact(cents, currencyCode);
  const propertiesQuery = useQuery({
    queryKey: queryKeys.properties.list,
    queryFn: () => apiClient.properties.list.query(),
  });
  const tenantsQuery = useQuery({
    queryKey: queryKeys.tenants.list,
    queryFn: () => apiClient.tenants.list.query(),
  });
  const property = propertiesQuery.data?.find((item) => item.id === propertyId);
  const unit = property?.units.find((item) => item.id === unitId);
  const residents = tenantIds
    .map((tenantId) => tenantsQuery.data?.find((tenant) => tenant.id === tenantId))
    .filter((tenant): tenant is NonNullable<typeof tenant> => Boolean(tenant));
  const allocationsByTenantId = new Map(tenantAllocations.map((allocation) => [allocation.tenantId, allocation]));
  const deposits = getLeaseDepositObligations({
    billingResponsibility,
    securityDepositCents,
    tenantIds,
    tenantAllocations,
  });
  const rentPreview = (() => {
    if (termType === "month_to_month" && rentScheduleMonths === undefined) {
      return { error: "Rent projection is unavailable because organization settings are not loaded." } as const;
    }
    if (monthlyRentCents === null || !startsOn || (termType === "fixed" && !endsOn) || tenantIds.length === 0) {
      return { error: "Complete the lease terms and residents to preview rent invoices." } as const;
    }
    try {
      const charges = planLeaseRentCharges({
        monthlyRentCents,
        rentDueDay,
        startsOn,
        endsOn: termType === "fixed" ? endsOn : null,
        rentScheduleMonths,
        billingResponsibility,
        tenantIds,
        tenantAllocations:
          billingResponsibility === "individual"
            ? synchronizeTenantAllocations(tenantIds, tenantAllocations).map(({ tenantId, rentShareCents }) => ({
                tenantId,
                rentShareCents,
              }))
            : [],
      });
      return {
        charges,
        invoiceCount: charges.length,
        periodCount: new Set(charges.map(({ periodStartsOn }) => periodStartsOn.slice(0, 7))).size,
        rentTotalCents: charges.reduce((total, charge) => total + charge.amountCents, 0),
      } as const;
    } catch (error) {
      return { error: error instanceof Error ? error.message : "Unable to preview rent invoices." } as const;
    }
  })();

  if (propertiesQuery.isLoading || tenantsQuery.isLoading) return <LoadingState label="Loading lease details" />;

  if (propertiesQuery.error || tenantsQuery.error) {
    return (
      <div className="w-full p-5 md:p-6">
        <Alert variant="destructive">
          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <AlertTitle>Unable to load lease review details</AlertTitle>
          <AlertDescription>Return to the previous step and try again.</AlertDescription>
        </Alert>
      </div>
    );
  }

  return (
    <div className="flex w-full flex-1 flex-col gap-6 p-5 md:p-6">
      <div>
        <h2 className="text-xl font-bold text-parcelis-charcoal dark:text-white">Review lease</h2>
        <p className="mt-1 text-sm text-parcelis-gray dark:text-white/65">Confirm the selected property and unit.</p>
      </div>
      <section className="rounded-lg border border-parcelis-border dark:bg-parcelis-slate">
        <ReviewSectionHeader onEdit={() => onEdit("property")} title="Property and unit" />
        <div className="flex flex-col gap-4 p-4 md:flex-row">
          <div className="flex flex-1 items-center gap-3 rounded-md bg-parcelis-porcelain/60 p-4 dark:bg-parcelis-charcoal/55">
            <Building2 className="h-5 w-5 text-parcelis-green" />
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.12em] text-parcelis-gray dark:text-white/65">
                Property
              </p>
              <p className="mt-1 font-semibold text-parcelis-charcoal dark:text-white">
                {property?.name ?? "Not selected"}
              </p>
            </div>
          </div>
          <div className="flex flex-1 items-center gap-3 rounded-md bg-parcelis-porcelain/60 p-4 dark:bg-parcelis-charcoal/55">
            <DoorOpen className="h-5 w-5 text-parcelis-green" />
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.12em] text-parcelis-gray dark:text-white/65">
                Unit
              </p>
              <p className="mt-1 font-semibold text-parcelis-charcoal dark:text-white">
                {unit?.name ?? "Not selected"}
              </p>
            </div>
          </div>
        </div>
      </section>
      <section className="rounded-lg border border-parcelis-border dark:bg-parcelis-slate">
        <ReviewSectionHeader onEdit={() => onEdit("residents")} title="Residents and responsibility" />
        <div className="flex flex-col gap-4 p-4 md:flex-row">
          <div className="flex flex-1 flex-col gap-2">
            <p className="text-xs font-semibold uppercase tracking-[0.12em] text-parcelis-gray dark:text-white/65">
              Residents
            </p>
            {residents.length > 0 ? (
              <div className="flex flex-wrap gap-2">
                {residents.map((resident) => (
                  <span
                    className="rounded-md bg-parcelis-porcelain/60 px-3 py-2 text-sm font-semibold text-parcelis-charcoal dark:bg-parcelis-charcoal/55 dark:text-white"
                    key={resident.id}
                  >
                    {resident.firstName} {resident.lastName}
                  </span>
                ))}
              </div>
            ) : (
              <p className="text-sm font-medium text-parcelis-charcoal dark:text-white">No residents selected</p>
            )}
          </div>
          <div className="flex flex-1 flex-col gap-2">
            <p className="text-xs font-semibold uppercase tracking-[0.12em] text-parcelis-gray dark:text-white/65">
              Billing responsibility
            </p>
            <p className="font-semibold text-parcelis-charcoal dark:text-white">
              {billingResponsibility === "joint" ? "Joint responsibility" : "Individual responsibility"}
            </p>
            <p className="text-sm leading-6 text-parcelis-gray dark:text-white/65">
              {billingResponsibility === "joint"
                ? "All residents are responsible for the full lease amount."
                : "Each resident is responsible for their assigned rent and deposit share."}
            </p>
          </div>
        </div>
      </section>
      <section className="rounded-lg border border-parcelis-border dark:bg-parcelis-slate">
        <ReviewSectionHeader onEdit={() => onEdit("terms")} title="Lease terms" />
        <div className="flex flex-wrap gap-4 p-4">
          <ReviewDetail label="Lease type" value={termType === "fixed" ? "Fixed term" : "Month-to-month"} />
          <ReviewDetail label="Start date" value={formatDateLabel(parseDateInput(startsOn) ?? new Date(startsOn))} />
          <ReviewDetail
            label="End date"
            value={
              termType === "month_to_month"
                ? "Month-to-month"
                : formatDateLabel(parseDateInput(endsOn) ?? new Date(endsOn))
            }
          />
          <ReviewDetail
            label="Monthly rent"
            value={monthlyRentCents === null ? "Not set" : `${formatAmount(monthlyRentCents)}/month`}
          />
          <ReviewDetail label="Rent due" value={`${formatDayOfMonth(rentDueDay)} of each month`} />
        </div>
      </section>
      <section className="rounded-lg border border-parcelis-border dark:bg-parcelis-slate">
        <ReviewSectionHeader onEdit={() => onEdit("residents")} title="Deposit" />
        <div className="flex flex-col gap-4 p-4 md:flex-row">
          <ReviewDetail
            label="Security deposit"
            value={securityDepositCents === null ? "Not set" : formatAmount(securityDepositCents)}
          />
          <div className="flex flex-1 flex-col gap-2">
            <p className="text-xs font-semibold uppercase tracking-[0.12em] text-parcelis-gray dark:text-white/65">
              Resident allocations
            </p>
            {billingResponsibility === "individual" ? (
              <div className="flex flex-col divide-y divide-parcelis-border rounded-md bg-parcelis-porcelain/60 dark:bg-parcelis-charcoal/55">
                {residents.map((resident) => (
                  <div className="flex items-center justify-between gap-4 px-4 py-3" key={resident.id}>
                    <span className="text-sm font-medium text-parcelis-charcoal dark:text-white">
                      {resident.firstName} {resident.lastName}
                    </span>
                    <div className="flex flex-col items-end gap-1 text-sm font-semibold text-parcelis-charcoal dark:text-white">
                      <span>Rent: {formatAmount(allocationsByTenantId.get(resident.id)?.rentShareCents ?? 0)}</span>
                      <span>
                        Deposit: {formatAmount(allocationsByTenantId.get(resident.id)?.depositShareCents ?? 0)}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-sm leading-6 text-parcelis-gray dark:text-white/65">
                All residents are jointly responsible for the security deposit.
              </p>
            )}
          </div>
        </div>
      </section>
      <section className="rounded-lg border border-parcelis-border dark:bg-parcelis-slate">
        <ReviewSectionHeader onEdit={() => onEdit("residents")} title="Billing" />
        <div className="flex flex-col gap-4 p-4 md:flex-row">
          <ReviewDetail label="Partial payments" value={partialPaymentsReviewValue} />
          <div className="flex min-w-0 flex-1 flex-col gap-1 rounded-md bg-parcelis-porcelain/60 p-4 dark:bg-parcelis-charcoal/55">
            <p className="text-xs font-semibold uppercase tracking-[0.12em] text-parcelis-gray dark:text-white/65">
              Rental invoices
            </p>
            {"error" in rentPreview ? (
              <p className="mt-1 text-sm text-parcelis-gray dark:text-white/65">{rentPreview.error}</p>
            ) : (
              <>
                <p className="mt-1 font-semibold text-parcelis-charcoal dark:text-white">
                  {rentPreview.invoiceCount} invoices planned · {formatExactAmount(rentPreview.rentTotalCents)} total
                </p>
                <p className="text-sm text-parcelis-gray dark:text-white/65">
                  {rentPreview.periodCount} billing months
                </p>
                <div className="mt-2 max-h-80 overflow-y-auto rounded-md border border-parcelis-border bg-white dark:bg-parcelis-charcoal">
                  <Table>
                    <TableHeader className="bg-parcelis-porcelain text-xs uppercase text-parcelis-gray dark:bg-parcelis-slate dark:text-white/65">
                      <TableRow>
                        <TableHead className="h-10 px-3">Invoice</TableHead>
                        <TableHead className="h-10 px-3 text-right">Amount</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {rentPreview.charges.map((charge) => (
                        <TableRow key={charge.sourceKey}>
                          <TableCell className="px-3 py-2 font-medium text-parcelis-charcoal dark:text-white">
                            {formatDateLabel(parseDateInput(charge.dueOn)!)}
                          </TableCell>
                          <TableCell className="px-3 py-2 text-right font-medium text-parcelis-charcoal dark:text-white">
                            {formatExactAmount(charge.amountCents)}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
                <p className="mt-2 text-sm text-parcelis-gray dark:text-white/65">
                  {termType === "fixed"
                    ? "Full lease term"
                    : `Initial projection: ${rentScheduleMonths} calendar months`}
                  . Partial months are prorated.
                </p>
              </>
            )}
          </div>
        </div>
      </section>
      {deposits.length > 0 && renewalDepositTreatment !== "carry_over" ? (
        <section className="rounded-lg border border-parcelis-border dark:bg-parcelis-slate">
          <ReviewSectionHeader onEdit={() => onEdit("terms")} title="Security deposit invoices" />
          <div className="flex flex-col gap-3 p-4">
            {deposits.map(({ tenantId, amountCents }) => {
              const terms = depositTerms.find((entry) => entry.tenantId === tenantId);
              const resident = residents.find((tenant) => tenant.id === tenantId);
              const collectedCents = terms?.payment?.amountCents ?? 0;
              return (
                <div
                  className="flex flex-wrap items-center justify-between gap-x-5 gap-y-1 text-sm"
                  key={tenantId ?? "joint"}
                >
                  <p className="font-medium">
                    {resident ? `${resident.firstName} ${resident.lastName}` : "Shared deposit"}
                  </p>
                  <p>{terms?.dueOn ? `Due ${formatDateLabel(parseDateInput(terms.dueOn)!)}` : "Due date required"}</p>
                  <p>
                    {formatExactAmount(amountCents)} · {formatExactAmount(collectedCents)} collected
                  </p>
                </div>
              );
            })}
          </div>
        </section>
      ) : null}
    </div>
  );
}

function ReviewSectionHeader({ onEdit, title }: { onEdit: () => void; title: string }) {
  return (
    <div className="flex items-center justify-between gap-4 border-b border-parcelis-border px-4 py-3">
      <h3 className="font-semibold text-parcelis-charcoal dark:text-white">{title}</h3>
      <Button onClick={onEdit} size="sm" type="button" variant="secondary">
        Edit
      </Button>
    </div>
  );
}

function ReviewDetail({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-40 flex-1 rounded-md bg-parcelis-porcelain/60 p-4 dark:bg-parcelis-charcoal/55">
      <p className="text-xs font-semibold uppercase tracking-[0.12em] text-parcelis-gray dark:text-white/65">{label}</p>
      <p className="mt-1 font-semibold text-parcelis-charcoal dark:text-white">{value}</p>
    </div>
  );
}

function NewLeasePageContent() {
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const draftKeyFromUrl = searchParams.get("draft");
  const queryClient = useQueryClient();
  const [draft, setDraft] = React.useState<LeaseDraft>(initialLeaseDraft);
  const [draftIdentity, setDraftIdentity] = React.useState<LeaseDraftIdentity>({
    leaseDraftKey: "",
    leaseId: null,
    revision: 0,
  });
  const draftRevisionRef = React.useRef(0);
  const draftSaveQueueRef = React.useRef<Promise<unknown>>(Promise.resolve());
  const currentUserQuery = useQuery({ queryKey: queryKeys.auth.me, queryFn: () => apiClient.auth.me.query() });
  const organizationQuery = useQuery({
    queryKey: [...queryKeys.organizations.active, pathname],
    queryFn: () => apiClient.organizations.active.query(),
  });
  const partialPaymentsPolicyStatus = organizationQuery.isError
    ? "error"
    : organizationQuery.isSuccess
      ? "ready"
      : "loading";
  const canSetPartialPayments =
    partialPaymentsPolicyStatus === "ready" && organizationQuery.data?.allowPartialPayments === true;
  const allowPartialPayments = canSetPartialPayments && draft.allowPartialPayments;
  const partialPaymentsPolicyError = organizationQuery.isError ? organizationQuery.error.message : null;
  const partialPaymentsReviewValue =
    partialPaymentsPolicyStatus === "loading"
      ? "Checking policy…"
      : partialPaymentsPolicyStatus === "error"
        ? "Policy unavailable"
        : allowPartialPayments
          ? "Allowed"
          : "Not allowed";
  const chargesQuery = useQuery({
    queryKey: queryKeys.invoices.charges,
    queryFn: () => apiClient.invoices.charges.query(),
  });
  const defaultRentChargeId = chargesQuery.data?.find((charge) => charge.isDefault)?.id ?? null;
  const [isSelectingUnit, setIsSelectingUnit] = React.useState(false);
  const [existingUnitDraft, setExistingUnitDraft] = React.useState<{
    lease: Awaited<ReturnType<typeof apiClient.leases.createDraft.mutate>>;
    selection: { propertyId: number; unitId: number; monthlyRentCents?: number };
  } | null>(null);
  // Track the loaded draft key to prevent reloading the same draft multiple times.
  const [loadedDraftKey, setLoadedDraftKey] = React.useState<string | null>(null);
  const leaseDraftQuery = useQuery({
    queryKey: ["lease-draft", draftIdentity.leaseDraftKey],
    queryFn: () => apiClient.leases.draftByKey.query({ leaseDraftKey: draftIdentity.leaseDraftKey }),
    enabled: Boolean(draftKeyFromUrl && draftIdentity.leaseDraftKey === draftKeyFromUrl),
  });
  const currencyCode = leaseDraftQuery.data?.currencyCode ?? "USD";
  const renewalSourceId = leaseDraftQuery.data?.renewedFromId;
  const renewalReview = leaseDraftQuery.data?.renewalReview;
  const renewalContext = (leaseDraftQuery.data?.renewalContext ?? null) as RenewalContext | null;
  const renewalPreviewQuery = useQuery({
    queryKey: ["renewal-preview", draftIdentity.leaseId, draftIdentity.revision],
    queryFn: () =>
      apiClient.leases.renewalPreview.query({
        leaseId: draftIdentity.leaseId!,
        expectedRevision: draftIdentity.revision,
      }),
    enabled: Boolean(renewalSourceId && draftIdentity.leaseId && draft.currentStep === "review"),
  });
  const renewalPreview = (renewalPreviewQuery.data ?? null) as RenewalPreview | null;
  const [renewalReason, setRenewalReason] = React.useState("");
  const [confirmedDeposit, setConfirmedDeposit] = React.useState<string | null>(null);
  const [confirmedResidentsStaying, setConfirmedResidentsStaying] = React.useState(false);
  const [confirmedAgreedStartDate, setConfirmedAgreedStartDate] = React.useState(false);
  const [confirmedBackdatedCharges, setConfirmedBackdatedCharges] = React.useState(false);
  const renewalGuidance = renewalPreview?.guidance ?? renewalContext?.guidance ?? null;
  const requiresResidentsStaying = Boolean(
    renewalPreview?.requiredConfirmations.residentsStaying ?? renewalContext?.requiredConfirmations.residentsStaying,
  );
  const requiresAgreedStartDate = Boolean(
    renewalPreview?.requiredConfirmations.agreedStartDate ?? renewalContext?.requiredConfirmations.agreedStartDate,
  );
  const requiresBackdatedConfirmation = Boolean(
    renewalPreview?.requiredConfirmations.backdatedCharges ?? renewalContext?.requiredConfirmations.backdatedCharges,
  );
  const renewalHasConflicts = Boolean(renewalPreview && renewalPreview.conflicts.length > 0);
  const renewalConfirmationsMissing =
    (requiresResidentsStaying && !confirmedResidentsStaying) ||
    (requiresAgreedStartDate && !confirmedAgreedStartDate) ||
    (requiresBackdatedConfirmation && !confirmedBackdatedCharges);
  const renewalDeposit =
    renewalSourceId && draft.renewalDepositTreatment !== "carry_over" && (draft.securityDepositCents ?? 0) > 0
      ? JSON.stringify([
          draftIdentity.leaseDraftKey,
          draft.renewalDepositTreatment,
          draft.securityDepositCents,
          draft.billingResponsibility,
          draft.tenantIds,
          draft.tenantAllocations,
          draft.depositTerms,
        ])
      : null;
  const needsRenewalReason = Boolean(
    renewalSourceId &&
    (renewalPreview ? renewalPreview.requiredConfirmations.renewalReason : renewalReview?.reason === null),
  );
  const needsDepositConfirmation = renewalDeposit !== null && confirmedDeposit !== renewalDeposit;
  const [isPropertyDrawerOpen, setIsPropertyDrawerOpen] = React.useState(false);
  const [propertyForm, setPropertyForm] = React.useState<PropertyFormState>(initialPropertyFormState);
  const [propertyImageFile, setPropertyImageFile] = React.useState<File | null>(null);
  const [isTenantDrawerOpen, setIsTenantDrawerOpen] = React.useState(false);
  const [tenantForm, setTenantForm] = React.useState(initialTenantFormState);
  const [tenantImageFile, setTenantImageFile] = React.useState<File | null>(null);
  const [stepError, setStepError] = React.useState<string | null>(null);
  const [draftSaveError, setDraftSaveError] = React.useState<LeaseDraftSaveError | null>(null);
  const [saveStatus, setSaveStatus] = React.useState<"idle" | "saving" | "saved" | "error">("idle");
  const lastSavedDraftRef = React.useRef<string | null>(null);
  const saveTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveStatusTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const savedStatusTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  function startDraftSaveStatus() {
    if (saveStatusTimerRef.current) clearTimeout(saveStatusTimerRef.current);
    if (savedStatusTimerRef.current) clearTimeout(savedStatusTimerRef.current);
    savedStatusTimerRef.current = null;
    saveStatusTimerRef.current = setTimeout(() => {
      setSaveStatus("saving");
      saveStatusTimerRef.current = null;
    }, 250);
  }

  function finishDraftSaveStatus(status: "saved" | "error") {
    if (saveStatusTimerRef.current) clearTimeout(saveStatusTimerRef.current);
    if (savedStatusTimerRef.current) clearTimeout(savedStatusTimerRef.current);
    saveStatusTimerRef.current = null;
    savedStatusTimerRef.current = null;
    setSaveStatus(status);
    if (status === "saved") {
      savedStatusTimerRef.current = setTimeout(() => {
        setSaveStatus("idle");
        savedStatusTimerRef.current = null;
      }, 2000);
    }
  }

  React.useEffect(
    () => () => {
      if (saveStatusTimerRef.current) clearTimeout(saveStatusTimerRef.current);
      if (savedStatusTimerRef.current) clearTimeout(savedStatusTimerRef.current);
    },
    [],
  );

  const createLeaseDraft = useMutation({
    mutationFn: (input: {
      leaseDraftKey: string;
      propertyId: number;
      unitId: number;
      monthlyRentCents?: number;
      replaceDraft?: { id: number; expectedRevision: number };
    }) => {
      const { monthlyRentCents: _rent, ...data } = input;
      return apiClient.leases.createDraft.mutate(data);
    },
    onSuccess: async (lease, input) => {
      if (lease.leaseDraftKey !== input.leaseDraftKey) {
        setExistingUnitDraft({ lease, selection: input });
        return;
      }
      setExistingUnitDraft(null);
      setDraft({
        ...initialLeaseDraft,
        propertyId: input.propertyId,
        unitId: input.unitId,
        monthlyRentCents: input.monthlyRentCents ?? null,
        allowPartialPayments: lease.allowPartialPayments,
      });
      lastSavedDraftRef.current = null;
      draftRevisionRef.current = lease.revision;
      setDraftIdentity((current) => ({
        ...current,
        leaseId: lease.id,
        leaseDraftKey: lease.leaseDraftKey,
        revision: lease.revision,
      }));
      router.replace(`${pathname}?draft=${encodeURIComponent(lease.leaseDraftKey)}`);
      setLoadedDraftKey(lease.leaseDraftKey);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["lease-draft", lease.leaseDraftKey] }),
        queryClient.invalidateQueries({ queryKey: queryKeys.leases.drafts }),
        queryClient.invalidateQueries({ queryKey: queryKeys.properties.list }),
      ]);
      setDraftSaveError(null);
      setStepError(null);
    },
    onError: (error) => setStepError(error.message),
  });
  const updateLeaseDraft = useMutation({
    mutationFn: (input: { leaseId: number; expectedRevision: number; data: Record<string, unknown> }) =>
      apiClient.leases.updateDraft.mutate(input as never),
    onSuccess: (lease) => {
      draftRevisionRef.current = lease.revision;
      setDraftIdentity((current) => ({ ...current, revision: lease.revision }));
      setDraftSaveError(null);
    },
    onError: (error) => {
      const draftError = getLeaseDraftSaveError(error);
      finishDraftSaveStatus("error");
      setDraftSaveError(draftError);
      setStepError(draftError.message);
    },
  });
  const finalizeLeaseDraft = useMutation({
    mutationFn: (input: Parameters<typeof apiClient.leases.finalizeDraft.mutate>[0]) =>
      apiClient.leases.finalizeDraft.mutate(input),
  });
  const mutateDraftAsync = updateLeaseDraft.mutateAsync;
  const updateDraftAsync = React.useCallback(
    (input: { leaseId: number; data: Record<string, unknown> }) => {
      const save = draftSaveQueueRef.current.then(() =>
        mutateDraftAsync({ ...input, expectedRevision: draftRevisionRef.current }),
      );
      // Keep subsequent saves available after a failed request.
      draftSaveQueueRef.current = save.catch(() => undefined);
      return save;
    },
    [mutateDraftAsync],
  );
  const updateDraftPending = updateLeaseDraft.isPending;
  const createProperty = useMutation({
    mutationFn: async ({ imageFile, input }: { imageFile: File | null; input: CreatePropertyInput }) => {
      const property = await apiClient.properties.create.mutate(input);
      if (imageFile) {
        try {
          await uploadPropertyImage(property.id, imageFile);
        } catch (error) {
          try {
            await apiClient.properties.delete.mutate({ id: property.id });
          } catch {
            throw new Error(`Property ${property.name} was created, but its image could not be uploaded.`);
          }
          throw error;
        }
      }
      return property;
    },
    onSuccess: async (property) => {
      setPropertyForm(initialPropertyFormState);
      setPropertyImageFile(null);
      setIsPropertyDrawerOpen(false);
      await queryClient.invalidateQueries({ queryKey: queryKeys.properties.list });
      toast.success(entityCreatedMessage("Property", property.name));
    },
  });
  const createTenant = useMutation({
    mutationFn: async ({ imageFile, input }: { imageFile: File | null; input: TenantFormState }) => {
      const tenant = await apiClient.tenants.create.mutate(input);
      if (imageFile) {
        try {
          await uploadTenantImage(tenant.id, imageFile);
        } catch (error) {
          try {
            await apiClient.tenants.delete.mutate({ id: tenant.id });
          } catch {
            throw new Error(
              `Tenant ${tenant.firstName} ${tenant.lastName} was created, but its image could not be uploaded.`,
            );
          }
          throw error;
        }
      }
      return tenant;
    },
    onSuccess: async (tenant) => {
      setIsTenantDrawerOpen(false);
      setDraft((current) => {
        const tenantIds = current.tenantIds.includes(tenant.id) ? current.tenantIds : [...current.tenantIds, tenant.id];

        return {
          ...current,
          tenantIds,
          tenantAllocations:
            current.billingResponsibility === "individual"
              ? synchronizeTenantAllocations(tenantIds, current.tenantAllocations)
              : [],
        };
      });
      setTenantForm(initialTenantFormState);
      setTenantImageFile(null);
      await queryClient.invalidateQueries({ queryKey: queryKeys.tenants.list });
      toast.success(entityCreatedMessage("Tenant", `${tenant.firstName} ${tenant.lastName}`));
    },
  });
  const currentIndex = leaseCreationSteps.findIndex((step) => step.id === draft.currentStep);
  const step = leaseCreationSteps[currentIndex];
  const isLastStep = currentIndex === leaseCreationSteps.length - 1;
  const hasDraftConflict = draftSaveError?.kind === "conflict";
  const currentStepError = hasDraftConflict ? null : stepError;

  React.useEffect(() => {
    setRenewalReason("");
    setConfirmedDeposit(null);
    setConfirmedResidentsStaying(false);
    setConfirmedAgreedStartDate(false);
    setConfirmedBackdatedCharges(false);
    setDraftIdentity((current) => {
      if (draftKeyFromUrl && current.leaseDraftKey === draftKeyFromUrl) return current;
      return { leaseDraftKey: draftKeyFromUrl || crypto.randomUUID(), leaseId: null, revision: 0 };
    });
    if (!draftKeyFromUrl) {
      setDraft(initialLeaseDraft);
      setLoadedDraftKey(null);
      draftRevisionRef.current = 0;
      lastSavedDraftRef.current = null;
      setDraftSaveError(null);
      setSaveStatus("idle");
      setStepError(null);
    }
  }, [draftKeyFromUrl]);

  React.useEffect(() => {
    const lease = leaseDraftQuery.data;
    if (!lease || loadedDraftKey === lease.leaseDraftKey) return;
    const depositTerms = leaseDepositTermsSchema.safeParse(lease.depositTerms ?? []);
    const nextDraft = {
      ...initialLeaseDraft,
      currentStep: lease.draftStep,
      propertyId: lease.propertyId,
      unitId: lease.unitId,
      tenantIds: lease.tenants.map(({ tenantId }) => tenantId),
      termType: lease.termType ?? "fixed",
      startsOn: lease.startsOn ? new Date(lease.startsOn).toISOString().slice(0, 10) : "",
      endsOn: lease.endsOn ? new Date(lease.endsOn).toISOString().slice(0, 10) : "",
      monthlyRentCents: lease.monthlyRentCents,
      rentChargeId: lease.rentChargeId,
      securityDepositCents: lease.securityDepositCents,
      depositTerms: depositTerms.success ? depositTerms.data : [],
      renewalDepositTreatment: lease.renewalDepositTreatment ?? null,
      rentDueDay: lease.rentDueDay,
      billingResponsibility: lease.billingResponsibility ?? "joint",
      allowPartialPayments: lease.allowPartialPayments,
      tenantAllocations: lease.tenants.map(({ tenantId, rentShareCents, depositShareCents }) => ({
        tenantId,
        rentShareCents: rentShareCents ?? 0,
        depositShareCents: depositShareCents ?? 0,
      })),
    };
    lastSavedDraftRef.current = getLeaseDraftSaveFingerprint(nextDraft, defaultRentChargeId, canSetPartialPayments);
    setDraft(nextDraft);
    setDraftIdentity((current) => ({ ...current, leaseId: lease.id, revision: lease.revision }));
    draftRevisionRef.current = lease.revision;
    setLoadedDraftKey(lease.leaseDraftKey);
  }, [canSetPartialPayments, defaultRentChargeId, loadedDraftKey, leaseDraftQuery.data]);

  React.useEffect(() => {
    if (defaultRentChargeId === null) return;
    setDraft((current) =>
      current.rentChargeId === null ? { ...current, rentChargeId: defaultRentChargeId } : current,
    );
  }, [defaultRentChargeId, loadedDraftKey]);

  React.useEffect(() => {
    if (leaseDraftQuery.error) {
      setStepError(`Unable to load the lease draft: ${leaseDraftQuery.error.message}`);
    } else if (
      draftKeyFromUrl &&
      leaseDraftQuery.isSuccess &&
      !leaseDraftQuery.isFetching &&
      leaseDraftQuery.data === null
    ) {
      setStepError("This lease draft is no longer available. Start a new lease draft.");
    }
  }, [
    draftKeyFromUrl,
    leaseDraftQuery.data,
    leaseDraftQuery.error,
    leaseDraftQuery.isFetching,
    leaseDraftQuery.isSuccess,
  ]);

  // Automatically saves the lease draft whenever it changes, with a debounce to avoid excessive requests.
  React.useEffect(() => {
    if (!draftIdentity.leaseId || loadedDraftKey !== draftIdentity.leaseDraftKey || updateDraftPending) return;
    const fingerprint = getLeaseDraftSaveFingerprint(draft, defaultRentChargeId, canSetPartialPayments);
    if (lastSavedDraftRef.current === fingerprint) return;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(async () => {
      if (!draftIdentity.leaseId) return;
      startDraftSaveStatus();
      try {
        await updateDraftAsync({
          leaseId: draftIdentity.leaseId,
          data: getLeaseDraftSaveData(draft, defaultRentChargeId, canSetPartialPayments),
        });
        lastSavedDraftRef.current = fingerprint;
        finishDraftSaveStatus("saved");
      } catch {
        finishDraftSaveStatus("error");
      }
    }, 600);
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    };
  }, [
    canSetPartialPayments,
    draft,
    defaultRentChargeId,
    draftIdentity.leaseId,
    draftIdentity.leaseDraftKey,
    draftIdentity.revision,
    loadedDraftKey,
    updateDraftAsync,
    updateDraftPending,
  ]);

  async function flushDraftSave() {
    if (!draftIdentity.leaseId) return true;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    await draftSaveQueueRef.current;
    const fingerprint = getLeaseDraftSaveFingerprint(draft, defaultRentChargeId, canSetPartialPayments);
    if (lastSavedDraftRef.current === fingerprint) return true;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    startDraftSaveStatus();
    try {
      await updateDraftAsync({
        leaseId: draftIdentity.leaseId,
        data: getLeaseDraftSaveData(draft, defaultRentChargeId, canSetPartialPayments),
      });
      lastSavedDraftRef.current = fingerprint;
      finishDraftSaveStatus("saved");
      return true;
    } catch {
      finishDraftSaveStatus("error");
      return false;
    }
  }

  async function goBack() {
    if (!(await flushDraftSave())) {
      setStepError("Save the current changes before going back.");
      return;
    }
    setStepError(null);
    const previousStep = leaseCreationSteps[currentIndex - 1];
    if (previousStep) setDraft((current) => ({ ...current, currentStep: previousStep.id }));
  }

  function preventUnsafeExit(event: React.MouseEvent<HTMLAnchorElement>) {
    const hasUnsavedChanges =
      draftIdentity.leaseId !== null &&
      lastSavedDraftRef.current !== getLeaseDraftSaveFingerprint(draft, defaultRentChargeId, canSetPartialPayments);
    if (hasUnsavedChanges || updateLeaseDraft.isPending || saveStatus === "error") {
      event.preventDefault();
      setStepError("Save or retry the current changes before leaving the wizard.");
    }
  }

  function validateCurrentStep() {
    if (currentIndex >= 2 && !(renewalSourceId && draft.renewalDepositTreatment === "carry_over")) {
      const timeZone = organizationQuery.data?.timeZone;
      if (!timeZone && draft.depositTerms.some(({ payment }) => payment)) {
        setStepError("Unable to verify the payment date. Reload the page and try again.");
        return false;
      }
      try {
        leaseDepositTermsSchema.parse(draft.depositTerms);
        // Collected deposits follow the saved lease preference.
        planLeaseDeposits(draft, timeZone ? getBillingCalendarDate(timeZone) : undefined);
      } catch (error) {
        setStepError(
          error instanceof Error && error.name !== "ZodError" ? error.message : "Check the security deposit details.",
        );
        return false;
      }
    }
    const result =
      currentIndex === 0
        ? leasePropertyStepSchema.safeParse({
            propertyId: draft.propertyId,
            unitId: draft.unitId,
          })
        : currentIndex === 1
          ? leaseTenantBillingStepSchema.safeParse({
              tenantIds: draft.tenantIds,
              billingResponsibility: draft.billingResponsibility,
              allowPartialPayments,
              monthlyRentCents: draft.monthlyRentCents,
              securityDepositCents: draft.securityDepositCents,
              tenantAllocations:
                draft.billingResponsibility === "individual"
                  ? synchronizeTenantAllocations(draft.tenantIds, draft.tenantAllocations)
                  : [],
            })
          : currentIndex === 2
            ? leaseTermsStepSchema.safeParse({
                termType: draft.termType,
                startsOn: draft.startsOn,
                endsOn: draft.endsOn,
                monthlyRentCents: draft.monthlyRentCents,
                rentDueDay: draft.rentDueDay,
                continueMonthToMonthAfterEnd: false,
              })
            : null;

    if (!result) return true;

    if (result.success) {
      setStepError(null);
      return true;
    }

    const firstIssue = result.error.issues[0];
    setStepError(
      currentIndex === 1 && firstIssue?.path[0] !== "tenantIds"
        ? null
        : (firstIssue?.message ?? "Complete this step to continue."),
    );
    return false;
  }

  async function goNext() {
    if (!validateCurrentStep()) return;
    const nextStep = leaseCreationSteps[currentIndex + 1];
    if (!nextStep) return;
    let leaseId = draftIdentity.leaseId;
    if (currentIndex === 0 && !draftIdentity.leaseId) {
      if (!draft.propertyId || !draft.unitId || !draftIdentity.leaseDraftKey) {
        setStepError("Select a property and unit before continuing.");
        return;
      }
      try {
        const lease = await createLeaseDraft.mutateAsync({
          leaseDraftKey: draftIdentity.leaseDraftKey,
          propertyId: draft.propertyId,
          unitId: draft.unitId,
        });
        if (lease.leaseDraftKey !== draftIdentity.leaseDraftKey) return;
        leaseId = lease.id;
        draftRevisionRef.current = lease.revision;
        setDraftIdentity((current) => ({
          ...current,
          leaseId: lease.id,
          leaseDraftKey: lease.leaseDraftKey,
          revision: lease.revision,
        }));
      } catch {
        return;
      }
    }
    if (currentIndex === 0 || currentIndex === 1 || currentIndex === 2) {
      if (!leaseId) {
        setStepError("Save the property and unit before continuing.");
        return;
      }
      try {
        if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
        await updateDraftAsync({
          leaseId,
          data:
            currentIndex === 0
              ? { propertyId: draft.propertyId, unitId: draft.unitId, draftStep: nextStep.id }
              : currentIndex === 1
                ? {
                    tenantIds: draft.tenantIds,
                    billingResponsibility: draft.billingResponsibility,
                    allowPartialPayments:
                      !draft.allowPartialPayments || canSetPartialPayments ? draft.allowPartialPayments : undefined,
                    monthlyRentCents: draft.monthlyRentCents,
                    securityDepositCents: draft.securityDepositCents,
                    depositTerms: draft.depositTerms,
                    renewalDepositTreatment: draft.renewalDepositTreatment,
                    ...(draft.billingResponsibility === "individual"
                      ? { tenantAllocations: synchronizeTenantAllocations(draft.tenantIds, draft.tenantAllocations) }
                      : {}),
                    draftStep: nextStep.id,
                  }
                : {
                    termType: draft.termType,
                    startsOn: draft.startsOn,
                    endsOn: draft.endsOn,
                    monthlyRentCents: draft.monthlyRentCents,
                    rentChargeId: draft.rentChargeId ?? defaultRentChargeId,
                    rentDueDay: draft.rentDueDay,
                    depositTerms: draft.depositTerms,
                    renewalDepositTreatment: draft.renewalDepositTreatment,
                    draftStep: nextStep.id,
                  },
        });
        lastSavedDraftRef.current = getLeaseDraftSaveFingerprint(
          { ...draft, currentStep: nextStep.id },
          defaultRentChargeId,
          canSetPartialPayments,
        );
        finishDraftSaveStatus("saved");
      } catch {
        return;
      }
    }
    setDraft((current) => ({ ...current, currentStep: nextStep.id }));
  }

  function handleStepChange(nextStepId: string) {
    const nextIndex = leaseCreationSteps.findIndex((step) => step.id === nextStepId);
    if (nextIndex === -1 || nextIndex === currentIndex) return;
    if (nextIndex > currentIndex + 1 || (nextIndex > currentIndex && !validateCurrentStep())) return;
    if (nextIndex > currentIndex) {
      void goNext();
      return;
    }

    setStepError(null);
    setDraft((current) => ({ ...current, currentStep: nextStepId }));
  }

  async function reloadLatestDraft() {
    const result = await leaseDraftQuery.refetch();
    if (result.data) {
      setDraftSaveError(null);
      setStepError(null);
      setLoadedDraftKey(null);
    }
  }

  function retryDraftSave() {
    lastSavedDraftRef.current = null;
    setDraftSaveError(null);
    setSaveStatus("idle");
    setDraft((current) => ({ ...current }));
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!isLastStep) {
      await goNext();
      return;
    }
    if (finalizeLeaseDraft.isPending) return;
    if (renewalHasConflicts) {
      setStepError("Resolve the renewal conflicts before finalizing.");
      return;
    }
    if (needsRenewalReason && !renewalReason.trim()) {
      setStepError("Enter a reason for the renewal.");
      return;
    }
    if (requiresResidentsStaying && !confirmedResidentsStaying) {
      setStepError("Confirm the residents are staying under a new lease.");
      return;
    }
    if (requiresAgreedStartDate && !confirmedAgreedStartDate) {
      setStepError("Confirm the agreed start date for the renewal.");
      return;
    }
    if (requiresBackdatedConfirmation && !confirmedBackdatedCharges) {
      setStepError("Confirm the backdated charges before finalizing the renewal.");
      return;
    }
    if (needsDepositConfirmation) {
      setStepError("Confirm the new deposit charge before finalizing the renewal.");
      return;
    }
    if (!validateCurrentStep()) return;
    if (!draftIdentity.leaseId) {
      setStepError("The lease draft is not ready. Reload it and try again.");
      return;
    }
    if (!(await flushDraftSave())) {
      setStepError("Save the current changes before finalizing the lease.");
      return;
    }
    setStepError(null);
    try {
      const lease = await finalizeLeaseDraft.mutateAsync({
        leaseId: draftIdentity.leaseId,
        expectedRevision: draftRevisionRef.current,
        ...(needsRenewalReason ? { renewalReason: renewalReason.trim() } : {}),
        ...(requiresResidentsStaying ? { confirmResidentsStaying: true } : {}),
        ...(requiresAgreedStartDate ? { confirmAgreedStartDate: true } : {}),
        ...(requiresBackdatedConfirmation ? { confirmBackdatedCharges: true } : {}),
        ...(renewalDeposit ? { confirmRenewalDeposit: true } : {}),
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["leases"] }),
        queryClient.invalidateQueries({ queryKey: ["properties"] }),
        queryClient.invalidateQueries({ queryKey: ["tenants"] }),
        queryClient.invalidateQueries({ queryKey: ["invoices"] }),
        queryClient.invalidateQueries({ queryKey: queryKeys.unitOptions.list }),
      ]);
      router.push(getLeaseLink(lease.id));
    } catch (error) {
      setStepError(error instanceof Error ? error.message : "Unable to finalize the lease.");
    }
  }

  function discardExistingDraft() {
    if (!existingUnitDraft) return;
    createLeaseDraft.mutate({
      ...existingUnitDraft.selection,
      leaseDraftKey: crypto.randomUUID(),
      replaceDraft: {
        id: existingUnitDraft.lease.id,
        expectedRevision: existingUnitDraft.lease.revision,
      },
    });
  }

  function resumeExistingDraft() {
    if (!existingUnitDraft) return;
    setLoadedDraftKey(null);
    setStepError(null);
    router.replace(`${pathname}?draft=${encodeURIComponent(existingUnitDraft.lease.leaseDraftKey)}`);
    setExistingUnitDraft(null);
  }

  return (
    <>
      <PropertyDrawer
        drawerTitle="Add Property"
        error={createProperty.error}
        form={propertyForm}
        imageFile={propertyImageFile}
        isPending={createProperty.isPending}
        onFormChange={setPropertyForm}
        onImageChange={setPropertyImageFile}
        onOpenChange={(open) => {
          setIsPropertyDrawerOpen(open);
          if (!open) {
            setPropertyForm(initialPropertyFormState);
            setPropertyImageFile(null);
            createProperty.reset();
          }
        }}
        onSubmit={(input, imageFile) => createProperty.mutate({ imageFile, input })}
        open={isPropertyDrawerOpen}
      />
      <TenantDrawer
        drawerTitle="Add Tenant"
        error={createTenant.error}
        form={tenantForm}
        imageFile={tenantImageFile}
        isPending={createTenant.isPending}
        onFormChange={setTenantForm}
        onImageChange={setTenantImageFile}
        onOpenChange={(open) => {
          setIsTenantDrawerOpen(open);
          if (!open) {
            if (!createTenant.isPending) createTenant.reset();
            setTenantImageFile(null);
          }
        }}
        onSubmit={(input, imageFile) => createTenant.mutate({ imageFile, input })}
        open={isTenantDrawerOpen}
        submitLabel="Add Tenant"
      />
      <main className="flex flex-1 flex-col">
        <AlertDialog
          open={Boolean(existingUnitDraft)}
          onOpenChange={(open) => {
            if (!open && !createLeaseDraft.isPending) setExistingUnitDraft(null);
          }}
        >
          <AlertDialogContent className="max-w-lg p-6">
            <AlertDialogHeader className="gap-4 md:gap-2">
              <AlertDialogTitle>An unfinished lease exists for this unit.</AlertDialogTitle>
              <AlertDialogDescription>
                Resume this draft, discard it to start over, or choose another unit.
              </AlertDialogDescription>
            </AlertDialogHeader>
            {createLeaseDraft.error ? (
              <p role="alert" className="text-sm text-red-700">
                {createLeaseDraft.error.message}
              </p>
            ) : null}
            <AlertDialogFooter className="hidden gap-2 p-2 md:flex">
              <Button
                className="h-11 py-6"
                variant="secondary"
                disabled={createLeaseDraft.isPending}
                onClick={() => setExistingUnitDraft(null)}
              >
                Choose another unit
              </Button>
              {hasPermission(currentUserQuery.data?.permissions, "leases", "delete") ? (
                <Button
                  className="h-11 py-6"
                  variant="destructive"
                  disabled={createLeaseDraft.isPending}
                  onClick={discardExistingDraft}
                >
                  Discard and start new
                </Button>
              ) : null}
              <Button className="h-11 py-6" disabled={createLeaseDraft.isPending} onClick={resumeExistingDraft}>
                Resume draft
              </Button>
            </AlertDialogFooter>
            <div className="mt-8 md:hidden">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button className="w-full justify-between" disabled={createLeaseDraft.isPending} variant="secondary">
                    Draft actions
                    <ChevronDown className="h-4 w-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="z-[70] min-w-56">
                  <DropdownMenuItem onSelect={() => setExistingUnitDraft(null)}>Choose another unit</DropdownMenuItem>
                  {hasPermission(currentUserQuery.data?.permissions, "leases", "delete") ? (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        className="text-red-700 focus:bg-red-50 focus:text-red-700"
                        onSelect={discardExistingDraft}
                      >
                        Discard and start new
                      </DropdownMenuItem>
                    </>
                  ) : null}
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={resumeExistingDraft}>Resume draft</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </AlertDialogContent>
        </AlertDialog>

        <section className="flex flex-1 flex-col transition-[padding] duration-200 lg:pl-[var(--parcelis-sidebar-width)]">
          <header className="parcelis-mobile-nav-header sticky top-0 z-10 flex min-h-16 items-center justify-between border-b border-parcelis-border bg-white/90 px-4 backdrop-blur md:px-8">
            <Button
              asChild
              aria-label="Back to leases"
              className="h-10 w-10 px-0 md:min-w-40 md:px-4"
              variant="secondary"
            >
              <Link href="/leases" onClick={preventUnsafeExit}>
                <ArrowLeft className="h-4 w-4" />
                <span className="hidden md:inline">Leases</span>
              </Link>
            </Button>
            <div className="flex items-center gap-2">
              <span
                className={`text-sm font-medium text-parcelis-gray ${currentIndex === 0 ? "hidden md:inline" : ""}`}
              >
                Step {currentIndex + 1} of {leaseCreationSteps.length}
              </span>
              {currentIndex === 0 || currentIndex === 1 ? (
                <Button
                  className="min-w-40"
                  onClick={() => (currentIndex === 0 ? setIsPropertyDrawerOpen(true) : setIsTenantDrawerOpen(true))}
                  type="button"
                >
                  <Plus className="h-4 w-4" />
                  {currentIndex === 0 ? "Add Property" : "Add Tenant"}
                </Button>
              ) : null}
            </div>
          </header>

          <div className="parcelis-page-shell flex flex-1 flex-col">
            {renewalSourceId && renewalContext ? (
              <section className="mb-6 flex flex-col gap-4 rounded-lg border border-parcelis-border bg-white p-5 md:flex-row md:items-center md:justify-between">
                <div className="flex flex-col gap-1">
                  <p className="text-sm font-semibold uppercase tracking-[0.14em] text-parcelis-green">Renewal</p>
                  <h2 className="text-xl font-bold text-parcelis-charcoal">Renewing Lease #{renewalSourceId}</h2>
                  <p className="text-sm text-parcelis-gray">
                    {renewalContext.source.property?.name ?? "Property"} · {renewalContext.source.unit?.name ?? "Unit"}{" "}
                    ·{" "}
                    {renewalContext.source.startsOn
                      ? formatCalendarDateLabel(renewalContext.source.startsOn)
                      : "No start date"}{" "}
                    to{" "}
                    {renewalContext.source.endsOn
                      ? formatCalendarDateLabel(renewalContext.source.endsOn)
                      : "No end date"}
                  </p>
                  {renewalGuidance?.gap ? (
                    <p role="status" className="text-sm text-amber-800">
                      The unit will be vacant from {formatCalendarDateLabel(renewalGuidance.gap.from)} through{" "}
                      {formatCalendarDateLabel(renewalGuidance.gap.to)}.
                    </p>
                  ) : null}
                  {renewalGuidance?.backdated && renewalGuidance.backdatedAllowed ? (
                    <p role="alert" className="text-sm text-amber-800">
                      This renewal starts in the past and creates backdated charges.
                    </p>
                  ) : null}
                </div>
                <Button asChild className="min-w-40" variant="secondary">
                  <Link href={getLeaseLink(renewalSourceId)} onClick={preventUnsafeExit}>
                    Open source lease
                  </Link>
                </Button>
              </section>
            ) : null}
            <section className="mb-6 flex flex-col gap-4 rounded-lg bg-parcelis-charcoal p-6 text-white md:flex-row md:items-end md:justify-between">
              <div>
                <p className="text-sm font-semibold uppercase tracking-[0.18em] text-parcelis-green">Leases</p>
                <h1 className="mt-4 text-3xl font-bold md:text-4xl">Create a lease</h1>
                <p className="mt-2 max-w-2xl text-sm leading-6 text-white/75">
                  Set up the property, residents, terms, and billing details for a new lease.
                </p>
              </div>
              <div className="flex size-12 items-center justify-center rounded-md bg-white/10 text-parcelis-green">
                <FileText className="h-6 w-6" />
              </div>
            </section>

            <form className="flex flex-1 flex-col" onSubmit={handleSubmit}>
              {/* wizard stepper card for lease creation */}
              <Card className="flex flex-1 flex-col">
                <CardHeader className="border-b border-parcelis-border p-5 md:p-6">
                  <LeaseCreationStepper
                    onValueChange={handleStepChange}
                    saveStatus={
                      draftIdentity.leaseId && saveStatus === "saving" ? (
                        <>
                          <Spinner /> Saving…
                        </>
                      ) : draftIdentity.leaseId && saveStatus === "saved" ? (
                        <>
                          <Check className="size-5 text-parcelis-green" /> Lease draft saved
                        </>
                      ) : null
                    }
                    value={draft.currentStep}
                  />
                </CardHeader>
                <CardContent
                  className={`flex min-h-80 flex-1 flex-col ${
                    currentIndex <= 2 ? "p-0" : "items-center justify-center p-8 text-center"
                  }`}
                >
                  {hasDraftConflict ? (
                    <Alert className="m-4 w-auto items-center" variant="destructive">
                      <AlertDescription className="flex w-full flex-wrap items-center gap-3">
                        <Button onClick={reloadLatestDraft} type="button" variant="secondary">
                          <TriangleAlert className="h-4 w-4" />
                          Reload latest draft
                        </Button>
                        <span>{draftSaveError.message}</span>
                      </AlertDescription>
                    </Alert>
                  ) : null}
                  {saveStatus === "error" && !hasDraftConflict ? (
                    <Alert className="m-4 w-auto items-center" variant="destructive">
                      <AlertDescription className="flex w-full flex-wrap items-center gap-3">
                        <Button onClick={retryDraftSave} type="button" variant="secondary">
                          <TriangleAlert className="h-4 w-4" />
                          Retry save
                        </Button>
                        <span>{draftSaveError?.message ?? "Your latest changes have not been saved."}</span>
                      </AlertDescription>
                    </Alert>
                  ) : null}
                  {currentIndex === 0 ? (
                    <fieldset
                      className="min-w-0"
                      disabled={
                        isSelectingUnit ||
                        createLeaseDraft.isPending ||
                        Boolean(draftKeyFromUrl && leaseDraftQuery.isPending)
                      }
                    >
                      <PropertySelector
                        error={currentStepError}
                        onValueChange={async (selection) => {
                          if (createLeaseDraft.isPending || isSelectingUnit || selection.unitId === draft.unitId)
                            return;
                          setIsSelectingUnit(true);
                          try {
                            if (!(await flushDraftSave())) return;
                            setStepError(null);
                            if (draftIdentity.leaseId) {
                              const drafts = await apiClient.leases.drafts.query();
                              const existing = drafts.find(
                                (lease) => lease.unitId === selection.unitId && lease.id !== draftIdentity.leaseId,
                              );
                              if (existing) {
                                setExistingUnitDraft({ lease: existing, selection });
                              } else {
                                setDraft((current) => ({ ...current, ...selection }));
                              }
                              return;
                            }
                            createLeaseDraft.mutate({
                              ...selection,
                              leaseDraftKey: draftIdentity.leaseDraftKey || crypto.randomUUID(),
                            });
                          } catch (error) {
                            setStepError(
                              error instanceof Error ? error.message : "Unable to check drafts for this unit.",
                            );
                          } finally {
                            setIsSelectingUnit(false);
                          }
                        }}
                        value={draft.unitId}
                      />
                    </fieldset>
                  ) : currentIndex === 1 ? (
                    <ResidentsSelector
                      currencyCode={currencyCode}
                      allowPartialPayments={allowPartialPayments}
                      billingResponsibility={draft.billingResponsibility}
                      canSetPartialPayments={canSetPartialPayments}
                      partialPaymentsPolicyStatus={partialPaymentsPolicyStatus}
                      partialPaymentsPolicyError={partialPaymentsPolicyError}
                      onRetryPartialPaymentsPolicyLookup={() => {
                        void organizationQuery.refetch();
                      }}
                      charges={chargesQuery.data ?? []}
                      rentChargeId={draft.rentChargeId ?? defaultRentChargeId}
                      onRentChargeChange={(rentChargeId) => setDraft((current) => ({ ...current, rentChargeId }))}
                      error={currentStepError}
                      monthlyRentCents={draft.monthlyRentCents}
                      onAllowPartialPaymentsChange={(allowPartialPayments) =>
                        setDraft((current) => ({ ...current, allowPartialPayments }))
                      }
                      onBillingResponsibilityChange={(billingResponsibility) =>
                        setDraft((current) => ({
                          ...current,
                          billingResponsibility,
                          depositTerms: [],
                          tenantAllocations:
                            billingResponsibility === "individual"
                              ? createEqualTenantAllocations(
                                  current.tenantIds,
                                  current.monthlyRentCents,
                                  current.securityDepositCents,
                                )
                              : [],
                        }))
                      }
                      onMonthlyRentCentsChange={(monthlyRentCents) =>
                        setDraft((current) => ({ ...current, monthlyRentCents }))
                      }
                      onSecurityDepositCentsChange={(securityDepositCents) => {
                        setStepError(null);
                        setDraft((current) => {
                          const next = updateDepositBilling(current, { securityDepositCents });
                          if (!renewalSourceId) return next;
                          const sourceDepositCents =
                            renewalReview?.deposit?.securityDepositCents ?? current.securityDepositCents ?? 0;
                          if (
                            (current.renewalDepositTreatment === "carry_over" &&
                              (securityDepositCents ?? 0) !== sourceDepositCents) ||
                            (current.renewalDepositTreatment === null && (securityDepositCents ?? 0) > 0)
                          ) {
                            return { ...next, renewalDepositTreatment: "new_charge" };
                          }
                          return next;
                        });
                      }}
                      onTenantAllocationsChange={(tenantAllocations) =>
                        setDraft((current) => updateDepositBilling(current, { tenantAllocations }))
                      }
                      onValueChange={(tenantIds) => {
                        setStepError(null);
                        setDraft((current) => ({
                          ...current,
                          tenantIds,
                          depositTerms: current.depositTerms.flatMap((terms) => {
                            if (terms.tenantId !== null && !tenantIds.includes(terms.tenantId)) return [];
                            if (terms.payment?.paidByTenantId && !tenantIds.includes(terms.payment.paidByTenantId)) {
                              return [{ ...terms, payment: { ...terms.payment, paidByTenantId: null } }];
                            }
                            return [terms];
                          }),
                          tenantAllocations:
                            current.billingResponsibility === "individual"
                              ? synchronizeTenantAllocations(tenantIds, current.tenantAllocations)
                              : [],
                        }));
                      }}
                      securityDepositCents={draft.securityDepositCents}
                      tenantAllocations={draft.tenantAllocations}
                      value={draft.tenantIds}
                    />
                  ) : currentIndex === 2 ? (
                    <LeaseTermsSelector
                      charges={chargesQuery.data ?? []}
                      rentChargeId={draft.rentChargeId ?? defaultRentChargeId}
                      onRentChargeChange={(rentChargeId) => setDraft((current) => ({ ...current, rentChargeId }))}
                      endsOn={draft.endsOn}
                      error={currentStepError}
                      onEndsOnChange={(endsOn) => {
                        setStepError(null);
                        setDraft((current) => ({ ...current, endsOn }));
                      }}
                      onRentDueDayChange={(rentDueDay) => {
                        setStepError(null);
                        setDraft((current) => ({ ...current, rentDueDay }));
                      }}
                      onStartsOnChange={(startsOn) => {
                        setStepError(null);
                        setDraft((current) => ({ ...current, startsOn }));
                      }}
                      onTermTypeChange={(termType) => {
                        setStepError(null);
                        setDraft((current) => ({
                          ...current,
                          termType,
                          endsOn: termType === "fixed" ? current.endsOn : "",
                        }));
                      }}
                      propertyId={draft.propertyId}
                      rentDueDay={draft.rentDueDay}
                      startsOn={draft.startsOn}
                      termType={draft.termType}
                      unitId={draft.unitId}
                    >
                      {renewalSourceId && renewalReview ? (
                        <RenewalDepositSection
                          currencyCode={currencyCode}
                          deposit={renewalReview.deposit}
                          securityDepositCents={draft.securityDepositCents}
                          sourceDepositCents={renewalReview.deposit?.securityDepositCents ?? 0}
                          treatment={draft.renewalDepositTreatment}
                          onTreatmentChange={(treatment) => {
                            setStepError(null);
                            setDraft((current) => {
                              if (treatment === "carry_over") {
                                const carriedDepositCents =
                                  renewalReview.deposit?.securityDepositCents ?? current.securityDepositCents ?? 0;
                                return {
                                  ...current,
                                  renewalDepositTreatment: "carry_over",
                                  securityDepositCents: carriedDepositCents,
                                  depositTerms: [],
                                  tenantAllocations:
                                    current.billingResponsibility === "individual"
                                      ? createEqualTenantAllocations(
                                          current.tenantIds,
                                          current.monthlyRentCents,
                                          carriedDepositCents,
                                        )
                                      : [],
                                };
                              }
                              return { ...current, renewalDepositTreatment: "new_charge" };
                            });
                          }}
                        />
                      ) : null}
                      {renewalSourceId && draft.renewalDepositTreatment === "carry_over" ? (
                        <section className="flex flex-col gap-2 border-t border-parcelis-border pt-6">
                          <h3 className="text-lg font-semibold text-parcelis-charcoal dark:text-white">
                            Security deposits
                          </h3>
                          <p className="text-sm text-parcelis-gray">
                            The existing deposit is carried over. No new deposit invoice is created.
                          </p>
                        </section>
                      ) : (
                        <SecurityDepositTerms
                          currencyCode={currencyCode}
                          key={loadedDraftKey}
                          draft={draft}
                          canRecordPayment={hasPermission(currentUserQuery.data?.permissions, "invoices", "edit")}
                          onChange={(terms) => {
                            setStepError(null);
                            setDraft((current) => ({
                              ...current,
                              renewalDepositTreatment: current.renewalDepositTreatment ?? "new_charge",
                              depositTerms: [
                                ...current.depositTerms.filter((row) => row.tenantId !== terms.tenantId),
                                terms,
                              ],
                            }));
                          }}
                        />
                      )}
                    </LeaseTermsSelector>
                  ) : currentIndex === 3 ? (
                    <>
                      {renewalSourceId && renewalReview ? (
                        <section className="mx-auto mb-4 flex w-full max-w-5xl flex-col gap-4 rounded-lg border border-parcelis-border p-5 text-left">
                          <h2 className="text-lg font-semibold">Renewal review</h2>
                          <Link className="w-fit font-medium underline" href={getLeaseLink(renewalSourceId)}>
                            Source lease #{renewalSourceId}
                          </Link>
                          {renewalContext ? (
                            <div className="flex flex-col gap-1 text-sm">
                              <h3 className="font-semibold">Source lease terms</h3>
                              <p>
                                {renewalContext.source.property?.name ?? "Property"} ·{" "}
                                {renewalContext.source.unit?.name ?? "Unit"} ·{" "}
                                {renewalContext.source.startsOn
                                  ? formatCalendarDateLabel(renewalContext.source.startsOn)
                                  : "No start date"}{" "}
                                to{" "}
                                {renewalContext.source.endsOn
                                  ? formatCalendarDateLabel(renewalContext.source.endsOn)
                                  : "No end date"}{" "}
                                · {renewalContext.source.status}
                              </p>
                            </div>
                          ) : null}
                          {renewalReview.reason ? (
                            <p className="text-sm">{renewalReview.reason}</p>
                          ) : (
                            <Label className="flex flex-col items-start gap-2">
                              Renewal reason
                              <Textarea
                                required
                                maxLength={2000}
                                value={renewalReason}
                                onChange={(event) => setRenewalReason(event.target.value)}
                              />
                            </Label>
                          )}
                          {renewalGuidance?.gap ? (
                            <p role="status" className="text-sm text-amber-800">
                              The unit will be vacant from {formatCalendarDateLabel(renewalGuidance.gap.from)} through{" "}
                              {formatCalendarDateLabel(renewalGuidance.gap.to)}.
                            </p>
                          ) : null}
                          {renewalGuidance?.backdated && renewalGuidance.backdatedAllowed ? (
                            <p role="alert" className="text-sm text-amber-800">
                              This renewal starts in the past and creates backdated charges.
                            </p>
                          ) : null}
                          {renewalPreviewQuery.isError ? (
                            <p role="alert" className="text-sm text-red-700">
                              Unable to load the renewal preview: {renewalPreviewQuery.error.message}
                            </p>
                          ) : null}
                          {renewalPreviewQuery.isPending && renewalSourceId ? (
                            <p className="text-sm text-parcelis-gray">Checking billing periods and conflicts…</p>
                          ) : null}
                          {renewalPreview ? (
                            <>
                              {renewalPreview.conflicts.length ? (
                                <div
                                  role="alert"
                                  className="flex flex-col gap-2 rounded-md bg-red-50 p-3 text-sm text-red-800"
                                >
                                  <p className="font-semibold">Resolve these conflicts before finalizing</p>
                                  <ul className="flex list-disc flex-col gap-1 pl-5">
                                    {renewalPreview.conflicts.map((conflict, index) => (
                                      <li key={`${conflict.code}-${index}`}>
                                        {conflict.message}
                                        {conflict.leaseId ? (
                                          <>
                                            {" "}
                                            <Link
                                              className="font-medium underline"
                                              href={getLeaseLink(conflict.leaseId)}
                                            >
                                              Lease #{conflict.leaseId}
                                            </Link>
                                          </>
                                        ) : null}
                                        {conflict.invoiceId &&
                                        conflict.invoiceNumber &&
                                        renewalPreview.permissions.invoicesView ? (
                                          <>
                                            {" "}
                                            <Link
                                              className="font-medium underline"
                                              href={getInvoiceLink(conflict.invoiceId)}
                                            >
                                              Invoice #{conflict.invoiceNumber}
                                            </Link>
                                          </>
                                        ) : null}
                                      </li>
                                    ))}
                                  </ul>
                                </div>
                              ) : null}
                              <div className="flex flex-col gap-2 text-sm">
                                <h3 className="font-semibold">New rent invoices</h3>
                                {renewalPreview.plannedRentInvoices.length ? (
                                  <>
                                    <Table>
                                      <TableHeader>
                                        <TableRow>
                                          <TableHead>Period</TableHead>
                                          <TableHead>Due date</TableHead>
                                          <TableHead className="text-right">Amount</TableHead>
                                        </TableRow>
                                      </TableHeader>
                                      <TableBody>
                                        {renewalPreview.plannedRentInvoices.map((invoice) => (
                                          <TableRow key={invoice.sourceKey}>
                                            <TableCell>
                                              {formatCalendarDateLabel(invoice.periodStartsOn)} –{" "}
                                              {formatCalendarDateLabel(invoice.periodEndsOn)}
                                            </TableCell>
                                            <TableCell>
                                              {formatCalendarDateLabel(invoice.dueOn)}
                                              {invoice.pastDue ? " · Past due" : ""}
                                            </TableCell>
                                            <TableCell className="text-right">
                                              {formatCurrencyExact(invoice.amountCents, currencyCode)}
                                            </TableCell>
                                          </TableRow>
                                        ))}
                                      </TableBody>
                                    </Table>
                                    <p className="font-medium">
                                      {renewalPreview.periodCount} periods ·{" "}
                                      {formatCurrencyExact(renewalPreview.rentTotalCents, currencyCode)} total
                                    </p>
                                  </>
                                ) : (
                                  <p className="text-parcelis-gray">No rent invoices are planned.</p>
                                )}
                              </div>
                              <div className="flex flex-col gap-2 text-sm">
                                <h3 className="font-semibold">Source lease invoices</h3>
                                {renewalPreview.sourceInvoices === null ? (
                                  <p className="text-parcelis-gray">Source invoice details are hidden.</p>
                                ) : renewalPreview.sourceInvoices.length ? (
                                  <ul className="flex flex-col gap-1">
                                    {renewalPreview.sourceInvoices.map((invoice) => (
                                      <li key={invoice.id}>
                                        <Link className="font-medium underline" href={getInvoiceLink(invoice.id)}>
                                          Invoice #{invoice.invoiceNumber}
                                        </Link>{" "}
                                        · {invoice.isSecurityDeposit ? "Security deposit" : "Rent"} ·{" "}
                                        {formatCurrencyExact(invoice.amountCents, invoice.currencyCode)} ·{" "}
                                        {formatCurrencyExact(invoice.balanceCents, invoice.currencyCode)} outstanding
                                      </li>
                                    ))}
                                  </ul>
                                ) : (
                                  <p className="text-parcelis-gray">No source invoices.</p>
                                )}
                              </div>
                            </>
                          ) : null}
                          <div className="flex flex-col gap-1 text-sm">
                            <h3 className="font-semibold">Deposit treatment</h3>
                            <p>
                              {(renewalPreview?.deposit.treatment ?? draft.renewalDepositTreatment) === "carry_over"
                                ? "Carry over the existing deposit. No new deposit invoice is created."
                                : (renewalPreview?.deposit.treatment ?? draft.renewalDepositTreatment) === "new_charge"
                                  ? "Create a new deposit charge. The source lease keeps its existing deposit invoices and balances."
                                  : "No new deposit charge is planned."}
                            </p>
                            {renewalPreview && renewalPreview.deposit.treatment === "new_charge" ? (
                              <p>
                                {renewalPreview.deposit.newDepositCount} new deposit charge(s) totaling{" "}
                                {formatCurrencyExact(renewalPreview.deposit.newDepositCents, currencyCode)}.
                              </p>
                            ) : null}
                          </div>
                          <SourceDepositHistory deposit={renewalReview.deposit} />
                          {requiresResidentsStaying ? (
                            <label className="flex items-start gap-3 text-sm">
                              <Checkbox
                                checked={confirmedResidentsStaying}
                                onCheckedChange={(checked) => setConfirmedResidentsStaying(checked === true)}
                              />
                              <span>The residents are staying under a new lease.</span>
                            </label>
                          ) : null}
                          {requiresAgreedStartDate ? (
                            <label className="flex items-start gap-3 text-sm">
                              <Checkbox
                                checked={confirmedAgreedStartDate}
                                onCheckedChange={(checked) => setConfirmedAgreedStartDate(checked === true)}
                              />
                              <span>
                                I confirm the agreed start date is{" "}
                                {draft.startsOn ? formatCalendarDateLabel(draft.startsOn) : "the selected date"}.
                              </span>
                            </label>
                          ) : null}
                          {requiresBackdatedConfirmation ? (
                            <label className="flex items-start gap-3 text-sm">
                              <Checkbox
                                checked={confirmedBackdatedCharges}
                                onCheckedChange={(checked) => setConfirmedBackdatedCharges(checked === true)}
                              />
                              <span>I confirm this renewal starts in the past and creates backdated charges.</span>
                            </label>
                          ) : null}
                          {renewalDeposit ? (
                            <label className="flex items-start gap-3 text-sm">
                              <Checkbox
                                checked={!needsDepositConfirmation}
                                onCheckedChange={(checked) =>
                                  setConfirmedDeposit(checked === true ? renewalDeposit : null)
                                }
                              />
                              <span>I confirm the new security deposit charge for this renewal.</span>
                            </label>
                          ) : null}
                        </section>
                      ) : null}
                      <LeaseReviewPropertyAndUnit
                        currencyCode={currencyCode}
                        allowPartialPayments={allowPartialPayments}
                        billingResponsibility={draft.billingResponsibility}
                        depositTerms={draft.depositTerms}
                        renewalDepositTreatment={draft.renewalDepositTreatment}
                        endsOn={draft.endsOn}
                        monthlyRentCents={draft.monthlyRentCents}
                        onEdit={(stepId) => {
                          setStepError(null);
                          setDraft((current) => ({ ...current, currentStep: stepId }));
                        }}
                        partialPaymentsReviewValue={partialPaymentsReviewValue}
                        propertyId={draft.propertyId}
                        rentDueDay={draft.rentDueDay}
                        rentScheduleMonths={organizationQuery.data?.rentScheduleMonths}
                        securityDepositCents={draft.securityDepositCents}
                        startsOn={draft.startsOn}
                        tenantIds={draft.tenantIds}
                        tenantAllocations={draft.tenantAllocations}
                        termType={draft.termType}
                        unitId={draft.unitId}
                      />
                    </>
                  ) : (
                    <>
                      <p className="text-sm font-semibold uppercase tracking-[0.14em] text-parcelis-green">
                        Step {currentIndex + 1}
                      </p>
                      <h2 className="mt-3 text-2xl font-bold text-parcelis-charcoal">{step?.title}</h2>
                      <p className="mt-2 max-w-lg text-sm leading-6 text-parcelis-gray">
                        {step?.description}. The lease form fields for this section will be added next.
                      </p>
                    </>
                  )}
                </CardContent>
                <div className="border-t border-parcelis-border p-4 md:px-6">
                  {isLastStep && currentStepError ? (
                    <Alert className="mb-4" role="alert" variant="destructive">
                      <TriangleAlert className="h-4 w-4" />
                      <AlertTitle>Unable to finalize lease</AlertTitle>
                      <AlertDescription>{currentStepError}</AlertDescription>
                    </Alert>
                  ) : null}
                  <div className="flex items-center justify-between">
                    {currentIndex === 0 ? (
                      <Button asChild className="min-w-40" variant="secondary">
                        <Link href="/leases" onClick={preventUnsafeExit}>
                          Cancel
                        </Link>
                      </Button>
                    ) : (
                      <Button className="min-w-40" onClick={goBack} type="button" variant="secondary">
                        Back
                      </Button>
                    )}
                    <Button
                      className="min-w-40"
                      disabled={
                        finalizeLeaseDraft.isPending ||
                        createLeaseDraft.isPending ||
                        isSelectingUnit ||
                        Boolean(existingUnitDraft) ||
                        (isLastStep &&
                          (needsDepositConfirmation ||
                            (needsRenewalReason && !renewalReason.trim()) ||
                            renewalHasConflicts ||
                            renewalConfirmationsMissing ||
                            Boolean(
                              renewalSourceId && (renewalPreviewQuery.isPending || renewalPreviewQuery.isError),
                            ))) ||
                        (currentIndex === 0 && draft.unitId === null)
                      }
                      type="submit"
                    >
                      {isLastStep ? "Finalize lease" : "Next"}
                      {!isLastStep ? <ChevronRight className="h-4 w-4" /> : null}
                    </Button>
                  </div>
                </div>
              </Card>
            </form>
          </div>
        </section>
      </main>
    </>
  );
}

export default function NewLeasePage() {
  return (
    <React.Suspense fallback={null}>
      <NewLeasePageContent />
    </React.Suspense>
  );
}
