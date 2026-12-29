"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
} from "@parcelis/ui";
import { useId } from "react";
import { toast } from "sonner";
import { apiClient, queryKeys } from "./api-client";

export function TenantInvitationDialog({
  tenant,
  onClose,
}: {
  tenant: { id: number; email: string };
  onClose: () => void;
}) {
  const titleId = useId();
  const queryClient = useQueryClient();
  const invitation = useMutation({
    mutationFn: () => apiClient.tenants.sendInvitation.mutate({ id: tenant.id, email: tenant.email }),
    onSuccess: ({ email }) => {
      toast.success(`Invitation queued for ${email}.`);
      onClose();
      void queryClient.invalidateQueries({ queryKey: queryKeys.tenants.list });
      void queryClient.invalidateQueries({ queryKey: queryKeys.tenants.byId(tenant.id) });
    },
  });

  return (
    <AlertDialog open onOpenChange={(open) => !open && !invitation.isPending && onClose()}>
      <AlertDialogContent aria-labelledby={titleId}>
        <AlertDialogHeader>
          <AlertDialogTitle id={titleId}>Send portal invitation?</AlertDialogTitle>
          <AlertDialogDescription>
            Parcelis will email an invitation to {tenant.email}. The link expires in 24 hours.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {invitation.error ? (
          <p role="alert" className="text-sm text-destructive">
            {invitation.error.message}
          </p>
        ) : null}
        <AlertDialogFooter>
          <Button type="button" variant="secondary" disabled={invitation.isPending} onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" disabled={invitation.isPending} onClick={() => invitation.mutate()}>
            {invitation.isPending ? "Queuing…" : "Send invitation"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
