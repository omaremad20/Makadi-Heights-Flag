import { MEMBERSHIP_TYPE_SHORT, PERIOD_LABELS } from "@/lib/applications/form-schema";
import type { Quote, QuoteLine } from "@/lib/memberships/quote";

const KIND_LABEL: Record<QuoteLine["kind"], string> = {
  pack_for_one: "Pack for 1",
  pack_for_two: "Pack for 2",
  additional: "Additional",
};

/** "2 × C&B · 1 Month (Pack for 2)" — one entry per priced group. */
export function quoteLineLabel(line: QuoteLine): string {
  // A pack for two is one priced unit covering two people.
  const people = line.kind === "pack_for_two" ? 2 * line.quantity : line.quantity;
  return `${people} × ${MEMBERSHIP_TYPE_SHORT[line.membership_type]} · ${PERIOD_LABELS[line.period]} (${KIND_LABEL[line.kind]})`;
}

export function quoteSummaryLines(quote: Quote): string[] {
  return quote.lines.map(quoteLineLabel);
}
