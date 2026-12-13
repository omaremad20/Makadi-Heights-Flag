"use client";

import { AlertCircle, LoaderCircle } from "lucide-react";

import type { QuoteState } from "@/hooks/use-quote";
import { formatEgp, type Quote } from "@/lib/memberships/quote";
import { quoteLineLabel } from "@/lib/memberships/summary";
import { cn } from "@/lib/utils";

function QuoteTable({ quote, dimmed }: { quote: Quote; dimmed?: boolean }) {
  return (
    <div className={cn("space-y-3 transition-opacity", dimmed && "opacity-60")}>
      <ul className="divide-y rounded-lg border bg-white text-sm">
        {quote.lines.map((line) => (
          <li key={`${line.kind}-${line.membership_type}-${line.period}`} className="flex items-center justify-between gap-3 px-3 py-2">
            <span className="text-neutral-700">{quoteLineLabel(line)}</span>
            <span className="shrink-0 tabular-nums font-medium text-neutral-900">{formatEgp(line.amount)}</span>
          </li>
        ))}
      </ul>
      <dl className="grid grid-cols-3 gap-2 text-sm">
        <div className="rounded-lg border bg-white p-2.5">
          <dt className="text-[11px] text-neutral-500">Before VAT</dt>
          <dd className="font-semibold tabular-nums">{formatEgp(quote.base_price)}</dd>
        </div>
        <div className="rounded-lg border bg-white p-2.5">
          <dt className="text-[11px] text-neutral-500">VAT {Math.round(quote.vat_rate * 100)}%</dt>
          <dd className="font-semibold tabular-nums">{formatEgp(quote.vat_amount)}</dd>
        </div>
        <div className="rounded-lg border border-brand-primary/40 bg-brand-primary/10 p-2.5">
          <dt className="text-[11px] font-bold text-brand-secondary">Total</dt>
          <dd className="font-bold tabular-nums text-brand-secondary">{formatEgp(quote.total_price)}</dd>
        </div>
      </dl>
    </div>
  );
}

/** Price breakdown for a useQuote() state: one line per priced group, then totals. */
export function QuoteSummary({ state, emptyText }: { state: QuoteState; emptyText?: string }) {
  if (state.status === "ready") return <QuoteTable quote={state.quote} />;
  if (state.status === "loading") {
    return state.last ? (
      <QuoteTable quote={state.last} dimmed />
    ) : (
      <p className="flex items-center gap-2 py-2 text-xs text-neutral-600" role="status">
        <LoaderCircle className="size-4 animate-spin text-brand-secondary" aria-hidden />
        Calculating the price…
      </p>
    );
  }
  if (state.status === "error") {
    return (
      <p role="alert" className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
        <AlertCircle className="mt-0.5 size-4 shrink-0 text-amber-600" aria-hidden />
        {state.message}
      </p>
    );
  }
  return <p className="text-xs text-neutral-500">{emptyText ?? "Choose the membership and duration to see the price."}</p>;
}
