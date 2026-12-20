"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { hasInvoicePaymentHistory } from "@parcelis/schemas";
import { useMutation } from "@tanstack/react-query";
import { usePdfiumEngine } from "@embedpdf/engines/react";
import { ChevronDown, Eye, Loader2, PenLine, ReceiptText, StickyNote, Trash2 } from "lucide-react";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  Dialog,
  DialogContent,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@parcelis/ui";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { apiClient } from "./api-client";
import { EditInvoiceDrawer } from "./edit-invoice-drawer";
import { InvoicePdfViewer } from "./invoice-pdf-viewer";
import { NotesDrawer } from "./notes-drawer";
import { RecordPaymentDrawer } from "./record-payment-drawer";

export type InvoiceActionInvoice = {
  id: number;
  invoiceNumber: number;
  amountCents: number;
  balanceCents: number;
  status: string;
  paidOn: Date | string | null;
  paidByTenantId: number | null;
  paymentMethod: string | null;
  dueOn: Date | string;
  items: Array<{ id: number; item: string; description: string | null; quantity: number; rateCents: number }>;
  property: { name: string };
  tenant: { id: number; firstName: string; lastName: string } | null;
  recipients: Array<{ tenant: { id: number; firstName: string; lastName: string } }>;
  lease: { unitLabel: string; startsOn: Date | string | null; endsOn: Date | string | null };
  payments: Array<{
    id: number;
    amountCents: number;
    paidOn: Date | string;
    paymentMethod: string;
    reversedAt: Date | string | null;
    tenant: { id: number; firstName: string; lastName: string } | null;
  }>;
};

type PdfPreview = { fileName: string; url: string };

function PaymentHistoryTooltip({ children }: { children: React.ReactElement }) {
  const [open, setOpen] = React.useState(false);
  const hintId = React.useId();
  const explanation = "Invoices with payment history cannot be deleted, even when all payments have been reversed.";

  return (
    <TooltipProvider>
      <Tooltip onOpenChange={setOpen} open={open}>
        <TooltipTrigger
          aria-describedby={open ? undefined : hintId}
          asChild
          onClick={(event) => {
            event.preventDefault();
            setOpen(true);
          }}
        >
          {children}
        </TooltipTrigger>
        {open ? null : (
          <span hidden id={hintId}>
            {explanation}
          </span>
        )}
        <TooltipContent
          align="end"
          className="max-w-[min(18rem,calc(100vw-2rem))] dark:bg-parcelis-charcoal dark:text-parcelis-porcelain dark:ring-1 dark:ring-parcelis-border dark:[&_svg]:bg-parcelis-charcoal dark:[&_svg]:fill-parcelis-charcoal"
          sideOffset={6}
        >
          {explanation}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

function InvoicePdfPreviewDialog({
  open,
  preview,
  onOpenChange,
}: {
  open: boolean;
  preview: PdfPreview | null;
  onOpenChange: (open: boolean) => void;
}) {
  const { engine, error, isLoading } = usePdfiumEngine({ fontFallback: null });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        aria-labelledby="invoice-pdf-preview-title"
        className="h-[90vh] min-w-0 max-w-6xl grid-rows-[minmax(0,1fr)] gap-0 overflow-hidden p-0"
      >
        <h2 className="sr-only" id="invoice-pdf-preview-title">
          Invoice PDF preview
        </h2>
        {preview ? (
          <div className="h-full min-h-0 min-w-0 max-w-full overflow-hidden">
            <InvoicePdfViewer
              engine={engine}
              engineError={error}
              fileName={preview.fileName}
              isEngineLoading={isLoading}
              source={preview.url}
            />
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

export function InvoiceActions({ invoice }: { invoice: InvoiceActionInvoice }) {
  const router = useRouter();
  const [paymentOpen, setPaymentOpen] = React.useState(false);
  const [notesOpen, setNotesOpen] = React.useState(false);
  const [editOpen, setEditOpen] = React.useState(false);
  const [deleteOpen, setDeleteOpen] = React.useState(false);
  const [pdfPreview, setPdfPreview] = React.useState<PdfPreview | null>(null);
  const [isPdfPreviewOpen, setIsPdfPreviewOpen] = React.useState(false);
  const [isPdfViewerReady, setIsPdfViewerReady] = React.useState(false);
  const [isOpeningPdf, setIsOpeningPdf] = React.useState(false);
  const [isMounted, setIsMounted] = React.useState(false);
  const isMountedRef = React.useRef(false);
  const pdfPreviewUrlRef = React.useRef<string | null>(null);
  const actionsTriggerRef = React.useRef<HTMLButtonElement>(null);
  const editInvoiceFocusRef = React.useRef<HTMLButtonElement>(null);
  const pdfTriggerRef = React.useRef<HTMLButtonElement>(null);
  const pdfRequestStartedFromTriggerRef = React.useRef(false);
  const hasOpenOverlayRef = React.useRef(false);
  const openingOverlayFromMenuRef = React.useRef(false);
  const hasPayments = (invoice.payments ?? []).some((payment) => payment.reversedAt === null);
  const hasPaymentHistory = hasInvoicePaymentHistory(invoice, invoice.payments.length);
  const hasPayerOptions = invoice.recipients.length > 0 || invoice.tenant !== null;
  const deleteInvoice = useMutation({
    mutationFn: () => apiClient.invoices.delete.mutate({ id: invoice.id }),
    onSuccess: () => router.push("/income"),
  });

  React.useEffect(() => {
    setIsMounted(true);
    isMountedRef.current = true;

    return () => {
      isMountedRef.current = false;
      if (pdfPreviewUrlRef.current) URL.revokeObjectURL(pdfPreviewUrlRef.current);
    };
  }, []);

  React.useLayoutEffect(() => {
    hasOpenOverlayRef.current = notesOpen || paymentOpen || editOpen || deleteOpen;
  }, [notesOpen, paymentOpen, editOpen, deleteOpen]);

  const restoreTriggerFocus = React.useCallback((trigger?: HTMLButtonElement | null) => {
    window.requestAnimationFrame(() => {
      const visibleTrigger = trigger?.offsetParent ? trigger : actionsTriggerRef.current;
      visibleTrigger?.focus();
    });
  }, []);

  const canPdfFlowRestoreFocus = React.useCallback(() => {
    const activeElement = document.activeElement;
    if (activeElement === pdfTriggerRef.current) return true;
    return (
      pdfRequestStartedFromTriggerRef.current &&
      (activeElement === document.body || activeElement === document.documentElement)
    );
  }, []);

  const canPdfFlowOpenPreview = React.useCallback(() => {
    return !hasOpenOverlayRef.current && canPdfFlowRestoreFocus();
  }, [canPdfFlowRestoreFocus]);

  const handleDeleteOpenChange = React.useCallback(
    (nextOpen: boolean) => {
      setDeleteOpen(nextOpen);
      if (!nextOpen) restoreTriggerFocus();
    },
    [restoreTriggerFocus],
  );

  function handleOverlayOpenChange(setter: React.Dispatch<React.SetStateAction<boolean>>) {
    return (nextOpen: boolean) => {
      setter(nextOpen);
      if (!nextOpen) restoreTriggerFocus();
    };
  }

  function closePdfPreview() {
    if (pdfPreviewUrlRef.current) {
      URL.revokeObjectURL(pdfPreviewUrlRef.current);
      pdfPreviewUrlRef.current = null;
    }
    setIsPdfPreviewOpen(false);
    setPdfPreview(null);
    restoreTriggerFocus(pdfTriggerRef.current);
  }

  async function previewInvoicePdf(event: React.MouseEvent<HTMLButtonElement>) {
    const trigger = event.currentTarget;
    trigger.focus({ preventScroll: true });
    pdfRequestStartedFromTriggerRef.current = document.activeElement === trigger;
    setIsOpeningPdf(true);
    try {
      const result = await apiClient.invoices.pdf.query({ id: invoice.id });
      if (!isMountedRef.current || !canPdfFlowOpenPreview()) return;

      const bytes = Uint8Array.from(atob(result.contentBase64), (character) => character.charCodeAt(0));
      const blob = new Blob([bytes], { type: "application/pdf" });
      const url = URL.createObjectURL(blob);
      if (pdfPreviewUrlRef.current) URL.revokeObjectURL(pdfPreviewUrlRef.current);
      pdfPreviewUrlRef.current = url;
      setPdfPreview({ fileName: result.fileName, url });
      setIsPdfViewerReady(true);
      setIsPdfPreviewOpen(true);
    } catch {
      if (isMountedRef.current) {
        toast.error("Unable to prepare the invoice PDF. Please try again.");
        if (canPdfFlowOpenPreview()) restoreTriggerFocus(pdfTriggerRef.current);
      }
    } finally {
      if (isMountedRef.current) setIsOpeningPdf(false);
    }
  }

  return (
    <>
      <div
        aria-label="Invoice header actions"
        className="flex shrink-0 items-center rounded-md shadow-sm print:hidden"
        role="group"
      >
        <Button
          className="hidden min-w-40 rounded-r-none md:inline-flex"
          onClick={(event) => {
            editInvoiceFocusRef.current = event.currentTarget;
            setEditOpen(true);
          }}
          type="button"
        >
          <PenLine className="h-4 w-4" />
          Edit Invoice
        </Button>
        <Button
          ref={pdfTriggerRef}
          aria-busy={isOpeningPdf}
          aria-label={isOpeningPdf ? "Preparing PDF" : "Preview PDF"}
          className="rounded-r-none px-2.5 md:min-w-40 md:rounded-none md:border-l-0 md:px-4"
          disabled={isOpeningPdf}
          onClick={previewInvoicePdf}
          type="button"
          variant="secondary"
        >
          {isOpeningPdf ? <Loader2 className="h-4 w-4 animate-spin" /> : <Eye className="h-4 w-4" />}
          <span className="md:hidden">PDF</span>
          <span className="hidden md:inline">{isOpeningPdf ? "Preparing..." : "Preview PDF"}</span>
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              ref={actionsTriggerRef}
              aria-label="Invoice actions"
              className="min-w-10 rounded-l-none border-l-0 md:min-w-40"
              variant="secondary"
            >
              Actions
              <ChevronDown className="h-4 w-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            className="max-h-[var(--radix-dropdown-menu-content-available-height)] w-64 max-w-[calc(100vw-2rem)] overflow-y-auto"
            onCloseAutoFocus={(event) => {
              if (openingOverlayFromMenuRef.current) {
                event.preventDefault();
                openingOverlayFromMenuRef.current = false;
              }
            }}
          >
            <DropdownMenuItem disabled title="Coming soon">
              Send reminder
            </DropdownMenuItem>
            <DropdownMenuItem disabled title="Coming soon">
              Waive late fee
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={invoice.balanceCents === 0 || !hasPayerOptions}
              title={hasPayerOptions ? undefined : "Tenant access is required to record a payment."}
              onSelect={() => {
                openingOverlayFromMenuRef.current = true;
                setPaymentOpen(true);
              }}
            >
              <ReceiptText className="h-4 w-4" />
              {hasPayments ? "Add payment" : "Record payment"}
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => {
                openingOverlayFromMenuRef.current = true;
                setNotesOpen(true);
              }}
            >
              <StickyNote className="h-4 w-4" />
              Add note
            </DropdownMenuItem>
            <DropdownMenuItem
              className="md:hidden"
              onSelect={() => {
                openingOverlayFromMenuRef.current = true;
                editInvoiceFocusRef.current = null;
                setEditOpen(true);
              }}
            >
              <PenLine className="h-4 w-4" />
              Edit Invoice
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            {hasPaymentHistory ? (
              <PaymentHistoryTooltip>
                <DropdownMenuItem
                  aria-disabled="true"
                  className="cursor-not-allowed text-red-700 opacity-50 focus:bg-red-50/70 focus:text-red-700 dark:text-red-400 dark:focus:bg-red-950/30 dark:focus:text-red-300"
                  onSelect={(event) => event.preventDefault()}
                >
                  <Trash2 className="h-4 w-4" />
                  Delete
                </DropdownMenuItem>
              </PaymentHistoryTooltip>
            ) : (
              <DropdownMenuItem
                className="text-red-700 hover:bg-red-50 focus:bg-red-50 focus:text-red-700 dark:text-red-400 dark:hover:bg-red-950/40 dark:focus:bg-red-950/40 dark:focus:text-red-300"
                onSelect={() => {
                  openingOverlayFromMenuRef.current = true;
                  setDeleteOpen(true);
                }}
              >
                <Trash2 className="h-4 w-4" />
                Delete
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {isMounted
        ? createPortal(
            <>
              <RecordPaymentDrawer
                invoice={invoice}
                open={paymentOpen}
                onOpenChange={handleOverlayOpenChange(setPaymentOpen)}
              />
              <NotesDrawer
                onOpenChange={handleOverlayOpenChange(setNotesOpen)}
                open={notesOpen}
                subject={{ invoiceId: invoice.id }}
                subjectLabel={`Invoice #${String(invoice.invoiceNumber).padStart(7, "0")}`}
              />
              <EditInvoiceDrawer
                invoice={invoice}
                open={editOpen}
                onOpenChange={(nextOpen) => {
                  setEditOpen(nextOpen);
                  if (!nextOpen) restoreTriggerFocus(editInvoiceFocusRef.current);
                }}
              />
              {isPdfViewerReady ? (
                <InvoicePdfPreviewDialog open={isPdfPreviewOpen} preview={pdfPreview} onOpenChange={closePdfPreview} />
              ) : null}
              <AlertDialog onOpenChange={handleDeleteOpenChange} open={deleteOpen}>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Delete invoice?</AlertDialogTitle>
                    <AlertDialogDescription>
                      This permanently removes the invoice and its charge lines.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  {deleteInvoice.error ? <p className="text-sm text-red-700">{deleteInvoice.error.message}</p> : null}
                  <AlertDialogFooter>
                    <Button type="button" variant="secondary" onClick={() => handleDeleteOpenChange(false)}>
                      Cancel
                    </Button>
                    <Button
                      disabled={deleteInvoice.isPending || hasPaymentHistory}
                      type="button"
                      variant="destructive"
                      onClick={() => deleteInvoice.mutate()}
                    >
                      Delete invoice
                    </Button>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </>,
            document.body,
          )
        : null}
    </>
  );
}
