"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { hasInvoicePaymentHistory } from "@parcelis/schemas";
import { useMutation } from "@tanstack/react-query";
import { usePdfiumEngine } from "@embedpdf/engines/react";
import { ChevronDown, Eye, Loader2, Pencil, ReceiptText, StickyNote, Trash2 } from "lucide-react";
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
  tenant: { id: number; firstName: string; lastName: string };
  recipients: Array<{ tenant: { id: number; firstName: string; lastName: string } }>;
  lease: { unitLabel: string; startsOn: Date | string | null; endsOn: Date | string | null };
  payments: Array<{
    id: number;
    amountCents: number;
    paidOn: Date | string;
    paymentMethod: string;
    reversedAt: Date | string | null;
    tenant: { id: number; firstName: string; lastName: string };
  }>;
};

type PdfPreview = { fileName: string; url: string };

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
  const mobileActionsTriggerRef = React.useRef<HTMLButtonElement>(null);
  const openingOverlayFromMenuRef = React.useRef(false);
  const desktopDeleteHintId = React.useId();
  const mobileDeleteHintId = React.useId();
  const paymentHistoryExplanation =
    "Invoices with payment history cannot be deleted, even when all payments have been reversed.";
  const hasPayments = (invoice.payments ?? []).some((payment) => payment.reversedAt === null);
  const hasPaymentHistory = hasInvoicePaymentHistory(invoice, invoice.payments.length);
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

  const restoreMobileTriggerFocus = React.useCallback(() => {
    window.requestAnimationFrame(() => {
      if (mobileActionsTriggerRef.current && mobileActionsTriggerRef.current.offsetParent !== null) {
        mobileActionsTriggerRef.current.focus();
      }
    });
  }, []);

  const handleDeleteOpenChange = React.useCallback(
    (nextOpen: boolean) => {
      setDeleteOpen(nextOpen);
      if (!nextOpen) restoreMobileTriggerFocus();
    },
    [restoreMobileTriggerFocus],
  );

  function handleOverlayOpenChange(setter: React.Dispatch<React.SetStateAction<boolean>>) {
    return (nextOpen: boolean) => {
      setter(nextOpen);
      if (!nextOpen) restoreMobileTriggerFocus();
    };
  }

  function closePdfPreview() {
    if (pdfPreviewUrlRef.current) {
      URL.revokeObjectURL(pdfPreviewUrlRef.current);
      pdfPreviewUrlRef.current = null;
    }
    setIsPdfPreviewOpen(false);
    setPdfPreview(null);
    restoreMobileTriggerFocus();
  }

  async function previewInvoicePdf() {
    setIsOpeningPdf(true);
    try {
      const result = await apiClient.invoices.pdf.query({ id: invoice.id });
      const bytes = Uint8Array.from(atob(result.contentBase64), (character) => character.charCodeAt(0));
      const blob = new Blob([bytes], { type: "application/pdf" });
      if (!isMountedRef.current) return;

      const url = URL.createObjectURL(blob);
      if (!isMountedRef.current) {
        URL.revokeObjectURL(url);
        return;
      }

      if (pdfPreviewUrlRef.current) URL.revokeObjectURL(pdfPreviewUrlRef.current);
      pdfPreviewUrlRef.current = url;
      setPdfPreview({ fileName: result.fileName, url });
      setIsPdfViewerReady(true);
      setIsPdfPreviewOpen(true);
    } catch {
      if (isMountedRef.current) {
        toast.error("Unable to prepare the invoice PDF. Please try again.");
        restoreMobileTriggerFocus();
      }
    } finally {
      if (isMountedRef.current) setIsOpeningPdf(false);
    }
  }

  return (
    <>
      <div className="flex min-w-0 flex-col items-end gap-2 print:hidden">
        <div className="md:hidden">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                ref={mobileActionsTriggerRef}
                aria-label="Invoice actions"
                className="min-w-10"
                disabled={isOpeningPdf}
                variant="secondary"
              >
                {isOpeningPdf ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                {isOpeningPdf ? "Preparing..." : "Actions"}
                {isOpeningPdf ? null : <ChevronDown className="h-4 w-4" />}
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
              <DropdownMenuItem
                disabled={isOpeningPdf}
                onSelect={() => {
                  openingOverlayFromMenuRef.current = true;
                  void previewInvoicePdf();
                }}
              >
                <Eye className="h-4 w-4" />
                {isOpeningPdf ? "Preparing..." : "Preview PDF"}
              </DropdownMenuItem>
              <DropdownMenuItem disabled title="Coming soon">
                Send reminder
              </DropdownMenuItem>
              <DropdownMenuItem disabled title="Coming soon">
                Waive late fee
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={invoice.balanceCents === 0}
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
                onSelect={() => {
                  openingOverlayFromMenuRef.current = true;
                  setEditOpen(true);
                }}
              >
                <Pencil className="h-4 w-4" />
                Edit invoice
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              {hasPaymentHistory ? (
                <>
                  <DropdownMenuItem
                    aria-describedby={mobileDeleteHintId}
                    aria-disabled="true"
                    className="cursor-not-allowed text-red-700 opacity-50 focus:bg-red-50/70 focus:text-red-700 dark:text-red-400 dark:focus:bg-red-950/30 dark:focus:text-red-300"
                    onSelect={(event) => event.preventDefault()}
                  >
                    <Trash2 className="h-4 w-4" />
                    Delete
                  </DropdownMenuItem>
                  <p className="px-2 py-1.5 text-xs text-parcelis-gray" id={mobileDeleteHintId}>
                    {paymentHistoryExplanation}
                  </p>
                </>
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

        <div className="hidden flex-wrap justify-end gap-2 md:flex">
          <Button disabled={isOpeningPdf} size="sm" type="button" variant="secondary" onClick={previewInvoicePdf}>
            <Eye className="h-4 w-4" /> {isOpeningPdf ? "Preparing..." : "Preview PDF"}
          </Button>
          <Button disabled size="sm" title="Coming soon" type="button" variant="secondary">
            Send reminder
          </Button>
          <Button disabled size="sm" title="Coming soon" type="button" variant="secondary">
            Waive late fee
          </Button>
          <Button
            disabled={invoice.balanceCents === 0}
            size="sm"
            type="button"
            variant="secondary"
            onClick={() => setPaymentOpen(true)}
          >
            <ReceiptText className="h-4 w-4" /> {hasPayments ? "Add payment" : "Record payment"}
          </Button>
          <Button size="sm" type="button" variant="secondary" onClick={() => setNotesOpen(true)}>
            <StickyNote className="h-4 w-4" /> Add note
          </Button>
          {hasPaymentHistory ? (
            <Button
              aria-describedby={desktopDeleteHintId}
              aria-disabled="true"
              className="cursor-not-allowed opacity-50 hover:bg-white dark:hover:bg-parcelis-slate"
              size="sm"
              type="button"
              variant="destructive"
            >
              <Trash2 className="h-4 w-4" /> Delete
            </Button>
          ) : (
            <Button size="sm" type="button" variant="destructive" onClick={() => setDeleteOpen(true)}>
              <Trash2 className="h-4 w-4" /> Delete
            </Button>
          )}
          <Button size="sm" type="button" onClick={() => setEditOpen(true)}>
            <Pencil className="h-4 w-4" /> Edit invoice
          </Button>
        </div>
        {hasPaymentHistory ? (
          <p className="hidden text-right text-xs text-parcelis-gray md:block" id={desktopDeleteHintId}>
            {paymentHistoryExplanation}
          </p>
        ) : null}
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
                onOpenChange={handleOverlayOpenChange(setEditOpen)}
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
