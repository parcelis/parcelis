"use client";

import {
  authenticationUnavailableMessage,
  resetPasswordInputSchema,
  tenantPortalInvitationInputSchema,
} from "@parcelis/schemas";
import { Button, Input, Label } from "@parcelis/ui";
import { signIn } from "next-auth/react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { apiClient } from "@/components/api-client";
import { PortalAuthCard } from "@/components/portal/portal-auth-card";
import { PortalPasswordField } from "@/components/portal/portal-password-field";

type InvitationDetails = Awaited<ReturnType<typeof apiClient.tenantPortal.invitationDetails.mutate>>;

export default function PortalInvitationPage() {
  const [invitation, setInvitation] = useState<{
    token: string;
    details: InvitationDetails;
    generation: number;
  } | null>(null);
  const [error, setError] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [activated, setActivated] = useState(false);
  const invitationGeneration = useRef(0);

  useEffect(() => {
    async function loadInvitation() {
      const generation = ++invitationGeneration.current;
      setInvitation(null);
      setError("");
      setIsSubmitting(false);
      setActivated(false);
      const parsed = tenantPortalInvitationInputSchema.safeParse({
        token: new URLSearchParams(window.location.hash.slice(1)).get("token"),
      });
      if (!parsed.success) {
        setError("This invitation link is invalid.");
        return;
      }
      const { token } = parsed.data;
      try {
        const details = await apiClient.tenantPortal.invitationDetails.mutate({ token });
        if (generation === invitationGeneration.current) setInvitation({ token, details, generation });
      } catch (cause) {
        if (generation === invitationGeneration.current) {
          setError(cause instanceof Error ? cause.message : "Could not load your invitation.");
        }
      }
    }

    function readInvitation() {
      void loadInvitation();
    }

    readInvitation();
    window.addEventListener("hashchange", readInvitation);
    return () => {
      invitationGeneration.current += 1;
      window.removeEventListener("hashchange", readInvitation);
    };
  }, []);

  async function accept(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!invitation) return;

    const { token, details, generation } = invitation;
    const isCurrentInvitation = () =>
      generation === invitationGeneration.current &&
      new URLSearchParams(window.location.hash.slice(1)).get("token") === token;
    if (!isCurrentInvitation()) return;

    const form = new FormData(event.currentTarget);
    const password = String(form.get("password") ?? "");
    setError("");
    setIsSubmitting(true);

    try {
      if (details.needsPassword) {
        const activation = resetPasswordInputSchema.safeParse({
          token,
          password,
          reenterPassword: form.get("reenterPassword"),
        });
        if (!activation.success) throw new Error(activation.error.issues[0]?.message ?? "Choose a valid password.");
        await apiClient.tenantPortal.acceptInvitation.mutate({ token, password: activation.data.password });
        if (!isCurrentInvitation()) return;
        window.history.replaceState(null, "", window.location.pathname);
        setActivated(true);
      } else {
        if (!details.signedIn) {
          const providers = await fetch("/api/auth/providers", { cache: "no-store" });
          if (!isCurrentInvitation()) return;
          if (!providers.ok) throw new Error(authenticationUnavailableMessage);
          const result = await signIn("tenant-credentials", { email: details.email, password, redirect: false });
          if (!isCurrentInvitation()) return;
          if (!result?.ok || result.error) throw new Error(result?.error ?? authenticationUnavailableMessage);
        }
        await apiClient.tenantPortal.acceptInvitation.mutate({ token });
        if (!isCurrentInvitation()) return;
        window.location.replace("/portal");
      }
    } catch (cause) {
      if (isCurrentInvitation()) {
        setError(cause instanceof Error ? cause.message : "Could not accept your invitation.");
      }
    } finally {
      if (generation === invitationGeneration.current) setIsSubmitting(false);
    }
  }

  const details = invitation?.details;
  return (
    <PortalAuthCard title="Tenant portal invitation">
      {activated ? (
        <>
          <p role="status">Your tenant portal account is active.</p>
          <Button asChild className="w-full text-white" size="lg">
            <a href="/portal/login">Sign in to the tenant portal</a>
          </Button>
        </>
      ) : details ? (
        <>
          <p className="text-sm text-parcelis-gray">
            {details.organizationName} invited {details.email} to access their tenant profile.
          </p>
          <form className="flex flex-col gap-4" onSubmit={accept}>
            {!details.signedIn ? <PortalPasswordField isNewPassword={details.needsPassword} /> : null}
            {details.needsPassword ? (
              <div className="flex flex-col gap-2">
                <Label htmlFor="reenterPassword" className="font-semibold">
                  Confirm password
                </Label>
                <Input
                  className="h-12 text-[.94rem]"
                  id="reenterPassword"
                  name="reenterPassword"
                  type="password"
                  autoComplete="new-password"
                  placeholder="Re-enter your new password"
                  required
                />
              </div>
            ) : null}
            <Button type="submit" className="mt-2 w-full text-white" size="lg" disabled={isSubmitting}>
              {isSubmitting ? "Accepting…" : details.needsPassword ? "Activate account" : "Accept invitation"}
            </Button>
          </form>
        </>
      ) : !error ? (
        <p role="status">Checking your invitation…</p>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </PortalAuthCard>
  );
}
