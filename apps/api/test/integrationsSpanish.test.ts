/**
 * What the connections to outside services (Stripe, Google Calendar, Quo, Twilio, Lob, Meta and the
 * company's own mailbox) answer a person when something is wrong: a sentence a service throws, and one
 * with a value in it, in Spanish with language choice on, and today's English with it off.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLanguageChoice } from "@crewtavo/core/i18n";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { translateError } from "@crewtavo/core/i18n/patterns";
import { app } from "../src/app";
import type { Env } from "../src/env";
import { HttpError } from "../src/lib/http";
import { normalizeLink } from "../src/integrations/calendars";
import { connectStripe } from "../src/integrations/stripe";
import { checkTwilio, TwilioProblem } from "../src/lib/twilio";
import { quoNumbers, QuoProblem } from "../src/lib/quo";

const current = vi.hoisted(() => ({ admin: null as unknown, user: null as unknown }));
vi.mock("../src/lib/supabase", async (original) => ({
  ...(await original<typeof import("../src/lib/supabase")>()),
  adminClient: () => current.admin,
  userClient: () => current.user,
}));

const CO = "00000000-0000-4000-8000-000000000001";
const USER = "00000000-0000-4000-8000-0000000000aa";
const env: Env = {
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
  SUPABASE_SECRET_KEY: "sb_secret_test",
  ENCRYPTION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i * 7))),
  APP_URL: "https://crm.greenlawn.example",
};

const signedIn = () => {
  const chain: unknown = new Proxy({}, { get: (_, name) => (name === "then" ? (resolve: (v: unknown) => unknown) => resolve({ data: { role: "owner", role_id: null, subcontractor_id: null }, error: null }) : () => chain) });
  const client = { from: () => chain, rpc: async () => ({ data: null, error: null }), auth: { getClaims: async () => ({ data: { claims: { sub: USER } }, error: null }) } };
  current.admin = client;
  current.user = client;
};

// Routes of this test's own, on the real app, that run the real services the way a request reaches them.
const probe = new Map<string, () => Promise<unknown> | unknown>();
app.get("/api/zz-integrations/:name", async (c) => {
  await probe.get(c.req.param("name") ?? "")!();
  return c.json({ ok: true });
});
/** What a route does with a service's problem: the sentence goes out as a 400. */
const asked = (run: () => unknown) => async () => {
  try {
    await run();
  } catch (error) {
    if (error instanceof TwilioProblem || error instanceof QuoProblem) throw new HttpError(400, error.message);
    throw error;
  }
};
probe.set("stripe-key", () => connectStripe(env, {} as never, { companyId: CO, userId: USER, key: "not a key", baseUrl: "https://crm.greenlawn.example" }));
probe.set(
  "twilio",
  asked(() => checkTwilio({}, { account_sid: `AC${"a".repeat(32)}`, auth_token: "token", from_number: "5405550100" }, (async () => new Response("{}", { status: 500 })) as never)),
);
probe.set(
  "quo",
  asked(() => quoNumbers({ QUO_API_URL: "https://quo.example" }, "key", (async () => new Response("{}", { status: 401 })) as never)),
);
const ask = async (name: string, locale: string) => {
  const res = await app.request(`/api/zz-integrations/${name}`, { headers: { Authorization: "Bearer session", "X-Company-Id": CO, "X-Crewtavo-Locale": locale } }, env);
  return { status: res.status, error: ((await res.json()) as { error?: string }).error };
};

installSpanish();
beforeEach(() => signedIn());
afterEach(() => setLanguageChoice(false));

describe("with language choice on", () => {
  beforeEach(() => setLanguageChoice(true));

  it("answers a thrown sentence in Spanish", async () => {
    expect(await ask("stripe-key", "es")).toEqual({
      status: 400,
      error: "Esa no es una clave de Stripe. Usa Obtener una clave de Stripe en esta página y luego copia la clave que te muestra Stripe.",
    });
    expect((await ask("quo", "es")).error).toBe("Quo no aceptó esa clave de API. Cópiala de nuevo desde Quo: Workspace Settings → API.");
  });

  it("fills a value into the sentence", async () => {
    expect(await ask("twilio", "es")).toEqual({ status: 400, error: "Twilio no pudo revisar esto en este momento (error 500). Intenta de nuevo en un minuto." });
    expect(translateError("es", "Couldn't find calendars.example.com. Check the link and try again.")).toBe("No se encontró calendars.example.com. Revisa el enlace e intenta de nuevo.");
    expect(translateError("es", "Lob refused this card: address is undeliverable")).toBe("Lob rechazó esta tarjeta: address is undeliverable");
    expect(translateError("es", "Stripe wouldn't add the webhook: too many endpoints. Stripe stays connected as it was.")).toBe("Stripe no quiso agregar el webhook: too many endpoints. Stripe sigue conectado como estaba.");
    expect(translateError("es", "The mail server wouldn't send from ana@example.com: relay denied. The \"from\" address usually has to be the mailbox you signed in with.")).toContain("no quiso enviar desde ana@example.com: relay denied");
  });

  it("reads a calendar link's mistakes, with Google's own words left as they are", () => {
    const said = (link: string) => {
      try {
        normalizeLink(link);
      } catch (error) {
        return translateError("es", (error as Error).message);
      }
      return "";
    };
    expect(said("ana@example.com")).toContain("Eso es un ID de calendario o un correo electrónico, no un enlace de calendario.");
    expect(said("ana@example.com")).toContain("Secret address in iCal format");
    expect(said("ftp://example.com/x.ics")).toBe("Usa un enlace de calendario que empiece con https:// o webcal://.");
  });
});

describe("with language choice off", () => {
  it("answers the same requests in English, whatever language is asked for", async () => {
    expect(await ask("stripe-key", "es")).toEqual({ status: 400, error: "That isn't a Stripe key. Use Get a key from Stripe on this page, then copy the key Stripe shows you." });
    expect(await ask("twilio", "es")).toEqual({ status: 400, error: "Twilio couldn't check these right now (error 500). Try again in a minute." });
  });
});
