"use client";

import { Controller, useFieldArray, useFormContext, useWatch } from "react-hook-form";

import { CONTROL_CLASS, FormField } from "@/components/applications/form-field";
import { DateRangeField, DurationSelect, MembershipTypeSelect } from "@/components/applications/membership-fields";
import { PhotoPicker } from "@/components/applications/photo-picker";
import { Input } from "@/components/ui/input";
import { MEMBERSHIP_TYPE_LABELS, PERIOD_LABELS, type ApplicationFormValues } from "@/lib/applications/form-schema";
import type { FormMode } from "@/lib/applications/validation";
import type { MembershipDuration } from "@/lib/memberships/durations";

/**
 * Additional people: name + optional photo for everyone. Admins can also give a
 * person their own membership, duration and From date (shorter/lower than the
 * pack and inside its dates, unless "additional only" pricing is on).
 */
export function AdditionalPersons({
  mode,
  durations,
  showPhotos = true,
}: {
  mode: FormMode;
  durations: readonly MembershipDuration[];
  showPhotos?: boolean;
}) {
  const {
    control,
    register,
    formState: { errors },
  } = useFormContext<ApplicationFormValues>();
  const { fields } = useFieldArray({ control, name: "additional_persons", keyName: "fieldKey" });
  const [packType, packPeriod, additionalOnly] = useWatch({
    control,
    name: ["membership_type", "period", "additional_only"],
  });
  const persons = useWatch({ control, name: "additional_persons" });

  const isAdmin = mode === "admin";
  const listError = errors.additional_persons?.root?.message ?? errors.additional_persons?.message;

  return (
    <div className="grid gap-4 sm:col-span-2">
      {fields.length === 0 && <p className="text-sm text-neutral-600">No additional members added.</p>}

      {fields.length > 0 && (
        <ul className="grid gap-4">
          {fields.map((field, index) => {
            const row = errors.additional_persons?.[index];
            const n = index + 1;
            const personPeriod = persons?.[index]?.period || packPeriod;
            return (
              <li key={field.fieldKey}>
                <fieldset className="grid gap-4 rounded-lg border border-border bg-white/60 p-4 sm:grid-cols-2">
                  <legend className="px-1 text-sm font-medium text-neutral-900">
                    Additional Member {n}
                    {!isAdmin && packType && packPeriod && (
                      <span className="ml-2 font-normal text-neutral-500">
                        {MEMBERSHIP_TYPE_LABELS[packType]} · {PERIOD_LABELS[packPeriod]}
                      </span>
                    )}
                  </legend>

                  <FormField
                    id={`person-${index}-name`}
                    label="Name"
                    required
                    hint="First and last name"
                    error={row?.name?.message}
                    className="sm:col-span-2"
                  >
                    {(a11y) => (
                      <Input
                        {...a11y}
                        autoComplete="off"
                        className={CONTROL_CLASS}
                        {...register(`additional_persons.${index}.name`)}
                      />
                    )}
                  </FormField>

                  {isAdmin && (
                    <div className="grid gap-4 sm:col-span-2 sm:grid-cols-3">
                      <Controller
                        control={control}
                        name={`additional_persons.${index}.membership_type`}
                        render={({ field: f }) => (
                          <MembershipTypeSelect
                            id={`person-${index}-type`}
                            label="Membership"
                            value={f.value}
                            onChange={f.onChange}
                            onBlur={f.onBlur}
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
                            id={`person-${index}-period`}
                            label="Duration"
                            value={f.value}
                            onChange={f.onChange}
                            onBlur={f.onBlur}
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
                            id={`person-${index}-start`}
                            value={f.value}
                            onChange={f.onChange}
                            onBlur={f.onBlur}
                            period={personPeriod || null}
                            placeholderHint="Empty = same as the pack"
                            error={row?.start_date?.message}
                          />
                        )}
                      />
                    </div>
                  )}

                  {showPhotos && <PhotoPicker slot={`additional:${index}`} personLabel={`Additional Member ${n}`} />}
                  {row?.message && <p className="text-sm text-destructive sm:col-span-2">{row.message}</p>}
                </fieldset>
              </li>
            );
          })}
        </ul>
      )}

      {listError && <p className="text-sm text-destructive">{listError}</p>}
    </div>
  );
}
