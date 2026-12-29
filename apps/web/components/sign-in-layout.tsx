import type { ReactNode } from "react";
import { Layers3, LockOpen, UsersRound, type LucideIcon } from "lucide-react";
import { Fullmark } from "./brand/fullmark";
import { ThemeSelector } from "./theme-selector";

const staffBenefits = [
  { icon: LockOpen, title: "Open Source", description: "Built transparently. Owned by the community." },
  {
    icon: Layers3,
    title: "All-in-One Platform",
    description: "Manage properties, tenants, leases, payments, and more in one place.",
  },
  {
    icon: UsersRound,
    title: "Built for Everyone",
    description: "Whether you manage one unit or hundreds, Parcelis scales with you.",
  },
];

export function SignInLayout({
  benefits = staffBenefits,
  children,
  heading,
  description = "Parcelis is the modern, open-source platform for property management.",
}: {
  benefits?: readonly { icon: LucideIcon; title: string; description: string }[];
  children: ReactNode;
  heading?: ReactNode;
  description?: string;
}) {
  return (
    <main className="relative min-h-[100dvh] overflow-hidden bg-parcelis-porcelain text-parcelis-charcoal dark:bg-[#071b2f] dark:text-white">
      <div className="absolute inset-0 bg-[url('/brand/parcelis-light-background.svg')] bg-cover bg-center dark:bg-[url('/brand/parcelis-dark-background.svg')]" />
      <div className="absolute inset-0 bg-gradient-to-r from-white/80 via-white/55 to-white/30 dark:from-[#041220]/80 dark:via-[#041220]/55 dark:to-[#041220]/30" />
      <div className="relative mx-auto flex min-h-[100dvh] w-full max-w-[100rem] flex-col px-6 py-4 sm:px-10 lg:px-12">
        <header className="flex shrink-0 items-center justify-end lg:justify-between">
          <Fullmark
            darkClassName="hidden h-auto w-56 lg:dark:block"
            lightClassName="hidden h-auto w-56 lg:block dark:hidden"
          />
          <ThemeSelector />
        </header>

        <div className="flex flex-1 items-center justify-between gap-8 lg:gap-[7vw]">
          <section className="hidden max-w-xl flex-1 pb-12 lg:block" aria-labelledby="login-page-title">
            <h1
              id="login-page-title"
              className="m-0 text-[clamp(2.4rem,4.2vw,3.7rem)] font-bold leading-[1.04] tracking-[-0.055em]"
            >
              {heading ?? (
                <>
                  Open-source{" "}
                  <span className="block whitespace-nowrap text-[clamp(2.4rem,4.2vw,3.7rem)] text-parcelis-green">
                    property management.
                  </span>
                </>
              )}
            </h1>
            <p className="mt-6 max-w-lg text-lg leading-relaxed text-parcelis-charcoal/90 dark:text-white/95">
              {description}
            </p>
            <ul className="mt-14 flex list-none flex-col gap-6 p-0">
              {benefits.map(({ icon: Icon, title, description }) => (
                <li key={title} className="flex items-start gap-4">
                  <Icon aria-hidden="true" className="h-8 w-8 shrink-0 stroke-parcelis-green stroke-[1.6]" />
                  <div>
                    <h2 className="m-0 text-base font-semibold">{title}</h2>
                    <p className="mt-1 text-sm leading-relaxed text-parcelis-gray dark:text-white/80">{description}</p>
                  </div>
                </li>
              ))}
            </ul>
          </section>

          {children}
        </div>
        <footer className="mt-4 w-full max-w-[33rem] self-end text-center text-xs text-parcelis-gray dark:text-white/70">
          © 2026 <span className="text-parcelis-green">Parcelis.</span> Open source. Open future.
        </footer>
      </div>
    </main>
  );
}

export function SignInCard({ titleId, children }: { titleId: string; children: ReactNode }) {
  return (
    <section
      className="w-full max-w-[33rem] flex-[0_1_33rem] rounded-xl border border-white/55 bg-white/[.98] p-6 text-parcelis-charcoal shadow-2xl dark:border-parcelis-border dark:bg-parcelis-slate dark:text-parcelis-porcelain"
      aria-labelledby={titleId}
    >
      <Fullmark
        darkClassName="mx-auto mb-6 hidden h-auto w-full max-w-[12rem] dark:block"
        lightClassName="mx-auto mb-6 h-auto w-full max-w-[12rem] dark:hidden"
      />
      {children}
    </section>
  );
}
