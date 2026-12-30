import { LoadingState } from "@/components/loading-state";

export default function PortalLoading() {
  return <LoadingState className="flex-1 lg:pl-[var(--parcelis-sidebar-width)]" label="Loading tenant portal…" />;
}
