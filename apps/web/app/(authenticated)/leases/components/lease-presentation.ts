import { formatDate as formatCalendarDate } from "@/lib/date";

export function formatDate(value: Date | string | null) {
  return value ? formatCalendarDate(value) : "Not set";
}
export function formatCurrency(cents: number | null) {
  if (cents === null) return "Not set";
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(
    cents / 100,
  );
}
