"use client";

import { CONTROL_CLASS, FormField, SELECT_CLASS } from "@/components/applications/form-field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { MEMBERSHIP_TYPE_LABELS } from "@/lib/applications/form-schema";
import { formatDay } from "@/lib/applications/labels";
import { MEMBERSHIP_TYPES, membershipEndDate, type MembershipType, type Period } from "@/lib/applications/validation";
import type { MembershipDuration } from "@/lib/memberships/durations";

const SAME = "__same";

/**
 * Duration picker fed by public.membership_durations (admins' order).
 * Hidden durations are left out, except the one already selected (editing an old application).
 * With `sameAsLabel`, an extra first option means "same as the pack" (value "").
 */
export function DurationSelect({
  id,
  label,
  value,
  onChange,
  onBlur,
  durations,
  error,
  required,
  sameAsLabel,
  className,
}: {
  id: string;
  label: string;
  value: Period | "";
  onChange: (value: Period | "") => void;
  onBlur?: () => void;
  durations: readonly MembershipDuration[];
  error?: string;
  required?: boolean;
  sameAsLabel?: string;
  className?: string;
}) {
  const options = durations.filter((d) => d.is_active || d.code === value);
  return (
    <FormField id={id} label={label} required={required} error={error} className={className}>
      {(a11y) => (
        <Select value={value || (sameAsLabel ? SAME : undefined)} onValueChange={(v) => onChange(v === SAME ? "" : (v as Period))}>
          <SelectTrigger {...a11y} onBlur={onBlur} className={SELECT_CLASS}>
            <SelectValue placeholder="Select duration" />
          </SelectTrigger>
          <SelectContent>
            {sameAsLabel && <SelectItem value={SAME}>{sameAsLabel}</SelectItem>}
            {options.map((d) => (
              <SelectItem key={d.code} value={d.code}>
                {d.label}
                {!d.is_active && <span className="ml-2 text-xs text-muted-foreground">(hidden)</span>}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
    </FormField>
  );
}

export function MembershipTypeSelect({
  id,
  label,
  value,
  onChange,
  onBlur,
  error,
  required,
  sameAsLabel,
  maxType,
  className,
}: {
  id: string;
  label: string;
  value: MembershipType | "";
  onChange: (value: MembershipType | "") => void;
  onBlur?: () => void;
  error?: string;
  required?: boolean;
  sameAsLabel?: string;
  /** Options above this type are disabled (additional people can't exceed the pack). */
  maxType?: MembershipType;
  className?: string;
}) {
  return (
    <FormField id={id} label={label} required={required} error={error} className={className}>
      {(a11y) => (
        <Select
          value={value || (sameAsLabel ? SAME : undefined)}
          onValueChange={(v) => onChange(v === SAME ? "" : (v as MembershipType))}
        >
          <SelectTrigger {...a11y} onBlur={onBlur} className={SELECT_CLASS}>
            <SelectValue placeholder="Select membership" />
          </SelectTrigger>
          <SelectContent>
            {sameAsLabel && <SelectItem value={SAME}>{sameAsLabel}</SelectItem>}
            {MEMBERSHIP_TYPES.map((t) => (
              <SelectItem key={t} value={t} disabled={maxType === "clubhouse_only" && t === "clubhouse_and_beach"}>
                {MEMBERSHIP_TYPE_LABELS[t]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
    </FormField>
  );
}

/** "From" date input with the computed, read-only "To" date next to it. */
export function DateRangeField({
  id,
  label = "From",
  value,
  onChange,
  onBlur,
  period,
  error,
  required,
  placeholderHint,
  className,
}: {
  id: string;
  label?: string;
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  period: Period | null;
  error?: string;
  required?: boolean;
  /** Shown when empty, e.g. "Same as the pack". */
  placeholderHint?: string;
  className?: string;
}) {
  const end = period ? membershipEndDate(value, period) : null;
  return (
    <FormField
      id={id}
      label={label}
      required={required}
      error={error}
      className={className}
      hint={end ? `To ${formatDay(end)} (inclusive)` : placeholderHint}
    >
      {(a11y) => (
        <Input
          {...a11y}
          type="date"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onBlur={onBlur}
          className={CONTROL_CLASS}
        />
      )}
    </FormField>
  );
}
