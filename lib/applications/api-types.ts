/** Contract between the application forms and the server (API route / server actions). */
import type { MembershipType, Period } from "@/lib/applications/validation";

export interface SubmittedPerson {
  id: string;
  name: string;
  period?: Period;
  membership_type?: MembershipType;
  start_date?: string;
}

/** What the server returns after a successful (or replayed) submission. */
export interface SubmittedApplication {
  id: string;
  created_at: string;
  status: "pending" | "approved" | "rejected" | "cancelled";
  persons_count: number;
  partner_name: string | null;
  additional_persons: SubmittedPerson[] | null;
  start_date: string | null;
  end_date: string | null;
  additional_only: boolean;
}

/** Shapes the jsonb returned by submit_application / staff_create_application. */
export function toSubmittedApplication(row: Record<string, unknown>): SubmittedApplication {
  return {
    id: String(row.id),
    created_at: String(row.created_at),
    status: row.status as SubmittedApplication["status"],
    persons_count: Number(row.persons_count),
    partner_name: (row.partner_name as string | null) ?? null,
    additional_persons: (row.additional_persons as SubmittedPerson[] | null) ?? null,
    start_date: (row.start_date as string | null) ?? null,
    end_date: (row.end_date as string | null) ?? null,
    additional_only: Boolean(row.additional_only),
  };
}

export type SubmitApplicationResponse =
  | { ok: true; application: SubmittedApplication }
  | {
      ok: false;
      code:
        | "invalid_request"
        | "validation_failed"
        | "rate_limited"
        | "conflict"
        | "forbidden"
        | "unavailable";
      message: string;
      fieldErrors?: Record<string, string>;
      retryAfterSeconds?: number;
    };
