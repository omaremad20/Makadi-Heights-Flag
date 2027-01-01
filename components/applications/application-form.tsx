"use client";

import { useMemo, useRef, useState, type ComponentProps } from "react";
import { Controller, FormProvider, useForm, useFormContext, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Calculator, LoaderCircle, Minus, Plus, TriangleAlert, Users, X } from "lucide-react";
import { toast } from "sonner";

import { AdditionalPersons } from "@/components/applications/additional-persons";
import { CONTROL_CLASS, FormField, SELECT_CLASS } from "@/components/applications/form-field";
import { FormSection } from "@/components/applications/form-section";
import { DateRangeField, DurationSelect, MembershipTypeSelect } from "@/components/applications/membership-fields";
import { PhotoPicker, PhotoSelectionProvider } from "@/components/applications/photo-picker";
import { PhotoUploadStatus } from "@/components/applications/photo-upload-status";
import { QuoteSummary } from "@/components/applications/quote-summary";
import { SuccessPanel } from "@/components/applications/success-panel";
import { UnsavedChangesDialog } from "@/components/applications/unsaved-changes-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { usePhotoSelection } from "@/hooks/use-photo-selection";
import { usePhotoUploads } from "@/hooks/use-photo-uploads";
import { useQuote } from "@/hooks/use-quote";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import type { SubmittedApplication } from "@/lib/applications/api-types";
import {
  createApplicationFormSchema,
  EMPTY_PERSON,
  MEMBERSHIP_TYPE_LABELS,
  schemaOptionsFor,
  USER_TYPE_LABELS,
  type ApplicationFormValues,
} from "@/lib/applications/form-schema";
import { dateRangeLabel } from "@/lib/applications/labels";
import type { GeneratedPdfResult } from "@/lib/applications/pdf";
import { createStaffApplicationAction } from "@/lib/applications/staff-actions";
import { submitApplication } from "@/lib/applications/submit";
import { MAX_TOTAL_HEADCOUNT, USER_TYPES, type FormMode } from "@/lib/applications/validation";
import { activePeriods, type MembershipDuration } from "@/lib/memberships/durations";
import { CURRENT_SEASON, type Quote, type QuoteRequest } from "@/lib/memberships/quote";
import { buildPhotoJobs } from "@/lib/photos/build-photo-jobs";
import { guestPhotoDeps } from "@/lib/photos/guest-photo-api";

/** Today in Cairo as "YYYY-MM-DD" (the default From date). */
function cairoToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo" }).format(new Date());
}

function defaultValues(durations: readonly MembershipDuration[]): ApplicationFormValues {
  const firstActive = activePeriods(durations).at(-1) ?? "week"; // shortest visible duration
  return {
    membership_type: "clubhouse_only",
    period: firstActive,
    user_type: "",
    start_date: cairoToday(),
    full_name: "",
    unit_number: "",
    has_partner: false,
    partner_name: "",
    additional_only: false,
    additional_persons: [],
  };
}

function TextField({
  name,
  label,
  required,
  hint,
  className,
  ...input
}: {
  name: "full_name" | "unit_number" | "partner_name";
  label: string;
  required?: boolean;
  hint?: string;
  className?: string;
} & Omit<ComponentProps<"input">, "name">) {
  const {
    register,
    formState: { errors },
  } = useFormContext<ApplicationFormValues>();
  return (
    <FormField id={name} label={label} required={required} hint={hint} error={errors[name]?.message} className={className}>
      {(a11y) => <Input {...a11y} {...input} {...register(name)} className={CONTROL_CLASS} />}
    </FormField>
  );
}

/**
 * Membership application form, used by:
 *   - the public page (mode "public"): POST /api/applications as a guest;
 *   - the dashboard (mode "employee" | "admin"): staff_create_application with the
 *     signed-in session. Admins also get per-person membership/duration/dates and
 *     "additional only" pricing.
 * Prices always come from the database (calculate_membership_quote).
 */
export function ApplicationForm({ mode, durations }: { mode: FormMode; durations: MembershipDuration[] }) {
  const isAdmin = mode === "admin";
  const schema = useMemo(() => createApplicationFormSchema(schemaOptionsFor(mode, activePeriods(durations))), [mode, durations]);
  const methods = useForm<ApplicationFormValues>({
    resolver: zodResolver(schema),
    mode: "onTouched",
    defaultValues: defaultValues(durations),
  });
  const {
    control,
    handleSubmit,
    reset,
    setValue,
    getValues,
    setError,
    formState: { errors, isSubmitting, isDirty },
  } = methods;

  const [submitted, setSubmitted] = useState<{ values: ApplicationFormValues; application: SubmittedApplication } | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [pdfGenerating, setPdfGenerating] = useState(false);
  const [pdfResult, setPdfResult] = useState<GeneratedPdfResult | null>(null);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [headcount, setHeadcount] = useState(1);

  const inFlight = useRef(false); // blocks repeat submits
  // One key per submission attempt: retries after a lost response replay the
  // same application instead of creating a duplicate. Also the photo capability.
  const idempotencyKey = useRef<string | null>(null);

  const photos = usePhotoSelection();
  const photoUploads = usePhotoUploads();

  const { showConfirmDialog, confirmNavigation, cancelNavigation } = useUnsavedChanges({
    isDirty: isDirty || Object.keys(photos.slots).length > 0 || photoUploads.running,
    isSubmitted: submitted !== null && !photoUploads.running,
  });

  const [membershipType, period, startDate, additionalOnly, persons] = useWatch({
    control,
    name: ["membership_type", "period", "start_date", "additional_only", "additional_persons"],
  });

  const quoteRequest: QuoteRequest | null =
    membershipType && period
      ? {
          membershipType,
          period,
          hasPartner: headcount >= 2,
          additional: (persons ?? []).slice(0, Math.max(0, headcount - 2)).map((p) => ({
            period: p?.period ?? "",
            membership_type: p?.membership_type ?? "",
          })),
          additionalOnly,
        }
      : null;
  const quote = useQuote(quoteRequest);
  const currentQuote: Quote | null = quote.status === "ready" ? quote.quote : null;

  // The counter controls who is on the form: 1 = applicant, 2 = + partner (pack for two), 3+ = + additional people.
  const changeHeadcount = (target: number) => {
    if (target < 1 || target > MAX_TOTAL_HEADCOUNT) return;
    setHeadcount(target);
    photos.keepOnly((slot) => {
      if (slot === "applicant") return true;
      if (slot === "partner") return target >= 2;
      const index = Number(slot.split(":")[1]);
      return Number.isInteger(index) && index < target - 2;
    });
    setValue("has_partner", target >= 2, { shouldDirty: true });
    if (target < 2) setValue("partner_name", "");
    const current = getValues("additional_persons") || [];
    const wanted = Math.max(0, target - 2);
    setValue(
      "additional_persons",
      current.length < wanted
        ? [...current, ...Array.from({ length: wanted - current.length }, () => ({ ...EMPTY_PERSON }))]
        : current.slice(0, wanted),
      { shouldDirty: true },
    );
  };

  async function makePdf(values: ApplicationFormValues, application: SubmittedApplication, q: Quote | null) {
    setPdfGenerating(true);
    setPdfError(null);
    try {
      // pdf-lib is large: load it only when a PDF is actually generated.
      const { generateApplicationPdf } = await import("@/lib/applications/pdf");
      const pdf = await generateApplicationPdf(
        {
          full_name: values.full_name,
          unit_number: values.unit_number,
          period: values.period,
          membership_type: values.membership_type,
          user_type: values.user_type || null,
          start_date: application.start_date ?? values.start_date,
          additional_only: application.additional_only,
          partner_name: application.partner_name,
          additional_persons: application.additional_persons,
          created_at: application.created_at,
        },
        q,
        { isExternalUserView: mode === "public" },
      );
      setPdfResult(pdf);
    } catch (e) {
      console.error("PDF generation error:", e);
      setPdfError(e instanceof Error ? e.message : "Failed to generate PDF");
      toast.error("Application saved, but the PDF couldn’t be generated");
    } finally {
      setPdfGenerating(false);
    }
  }

  async function onSubmit(values: ApplicationFormValues) {
    if (inFlight.current) return;
    if (photos.preparing) {
      toast.error("Wait for the photos to finish preparing");
      return;
    }
    inFlight.current = true;
    setSubmitError(null);
    idempotencyKey.current ??= crypto.randomUUID();
    const key = idempotencyKey.current;

    try {
      const result =
        mode === "public"
          ? await submitApplication(values, key)
          : await createStaffApplicationAction(key, values);

      if (!result.ok) {
        if (result.rotateKey) idempotencyKey.current = null;
        for (const [path, message] of Object.entries(result.fieldErrors ?? {})) {
          setError(path as Parameters<typeof setError>[0], { type: "server", message });
        }
        setSubmitError(result.message);
        toast.error(result.message || "Application not submitted");
        return;
      }

      idempotencyKey.current = null;
      // Photos go up in the background; the application is already saved.
      const jobs = buildPhotoJobs(photos.slots, result.application);
      if (jobs.length > 0) void photoUploads.start(guestPhotoDeps(key), jobs);
      setSubmitted({ values, application: result.application });
      toast.success("Application submitted");
      await makePdf(values, result.application, currentQuote);
    } finally {
      inFlight.current = false;
    }
  }

  function startNew() {
    if (pdfResult?.url) URL.revokeObjectURL(pdfResult.url);
    setPdfResult(null);
    setPdfGenerating(false);
    setPdfError(null);
    setHeadcount(1);
    reset(defaultValues(durations));
    setSubmitError(null);
    setSubmitted(null);
    photos.clear();
    photoUploads.reset();
  }

  if (submitted) {
    const { values, application } = submitted;
    return (
      <SuccessPanel
        onReset={startNew}
        pdfResult={pdfResult}
        pdfGenerating={pdfGenerating}
        pdfError={pdfError}
        onRetryPdf={() => void makePdf(values, application, currentQuote)}
        applicantName={values.full_name}
        membershipLabel={MEMBERSHIP_TYPE_LABELS[values.membership_type]}
        periodLabel={`${durations.find((d) => d.code === values.period)?.label ?? values.period} · ${dateRangeLabel(application.start_date, values.period)}`}
        photoStatus={
          <PhotoUploadStatus
            items={photoUploads.items}
            running={photoUploads.running}
            hasFailures={photoUploads.hasFailures}
            onRetry={() => void photoUploads.retryFailed()}
          />
        }
      />
    );
  }

  return (
    <PhotoSelectionProvider value={photos}>
      <FormProvider {...methods}>
        <form
          noValidate
          aria-busy={isSubmitting}
          // eslint-disable-next-line react-hooks/refs
          onSubmit={handleSubmit(onSubmit, () => toast.error("Check the highlighted fields"))}
        >
          {/* MEMBERSHIP, DATES, HEADCOUNT AND PRICE */}
          <div className="mb-8 space-y-6 rounded-2xl border border-brand-primary/30 bg-gradient-to-br from-white via-white to-brand-primary/5 p-6 shadow-sm">
            <div className="flex flex-col justify-between gap-6 border-b border-brand-primary/20 pb-5 md:flex-row md:items-center">
              <div>
                <div className="flex items-center gap-2 text-base font-bold text-brand-secondary">
                  <Calculator className="size-5" aria-hidden />
                  <span>Membership & Price</span>
                  <span className="rounded-full bg-brand-primary/20 px-2 py-0.5 text-xs font-semibold">{CURRENT_SEASON} Season</span>
                </div>
                <p className="mt-1 text-xs text-neutral-600">
                  One person is a pack for one. Two people (applicant and partner) are a pack for two; everyone after them is an additional person.
                </p>
              </div>

              <div className="flex items-center gap-4 rounded-xl border border-neutral-200/80 bg-white px-4 py-2.5 shadow-xs">
                <div className="text-right">
                  <span className="block text-xs font-semibold uppercase tracking-wider text-neutral-500">People</span>
                  <span className="text-xs text-neutral-500">Max {MAX_TOTAL_HEADCOUNT}</span>
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    className="size-8"
                    disabled={headcount <= 1}
                    onClick={() => changeHeadcount(headcount - 1)}
                    aria-label="Decrease the number of people"
                  >
                    <Minus className="size-3.5" />
                  </Button>
                  <span className="w-10 text-center font-brand-heading text-xl font-bold text-brand-secondary" aria-live="polite">
                    {headcount}
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    className="size-8"
                    disabled={headcount >= MAX_TOTAL_HEADCOUNT}
                    onClick={() => changeHeadcount(headcount + 1)}
                    aria-label="Increase the number of people"
                  >
                    <Plus className="size-3.5" />
                  </Button>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <Controller
                control={control}
                name="membership_type"
                render={({ field }) => (
                  <MembershipTypeSelect
                    id="membership_type"
                    label="Membership"
                    required
                    value={field.value}
                    onChange={(v) => v && field.onChange(v)}
                    onBlur={field.onBlur}
                    error={errors.membership_type?.message}
                  />
                )}
              />
              <Controller
                control={control}
                name="period"
                render={({ field }) => (
                  <DurationSelect
                    id="period"
                    label="Duration"
                    required
                    value={field.value}
                    onChange={(v) => v && field.onChange(v)}
                    onBlur={field.onBlur}
                    durations={durations}
                    error={errors.period?.message}
                  />
                )}
              />
              <Controller
                control={control}
                name="start_date"
                render={({ field }) => (
                  <DateRangeField
                    id="start_date"
                    required
                    value={field.value}
                    onChange={field.onChange}
                    onBlur={field.onBlur}
                    period={period}
                    error={errors.start_date?.message}
                  />
                )}
              />
              <Controller
                control={control}
                name="user_type"
                render={({ field }) => (
                  <FormField id="user_type" label="Residency" optional error={errors.user_type?.message}>
                    {(a11y) => (
                      <div className="flex items-center gap-1">
                        <Select value={field.value} onValueChange={field.onChange}>
                          <SelectTrigger {...a11y} onBlur={field.onBlur} className={SELECT_CLASS}>
                            <SelectValue placeholder="Select residency" />
                          </SelectTrigger>
                          <SelectContent>
                            {USER_TYPES.map((t) => (
                              <SelectItem key={t} value={t}>
                                {USER_TYPE_LABELS[t]}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        {field.value !== "" && (
                          <Button type="button" variant="ghost" size="icon" aria-label="Clear residency" onClick={() => field.onChange("")}>
                            <X aria-hidden />
                          </Button>
                        )}
                      </div>
                    )}
                  </FormField>
                )}
              />
            </div>

            {isAdmin && (
              <Controller
                control={control}
                name="additional_only"
                render={({ field }) => (
                  <label className="flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50/60 p-3 text-sm">
                    <Switch checked={field.value} onCheckedChange={field.onChange} className="mt-0.5" />
                    <span>
                      <span className="font-medium text-neutral-900">Additional only (no pack)</span>
                      <span className="block text-xs text-neutral-600">
                        Everyone is priced at the additional rate. Use it only after checking in the CRM that this family already has a pack.
                      </span>
                    </span>
                  </label>
                )}
              />
            )}

            <QuoteSummary state={quote} />
          </div>

          <FormSection title="Applicant" description="The person applying for the membership.">
            <TextField
              name="full_name"
              label="Full name"
              required
              autoComplete="name"
              hint="Latin letters only. Hyphens and apostrophes are allowed."
            />
            <TextField name="unit_number" label="Unit number" required autoComplete="off" />
            <PhotoPicker slot="applicant" personLabel="the applicant" />
          </FormSection>

          {headcount >= 2 && (
            <FormSection
              title="Partner"
              description={additionalOnly ? "Priced at the additional rate." : "Same membership, duration and dates as the applicant (pack for two)."}
            >
              <TextField name="partner_name" label="Partner’s full name" required autoComplete="off" hint="Latin letters only." className="sm:col-span-2" />
              <PhotoPicker slot="partner" personLabel="the partner" />
            </FormSection>
          )}

          {headcount >= 3 && (
            <FormSection
              title="Additional Members"
              description={
                isAdmin
                  ? "Each person can have a shorter (or equal) duration, inside the pack’s dates. A different membership is allowed only on a Clubhouse & Beach pack."
                  : "Additional members share the pack’s membership, duration and dates."
              }
            >
              <AdditionalPersons mode={mode} durations={durations} />
            </FormSection>
          )}

          <div className="grid gap-4 border-t border-brand-primary/60 pt-8">
            {submitError && (
              <div role="alert" className="flex items-start gap-3 rounded-lg border border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive">
                <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
                <p>{submitError}</p>
              </div>
            )}
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-2 text-xs text-neutral-500">
                <Users className="size-4 text-brand-secondary" aria-hidden />
                <span>
                  Registering <strong>{headcount} {headcount === 1 ? "person" : "people"}</strong>
                  {startDate && period ? ` · ${dateRangeLabel(startDate, period)}` : ""}.
                </span>
              </div>
              <Button
                type="submit"
                disabled={isSubmitting || photos.preparing}
                className="h-11 w-full bg-brand-button px-8 font-medium text-brand-button-foreground hover:bg-brand-button/85 sm:w-auto"
              >
                {isSubmitting ? (
                  <>
                    <LoaderCircle aria-hidden className="animate-spin" />
                    Submitting…
                  </>
                ) : mode === "public" ? (
                  "Submit application"
                ) : (
                  "Create application"
                )}
              </Button>
              <span role="status" className="sr-only">
                {isSubmitting ? "Submitting application" : ""}
              </span>
            </div>
          </div>
        </form>

        <UnsavedChangesDialog open={showConfirmDialog} onConfirm={confirmNavigation} onCancel={cancelNavigation} />
      </FormProvider>
    </PhotoSelectionProvider>
  );
}
