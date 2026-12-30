"use client";

import * as React from "react";
import { usePdfiumEngine } from "@embedpdf/engines/react";
import { Eye, Loader2 } from "lucide-react";
import { Button, Dialog, DialogContent } from "@parcelis/ui";
import { apiClient } from "../api-client";
import { InvoicePdfViewer } from "../invoice-pdf-viewer";

type PortalInvoice = {
  id: number;
  invoiceNumber: number;
  currencyCode?: string;
  balanceCents: number;
  status: string;
};

export function PortalInvoiceActions({ invoice }: { invoice: PortalInvoice }) {
  const { engine, error: engineError, isLoading } = usePdfiumEngine({ fontFallback: null });
  const [preview, setPreview] = React.useState<{ fileName: string; url: string } | null>(null);
  const [previewOpen, setPreviewOpen] = React.useState(false);
  const [isViewerReady, setIsViewerReady] = React.useState(false);
  const [isOpeningPdf, setIsOpeningPdf] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const previewUrlRef = React.useRef<string | null>(null);

  React.useEffect(
    () => () => {
      if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
    },
    [],
  );

  async function previewPdf() {
    setError(null);
    setIsOpeningPdf(true);
    try {
      const result = await apiClient.tenantPortal.invoicePdf.query({ id: invoice.id });
      const bytes = Uint8Array.from(atob(result.contentBase64), (character) => character.charCodeAt(0));
      const blob = new Blob([bytes], { type: "application/pdf" });
      const url = URL.createObjectURL(blob);
      if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = url;
      setPreview({ fileName: result.fileName, url });
      setIsViewerReady(true);
      setPreviewOpen(true);
    } catch {
      setError("Unable to prepare the invoice PDF. Please try again.");
    } finally {
      setIsOpeningPdf(false);
    }
  }

  function handlePreviewOpenChange(open: boolean) {
    setPreviewOpen(open);
    if (!open) {
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current);
        previewUrlRef.current = null;
      }
      setPreview(null);
    }
  }

  return (
    <>
      <div className="flex flex-col items-end gap-1 print:hidden">
        <div className="flex shrink-0 items-center gap-2">
          <Button
            aria-busy={isOpeningPdf}
            aria-label={isOpeningPdf ? "Preparing PDF" : "Preview PDF"}
            className="px-2.5 md:min-w-40 md:px-4"
            disabled={isOpeningPdf}
            onClick={() => void previewPdf()}
            type="button"
            variant="secondary"
          >
            {isOpeningPdf ? <Loader2 className="h-4 w-4 animate-spin" /> : <Eye className="h-4 w-4" />}
            <span className="hidden md:inline">{isOpeningPdf ? "Preparing..." : "Preview PDF"}</span>
          </Button>
        </div>
        {error ? (
          <p className="text-sm text-red-700" role="alert">
            {error}
          </p>
        ) : null}
      </div>
      {isViewerReady ? (
        <Dialog onOpenChange={handlePreviewOpenChange} open={previewOpen}>
          <DialogContent
            aria-labelledby="portal-invoice-pdf-preview-title"
            className="h-[90vh] min-w-0 max-w-6xl grid-rows-[minmax(0,1fr)] gap-0 overflow-hidden p-0"
          >
            <h2 className="sr-only" id="portal-invoice-pdf-preview-title">
              Invoice PDF preview
            </h2>
            {preview ? (
              <div className="h-full min-h-0 min-w-0 max-w-full overflow-hidden">
                <InvoicePdfViewer
                  engine={engine}
                  engineError={engineError}
                  fileName={preview.fileName}
                  isEngineLoading={isLoading}
                  source={preview.url}
                />
              </div>
            ) : null}
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  );
}
