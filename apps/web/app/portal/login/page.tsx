"use client";

import { authenticationUnavailableMessage } from "@parcelis/schemas";
import { Button, Input } from "@parcelis/ui";
import { Mail } from "lucide-react";
import { signIn } from "next-auth/react";
import { useState, type FormEvent } from "react";
import { PortalAuthCard } from "@/components/portal/portal-auth-card";
import { PortalPasswordField } from "@/components/portal/portal-password-field";

export default function PortalLoginPage() {
  const [error, setError] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    setIsSubmitting(true);
    setError("");

    try {
      const providers = await fetch("/api/auth/providers", { cache: "no-store" });
      if (!providers.ok) throw new Error(authenticationUnavailableMessage);
      const result = await signIn("tenant-credentials", {
        email: formData.get("email"),
        password: formData.get("password"),
        callbackUrl: "/portal",
        redirect: false,
      });
      if (result?.ok && !result.error) {
        window.location.replace("/portal");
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
    </PortalAuthCard>
  );
}
