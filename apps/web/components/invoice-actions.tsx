"use client";

import * as React from "react";
import { hasInvoicePaymentHistory } from "@parcelis/schemas";
import { useMutation, useQuery } from "@tanstack/react-query";
import { usePdfiumEngine } from "@embedpdf/engines/react";
import { Eye, Pencil, ReceiptText, StickyNote, Trash2 } from "lucide-react";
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
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@parcelis/ui";
import { usePathname, useRouter } from "next/navigation";
import { toast } from "sonner";
import { apiClient, queryKeys } from "./api-client";
import { EditInvoiceDrawer } from "./edit-invoice-drawer";
import { InvoicePdfViewer } from "./invoice-pdf-viewer";
import { InvoicePayPalDrawer } from "./invoice-paypal-drawer";
import { NotesDrawer } from "./notes-drawer";
import { RecordPaymentDrawer } from "./record-payment-drawer";
import { hasPermission } from "./property-access";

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
  const pathname = usePathname();
  const [paymentOpen, setPaymentOpen] = React.useState(false);
  const [payPalOpen, setPayPalOpen] = React.useState(false);
  const [notesOpen, setNotesOpen] = React.useState(false);
  const [editOpen, setEditOpen] = React.useState(false);
  const [deleteOpen, setDeleteOpen] = React.useState(false);
  const [pdfPreview, setPdfPreview] = React.useState<PdfPreview | null>(null);
  const [isPdfPreviewOpen, setIsPdfPreviewOpen] = React.useState(false);
  const [isPdfViewerReady, setIsPdfViewerReady] = React.useState(false);
  const [isOpeningPdf, setIsOpeningPdf] = React.useState(false);
  const isMountedRef = React.useRef(false);
  const pdfPreviewUrlRef = React.useRef<string | null>(null);
  const hasPayments = (invoice.payments ?? []).some((payment) => payment.reversedAt === null);
  const hasPaymentHistory = hasInvoicePaymentHistory(invoice, invoice.payments.length);
  const currentUser = useQuery({ queryKey: queryKeys.auth.me, queryFn: () => apiClient.auth.me.query() });
  const organization = useQuery({
    queryKey: [...queryKeys.organizations.active, pathname],
    queryFn: () => apiClient.organizations.active.query(),
  });
  const canRecover = organization.data?.role === "administrator" || organization.data?.role === "owner";
  const canCheckPayPalAvailability =
    invoice.status !== "void" &&
    invoice.balanceCents > 0 &&
    invoice.recipients.length > 0 &&
    hasPermission(currentUser.data?.permissions, "invoices", "edit");
  const canPay = useQuery({
    queryKey: ["paypal", "availability", pathname, invoice.id, invoice.balanceCents],
    queryFn: () => apiClient.paypal.invoiceAvailability.query({ invoiceId: invoice.id }),
    enabled: canCheckPayPalAvailability,
  });
  const deleteInvoice = useMutation({
    mutationFn: () => apiClient.invoices.delete.mutate({ id: invoice.id }),
    onSuccess: () => router.push("/income"),
  });

  React.useEffect(() => {
    isMountedRef.current = true;

    return () => {
      isMountedRef.current = false;
      if (pdfPreviewUrlRef.current) URL.revokeObjectURL(pdfPreviewUrlRef.current);
    };
  }, []);

  function closePdfPreview() {
    if (pdfPreviewUrlRef.current) {
      URL.revokeObjectURL(pdfPreviewUrlRef.current);
      pdfPreviewUrlRef.current = null;
    }
    setIsPdfPreviewOpen(false);
    setPdfPreview(null);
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
      if (isMountedRef.current) toast.error("Unable to prepare the invoice PDF. Please try again.");
    } finally {
      if (isMountedRef.current) setIsOpeningPdf(false);
    }
  }

  return (
    <>
      <div className="flex min-w-0 flex-col items-end gap-2 print:hidden">
        <div className="flex flex-wrap justify-end gap-2">
          <Button disabled={isOpeningPdf} size="sm" type="button" variant="secondary" onClick={previewInvoicePdf}>
            <Eye className="h-4 w-4" /> {isOpeningPdf ? "Preparing..." : "Preview PDF"}
          </Button>
          <Button disabled size="sm" title="Coming soon" type="button" variant="secondary">
            Send reminder
          </Button>
          <Button disabled size="sm" title="Coming soon" type="button" variant="secondary">
            Waive late fee
          </Button>
          {canPay.data && invoice.status !== "void" && invoice.balanceCents > 0 ? (
            <Button size="sm" type="button" onClick={() => setPayPalOpen(true)}>
              Make a Payment
            </Button>
          ) : null}
          {canPay.data === false && canRecover && canCheckPayPalAvailability ? (
            <Button size="sm" type="button" variant="secondary" onClick={() => setPayPalOpen(true)}>
              Check PayPal status
            </Button>
          ) : null}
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
            <TooltipProvider>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    aria-disabled="true"
                    className="opacity-50 hover:bg-white dark:hover:bg-parcelis-slate"
                    size="sm"
                    type="button"
                    variant="destructive"
                  >
                    <Trash2 className="h-4 w-4" /> Delete
                  </Button>
                </TooltipTrigger>
                <TooltipContent align="end" className="max-w-72">
                  Invoices with payment history cannot be deleted, even when all payments have been reversed.
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
          ) : (
            <Button size="sm" type="button" variant="destructive" onClick={() => setDeleteOpen(true)}>
              <Trash2 className="h-4 w-4" /> Delete
            </Button>
          )}
          <Button size="sm" type="button" onClick={() => setEditOpen(true)}>
            <Pencil className="h-4 w-4" /> Edit invoice
          </Button>
        </div>
        {canCheckPayPalAvailability && canPay.isLoadingError ? (
          <div className="flex flex-wrap items-center justify-end gap-2">
            <p className="text-sm text-red-700 dark:text-red-300" role="alert">
              Unable to check PayPal availability.
            </p>
            <Button size="sm" type="button" variant="secondary" onClick={() => void canPay.refetch()}>
              Retry PayPal availability
            </Button>
          </div>
        ) : null}
      </div>
      <RecordPaymentDrawer invoice={invoice} open={paymentOpen} onOpenChange={setPaymentOpen} />
      {payPalOpen ? (
        <InvoicePayPalDrawer
          key={invoice.id}
          invoiceId={invoice.id}
          recipients={invoice.recipients}
          canRecover={canRecover}
          statusOnly={canPay.data === false}
          onClose={() => setPayPalOpen(false)}
        />
      ) : null}
      <NotesDrawer
        onOpenChange={setNotesOpen}
        open={notesOpen}
        subject={{ invoiceId: invoice.id }}
        subjectLabel={`Invoice #${String(invoice.invoiceNumber).padStart(7, "0")}`}
      />
      <EditInvoiceDrawer invoice={invoice} open={editOpen} onOpenChange={setEditOpen} />
      {isPdfViewerReady ? (
        <InvoicePdfPreviewDialog open={isPdfPreviewOpen} preview={pdfPreview} onOpenChange={closePdfPreview} />
      ) : null}
      <AlertDialog onOpenChange={setDeleteOpen} open={deleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete invoice?</AlertDialogTitle>
            <AlertDialogDescription>This permanently removes the invoice and its charge lines.</AlertDialogDescription>
          </AlertDialogHeader>
          {deleteInvoice.error ? <p className="text-sm text-red-700">{deleteInvoice.error.message}</p> : null}
          <AlertDialogFooter>
            <Button type="button" variant="secondary" onClick={() => setDeleteOpen(false)}>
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
    </>
  );
}
