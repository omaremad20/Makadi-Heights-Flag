import { getGuestClient } from "@/lib/supabase/guest-client";
import { databaseRuleMessage } from "@/lib/applications/form-schema";
import type { MembershipType, Period } from "@/lib/applications/validation";

export type QuoteLineKind = "pack_for_one" | "pack_for_two" | "additional";

export interface QuoteLine {
  kind: QuoteLineKind;
  membership_type: MembershipType;
  period: Period;
  quantity: number;
  unit_price: number;
  amount: number;
}

/** Result of public.calculate_membership_quote (the single source of truth for prices). */
export interface Quote {
  people: number;
  lines: QuoteLine[];
  base_price: number;
  vat_rate: number;
  vat_amount: number;
  total_price: number;
}

export const CURRENT_SEASON = 2027;

export interface QuoteRequest {
  membershipType: MembershipType;
  period: Period;
  hasPartner: boolean;
  /** One entry per additional person; omitted keys = same as the pack. */
  additional: Array<{ period?: Period | ""; membership_type?: MembershipType | "" }>;
  additionalOnly?: boolean;
  seasonYear?: number;
}

export type QuoteResult = { ok: true; quote: Quote } | { ok: false; message: string };

function toQuote(raw: Record<string, unknown>): Quote {
  const lines = (Array.isArray(raw.lines) ? raw.lines : []) as Array<Record<string, unknown>>;
  return {
    people: Number(raw.people),
    lines: lines.map((l) => ({
      kind: l.kind as QuoteLineKind,
      membership_type: l.membership_type as MembershipType,
      period: l.period as Period,
      quantity: Number(l.quantity),
      unit_price: Number(l.unit_price),
      amount: Number(l.amount),
    })),
    base_price: Number(raw.base_price),
    vat_rate: Number(raw.vat_rate),
    vat_amount: Number(raw.vat_amount),
    total_price: Number(raw.total_price),
  };
}

/** Prices a membership with the database rules (runs as anon; no session needed). */
export async function fetchQuote(req: QuoteRequest): Promise<QuoteResult> {
  try {
    const { data, error } = await getGuestClient().rpc("calculate_membership_quote", {
      p_membership_type: req.membershipType,
      p_period: req.period,
      p_has_partner: req.hasPartner,
      p_additional: req.additional.map((p) => ({
        ...(p.period ? { period: p.period } : {}),
        ...(p.membership_type ? { membership_type: p.membership_type } : {}),
      })),
      p_additional_only: Boolean(req.additionalOnly),
      p_season_year: req.seasonYear ?? CURRENT_SEASON,
    });
    if (error) {
      return {
        ok: false,
        message:
          databaseRuleMessage(error.message) ??
          (error.message === "no_price"
            ? "Pricing is unavailable for this combination."
            : "Unable to calculate the price right now."),
      };
    }
    return { ok: true, quote: toQuote(data as Record<string, unknown>) };
  } catch {
    return { ok: false, message: "Network error while calculating the price." };
  }
}

const EGP = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function formatEgp(value: number): string {
  return `${EGP.format(value)} EGP`;
}
