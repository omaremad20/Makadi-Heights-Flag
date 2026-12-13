"use client";

import { useEffect, useState } from "react";

import { fetchQuote, type Quote, type QuoteRequest, type QuoteResult } from "@/lib/memberships/quote";

export type QuoteState =
  | { status: "idle" }
  | { status: "loading"; last: Quote | null }
  | { status: "ready"; quote: Quote }
  | { status: "error"; message: string };

/**
 * Live price from the database (calculate_membership_quote), debounced.
 * Pass null to clear (e.g. while required inputs are missing). While a new
 * price loads, the previous one stays visible (dimmed) to avoid flicker.
 */
export function useQuote(request: QuoteRequest | null, delayMs = 250): QuoteState {
  const key = request ? JSON.stringify(request) : null;
  const [result, setResult] = useState<{ key: string; res: QuoteResult } | null>(null);

  useEffect(() => {
    if (!key) return;
    let active = true;
    const timer = setTimeout(async () => {
      const res = await fetchQuote(JSON.parse(key) as QuoteRequest);
      if (active) setResult({ key, res });
    }, delayMs);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [key, delayMs]);

  if (!key) return { status: "idle" };
  if (result?.key === key) return result.res.ok ? { status: "ready", quote: result.res.quote } : { status: "error", message: result.res.message };
  return { status: "loading", last: result?.res.ok ? result.res.quote : null };
}
