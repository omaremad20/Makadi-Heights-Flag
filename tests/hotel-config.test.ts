import assert from "node:assert/strict";
import { describe, it } from "node:test";

// The 2027 prices intentionally diverge from the old `hotel` table snapshot.
process.env.NEXT_PUBLIC_SUPABASE_URL = "https://qnyhugdkhackdrnufxno.supabase.co";
const { BEACH_ACCESS_METHODS } = await import("../lib/config/hotel.ts");

describe("static hotel config (2027)", () => {
  it("shows the three daily ticket prices", () => {
    const prices = Object.fromEntries(BEACH_ACCESS_METHODS.filter((m) => m.price !== null).map((m) => [m.id, m.price]));
    assert.deepEqual(prices, { ticket: 750, clubhouse_daily_ticket: 550, beach_daily_ticket: 650 });
  });
  it("links the three 2027 price lists", () => {
    const files = BEACH_ACCESS_METHODS.flatMap((m) => (m.link ? [m.link.split("/").pop()] : []));
    assert.deepEqual(files, ["BEACH_AND_CLUBHOUSE_2027.pdf", "CLUBHOUSE_ONLY_2027.pdf", "BEACH_ONLY_2027.pdf"]);
  });
});
