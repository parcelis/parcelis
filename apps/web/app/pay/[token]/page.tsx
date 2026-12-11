import type { Metadata } from "next";
import { TenantPayPalInvoice } from "../../../components/paypal-checkout";

export const metadata: Metadata = { title: "Invoice payment | Parcelis", robots: { index: false, follow: false } };

export default async function PayInvoicePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <TenantPayPalInvoice token={token} />;
}
