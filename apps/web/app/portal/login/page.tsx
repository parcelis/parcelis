"use client";

import { authenticationUnavailableMessage } from "@parcelis/schemas";
import { Button, Input, Label } from "@parcelis/ui";
import { signIn } from "next-auth/react";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import { Fullmark } from "@/components/brand/fullmark";
import { getPortalLoginDestination } from "@/lib/portal-login";

export default function PortalLoginPage() {
  const [error, setError] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    setIsSubmitting(true);
    setError("");

    try {
      const destination = getPortalLoginDestination(new URLSearchParams(window.location.search).get("next"));
      const providers = await fetch("/api/auth/providers", { cache: "no-store" });
      if (!providers.ok) throw new Error(authenticationUnavailableMessage);
      const result = await signIn("tenant-credentials", {
        email: formData.get("email"),
        password: formData.get("password"),
        callbackUrl: destination,
        redirect: false,
      });
      if (result?.ok && !result.error) {
        window.location.replace(destination);
        return;
      }
      setError(result?.error ?? authenticationUnavailableMessage);
    } catch {
      setError(authenticationUnavailableMessage);
    }
    setIsSubmitting(false);
  }

  return (
    <main className="flex min-h-[100svh] items-center justify-center px-4 py-8">
      <div className="w-full max-w-sm rounded-lg border border-parcelis-border bg-white p-6 dark:bg-parcelis-slate sm:p-8">
        <Fullmark lightClassName="mb-6 h-auto w-36 dark:hidden" darkClassName="mb-6 hidden h-auto w-36 dark:block" />
        <h1 className="text-xl font-semibold text-parcelis-charcoal">Sign in to the tenant portal</h1>
        <form className="mt-6 flex flex-col gap-4" onSubmit={submit}>
          <div className="flex flex-col gap-2">
            <Label htmlFor="email">Email</Label>
            <Input id="email" name="email" type="email" autoComplete="username" required />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="password">Password</Label>
            <Input id="password" name="password" type="password" autoComplete="current-password" required />
          </div>
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
          <Button type="submit" className="mt-2 w-full" disabled={isSubmitting}>
            {isSubmitting ? "Signing in…" : "Sign in"}
          </Button>
        </form>
        <Link className="mt-6 block text-center text-sm font-semibold text-parcelis-green-hover" href="/login">
          Back to account selection
        </Link>
      </div>
    </main>
  );
}
