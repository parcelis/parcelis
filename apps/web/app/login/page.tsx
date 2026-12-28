import { Button } from "@parcelis/ui";
import Link from "next/link";
import { SignInCard, SignInLayout } from "@/components/sign-in-layout";
import StaffLogin from "./staff-login";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { account, error, mode, next, reason } = await searchParams;
  if (
    account === "staff" ||
    typeof next === "string" ||
    typeof error === "string" ||
    mode === "reset" ||
    mode === "verify" ||
    reason === "session-ended"
  ) {
    return <StaffLogin />;
  }

  return (
    <SignInLayout>
      <SignInCard titleId="account-selection-title">
        <h2 id="account-selection-title" className="text-xl font-semibold">
          Sign in to Parcelis
        </h2>
        <div className="mt-6 flex flex-col gap-3">
          <Button asChild variant="secondary">
            <Link href="/login?account=staff">Staff sign-in</Link>
          </Button>
          <Button asChild variant="secondary">
            <Link href="/portal/login">Tenant sign-in</Link>
          </Button>
        </div>
      </SignInCard>
    </SignInLayout>
  );
}
