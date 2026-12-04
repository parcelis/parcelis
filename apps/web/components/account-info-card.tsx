"use client";

import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound, Mail } from "lucide-react";
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  Dialog,
  DialogContent,
  Input,
  Label,
  PasswordInput,
} from "@parcelis/ui";
import { apiClient, queryKeys } from "./api-client";

const emptyPasswordForm = { currentPassword: "", newPassword: "", reenterPassword: "" };

export function AccountInfoCard({ email }: { email: string }) {
  const queryClient = useQueryClient();
  const emailInputId = React.useId();
  const passwordInputId = React.useId();
  const emailDialogTitleId = React.useId();
  const passwordDialogTitleId = React.useId();
  const passwordMismatchId = React.useId();
  const [isEmailDialogOpen, setIsEmailDialogOpen] = React.useState(false);
  const [isPasswordDialogOpen, setIsPasswordDialogOpen] = React.useState(false);
  const [newEmail, setNewEmail] = React.useState("");
  const [emailCurrentPassword, setEmailCurrentPassword] = React.useState("");
  const [passwordForm, setPasswordForm] = React.useState(emptyPasswordForm);
  const pendingEmailChange = useQuery({
    queryKey: queryKeys.auth.pendingEmailChange,
    queryFn: () => apiClient.auth.pendingEmailChange.query(),
  });
  const [, setPendingEmailExpiryTick] = React.useState(0);
  const pendingEmailExpiredAtMs = React.useRef<number | null>(null);
  const pendingEmailExpiresAt = pendingEmailChange.data?.expiresAt;
  React.useEffect(() => {
    if (!pendingEmailExpiresAt) return;
    const expiresAtMs = new Date(pendingEmailExpiresAt).getTime();
    const remainingMs = expiresAtMs - Date.now();
    if (remainingMs <= 0) {
      if (pendingEmailExpiredAtMs.current === expiresAtMs) return;
      pendingEmailExpiredAtMs.current = expiresAtMs;
      setPendingEmailExpiryTick((tick) => tick + 1);
      return;
    }

    const timeout = window.setTimeout(() => {
      pendingEmailExpiredAtMs.current = expiresAtMs;
      setPendingEmailExpiryTick((tick) => tick + 1);
    }, remainingMs);
    return () => window.clearTimeout(timeout);
  }, [pendingEmailExpiresAt]);
  const cancelEmailChange = useMutation({
    mutationFn: () => {
      const revision = pendingEmailChange.data?.revision;
      if (!revision) throw new Error("No pending email change request found.");
      return apiClient.auth.cancelEmailChange.mutate({ revision });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.auth.pendingEmailChange });
    },
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.auth.pendingEmailChange });
    },
  });
  const changeEmailMutation = useMutation({
    mutationFn: () => apiClient.auth.changeEmail.mutate({ currentPassword: emailCurrentPassword, email: newEmail }),
    onSuccess: async (pending) => {
      await queryClient.cancelQueries({ queryKey: queryKeys.auth.pendingEmailChange });
      queryClient.setQueryData(queryKeys.auth.pendingEmailChange, pending);
      void queryClient.invalidateQueries({ queryKey: queryKeys.auth.pendingEmailChange });
      cancelEmailChange.reset();
      setIsEmailDialogOpen(false);
      setNewEmail("");
      setEmailCurrentPassword("");
    },
  });
  const changePasswordMutation = useMutation({
    mutationFn: () => apiClient.auth.changePassword.mutate(passwordForm),
    onSuccess: () => {
      setIsPasswordDialogOpen(false);
      setPasswordForm(emptyPasswordForm);
      void queryClient.invalidateQueries({ queryKey: queryKeys.auth.pendingEmailChange });
    },
  });
  const passwordsMatch = passwordForm.newPassword === passwordForm.reenterPassword;

  function closeEmailDialog() {
    if (changeEmailMutation.isPending) return;
    setIsEmailDialogOpen(false);
    setNewEmail("");
    setEmailCurrentPassword("");
    changeEmailMutation.reset();
  }

  function closePasswordDialog() {
    if (changePasswordMutation.isPending) return;
    setIsPasswordDialogOpen(false);
    setPasswordForm(emptyPasswordForm);
    changePasswordMutation.reset();
  }

  return (
    <>
      <Card className="mt-6">
        <CardHeader>
          <div className="flex items-center justify-between gap-4">
            <div>
              <h2 className="font-semibold text-parcelis-charcoal">Account info</h2>
              <p className="mt-1 text-sm text-parcelis-gray">Update your sign-in email or password.</p>
            </div>
            <KeyRound className="h-5 w-5 text-parcelis-green" />
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-5 md:flex-row">
          <div className="min-w-0 flex-1 space-y-2">
            <Label htmlFor={emailInputId}>Email</Label>
            <div className="flex">
              <Input className="min-w-0 rounded-r-none" id={emailInputId} readOnly value={email} />
              <Button
                className="min-w-40 shrink-0 rounded-l-none border-l-0"
                disabled={cancelEmailChange.isPending}
                onClick={() => {
                  setNewEmail(pendingEmailChange.data?.email ?? "");
                  setIsEmailDialogOpen(true);
                }}
                type="button"
                variant="secondary"
              >
                <Mail className="mr-2 h-4 w-4" />
                Change
              </Button>
            </div>
            {pendingEmailChange.isLoading ? (
              <p className="text-sm text-parcelis-gray" role="status">
                Checking for a pending email change…
              </p>
            ) : null}
            {pendingEmailChange.data ? (
              <div className="space-y-2 text-sm">
                <p className="break-words text-parcelis-gray" role="status">
                  {new Date(pendingEmailChange.data.expiresAt).getTime() <= Date.now()
                    ? "Verification link expired for "
                    : "Verification pending for "}
                  <strong>{pendingEmailChange.data.email}</strong>. Select Change to send a fresh link.
                </p>
                <Button
                  disabled={cancelEmailChange.isPending || changeEmailMutation.isPending}
                  onClick={() => cancelEmailChange.mutate()}
                  size="sm"
                  type="button"
                  variant="secondary"
                >
                  Cancel pending change
                </Button>
              </div>
            ) : null}
            {pendingEmailChange.error || cancelEmailChange.error ? (
              <p className="text-sm font-medium text-red-700" role="alert">
                {(pendingEmailChange.error ?? cancelEmailChange.error)?.message}
              </p>
            ) : null}
          </div>
          <div className="min-w-0 flex-1 space-y-2">
            <Label htmlFor={passwordInputId}>Password</Label>
            <div className="flex">
              <Input className="min-w-0 rounded-r-none" id={passwordInputId} readOnly value="••••••••••••" />
              <Button
                className="min-w-40 shrink-0 rounded-l-none border-l-0"
                onClick={() => setIsPasswordDialogOpen(true)}
                type="button"
                variant="secondary"
              >
                <KeyRound className="mr-2 h-4 w-4" />
                Change
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      <Dialog
        onOpenChange={(open) => (open ? setIsEmailDialogOpen(true) : closeEmailDialog())}
        open={isEmailDialogOpen}
      >
        <DialogContent aria-labelledby={emailDialogTitleId}>
          <form
            className="flex flex-col gap-5"
            onSubmit={(event) => {
              event.preventDefault();
              changeEmailMutation.mutate();
            }}
          >
            <div className="mb-4">
              <h2 className="text-lg font-bold text-parcelis-charcoal" id={emailDialogTitleId}>
                CHANGE EMAIL ADDRESS
              </h2>
              <p className="mt-4 text-sm text-parcelis-gray">
                Enter your new email and current password. Your current address stays active until you confirm the link
                sent to the new address.
              </p>
            </div>
            <Label>
              New email address
              <Input
                autoComplete="email"
                className="mt-1"
                onChange={(event) => setNewEmail(event.target.value)}
                required
                type="email"
                value={newEmail}
              />
            </Label>
            <Label>
              Current password
              <PasswordInput
                autoComplete="current-password"
                className="mt-1"
                onChange={(event) => setEmailCurrentPassword(event.target.value)}
                required
                value={emailCurrentPassword}
              />
            </Label>
            {changeEmailMutation.error ? (
              <p className="text-sm font-medium text-red-700" role="alert">
                {changeEmailMutation.error.message}
              </p>
            ) : null}
            <div className="flex items-center justify-between gap-3">
              <Button
                disabled={changeEmailMutation.isPending}
                onClick={closeEmailDialog}
                type="button"
                variant="secondary"
              >
                Cancel
              </Button>
              <Button disabled={changeEmailMutation.isPending} type="submit">
                {changeEmailMutation.isPending ? "Requesting…" : "Send verification link"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog
        onOpenChange={(open) => (open ? setIsPasswordDialogOpen(true) : closePasswordDialog())}
        open={isPasswordDialogOpen}
      >
        <DialogContent aria-labelledby={passwordDialogTitleId}>
          <form
            className="flex flex-col gap-5"
            onSubmit={(event) => {
              event.preventDefault();
              if (passwordsMatch) changePasswordMutation.mutate();
            }}
          >
            <div>
              <h2 className="text-lg font-bold text-parcelis-charcoal" id={passwordDialogTitleId}>
                Change password
              </h2>
              <p className="mt-1 text-sm text-parcelis-gray">Use at least 12 characters for your new password.</p>
            </div>
            <Label>
              Current password
              <PasswordInput
                autoComplete="current-password"
                className="mt-1"
                onChange={(event) => setPasswordForm({ ...passwordForm, currentPassword: event.target.value })}
                required
                value={passwordForm.currentPassword}
              />
            </Label>
            <Label>
              New password
              <PasswordInput
                autoComplete="new-password"
                className="mt-1"
                minLength={12}
                onChange={(event) => setPasswordForm({ ...passwordForm, newPassword: event.target.value })}
                required
                value={passwordForm.newPassword}
              />
            </Label>
            <Label>
              Re-enter new password
              <PasswordInput
                aria-describedby={!passwordsMatch && passwordForm.reenterPassword ? passwordMismatchId : undefined}
                autoComplete="new-password"
                className="mt-1"
                minLength={12}
                onChange={(event) => setPasswordForm({ ...passwordForm, reenterPassword: event.target.value })}
                required
                value={passwordForm.reenterPassword}
              />
            </Label>
            {!passwordsMatch && passwordForm.reenterPassword ? (
              <p className="text-sm font-medium text-red-700" id={passwordMismatchId} role="alert">
                New passwords do not match.
              </p>
            ) : null}
            {changePasswordMutation.error ? (
              <p className="text-sm font-medium text-red-700" role="alert">
                {changePasswordMutation.error.message}
              </p>
            ) : null}
            <div className="flex items-center justify-between gap-3">
              <Button
                disabled={changePasswordMutation.isPending}
                onClick={closePasswordDialog}
                type="button"
                variant="secondary"
              >
                Cancel
              </Button>
              <Button disabled={changePasswordMutation.isPending || !passwordsMatch} type="submit">
                {changePasswordMutation.isPending ? "Updating…" : "Update password"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
