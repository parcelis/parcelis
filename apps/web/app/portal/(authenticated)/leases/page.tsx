import { Button, Card } from "@parcelis/ui";
import { PortalSignOutButton } from "../sign-out-button";
import { getTenantPortalOverview } from "../tenant-details";
import { LeaseDetailsCards } from "./lease-details-cards";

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
          overview.leases.length ? (
            <LeaseDetailsCards leases={overview.leases} />
          ) : (
            <Card className="p-5 text-center text-sm text-parcelis-gray">No leases are available.</Card>
          )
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
