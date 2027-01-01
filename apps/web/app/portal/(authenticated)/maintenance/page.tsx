import { formatMaintenanceTicketNumber } from "@parcelis/schemas";
import { Button, Card, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@parcelis/ui";
import { MaintenanceStatusBadge } from "@/components/maintenance-status-badge";
import { PageRail } from "@/components/page-rail";
import { formatDate } from "@/lib/date";
import { PortalSignOutButton } from "../sign-out-button";
import { queryTenantPortal } from "../tenant-portal-api";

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
          title="Maintenance"
        >
          <div aria-hidden="true" className="flex flex-wrap gap-2">
            {[0, 1, 2, 3].map((index) => (
              <div className="min-h-16 min-w-32 flex-1 rounded-md bg-white/10" key={index} />
            ))}
          </div>
        </PageRail>
        {tickets ? (
          <Card className="min-w-0 overflow-hidden">
            <Table aria-label="Maintenance requests">
              <TableHeader>
                <TableRow className="border-parcelis-border bg-parcelis-porcelain">
                  <TableHead scope="col">Request</TableHead>
                  <TableHead scope="col">Property</TableHead>
                  <TableHead scope="col">Category</TableHead>
                  <TableHead scope="col">Status</TableHead>
                  <TableHead scope="col" className="whitespace-nowrap">
                    Opened
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {tickets.map((ticket) => (
                  <TableRow className="border-parcelis-border" key={ticket.id}>
                    <TableCell className="min-w-48">
                      <p className="font-semibold text-parcelis-charcoal">{ticket.title}</p>
                      <p className="text-xs text-parcelis-gray">{formatMaintenanceTicketNumber(ticket.ticketNumber)}</p>
                    </TableCell>
                    <TableCell>{ticket.property.name}</TableCell>
                    <TableCell>{ticket.category?.label ?? "Uncategorized"}</TableCell>
                    <TableCell>
                      <MaintenanceStatusBadge status={ticket.status} />
                    </TableCell>
                    <TableCell className="whitespace-nowrap">{formatDate(ticket.openedOn)}</TableCell>
                  </TableRow>
                ))}
                {tickets.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={5} className="text-center text-parcelis-gray">
                      No maintenance requests for your current lease.
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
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
