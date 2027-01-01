import { Card, CardContent, CardHeader } from "@parcelis/ui";
import { BadgeCheck, CalendarDays, UserRound, Wrench } from "lucide-react";
import { formatMaintenanceTicketNumber } from "@parcelis/schemas";
import { formatLabel } from "@/lib/format";

export function MaintenanceTicketHero({
  ticketNumber,
  title,
  location,
  status,
  requesterName,
  issueDate,
}: {
  ticketNumber: number;
  title: string;
  location: string;
  status: string;
  requesterName: string;
  issueDate: string;
}) {
  const statusTone =
    status === "resolved" || status === "closed"
      ? "text-parcelis-green"
      : status === "canceled"
        ? "text-red-700"
        : "text-amber-500";
  const metrics = [
    { icon: BadgeCheck, label: "Ticket Status", value: formatLabel(status), tone: statusTone },
    { icon: UserRound, label: "Requested By", value: requesterName },
    { icon: CalendarDays, label: "Issue Date", value: issueDate },
  ];

  return (
    <section className="mb-6 flex flex-col gap-5 rounded-lg bg-parcelis-charcoal p-6 text-white lg:flex-row lg:items-start lg:justify-between">
      <div className="flex min-w-0 gap-4">
        <span className="flex size-12 shrink-0 items-center justify-center rounded-md bg-white/10 text-parcelis-green">
          <Wrench aria-hidden="true" className="size-5" />
        </span>
        <div className="min-w-0 break-words">
          <p className="text-sm font-semibold uppercase tracking-[0.18em] text-parcelis-green">
            {formatMaintenanceTicketNumber(ticketNumber)}
          </p>
          <h1 className="mt-3 text-3xl font-bold">{title}</h1>
          <p className="mt-2 text-sm text-white/75">{location}</p>
        </div>
      </div>
      <dl className="flex w-full flex-wrap gap-3 lg:max-w-[36rem]">
        {metrics.map(({ icon: Icon, label, value, tone = "text-parcelis-green" }) => (
          <div className="min-w-32 flex-1 rounded-md bg-white/10 p-3" key={label}>
            <dt className="flex items-center gap-2 text-xs font-medium text-white/70">
              <Icon aria-hidden="true" className={`size-4 shrink-0 ${tone}`} />
              {label}
            </dt>
            <dd className="mt-2 break-words text-sm font-semibold text-white">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export function MaintenanceTicketDetails({
  ticket,
  requesterName,
}: {
  ticket: {
    ticketNumber: number;
    category: { label: string } | null;
    priority: string;
    isUrgent: boolean;
    consentToEnter: boolean;
    description: string | null;
  };
  requesterName: string;
}) {
  const fields = [
    { label: "Ticket number", value: formatMaintenanceTicketNumber(ticket.ticketNumber) },
    { label: "Category", value: ticket.category?.label ?? "Not set" },
    { label: "Priority", value: ticket.isUrgent ? "Urgent" : formatLabel(ticket.priority) },
    { label: "Requested by", value: requesterName },
    { label: "Consent to enter", value: ticket.consentToEnter ? "Granted" : "Not granted" },
  ];

  return (
    <Card>
      <CardHeader>
        <h2 className="font-semibold text-parcelis-charcoal">Ticket details</h2>
      </CardHeader>
      <CardContent className="space-y-5">
        <dl className="flex flex-wrap gap-4">
          {fields.map(({ label, value }) => (
            <div className="min-w-0 basis-32 sm:basis-[calc((100%-3rem)/4)]" key={label}>
              <dt className="text-xs font-semibold uppercase text-parcelis-gray">{label}</dt>
              <dd className="mt-1 break-words font-semibold text-parcelis-charcoal">{value}</dd>
            </div>
          ))}
        </dl>
        <div className="border-t border-parcelis-border pt-5">
          <h3 className="font-semibold text-parcelis-charcoal">Description</h3>
          <p className="mt-4 whitespace-pre-wrap break-words leading-6 text-parcelis-charcoal">{ticket.description}</p>
        </div>
      </CardContent>
    </Card>
  );
}
