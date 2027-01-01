import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import { membershipEndDate, periodDays, validateApplication, type ValidateOptions } from "../lib/applications/validation.ts";

const ADMIN: ValidateOptions = { mode: "admin", requireStartDate: true };
const base = {
  period: "month",
  membership_type: "clubhouse_and_beach",
  user_type: null,
  full_name: "Omar Test",
  unit_number: "A-101",
  start_date: "2027-03-01",
  partner_name: "Sara Test",
  additional_only: false,
};

describe("end dates match PostgreSQL (inclusive)", () => {
  it("adds the duration and subtracts one day", () => {
    assert.equal(membershipEndDate("2027-01-01", "week"), "2027-01-07");
    assert.equal(membershipEndDate("2027-01-01", "10-days"), "2027-01-10");
    assert.equal(membershipEndDate("2027-01-01", "month"), "2027-01-31");
    assert.equal(membershipEndDate("2027-01-31", "month"), "2027-02-27"); // date + 1 month clamps to Feb 28
    assert.equal(membershipEndDate("2028-02-29", "1year"), "2029-02-27");
    assert.equal(membershipEndDate("2027-11-15", "3months"), "2028-02-14");
    assert.equal(membershipEndDate("not-a-date", "week"), null);
    assert.equal(membershipEndDate("2027-02-30", "week"), null);
  });
  it("orders durations by length", () => {
    const order = ["week", "10-days", "month", "3months", "6months", "1year"] as const;
    for (let i = 1; i < order.length; i++) assert.ok(periodDays(order[i]) > periodDays(order[i - 1]), order[i]);
  });
});

describe("membership rules", () => {
  it("accepts a pack for two with a shorter, lower additional person inside the pack's dates", () => {
    const r = validateApplication(
      { ...base, additional_persons: [{ name: "Ali Test", period: "week", membership_type: "clubhouse_only", start_date: "2027-03-10" }] },
      ADMIN,
    );
    assert.ok(r.ok, JSON.stringify(!r.ok && r.errors));
  });
  it("drops overrides equal to the pack", () => {
    const r = validateApplication({ ...base, additional_persons: [{ name: "Ali Test", period: "month", start_date: "2027-03-01" }] }, ADMIN);
    assert.ok(r.ok);
    assert.deepEqual(r.ok && r.value.additional_persons, [{ name: "Ali Test" }]);
  });
  it("needs a partner before additional people", () => {
    const r = validateApplication({ ...base, partner_name: "", additional_persons: [{ name: "Ali Test" }] }, ADMIN);
    assert.equal(!r.ok && r.errors.partner_name, "pack_for_two_required");
  });
  it("refuses longer or higher additional memberships", () => {
    const r = validateApplication(
      { ...base, membership_type: "clubhouse_only", additional_persons: [{ name: "Ali Test", period: "3months", membership_type: "clubhouse_and_beach" }] },
      ADMIN,
    );
    assert.ok(!r.ok);
    assert.equal(!r.ok && r.errors["additional_persons[0].period"], "additional_period_longer_than_pack");
    assert.equal(!r.ok && r.errors["additional_persons[0].membership_type"], "additional_type_higher_than_pack");
  });
  it("never mixes Clubhouse Only and Beach Only below a Clubhouse & Beach pack", () => {
    const check = (pack: string, person: string) =>
      validateApplication({ ...base, membership_type: pack, additional_persons: [{ name: "Ali Test", membership_type: person }] }, ADMIN).ok;
    assert.ok(check("beach_only", "beach_only"));
    assert.ok(check("clubhouse_and_beach", "beach_only"));
    assert.ok(!check("beach_only", "clubhouse_only"));
    assert.ok(!check("clubhouse_only", "beach_only"));
    assert.ok(!check("beach_only", "clubhouse_and_beach"));
  });
  it("keeps additional dates inside the pack", () => {
    const late = validateApplication({ ...base, additional_persons: [{ name: "Ali Test", period: "week", start_date: "2027-03-28" }] }, ADMIN);
    assert.equal(!late.ok && late.errors["additional_persons[0].start_date"], "additional_dates_outside_pack");
    const early = validateApplication({ ...base, additional_persons: [{ name: "Ali Test", period: "week", start_date: "2027-02-28" }] }, ADMIN);
    assert.equal(!early.ok && early.errors["additional_persons[0].start_date"], "additional_dates_outside_pack");
  });
  it("additional-only pricing skips the pack rules (admins only)", () => {
    const body = {
      ...base,
      partner_name: "",
      additional_only: true,
      additional_persons: [{ name: "Ali Test", period: "1year", membership_type: "clubhouse_and_beach", start_date: "2027-09-01" }],
    };
    assert.ok(validateApplication(body, ADMIN).ok);
    const employee = validateApplication(body, { mode: "employee", requireStartDate: true });
    assert.equal(!employee.ok && employee.errors.additional_only, "admin_only");
    assert.equal(!employee.ok && employee.errors["additional_persons[0]"], "admin_only");
  });
  it("requires the From date and an offered duration for new applications", () => {
    const r = validateApplication({ ...base, start_date: "" }, { mode: "public", requireStartDate: true, activePeriods: ["week"] });
    assert.equal(!r.ok && r.errors.start_date, "required");
    assert.equal(!r.ok && r.errors.period, "unavailable_period");
  });
  it("rejects fields that are no longer collected", () => {
    const r = validateApplication({ ...base, email: "x@y.z", additional_persons: [{ name: "Ali Test", relative: "Son" }] }, ADMIN);
    assert.equal(!r.ok && r.errors.email, "unknown_field");
    assert.equal(!r.ok && r.errors["additional_persons[0].relative"], "unknown_field");
  });
});
