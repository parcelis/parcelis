"use client";

import { Button, Card, CardContent, CardHeader, Dialog, DialogContent, DialogTitle } from "@parcelis/ui";
import { ChevronLeft, ChevronRight, ImageIcon } from "lucide-react";
import Image from "next/image";
import { useState } from "react";

type Attachment = { id: number; fileName: string; imageUrl: string | null };

export function MaintenanceTicketPhotos({ attachments }: { attachments: Attachment[] }) {
  const [galleryIndex, setGalleryIndex] = useState<number | null>(null);
  const photos = attachments.filter(
    (attachment): attachment is Attachment & { imageUrl: string } => typeof attachment.imageUrl === "string",
  );
  const activePhoto = galleryIndex === null ? null : photos[galleryIndex];

  return (
    <Card className="h-full">
      <CardHeader>
        <h2 className="font-semibold text-parcelis-charcoal">Photos</h2>
      </CardHeader>
      <CardContent>
        {photos.length ? (
          <div className="flex flex-wrap gap-3">
            {photos.map((photo, index) => (
              <button
                className="group relative aspect-square basis-[calc((100%-0.75rem)/2)] overflow-hidden rounded-md border border-parcelis-border bg-parcelis-porcelain sm:basis-[calc((100%-1.5rem)/3)]"
                key={photo.id}
                onClick={() => setGalleryIndex(index)}
                type="button"
              >
                <Image
                  alt={photo.fileName}
                  className="h-full w-full object-cover transition duration-200 group-hover:scale-105"
                  src={photo.imageUrl}
                  height={160}
                  unoptimized
                  width={160}
                />
                <span className="absolute inset-x-0 bottom-0 truncate bg-parcelis-charcoal/75 px-2 py-1 text-left text-xs font-medium text-white">
                  {photo.fileName}
                </span>
              </button>
            ))}
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center rounded-md border border-dashed border-parcelis-border bg-parcelis-porcelain/50 px-4 py-10 text-center dark:bg-parcelis-charcoal/55">
            <ImageIcon aria-hidden="true" className="size-10 text-parcelis-green" />
            <p className="mt-3 text-sm font-semibold text-parcelis-charcoal dark:text-white">No photos attached</p>
          </div>
        )}
      </CardContent>
      <Dialog onOpenChange={(open) => !open && setGalleryIndex(null)} open={Boolean(activePhoto)}>
        <DialogContent aria-describedby={undefined} className="max-w-4xl p-4">
          <DialogTitle className="sr-only">Maintenance photos</DialogTitle>
          {activePhoto && galleryIndex !== null && (
            <div className="space-y-3">
              <div className="relative h-[75vh] w-full">
                <Image
                  alt={activePhoto.fileName}
                  className="rounded-md object-contain"
                  fill
                  sizes="(min-width: 1024px) 896px, 90vw"
                  src={activePhoto.imageUrl}
                  unoptimized
                />
              </div>
              <div className="flex items-center justify-between gap-3">
                <p className="min-w-0 truncate text-sm font-medium text-parcelis-charcoal dark:text-white">
                  {activePhoto.fileName}
                </p>
                {photos.length > 1 && (
                  <div className="flex gap-2">
                    <Button
                      aria-label="Previous photo"
                      onClick={() => setGalleryIndex((galleryIndex - 1 + photos.length) % photos.length)}
                      size="sm"
                      type="button"
                      variant="secondary"
                    >
                      <ChevronLeft className="size-4" />
                    </Button>
                    <Button
                      aria-label="Next photo"
                      onClick={() => setGalleryIndex((galleryIndex + 1) % photos.length)}
                      size="sm"
                      type="button"
                      variant="secondary"
                    >
                      <ChevronRight className="size-4" />
                    </Button>
                  </div>
                )}
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </Card>
  );
}
