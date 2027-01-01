import { z } from "zod";

import {
  MAX_ADDITIONAL_PERSONS,
  MAX_TOTAL_HEADCOUNT,
  MEMBERSHIP_TYPES,
  PERIODS,
  USER_TYPES,
  validateApplication,
  type FormMode,
  type MembershipType,
  type Period,
  type UserType,
  type ValidateOptions,
} from "@/lib/applications/validation";

/** Human-readable labels. The submitted values are the exact database enum values. */
export const PERIOD_LABELS: Record<Period, string> = {
  week: "Week",
  "10-days": "10 Days",
  month: "1 Month",
  "3months": "3 Months",
  "6months": "6 Months",
  "1year": "1 Year",
};

export const MEMBERSHIP_TYPE_LABELS: Record<MembershipType, string> = {
  clubhouse_only: "Clubhouse Only",
  beach_only: "Beach Only",
  clubhouse_and_beach: "Clubhouse & Beach",
};

/** Short labels for tight places (PDF notes, tables). */
export const MEMBERSHIP_TYPE_SHORT: Record<MembershipType, string> = {
  clubhouse_only: "Clubhouse",
  beach_only: "Beach",
  clubhouse_and_beach: "C&B",
};

export const USER_TYPE_LABELS: Record<UserType, string> = {
  owner: "Owner",
  "tenant-vistior": "Tenant / Visitor", // value spelled exactly as in the database enum
  "non-makadi-resident": "Non-Makadi resident",
};

/**
 * Form state is all strings/booleans (what inputs produce). The rules live in
 * lib/applications/validation.ts (mirrors the database), so Zod only
 * delegates to it. One rule set, no drift.
 */
const personSchema = z.object({
  /** Database person id. Only used when editing; never sent by the create forms. */
  id: z.string().optional(),
  name: z.string(),
  /** "" = same as the pack. Admin only. */
  period: z.union([z.enum(PERIODS), z.literal("")]),
  membership_type: z.union([z.enum(MEMBERSHIP_TYPES), z.literal("")]),
  start_date: z.string(),
});

const baseSchema = z.object({
  period: z.enum(PERIODS),
  membership_type: z.enum(MEMBERSHIP_TYPES),
  user_type: z.union([z.enum(USER_TYPES), z.literal("")]),
  start_date: z.string(),
  full_name: z.string(),
  unit_number: z.string(),
  has_partner: z.boolean(),
  partner_name: z.string(),
  additional_only: z.boolean(),
  additional_persons: z.array(personSchema),
});

export type ApplicationFormValues = z.infer<typeof baseSchema>;
export type PersonFormValues = z.infer<typeof personSchema>;

export const EMPTY_PERSON: PersonFormValues = { name: "", period: "", membership_type: "", start_date: "" };

export function createApplicationFormSchema(options: ValidateOptions) {
  return baseSchema.superRefine((values, ctx) => {
    const result = validateApplication(toApplicationPayload(values), options);
    const errors: Record<string, string> = result.ok ? {} : { ...result.errors };
    if (values.has_partner && values.partner_name.trim() === "") errors.partner_name = "required";
    for (const [field, code] of Object.entries(errors)) {
      ctx.addIssue({ code: "custom", path: toPath(field), message: messageFor(field, code) });
    }
  });
}

/** Form values -> the payload validateApplication() (and the server) expects. */
export function toApplicationPayload(v: ApplicationFormValues) {
  const partner = v.has_partner ? v.partner_name : "";
  return {
    period: v.period,
    membership_type: v.membership_type,
    user_type: v.user_type === "" ? null : v.user_type,
    full_name: v.full_name,
    unit_number: v.unit_number,
    start_date: v.start_date,
    partner_name: partner,
    additional_only: v.additional_only,
    // An empty list becomes null inside validateApplication (the DB rejects `[]`).
    additional_persons: v.additional_persons.map((p) => ({
      name: p.name,
      ...(p.period ? { period: p.period } : {}),
      ...(p.membership_type ? { membership_type: p.membership_type } : {}),
      ...(p.start_date ? { start_date: p.start_date } : {}),
    })),
  };
}

export function schemaOptionsFor(mode: FormMode, activePeriods?: readonly Period[]): ValidateOptions {
  return { mode, activePeriods, requireStartDate: true };
}

const PERSON_PATH = /^additional_persons\[(\d+)\](?:\.(name|period|membership_type|start_date))?$/;

function toPath(field: string): (string | number)[] {
  const m = PERSON_PATH.exec(field);
  if (m) return m[2] ? ["additional_persons", Number(m[1]), m[2]] : ["additional_persons", Number(m[1])];
  return field === "_" ? [] : [field];
}

// [min, max] lengths, matching validation.ts.
const LIMITS: Record<string, [number, number]> = {
  full_name: [3, 64],
  partner_name: [3, 64],
  unit_number: [3, 32],
  "person.name": [3, 32],
};

export function messageFor(field: string, code: string): string {
  switch (code) {
    case "required":
      return field === "start_date" ? "Choose the start date." : "This field is required.";
    case "length": {
      const [min, max] = LIMITS[field.replace(/^additional_persons\[\d+\]\./, "person.")] ?? [1, 64];
      return min <= 1 ? `Use ${max} characters or fewer.` : `Use ${min} to ${max} characters.`;
    }
    case "latin_name_only":
      return "Use Latin letters only. Spaces, hyphens and apostrophes are allowed.";
    case "two_latin_name_parts_required":
      return "Enter a first and last name in Latin letters, for example “Sara Ahmed”.";
    case "invalid_date":
      return "Enter a valid date.";
    case "unavailable_period":
      return "This membership duration is currently unavailable.";
    case "pack_for_two_required":
      return "Additional people need a pack for two: add the partner first.";
    case "additional_period_longer_than_pack":
      return "An additional person’s duration can’t be longer than the pack’s.";
    case "additional_type_higher_than_pack":
      return "Additional people take the pack’s membership; only a Clubhouse & Beach pack can include other types.";
    case "additional_dates_outside_pack":
      return "These dates must fall inside the pack’s dates.";
    case "admin_only":
      return "Only admins can change this.";
    case "too_many":
      return `You can add up to ${MAX_ADDITIONAL_PERSONS} additional people.`;
    case "too_many_people":
      return `Total headcount cannot exceed ${MAX_TOTAL_HEADCOUNT} people.`;
    case "invalid_value":
      return "Choose one of the available options.";
    default:
      return "Check this value and try again.";
  }
}

/** Maps a database rule code (PT422 message) to a user-facing sentence. */
export function databaseRuleMessage(code: string | undefined | null): string | null {
  switch (code) {
    case "pack_for_two_required":
    case "additional_period_longer_than_pack":
    case "additional_type_higher_than_pack":
    case "additional_dates_outside_pack":
      return messageFor("", code);
    case "period_unavailable":
      return messageFor("", "unavailable_period");
    case "start_date_required":
      return "Choose the start date.";
    default:
      return null;
  }
}
