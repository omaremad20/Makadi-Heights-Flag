"use server";

import { revalidatePath } from "next/cache";

import { toSubmittedApplication, type SubmittedApplication } from "@/lib/applications/api-types";
import {
  createApplicationFormSchema,
  databaseRuleMessage,
  schemaOptionsFor,
  toApplicationPayload,
} from "@/lib/applications/form-schema";
import { validateApplication } from "@/lib/applications/validation";
import { getStaffContext } from "@/lib/auth/require-staff";
import { activePeriods, DURATION_COLUMNS, normalizeDurations } from "@/lib/memberships/durations";
import { isUuid } from "@/lib/photos/validation";

export type StaffCreateResult =
  | { ok: true; application: SubmittedApplication }
  | { ok: false; message: string; fieldErrors?: Record<string, string>; rotateKey: boolean };

/**
 * Creates an application from the dashboard (employees and admins).
 * Runs with the staff member's own session; staff_create_application()
 * re-checks the role and refuses admin-only options for employees.
 * `idempotencyKey` stays the same for retries so a lost response never
 * creates a duplicate; it is also the capability for the photo uploads.
 */
export async function createStaffApplicationAction(idempotencyKey: string, values: unknown): Promise<StaffCreateResult> {
  if (!isUuid(idempotencyKey)) return { ok: false, message: "Invalid request.", rotateKey: true };
  const ctx = await getStaffContext();
  if (!ctx) return { ok: false, message: "Your session has ended. Sign in again.", rotateKey: false };

  const { data: rows, error: durErr } = await ctx.supabase.from("membership_durations").select(DURATION_COLUMNS);
  if (durErr) return { ok: false, message: "The application couldn’t be saved. Try again.", rotateKey: false };

  const options = schemaOptionsFor(ctx.isAdmin ? "admin" : "employee", activePeriods(normalizeDurations(rows)));
  const parsed = createApplicationFormSchema(options).safeParse(values);
  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path.join(".");
      if (!(key in fieldErrors)) fieldErrors[key] = issue.message;
    }
    return { ok: false, message: "Some details need attention.", fieldErrors, rotateKey: true };
  }
  const checked = validateApplication(toApplicationPayload(parsed.data), options);
  if (!checked.ok) return { ok: false, message: "Some details need attention.", rotateKey: true };

  const v = checked.value;
  const { data, error } = await ctx.supabase.rpc("staff_create_application", {
    p_idempotency_key: idempotencyKey.toLowerCase(),
    p_payload: {
      period: v.period,
      membership_type: v.membership_type,
      user_type: v.user_type,
      full_name: v.full_name,
      unit_number: v.unit_number,
      start_date: v.start_date,
      partner_name: v.partner_name,
      additional_persons: v.additional_persons,
      ...(ctx.isAdmin ? { additional_only: v.additional_only } : {}),
    },
  });

  if (error) {
    console.error("[applications] staff create failed", error.code, error.message);
    if (error.code === "42501") return { ok: false, message: "You don’t have permission for this.", rotateKey: true };
    if (error.code === "PT409")
      return { ok: false, message: "This form was already used. Reload the page to start a new application.", rotateKey: true };
    if (["PT422", "23514", "23502", "22P02"].includes(error.code)) {
      return {
        ok: false,
        message: databaseRuleMessage(error.message) ?? "Some details were not accepted. Check them and try again.",
        rotateKey: true,
      };
    }
    return { ok: false, message: "The application couldn’t be saved. Try again.", rotateKey: false };
  }

  revalidatePath("/dashboard/applications");
  return { ok: true, application: toSubmittedApplication(data as Record<string, unknown>) };
}
