import { Button, Card, CardHeader, Table, TableBody, TableCell, TableRow } from "@parcelis/ui";
import { WrenchOff } from "lucide-react";
import { MaintenanceTicketSummary } from "@/components/maintenance-ticket-summary";
import { MaintenanceTicketCells, MaintenanceTicketTableHeader } from "@/components/maintenance-ticket-table";
import { PageRail } from "@/components/page-rail";
import { formatDate } from "@/lib/date";
import { PortalSignOutButton } from "../sign-out-button";
import { queryTenantPortal } from "../tenant-portal-api";
import { MaintenanceTicketActions } from "./maintenance-ticket-actions";

export default async function PortalMaintenancePage() {
  const tickets = await queryTenantPortal((portal) => portal.maintenanceTickets.query());

  return (
    <main className="flex-1 transition-[padding] duration-200 lg:pl-[var(--parcelis-sidebar-width)]">
      <header className="parcelis-mobile-nav-header sticky top-0 z-10 flex min-h-16 items-center justify-between gap-2 border-b border-parcelis-border bg-white/90 px-4 py-2 backdrop-blur md:px-8">
        <h1 className="text-lg font-semibold text-parcelis-charcoal">Maintenance</h1>
        <PortalSignOutButton />
      </header>
      <div className="parcelis-page-shell">
        <PageRail
          description="Request repairs for your home and track their progress."
          eyebrow="Tenant portal"
          title="Maintenance dashboard"
        >
          <MaintenanceTicketSummary tickets={tickets} />
        </PageRail>
        {tickets ? (
          <Card className="min-w-0 overflow-hidden">
            <CardHeader>
              <h2 className="font-semibold text-parcelis-charcoal">Maintenance tickets</h2>
            </CardHeader>
            {tickets.length === 0 ? (
              <div className="flex min-h-48 flex-col items-center justify-center gap-3 p-5 text-center text-sm text-parcelis-gray">
                <WrenchOff aria-hidden="true" className="size-8 text-parcelis-green" />
                <p>No maintenance requests for your current lease.</p>
              </div>
            ) : (
              <Table aria-label="Maintenance requests" className="min-w-[780px] border-collapse text-left">
                <MaintenanceTicketTableHeader showActions />
                <TableBody>
                  {tickets.map((ticket) => (
                    <TableRow
                      className="border-t border-parcelis-border hover:bg-parcelis-porcelain/60"
                      key={ticket.id}
                    >
                      <MaintenanceTicketCells
                        href={`/portal/maintenance/${ticket.id}`}
                        issueDate={formatDate(ticket.openedOn)}
                        ticket={ticket}
                      />
                      <TableCell className="px-5 py-4 text-right">
                        <MaintenanceTicketActions id={ticket.id} status={ticket.status} title={ticket.title} />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </Card>
        ) : (
          <div className="flex flex-col items-start gap-3">
            <p role="alert" className="text-sm text-destructive">
              Could not load your maintenance requests.
            </p>
            <Button variant="secondary" className="min-w-40" asChild>
              <a href="/portal/maintenance">Try again</a>
            </Button>
          </div>
        )}
      </div>
    </main>
  );
}
