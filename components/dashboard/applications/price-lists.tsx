"use client";

import { useState } from "react";
import { ExternalLink, Eye, FileText } from "lucide-react";

import { PdfPreviewDialog } from "@/components/applications/pdf-preview-dialog";
import { Button } from "@/components/ui/button";
import { PRICE_LISTS, priceListUrl, type PriceList } from "@/lib/config/price-lists";

/** The official price-list PDFs, viewable in a new tab or in a dialog without leaving the page. */
export function PriceLists() {
  const [open, setOpen] = useState<PriceList | null>(null);

  return (
    <section aria-labelledby="price-lists-title" className="rounded-lg border bg-card p-4">
      <h2 id="price-lists-title" className="mb-3 text-sm font-semibold">
        Price lists
      </h2>
      <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {PRICE_LISTS.map((list) => {
          const url = priceListUrl(list.path);
          return (
            <li key={list.id} className="flex items-center gap-3 rounded-md border p-3">
              <FileText className="size-8 shrink-0 text-muted-foreground" aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{list.title}</p>
                <p className="truncate text-xs text-muted-foreground">{list.description}</p>
              </div>
              <div className="flex shrink-0 gap-1.5">
                <Button size="sm" variant="outline" onClick={() => setOpen(list)} aria-label={`View ${list.title} price list here`}>
                  <Eye aria-hidden />
                  <span className="hidden sm:inline">View</span>
                </Button>
                <Button size="sm" variant="ghost" asChild>
                  <a href={url} target="_blank" rel="noopener noreferrer" aria-label={`Open ${list.title} price list in a new tab`}>
                    <ExternalLink aria-hidden />
                    <span className="hidden sm:inline">New tab</span>
                  </a>
                </Button>
              </div>
            </li>
          );
        })}
      </ul>

      <PdfPreviewDialog
        open={open !== null}
        onOpenChange={(o) => !o && setOpen(null)}
        pdfUrl={open ? priceListUrl(open.path) : null}
        filename={open ? `${open.title} – Price list 2027` : ""}
        title={open ? `${open.title} price list` : undefined}
      />
    </section>
  );
}
