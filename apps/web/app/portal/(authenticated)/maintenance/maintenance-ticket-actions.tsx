"use client";

import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@parcelis/ui";
import { useMutation } from "@tanstack/react-query";
import { TRPCClientError } from "@trpc/client";
import { CircleX, EllipsisVertical, Eye } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import { apiClient } from "@/components/api-client";

export function MaintenanceTicketActions({ id, title, status }: { id: number; title: string; status: string }) {
  const router = useRouter();
  const [cancelOpen, setCancelOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const openingDialog = useRef(false);
  const dialogTitleId = useId();
  const descriptionId = useId();
  const cancel = useMutation({
    mutationFn: () => apiClient.tenantPortal.cancelMaintenanceTicket.mutate({ id }),
    onSuccess: () => {
      setCancelOpen(false);
      trigger.current?.focus();
      toast.success("Maintenance request canceled.");
      router.refresh();
    },
    onError: (error) => {
      const code = error instanceof TRPCClientError ? error.data?.code : undefined;
      if (code === "CONFLICT" || code === "NOT_FOUND" || code === "UNAUTHORIZED") {
        router.refresh();
      }
    },
  });
  const canCancel = status === "new" && !cancel.isSuccess;
  const errorCode = cancel.error instanceof TRPCClientError ? cancel.error.data?.code : undefined;
  const errorMessage =
    errorCode === "CONFLICT"
      ? cancel.error?.message
      : errorCode === "NOT_FOUND"
        ? "This maintenance request is no longer available."
        : "Could not cancel the request. Try again.";

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            aria-label={`Actions for ${title}`}
            className="size-8 p-0"
            ref={trigger}
            size="sm"
            variant="secondary"
          >
            <EllipsisVertical aria-hidden="true" className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          onCloseAutoFocus={(event) => {
            if (!openingDialog.current) return;
            event.preventDefault();
            openingDialog.current = false;
          }}
        >
          <DropdownMenuItem asChild>
            <Link href={`/portal/maintenance/${id}`}>
              <Eye aria-hidden="true" className="size-4" />
              View
            </Link>
          </DropdownMenuItem>
          {canCancel && (
            <DropdownMenuItem
              onSelect={() => {
                cancel.reset();
                openingDialog.current = true;
                setCancelOpen(true);
              }}
            >
              <CircleX aria-hidden="true" className="size-4" />
              Cancel request
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {cancelOpen &&
        createPortal(
          <AlertDialog
            onOpenChange={(open) => {
              if (cancel.isPending) return;
              setCancelOpen(open);
              if (!open) trigger.current?.focus();
            }}
            open={cancelOpen}
          >
            <AlertDialogContent aria-describedby={descriptionId} aria-labelledby={dialogTitleId}>
              <AlertDialogHeader>
                <AlertDialogTitle id={dialogTitleId}>Cancel maintenance request?</AlertDialogTitle>
                <AlertDialogDescription id={descriptionId}>
                  Cancel “{title}” if maintenance is no longer needed.
                </AlertDialogDescription>
              </AlertDialogHeader>
              {cancel.isError && (
                <p className="mt-3 text-sm text-destructive" role="alert">
                  {errorMessage}
                </p>
              )}
              <AlertDialogFooter>
                <Button
                  disabled={cancel.isPending}
                  onClick={() => {
                    setCancelOpen(false);
                    trigger.current?.focus();
                  }}
                  type="button"
                  variant="secondary"
                >
                  Keep request
                </Button>
                <Button disabled={cancel.isPending || !canCancel} onClick={() => cancel.mutate()} type="button">
                  {cancel.isPending ? "Canceling…" : "Cancel request"}
                </Button>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>,
          document.body,
        )}
    </>
  );
}
