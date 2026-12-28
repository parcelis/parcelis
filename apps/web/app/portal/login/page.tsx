"use client";

import { authenticationUnavailableMessage } from "@parcelis/schemas";
import { Button, Input } from "@parcelis/ui";
import { Mail } from "lucide-react";
import { signIn } from "next-auth/react";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import { PortalAuthCard } from "@/components/portal/portal-auth-card";
import { PortalPasswordField } from "@/components/portal/portal-password-field";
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
    <PortalAuthCard title="Welcome back" description="Sign in to your tenant portal">
      <form onSubmit={submit}>
        <label htmlFor="email" className="mb-2 block text-sm font-semibold">
          Email address
        </label>
        <div className="relative">
          <Mail
            aria-hidden="true"
            className="pointer-events-none absolute left-3.5 top-1/2 z-10 h-4 w-4 -translate-y-1/2 text-parcelis-gray"
          />
          <Input
            className="h-12 pl-11 text-[.94rem]"
            id="email"
            name="email"
            type="email"
            placeholder="you@example.com"
            autoComplete="username"
            required
          />
        </div>
        <PortalPasswordField className="mt-6" />
        {error ? (
          <p role="alert" className="mt-4 text-sm text-red-700 dark:text-red-300">
            {error}
          </p>
        ) : null}
        <Button type="submit" className="mt-6 w-full text-white" size="lg" disabled={isSubmitting}>
          {isSubmitting ? "Signing in…" : "Sign in"}
        </Button>
      </form>
      <Link className="mt-6 block text-center text-sm font-semibold text-parcelis-green-hover" href="/login">
        Back to account selection
      </Link>
    </PortalAuthCard>
  );
}
