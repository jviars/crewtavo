/**
 * Client pages in Spanish while language choice is on: the fixed words of the Hub and the public
 * booking form are in Spanish (usted), while the business's own services, questions and line items
 * stay as the business typed them.
 */
import { setLanguageChoice, setLocale } from "@crewtavo/core/i18n";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { choiceTotalText, clientAutopayRefusal, clientMaybeName, clientProjectTitle, invoiceKickText, moveVisitDraft, quoteKickText, type InvoiceView, type QuoteView } from "../src/features/hub/document";
import { HubPage } from "../src/features/hub/HubPage";
import { PlanCard } from "../src/features/hub/HubPlan";
import { HubReviews } from "../src/features/hub/HubReviews";

vi.mock("../src/lib/publicApi", () => ({
  publicFetch: async () => ({}),
  useTurnstile: () => ({ ref: { current: null }, token: "", required: false }),
}));
const { BookingFormPage, weekWords } = await import("../src/features/booking/BookingFormPage");
const { clientPromoOfferText, PriceSummary, ServicePicker } = await import("../src/features/booking/PricedBooking");

beforeAll(() => installSpanish());
afterEach(() => {
  setLocale("en");
  setLanguageChoice(false);
});

/** What a screen says, without its tags. */
const text = (html: string) =>
  html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&gt;/g, ">").replace(/&lt;/g, "<").replace(/\s+/g, " ");

const company = { name: "Radford Lawn Care", phone: "555-0142", email: null, website: null, timezone: "America/New_York", branding: null, logo: null, address: [] };

function invoiceView(): InvoiceView {
  return {
    kind: "invoice", home: "https://ops.example.com/hub/home-token", company, template: {}, contract: null, drawings: [], preview: false,
    can_pay: true, processing: false, from_stripe: false, tips: true, autopay: null, save_card: false, tip_after: false, tip_method: null,
    invoice: {
      id: "i1", number: 2, status: "sent", subject: "Weekly mow", notes: null, issued_on: "2026-10-27", due_on: "2026-11-10",
      subtotal: 45, discount_amount: 0, tax_amount: 0, total: 45, retainage_amount: 0, amount_paid: 0, balance_due: 45, promo: null,
      client: { display_name: "Pat Lee" }, lines: [{ name: "Weekly mow", description: null, quantity: 1, unit: "visit", unit_price: 45 }], payments: [],
    },
  };
}

function hubInvoice() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(["hub", "tok"], invoiceView());
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(MemoryRouter, { initialEntries: ["/hub/tok"] }, createElement(Routes, null, createElement(Route, { path: "/hub/:token", element: createElement(HubPage) }))),
    ),
  );
}

function quoteView(title: string): QuoteView {
  return {
    kind: "quote", home: null, company, template: {}, contract: null, drawings: [], preview: false,
    quote: {
      id: "q1", number: 12, status: "sent", title, message: null, subtotal: 45, discount_amount: 0, promo: null, tax_rate: 0, tax_amount: 0, total: 45,
      deposit_amount: 0, valid_until: null, sent_at: "2026-10-22T15:00:00Z", approved_at: null, client: { display_name: "Pat Lee" }, property: null, range: null,
      lines: [{ id: "l1", name: "Weekly mow", description: null, quantity: 1, unit: "visit", unit_price: 45, optional: false, selected: true }],
    },
  };
}

function hubQuote(title: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(["hub", "tok"], quoteView(title));
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(MemoryRouter, { initialEntries: ["/hub/tok"] }, createElement(Routes, null, createElement(Route, { path: "/hub/:token", element: createElement(HubPage) }))),
    ),
  );
}

function servicePicker() {
  const item = (id: string, name: string, price: number) => ({ id, name, description: null, unit: "ea", price, taxable: false });
  return renderToStaticMarkup(
    createElement(ServicePicker, {
      menu: { services: [], every_job: [item("e", "Edging", 10), item("c", "Cleanup", 15)], tax: { name: "Tax", rate: 0 }, minimum_charge: null, currency: "USD", deposit: null, max: 4 },
      picked: [], onChange: () => undefined, invalid: false, disabled: false,
    }),
  );
}

function bookingForm() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(["booking", "green-lawn", "free-estimate"], {
    locale: "es",
    company: { name: "Green Lawn", phone: "555-0100", country: "US", texts: true, privacy_url: null },
    form: {
      name: "Free estimate",
      kind: "request",
      questions: [{ key: "details", label: "Tell us what you need", type: "long_text", required: false }],
    },
  });
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(
        MemoryRouter,
        { initialEntries: ["/book/green-lawn/free-estimate"] },
        createElement(Routes, null, createElement(Route, { path: "/book/:company/:form", element: createElement(BookingFormPage) })),
      ),
    ),
  );
}

describe("the Client Hub in Spanish", () => {
  it("puts the invoice's fixed words in Spanish and leaves the business's lines as typed", () => {
    setLanguageChoice(true);
    setLocale("es");
    const html = text(hubInvoice());
    expect(html).toContain("Saldo pendiente");
    expect(html).toContain("Pagar $45.00 con tarjeta o banco");
    expect(html).toContain("Pago seguro en Stripe");
    expect(html).toContain("Weekly mow · factura n.º 2 para Pat Lee");
    expect(html).toContain("Emitida el 27 oct 2026 · vence el 10 nov 2026");
    expect(html).toContain("¿Agregar una propina para la cuadrilla?");
    expect(html).toContain("Weekly mow");
    expect(html).not.toContain("Pay $45.00 by card or bank");
  });

  it("stays in English while nobody may choose a language", () => {
    const html = text(hubInvoice());
    expect(html).toContain("Balance due");
    expect(html).toContain("Pay $45.00 by card or bank");
  });

  it("builds its small metadata lines as whole Spanish lines", () => {
    setLanguageChoice(true);
    setLocale("es");
    expect(quoteKickText({ number: 8, client: "Pat Lee", validUntil: "16 oct 2026" })).toBe("Cotización n.º 8 para Pat Lee · vigente hasta el 16 oct 2026");
    expect(invoiceKickText({ number: 2, subject: "Weekly mow", client: "Pat Lee" })).toBe("Weekly mow · factura n.º 2 para Pat Lee");
    expect(choiceTotalText("Mejor · Designer shingle", "$8,400.00", true)).toBe("Mejor · Designer shingle · $8,400.00 por visita");
  });

  it("quotes a visit title exactly as typed in Spanish, while the unchanged English draft keeps its old lowercase wording", () => {
    setLanguageChoice(true);
    setLocale("es");
    expect(moveVisitDraft("Weekly mow", "10 nov")).toBe("¿Podríamos cambiar la visita “Weekly mow” del 10 nov? ");
    expect(moveVisitDraft("Salt: Smith lot (push 1 of 2)", "10 nov")).toBe("¿Podríamos cambiar la visita “Pasada de sal: Smith lot (pasada 1 de 2)” del 10 nov? ");
    setLocale("en");
    expect(moveVisitDraft("Weekly mow", "Nov 10")).toBe("Could we move the Weekly mow visit on Nov 10? ");
    setLanguageChoice(false);
    expect(moveVisitDraft("Weekly mow", "Nov 10")).toBe("Could we move the weekly mow visit on Nov 10? ");
  });

  it("translates the server's fixed roof-contingency line and leaves service names as typed", () => {
    setLanguageChoice(true);
    setLocale("es");
    expect(clientMaybeName("Another layer of old shingles")).toBe("Otra capa de tejas viejas");
    expect(clientMaybeName("Plywood replacement")).toBe("Plywood replacement");
    setLocale("en");
    expect(clientMaybeName("Another layer of old shingles")).toBe("Another layer of old shingles");
  });

  it("uses Spanish fallbacks for missing plan and service names without rewriting names that exist", () => {
    setLanguageChoice(true);
    setLocale("es");
    const client = new QueryClient();
    const membership = {
      id: "m1", plan: null, description: null, included: [{ name: null, count: 1 }], visits: { included: 1, used: 0, left: 1 }, next_visit: null,
      term_starts_on: "2026-01-01", term_ends_on: "2026-12-31", renews: true, discount_percent: null, member_prices: [{ name: null, price: 20 }], price: null, billing: null, can_cancel: false,
    };
    const html = text(renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(PlanCard, { token: "tok", membership, company: "Green Lawn", hubFetch: async <T>() => ({}) as T, onChanged: () => undefined }))));
    expect(html).toContain("Su plan");
    expect(html).toContain("Servicio");
    expect(html).toContain("Servicio a $20.00, precio para miembros");
  });

  it("shows a generated trade project title in Spanish on a quote link, while a typed title stays as typed", () => {
    setLanguageChoice(true);
    setLocale("es");
    const html = text(hubQuote("Mill and overlay at 12 Main St"));
    expect(html).toContain("Fresado y sobrecapa en 12 Main St");
    expect(html).not.toContain("Mill and overlay at 12 Main St");
    expect(text(hubQuote("Surface mix at 12 Main St"))).toContain("Surface mix at 12 Main St");
    expect(clientProjectTitle("Roof at 12 Oak St")).toBe("Techo de 12 Oak St");
    setLocale("en");
    expect(text(hubQuote("Mill and overlay at 12 Main St"))).toContain("Mill and overlay at 12 Main St");
  });

  it("translates the fixed fallback reviewer name and leaves real reviewers unchanged", () => {
    setLanguageChoice(true);
    setLocale("es");
    const html = text(renderToStaticMarkup(createElement(HubReviews, {
      reviews: { rating: 5, count: 2, link: null, pdf: false, reviews: [
        { name: "A Google user", rating: 5, date: "2026-10-20", text: "Muy bien" },
        { name: "José Ruiz", rating: 5, date: "2026-10-21", text: "Great work" },
      ] },
    })));
    expect(html).toContain("Un usuario de Google");
    expect(html).toContain("José Ruiz");
    expect(html).not.toContain("A Google user ·");
  });

  it("translates a known autopay refusal and never leaves an unknown Stripe answer in English", () => {
    setLanguageChoice(true);
    setLocale("es");
    expect(clientAutopayRefusal("That card was removed. Add it again to use it.")).toBe("Esa tarjeta se eliminó. Agréguela de nuevo para usarla.");
    expect(clientAutopayRefusal("A Stripe answer nobody has seen before.")).toBe("No pudimos guardar esa tarjeta o cuenta bancaria. Intente de nuevo o use otra.");
    setLocale("en");
    expect(clientAutopayRefusal("A Stripe answer nobody has seen before.")).toBe("A Stripe answer nobody has seen before.");
  });
});

describe("the booking form in Spanish", () => {
  it("joins the services included in every visit in Spanish, without changing the English list", () => {
    setLanguageChoice(true);
    setLocale("es");
    expect(text(servicePicker())).toContain("Cada visita incluye Edging ($10) y Cleanup ($15).");
    setLocale("en");
    expect(text(servicePicker())).toContain("Every visit includes Edging ($10), Cleanup ($15).");
  });

  it("puts its fixed words in Spanish and leaves the business's questions as typed", () => {
    setLanguageChoice(true);
    setLocale("es");
    const html = text(bookingForm());
    for (const words of [
      "Cómo comunicarnos con usted",
      "Su nombre",
      "Teléfono",
      "Al dar su número",
      "Dónde será el trabajo",
      "Dirección del servicio",
      "Código postal",
      "Sobre el trabajo",
      "¿Tiene un código promocional?",
      "Enviar solicitud",
    ]) expect(html).toContain(words);
    expect(html).toContain("Tell us what you need");
    expect(html).not.toContain("How to reach you");
    expect(html).not.toContain("Send request");
  });

  it("translates a promo code's fixed offer words and leaves its typed description alone", () => {
    setLanguageChoice(true);
    setLocale("es");
    expect(clientPromoOfferText("10% off: Spring deal")).toBe("10% de descuento: Spring deal");
    expect(clientPromoOfferText("$20.00 off")).toBe("$20.00 de descuento");
    setLocale("en");
    expect(clientPromoOfferText("10% off: Spring deal")).toBe("10% off: Spring deal");
  });

  it("keeps a measured service's typed unit exactly as typed inside the booking summary", () => {
    setLanguageChoice(true);
    setLocale("es");
    const line = { service_id: "s", name: "Cleanup", description: null, unit: "Sq Ft", unit_price: 2.75, taxable: false, every_weeks: null, every_job: false };
    const html = text(renderToStaticMarkup(createElement(PriceSummary, {
      menu: { services: [], every_job: [], tax: { name: "Tax", rate: 0 }, minimum_charge: null, currency: "USD", deposit: null, max: 4 },
      total: { lines: [line], title: "Cleanup", every_weeks: null, minimum: 0, subtotal: 2.75, tax: 0, total: 2.75, per_visit: null, deposit: 0, later: 2.75 },
    })));
    expect(html).toContain("Cleanup (1 Sq Ft)");
  });

  it("formats a week in Spanish with Intl's range rules, not English date pieces", () => {
    setLanguageChoice(true);
    setLocale("es");
    expect(weekWords("2026-10-12", "2026-10-18")).toBe("12–18 de oct");
    expect(weekWords("2026-10-30", "2026-11-05")).toBe("30 de oct – 5 de nov");
    setLocale("en");
    expect(weekWords("2026-10-12", "2026-10-18")).toBe("Oct 12 – 18");
  });

  it("stays in English while nobody may choose a language", () => {
    const html = text(bookingForm());
    expect(html).toContain("How to reach you");
    expect(html).toContain("Send request");
  });
});
