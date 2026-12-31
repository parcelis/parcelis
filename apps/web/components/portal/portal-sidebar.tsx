"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ArrowLeftToLine, ArrowRightToLine, Home, ReceiptText, ScrollText, Wrench } from "lucide-react";
import { useShortcut } from "../shortcut-provider";
import { shortcuts } from "../shortcuts";
import { ThemeSelector } from "../theme-selector";
import { Lettermark } from "../brand/lettermark";
import { Fullmark } from "../brand/fullmark";

const navItems = [
  { label: "Overview", href: "/portal", key: "overview", icon: Home },
  { label: "Leases", href: "/portal/leases", key: "leases", icon: ScrollText },
  { label: "Maintenance", href: "/portal/maintenance", key: "maintenance", icon: Wrench },
  { label: "Payment History", href: "/portal/invoices", key: "invoices", icon: ReceiptText },
] as const;

type PortalNavKey = (typeof navItems)[number]["key"];

function activeNavigation(pathname: string): PortalNavKey {
  const match = navItems.find(
    (item) => pathname === item.href || (item.key !== "overview" && pathname.startsWith(`${item.href}/`)),
  );
  return match?.key ?? "overview";
}

function setSidebarWidth(collapsed: boolean) {
  document.documentElement.style.setProperty("--parcelis-sidebar-width", collapsed ? "4rem" : "16rem");
}

export function PortalSidebar() {
  const pathname = usePathname();
  const active = activeNavigation(pathname);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = React.useState(false);
  const [isSidebarHovered, setIsSidebarHovered] = React.useState(false);
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = React.useState(false);
  const mobileSidebar = React.useRef<HTMLElement>(null);
  const mobileNavigationButton = React.useRef<HTMLButtonElement>(null);

  React.useEffect(() => {
    const saved = window.localStorage.getItem("parcelis-portal-sidebar-collapsed") === "true";
    setIsSidebarCollapsed(saved);
    setSidebarWidth(saved);
    return () => setSidebarWidth(false);
  }, []);

  React.useEffect(() => {
    const desktopQuery = window.matchMedia("(min-width: 1024px)");
    const closeOnDesktop = () => {
      if (desktopQuery.matches) setIsMobileSidebarOpen(false);
    };

    closeOnDesktop();
    desktopQuery.addEventListener("change", closeOnDesktop);
    return () => desktopQuery.removeEventListener("change", closeOnDesktop);
  }, []);

  React.useEffect(() => {
    if (!isMobileSidebarOpen) return;

    const previousBodyOverflow = document.body.style.overflow;
    const backgroundElements = Array.from(document.querySelectorAll<HTMLElement>("main, footer"));
    const previousInertStates = backgroundElements.map((element) => element.inert);

    document.body.style.overflow = "hidden";
    backgroundElements.forEach((element) => {
      element.inert = true;
    });
    mobileSidebar.current?.querySelector<HTMLElement>("[data-mobile-nav-close]")?.focus();

    return () => {
      document.body.style.overflow = previousBodyOverflow;
      backgroundElements.forEach((element, index) => {
        element.inert = previousInertStates[index] ?? false;
      });
    };
  }, [isMobileSidebarOpen]);

  function toggleSidebar() {
    setIsSidebarCollapsed((current) => {
      const next = !current;
      setIsSidebarHovered(false);
      window.localStorage.setItem("parcelis-portal-sidebar-collapsed", String(next));
      setSidebarWidth(next);
      return next;
    });
  }

  useShortcut(shortcuts.toggleSidebar.keys, toggleSidebar);

  function closeMobileSidebar() {
    if (!isMobileSidebarOpen) return;
    setIsMobileSidebarOpen(false);
    requestAnimationFrame(() => mobileNavigationButton.current?.focus());
  }

  function trapMobileSidebarFocus(event: React.KeyboardEvent<HTMLElement>) {
    if (!isMobileSidebarOpen) return;
    if (event.key === "Escape") {
      closeMobileSidebar();
      return;
    }
    if (event.key !== "Tab") return;

    const focusableElements = Array.from(
      mobileSidebar.current?.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ) ?? [],
    );
    const firstElement = focusableElements[0];
    const lastElement = focusableElements.at(-1);

    if (!firstElement || !lastElement) {
      event.preventDefault();
      mobileSidebar.current?.focus();
      return;
    }
    if (event.shiftKey && document.activeElement === firstElement) {
      event.preventDefault();
      lastElement.focus();
    } else if (!event.shiftKey && document.activeElement === lastElement) {
      event.preventDefault();
      firstElement.focus();
    }
  }

  const isSidebarExpanded = isMobileSidebarOpen || !isSidebarCollapsed || isSidebarHovered;
  const sidebarToggleLabel = isMobileSidebarOpen
    ? "Close navigation"
    : isSidebarCollapsed
      ? "Pin navigation open"
      : "Collapse navigation";

  return (
    <>
      {!isMobileSidebarOpen ? (
        <button
          aria-controls="portal-mobile-navigation"
          aria-expanded={false}
          aria-label="Open navigation"
          className="parcelis-mobile-nav-trigger fixed z-20 flex items-center justify-center rounded-md bg-white p-1 shadow-sm ring-1 ring-parcelis-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-parcelis-green focus-visible:ring-offset-2 dark:bg-parcelis-slate lg:hidden"
          onClick={() => setIsMobileSidebarOpen(true)}
          ref={mobileNavigationButton}
          type="button"
        >
          <Lettermark />
        </button>
      ) : null}
      {isMobileSidebarOpen ? (
        <button
          aria-controls="portal-mobile-navigation"
          aria-expanded={true}
          aria-label="Close navigation"
          className="fixed inset-0 z-20 bg-parcelis-charcoal/40 lg:hidden"
          onClick={closeMobileSidebar}
          type="button"
        />
      ) : null}
      <aside
        aria-label="Tenant portal navigation"
        className={`fixed inset-y-0 left-0 z-30 flex overflow-hidden border-r border-parcelis-border bg-white transition-[width,padding] duration-200 max-lg:overflow-y-auto max-lg:overscroll-contain max-lg:ease-in-out ${
          isMobileSidebarOpen
            ? "max-lg:w-64 max-lg:flex-col max-lg:px-4"
            : "max-lg:invisible max-lg:w-0 max-lg:flex-col max-lg:border-r-0 max-lg:px-0"
        } lg:flex lg:flex-col ${isSidebarExpanded ? "w-64 px-4" : "w-16 px-1"}`}
        id="portal-mobile-navigation"
        onKeyDown={trapMobileSidebarFocus}
        onMouseEnter={() => {
          if (isSidebarCollapsed) setIsSidebarHovered(true);
        }}
        onMouseLeave={() => setIsSidebarHovered(false)}
        ref={mobileSidebar}
        tabIndex={-1}
      >
        <div
          className={`flex min-h-16 items-center gap-2 ${
            isSidebarExpanded ? "justify-between" : "flex-col justify-center"
          }`}
        >
          {!isSidebarExpanded ? (
            <button
              aria-label="Expand navigation"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-parcelis-green focus-visible:ring-offset-2"
              onClick={toggleSidebar}
              type="button"
            >
              <Lettermark />
            </button>
          ) : (
            <Link aria-label="Parcelis tenant portal" className="min-w-0" href="/portal" onClick={closeMobileSidebar}>
              <Fullmark
                darkClassName="hidden h-10 w-auto max-w-full object-contain dark:block"
                lightClassName="h-10 w-auto max-w-full object-contain dark:hidden"
                priority
              />
            </Link>
          )}
          {isSidebarExpanded ? (
            <button
              aria-label={sidebarToggleLabel}
              aria-controls={isMobileSidebarOpen ? "portal-mobile-navigation" : undefined}
              aria-expanded={isMobileSidebarOpen ? true : undefined}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-parcelis-border text-parcelis-gray hover:bg-parcelis-porcelain"
              data-mobile-nav-close={isMobileSidebarOpen ? "" : undefined}
              onClick={isMobileSidebarOpen ? closeMobileSidebar : toggleSidebar}
              type="button"
            >
              {isMobileSidebarOpen || !isSidebarCollapsed ? (
                <ArrowLeftToLine className="h-4 w-4" />
              ) : (
                <ArrowRightToLine className="h-4 w-4" />
              )}
            </button>
          ) : null}
        </div>

        <nav className="mt-6 flex-1 space-y-1 text-sm font-medium text-parcelis-gray max-lg:flex-none">
          {navItems.map((item) => {
            const Icon = item.icon;
            const isActive = item.key === active;
            return (
              <Link
                aria-current={isActive ? "page" : undefined}
                aria-label={item.label}
                className={`flex h-10 items-center gap-3 rounded-md px-3 ${
                  isActive ? "bg-parcelis-charcoal text-white" : "hover:bg-parcelis-porcelain"
                } ${!isSidebarExpanded ? "justify-center" : ""}`}
                href={item.href}
                key={item.key}
                onClick={closeMobileSidebar}
                title={!isSidebarExpanded ? item.label : undefined}
              >
                <Icon className="h-4 w-4 shrink-0" />
                {!isSidebarExpanded ? null : <span className="min-w-0 truncate whitespace-nowrap">{item.label}</span>}
              </Link>
            );
          })}
        </nav>

        <div
          className={`mb-4 rounded-md border border-parcelis-border p-2 ${
            isSidebarExpanded ? "" : "flex justify-center"
          }`}
        >
          {isSidebarExpanded ? (
            <>
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-parcelis-gray">Theme</p>
              <ThemeSelector />
            </>
          ) : (
            <ThemeSelector compact />
          )}
        </div>
      </aside>
    </>
  );
}
