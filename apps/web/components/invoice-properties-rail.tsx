"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { Building2, ChevronRight, DoorOpen, FileText, ListTree, Search, X } from "lucide-react";
import { formatInvoiceNumber } from "@parcelis/schemas";
import { Button, Input } from "@parcelis/ui";
import { getInvoiceLink, getPropertyLink } from "../lib/entity-links";
import { NavigationRail } from "./navigation-rail";

type InvoiceRow = {
  id: number;
  invoiceNumber: number;
  property: { id: number; name: string };
  lease: { unitLabel: string };
};

type InvoicePropertiesRailProps = {
  invoiceId: number;
  invoices: InvoiceRow[];
  loading: boolean;
  onRetry?: () => void;
  getInvoiceHref?: (invoiceId: number) => string;
  propertyLinks?: boolean;
};

export function InvoicePropertiesRail({
  invoiceId,
  invoices,
  loading,
  onRetry,
  getInvoiceHref = getInvoiceLink,
  propertyLinks = true,
}: InvoicePropertiesRailProps) {
  const [search, setSearch] = useState("");
  const [collapsedPropertyIds, setCollapsedPropertyIds] = useState<Set<number>>(new Set());
  const searchInput = useRef<HTMLInputElement>(null);
  const query = search.trim().toLowerCase();
  const isSearching = query.length > 0;
  const invoiceQuery = query.replace(/^inv[-\s]*(?=\d)/, "");

  const properties = new Map<number, { name: string; units: Map<string, InvoiceRow[]> }>();
  for (const invoice of invoices) {
    const { id, name } = invoice.property;
    const { unitLabel } = invoice.lease;
    if (
      isSearching &&
      !name.toLowerCase().includes(query) &&
      !`unit ${unitLabel.toLowerCase()}`.includes(query) &&
      !formatInvoiceNumber(invoice.invoiceNumber).toLowerCase().includes(invoiceQuery)
    ) {
      continue;
    }

    const property = properties.get(id) ?? { name, units: new Map<string, InvoiceRow[]>() };
    const unitInvoices = property.units.get(unitLabel) ?? [];
    unitInvoices.push(invoice);
    property.units.set(unitLabel, unitInvoices);
    properties.set(id, property);
  }

  function toggleProperty(propertyId: number) {
    setCollapsedPropertyIds((current) => {
      const next = new Set(current);
      if (next.has(propertyId)) next.delete(propertyId);
      else next.add(propertyId);
      return next;
    });
  }

  return (
    <NavigationRail icon={ListTree} title="Properties" variant="inset">
      <div className="relative mb-3">
        <Search
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 not-dark:text-parcelis-gray dark:text-white/70"
        />
        <Input
          aria-label="Search properties, units, or invoices"
          className="h-9 pr-8 pl-8 text-xs dark:border-white/20 dark:placeholder:text-white/60 dark:focus:border-parcelis-green [&::-webkit-search-cancel-button]:hidden"
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Property, unit, or invoice"
          ref={searchInput}
          type="search"
          value={search}
        />
        {search ? (
          <Button
            aria-label="Clear invoice search"
            className="absolute top-1/2 right-1 size-7 -translate-y-1/2 px-0 focus-visible:outline-parcelis-green dark:hover:bg-white/10"
            onClick={() => {
              setSearch("");
              searchInput.current?.focus();
            }}
            size="sm"
            type="button"
            variant="ghost"
          >
            <X aria-hidden="true" className="size-3.5" />
          </Button>
        ) : null}
      </div>
      {loading || onRetry || properties.size === 0 ? (
        <div className="space-y-2 px-2 py-1 text-xs not-dark:text-parcelis-gray dark:text-white/75">
          <p role="status">
            {loading
              ? "Loading invoices…"
              : onRetry
                ? "Unable to load invoices."
                : isSearching
                  ? "No matching invoices."
                  : "No invoices to show."}
          </p>
          {onRetry ? (
            <Button onClick={onRetry} type="button" variant="secondary">
              Retry
            </Button>
          ) : null}
        </div>
      ) : (
        <div className="space-y-3">
          {Array.from(properties, ([propertyId, property]) => {
            const isExpanded = isSearching || !collapsedPropertyIds.has(propertyId);
            return (
              <div aria-label={property.name} key={propertyId} role="group">
                <div className="flex items-center gap-1 rounded-lg px-1 not-dark:bg-white not-dark:inset-ring not-dark:inset-ring-parcelis-border dark:bg-white/5">
                  {propertyLinks ? (
                    <Link
                      className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-2.5 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-parcelis-green not-dark:text-parcelis-charcoal not-dark:hover:bg-parcelis-green/10 dark:text-white dark:hover:bg-white/10"
                      href={getPropertyLink(propertyId)}
                    >
                      <Building2
                        aria-hidden="true"
                        className="size-4 shrink-0 text-parcelis-green not-dark:text-parcelis-green-hover"
                      />
                      <span className="min-w-0 wrap-break-word">{property.name}</span>
                    </Link>
                  ) : (
                    <span className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-2.5 text-sm font-semibold not-dark:text-parcelis-charcoal dark:text-white">
                      <Building2
                        aria-hidden="true"
                        className="size-4 shrink-0 text-parcelis-green not-dark:text-parcelis-green-hover"
                      />
                      <span className="min-w-0 wrap-break-word">{property.name}</span>
                    </span>
                  )}
                  {isSearching ? null : (
                    <button
                      aria-expanded={isExpanded}
                      aria-label={`Toggle ${property.name} invoices`}
                      className="flex size-8 shrink-0 items-center justify-center rounded-md focus-visible:outline-2 focus-visible:outline-parcelis-green not-dark:text-parcelis-gray not-dark:hover:bg-parcelis-green/10 not-dark:hover:text-parcelis-charcoal dark:text-white/75 dark:hover:bg-white/10 dark:hover:text-white"
                      onClick={() => toggleProperty(propertyId)}
                      type="button"
                    >
                      <ChevronRight
                        aria-hidden="true"
                        className={`size-4 motion-safe:transition-transform ${isExpanded ? "rotate-90" : ""}`}
                      />
                    </button>
                  )}
                </div>
                {isExpanded ? (
                  <div className="mt-2 ml-5 space-y-3 border-l border-parcelis-border pl-2 dark:border-white/20">
                    {Array.from(property.units, ([unitLabel, unitInvoices]) => (
                      <div aria-label={`Unit ${unitLabel}`} key={unitLabel} role="group">
                        <p className="flex items-center gap-2 px-2 py-1.5 text-sm font-semibold not-dark:text-parcelis-charcoal dark:text-white">
                          <DoorOpen
                            aria-hidden="true"
                            className="size-3.5 shrink-0 text-parcelis-green not-dark:text-parcelis-green-hover"
                          />
                          <span className="min-w-0 wrap-break-word">Unit {unitLabel}</span>
                        </p>
                        <div className="mt-1 ml-3 space-y-1 border-l border-parcelis-border pl-2 dark:border-white/20">
                          {unitInvoices.map((invoice) => (
                            <Link
                              aria-current={invoice.id === invoiceId ? "page" : undefined}
                              className="flex items-center gap-2 rounded-md px-2 py-2 text-xs font-medium tabular-nums focus-visible:outline-2 focus-visible:outline-parcelis-green aria-[current=page]:font-bold not-dark:text-parcelis-gray not-dark:hover:bg-parcelis-green/10 not-dark:aria-[current=page]:bg-parcelis-green/20 not-dark:aria-[current=page]:text-parcelis-charcoal not-dark:aria-[current=page]:shadow-[inset_3px_0_0_var(--parcelis-green)] not-dark:aria-[current=page]:hover:bg-parcelis-green/25 dark:text-white/80 dark:hover:bg-white/10 dark:hover:text-white dark:aria-[current=page]:bg-parcelis-green dark:aria-[current=page]:text-parcelis-charcoal dark:aria-[current=page]:hover:bg-parcelis-green"
                              href={getInvoiceHref(invoice.id)}
                              key={invoice.id}
                            >
                              <FileText aria-hidden="true" className="size-3.5 shrink-0 opacity-75" />
                              {formatInvoiceNumber(invoice.invoiceNumber)}
                            </Link>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </NavigationRail>
  );
}
