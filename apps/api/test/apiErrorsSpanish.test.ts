/**
 * What the server answers when a request can't be done, in Spanish, with language choice on (as it is
 * only here): a thrown sentence (Drive's import asked for nothing), one with a value filled in
 * (asked for 21 files; careers' files; a quote's number), a returned one (a body too large), and
 * a client's, in usted (an estimate that can't be signed, on a page a client opens). With language choice off
 * the same requests answer in today's English, whatever language is asked for.
 */
import { HTTPException } from "hono/http-exception";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLanguageChoice } from "@crewtavo/core/i18n";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { translateError } from "@crewtavo/core/i18n/patterns";
import { app } from "../src/app";
import type { Env } from "../src/env";
import { HttpError } from "../src/lib/http";
import { checkFiles } from "../src/services/careers";
import { setPhoto } from "../src/services/photos";
import { signQuote } from "../src/services/signing";
import { memoryClient, memoryDb } from "./fixtures/memoryDb";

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
  GOOGLE_CLIENT_ID: "123456789012-abc123.apps.googleusercontent.com",
  GOOGLE_PICKER_API_KEY: "picker-key",
};

/** A signed-in owner whose tables are all empty: enough for a request that is refused before it reads anything. */
const signedIn = () => {
  const chain: unknown = new Proxy({}, { get: (_, name) => (name === "then" ? (resolve: (v: unknown) => unknown) => resolve({ data: { role: "owner", role_id: null, subcontractor_id: null }, error: null }) : () => chain) });
  const client = { from: () => chain, rpc: async () => ({ data: null, error: null }), auth: { getClaims: async () => ({ data: { claims: { sub: USER } }, error: null }) } };
  current.admin = client;
  current.user = client;
};

const headers = (locale: string) => ({ Authorization: "Bearer session", "X-Company-Id": CO, "Content-Type": "application/json", "X-Crewtavo-Locale": locale });
const importFiles = (files: unknown[], locale: string) => app.request("/api/drive/import", { method: "POST", headers: headers(locale), body: JSON.stringify({ accessToken: "token", files, target: { folder_id: null } }) }, env);

// Routes of this test's own, on the real app, that run real services the way a request would reach them.
const probe = new Map<string, () => Promise<unknown> | unknown>();
for (const path of ["/api/zz-api-errors/:name", "/api/public/zz-api-errors/:name"]) {
  app.get(path, async (c) => {
    await probe.get(c.req.param("name") ?? "")!();
    return c.json({ ok: true });
  });
}
const archivedQuote = () => memoryClient(memoryDb({ quotes: [{ id: "q1", company_id: CO, status: "archived" }] }));
probe.set("photo", () => setPhoto({} as never, CO, USER, Buffer.from("not a picture").toString("base64")));
probe.set("files", () => checkFiles([1, 2, 3, 4].map((n) => [`file${n}`, { name: `f${n}.pdf`, type: "application/pdf", size: 10, arrayBuffer: async () => new ArrayBuffer(10) }])));
probe.set("sign", () => signQuote({ db: archivedQuote() as never, env, companyId: CO, userId: USER, baseUrl: "https://crm.greenlawn.example" }, "q1", {} as never));
const ask = async (path: string, locale: string) => {
  const res = await app.request(path, { headers: { "X-Crewtavo-Locale": locale } }, env);
  return { status: res.status, error: ((await res.json()) as { error?: string }).error };
};

installSpanish();
beforeEach(() => signedIn());
afterEach(() => setLanguageChoice(false));

describe("with language choice on", () => {
  beforeEach(() => setLanguageChoice(true));

  it("answers a thrown sentence in Spanish", async () => {
    expect(await ask("/api/zz-api-errors/photo", "es")).toEqual({ status: 400, error: "Esa imagen no llegó. Prueba con otra foto." });
    const none = await importFiles([], "es");
    expect(none.status).toBe(400);
    expect(await none.json()).toEqual({ error: "Elige al menos un archivo en Google Drive." });
  });

  it("fills a value into the sentence a route throws, and into one a service throws", async () => {
    const many = await importFiles(Array.from({ length: 21 }, (_, i) => ({ id: `f${i}` })), "es");
    expect(many.status).toBe(400);
    expect(await many.json()).toEqual({ error: "Elige hasta 20 archivos a la vez." });
    // A service has no request in hand: its sentence is read by its shape.
    expect(await ask("/api/zz-api-errors/files", "es")).toEqual({ status: 413, error: "Adjunte hasta 3 archivos." });
    expect(translateError("es", "Order #1042 was cancelled. Make it a draft again to send it.")).toBe("El pedido #1042 se canceló. Vuelve a hacerlo borrador para enviarlo.");
    expect(translateError("es", "Send it to 5 people at most.")).toBe("Envíalo a 5 personas como máximo.");
  });

  it("answers a returned sentence in Spanish", async () => {
    const res = await app.request("/api/anything", { method: "POST", headers: headers("es"), body: "x".repeat(2 * 1024 * 1024 + 10) }, env);
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: "Eso es demasiado grande para enviarlo." });
  });

  it("speaks to a client with usted, and to the team with tú", async () => {
    const theirs = await ask("/api/public/zz-api-errors/sign", "es");
    expect(theirs).toEqual({ status: 409, error: "Este estimado está archivado, así que no se puede firmar. Pídale a la empresa que lo vuelva a abrir como borrador." });
    const ours = await ask("/api/zz-api-errors/sign", "es");
    expect(ours.error).toBe("Este estimado está archivado, así que no se puede firmar. Primero vuelve a abrirlo como borrador.");
  });

  it("reads the long shapes services write", () => {
    expect(translateError("es", "Apps → Lob says a test key is saved, but the key on file is a live key, so nothing was sent. An owner or admin should connect Lob again in Apps.")).toBe(
      "Aplicaciones → Lob dice que hay una clave de prueba guardada, pero la clave guardada es una clave activa, así que no se envió nada. Un dueño o administrador debe volver a conectar Lob en Aplicaciones.",
    );
    expect(translateError("es", "It wasn't sent. The message was saved as failed on the client's timeline.")).toContain("No se envió.");
    expect(translateError("es", "Couldn't save the logo: bucket full")).toBe("No se pudo guardar el logo: bucket full");
    expect(translateError("es", "The message is too long for the back of a 4x6 card for Ana Ortiz and 2 other clients: with their name filled in, the end would be cut off. Shorten it or pick a bigger card.")).toContain("para Ana Ortiz y 2 clientes más");
  });
});

describe("with language choice off", () => {
  it("answers the same requests in English, whatever language is asked for", async () => {
    expect(await ask("/api/zz-api-errors/photo", "es")).toEqual({ status: 400, error: "That picture didn't come through. Try a different photo." });
    const none = await importFiles([], "es");
    expect(await none.json()).toEqual({ error: "Choose at least one file in Google Drive." });
    const many = await importFiles(Array.from({ length: 21 }, (_, i) => ({ id: `f${i}` })), "es");
    expect(await many.json()).toEqual({ error: "Choose up to 20 files at a time." });
    expect(await ask("/api/zz-api-errors/files", "es")).toEqual({ status: 413, error: "Attach up to 3 files." });
    const big = await app.request("/api/anything", { method: "POST", headers: headers("es"), body: "x".repeat(2 * 1024 * 1024 + 10) }, env);
    expect(await big.json()).toEqual({ error: "That's too large to send." });
    expect(await ask("/api/public/zz-api-errors/sign", "es")).toEqual({ status: 409, error: "This estimate is archived, so it can't be signed. Reopen it as a draft first." });
  });

  it("leaves a message as it was written", () => {
    expect(translateError("en", "Send it to 5 people at most.")).toBe("Send it to 5 people at most.");
    expect(new HttpError(400, "x")).toBeInstanceOf(HTTPException);
  });
});
