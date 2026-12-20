"use client";

import * as React from "react";
import { ChevronRight, type LucideIcon } from "lucide-react";
import { Card, CardContent } from "@parcelis/ui";

type NavigationRailProps = {
  children: React.ReactNode;
  icon?: LucideIcon;
  title: string;
  variant?: "default" | "inset";
};

export function NavigationRail({ children, icon: Icon, title, variant = "default" }: NavigationRailProps) {
  const isInset = variant === "inset";
  return (
    <aside aria-label={title} className="w-full shrink-0 lg:w-60">
      <Card
        className={`lg:sticky ${isInset ? "rounded-xl border-parcelis-border bg-parcelis-charcoal shadow-none not-dark:bg-parcelis-porcelain lg:top-22 dark:border-white/10 dark:bg-parcelis-slate dark:text-white" : "lg:top-6 dark:bg-parcelis-slate"}`}
      >
        <CardContent className="p-3">
          <p
            className={`flex items-center gap-3 font-semibold ${isInset ? "mb-3 border-b border-white/15 px-1 pt-1 pb-3 text-base not-dark:rounded-lg not-dark:border-parcelis-green/20 not-dark:bg-parcelis-green/8 not-dark:px-2 not-dark:py-2 not-dark:text-parcelis-charcoal" : "px-3 py-2 text-xs uppercase tracking-wide text-parcelis-gray"}`}
          >
            {Icon ? (
              <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-parcelis-green/20 text-parcelis-green not-dark:text-parcelis-green-hover">
                <Icon aria-hidden="true" className="size-5" />
              </span>
            ) : null}
            {title}
          </p>
          {children}
        </CardContent>
      </Card>
    </aside>
  );
}

type NavigationRailGroupProps = {
  children: React.ReactNode;
  defaultOpen?: boolean;
  icon?: LucideIcon;
  label: string;
};

export function NavigationRailGroup({ children, defaultOpen = true, icon: Icon, label }: NavigationRailGroupProps) {
  const [isOpen, setIsOpen] = React.useState(defaultOpen);

  return (
    <div>
      <div className="flex items-center gap-1 rounded-md hover:bg-parcelis-porcelain">
        <button
          aria-expanded={isOpen}
          aria-label={`Toggle ${label}`}
          className="grid h-8 w-8 place-items-center text-parcelis-gray"
          onClick={() => setIsOpen((current) => !current)}
          type="button"
        >
          <ChevronRight className={`h-4 w-4 transition-transform ${isOpen ? "rotate-90" : ""}`} />
        </button>
        <div className="flex min-w-0 flex-1 items-center gap-2 py-2 pr-2 text-sm font-semibold text-parcelis-charcoal">
          {Icon ? <Icon className="h-4 w-4 shrink-0" /> : null}
          {label}
        </div>
      </div>
      {isOpen ? <div className="ml-3 border-l border-parcelis-border pl-2">{children}</div> : null}
    </div>
  );
}
