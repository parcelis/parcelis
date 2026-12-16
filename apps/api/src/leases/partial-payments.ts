import { TRPCError } from "@trpc/server";

export function resolveLeasePartialPayments(organizationAllows: boolean, current: boolean, requested?: boolean) {
  if (requested === true && !current && !organizationAllows) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Enable partial payments in Settings → Leasing → General before allowing them on this lease.",
    });
  }

  return requested ?? current;
}
