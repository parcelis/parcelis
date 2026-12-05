"use client";

import { useMutation } from "@tanstack/react-query";
import { TRPCClientError } from "@trpc/client";
import { Button, Card, CardContent, CardHeader } from "@parcelis/ui";
import { useEffect, useState } from "react";
import { TrpcProvider } from "../../components/trpc-provider";
import { apiClient } from "../../components/api-client";

const emailChangeTokenPattern = /^[A-Za-z0-9_-]{43}$/;

function ConfirmEmailChange() {
  const [token, setToken] = useState<string | null>();
  const confirm = useMutation({
    mutationFn: (token: string) => apiClient.auth.confirmEmailChange.mutate({ token }),
  });

  const resetConfirmation = confirm.reset;
  useEffect(() => {
    function readToken() {
      if (!window.location.hash) {
        setToken((current) => current ?? null);
        return;
      }
      const value = new URLSearchParams(window.location.hash.slice(1)).get("token");
      setToken(value && emailChangeTokenPattern.test(value) ? value : null);
      resetConfirmation();
    }

    readToken();
    window.addEventListener("hashchange", readToken);
    return () => window.removeEventListener("hashchange", readToken);
  }, [resetConfirmation]);
  useEffect(() => {
    if (!confirm.data || !window.location.hash) return;
    window.history.replaceState(null, "", window.location.pathname);
  }, [confirm.data]);

  const needsSignIn = confirm.error instanceof TRPCClientError && confirm.error.data?.code === "UNAUTHORIZED";

  return (
    <main className="flex min-h-screen items-center justify-center px-4">
      <Card className="w-full max-w-md">
        <CardHeader>
          <h1 className="text-xl font-semibold">Confirm your sign-in email change</h1>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {confirm.data ? (
            <p role="status">Your sign-in email is now {confirm.data.email}.</p>
          ) : token ? (
            <>
              <p className="text-sm text-parcelis-gray">
                Confirm this change while signed in to the Parcelis account that requested it.
              </p>
              <Button disabled={confirm.isPending} onClick={() => confirm.mutate(token)} type="button">
                {confirm.isPending ? "Confirming…" : "Confirm email change"}
              </Button>
            </>
          ) : token === null ? (
            <p role="alert">This link is invalid. Request a new link from Profile.</p>
          ) : (
            <p role="status">Checking the verification link…</p>
          )}
          {confirm.error ? (
            <p className="text-sm font-medium text-red-700" role="alert">
              {needsSignIn
                ? "Sign in with your current address, then reopen the verification link from your email."
                : confirm.error.message}
            </p>
          ) : null}
          <Button asChild variant="secondary">
            <a href={needsSignIn ? "/login" : "/settings/profile"}>{needsSignIn ? "Sign in" : "Back to Profile"}</a>
          </Button>
        </CardContent>
      </Card>
    </main>
  );
}

export default function ConfirmEmailChangePage() {
  return (
    <TrpcProvider>
      <ConfirmEmailChange />
    </TrpcProvider>
  );
}
