import { maintenanceTicketByIdInputSchema } from "@parcelis/schemas";
import { Button } from "@parcelis/ui";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { MaintenanceTicketDetails, MaintenanceTicketHero } from "@/components/maintenance-ticket-details";
import { MaintenanceTicketPhotos } from "@/components/maintenance-ticket-photos";
import { formatDate } from "@/lib/date";
import { PortalSignOutButton } from "../../sign-out-button";
import { queryTenantPortal } from "../../tenant-portal-api";

export default async function PortalMaintenanceTicketPage({ params }: { params: Promise<{ id: string }> }) {
  const input = maintenanceTicketByIdInputSchema.safeParse({ id: Number((await params).id) });
  if (!input.success) notFound();

  const result = await queryTenantPortal(async (portal) => ({
    ticket: await portal.maintenanceTicketById.query(input.data),
  }));
  if (result && !result.ticket) notFound();

  const ticket = result?.ticket;
  const requester = ticket?.requestedByTenant;
  const requesterName = requester ? `${requester.firstName} ${requester.lastName}` : "Not set";
  const units = ticket?.units.map(({ unit }) => `Unit ${unit.name}`).join(" | ");
  const location = units || (ticket?.unitLabel ? `Unit ${ticket.unitLabel}` : "Property-wide");

  return (
    <main className="flex-1 transition-[padding] duration-200 lg:pl-[var(--parcelis-sidebar-width)]">
      <header className="parcelis-mobile-nav-header sticky top-0 z-10 flex min-h-16 items-center justify-between gap-2 border-b border-parcelis-border bg-white/90 px-4 py-2 backdrop-blur md:px-8">
        <Button asChild className="min-w-10 md:min-w-40" variant="secondary">
          <Link href="/portal/maintenance">
            <ArrowLeft aria-hidden="true" className="size-4" />
            <span className="sr-only md:not-sr-only">Maintenance</span>
          </Link>
        </Button>
        <PortalSignOutButton />
      </header>
      <div className="parcelis-page-shell">
        {ticket ? (
          <>
            <MaintenanceTicketHero
              issueDate={formatDate(ticket.openedOn)}
              location={`${ticket.property.name} · ${location}`}
              requesterName={requesterName}
              status={ticket.status}
              ticketNumber={ticket.ticketNumber}
              title={ticket.title}
            />
            <div className="flex flex-col gap-5">
              <MaintenanceTicketDetails requesterName={requesterName} ticket={ticket} />
              <MaintenanceTicketPhotos attachments={ticket.attachments} />
            </div>
          </>
        ) : (
          <div className="flex flex-col items-start gap-3">
            <p role="alert" className="text-sm text-destructive">
              Could not load this maintenance request.
            </p>
            <Button asChild className="min-w-40" variant="secondary">
              <a href={`/portal/maintenance/${input.data.id}`}>Try again</a>
            </Button>
          </div>
        )}
      </div>
    </main>
  );
}
