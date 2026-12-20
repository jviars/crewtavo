/**
 * What the server prints and sends to Stripe in English, pinned word for word: the data the PDF's
 * template is given, the words the PDF comes out with, the print-error pages, the payload that makes a
 * Stripe customer, and the labels on a Stripe invoice and a booking's checkout page. With the language
 * choice off (as these tests set it) every one of them is exactly this, whatever language a client or a business has
 * saved. Never edit what's expected here: if a line fails, the change that broke it is wrong.
 */
import { createHash } from "node:crypto";
import { DEFAULT_TEMPLATE, templateSettings, type TemplateSettings } from "@crewtavo/core/documents";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { setLanguageChoice } from "@crewtavo/core/i18n";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { DocumentCompany, DocumentData } from "../../web/src/features/documents/types";
import type { Env } from "../src/env";
import { memoryDb, type MemoryDb } from "./fixtures/memoryDb";

const world = vi.hoisted(() => ({ db: null as unknown as MemoryDb, company: "00000000-0000-4000-8000-000000000001", limited: false, rendering: null as unknown }));
vi.mock("../src/lib/storedFile", () => ({ storedFile: async () => null }));
vi.mock("../src/lib/monitoring", async (original) => ({ ...(await original<typeof import("../src/lib/monitoring")>()), reportError: () => undefined }));
vi.mock("../src/lib/supabase", async (original) => {
  const { memoryClient } = await import("./fixtures/memoryDb");
  return { ...(await original<typeof import("../src/lib/supabase")>()), adminClient: () => memoryClient(() => world.db) };
});
vi.mock("../src/lib/limit", async (original) => ({ ...(await original<typeof import("../src/lib/limit")>()), allow: async () => !world.limited }));
vi.mock("../src/pdf/render", async (original) => {
  const real = await original<typeof import("../src/pdf/render")>();
  return { ...real, renderDocument: (...args: Parameters<typeof real.renderDocument>) => (world.rendering ? Promise.reject(world.rendering) : real.renderDocument(...args)) };
});
vi.mock("../src/integrations/tokens", async (original) => ({
  ...(await original<typeof import("../src/integrations/tokens")>()),
  loadSecret: async () => ({ api_key: "sk_test_pin", extra: { account_id: "acct_pin" } }),
}));

const { adminClient } = await import("../src/lib/supabase");
const { documentView } = await import("../src/pdf/document");
const { documentPdf, printTicket } = await import("../src/services/documentPdf");
const { documentPdfRoutes } = await import("../src/routes/documentPdf");
const { stripeLineItems } = await import("../src/services/stripe");
const { Busy, TookTooLong } = await import("../src/pdf/threads");
const { bookingCheckout, chargeTip, syncStripeInvoice } = await import("../src/integrations/stripe");

// Written for the language choice off, and kept that way here: it's on in the app since 2026-12-19.
beforeAll(() => setLanguageChoice(false));
afterAll(() => setLanguageChoice(true));

const COMPANY_ID = world.company;
const CLIENT_ID = "00000000-0000-4000-8000-0000000000c1";
const INVOICE_ID = "00000000-0000-4000-8000-0000000000e1";
const env = { SUPABASE_URL: "https://example.supabase.co", SUPABASE_SECRET_KEY: "sb_secret_test", APP_URL: "https://crew.example.com" } as Env;

const company: DocumentCompany = { name: "Arrington Paving", phone: "(540) 483-5606", email: "info@example.com", website: "https://arrington.example.com/", address: ["160 Energy Blvd", "Rocky Mount, VA 24151"], logo: null, settings: {} };
const line = (name: string, total: number, description?: string) => ({ name, description, quantity: 1, unit: "", unit_price: total, total });

/** An invoice with everything the PDF can say on one: the strip, a discount, credits, tax, payments and what's left. */
const invoice: DocumentData = {
  kind: "invoice",
  number: 1042,
  locale: "es",
  date: "2026-11-05",
  dueOn: "2026-12-05",
  title: "Driveway and sealcoat",
  facts: ["Job 17"],
  client: { name: "Alex Morgan", lines: ["1482 Maple Ave", "Springfield, IL 62704"] },
  lines: [
    line("Asphalt driveway", 4200, "3 in. compacted"),
    { name: "Mulch", description: "", quantity: 3, unit: "yd", unit_price: 33.335, total: 100.01 },
    { name: "Labor", description: null, quantity: 6, unit: "hours", unit_price: 55, total: 330, list_price: 60 },
    line("Crack fill", 180),
  ],
  subtotal: 4810.01,
  discount: 100,
  discountLabel: "Promo code SPRING",
  credits: [{ label: "Referral credit: thanks for referring Maria", amount: 25 }],
  tax: 378.8,
  taxRate: 0.08,
  taxExempt: "Certificate 77",
  total: 5063.81,
  payments: [{ label: "Paid November 5, 2026", amount: 500 }, { label: "Refunded November 6, 2026", amount: -50 }],
  balanceDue: 4613.81,
  notes: "Gate code 4411.\n\nThank you for the work.",
};

const section = (id: string, title: string, place: "signatures" | "terms", initials = false) => ({
  id,
  title,
  html: "",
  place,
  initials,
  blocks: [
    { kind: "p" as const, html: "We stand behind our <strong>workmanship</strong> &amp; materials." },
    { kind: "li" as const, list: "ul" as const, number: 1, html: "Two years on the surface" },
    { kind: "h3" as const, html: "Sealcoat" },
    { kind: "quote" as const, quote: 1, html: "Cure for 48 hours" },
    { kind: "hr" as const },
    { kind: "row" as const, table: 1, head: true, columns: 2, cells: [{ tag: "th" as const, html: "Item", colSpan: 1 }, { tag: "th" as const, html: "Cost", colSpan: 1 }] },
    { kind: "row" as const, table: 1, head: false, columns: 2, cells: [{ tag: "td" as const, html: "Seal", colSpan: 1 }, { tag: "td" as const, html: "$10", colSpan: 1 }] },
  ],
});

/** A signed estimate with options, a deposit, a repeating schedule, signatures and a contract with terms pages. */
const estimate: DocumentData = {
  kind: "estimate",
  number: 77,
  locale: "es",
  date: "2026-11-05T15:00:00Z",
  validUntil: "2026-12-05",
  facts: ["Your choice: Better · Designer shingle"],
  client: { name: "Pat Client", lines: ["12 Oak St"] },
  lines: [line("Tear off and replace", 9000), { name: "Edging", description: "Both sides", quantity: 210, unit: "feet", unit_price: 2, total: 420 }, { name: "Ridge cap", description: "", quantity: 1, unit: "lump sum", unit_price: 300, total: 300 }],
  subtotal: 9720,
  discount: 0,
  tax: 0,
  taxRate: null,
  total: 9720,
  deposit: 2000,
  repeats: "Every 2 weeks, Tuesday",
  notes: "Not included: Drip edge and Ridge cap.",
  signatures: { customer: { name: "Pat Client", image: null, date: "2026-11-06T03:30:00Z" } },
  options: [
    { id: "a", name: "Standard shingle", tier: "Good", picture: null, style: "shingle", highlights: ["25-year shingle", "Synthetic underlayment"], warranty: "10 years", total: 8000, chosen: false },
    { id: "b", name: "Designer shingle", tier: "Better", picture: null, style: "designer", highlights: ["Lifetime shingle"], warranty: "Lifetime on materials", total: 9720, chosen: true },
  ],
  contract: { sections: [section("s1", "Warranty", "signatures", true), section("s2", "Payment terms", "terms")] },
};

const template: TemplateSettings = { ...DEFAULT_TEMPLATE, tagline: "Paving · Sealcoating", license: "RC-104882", insurer: "Blue Ridge Mutual", terms: "Payment: due on receipt.\nChanges: only in writing.", footer: "Thank you for your business", customer_label: "Customer", company_label: "", sign_dates: true, page_numbers: true };
const own = { name: "Arrington Paving", phone: "(540) 483-5606", email: "info@example.com", website: "https://arrington.example.com/", address: ["160 Energy Blvd", "Rocky Mount, VA 24151"], logo: null, settings: {}, taxName: "VAT", taxNumber: "GB123456789", paper: "a4" as const };

const input = (data: DocumentData, extra: Record<string, unknown> = {}) => ({ template, company: own, data, pictures: new Map(), currency: "GBP", timeZone: "Europe/London", country: "GB", ...extra });

describe("the data the PDF's template is given, in English", () => {
  it("is what an invoice says", () => {
    expect(documentView(input(invoice) as never)).toMatchInlineSnapshot(`
      {
        "author": "Arrington Paving",
        "color": "#1f4e79",
        "font": [
          "Figtree",
          "Noto Sans",
        ],
        "footer": {
          "numbers": true,
          "own": null,
          "words": "Thank you for your business",
        },
        "g": {
          "box": 38.4,
          "boxWidth": 716.9000000000001,
          "footer": 24.6,
          "fullSheet": false,
          "margin": 38.4,
          "pad": 6,
          "running": 21.6,
        },
        "letterhead": {
          "initials": "AP",
          "insurer": "Insured by Blue Ridge Mutual",
          "license": "License RC-104882",
          "line": "160 Energy Blvd, Rocky Mount, VA 24151 · (540) 483-5606 · info@example.com · arrington.example.com",
          "lines": [
            "160 Energy Blvd",
            "Rocky Mount, VA 24151",
            "(540) 483-5606 · info@example.com",
            "arrington.example.com",
          ],
          "logo": null,
          "name": "Arrington Paving",
          "own": null,
          "style": "classic",
          "tagline": "Paving · Sealcoating",
          "taxId": "VAT number GB123456789",
        },
        "lines": [
          {
            "amount": "£4,200.00",
            "description": "3 in. compacted",
            "name": "Asphalt driveway",
            "price": "£4,200.00",
            "quantity": "1",
            "was": "",
          },
          {
            "amount": "£100.01",
            "description": "",
            "name": "Mulch",
            "price": "£33.34",
            "quantity": "3 yd",
            "was": "",
          },
          {
            "amount": "£330.00",
            "description": "",
            "name": "Labor",
            "price": "£55.00",
            "quantity": "6 hr",
            "was": "£60.00",
          },
          {
            "amount": "£180.00",
            "description": "",
            "name": "Crack fill",
            "price": "£180.00",
            "quantity": "1",
            "was": "",
          },
        ],
        "notes": [
          "Gate code 4411.",
          "Thank you for the work.",
        ],
        "onColor": "#ffffff",
        "options": [],
        "page": {
          "bodyTop": 26,
          "bottom": 83,
          "height": 1122.5,
          "top": 86,
          "width": 793.7,
          "x": 44.4,
        },
        "parties": {
          "client": "Alex Morgan",
          "eyebrow": "Bill to",
          "heading": "Invoice",
          "lines": [
            "1482 Maple Ave",
            "Springfield, IL 62704",
          ],
          "meta": [
            "No. 1042",
            "5 November 2026",
            "Due 5 December 2026",
          ],
        },
        "running": "Arrington Paving · Invoice No. 1042",
        "sections": [],
        "signatures": null,
        "strip": {
          "facts": [
            "Job 17",
          ],
          "title": "Driveway and sealcoat",
        },
        "termSections": [],
        "terms": [
          "Payment: due on receipt.
      Changes: only in writing.",
        ],
        "textColor": "#1f4e79",
        "title": "Invoice 1042",
        "totals": [
          {
            "label": "Subtotal",
            "value": "£4,810.01",
          },
          {
            "label": "Promo code SPRING",
            "value": "−£100.00",
          },
          {
            "label": "Referral credit: thanks for referring Maria",
            "value": "−£25.00",
          },
          {
            "label": "VAT (8%)",
            "value": "£378.80",
          },
          {
            "label": "Tax exempt · Certificate 77",
            "value": "£0.00",
          },
          {
            "grand": true,
            "label": "Total",
            "value": "£5,063.81",
          },
          {
            "label": "Paid November 5, 2026",
            "value": "−£500.00",
          },
          {
            "label": "Refunded November 6, 2026",
            "value": "+£50.00",
          },
          {
            "grand": true,
            "label": "Balance due",
            "value": "£4,613.81",
          },
        ],
      }
    `);
  });

  it("is what a signed estimate with options and terms pages says", () => {
    expect(documentView(input(estimate, { country: "US", currency: "USD", company: { ...own, paper: "letter", taxName: undefined, taxNumber: null } }) as never)).toMatchInlineSnapshot(`
      {
        "author": "Arrington Paving",
        "color": "#1f4e79",
        "font": [
          "Figtree",
          "Noto Sans",
        ],
        "footer": {
          "numbers": true,
          "own": null,
          "words": "Thank you for your business",
        },
        "g": {
          "box": 38.4,
          "boxWidth": 739.2,
          "footer": 24.6,
          "fullSheet": false,
          "margin": 38.4,
          "pad": 6,
          "running": 21.6,
        },
        "letterhead": {
          "initials": "AP",
          "insurer": "Insured by Blue Ridge Mutual",
          "license": "License RC-104882",
          "line": "160 Energy Blvd, Rocky Mount, VA 24151 · (540) 483-5606 · info@example.com · arrington.example.com",
          "lines": [
            "160 Energy Blvd",
            "Rocky Mount, VA 24151",
            "(540) 483-5606 · info@example.com",
            "arrington.example.com",
          ],
          "logo": null,
          "name": "Arrington Paving",
          "own": null,
          "style": "classic",
          "tagline": "Paving · Sealcoating",
          "taxId": "",
        },
        "lines": [
          {
            "amount": "$9,000.00",
            "description": "",
            "name": "Tear off and replace",
            "price": "$9,000.00",
            "quantity": "1",
            "was": "",
          },
          {
            "amount": "$420.00",
            "description": "Both sides",
            "name": "Edging",
            "price": "$2.00",
            "quantity": "210 ft",
            "was": "",
          },
          {
            "amount": "$300.00",
            "description": "",
            "name": "Ridge cap",
            "price": "$300.00",
            "quantity": "1",
            "was": "",
          },
        ],
        "notes": [
          "Not included: Drip edge and Ridge cap.",
        ],
        "onColor": "#ffffff",
        "options": [
          {
            "chosen": false,
            "highlights": [
              "25-year shingle",
              "Synthetic underlayment",
            ],
            "name": "Standard shingle",
            "picture": null,
            "swatch": "#5b6770",
            "tier": "Good",
            "total": "$8,000.00",
            "warranty": "10 years",
          },
          {
            "chosen": true,
            "highlights": [
              "Lifetime shingle",
            ],
            "name": "Designer shingle",
            "picture": null,
            "swatch": "#6e5a4b",
            "tier": "Better",
            "total": "$9,720.00",
            "warranty": "Lifetime on materials",
          },
        ],
        "page": {
          "bodyTop": 26,
          "bottom": 83,
          "height": 1056,
          "top": 86,
          "width": 816,
          "x": 44.4,
        },
        "parties": {
          "client": "Pat Client",
          "eyebrow": "Prepared for",
          "heading": "Estimate",
          "lines": [
            "12 Oak St",
          ],
          "meta": [
            "No. 77",
            "November 5, 2026",
            "Good until December 5, 2026",
          ],
        },
        "running": "Arrington Paving · Estimate No. 77",
        "sections": [
          {
            "blocks": [
              {
                "kind": "p",
                "runs": [
                  {
                    "t": "We stand behind our ",
                  },
                  {
                    "b": true,
                    "t": "workmanship",
                  },
                  {
                    "t": " & materials.",
                  },
                ],
                "top": 6,
              },
              {
                "kind": "li",
                "marker": "•",
                "runs": [
                  {
                    "t": "Two years on the surface",
                  },
                ],
                "top": 8,
              },
              {
                "kind": "h",
                "runs": [
                  {
                    "t": "Sealcoat",
                  },
                ],
                "top": 12,
              },
              {
                "kind": "quote",
                "runs": [
                  {
                    "t": "Cure for 48 hours",
                  },
                ],
                "top": 8,
              },
              {
                "kind": "hr",
                "top": 10,
              },
              {
                "columns": 2,
                "kind": "table",
                "rows": [
                  {
                    "cells": [
                      {
                        "head": true,
                        "runs": [
                          {
                            "t": "Item",
                          },
                        ],
                        "span": 1,
                      },
                      {
                        "head": true,
                        "runs": [
                          {
                            "t": "Cost",
                          },
                        ],
                        "span": 1,
                      },
                    ],
                    "columns": 2,
                  },
                  {
                    "cells": [
                      {
                        "head": false,
                        "runs": [
                          {
                            "t": "Seal",
                          },
                        ],
                        "span": 1,
                      },
                      {
                        "head": false,
                        "runs": [
                          {
                            "t": "$10",
                          },
                        ],
                        "span": 1,
                      },
                    ],
                    "columns": 2,
                  },
                ],
                "top": 8,
              },
            ],
            "initials": {
              "date": "",
              "picture": null,
            },
            "title": "Warranty",
          },
        ],
        "signatures": {
          "dates": true,
          "intro": "By signing, you agree to this estimate and the terms on the pages that follow.",
          "lines": [
            {
              "date": "",
              "label": "Customer",
              "name": "Pat Client",
              "picture": null,
            },
            {
              "date": "",
              "label": "Arrington Paving representative",
              "name": "",
              "picture": null,
            },
          ],
        },
        "strip": {
          "facts": [
            "Your choice: Better · Designer shingle",
          ],
          "title": "",
        },
        "termSections": [
          {
            "blocks": [
              {
                "kind": "p",
                "runs": [
                  {
                    "t": "We stand behind our ",
                  },
                  {
                    "b": true,
                    "t": "workmanship",
                  },
                  {
                    "t": " & materials.",
                  },
                ],
                "top": 6,
              },
              {
                "kind": "li",
                "marker": "•",
                "runs": [
                  {
                    "t": "Two years on the surface",
                  },
                ],
                "top": 8,
              },
              {
                "kind": "h",
                "runs": [
                  {
                    "t": "Sealcoat",
                  },
                ],
                "top": 12,
              },
              {
                "kind": "quote",
                "runs": [
                  {
                    "t": "Cure for 48 hours",
                  },
                ],
                "top": 8,
              },
              {
                "kind": "hr",
                "top": 10,
              },
              {
                "columns": 2,
                "kind": "table",
                "rows": [
                  {
                    "cells": [
                      {
                        "head": true,
                        "runs": [
                          {
                            "t": "Item",
                          },
                        ],
                        "span": 1,
                      },
                      {
                        "head": true,
                        "runs": [
                          {
                            "t": "Cost",
                          },
                        ],
                        "span": 1,
                      },
                    ],
                    "columns": 2,
                  },
                  {
                    "cells": [
                      {
                        "head": false,
                        "runs": [
                          {
                            "t": "Seal",
                          },
                        ],
                        "span": 1,
                      },
                      {
                        "head": false,
                        "runs": [
                          {
                            "t": "$10",
                          },
                        ],
                        "span": 1,
                      },
                    ],
                    "columns": 2,
                  },
                ],
                "top": 8,
              },
            ],
            "initials": null,
            "title": "Payment terms",
          },
        ],
        "terms": [
          "Payment: due on receipt.
      Changes: only in writing.",
        ],
        "textColor": "#1f4e79",
        "title": "Estimate 77",
        "totals": [
          {
            "label": "Subtotal",
            "value": "$9,720.00",
          },
          {
            "grand": true,
            "label": "Total per visit",
            "value": "$9,720.00",
          },
          {
            "label": "How often",
            "value": "Every 2 weeks, Tuesday",
          },
          {
            "label": "Deposit to get on the schedule",
            "value": "$2,000.00",
          },
        ],
      }
    `);
  });

  it("is what another paper (a purchase order) says", () => {
    expect(documentView(input({ ...invoice, kind: "invoice" }, { paper: { kind: "Purchase order", eyebrow: "Order from" } }) as never)).toMatchInlineSnapshot(`
      {
        "author": "Arrington Paving",
        "color": "#1f4e79",
        "font": [
          "Figtree",
          "Noto Sans",
        ],
        "footer": {
          "numbers": true,
          "own": null,
          "words": "Thank you for your business",
        },
        "g": {
          "box": 38.4,
          "boxWidth": 716.9000000000001,
          "footer": 24.6,
          "fullSheet": false,
          "margin": 38.4,
          "pad": 6,
          "running": 21.6,
        },
        "letterhead": {
          "initials": "AP",
          "insurer": "Insured by Blue Ridge Mutual",
          "license": "License RC-104882",
          "line": "160 Energy Blvd, Rocky Mount, VA 24151 · (540) 483-5606 · info@example.com · arrington.example.com",
          "lines": [
            "160 Energy Blvd",
            "Rocky Mount, VA 24151",
            "(540) 483-5606 · info@example.com",
            "arrington.example.com",
          ],
          "logo": null,
          "name": "Arrington Paving",
          "own": null,
          "style": "classic",
          "tagline": "Paving · Sealcoating",
          "taxId": "VAT number GB123456789",
        },
        "lines": [
          {
            "amount": "£4,200.00",
            "description": "3 in. compacted",
            "name": "Asphalt driveway",
            "price": "£4,200.00",
            "quantity": "1",
            "was": "",
          },
          {
            "amount": "£100.01",
            "description": "",
            "name": "Mulch",
            "price": "£33.34",
            "quantity": "3 yd",
            "was": "",
          },
          {
            "amount": "£330.00",
            "description": "",
            "name": "Labor",
            "price": "£55.00",
            "quantity": "6 hr",
            "was": "£60.00",
          },
          {
            "amount": "£180.00",
            "description": "",
            "name": "Crack fill",
            "price": "£180.00",
            "quantity": "1",
            "was": "",
          },
        ],
        "notes": [
          "Gate code 4411.",
          "Thank you for the work.",
        ],
        "onColor": "#ffffff",
        "options": [],
        "page": {
          "bodyTop": 26,
          "bottom": 83,
          "height": 1122.5,
          "top": 86,
          "width": 793.7,
          "x": 44.4,
        },
        "parties": {
          "client": "Alex Morgan",
          "eyebrow": "Order from",
          "heading": "Purchase order",
          "lines": [
            "1482 Maple Ave",
            "Springfield, IL 62704",
          ],
          "meta": [
            "No. 1042",
            "5 November 2026",
            "Due 5 December 2026",
          ],
        },
        "running": "Arrington Paving · Purchase order No. 1042",
        "sections": [],
        "signatures": null,
        "strip": {
          "facts": [
            "Job 17",
          ],
          "title": "Driveway and sealcoat",
        },
        "termSections": [],
        "terms": [],
        "textColor": "#1f4e79",
        "title": "Purchase order 1042",
        "totals": [
          {
            "label": "Subtotal",
            "value": "£4,810.01",
          },
          {
            "label": "Promo code SPRING",
            "value": "−£100.00",
          },
          {
            "label": "Referral credit: thanks for referring Maria",
            "value": "−£25.00",
          },
          {
            "label": "VAT (8%)",
            "value": "£378.80",
          },
          {
            "label": "Tax exempt · Certificate 77",
            "value": "£0.00",
          },
          {
            "grand": true,
            "label": "Total",
            "value": "£5,063.81",
          },
          {
            "label": "Paid November 5, 2026",
            "value": "−£500.00",
          },
          {
            "label": "Refunded November 6, 2026",
            "value": "+£50.00",
          },
          {
            "grand": true,
            "label": "Balance due",
            "value": "£4,613.81",
          },
        ],
      }
    `);
  });
});

/** A PDF read back as the words on each sheet. */
async function words(pdf: Uint8Array): Promise<string[]> {
  const doc = await getDocument({ data: new Uint8Array(pdf), verbosity: 0 }).promise;
  const out: string[] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const content = await (await doc.getPage(n)).getTextContent();
    out.push(content.items.map((item) => ("str" in item ? item.str : "")).join(" ").replace(/\s+/g, " "));
  }
  return out;
}
const pdf = async (data: DocumentData, extra: Partial<{ company: DocumentCompany; currency: string; timeZone: string }> = {}) =>
  words(await documentPdf(env, { companyId: COMPANY_ID, template, company: own, data, currency: "GBP", timeZone: "Europe/London", ...extra }));

beforeEach(() => {
  world.db = memoryDb({ companies: [{ id: COMPANY_ID, country: "GB" }] });
  world.limited = false;
  world.rendering = null;
});

describe("the words a PDF comes out with, in English", () => {
  it("are an invoice's", async () => {
    expect(await pdf(invoice)).toMatchInlineSnapshot(`
      [
        "Thank you for your business Page 1 of 1 AP Arrington Paving Paving · Sealcoating 160 Energy Blvd Rocky Mount, VA 24151 (540) 483-5606 · info@example.com arrington.example.com License RC-104882 Insured by Blue Ridge Mutual VAT number GB123456789 B I L L T O Alex Morgan 1482 Maple Ave Springfield, IL 62704 INVOICE No. 1042 5 November 2026 Due 5 December 2026 Driveway and sealcoat Job 17 DESCRIPTION QTY PRICE AMOUNT Asphalt driveway 3 in. compacted 1 £4,200.00 £4,200.00 Mulch 3 yd £33.34 £100.01 Labor 6 hr £60.00 £55.00 £330.00 Crack fill 1 £180.00 £180.00 Subtotal £4,810.01 Promo code SPRING −£100.00 Referral credit: thanks for referring Maria −£25.00 VAT (8%) £378.80 Tax exempt · Certificate 77 £0.00 Total £5,063.81 Paid November 5, 2026 −£500.00 Refunded November 6, 2026 +£50.00 Balance due £4,613.81 N OT E S Gate code 4411. Thank you for the work. Payment: due on receipt. Changes: only in writing.",
      ]
    `);
  });

  it("are a signed estimate's", async () => {
    world.db = memoryDb({ companies: [{ id: COMPANY_ID, country: "US" }] });
    expect(await pdf(estimate, { company: { ...own, paper: "letter" }, currency: "USD", timeZone: "America/New_York" })).toMatchInlineSnapshot(`
      [
        "Thank you for your business Page 1 of 3 AP Arrington Paving Paving · Sealcoating 160 Energy Blvd Rocky Mount, VA 24151 (540) 483-5606 · info@example.com arrington.example.com License RC-104882 Insured by Blue Ridge Mutual VAT number GB123456789 P R E P A R E D F O R Pat Client 12 Oak St ESTIMATE No. 77 November 5, 2026 Good until December 5, 2026 Your choice: Better · Designer shingle Y O U R O P T I O N S GOOD Standard shingle • 25-year shingle • Synthetic underlayment 10 years $8,000.00 BETTER Designer shingle • Lifetime shingle Lifetime on materials $9,720.00 DESCRIPTION QTY PRICE AMOUNT Tear off and replace 1 $9,000.00 $9,000.00 Edging Both sides 210 ft $2.00 $420.00 Ridge cap 1 $300.00 $300.00 Subtotal $9,720.00 Total per visit $9,720.00 How often Every 2 weeks, Tuesday Deposit to get on the schedule $2,000.00",
        "Arrington Paving · Estimate No. 77 continued Thank you for your business Page 2 of 3 N OT E S Not included: Drip edge and Ridge cap. Payment: due on receipt. Changes: only in writing. Warranty We stand behind our workmanship & materials. • Two years on the surface Sealcoat Cure for 48 hours Item Cost Seal $10 Initials By signing, you agree to this estimate and the terms on the pages that follow. Customer Date Pat Client Arrington Paving representative Date",
        "Arrington Paving · Estimate No. 77 continued Thank you for your business Page 3 of 3 Terms and conditions Payment terms We stand behind our workmanship & materials. • Two years on the surface Sealcoat Cure for 48 hours Item Cost Seal $10",
      ]
    `);
  });
});

describe("the page a print that can't be made shows, in English", () => {
  const post = async (document: string, file = "Invoice%201042.pdf", ticket?: string) => {
    const body = new FormData();
    body.set("ticket", ticket ?? (await printTicket(env, COMPANY_ID)));
    body.set("document", document);
    return documentPdfRoutes.request(`/public/documents/${file}`, { method: "POST", body }, env);
  };
  /** Its status, title, heading, words, language and a hash of the whole page. */
  const page = async (res: Response) => {
    const html = await res.text();
    const find = (tag: string) => new RegExp(`<${tag}[^>]*>([^<]*)</${tag}>`).exec(html)?.[1];
    return { status: res.status, cache: res.headers.get("cache-control"), lang: /<html lang="(\w+)"/.exec(html)?.[1], title: find("title"), heading: find("h1"), text: /<\/h1>\s*<p>([^<]*)<\/p>/.exec(html)?.[1], hash: createHash("sha256").update(html).digest("hex").slice(0, 16) };
  };
  const sent = (data: unknown) => JSON.stringify({ template: templateSettings({}), company, currency: "USD", data });

  it("says each thing that can go wrong", async () => {
    const hubless = { ...invoice, locale: "es" as const };
    const tooBig = { ...hubless, lines: Array.from({ length: 200 }, (_, i) => line(`Item ${i}`, 1, "x".repeat(5_000))) };
    const pages = {
      notAName: await page(await post(sent(hubless), "x.html")),
      noTicket: await page(await post(sent(hubless), undefined, "not.a-ticket")),
      notJson: await page(await post("not json")),
      notADocument: await page(await post(JSON.stringify({ template: {}, company, currency: "USD", data: { ...hubless, kind: "receipt" } }))),
      wrongTicket: await page(await post(sent(hubless), undefined, await printTicket(env, COMPANY_ID, { kind: "invoice", number: 1 }))),
      tooBig: await page(await post(sent(tooBig))),
    };
    expect(pages).toMatchInlineSnapshot(`
      {
        "noTicket": {
          "cache": "no-store",
          "hash": "ca54fd7267f6acb8",
          "heading": "Couldn't make the PDF",
          "lang": "en",
          "status": 403,
          "text": "This print has run out. Close this tab and try Print again.",
          "title": "Couldn't make the PDF",
        },
        "notADocument": {
          "cache": "no-store",
          "hash": "be73e6c7e42f47f4",
          "heading": "Couldn't make the PDF",
          "lang": "en",
          "status": 400,
          "text": "This isn't a document to print. Close this tab and try Print again.",
          "title": "Couldn't make the PDF",
        },
        "notAName": {
          "cache": "no-store",
          "hash": "be73e6c7e42f47f4",
          "heading": "Couldn't make the PDF",
          "lang": "en",
          "status": 404,
          "text": "This isn't a document to print. Close this tab and try Print again.",
          "title": "Couldn't make the PDF",
        },
        "notJson": {
          "cache": "no-store",
          "hash": "be73e6c7e42f47f4",
          "heading": "Couldn't make the PDF",
          "lang": "en",
          "status": 400,
          "text": "This isn't a document to print. Close this tab and try Print again.",
          "title": "Couldn't make the PDF",
        },
        "tooBig": {
          "cache": "no-store",
          "hash": "69a337c3c4c59653",
          "heading": "Couldn't make the PDF",
          "lang": "en",
          "status": 413,
          "text": "This document is too big to make into a PDF. Print the page itself instead, from your browser's Share or File menu.",
          "title": "Couldn't make the PDF",
        },
        "wrongTicket": {
          "cache": "no-store",
          "hash": "e795cf3761c35323",
          "heading": "Couldn't make the PDF",
          "lang": "en",
          "status": 403,
          "text": "This isn't the document this page prints. Close this tab and try Print again.",
          "title": "Couldn't make the PDF",
        },
      }
    `);
  });

  it("says too many are being asked for, being made, or took too long, or went wrong", async () => {
    const ask = async () => page(await post(sent(invoice)));
    world.limited = true;
    const limited = await ask();
    world.limited = false;
    world.rendering = new Busy();
    const busy = await ask();
    world.rendering = new TookTooLong(20_000);
    const slow = await ask();
    world.rendering = new Error("Typst fell over");
    const broken = await ask();
    expect({ limited, busy, slow, broken }).toMatchInlineSnapshot(`
      {
        "broken": {
          "cache": "no-store",
          "hash": "04c02341101c71be",
          "heading": "Couldn't make the PDF",
          "lang": "en",
          "status": 500,
          "text": "Something went wrong making it. Close this tab and try Print again. Or print the page itself, from your browser's Share or File menu.",
          "title": "Couldn't make the PDF",
        },
        "busy": {
          "cache": "no-store",
          "hash": "69f929e1590f9e2e",
          "heading": "Couldn't make the PDF",
          "lang": "en",
          "status": 503,
          "text": "Lots of PDFs are being made right now. Wait a minute, then try Print again.",
          "title": "Couldn't make the PDF",
        },
        "limited": {
          "cache": "no-store",
          "hash": "dda7b6486ba9d917",
          "heading": "Couldn't make the PDF",
          "lang": "en",
          "status": 429,
          "text": "That's a lot of PDFs at once. Wait a few minutes, then try Print again.",
          "title": "Couldn't make the PDF",
        },
        "slow": {
          "cache": "no-store",
          "hash": "efb226fa7deec994",
          "heading": "Couldn't make the PDF",
          "lang": "en",
          "status": 500,
          "text": "This document took too long to make into a PDF. Print the page itself instead, from your browser's Share or File menu.",
          "title": "Couldn't make the PDF",
        },
      }
    `);
  });

  it("names the file it makes for an invoice and for an estimate", async () => {
    const ok = await post(sent(invoice));
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-disposition")).toBe('inline; filename="Invoice 1042.pdf"');
    const quote = await post(sent({ ...estimate, signatures: undefined }), "Estimate%2077.pdf");
    expect(quote.headers.get("content-disposition")).toBe('inline; filename="Estimate 77.pdf"');
  });
});

describe("the labels on a Stripe invoice, in English", () => {
  const billable = {
    number: 42, subject: "Spring cleanup", subtotal: 160, discount_amount: 10, credit_amount: 15,
    credits: [{ amount: 10, note: "Referral credit" }, { amount: 5, note: "Referral credit: thanks for referring Maria" }, { amount: 5, note: "Custom note" }],
    tax_rate: 0.0825, tax_amount: 12, retainage_pct: 10, retainage_amount: 16, amount_paid: 20, balance_due: 100, promo: { code: "SPRING" },
    lines: [{ name: "Weekly mowing", quantity: 4, unit: "visit", unit_price: 35, sort: 1 }, { name: "Edging", quantity: 1, unit: "ea", unit_price: 20, sort: 2 }],
  };

  it("are each fixed label, in the order they print", () => {
    expect(stripeLineItems(billable, 700, "USD", "Tax")).toMatchInlineSnapshot(`
      [
        {
          "amount": 14000,
          "description": "Weekly mowing (4 visit × $35.00)",
        },
        {
          "amount": 2000,
          "description": "Edging",
        },
        {
          "amount": -1000,
          "description": "Discount (SPRING)",
        },
        {
          "amount": -1000,
          "description": "Referral credit",
        },
        {
          "amount": -500,
          "description": "Referral credit: thanks for referring Maria",
        },
        {
          "amount": 1200,
          "description": "Tax (8.25%)",
        },
        {
          "amount": -1600,
          "description": "Retainage held (10%), billed later",
        },
        {
          "amount": -2000,
          "description": "Already paid",
        },
        {
          "amount": 700,
          "description": "Tip for the crew",
        },
        {
          "amount": -1100,
          "description": "Rounding",
        },
      ]
    `);
    expect(stripeLineItems({ ...billable, promo: null, credits: [], credit_amount: 0 }, 0, "USD", "VAT")).toMatchInlineSnapshot(`
      [
        {
          "amount": 14000,
          "description": "Weekly mowing (4 visit × $35.00)",
        },
        {
          "amount": 2000,
          "description": "Edging",
        },
        {
          "amount": -1000,
          "description": "Discount",
        },
        {
          "amount": 1200,
          "description": "VAT (8.25%)",
        },
        {
          "amount": -1600,
          "description": "Retainage held (10%), billed later",
        },
        {
          "amount": -2000,
          "description": "Already paid",
        },
        {
          "amount": -2600,
          "description": "Rounding",
        },
      ]
    `);
    expect(stripeLineItems({ ...billable, lines: Array.from({ length: 21 }, (_, i) => ({ name: `Line ${i}`, quantity: 1, unit: "ea", unit_price: 5, sort: i })), subtotal: 105 }, 0, "USD", "Tax")).toMatchInlineSnapshot(`
      [
        {
          "amount": 10500,
          "description": "Invoice #42: Spring cleanup (21 items)",
        },
        {
          "amount": -1000,
          "description": "Discount (SPRING)",
        },
        {
          "amount": -1000,
          "description": "Referral credit",
        },
        {
          "amount": -500,
          "description": "Referral credit: thanks for referring Maria",
        },
        {
          "amount": 1200,
          "description": "Tax (8.25%)",
        },
        {
          "amount": -1600,
          "description": "Retainage held (10%), billed later",
        },
        {
          "amount": -2000,
          "description": "Already paid",
        },
        {
          "amount": 4400,
          "description": "Rounding",
        },
      ]
    `);
  });
});

describe("what is sent to Stripe, in English", () => {
  const sentToStripe: Array<{ method: string; path: string; body: string }> = [];

  /** A Stripe that answers each call as it would and keeps what it was sent, in the order it came. */
  const fakeStripe = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = init.method ?? "GET";
    sentToStripe.push({ method, path: url.pathname, body: method === "POST" ? String(init.body) : url.searchParams.toString() });
    const json = (value: unknown) => new Response(JSON.stringify(value));
    if (url.pathname === "/v1/customers" && method === "GET") return json({ data: [], has_more: false });
    if (url.pathname === "/v1/customers") return json({ id: "cus_pin" });
    if (url.pathname === "/v1/invoices") return json({ id: "in_pin", livemode: false });
    if (url.pathname === "/v1/invoiceitems") return json({ id: "ii_pin" });
    if (url.pathname === "/v1/invoices/in_pin/finalize") return json({ id: "in_pin", status: "open", number: "N-1", hosted_invoice_url: "https://invoice.stripe.com/i/pin", livemode: false, amount_due: 0, total: 0 });
    if (url.pathname === "/v1/checkout/sessions") return json({ id: "cs_pin", url: "https://checkout.stripe.com/c/pin" });
    return new Response(JSON.stringify({ error: { message: `unexpected ${method} ${url.pathname}` } }), { status: 404 });
  });

  beforeEach(() => {
    sentToStripe.length = 0;
    fakeStripe.mockClear();
    vi.stubGlobal("fetch", fakeStripe);
    // The client and the business both have Spanish saved: with the choice off, it changes nothing.
    world.db = memoryDb({
      companies: [{ id: COMPANY_ID, name: "Green Lawn", timezone: "America/Chicago", currency: "USD", country: "US", tax_name: "VAT", tax_number: "GB123456789", settings: { locale: "es", tax_name: "VAT", tax_number: "GB123456789" } }],
      clients: [{ id: CLIENT_ID, company_id: COMPANY_ID, display_name: "Pat Client", email: "pat@example.com", phone: "+15405550123", locale: "es" }],
      invoices: [{
        id: INVOICE_ID, company_id: COMPANY_ID, client_id: CLIENT_ID, number: 42, status: "sent", subject: "Spring cleanup", notes: "Gate code 4411", due_on: "2030-01-01",
        subtotal: 160, discount_amount: 10, credit_amount: 0, tax_rate: 0.0825, tax_amount: 12, retainage_pct: 0, retainage_amount: 0, amount_paid: 20, balance_due: 142,
        promo: { code: "SPRING" }, credits: [], lines: [{ name: "Weekly mowing", quantity: 4, unit: "visit", unit_price: 40, sort: 1 }],
      }],
    });
  });

  it("makes a customer with the client's name, email and phone, and nothing about language", async () => {
    expect(await syncStripeInvoice(env, adminClient(env) as never, COMPANY_ID, INVOICE_ID)).toBe("created");
    expect(sentToStripe.filter((c) => c.path === "/v1/customers")).toMatchInlineSnapshot(`
      [
        {
          "body": "email=pat%40example.com&limit=1",
          "method": "GET",
          "path": "/v1/customers",
        },
        {
          "body": "name=Pat+Client&email=pat%40example.com&phone=%2B15405550123&metadata%5Bcrewtavo_client_id%5D=00000000-0000-4000-8000-0000000000c1",
          "method": "POST",
          "path": "/v1/customers",
        },
      ]
    `);
  });

  it("makes the invoice and its items with the fixed labels", async () => {
    await syncStripeInvoice(env, adminClient(env) as never, COMPANY_ID, INVOICE_ID);
    expect(sentToStripe.filter((c) => c.path !== "/v1/customers")).toMatchInlineSnapshot(`
      [
        {
          "body": "customer=cus_pin&currency=usd&auto_advance=false&pending_invoice_items_behavior=exclude&discounts=&collection_method=send_invoice&due_date=1893538800&description=Gate+code+4411&custom_fields%5B0%5D%5Bname%5D=Invoice&custom_fields%5B0%5D%5Bvalue%5D=%2342&custom_fields%5B1%5D%5Bname%5D=VAT+number&custom_fields%5B1%5D%5Bvalue%5D=GB123456789&metadata%5Bcrewtavo_company_id%5D=00000000-0000-4000-8000-000000000001&metadata%5Bcrewtavo_invoice_id%5D=00000000-0000-4000-8000-0000000000e1&metadata%5Btip_cents%5D=0",
          "method": "POST",
          "path": "/v1/invoices",
        },
        {
          "body": "customer=cus_pin&invoice=in_pin&currency=usd&amount=16000&description=Weekly+mowing+%284+visit+%C3%97+%2440.00%29&discountable=false",
          "method": "POST",
          "path": "/v1/invoiceitems",
        },
        {
          "body": "customer=cus_pin&invoice=in_pin&currency=usd&amount=-1000&description=Discount+%28SPRING%29&discountable=false",
          "method": "POST",
          "path": "/v1/invoiceitems",
        },
        {
          "body": "customer=cus_pin&invoice=in_pin&currency=usd&amount=1200&description=VAT+%288.25%25%29&discountable=false",
          "method": "POST",
          "path": "/v1/invoiceitems",
        },
        {
          "body": "customer=cus_pin&invoice=in_pin&currency=usd&amount=-2000&description=Already+paid&discountable=false",
          "method": "POST",
          "path": "/v1/invoiceitems",
        },
        {
          "body": "auto_advance=false",
          "method": "POST",
          "path": "/v1/invoices/in_pin/finalize",
        },
      ]
    `);
  });

  it("names a tip on a saved card, and the invoice it's for", async () => {
    const method = { stripe_customer_id: "cus_pin", stripe_payment_method_id: "pm_pin", livemode: false, stripe_account: null };
    world.db.tables.companies![0]!.settings = { ...world.db.tables.companies![0]!.settings, hub_tips: true };
    // Stripe's answer to finalizing has the tip not charged as asked, so it's undone: what was sent for it is kept.
    await chargeTip(env, adminClient(env) as never, COMPANY_ID, INVOICE_ID, 675, method as never, { ip: "203.0.113.7", userAgent: "Mozilla/5.0" }).catch(() => undefined);
    expect(sentToStripe.filter((c) => c.path === "/v1/invoices" || c.path === "/v1/invoiceitems")).toMatchInlineSnapshot(`
      [
        {
          "body": "customer=cus_pin&currency=usd&collection_method=charge_automatically&default_payment_method=pm_pin&auto_advance=false&pending_invoice_items_behavior=exclude&custom_fields%5B0%5D%5Bname%5D=Invoice&custom_fields%5B0%5D%5Bvalue%5D=%2342&metadata%5Bcrewtavo_company_id%5D=00000000-0000-4000-8000-000000000001&metadata%5Bcrewtavo_invoice_id%5D=00000000-0000-4000-8000-0000000000e1&metadata%5Btip_cents%5D=675&metadata%5Bcrewtavo_tip%5D=1&metadata%5Bcrewtavo_ip%5D=203.0.113.7&metadata%5Bcrewtavo_user_agent%5D=Mozilla%2F5.0",
          "method": "POST",
          "path": "/v1/invoices",
        },
        {
          "body": "customer=cus_pin&invoice=in_pin&currency=usd&amount=675&description=Tip+for+the+crew%2C+invoice+%2342",
          "method": "POST",
          "path": "/v1/invoiceitems",
        },
      ]
    `);
  });

  it("names a booking's deposit on Stripe's page", async () => {
    await bookingCheckout(env, adminClient(env) as never, COMPANY_ID, { id: "b1", title: "Spring cleanup", deposit: 50, email: "pat@example.com", expiresAt: new Date("2030-01-01T12:00:00Z") }, { successUrl: "https://crew.example.com/ok", cancelUrl: "https://crew.example.com/no" });
    expect(sentToStripe.filter((c) => c.path === "/v1/checkout/sessions")).toMatchInlineSnapshot(`
      [
        {
          "body": "mode=payment&success_url=https%3A%2F%2Fcrew.example.com%2Fok&cancel_url=https%3A%2F%2Fcrew.example.com%2Fno&client_reference_id=b1&customer_email=pat%40example.com&expires_at=1893499200&payment_method_types%5B0%5D=card&line_items%5B0%5D%5Bquantity%5D=1&line_items%5B0%5D%5Bprice_data%5D%5Bcurrency%5D=usd&line_items%5B0%5D%5Bprice_data%5D%5Bunit_amount%5D=5000&line_items%5B0%5D%5Bprice_data%5D%5Bproduct_data%5D%5Bname%5D=Deposit%3A+Spring+cleanup&metadata%5Bcrewtavo_kind%5D=booking&metadata%5Bcrewtavo_company_id%5D=00000000-0000-4000-8000-000000000001&metadata%5Bcrewtavo_booking_id%5D=b1&payment_intent_data%5Bdescription%5D=Deposit%3A+Spring+cleanup&payment_intent_data%5Bmetadata%5D%5Bcrewtavo_kind%5D=booking&payment_intent_data%5Bmetadata%5D%5Bcrewtavo_company_id%5D=00000000-0000-4000-8000-000000000001&payment_intent_data%5Bmetadata%5D%5Bcrewtavo_booking_id%5D=b1",
          "method": "POST",
          "path": "/v1/checkout/sessions",
        },
      ]
    `);
  });
});
