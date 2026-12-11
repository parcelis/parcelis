"use client";

import { Button, Label, cn } from "@parcelis/ui";
import type { ReactNode } from "react";

export type GatewaySettingsTab<T extends string = string> = {
  key: T;
  label: string;
};

export function GatewaySettingsTabs<T extends string>({
  id,
  tabs,
  activeTab,
  onChange,
}: {
  id: string;
  tabs: readonly GatewaySettingsTab<T>[];
  activeTab: T;
  onChange: (tab: T) => void;
}) {
  return (
    <div
      role="group"
      aria-label="Gateway settings sections"
      className="flex w-full items-center gap-2 border-b border-parcelis-border px-0 py-0 sm:justify-start"
    >
      {tabs.map((tab) => (
        <Button
          key={tab.key}
          id={`${id}-${tab.key}-button`}
          type="button"
          variant="ghost"
          aria-pressed={activeTab === tab.key}
          aria-controls={`${id}-${tab.key}`}
          className={cn(
            "rounded-none border-x-0 border-t-0 border-b-2 px-2 py-2 text-base hover:bg-transparent",
            activeTab === tab.key
              ? "border-parcelis-charcoal text-parcelis-charcoal"
              : "border-transparent text-parcelis-gray hover:text-parcelis-charcoal",
          )}
          onClick={() => onChange(tab.key)}
        >
          {tab.label}
        </Button>
      ))}
    </div>
  );
}

export function GatewaySettingsSection({
  title,
  description,
  controlId,
  children,
}: {
  title: string;
  description?: string;
  controlId?: string;
  children: ReactNode;
}) {
  return (
    <section className="grid grid-cols-1 gap-8 py-5 lg:grid-cols-3 lg:gap-10">
      <div className="flex flex-col space-y-1">
        {controlId ? (
          <Label htmlFor={controlId} className="font-semibold">
            {title}
          </Label>
        ) : (
          <h3 className="font-semibold text-parcelis-charcoal">{title}</h3>
        )}
        {description ? <p className="text-sm text-parcelis-gray">{description}</p> : null}
      </div>
      <div className="flex min-w-0 flex-col gap-4 lg:col-span-2">{children}</div>
    </section>
  );
}
