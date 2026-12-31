import { Badge, Button, Card, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@parcelis/ui";
import { formatDate } from "@/lib/date";
import { formatLabel, formatLeaseEndDate } from "@/lib/format";
import { PortalSignOutButton } from "../sign-out-button";
import { getTenantPortalOverview } from "../tenant-details";

export default async function PortalLeasesPage() {
  const overview = await getTenantPortalOverview();

  return (
    <main className="flex-1 transition-[padding] duration-200 lg:pl-[var(--parcelis-sidebar-width)]">
      <header className="parcelis-mobile-nav-header sticky top-0 z-10 flex min-h-16 items-center justify-between gap-2 border-b border-parcelis-border bg-white/90 px-4 py-2 backdrop-blur md:px-8">
        <h1 className="text-lg font-semibold text-parcelis-charcoal">Leases</h1>
        <PortalSignOutButton />
      </header>
      <div className="parcelis-page-shell">
        {overview ? (
          <Card className="min-w-0 overflow-hidden">
            <Table aria-label="Leases" className="whitespace-nowrap">
              <TableHeader>
                <TableRow className="border-parcelis-border bg-parcelis-porcelain">
                  <TableHead scope="col">Property</TableHead>
                  <TableHead scope="col">Unit</TableHead>
                  <TableHead scope="col">Start date</TableHead>
                  <TableHead scope="col">End date</TableHead>
                  <TableHead scope="col">Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {overview.leases.map((lease) => (
                  <TableRow className="border-parcelis-border" key={lease.id}>
                    <TableHead scope="row">{lease.property?.name ?? "Not set"}</TableHead>
                    <TableCell>{lease.unit?.name ?? "Not set"}</TableCell>
                    <TableCell>{lease.startsOn ? formatDate(lease.startsOn) : "Not set"}</TableCell>
                    <TableCell>{formatLeaseEndDate(lease.endsOn, lease.termType)}</TableCell>
                    <TableCell>
                      <Badge variant="secondary">{formatLabel(lease.status)}</Badge>
                    </TableCell>
                  </TableRow>
                ))}
                {overview.leases.length === 0 && (
                  <TableRow>
                    <TableCell className="text-center text-parcelis-gray" colSpan={5}>
                      No leases are available.
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </Card>
        ) : (
          <div className="flex flex-col items-start gap-3">
            <p role="alert" className="text-sm text-destructive">
              Could not load your leases.
            </p>
            <Button variant="secondary" className="min-w-40" asChild>
              <a href="/portal/leases">Try again</a>
            </Button>
          </div>
        )}
      </div>
    </main>
  );
}
