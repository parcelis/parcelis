export default function PortalDashboardPage() {
  return (
    <main className="flex-1 transition-[padding] duration-200 lg:pl-[var(--parcelis-sidebar-width)]">
      <header className="parcelis-mobile-nav-header sticky top-0 z-10 flex min-h-16 items-center border-b border-parcelis-border bg-white/90 px-4 backdrop-blur md:px-8">
        <h1 className="text-lg font-semibold text-parcelis-charcoal">Tenant portal</h1>
      </header>
      <div className="parcelis-page-shell">
        <p className="text-sm text-parcelis-gray">Your tenant dashboard will appear here.</p>
      </div>
    </main>
  );
}
