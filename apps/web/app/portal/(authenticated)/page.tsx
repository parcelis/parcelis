import { Button } from "@parcelis/ui";
import { LocalTimeClock } from "@/components/local-time-clock";
import { PayableInvoices } from "./payable-invoices";
import { PortalSignOutButton } from "./sign-out-button";
import { getTenantPortalOverview } from "./tenant-details";

export default async function PortalDashboardPage() {
  const overview = await getTenantPortalOverview();
  const organizationNames = [...new Set(overview?.profiles.map(({ organization }) => organization.name))].join(" · ");
  const timeZones = [...new Set(overview?.profiles.map(({ organization }) => organization.timeZone) ?? [])];
  const now = new Date().toISOString();

  return (
    <main className="flex-1 transition-[padding] duration-200 lg:pl-[var(--parcelis-sidebar-width)]">
      <header className="parcelis-mobile-nav-header sticky top-0 z-10 flex min-h-16 items-center justify-between gap-2 border-b border-parcelis-border bg-white/90 px-4 py-2 backdrop-blur sm:gap-3 md:px-8">
        <h1 className="min-w-0 flex-1 break-words text-lg font-semibold text-parcelis-charcoal">
          {overview ? `Welcome, ${overview.name}` : "Tenant portal"}
        </h1>
        {organizationNames ? (
          <div className="flex min-w-0 flex-1 flex-col items-center gap-1 text-center">
            <p className="break-words text-sm font-semibold text-parcelis-charcoal">{organizationNames}</p>
            <div className="flex flex-wrap justify-center gap-x-3 gap-y-1">
              {timeZones.map((timeZone) => (
                <LocalTimeClock initialNow={now} key={timeZone} timeZone={timeZone} />
              ))}
            </div>
          </div>
        ) : null}
        <div className="flex flex-col items-end gap-2 sm:flex-1 sm:flex-row sm:items-center sm:justify-end sm:gap-3">
          <PortalSignOutButton />
        </div>
      </header>
      <div className="parcelis-page-shell">
        {overview ? (
          <PayableInvoices
            leases={overview.leases.map(({ id, startsOn, endsOn, termType }) => ({ id, startsOn, endsOn, termType }))}
            payableInvoices={overview.payableInvoices}
          />
        ) : (
          <div className="flex flex-col items-start gap-3">
            <p role="alert" className="text-sm text-destructive">
              Could not load your tenant profiles.
            </p>
            <Button variant="secondary" asChild>
              <a href="/portal">Try again</a>
            </Button>
          </div>
        )}
      </div>
    </main>
  );
}
