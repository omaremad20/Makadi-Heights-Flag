/**
 * Mirrors public.app_requires_rereview() (migration 20261213120000) so the edit
 * form can WARN before saving. The database trigger is the only authority:
 * this function never decides the stored status.
 */

export interface RereviewPerson {
  id: string | null;
  /** null = same as the pack */
  period: string | null;
  membership_type: string | null;
  start_date: string | null;
}

export interface RereviewSnapshot {
  status: string;
  period: string;
  membership_type: string | null;
  user_type: string | null;
  unit_number: string;
  partner_name: string | null;
  start_date: string | null;
  additional_only: boolean;
  additional_persons: RereviewPerson[];
}

export function wouldRequireRereview(before: RereviewSnapshot, after: RereviewSnapshot): boolean {
  if (before.status !== "approved") return false;
  const ids = (list: RereviewPerson[]) =>
    list
      .map((p) => p.id ?? "new")
      .sort()
      .join("|");
  const memberships = (list: RereviewPerson[]) =>
    list
      .map((p) => [p.id ?? "new", p.period ?? "", p.membership_type ?? "", p.start_date ?? ""].join(","))
      .sort()
      .join("|");
  const headcount = (s: RereviewSnapshot) => 1 + (s.partner_name ? 1 : 0) + s.additional_persons.length;

  return (
    before.period !== after.period ||
    (before.membership_type ?? null) !== (after.membership_type ?? null) ||
    (before.user_type ?? null) !== (after.user_type ?? null) ||
    before.unit_number !== after.unit_number ||
    (before.start_date ?? null) !== (after.start_date ?? null) ||
    before.additional_only !== after.additional_only ||
    headcount(before) !== headcount(after) ||
    Boolean(before.partner_name) !== Boolean(after.partner_name) ||
    ids(before.additional_persons) !== ids(after.additional_persons) ||
    memberships(before.additional_persons) !== memberships(after.additional_persons)
  );
}
