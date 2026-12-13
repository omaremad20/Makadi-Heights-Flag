"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { Controller, FormProvider, useFieldArray, useForm, useFormContext, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { LoaderCircle, Plus, RotateCcw, Trash2, TriangleAlert } from "lucide-react";
import { toast } from "sonner";

import { CONTROL_CLASS, FormField, SELECT_CLASS } from "@/components/applications/form-field";
import { DateRangeField, DurationSelect, MembershipTypeSelect } from "@/components/applications/membership-fields";
import { QuoteSummary } from "@/components/applications/quote-summary";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useQuote } from "@/hooks/use-quote";
import { updateApplicationAction } from "@/lib/applications/actions";
import {
  createApplicationFormSchema,
  EMPTY_PERSON,
  USER_TYPE_LABELS,
  type ApplicationFormValues,
} from "@/lib/applications/form-schema";
import { wouldRequireRereview } from "@/lib/applications/rereview";
import type { ApplicationRow } from "@/lib/applications/types";
import { isMembershipType, isPeriod, MAX_TOTAL_HEADCOUNT, USER_TYPES } from "@/lib/applications/validation";
import type { MembershipDuration } from "@/lib/memberships/durations";

function toFormValues(a: ApplicationRow): ApplicationFormValues {
  return {
    period: isPeriod(a.period) ? a.period : "week",
    membership_type: isMembershipType(a.membership_type) ? a.membership_type : "clubhouse_only",
    user_type: (USER_TYPES as readonly string[]).includes(a.user_type ?? "") ? (a.user_type as ApplicationFormValues["user_type"]) : "",
    start_date: a.start_date ?? "",
    full_name: a.full_name,
    unit_number: a.unit_number,
    has_partner: Boolean(a.partner_name),
    partner_name: a.partner_name ?? "",
    additional_only: a.additional_only,
    additional_persons: (a.additional_persons ?? []).map((p) => ({
      id: p.id,
      name: p.name,
      period: isPeriod(p.period) ? p.period : "",
      membership_type: isMembershipType(p.membership_type) ? p.membership_type : "",
      start_date: p.start_date ?? "",
    })),
  };
}

function TextInput({ name, label }: { name: "full_name" | "unit_number" | "partner_name"; label: string }) {
  const {
    register,
    formState: { errors },
  } = useFormContext<ApplicationFormValues>();
  return (
    <FormField id={`edit-${name}`} label={label} required error={errors[name]?.message}>
      {(a11y) => <Input {...a11y} {...register(name)} className={CONTROL_CLASS} autoComplete="off" />}
    </FormField>
  );
}

function AdditionalPeopleEditor({ maxAdditional, durations }: { maxAdditional: number; durations: readonly MembershipDuration[] }) {
  const {
    control,
    register,
    formState: { errors },
  } = useFormContext<ApplicationFormValues>();
  const { fields, append, remove } = useFieldArray({ control, name: "additional_persons", keyName: "fieldKey" });
  const [packType, packPeriod, additionalOnly, persons] = useWatch({
    control,
    name: ["membership_type", "period", "additional_only", "additional_persons"],
  });

  return (
    <fieldset className="space-y-3">
      <legend className="text-sm font-medium">Additional people</legend>
      {fields.length === 0 && <p className="text-sm text-muted-foreground">None.</p>}
      {fields.map((field, index) => {
        const row = errors.additional_persons?.[index];
        return (
          <div key={field.fieldKey} className="grid gap-3 rounded-lg border p-3 sm:grid-cols-3">
            <div className="flex items-center justify-between sm:col-span-3">
              <span className="text-sm font-medium">
                Person {index + 1}
                {!field.id && <span className="ml-2 text-xs text-amber-700">(new)</span>}
              </span>
              <Button type="button" size="sm" variant="ghost" onClick={() => remove(index)} aria-label={`Remove person ${index + 1}`}>
                <Trash2 aria-hidden />
                Remove
              </Button>
            </div>
            <FormField id={`edit-person-${index}-name`} label="Name" required error={row?.name?.message} className="sm:col-span-3">
              {(a11y) => <Input {...a11y} {...register(`additional_persons.${index}.name`)} className={CONTROL_CLASS} autoComplete="off" />}
            </FormField>
            <Controller
              control={control}
              name={`additional_persons.${index}.membership_type`}
              render={({ field: f }) => (
                <MembershipTypeSelect
                  id={`edit-person-${index}-type`}
                  label="Membership"
                  value={f.value}
                  onChange={f.onChange}
                  sameAsLabel="Same as the pack"
                  maxType={additionalOnly ? undefined : packType}
                  error={row?.membership_type?.message}
                />
              )}
            />
            <Controller
              control={control}
              name={`additional_persons.${index}.period`}
              render={({ field: f }) => (
                <DurationSelect
                  id={`edit-person-${index}-period`}
                  label="Duration"
                  value={f.value}
                  onChange={f.onChange}
                  durations={durations}
                  sameAsLabel="Same as the pack"
                  error={row?.period?.message}
                />
              )}
            />
            <Controller
              control={control}
              name={`additional_persons.${index}.start_date`}
              render={({ field: f }) => (
                <DateRangeField
                  id={`edit-person-${index}-start`}
                  value={f.value}
                  onChange={f.onChange}
                  period={persons?.[index]?.period || packPeriod || null}
                  placeholderHint="Empty = same as the pack"
                  error={row?.start_date?.message}
                />
              )}
            />
          </div>
        );
      })}
      <Button type="button" variant="outline" size="sm" disabled={fields.length >= maxAdditional} onClick={() => append({ ...EMPTY_PERSON })}>
        <Plus aria-hidden />
        Add person
      </Button>
      {(errors.additional_persons?.message || errors.additional_persons?.root?.message) && (
        <p className="text-sm text-destructive">{errors.additional_persons?.message ?? errors.additional_persons?.root?.message}</p>
      )}
    </fieldset>
  );
}

/**
 * Admin correction form. Same rules as the create forms (and the database
 * trigger). Saving is guarded by optimistic concurrency (updated_at). Whether an
 * approved application returns to pending is decided ONLY by the database
 * trigger; the warning below just mirrors that rule so admins know before saving.
 */
export function ApplicationEditForm({
  application,
  durations,
  onSaved,
  onConflict,
  onDirtyChange,
}: {
  application: ApplicationRow;
  durations: MembershipDuration[];
  onSaved: () => void;
  onConflict: () => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  // Edits may keep a duration that is hidden now (no activePeriods check) and
  // old applications may have no start date yet.
  const schema = useMemo(() => createApplicationFormSchema({ mode: "admin", requireStartDate: Boolean(application.start_date) }), [application.start_date]);
  const methods = useForm<ApplicationFormValues>({
    resolver: zodResolver(schema),
    mode: "onTouched",
    defaultValues: toFormValues(application),
  });
  const {
    handleSubmit,
    setValue,
    setError,
    control,
    formState: { isDirty, errors },
  } = methods;
  const [isPending, startTransition] = useTransition();
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => onDirtyChange(isDirty), [isDirty, onDirtyChange]);

  const watched = useWatch({ control });
  const hasPartner = watched.has_partner ?? false;
  const additional = watched.additional_persons ?? [];
  const rereview = wouldRequireRereview(
    {
      status: application.status,
      period: application.period,
      membership_type: application.membership_type,
      user_type: application.user_type,
      unit_number: application.unit_number,
      partner_name: application.partner_name,
      start_date: application.start_date,
      additional_only: application.additional_only,
      additional_persons: (application.additional_persons ?? []).map((p) => ({
        id: p.id ?? null,
        period: p.period ?? null,
        membership_type: p.membership_type ?? null,
        start_date: p.start_date ?? null,
      })),
    },
    {
      status: application.status,
      period: watched.period ?? application.period,
      membership_type: watched.membership_type ?? null,
      user_type: watched.user_type || null,
      unit_number: (watched.unit_number ?? "").trim(),
      partner_name: hasPartner ? watched.partner_name || "partner" : null,
      start_date: watched.start_date || null,
      additional_only: watched.additional_only ?? false,
      additional_persons: additional.map((p) => ({
        id: p?.id ?? null,
        // An override equal to the pack is saved as "same as the pack".
        period: p?.period && p.period !== watched.period ? p.period : null,
        membership_type: p?.membership_type && p.membership_type !== watched.membership_type ? p.membership_type : null,
        start_date: p?.start_date && p.start_date !== watched.start_date ? p.start_date : null,
      })),
    },
  );
  const maxAdditional = MAX_TOTAL_HEADCOUNT - 1 - (hasPartner ? 1 : 0);

  const quote = useQuote(
    watched.membership_type && watched.period
      ? {
          membershipType: watched.membership_type,
          period: watched.period,
          hasPartner,
          additional: additional.map((p) => ({ period: p?.period ?? "", membership_type: p?.membership_type ?? "" })),
          additionalOnly: watched.additional_only ?? false,
        }
      : null,
  );

  const onSubmit = (values: ApplicationFormValues) => {
    setFormError(null);
    startTransition(async () => {
      const res = await updateApplicationAction(application.id, values, application.updated_at);
      if (res.ok) {
        toast.success(
          res.data.statusReset ? "Saved. The application went back to pending for re-review." : "Saved. The approval status is unchanged.",
        );
        onSaved();
        return;
      }
      if (res.code === "conflict") {
        toast.error(res.message);
        onConflict();
        return;
      }
      for (const [path, message] of Object.entries(res.fieldErrors ?? {})) {
        setError(path as Parameters<typeof setError>[0], { type: "server", message });
      }
      setFormError(res.message);
    });
  };

  return (
    <FormProvider {...methods}>
      <form noValidate onSubmit={handleSubmit(onSubmit)} className="space-y-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <Controller
            control={control}
            name="membership_type"
            render={({ field }) => (
              <MembershipTypeSelect id="edit-membership_type" label="Membership" required value={field.value} onChange={(v) => v && field.onChange(v)} error={errors.membership_type?.message} />
            )}
          />
          <Controller
            control={control}
            name="period"
            render={({ field }) => (
              <DurationSelect id="edit-period" label="Duration" required value={field.value} onChange={(v) => v && field.onChange(v)} durations={durations} error={errors.period?.message} />
            )}
          />
          <Controller
            control={control}
            name="start_date"
            render={({ field }) => (
              <DateRangeField
                id="edit-start_date"
                value={field.value}
                onChange={field.onChange}
                period={watched.period ?? null}
                required={Boolean(application.start_date)}
                placeholderHint="Not set on this application"
                error={errors.start_date?.message}
              />
            )}
          />
          <Controller
            control={control}
            name="user_type"
            render={({ field }) => (
              <FormField id="edit-user_type" label="Residency" optional error={errors.user_type?.message}>
                {(a11y) => (
                  <Select value={field.value || "__none"} onValueChange={(v) => field.onChange(v === "__none" ? "" : v)}>
                    <SelectTrigger {...a11y} className={SELECT_CLASS}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__none">Not specified</SelectItem>
                      {USER_TYPES.map((t) => (
                        <SelectItem key={t} value={t}>
                          {USER_TYPE_LABELS[t]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </FormField>
            )}
          />
        </div>

        <Controller
          control={control}
          name="additional_only"
          render={({ field }) => (
            <label className="flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50/60 p-3 text-sm">
              <Switch checked={field.value} onCheckedChange={field.onChange} className="mt-0.5" />
              <span>
                <span className="font-medium">Additional only (no pack)</span>
                <span className="block text-xs text-muted-foreground">Everyone at the additional rate; the pack is in the CRM.</span>
              </span>
            </label>
          )}
        />

        <div className="grid gap-4 sm:grid-cols-2">
          <TextInput name="full_name" label="Full name" />
          <TextInput name="unit_number" label="Unit" />
        </div>

        <fieldset className="space-y-3 rounded-lg border p-3">
          <div className="flex items-center justify-between gap-3">
            <legend className="text-sm font-medium">Partner (pack for two)</legend>
            <label className="flex items-center gap-2 text-sm">
              <Controller
                control={control}
                name="has_partner"
                render={({ field }) => (
                  <Switch
                    checked={field.value}
                    onCheckedChange={(on) => {
                      field.onChange(on);
                      if (!on) setValue("partner_name", "", { shouldDirty: true });
                    }}
                  />
                )}
              />
              Has a partner
            </label>
          </div>
          {hasPartner && <TextInput name="partner_name" label="Partner’s full name" />}
        </fieldset>

        <AdditionalPeopleEditor maxAdditional={maxAdditional} durations={durations} />

        <div className="space-y-2">
          <p className="text-sm font-medium">Price after saving</p>
          <QuoteSummary state={quote} />
        </div>

        {rereview && (
          <p role="status" className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
            <RotateCcw className="mt-0.5 size-4 shrink-0" aria-hidden />
            These changes affect eligibility or the membership. Saving will send this approved application back to pending for re-review.
          </p>
        )}
        {formError && (
          <p role="alert" className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
            <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
            {formError}
          </p>
        )}

        <div className="flex justify-end gap-2 border-t pt-4">
          <Button type="button" variant="outline" disabled={isPending} onClick={() => methods.reset(toFormValues(application))}>
            Reset
          </Button>
          <Button type="submit" disabled={isPending}>
            {isPending && <LoaderCircle className="animate-spin" aria-hidden />}
            Save changes
          </Button>
        </div>
      </form>
    </FormProvider>
  );
}
