"use client";

import * as React from "react";
import { InvoicesOverview } from "@/components/invoices-overview";
import { LoadingState } from "@/components/loading-state";

export default function PortalInvoicesPage() {
  return (
    <React.Suspense fallback={<LoadingState label="Loading invoices..." />}>
      <InvoicesOverview mode="portal" />
    </React.Suspense>
  );
}
