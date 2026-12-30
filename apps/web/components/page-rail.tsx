import * as React from "react";

type PageRailProps = {
  children?: React.ReactNode;
  description: React.ReactNode;
  eyebrow: React.ReactNode;
  title: React.ReactNode;
};

export function PageRail({ children, description, eyebrow, title }: PageRailProps) {
  return (
    <section className="mb-6 flex flex-col gap-5 rounded-lg bg-parcelis-charcoal p-6 text-white md:flex-row md:flex-wrap md:items-end md:justify-between dark:ring-1 dark:ring-parcelis-border">
      <div className="min-w-0 md:flex-1 md:basis-64">
        <p className="text-sm font-semibold uppercase tracking-[0.18em] text-parcelis-green">{eyebrow}</p>
        <h1 className="mt-5 text-3xl font-bold md:text-5xl">{title}</h1>
        <p className="mt-3 max-w-2xl text-sm leading-6 text-white/75">{description}</p>
      </div>
      {children ? <div className="min-w-0 md:flex-1 md:basis-96">{children}</div> : null}
    </section>
  );
}
