import { Prisma } from "@parcelis/db";
import { TRPCError } from "@trpc/server";

export async function lockOrganizationPartialPaymentPolicy(tx: Prisma.TransactionClient, organizationId: number) {
  try {
    // Hold the policy row until the billing transaction ends so a settings save must wait for it.
    const [organization] = await tx.$queryRaw<{ allowPartialPayments: boolean }[]>`
      SELECT "allowPartialPayments" FROM "Organization" WHERE "id" = ${organizationId} FOR SHARE
    `;
    return organization?.allowPartialPayments === true;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2010") {
      const adapterError = error.meta?.driverAdapterError as { cause?: { originalCode?: string } } | undefined;
      const code = adapterError?.cause?.originalCode;
      if (code === "40001" || code === "40P01") {
        throw new TRPCError({
          code: "CONFLICT",
          message: "The request conflicted with another change. Please try again.",
          cause: error,
        });
      }
    }
    throw error;
  }
}

export function resolveLeasePartialPayments(organizationAllows: boolean, current: boolean, requested?: boolean) {
  if (requested === true && !current && !organizationAllows) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Enable partial payments in Settings → Leasing → General before allowing them on this lease.",
    });
  }

  return requested ?? current;
}

export async function markInvoiceReceiptReconciliation(
  tx: Prisma.TransactionClient,
  organizationId: number,
  ...invoiceIds: number[]
) {
  const invoices = invoiceIds.map((id) => `${organizationId}:${id}`).join(",");
  await tx.$queryRaw`SELECT set_config('parcelis.reconciled_invoice', ${invoices}, true)`;
}
