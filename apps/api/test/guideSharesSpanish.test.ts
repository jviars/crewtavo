/**
 * Sharing a guide in Spanish (routes/guideShares.ts): the invitation and the code are written in the
 * language of whoever gets them, never the sender's: a client's own language first, then the
 * business's, with usted. What the team is told comes back in Spanish too. With Spanish off,
 * everything is exactly as it was, whatever the client or the business holds.
 */
import { setLanguageChoice } from "@crewtavo/core/i18n";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../src/app";
import type { Env } from "../src/env";

const current = vi.hoisted(() => ({
  db: null as unknown,
  background: [] as Array<Promise<unknown>>,
  emails: [] as Array<Record<string, any>>,
}));
vi.mock("../src/lib/supabase", async (original) => ({ ...(await original<typeof import("../src/lib/supabase")>()), adminClient: () => current.db, userClient: () => current.db }));
vi.mock("../src/lib/background", () => ({ runInBackground: (_c: unknown, work: Promise<unknown>) => void current.background.push(work), kickAutomations: () => undefined }));
vi.mock("../src/lib/notify", async (original) => ({
  ...(await original<typeof import("../src/lib/notify")>()),
  emailReady: async () => true,
  sendEmail: async (_env: unknown, message: Record<string, unknown>) => {
    current.emails.push(message);
    return { sent: true, id: "e1" };
  },
}));

const env: Env = {
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
  SUPABASE_SECRET_KEY: "sb_secret_test",
  ENCRYPTION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i * 5))),
  APP_URL: "https://crm.peaklawn.example",
};
const CO = "00000000-0000-4000-8000-0000000000c0";
const GUIDE = "00000000-0000-4000-8000-0000000000a1";
const USER = "00000000-0000-4000-8000-0000000000aa";
const PERSON = "00000000-0000-4000-8000-0000000000b1";
const TOKEN = "0123456789abcdef0123456789abcdef";

interface World {
  /** The business's own language (company settings), if it has chosen one. */
  business: string | null;
  /** Clients of the business by email, with the language saved on each. */
  clients: Array<{ email: string; locale: string | null }>;
  people: Array<{ id: string; email: string }>;
}
const world = (changes: Partial<World> = {}): World => ({ business: null, clients: [], people: [{ id: PERSON, email: "dana@example.com" }], ...changes });

/** A database that answers by table, with the clients it was given matched by the address asked for. */
function fakeDb(w: World) {
  const answer = (q: { table: string; calls: Array<[string, ...any[]]> }): unknown => {
    const call = (op: string) => q.calls.find(([name]) => name === op);
    switch (q.table) {
      case "memberships": return call("in") ? [{ user_id: USER }] : { role: "owner", role_id: null };
      case "sop_pages": return { id: GUIDE, title: "Caring for new sod", status: "published" };
      case "companies": return { name: "Peak Lawn", phone: null, website: null, country: "US", settings: w.business ? { locale: w.business } : {} };
      case "profiles": return { full_name: "Pat Owner" };
      case "sop_shares": return { page_id: GUIDE, token: TOKEN, access: "restricted" };
      case "clients": {
        // The address is asked for as a pattern that matches only itself; a client with no saved language isn't returned.
        const pattern = String(call("ilike")?.[2] ?? "").replace(/\\(.)/g, "$1").toLowerCase();
        return w.clients.filter((c) => c.email.toLowerCase() === pattern && c.locale).map((c) => ({ locale: c.locale }));
      }
      case "sop_share_people": {
        const upsert = call("upsert");
        if (upsert) for (const row of upsert[1] as Array<{ email: string }>) w.people.push({ id: `id-${row.email}`, email: row.email });
        if (call("maybeSingle")) {
          const id = q.calls.find(([name, column]) => name === "eq" && column === "id")?.[2];
          return w.people.find((p) => p.id === id) ?? null;
        }
        return w.people.map((p) => ({ ...p, created_at: "2026-11-17T12:00:00Z", last_opened_at: null }));
      }
      default: return null;
    }
  };
  const chain = (q: { table: string; calls: Array<[string, ...any[]]> }): unknown =>
    new Proxy({}, {
      get: (_, name) =>
        name === "then"
          ? (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => Promise.resolve().then(() => ({ data: answer(q), error: null })).then(resolve, reject)
          : (...args: unknown[]) => {
              q.calls.push([String(name), ...args]);
              return chain(q);
            },
    });
  current.db = {
    from: (table: string) => chain({ table, calls: [] }),
    rpc: async (name: string, args: any) => {
      if (name === "rate_limit_hit" || name === "rate_limit_spend") return { data: true, error: null };
      if (name !== "guide_share_view") return { data: null, error: null };
      const email = typeof args.p_email === "string" ? args.p_email.trim().toLowerCase() : null;
      const added = w.people.some((p) => p.email === email);
      return { data: { company_id: CO, page_id: GUIDE, access: "restricted", allowed: added, person_id: PERSON, title: "Caring for new sod", body_html: "", cover_path: null, revised_at: "2026-11-10T09:00:00Z", category: null }, error: null };
    },
    auth: { getClaims: async () => ({ data: { claims: { sub: USER } }, error: null }) },
  };
}

const office = (method: string, path: string, body?: unknown, locale?: string) =>
  app.request(`/api${path}`, { method, headers: { Authorization: "Bearer t", "X-Company-Id": CO, "Content-Type": "application/json", ...(locale && { "x-crewtavo-locale": locale }) }, body: body === undefined ? undefined : JSON.stringify(body) }, env);
const invite = (email: string) => office("POST", `/guides/${GUIDE}/share/people`, { emails: [email] });
/** Asks for a code as `email` and waits for what is sent. */
async function askCode(email: string) {
  const res = await app.request(`/api/public/guides/${TOKEN}/code`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email }) }, env);
  await Promise.all(current.background);
  return res;
}

// Each test starts with the choice off and turns it on where it's about Spanish (it's on in the app since 2026-12-19).
beforeEach(() => {
  current.emails.length = 0;
  current.background.length = 0;
  setLanguageChoice(false);
});
afterEach(() => setLanguageChoice(true));

describe("the invitation to a shared guide", () => {
  it("is in English while nobody may choose a language, whatever the client and the business hold", async () => {
    fakeDb(world({ business: "es", clients: [{ email: "sam@example.com", locale: "es" }] }));
    expect((await invite("sam@example.com")).status).toBe(200);
    expect(current.emails[0]).toMatchObject({ to: "sam@example.com", subject: "Peak Lawn shared a guide with you: Caring for new sod" });
    expect(current.emails[0]!.text).toContain("Pat Owner at Peak Lawn shared a guide with you: Caring for new sod.");
    expect(current.emails[0]!.text).toContain("you'll be asked for this email address");
    expect(current.emails[0]!.html).toContain("Open the guide");
    expect(current.emails[0]!.html).toContain('lang="en-US"');
  });

  it("reaches a Spanish client in Spanish with usted, even when the business is in English", async () => {
    setLanguageChoice(true);
    fakeDb(world({ business: "en", clients: [{ email: "sam@example.com", locale: "es" }] }));
    await invite("Sam@Example.com");
    expect(current.emails[0]).toMatchObject({ to: "sam@example.com", subject: "Peak Lawn compartió una guía con usted: Caring for new sod" });
    expect(current.emails[0]!.text).toContain("Pat Owner, de Peak Lawn compartió una guía con usted: Caring for new sod.");
    expect(current.emails[0]!.text).toContain("se le pedirá esta dirección de correo y se le enviará un código");
    expect(current.emails[0]!.text).not.toContain(" tu ");
    expect(current.emails[0]!.html).toContain("Abrir la guía");
    expect(current.emails[0]!.html).toContain('lang="es-US"');
  });

  it("uses the business's language when the person isn't a client, or has no language saved", async () => {
    setLanguageChoice(true);
    fakeDb(world({ business: "es", clients: [{ email: "other@example.com", locale: "en" }, { email: "sam@example.com", locale: null }] }));
    await invite("sam@example.com");
    await invite("new@example.com");
    expect(current.emails.map((e) => e.subject)).toEqual(["Peak Lawn compartió una guía con usted: Caring for new sod", "Peak Lawn compartió una guía con usted: Caring for new sod"]);
  });

  it("keeps a client's own English when the business is in Spanish, and is English when neither has chosen", async () => {
    setLanguageChoice(true);
    fakeDb(world({ business: "es", clients: [{ email: "sam@example.com", locale: "en" }] }));
    await invite("sam@example.com");
    expect(current.emails[0]!.subject).toBe("Peak Lawn shared a guide with you: Caring for new sod");
    current.emails.length = 0;
    fakeDb(world());
    await invite("lee@example.com");
    expect(current.emails[0]!.subject).toBe("Peak Lawn shared a guide with you: Caring for new sod");
  });

  it("is written for each person on its own, not for whoever shared it", async () => {
    setLanguageChoice(true);
    fakeDb(world({ clients: [{ email: "ana@example.com", locale: "es" }, { email: "bob@example.com", locale: "en" }] }));
    const res = await office("POST", `/guides/${GUIDE}/share/people`, { emails: ["ana@example.com", "bob@example.com"] }, "en");
    expect(res.status).toBe(200);
    expect(current.emails.map((e) => [e.to, e.subject])).toEqual([
      ["ana@example.com", "Peak Lawn compartió una guía con usted: Caring for new sod"],
      ["bob@example.com", "Peak Lawn shared a guide with you: Caring for new sod"],
    ]);
  });

  it("emails the link again in the person's language too", async () => {
    setLanguageChoice(true);
    fakeDb(world({ clients: [{ email: "dana@example.com", locale: "es" }] }));
    expect((await office("POST", `/guides/${GUIDE}/share/people/${PERSON}/email`)).status).toBe(200);
    expect(current.emails[0]).toMatchObject({ to: "dana@example.com", subject: "Peak Lawn compartió una guía con usted: Caring for new sod" });
  });
});

describe("the code for a shared guide", () => {
  it("is English with Spanish off", async () => {
    fakeDb(world({ business: "es", clients: [{ email: "dana@example.com", locale: "es" }] }));
    expect((await askCode("dana@example.com")).status).toBe(200);
    expect(current.emails[0]).toMatchObject({ to: "dana@example.com", subject: "Your code to open Caring for new sod" });
    expect(current.emails[0]!.text).toContain('Here\'s your code to open "Caring for new sod" from Peak Lawn:');
  });

  it("reaches a Spanish client in Spanish with usted", async () => {
    setLanguageChoice(true);
    fakeDb(world({ business: "en", clients: [{ email: "dana@example.com", locale: "es" }] }));
    expect((await askCode(" Dana@Example.com ")).status).toBe(200);
    expect(current.emails[0]).toMatchObject({ to: "dana@example.com", subject: "Su código para abrir Caring for new sod" });
    expect(current.emails[0]!.text).toContain("Este es su código para abrir «Caring for new sod» de Peak Lawn:");
    expect(current.emails[0]!.text).toContain("Si usted no lo pidió, ignore este correo.");
    expect(current.emails[0]!.html).toContain('lang="es-US"');
    expect(current.emails[0]!.text).toMatch(/\n\n\d{6}\n\n/);
  });

  it("follows the business when the address isn't a client's, and sends nothing to an address that wasn't added", async () => {
    setLanguageChoice(true);
    fakeDb(world({ business: "es" }));
    await askCode("dana@example.com");
    expect(current.emails[0]!.subject).toBe("Su código para abrir Caring for new sod");
    current.emails.length = 0;
    const stranger = await askCode("stranger@example.com");
    expect(stranger.status).toBe(200);
    expect(current.emails).toEqual([]);
  });
});

describe("what the team is told", () => {
  const bad = (locale?: string) => office("POST", `/guides/${GUIDE}/share/people`, { emails: ["sam at example"] }, locale);

  it("is English with Spanish off", async () => {
    fakeDb(world());
    const res = await bad("es");
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe("sam at example isn't an email address.");
  });

  it("is Spanish for the team (tú) with it on", async () => {
    setLanguageChoice(true);
    fakeDb(world());
    expect(((await (await bad("es")).json()) as { error: string }).error).toBe("sam at example no es un correo electrónico.");
    const tooMany = await office("POST", `/guides/${GUIDE}/share/people`, { emails: Array.from({ length: 21 }, (_, i) => `p${i}@example.com`) }, "es");
    expect(((await tooMany.json()) as { error: string }).error).toBe("Agrega hasta 20 personas a la vez.");
    const gone = await office("POST", `/guides/${GUIDE}/share/people/00000000-0000-4000-8000-0000000000ff/email`, undefined, "es");
    expect(gone.status).toBe(404);
    expect(((await gone.json()) as { error: string }).error).toBe("Esa persona ya no está en esta guía.");
  });
});
