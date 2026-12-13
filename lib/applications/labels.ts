import { MEMBERSHIP_TYPE_LABELS, PERIOD_LABELS, USER_TYPE_LABELS } from "@/lib/applications/form-schema";
import type { AdditionalPersonRow, ApplicationRow } from "@/lib/applications/types";
import { isPeriod, membershipEndDate } from "@/lib/applications/validation";

/** Display helpers for values stored in the database (tolerate unknown/legacy values). */
export function periodLabel(v: string | null | undefined): string {
  return (v && PERIOD_LABELS[v as keyof typeof PERIOD_LABELS]) || v || "—";
}
export function membershipLabel(v: string | null | undefined): string {
  return (v && MEMBERSHIP_TYPE_LABELS[v as keyof typeof MEMBERSHIP_TYPE_LABELS]) || v || "—";
}
export function userTypeLabel(v: string | null | undefined): string {
  return (v && USER_TYPE_LABELS[v as keyof typeof USER_TYPE_LABELS]) || v || "—";
}

const DATE_FMT = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Africa/Cairo",
  day: "2-digit",
  month: "short",
  year: "numeric",
});
const DATETIME_FMT = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Africa/Cairo",
  day: "2-digit",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

const DAY_FMT = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "2-digit", month: "short", year: "numeric" });

/** Formats a calendar date ("YYYY-MM-DD"); no time zone shift. */
export function formatDay(day: string | null | undefined): string {
  return day ? DAY_FMT.format(new Date(`${day}T00:00:00Z`)) : "—";
}

/** "01 Mar 2027 → 31 Mar 2027", or "—" without a start date. */
export function dateRangeLabel(start: string | null | undefined, period: string | null | undefined): string {
  if (!start || !isPeriod(period)) return "—";
  return `${formatDay(start)} → ${formatDay(membershipEndDate(start, period))}`;
}

/** Effective membership of an additional person (missing keys = same as the pack). */
export function effectivePerson(app: Pick<ApplicationRow, "period" | "membership_type" | "start_date">, p: AdditionalPersonRow) {
  return {
    period: p.period ?? app.period,
    membership_type: p.membership_type ?? app.membership_type,
    start_date: p.start_date ?? app.start_date,
  };
}

/** "Sara Ahmed (Clubhouse Only, Week)" for exports and summaries. */
export function personSummary(app: Pick<ApplicationRow, "period" | "membership_type" | "start_date">, p: AdditionalPersonRow): string {
  const e = effectivePerson(app, p);
  return `${p.name} (${membershipLabel(e.membership_type)}, ${periodLabel(e.period)})`;
}

/** Dates are always shown in Cairo time, the community's time zone. */
export function formatDate(iso: string | null | undefined): string {
  return iso ? DATE_FMT.format(new Date(iso)) : "—";
}
export function formatDateTime(iso: string | null | undefined): string {
  return iso ? DATETIME_FMT.format(new Date(iso)) : "—";
}

export const FIELD_LABELS: Record<string, string> = {
  period: "Period",
  membership_type: "Membership",
  user_type: "Applicant type",
  full_name: "Full name",
  unit_number: "Unit",
  mobile: "Mobile",
  email: "Email",
  nationality: "Nationality",
  start_date: "From",
  additional_only: "Additional-only pricing",
  partner_name: "Partner name",
  partner_nationality: "Partner nationality",
  partner_mobile: "Partner mobile",
  partner_email: "Partner email",
  additional_persons: "Additional people",
  persons_count: "People",
  status: "Status",
};
