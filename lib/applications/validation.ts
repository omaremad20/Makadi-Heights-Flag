/**
 * Validation + normalization for membership applications, shared by the public
 * form, the dashboard forms, the API route and the server actions.
 *
 * Mirrors the PostgreSQL CHECK constraints and the membership rules enforced by
 * the applications_validate_membership trigger (migration
 * 20261213120000_memberships_per_person_pricing.sql). The database remains the
 * final authority; this layer gives friendly, field-level errors first.
 *
 * Membership rules:
 *   1 person ............ pack for one, no additional persons.
 *   2+ persons .......... applicant + partner are the pack for two (same type,
 *                         period and dates as the application).
 *   additional person ... period <= pack period, the pack's type (a Clubhouse &
 *                         Beach pack covers every type), dates inside the pack's dates (admin-only overrides).
 *   additional_only ..... admin-only: every person at the additional rate,
 *                         no pack rules.
 *
 * No third-party dependencies.
 */

export const PERIODS = ["week", "10-days", "month", "3months", "6months", "1year"] as const;
// 'tenant-vistior' is spelled exactly as in the database enum.
export const USER_TYPES = ["owner", "tenant-vistior", "non-makadi-resident"] as const;
export const MEMBERSHIP_TYPES = ["clubhouse_only", "beach_only", "clubhouse_and_beach"] as const;

/** Mirrors applications_additional_persons_bound_chk in the database. */
export const MAX_ADDITIONAL_PERSONS = 20;
export const MAX_TOTAL_HEADCOUNT = 22;

export type Period = (typeof PERIODS)[number];
export type UserType = (typeof USER_TYPES)[number];
export type MembershipType = (typeof MEMBERSHIP_TYPES)[number];

export function isPeriod(v: unknown): v is Period {
  return typeof v === "string" && (PERIODS as readonly string[]).includes(v);
}
export function isMembershipType(v: unknown): v is MembershipType {
  return typeof v === "string" && (MEMBERSHIP_TYPES as readonly string[]).includes(v);
}

/** Who is filling the form. Only admins may use per-person overrides and additional_only. */
export type FormMode = "public" | "employee" | "admin";

export interface AdditionalPerson {
  name: string;
  /** Omitted = same as the application (pack). Admin only. */
  period?: Period;
  membership_type?: MembershipType;
  start_date?: string;
}

export interface ApplicationInput {
  period: Period;
  membership_type: MembershipType;
  user_type: UserType | null;
  full_name: string;
  unit_number: string;
  start_date: string | null;
  partner_name: string | null;
  additional_persons: AdditionalPerson[] | null;
  additional_only: boolean;
}

export type ValidationResult =
  | { ok: true; value: ApplicationInput }
  | { ok: false; errors: Record<string, string> };

// ------------------------------------------------------------------ durations

/** Duration lengths, fixed in the database (membership_durations.duration). */
const PERIOD_LENGTH: Record<Period, { days?: number; months?: number }> = {
  week: { days: 7 },
  "10-days": { days: 10 },
  month: { months: 1 },
  "3months": { months: 3 },
  "6months": { months: 6 },
  "1year": { months: 12 },
};

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Parses "YYYY-MM-DD" as a UTC calendar date. Null when malformed or impossible (e.g. 2027-02-30). */
export function parseIsoDate(s: string | null | undefined): Date | null {
  const m = s ? ISO_DATE_RE.exec(s) : null;
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toISOString().slice(0, 10) === s ? d : null;
}

function toIso(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** Same as PostgreSQL `date + interval`: adding months clamps to the last day of the month. */
function addLength(d: Date, period: Period): Date {
  const { days = 0, months = 0 } = PERIOD_LENGTH[period];
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + months;
  const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const out = new Date(Date.UTC(y, m, Math.min(d.getUTCDate(), lastDay)));
  out.setUTCDate(out.getUTCDate() + days);
  return out;
}

/** Inclusive end date ("To"): a week starting 2027-01-01 ends 2027-01-07. */
export function membershipEndDate(start: string | null | undefined, period: Period): string | null {
  const d = parseIsoDate(start);
  if (!d) return null;
  const end = addLength(d, period);
  end.setUTCDate(end.getUTCDate() - 1);
  return toIso(end);
}

/** Length in days measured from a fixed date (same as public.app_period_days). */
export function periodDays(period: Period): number {
  const from = new Date(Date.UTC(2026, 0, 1));
  return Math.round((addLength(from, period).getTime() - from.getTime()) / 86_400_000);
}

/**
 * Whether an additional person of `type` can join a pack of `packType`.
 * Clubhouse Only and Beach Only do not include each other.
 */
export function membershipCovers(packType: MembershipType, type: MembershipType): boolean {
  return type === packType || packType === "clubhouse_and_beach";
}

// ------------------------------------------------------------------ field rules

// Latin letters: ASCII, Latin-1 Supplement, Latin Extended-A/B, Latin Extended
// Additional (precomposed diacritics). Arabic and other scripts are not in the class.
const L = "A-Za-z\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u024F\\u1E00-\\u1EFF";
const NAME_RE = new RegExp(`^[${L}]+([ '’-][${L}]+)*$`);
const PERSON_NAME2_RE = new RegExp(`^[${L}]+(['’-][${L}]+)* [${L}]+(['’-][${L}]+)*$`);
const CONTROL_RE = /\p{Cc}/u;

const ALLOWED_KEYS = new Set([
  "period",
  "membership_type",
  "user_type",
  "full_name",
  "unit_number",
  "start_date",
  "partner_name",
  "additional_persons",
  "additional_only",
]);
const PERSON_KEYS = new Set(["name", "period", "membership_type", "start_date"]);

class FieldError extends Error {
  code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

/** trim; blank -> null. Non-strings are rejected (never coerced). */
function text(v: unknown, collapse = false): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string") throw new FieldError("invalid_type");
  const t = collapse ? v.replace(/\s+/g, " ").trim() : v.trim();
  return t === "" ? null : t;
}

function required(v: string | null): string {
  if (v === null) throw new FieldError("required");
  return v;
}

function name(v: string, min: number, max: number): string {
  if (v.length < min || v.length > max) throw new FieldError("length");
  if (!NAME_RE.test(v)) throw new FieldError("latin_name_only");
  return v;
}

function plain(v: string, min: number, max: number): string {
  if (v.length < min || v.length > max || CONTROL_RE.test(v)) throw new FieldError("length");
  return v;
}

function oneOf<T extends string>(v: string | null, values: readonly T[]): T | undefined {
  if (v === null) return undefined;
  if (!(values as readonly string[]).includes(v)) throw new FieldError("invalid_value");
  return v as T;
}

export interface ValidateOptions {
  mode: FormMode;
  /** Durations that may be chosen for NEW applications. Omit to skip the check (edits). */
  activePeriods?: readonly Period[];
  /** Require the From date (all new applications). */
  requireStartDate?: boolean;
}

export function validateApplication(body: unknown, options: ValidateOptions): ValidationResult {
  const errors: Record<string, string> = {};
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, errors: { _: "payload_must_be_object" } };
  }
  const src = body as Record<string, unknown>;
  const isAdmin = options.mode === "admin";

  // Strict contract: status, audit fields, ids, timestamps... are rejected, never ignored.
  for (const k of Object.keys(src)) {
    if (!ALLOWED_KEYS.has(k)) errors[k] = "unknown_field";
  }

  const run = <T>(field: string, fn: () => T): T | undefined => {
    try {
      return fn();
    } catch (e) {
      errors[field] = e instanceof FieldError ? e.code : "invalid";
      return undefined;
    }
  };

  const period = run("period", () => oneOf(required(text(src.period)), PERIODS));
  const membership_type = run("membership_type", () => oneOf(required(text(src.membership_type)), MEMBERSHIP_TYPES));
  const user_type = run("user_type", () => oneOf(text(src.user_type), USER_TYPES) ?? null);
  const full_name = run("full_name", () => name(required(text(src.full_name, true)), 3, 64));
  const unit_number = run("unit_number", () => plain(required(text(src.unit_number)), 3, 32));
  const partner_name = run("partner_name", () => {
    const t = text(src.partner_name, true);
    return t === null ? null : name(t, 3, 64);
  });
  const start_date = run("start_date", () => {
    const t = text(src.start_date);
    if (t === null) {
      if (options.requireStartDate) throw new FieldError("required");
      return null;
    }
    if (!parseIsoDate(t)) throw new FieldError("invalid_date");
    return t;
  });

  let additional_only = false;
  if (src.additional_only !== undefined && src.additional_only !== null) {
    if (typeof src.additional_only !== "boolean") errors.additional_only = "invalid_type";
    else if (src.additional_only && !isAdmin) errors.additional_only = "admin_only";
    else additional_only = src.additional_only;
  }

  if (period && options.activePeriods && !options.activePeriods.includes(period)) {
    errors.period = "unavailable_period";
  }

  let additional_persons: AdditionalPerson[] | null = null;
  const ap = src.additional_persons;
  if (ap !== undefined && ap !== null) {
    if (!Array.isArray(ap)) {
      errors.additional_persons = "must_be_array";
    } else if (ap.length > MAX_ADDITIONAL_PERSONS) {
      // Checked before any per-entry work so oversized input is rejected cheaply.
      errors.additional_persons = "too_many";
    } else if (ap.length > 0) {
      const out: AdditionalPerson[] = [];
      ap.forEach((e, i) => {
        const f = `additional_persons[${i}]`;
        if (typeof e !== "object" || e === null || Array.isArray(e)) {
          errors[f] = "must_be_object";
          return;
        }
        const o = e as Record<string, unknown>;
        for (const k of Object.keys(o)) if (!PERSON_KEYS.has(k)) errors[`${f}.${k}`] = "unknown_field";

        const n = run(`${f}.name`, () => {
          const t = required(text(o.name, true));
          if (t.length < 3 || t.length > 32) throw new FieldError("length");
          if (!PERSON_NAME2_RE.test(t)) throw new FieldError("two_latin_name_parts_required");
          return t;
        });
        const p = run(`${f}.period`, () => oneOf(text(o.period), PERIODS));
        const t = run(`${f}.membership_type`, () => oneOf(text(o.membership_type), MEMBERSHIP_TYPES));
        const s = run(`${f}.start_date`, () => {
          const v = text(o.start_date);
          if (v !== null && !parseIsoDate(v)) throw new FieldError("invalid_date");
          return v ?? undefined;
        });
        const overrides = Boolean(p || t || s);
        if (overrides && !isAdmin) errors[f] = "admin_only";
        if (p && options.activePeriods && !options.activePeriods.includes(p)) errors[`${f}.period`] = "unavailable_period";

        if (n !== undefined) {
          out.push({
            name: n,
            // An override equal to the pack value is dropped: "same as the pack".
            ...(p && p !== period ? { period: p } : {}),
            ...(t && t !== membership_type ? { membership_type: t } : {}),
            ...(s && s !== start_date ? { start_date: s } : {}),
          });
        }
      });
      additional_persons = out;
    }
  }

  const headcount = 1 + (partner_name ? 1 : 0) + (additional_persons?.length ?? 0);
  if (headcount > MAX_TOTAL_HEADCOUNT) errors.additional_persons = "too_many_people";

  // Membership rules (same as the database trigger).
  if (period && membership_type && additional_persons && !additional_only) {
    if (!partner_name) errors.partner_name = "pack_for_two_required";
    const packEnd = membershipEndDate(start_date, period);
    additional_persons.forEach((person, i) => {
      const f = `additional_persons[${i}]`;
      const pPeriod = person.period ?? period;
      const pType = person.membership_type ?? membership_type;
      if (periodDays(pPeriod) > periodDays(period)) errors[`${f}.period`] = "additional_period_longer_than_pack";
      if (!membershipCovers(membership_type, pType))
        errors[`${f}.membership_type`] = "additional_type_higher_than_pack";
      const pStart = person.start_date ?? start_date;
      const pEnd = membershipEndDate(pStart, pPeriod);
      if (start_date && pStart && packEnd && pEnd && (pStart < start_date || pEnd > packEnd)) {
        errors[`${f}.start_date`] = "additional_dates_outside_pack";
      }
    });
  }
  if (!start_date && additional_persons?.some((p) => p.start_date)) errors.start_date = "required";

  if (Object.keys(errors).length > 0) return { ok: false, errors };

  return {
    ok: true,
    value: {
      period: period!,
      membership_type: membership_type!,
      user_type: user_type ?? null,
      full_name: full_name!,
      unit_number: unit_number!,
      start_date: start_date ?? null,
      partner_name: partner_name ?? null,
      additional_persons,
      additional_only,
    },
  };
}
