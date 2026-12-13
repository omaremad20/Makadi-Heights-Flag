import "server-only";

import { createClient } from "@/lib/supabase/server";
import { DURATION_COLUMNS, normalizeDurations, type MembershipDuration } from "@/lib/memberships/durations";

/** Durations in the admins' order. Readable by everyone (RLS: select using true). */
export async function getMembershipDurations(): Promise<MembershipDuration[]> {
  const supabase = await createClient();
  const { data, error } = await supabase.from("membership_durations").select(DURATION_COLUMNS).order("sort_order");
  if (error) throw new Error(`durations read failed: ${error.code}`);
  return normalizeDurations(data);
}
