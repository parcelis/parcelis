import { Button } from "@parcelis/ui";
import Link from "next/link";
import { Fullmark } from "@/components/brand/fullmark";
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
    <main className="flex min-h-[100svh] items-center justify-center px-4 py-8">
      <div className="w-full max-w-sm rounded-lg border border-parcelis-border bg-white p-6 dark:bg-parcelis-slate sm:p-8">
        <Fullmark lightClassName="mb-6 h-auto w-36 dark:hidden" darkClassName="mb-6 hidden h-auto w-36 dark:block" />
        <h1 className="text-xl font-semibold">Sign in to Parcelis</h1>
        <div className="mt-6 flex flex-col gap-3">
          <Button asChild variant="secondary">
            <Link href="/login?account=staff">Staff sign-in</Link>
          </Button>
          <Button asChild variant="secondary">
            <Link href="/portal/login">Tenant sign-in</Link>
          </Button>
        </div>
      </div>
    </main>
  );
}
