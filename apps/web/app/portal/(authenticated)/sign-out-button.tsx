"use client";

import { Button } from "@parcelis/ui";
import { signOut } from "next-auth/react";
import { useState } from "react";

export function PortalSignOutButton() {
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [failed, setFailed] = useState(false);

  async function endSession() {
    setIsSubmitting(true);
    setFailed(false);
    try {
      const result = await signOut({ callbackUrl: "/portal/login", redirect: false });
      if (!result?.url || new URL(result.url, window.location.origin).pathname !== "/portal/login") {
        throw new Error("Sign out failed.");
      }
      window.location.replace("/portal/login");
    } catch {
      setFailed(true);
      setIsSubmitting(false);
    }
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <Button type="button" variant="secondary" className="min-w-40" disabled={isSubmitting} onClick={endSession}>
        {isSubmitting ? "Signing out…" : "Sign out"}
      </Button>
      {failed ? (
        <p role="alert" className="text-sm text-destructive">
          Could not sign out. Try again.
        </p>
      ) : null}
    </div>
  );
}
