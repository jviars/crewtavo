import { afterEach, describe, expect, it, vi } from "vitest";
import { app } from "../src/app";
import { readEnv, serviceUrl, type Env } from "../src/env";
import { decryptJson, encryptJson, signToken, verifyToken } from "../src/lib/crypto";
import { emailAuthLink } from "../src/lib/auth";
import { NO_APP_URL } from "../src/lib/http";
import { setStartup } from "../src/lib/startup";

const base: Env = {
  FIREBASE_PROJECT_ID: "crewtavo-test",
};

describe("encryption key", () => {
  const exp = () => Date.now() / 1000 + 60;
  const keyed = { ...base, ENCRYPTION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i * 7))) };

  it("needs ENCRYPTION_KEY: there is no Supabase secret key to derive one from any more", async () => {
    await expect(encryptJson(base, { token: "abc" })).rejects.toThrow(/ENCRYPTION_KEY/);
    await expect(signToken(base, { id: "x", exp: exp() })).rejects.toThrow(/ENCRYPTION_KEY/);
  });

  it("round-trips with ENCRYPTION_KEY, and another key can't read or verify them", async () => {
    const sealed = await encryptJson(keyed, { token: "abc" });
    expect(await decryptJson(keyed, sealed)).toEqual({ token: "abc" });
    const token = await signToken(keyed, { id: "x", exp: exp() });
    expect(await verifyToken(keyed, token)).toMatchObject({ id: "x" });
    const other = { ...keyed, ENCRYPTION_KEY: btoa("y".repeat(32)) };
    await expect(decryptJson(other, sealed)).rejects.toThrow();
    expect(await verifyToken(other, token)).toBeNull();
  });

  it("accepts a plain phrase of 32+ characters, and still reads base64 keys as before", async () => {
    const phrase = { ...base, ENCRYPTION_KEY: "correct horse battery staple, mowing on tuesdays!" };
    expect(await decryptJson(phrase, await encryptJson(phrase, { a: 1 }))).toEqual({ a: 1 });
    const b64 = { ...base, ENCRYPTION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i * 7))) };
    const token = await signToken(b64, { id: "y", exp: exp() });
    expect(await verifyToken({ ...b64 }, token)).toMatchObject({ id: "y" });
  });

  it("explains a key that's too short", async () => {
    await expect(encryptJson({ ...base, ENCRYPTION_KEY: "short" }, {})).rejects.toThrow(/at least 32 characters/);
  });
});

describe("readEnv", () => {
  it("treats blank values as unset", () => {
    const env = readEnv({ FIREBASE_PROJECT_ID: "crewtavo-test", APP_URL: "", ENCRYPTION_KEY: "  ", RESEND_API_KEY: "re_1" });
    expect(env.APP_URL).toBeUndefined();
    expect(env.ENCRYPTION_KEY).toBeUndefined();
    expect(env.RESEND_API_KEY).toBe("re_1");
  });

  it("uses the platform's production address when APP_URL isn't set", () => {
    expect(readEnv({ RAILWAY_PUBLIC_DOMAIN: "crewtavo.up.railway.app" }).APP_URL).toBe("https://crewtavo.up.railway.app");
    expect(readEnv({ APP_URL: "https://ops.example.com", RAILWAY_PUBLIC_DOMAIN: "x.up.railway.app" }).APP_URL).toBe("https://ops.example.com");
  });

  it("sends Quo to Lookalyke with one switch, and keeps stand-ins out of a production build", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(readEnv({ LOOKALYKE_URL: "http://127.0.0.1:4100/" }).QUO_API_URL).toBe("http://127.0.0.1:4100/quo");
    expect(readEnv({ LOOKALYKE_URL: "http://127.0.0.1:4100", QUO_API_URL: "http://127.0.0.1:9999/quo" }).QUO_API_URL).toBe("http://127.0.0.1:9999/quo");
    expect(readEnv({ QUO_API_URL: "http://127.0.0.1:4100/quo" }).QUO_API_URL).toBe("http://127.0.0.1:4100/quo");
    const live = readEnv({ NODE_ENV: "production", LOOKALYKE_URL: "http://127.0.0.1:4100", QUO_API_URL: "http://127.0.0.1:4100/quo", MAILPIT_URL: "http://mail.example.com", META_GRAPH_URL: "http://graph.example.com" });
    expect(live.QUO_API_URL).toBeUndefined();
    expect(live.LOOKALYKE_URL).toBeUndefined();
    // Nor the Mailpit inbox or a Graph API stub, which would take every email and text, or Meta's calls.
    expect(live.MAILPIT_URL).toBeUndefined();
    expect(live.META_GRAPH_URL).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(4);
    warn.mockRestore();
  });

  it("sends each outside service to its Lookalyke fake while LOOKALYKE_URL is set", () => {
    expect(serviceUrl({ LOOKALYKE_URL: "http://127.0.0.1:4100//" }, "stripe", "https://api.stripe.com")).toBe("http://127.0.0.1:4100/stripe");
    expect(serviceUrl({}, "stripe", "https://api.stripe.com")).toBe("https://api.stripe.com");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(serviceUrl(readEnv({ NODE_ENV: "production", LOOKALYKE_URL: "http://127.0.0.1:4100" }), "stripe", "https://api.stripe.com")).toBe("https://api.stripe.com");
    warn.mockRestore();
  });
});

describe("emailed auth links", () => {
  const dev = { FIREBASE_PROJECT_ID: "crewtavo-test", APP_URL: "https://ops.example.com/", ENCRYPTION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i * 7))) };
  it("open the app with the token, not Supabase's redirect", async () => {
    expect(await emailAuthLink(dev, "hash123", "invite")).toBe("https://ops.example.com/?token_hash=hash123&type=invite");
    expect(await emailAuthLink(dev, "h", "recovery", true)).toBe("https://ops.example.com/?token_hash=h&type=recovery&welcome=1");
  });

  it("carry the server's signature in an instance, where the gateway redeems nothing else", async () => {
    const link = new URL(await emailAuthLink({ ...dev, CREWTAVO_GATEWAY: "1" }, "hash123", "invite"));
    expect(link.searchParams.get("token_hash")).toMatch(/^hash123\.[0-9a-f]{40}$/);
    expect(link.searchParams.get("type")).toBe("invite");
  });

  it("aren't made without APP_URL: never on whatever address a request came to", async () => {
    await expect(emailAuthLink({ ...dev, APP_URL: undefined }, "hash123", "recovery")).rejects.toMatchObject({ status: 503, message: NO_APP_URL });
  });
});

describe("GET /api/setup", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setStartup(null);
  });

  const status = async (env: object) => (await (await app.request("/api/setup", {}, env)).json()) as Record<string, unknown>;

  it("says when it's running without its database", async () => {
    expect(await status({ RAILWAY_PROJECT_ID: "p" })).toMatchObject({ ready: false, platform: "railway", database: "not_connected", needsOwner: false });
  });

  it("says it's starting while Firebase is being checked, and why the check failed", async () => {
    setStartup({ state: "checking" });
    expect(await status(base)).toMatchObject({ ready: false, database: "starting" });
    setStartup({ state: "failed", firstInstall: true, problem: "wrong_credentials" });
    expect(await status(base)).toMatchObject({ ready: false, database: "migration_failed", migration: { problem: "wrong_credentials" } });
  });

  it("names a failed check's reason, but keeps Firebase's own words for the server's log", async () => {
    setStartup({ state: "failed", firstInstall: false, problem: "wrong_credentials", detail: "invalid private key: the key could not be parsed" });
    expect((await status(base)).migration).toEqual({ problem: "wrong_credentials", detail: "invalid private key" });
  });
});
