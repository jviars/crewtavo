/**
 * The English of what setting a business up writes and of the sign-in and password emails, pinned
 * word for word with language choice off, as it is today: every row a new business is given for each
 * trade (its services, checklists, forms, guide categories and settings), the email that resets a
 * password, the sign-in link, and the reset link an admin makes for someone. Work on a second
 * language must leave all of it exactly as it is: if a line here fails, the change is wrong, not the
 * test. PostgREST is a stand-in answering over fetch, and sending is mocked.
 */
import { PRESETS } from "@crewtavo/core/presets";
import { setLanguageChoice } from "@crewtavo/core/i18n";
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

beforeEach(() => setLanguageChoice(false));
afterEach(() => {
  vi.unstubAllGlobals();
  sendEmail.mockClear();
  setLanguageChoice(false);
});

describe("a new business's starting rows, in English", () => {
  for (const trade of Object.keys(PRESETS)) {
    it(`for ${trade}`, async () => {
      const { status, writes } = await signUp(trade);
      expect(status).toBe(201);
      expect(writes).toMatchSnapshot();
    });
  }
});

describe("the sign-in and password emails, in English", () => {
  /** The email "Forgot password" or "Email me a sign-in link" sends to someone in one company with no mailbox of its own. */
  async function emailLink(kind: "recovery" | "magiclink", profile: Record<string, unknown> | null = null) {
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const path = url.pathname.replace(/^\/rest\/v1\//, "");
      asked.push(path);
      if (path === "rpc/rate_limit_hit") return Response.json(true);
      if (path === "rpc/user_id_for_email") return Response.json("user-1");
      if (path === "memberships") return Response.json([{ company_id: "co-1", role: "field_crew", role_id: null, company: { name: "Acme Lawn Care", email: "office@acme.example" } }]);
      if (path === "profiles") return Response.json(profile ? [profile] : []);
      if (url.pathname === "/auth/v1/admin/generate_link") return Response.json({ id: "user-1", email: "ana@example.com", hashed_token: "hashed-1", verification_type: kind });
      void init;
      return Response.json([]);
    });
    const res = await app.request("/api/auth/email-link", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: "ana@example.com", kind }) }, env);
    expect(await res.json()).toEqual({ sent: true });
    await vi.waitFor(() => expect(sendEmail).toHaveBeenCalled());
    const [, message, , options] = sendEmail.mock.calls[0]!;
    return { message: message as { to: string; subject: string; text: string; html: string; replyTo?: string; fromName?: string }, options, asked };
  }

  it("resets a password", async () => {
    const { message, options } = await emailLink("recovery");
    expect(message.to).toBe("ana@example.com");
    expect(message.subject).toBe("Reset your Acme Lawn Care password");
    expect(message.text).toBe(
      "Someone asked to reset the password for your Acme Lawn Care account on Crewtavo. Choose a new password here:\n\n" +
        "https://ops.example.com/?token_hash=hashed-1&type=recovery\n\nIf that wasn't you, ignore this email. Your password stays the same.",
    );
    expect(message.html).toMatchSnapshot();
    expect({ replyTo: message.replyTo, fromName: message.fromName, options }).toEqual({ replyTo: "office@acme.example", fromName: "Acme Lawn Care", options: { adminAccount: false } });
  });

  it("signs someone in with a link", async () => {
    const { message } = await emailLink("magiclink");
    expect(message.subject).toBe("Your Acme Lawn Care sign-in link");
    expect(message.text).toBe(
      "Here's your link to sign in to Acme Lawn Care on Crewtavo. It works once and expires soon:\n\nhttps://ops.example.com/?token_hash=hashed-1&type=magiclink\n\nIf you didn't ask for it, ignore this email.",
    );
    expect(message.html).toMatchSnapshot();
  });

  const PAT = "11111111-1111-4111-8111-111111111111";
  const SAM = "33333333-3333-4333-8333-333333333333";
  const CO = "0b0a0000-0000-4000-8000-000000000001";

  /** Pat, who owns Green Lawn, makes a reset link for Sam, a crew member. */
  async function passwordLink(sam: Record<string, unknown> = {}) {
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/rest/v1/activity")) return new Response(null, { status: 201 });
      if (url.endsWith("/auth/v1/user")) return Response.json({ id: PAT, aud: "authenticated" });
      if (url.includes("/rpc/rate_limit_hit")) return Response.json(true);
      if (url.includes("/rest/v1/memberships") && url.includes(`user_id=eq.${SAM}`)) return Response.json([{ company_id: CO, role: "field_crew", role_id: null, active: true }]);
      if (url.includes("/rest/v1/memberships")) return Response.json([{ company_id: CO, role: "owner", role_id: null, subcontractor_id: null, custom_role: null }]);
      if (url.includes("/rest/v1/profiles") && url.includes(`user_id=eq.${SAM}`)) return Response.json([{ email: "sam@example.com", full_name: "Sam Crew", ...sam }]);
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
    expect(await res.json()).toEqual({ emailed: true, link: null });
    return sendEmail.mock.calls[0]![1] as { to: string; subject: string; text: string; html: string };
  }

  it("carries a reset link an admin made", async () => {
    const message = await passwordLink();
    expect(message.to).toBe("sam@example.com");
    expect(message.subject).toBe("Choose a new password for Green Lawn");
    expect(message.text).toBe(
      "Pat Owner made a link for you to choose a new password for Green Lawn on Crewtavo. It works once:\n\n" +
        "https://ops.example.com/?token_hash=hash123&type=recovery\n\nIf you didn't ask for this, tell Pat Owner or the owner.",
    );
    expect(message.html).toMatchSnapshot();
  });
});
