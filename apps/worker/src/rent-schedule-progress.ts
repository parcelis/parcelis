type ExistingRentInvoice = {
  sourceKey: string | null;
  periodStartsOn: Date;
  periodEndsOn: Date;
};

type BillingIdentity = {
  billingResponsibility: "joint" | "individual";
  tenantIds: number[];
};

type ProgressInput = BillingIdentity & {
  startsOn: Date;
  invoices: ExistingRentInvoice[];
  allowedFinalEnd?: Date | null;
  amendments: Array<{ effectiveOn: string; before: BillingIdentity; after: BillingIdentity }>;
};

function monthIndex(date: Date) {
  return date.getUTCFullYear() * 12 + date.getUTCMonth();
}

function monthName(index: number) {
  const year = Math.floor(index / 12);
  const month = index % 12;
  return `${String(year).padStart(4, "0")}-${String(month + 1).padStart(2, "0")}`;
}

export function inferRentGeneratedThrough(input: ProgressInput): Date {
  if (input.invoices.length === 0) {
    throw new Error("Rent schedule history needs review before automatic generation.");
  }

  const normalize = (billing: BillingIdentity) => ({
    billingResponsibility: billing.billingResponsibility,
    tenantIds: [...new Set(billing.tenantIds)].sort((a, b) => a - b),
  });
  const same = (a: BillingIdentity, b: BillingIdentity) =>
    JSON.stringify(normalize(a)) === JSON.stringify(normalize(b));
  const amendments = [...input.amendments].sort((a, b) => a.effectiveOn.localeCompare(b.effectiveOn));
  let identity = amendments[0]?.before ?? input;
  for (let index = 0; index < amendments.length; index += 1) {
    const amendment = amendments[index]!;
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(amendment.effectiveOn) ||
      (index > 0 && amendment.effectiveOn <= amendments[index - 1]!.effectiveOn) ||
      !same(identity, amendment.before)
    ) {
      throw new Error("Rent schedule history needs review before automatic generation.");
    }
    identity = amendment.after;
  }
  if (!same(identity, input)) throw new Error("Rent schedule history needs review before automatic generation.");
  identity = amendments[0]?.before ?? input;
  let amendmentIndex = 0;

  const firstMonth = monthIndex(input.startsOn);
  const byMonth = new Map<number, ExistingRentInvoice[]>();
  for (const invoice of input.invoices) {
    const month = monthIndex(invoice.periodStartsOn);
    if (month < firstMonth || month !== monthIndex(invoice.periodEndsOn)) {
      throw new Error("Rent schedule periods need review before automatic generation.");
    }
    byMonth.set(month, [...(byMonth.get(month) ?? []), invoice]);
  }

  const lastMonth = Math.max(...byMonth.keys());
  if (lastMonth - firstMonth >= 1200) throw new Error("Rent schedule history is too large to initialize.");
  for (let month = firstMonth; month <= lastMonth; month += 1) {
    const period = byMonth.get(month) ?? [];
    const name = monthName(month);
    while (amendmentIndex < amendments.length && amendments[amendmentIndex]!.effectiveOn.slice(0, 7) <= name) {
      identity = amendments[amendmentIndex]!.after;
      amendmentIndex += 1;
    }
    const tenantIds = normalize(identity).tenantIds;
    if (tenantIds.length !== identity.tenantIds.length || tenantIds.length === 0) {
      throw new Error("Rent schedule residents need review before automatic generation.");
    }
    const expected =
      identity.billingResponsibility === "joint"
        ? [`rent:${name}:joint`]
        : tenantIds.map((id) => `rent:${name}:tenant:${id}`).sort();
    const keys = period.map(({ sourceKey }) => sourceKey).sort();
    if (keys.length !== expected.length || expected.some((key, index) => key !== keys[index])) {
      throw new Error("Rent schedule has missing or conflicting invoices and needs review.");
    }
    const firstDay = month === firstMonth ? input.startsOn.getUTCDate() : 1;
    const lastDay =
      month === lastMonth && input.allowedFinalEnd && monthIndex(input.allowedFinalEnd) === month
        ? input.allowedFinalEnd.getUTCDate()
        : new Date(Date.UTC(Math.floor(month / 12), (month % 12) + 1, 0)).getUTCDate();
    if (
      period.some(
        ({ periodStartsOn, periodEndsOn }) =>
          periodStartsOn.getUTCDate() !== firstDay || periodEndsOn.getUTCDate() !== lastDay,
      )
    ) {
      throw new Error("Rent schedule has a partial or conflicting period and needs review.");
    }
  }

  return input.allowedFinalEnd && monthIndex(input.allowedFinalEnd) === lastMonth
    ? input.allowedFinalEnd
    : new Date(Date.UTC(Math.floor(lastMonth / 12), (lastMonth % 12) + 1, 0));
}
