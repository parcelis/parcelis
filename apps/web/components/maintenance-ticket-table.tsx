import { formatMaintenanceTicketNumber } from "@parcelis/schemas";
import { TableCell, TableHead, TableHeader, TableRow } from "@parcelis/ui";
import { Wrench } from "lucide-react";
import Link from "next/link";
import { formatLabel } from "@/lib/format";
import { MaintenanceStatusBadge } from "./maintenance-status-badge";

type TicketLocation = {
  unitLabel: string | null;
  units: { unit: { name: string } }[];
};

export function formatMaintenanceTicketUnits({ unitLabel, units }: TicketLocation) {
  if (units?.length) return units.map(({ unit }) => `Unit ${unit.name}`).join(" | ");
  return unitLabel ? `Unit ${unitLabel}` : "Property-wide";
}

export function MaintenanceTicketTableHeader({ showActions = false }: { showActions?: boolean }) {
  return (
    <TableHeader className="bg-parcelis-porcelain text-xs uppercase text-parcelis-gray">
      <TableRow className="border-0">
        <TableHead scope="col" className="w-72 px-5 py-3 font-semibold">
          Ticket
        </TableHead>
        <TableHead scope="col" className="w-52 px-5 py-3 font-semibold">
          Property
        </TableHead>
        <TableHead scope="col" className="w-36 px-5 py-3 font-semibold">
          Category
        </TableHead>
        <TableHead scope="col" className="w-36 px-5 py-3 font-semibold">
          Status
        </TableHead>
        <TableHead scope="col" className="w-32 whitespace-nowrap px-5 py-3 font-semibold">
          Issue Date
        </TableHead>
        <TableHead scope="col" className="w-28 px-5 py-3 font-semibold">
          Priority
        </TableHead>
        {showActions && (
          <TableHead scope="col" className="w-20 px-5 py-3 text-right font-semibold">
            Actions
          </TableHead>
        )}
      </TableRow>
    </TableHeader>
  );
}

export function MaintenanceTicketCells({
  ticket,
  href,
  issueDate,
}: {
  ticket: TicketLocation & {
    ticketNumber: number;
    title: string;
    property: { name: string };
    category: { label: string } | null;
    status: string;
    priority: string;
    isUrgent: boolean;
  };
  href: string;
  issueDate: string;
}) {
  return (
    <>
      <TableCell className="px-5 py-4">
        <Link
          className="flex items-center gap-3 font-semibold text-parcelis-charcoal hover:text-parcelis-green"
          href={href}
        >
          <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-parcelis-porcelain text-parcelis-green">
            <Wrench aria-hidden="true" className="size-4" />
          </span>
          <span>
            {ticket.title}
            <span className="mt-1 block whitespace-nowrap text-xs font-medium text-parcelis-gray">
              {formatMaintenanceTicketNumber(ticket.ticketNumber)}
            </span>
          </span>
        </Link>
      </TableCell>
      <TableCell className="px-5 py-4 text-sm text-parcelis-gray">
        <p className="font-medium text-parcelis-charcoal">{ticket.property.name}</p>
        <p className="mt-1">{formatMaintenanceTicketUnits(ticket)}</p>
      </TableCell>
      <TableCell className="px-5 py-4 text-sm text-parcelis-gray">{ticket.category?.label ?? "—"}</TableCell>
      <TableCell className="px-5 py-4">
        <MaintenanceStatusBadge status={ticket.status} />
      </TableCell>
      <TableCell className="whitespace-nowrap px-5 py-4 text-sm text-parcelis-gray">{issueDate}</TableCell>
      <TableCell className="px-5 py-4 text-sm font-semibold">
        {ticket.isUrgent ? "Urgent" : formatLabel(ticket.priority)}
      </TableCell>
    </>
  );
}
