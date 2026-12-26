import { getFeatureFlags } from "@parcelis/schemas";
import { notFound } from "next/navigation";

export const dynamic = "force-dynamic";

export default function PortalLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  if (!getFeatureFlags(process.env).portal) notFound();

  return children;
}
