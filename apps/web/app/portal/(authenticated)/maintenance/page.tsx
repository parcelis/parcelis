import { PortalSignOutButton } from "../sign-out-button";

export default function PortalMaintenancePage() {
  return (
    <main className="flex-1 transition-[padding] duration-200 lg:pl-[var(--parcelis-sidebar-width)]">
      <header className="parcelis-mobile-nav-header sticky top-0 z-10 flex min-h-16 items-center justify-between gap-2 border-b border-parcelis-border bg-white/90 px-4 py-2 backdrop-blur md:px-8">
        <h1 className="text-lg font-semibold text-parcelis-charcoal">Maintenance</h1>
        <PortalSignOutButton />
      </header>
    </main>
  );
}
