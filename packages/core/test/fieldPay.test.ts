import { describe, expect, it } from "vitest";
import { FIELD_PAYMENTS, fieldInvoiceKind, fieldPayments, takesPaymentsOnSite } from "../src/fieldPay";

describe("who takes payments on site", () => {
  it("is the office unless the business chose more, whatever else is saved there", () => {
    expect(fieldPayments({})).toBe("office");
    expect(fieldPayments(null)).toBe("office");
    expect(fieldPayments({ field_payments: "everyone" })).toBe("office");
    expect(fieldPayments({ field_payments: "crew_lead" })).toBe("crew_lead");
    expect(fieldPayments({ field_payments: "crew" })).toBe("crew");
    expect(FIELD_PAYMENTS.map((o) => o.value)).toEqual(["office", "crew_lead", "crew"]);
  });

  it("is always the owner, and the office or an admin with Invoices and payments", () => {
    for (const setting of ["office", "crew_lead", "crew"] as const) {
      expect(takesPaymentsOnSite("owner", [], setting)).toBe(true);
      expect(takesPaymentsOnSite("office", ["invoices"], setting)).toBe(true);
      expect(takesPaymentsOnSite("admin", ["invoices"], setting)).toBe(true);
      // A custom office role without the money doesn't.
      expect(takesPaymentsOnSite("office", ["sales"], setting)).toBe(false);
    }
  });

  it("lets crew leads, then field crew, only when the business says so, and never an estimator or a sub", () => {
    expect(takesPaymentsOnSite("crew_lead", [], "office")).toBe(false);
    expect(takesPaymentsOnSite("crew_lead", [], "crew_lead")).toBe(true);
    expect(takesPaymentsOnSite("field_crew", [], "crew_lead")).toBe(false);
    expect(takesPaymentsOnSite("field_crew", [], "crew")).toBe(true);
    for (const setting of ["office", "crew_lead", "crew"] as const) {
      expect(takesPaymentsOnSite("estimator", ["sales"], setting)).toBe(false);
      expect(takesPaymentsOnSite("subcontractor", [], setting)).toBe(false);
    }
  });
});

describe("the invoice a visit is paid on", () => {
  it("is a one-off job's final invoice, a per-visit job's visits, and none for a fixed price billed by the month", () => {
    expect(fieldInvoiceKind({ kind: "one_off", pricing: null })).toBe("standard");
    expect(fieldInvoiceKind({ kind: "recurring", pricing: "per_visit" })).toBe("visits");
    expect(fieldInvoiceKind({ kind: "recurring", pricing: null })).toBe("visits");
    expect(fieldInvoiceKind({ kind: "recurring", pricing: "fixed" })).toBeNull();
  });
});
