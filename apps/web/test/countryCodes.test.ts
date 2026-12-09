import { COUNTRY_CODES } from "@crewtavo/core/countries";
import { describe, expect, it } from "vitest";

/**
 * A business's country: core's COUNTRY_CODES is the list now. It used to be cross-checked
 * against the database's CHECK constraint (companies_country_code, in
 * supabase/migrations/20261124100100_business_country.sql); those migrations are gone on
 * Firebase — Firestore has no CHECK constraints, so the list lives only here and the form
 * validates against it.
 */
describe("a business's country", () => {
  it("is one of the codes in COUNTRY_CODES, a list of distinct two-letter codes", () => {
    expect(COUNTRY_CODES.length).toBeGreaterThan(100);
    expect(new Set(COUNTRY_CODES).size).toBe(COUNTRY_CODES.length);
    for (const code of COUNTRY_CODES) expect(code).toMatch(/^[A-Z]{2}$/);
    expect(COUNTRY_CODES).toEqual([...COUNTRY_CODES].sort());
    for (const code of ["US", "CA", "GB", "AU", "NZ", "IE", "ZA"]) expect(COUNTRY_CODES).toContain(code);
  });
});
