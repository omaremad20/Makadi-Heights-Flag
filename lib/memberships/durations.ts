import { PERIODS, type Period } from "@/lib/applications/validation";

/** A row of public.membership_durations (admins control visibility and order). */
export interface MembershipDuration {
  code: Period;
  label: string;
  sort_order: number;
  is_active: boolean;
}

export const DURATION_COLUMNS = "code, label, sort_order, is_active";

/** Keeps only known codes, ordered as the admins arranged them. */
export function normalizeDurations(rows: unknown): MembershipDuration[] {
  if (!Array.isArray(rows)) return [];
  return rows
    .filter((r): r is MembershipDuration => (PERIODS as readonly string[]).includes((r as MembershipDuration)?.code))
    .map((r) => ({ code: r.code, label: r.label, sort_order: Number(r.sort_order), is_active: Boolean(r.is_active) }))
    .sort((a, b) => a.sort_order - b.sort_order);
}

export function activePeriods(durations: readonly MembershipDuration[]): Period[] {
  return durations.filter((d) => d.is_active).map((d) => d.code);
}
