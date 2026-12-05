"use client";

import { useQuery } from "@tanstack/react-query";
import { apiClient, queryKeys } from "@/components/api-client";
import { hasPermission } from "@/components/property-access";
import { LeaseWorkflowMenu } from "./lease-workflow-menu";
import type { LeaseRowProps } from "./types";

export function LeaseActionsMenu({ lease, draftKey }: LeaseRowProps) {
  const currentUser = useQuery({ queryKey: queryKeys.auth.me, queryFn: () => apiClient.auth.me.query() });
  const canViewInvoices = hasPermission(currentUser.data?.permissions, "invoices", "view");
  return (
    <LeaseWorkflowMenu
      lease={{ ...lease, hasInvoices: canViewInvoices ? lease.invoices.length > 0 : undefined }}
      draftKey={draftKey}
    />
  );
}
