/**
 * The connections to outside services under Apps (Stripe, Twilio, Lob, ABC Supply, Facebook and
 * Instagram, Google Business Profile and the calendars): a few lines from each panel read in Spanish
 * with language choice on, with other companies' own buttons and fields left in English inside the
 * Spanish steps, and today's English exactly as it was with the choice off.
 */
import { setLanguageChoice, setLocale } from "@crewtavo/core/i18n";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { AppRow } from "../src/features/apps/catalog";
import { AbcSupplyPanel } from "../src/features/apps/AbcSupplyPanel";
import { UploadCalendarForm } from "../src/features/apps/CalendarPanels";
import { GoogleBeforeSignIn } from "../src/features/apps/GoogleBusinessPanel";
import { LobPanel } from "../src/features/apps/LobPanel";
import { checkedWords, MetaPanel } from "../src/features/apps/MetaPanel";
import { StripePanel } from "../src/features/apps/StripePanel";
import { TwilioPanel } from "../src/features/apps/TwilioPanel";

vi.mock("../src/lib/session", () => ({
  useSession: () => ({
    userId: "user-1",
    role: "owner",
    permissions: [],
    company: { id: "company-1", name: "Kilo Gardens", settings: {}, timezone: "America/New_York" },
    profile: { full_name: "Fran Field", email: "fran@kilo.test", phone: null, color: null },
    config: { singleCompany: true },
    refresh: async () => undefined,
  }),
  hasRole: () => true,
  can: () => true,
}));

beforeAll(() => installSpanish());
afterEach(() => {
  setLocale("en");
  setLanguageChoice(false);
});
const spanish = () => {
  setLanguageChoice(true);
  setLocale("es");
};

const row = (more: Record<string, unknown>) => ({ id: "x", auth: "api_key", status: "connected", ...more }) as unknown as AppRow;
const show = <P extends object>(Panel: ComponentType<P>, props: P) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false } } });
  return renderToStaticMarkup(createElement(MemoryRouter, null, createElement(QueryClientProvider, { client }, createElement(Panel, props))));
};
const text = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'").replace(/&amp;/g, "&");

describe("Stripe's panel", () => {
  const stripe = row({ id: "stripe", account_label: "Kilo Gardens", stripe: { own: true, webhook: false, full_key: true, autopay: false, livemode: false, import: { status: "done", counts: { invoices: 1, payments: 2, clients: 1, payouts: 3 }, finished_at: null } } });
  it("reads in English with the choice off", () => {
    const out = text(show(StripePanel, { app: stripe, onChanged: () => undefined }));
    expect(out).toContain("Stripe can't reach this address, so payments won't show up on their own.");
    expect(out).toContain("Get a key from Stripe");
    expect(out).toContain("1 invoice, 2 payments, 1 new client and 3 deposits.");
  });
  it("reads in Spanish with it on, counts agreeing with their nouns", () => {
    spanish();
    const out = text(show(StripePanel, { app: stripe, onChanged: () => undefined }));
    expect(out).toContain("Stripe no puede llegar a esta dirección, así que los pagos no aparecerán por sí solos.");
    expect(out).toContain("Obtener una clave de Stripe");
    expect(out).toContain("1 factura, 2 pagos, 1 cliente nuevo y 3 depósitos.");
  });
});

describe("Twilio's panel", () => {
  const twilio = row({ id: "twilio", status: "disconnected", twilio: { own: false, server: false, quo: false, webhook_set: false, webhook_url: "", reachable: true, other_webhook: null } });
  it("keeps Twilio's own labels in English inside the Spanish steps", () => {
    expect(text(show(TwilioPanel, { app: twilio, onChanged: () => undefined }))).toContain("On the console's first page, under Account Info, copy the Account SID and the Auth Token (click the eye to show it).");
    spanish();
    const out = text(show(TwilioPanel, { app: twilio, onChanged: () => undefined }));
    expect(out).toContain("En la primera página de la consola, en Account Info, copia el Account SID y el Auth Token (haz clic en el ojo para mostrarlo).");
    expect(out).toContain("Conecta tu cuenta de Twilio");
  });
});

describe("Lob's panel", () => {
  it("says the key kinds and the steps in each language", () => {
    const lob = row({ id: "lob", status: "disconnected" });
    expect(text(show(LobPanel, { app: lob, onChanged: () => undefined }))).toContain("Copy the secret key: the test one starts with test_, the live one with live_. Not the publishable key.");
    spanish();
    const out = text(show(LobPanel, { app: lob, onChanged: () => undefined }));
    expect(out).toContain("Copia la clave secreta: la de prueba empieza con test_ y la real con live_. No la clave publicable.");
  });
  it("names a saved key's account and where campaigns are made", () => {
    spanish();
    const out = text(show(LobPanel, { app: row({ id: "lob", account_label: "Test key", lob: { mode: "test" } }), onChanged: () => undefined }));
    expect(out).toContain("Guardada: Test key. Las campañas de postales se hacen en Marketing → Campañas.");
    expect(out).toContain("Clave de prueba: las postales se crean en tu panel de Lob");
  });
});

describe("ABC Supply's panel", () => {
  const abc = row({ id: "abc_supply", status: "disconnected" });
  it("keeps ABC's own buttons in English inside the Spanish steps", () => {
    expect(text(show(AbcSupplyPanel, { app: abc, onChanged: () => undefined }))).toContain("Click Create New App and fill it in with these:");
    spanish();
    const out = text(show(AbcSupplyPanel, { app: abc, onChanged: () => undefined }));
    expect(out).toContain("Haz clic en Create New App y llénalo con estos datos:");
    expect(out).toContain("Conecta tu cuenta de ABC Supply");
  });
});

describe("Facebook and Instagram's panel", () => {
  const meta = (missing: string[]) => row({ id: "meta", meta: { page: null, instagram: null, page_instagram: null, missing, marketing_on: false, live_confirmed_at: null, user_token_expired: false, needs_business_permissions: false, data_access_expires_at: null, problem: null } });
  it("counts the missing permissions: one, or several", () => {
    expect(text(show(MetaPanel, { app: meta(["pages_show_list"]), onChanged: () => undefined }))).toContain("Meta wasn't given this permission: pages_show_list.");
    spanish();
    expect(text(show(MetaPanel, { app: meta(["pages_show_list"]), onChanged: () => undefined }))).toContain("No se le dio a Meta este permiso: pages_show_list.");
    expect(text(show(MetaPanel, { app: meta(["a_one", "b_two"]), onChanged: () => undefined }))).toContain("No se le dieron a Meta estos permisos: a_one, b_two.");
  });
  it("says what Check again found, with the Instagram name filled in", () => {
    const found = { user_sign_in: true, missing: [], instagram_linked: true, instagram_used: false, instagram_username: "kilo" };
    expect(checkedWords(found).text).toBe("Instagram @kilo is linked to your Page now. Tick Post to Instagram too, then Use this Page.");
    spanish();
    expect(checkedWords(found).text).toBe("Instagram @kilo ya está vinculado a tu página. Marca Publicar también en Instagram y luego Usar esta página.");
  });
});

describe("Google Business Profile's panel", () => {
  const google = row({ id: "google_business", status: "disconnected", redirect_uri: "https://crm.example/callback", google_business: { project_number: "123456" } });
  it("says what to ask Google, keeping the API names", () => {
    spanish();
    const out = text(show(GoogleBeforeSignIn, { app: google, onConnect: () => undefined, connecting: false }));
    expect(out).toContain("Antes de iniciar sesión");
    expect(out).toContain("activa My Business Account Management API, My Business Business Information API y Google My Business API.");
  });
  it("reads in English with the choice off", () => {
    const out = text(show(GoogleBeforeSignIn, { app: google, onConnect: () => undefined, connecting: false }));
    expect(out).toContain("turn on the My Business Account Management API, My Business Business Information API and Google My Business API.");
  });
});

describe("the calendar upload", () => {
  it("shows how to export in each language, with the other companies' menus as they read", () => {
    expect(text(show(UploadCalendarForm, {}))).toContain("Apple Calendar on a Mac: click the calendar, then File → Export → Export.");
    spanish();
    const out = text(show(UploadCalendarForm, {}));
    expect(out).toContain("Apple Calendar en una Mac: haz clic en el calendario y luego en File → Export → Export.");
    expect(out).toContain("Suelta aquí un archivo de calendario, o haz clic para elegirlo");
  });
});
