"use server";

import { revalidatePath } from "next/cache";

import { getAdminContext } from "@/lib/auth/require-admin";
import { isPeriod } from "@/lib/applications/validation";
import { DURATION_COLUMNS, normalizeDurations, type MembershipDuration } from "@/lib/memberships/durations";

export type DurationsResult = { ok: true; durations: MembershipDuration[] } | { ok: false; message: string };

/**
 * Saves which durations are offered and their order (admins only).
 * The database allows only is_active / sort_order to change, only for active
 * approved admins (RLS + column grants), and stamps who changed them.
 */
export async function saveDurationsAction(
  changes: Array<{ code: string; is_active: boolean; sort_order: number }>,
): Promise<DurationsResult> {
  const ctx = await getAdminContext();
  if (!ctx) return { ok: false, message: "Admin access is required." };
  if (
    !Array.isArray(changes) ||
    changes.length === 0 ||
    changes.length > 12 ||
    !changes.every((c) => isPeriod(c?.code) && typeof c.is_active === "boolean" && Number.isInteger(c.sort_order) && c.sort_order >= 0 && c.sort_order <= 1000)
  ) {
    return { ok: false, message: "Invalid durations." };
  }
  if (!changes.some((c) => c.is_active)) return { ok: false, message: "Keep at least one duration visible." };

  for (const c of changes) {
    const { error } = await ctx.supabase
      .from("membership_durations")
      .update({ is_active: c.is_active, sort_order: c.sort_order })
      .eq("code", c.code);
    if (error) {
      console.error("[durations] update failed", error.code);
      return { ok: false, message: "The durations couldn’t be saved. Try again." };
    }
  }

  const { data, error } = await ctx.supabase.from("membership_durations").select(DURATION_COLUMNS).order("sort_order");
  if (error) return { ok: false, message: "Saved, but the list couldn’t be reloaded." };
  revalidatePath("/dashboard/applications");
  revalidatePath("/application-form");
  return { ok: true, durations: normalizeDurations(data) };
}
