import { AppFooter } from "@/components/app-footer";
import { PortalSidebar } from "@/components/portal/portal-sidebar";
import { ShortcutProvider } from "@/components/shortcut-provider";
import { TrpcProvider } from "@/components/trpc-provider";

export default function PortalLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <ShortcutProvider>
      <TrpcProvider>
        <div className="flex min-h-[100svh] flex-col">
          <PortalSidebar />
          {children}
          <AppFooter />
        </div>
      </TrpcProvider>
    </ShortcutProvider>
  );
}
