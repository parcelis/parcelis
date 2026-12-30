import { getFeatureFlags } from "@parcelis/schemas";
import { notFound } from "next/navigation";
import { AppFooter } from "../../components/app-footer";
import { PortalSidebar } from "../../components/portal/portal-sidebar";
import { ShortcutProvider } from "../../components/shortcut-provider";

export const dynamic = "force-dynamic";

export default function PortalLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  if (!getFeatureFlags(process.env).portal) notFound();

  return (
    <ShortcutProvider>
      <div className="flex min-h-[100svh] flex-col">
        <PortalSidebar />
        {children}
        <AppFooter />
      </div>
    </ShortcutProvider>
  );
}
