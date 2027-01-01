import { isActiveMaintenanceTicketStatus } from "@parcelis/schemas";

export function MaintenanceTicketSummary({
  tickets,
}: {
  tickets: readonly { status: string; isUrgent: boolean }[] | null;
}) {
  const metrics = [
    { label: "Tickets", value: tickets?.length },
    { label: "Active", value: tickets?.filter((ticket) => isActiveMaintenanceTicketStatus(ticket.status)).length },
    { label: "Urgent", value: tickets?.filter((ticket) => ticket.isUrgent).length },
    { label: "New", value: tickets?.filter((ticket) => ticket.status === "new").length },
  ];

  return (
    <dl className="flex flex-wrap gap-2 text-sm text-white/75">
      {metrics.map(({ label, value }) => (
        <div className="flex min-w-28 flex-1 flex-col-reverse rounded-md bg-white/10 p-3" key={label}>
          <dt>{label}</dt>
          <dd className="text-2xl font-bold text-white">{value ?? "—"}</dd>
        </div>
      ))}
    </dl>
  );
}
