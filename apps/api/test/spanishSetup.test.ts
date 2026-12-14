/**
 * A business that signs up in Spanish starts with Spanish starter content (services, checklists,
 * forms, guide categories) that is the same rows as the English ones in every way that code reads
 * (keys, prices, units, formulas, the links between a checklist and its services), and its sign-in
 * and password emails come in the person's own language. English (englishSetup.test.ts) is pinned
 * apart; with language choice off nobody gets Spanish whatever they send.
 */
import { PRESETS } from "@crewtavo/core/presets";
import { setLanguageChoice } from "@crewtavo/core/i18n";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../src/app";
import { env, signUp, userToken } from "./setupWorld";

vi.mock("../src/lib/notify", async (original) => ({
  ...(await original<typeof import("../src/lib/notify")>()),
  emailReady: vi.fn(async () => true),
  sendEmail: vi.fn(async () => ({ sent: true, id: "email-1" })),
}));
const notify = await import("../src/lib/notify");
const sendEmail = vi.mocked(notify.sendEmail);

installSpanish();
beforeEach(() => setLanguageChoice(true));
afterEach(() => {
  vi.unstubAllGlobals();
  sendEmail.mockClear();
  setLanguageChoice(false);
});

type Write = { method: string; path: string; body: unknown };
/** The starter content's writes, without the ones that only remember the language picked (the profile and the company's settings). */
const content = (writes: Write[]) => writes.filter((w) => !["companies", "profiles", "rpc/merge_company_settings"].includes(w.path));
const rowsOf = (writes: Write[], path: string) => writes.filter((w) => w.path === path).flatMap((w) => (Array.isArray(w.body) ? w.body : [w.body])) as Array<Record<string, unknown>>;

describe("a Spanish business's starting rows", () => {
  for (const trade of Object.keys(PRESETS)) {
    it(`for ${trade} are the English rows in Spanish`, async () => {
      setLanguageChoice(false);
      const english = await signUp(trade);
      setLanguageChoice(true);
      const spanish = await signUp(trade, { locale: "es" });
      expect(spanish.status).toBe(201);
      // The same writes, in the same order.
      expect(content(spanish.writes).map((w) => `${w.method} ${w.path}`)).toEqual(content(english.writes).map((w) => `${w.method} ${w.path}`));
      // Services: the same key, unit, price, formula and place; the words are Spanish.
      const keep = (r: Record<string, unknown>) => ({ preset_key: r.preset_key, unit: r.unit, unit_price: r.unit_price, unit_cost: r.unit_cost, formula: r.formula, formula_target: r.formula_target, sort: r.sort, id: r.id });
      expect(rowsOf(spanish.writes, "services").map(keep)).toEqual(rowsOf(english.writes, "services").map(keep));
      const enNames = rowsOf(english.writes, "services").map((r) => r.name);
      const esNames = rowsOf(spanish.writes, "services").map((r) => r.name);
      expect(esNames.filter((n, i) => n !== enNames[i]).length).toBeGreaterThan(esNames.length * 0.7);
      // A checklist still points at its own services, and a form at its own questions.
      expect(rowsOf(spanish.writes, "checklist_template_services")).toEqual(rowsOf(english.writes, "checklist_template_services"));
      expect(rowsOf(spanish.writes, "checklist_templates").map((r) => (r.items as unknown[] | undefined)?.length)).toEqual(rowsOf(english.writes, "checklist_templates").map((r) => (r.items as unknown[] | undefined)?.length));
      expect(rowsOf(spanish.writes, "intake_forms").map((r) => (r.fields as unknown[] | undefined)?.length)).toEqual(rowsOf(english.writes, "intake_forms").map((r) => (r.fields as unknown[] | undefined)?.length));
      expect(content(spanish.writes)).not.toEqual(content(english.writes));
    });
  }

  it("stay exactly the English ones while language choice is off, whatever is sent", async () => {
    setLanguageChoice(false);
    const english = await signUp("lawn_exterior");
    const sent = await signUp("lawn_exterior", { locale: "es" });
    expect(sent.status).toBe(201);
    expect(content(sent.writes)).toEqual(content(english.writes));
  });
});

describe("the sign-in and password emails, in Spanish", () => {
  async function emailLink(kind: "recovery" | "magiclink", locale: string | null) {
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      const path = url.pathname.replace(/^\/rest\/v1\//, "");
      if (path === "rpc/rate_limit_hit") return Response.json(true);
      if (path === "rpc/user_id_for_email") return Response.json("user-1");
      if (path === "memberships") return Response.json([{ company_id: "co-1", role: "field_crew", role_id: null, company: { name: "Acme Lawn Care", email: "office@acme.example" } }]);
      if (path === "profiles") return Response.json(locale ? [{ locale }] : []);
      if (url.pathname === "/auth/v1/admin/generate_link") return Response.json({ id: "user-1", email: "ana@example.com", hashed_token: "hashed-1", verification_type: kind });
      return Response.json([]);
    });
    await app.request("/api/auth/email-link", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: "ana@example.com", kind }) }, env);
    await vi.waitFor(() => expect(sendEmail).toHaveBeenCalled());
    return sendEmail.mock.calls[0]![1] as { subject: string; text: string; html: string };
  }

  it("reset a password in the person's language", async () => {
    const message = await emailLink("recovery", "es");
    expect(message.subject).toBe("Restablece tu contraseña de Acme Lawn Care");
    expect(message.text).toBe(
      "Alguien pidió restablecer la contraseña de tu cuenta de Acme Lawn Care en Crewtavo. Elige una contraseña nueva aquí:\n\n" +
        "https://ops.example.com/?token_hash=hashed-1&type=recovery\n\nSi no fuiste tú, ignora este correo. Tu contraseña sigue igual.",
    );
    expect(message.html).toContain("Acme Lawn Care");
  });

  it("sign someone in with a link in the person's language", async () => {
    const message = await emailLink("magiclink", "es");
    expect(message.subject).toBe("Tu enlace para iniciar sesión en Acme Lawn Care");
    expect(message.text).toContain("Aquí está tu enlace para iniciar sesión en Acme Lawn Care en Crewtavo.");
  });

  it("stay in English for someone using English, or with language choice off", async () => {
    expect((await emailLink("recovery", "en")).subject).toBe("Reset your Acme Lawn Care password");
    sendEmail.mockClear();
    setLanguageChoice(false);
    expect((await emailLink("recovery", "es")).subject).toBe("Reset your Acme Lawn Care password");
  });

  const PAT = "11111111-1111-4111-8111-111111111111";
  const SAM = "33333333-3333-4333-8333-333333333333";
  const CO = "0b0a0000-0000-4000-8000-000000000001";

  it("carry a reset link an admin made, in the language of the person it's for", async () => {
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/rest/v1/activity")) return new Response(null, { status: 201 });
      if (url.endsWith("/auth/v1/user")) return Response.json({ id: PAT, aud: "authenticated" });
      if (url.includes("/rpc/rate_limit_hit")) return Response.json(true);
      if (url.includes("/rest/v1/memberships") && url.includes(`user_id=eq.${SAM}`)) return Response.json([{ company_id: CO, role: "field_crew", role_id: null, active: true }]);
      if (url.includes("/rest/v1/memberships")) return Response.json([{ company_id: CO, role: "owner", role_id: null, subcontractor_id: null, custom_role: null }]);
      if (url.includes("/rest/v1/profiles") && url.includes(`user_id=eq.${SAM}`)) return Response.json([{ email: "sam@example.com", full_name: "Sam Crew", locale: "es" }]);
      if (url.includes("/rest/v1/profiles")) return Response.json([{ email: "pat@example.com", full_name: "Pat Owner" }]);
      if (url.includes("/rest/v1/companies")) return Response.json([{ name: "Green Lawn", email: null }]);
      if (url.includes("/rest/v1/notifications")) return new Response(null, { status: 201 });
      if (url.includes("/rest/v1/integration")) return Response.json([]);
      if (url.includes("/auth/v1/admin/users/")) return Response.json({ id: SAM, last_sign_in_at: "2026-10-01T00:00:00Z" });
      if (url.includes("/auth/v1/admin/generate_link")) return Response.json({ id: SAM, hashed_token: "hash123", verification_type: "recovery" });
      throw new Error(`unexpected ${url}`);
    });
    const res = await app.request(`/api/team/${SAM}/password-link`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${userToken(PAT)}`, "X-Company-Id": CO } }, env);
    expect(res.status).toBe(200);
    const message = sendEmail.mock.calls[0]![1] as { subject: string; text: string };
    expect(message.subject).toBe("Elige una contraseña nueva para Green Lawn");
    expect(message.text).toBe(
      "Pat Owner te hizo un enlace para elegir una contraseña nueva para Green Lawn en Crewtavo. Sirve una sola vez:\n\n" +
        "https://ops.example.com/?token_hash=hash123&type=recovery\n\nSi no pediste esto, díselo a Pat Owner o al dueño.",
    );
  });
});
