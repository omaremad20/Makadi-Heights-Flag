"use client";

import { useState } from "react";
import { Calculator, Minus, Plus, Trash2 } from "lucide-react";

import { DurationSelect, MembershipTypeSelect } from "@/components/applications/membership-fields";
import { QuoteSummary } from "@/components/applications/quote-summary";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useQuote } from "@/hooks/use-quote";
import { MAX_TOTAL_HEADCOUNT, type MembershipType, type Period } from "@/lib/applications/validation";
import type { MembershipDuration } from "@/lib/memberships/durations";

type Group = { key: number; count: number; membership_type: MembershipType | ""; period: Period | "" };

function Stepper({ value, min, max, onChange, label }: { value: number; min: number; max: number; onChange: (v: number) => void; label: string }) {
  return (
    <div className="flex items-center gap-1.5" role="group" aria-label={label}>
      <Button type="button" variant="outline" size="icon" className="size-8" disabled={value <= min} onClick={() => onChange(value - 1)} aria-label={`Fewer: ${label}`}>
        <Minus className="size-3.5" />
      </Button>
      <span className="w-8 text-center font-semibold tabular-nums" aria-live="polite">
        {value}
      </span>
      <Button type="button" variant="outline" size="icon" className="size-8" disabled={value >= max} onClick={() => onChange(value + 1)} aria-label={`More: ${label}`}>
        <Plus className="size-3.5" />
      </Button>
    </div>
  );
}

/**
 * Admin price calculator. Uses the same database function as the forms and the
 * PDF (calculate_membership_quote), so the result always matches the price lists.
 */
export function MembershipCalculator({ durations }: { durations: MembershipDuration[] }) {
  const firstActive = durations.find((d) => d.is_active)?.code ?? "week";
  const [packType, setPackType] = useState<MembershipType>("clubhouse_and_beach");
  const [packPeriod, setPackPeriod] = useState<Period>(firstActive);
  const [packPeople, setPackPeople] = useState(2);
  const [additionalOnly, setAdditionalOnly] = useState(false);
  const [groups, setGroups] = useState<Group[]>([]);

  const extra = groups.reduce((n, g) => n + g.count, 0);
  const people = packPeople + extra;
  const quote = useQuote({
    membershipType: packType,
    period: packPeriod,
    hasPartner: packPeople === 2,
    additional: groups.flatMap((g) => Array.from({ length: g.count }, () => ({ period: g.period, membership_type: g.membership_type }))),
    additionalOnly,
  });

  const update = (key: number, patch: Partial<Group>) => setGroups((gs) => gs.map((g) => (g.key === key ? { ...g, ...patch } : g)));

  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="outline">
          <Calculator aria-hidden />
          Calculator
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Membership calculator</DialogTitle>
          <DialogDescription>Same prices and rules as the application form and the printed PDF (VAT included).</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <fieldset className="space-y-3 rounded-lg border p-3">
            <legend className="px-1 text-sm font-medium">{additionalOnly ? "Applicant and partner" : "Pack"}</legend>
            <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
              <MembershipTypeSelect id="calc-type" label="Membership" value={packType} onChange={(v) => v && setPackType(v)} />
              <DurationSelect id="calc-period" label="Duration" value={packPeriod} onChange={(v) => v && setPackPeriod(v)} durations={durations} />
              <div className="grid gap-1.5">
                <Label>People</Label>
                <Stepper
                  label="pack people"
                  value={packPeople}
                  min={1}
                  max={2}
                  onChange={(v) => {
                    setPackPeople(v);
                    if (v === 1 && !additionalOnly) setGroups([]);
                  }}
                />
              </div>
            </div>
            <p className="text-xs text-muted-foreground">{packPeople === 1 ? "Pack for one." : additionalOnly ? "Two people at the additional rate." : "Pack for two (same membership and duration)."}</p>
          </fieldset>

          <fieldset className="space-y-3 rounded-lg border p-3">
            <legend className="px-1 text-sm font-medium">Additional people</legend>
            {groups.length === 0 && <p className="text-sm text-muted-foreground">None.</p>}
            {groups.map((g, i) => (
              <div key={g.key} className="grid gap-3 rounded-md bg-muted/40 p-2 sm:grid-cols-[1fr_1fr_auto_auto] sm:items-end">
                <MembershipTypeSelect
                  id={`calc-g${g.key}-type`}
                  label="Membership"
                  value={g.membership_type}
                  onChange={(v) => update(g.key, { membership_type: v })}
                  sameAsLabel="Same as the pack"
                  maxType={additionalOnly ? undefined : packType}
                />
                <DurationSelect
                  id={`calc-g${g.key}-period`}
                  label="Duration"
                  value={g.period}
                  onChange={(v) => update(g.key, { period: v })}
                  durations={durations}
                  sameAsLabel="Same as the pack"
                />
                <div className="grid gap-1.5">
                  <Label>People</Label>
                  <Stepper
                    label={`group ${i + 1} people`}
                    value={g.count}
                    min={1}
                    max={MAX_TOTAL_HEADCOUNT - people + g.count}
                    onChange={(v) => update(g.key, { count: v })}
                  />
                </div>
                <Button type="button" variant="ghost" size="icon" aria-label={`Remove group ${i + 1}`} onClick={() => setGroups((gs) => gs.filter((x) => x.key !== g.key))}>
                  <Trash2 aria-hidden />
                </Button>
              </div>
            ))}
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={people >= MAX_TOTAL_HEADCOUNT || (packPeople === 1 && !additionalOnly)}
              onClick={() => setGroups((gs) => [...gs, { key: Date.now(), count: 1, membership_type: "", period: "" }])}
            >
              <Plus aria-hidden />
              Add additional people
            </Button>
            {packPeople === 1 && !additionalOnly && (
              <p className="text-xs text-muted-foreground">Additional people need a pack for two.</p>
            )}
          </fieldset>

          <label className="flex items-start gap-3 rounded-lg border p-3 text-sm">
            <Switch checked={additionalOnly} onCheckedChange={setAdditionalOnly} className="mt-0.5" />
            <span>
              <span className="font-medium">Additional only (no pack)</span>
              <span className="block text-xs text-muted-foreground">For families who already have a pack in the CRM: everyone at the additional rate.</span>
            </span>
          </label>

          <div className="space-y-2">
            <p className="text-sm font-medium">
              {people} {people === 1 ? "person" : "people"}
            </p>
            <QuoteSummary state={quote} />
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
