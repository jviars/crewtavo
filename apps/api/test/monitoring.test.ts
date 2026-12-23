import * as Sentry from "@sentry/node";
import type { Envelope, Event } from "@sentry/core";
import { describe, expect, it, vi } from "vitest";
import { app } from "../src/app";
import type { Env } from "../src/env";
import { NOT_ANSWERING, STILL_STARTING } from "@crewtavo/core/stillStarting";
import { ERROR_REPORTS } from "@crewtavo/core/usageReport";
import { dbError } from "../src/lib/http";
import { databaseUnreachable, groupOutage, outageOf, reportError, resetOutageReports, sentryOptions, setOwnersAllowErrorReports } from "../src/lib/monitoring";
import { logUnhandledRejection, startMonitoring } from "../src/lib/monitoring-node";

const env = { SUPABASE_URL: "https://example.supabase.co", ENCRYPTION_KEY: "x" } as Env;

// A route that crashes, registered before the app handles its first request.
app.post("/api/test/crash", async (c) => {
  const body = await c.req.json();
  throw new Error(`Couldn't text ${body.phone} or email ${body.email}`);
});

// And one on a page a business's clients open, whose address names the business.
app.get("/api/test/public/:company/:form/crash", () => {
  throw new Error("Couldn't list the openings");
});

describe("error reporting", () => {
  it("is off unless CREWTAVO_SENTRY_DSN is set", async () => {
    expect(sentryOptions(env)).toBeUndefined();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const res = await app.request("/api/test/crash", { method: "POST", body: JSON.stringify({ phone: "x", email: "y" }) }, env);
    expect(res.status).toBe(500);
    expect(() => reportError(new Error("nothing to report to"))).not.toThrow();
  });

  it("reports crashes without personal data", async () => {
    const events: Event[] = [];
    const options = sentryOptions({ CREWTAVO_SENTRY_DSN: "https://public@errors.example.com/1", CREWTAVO_SENTRY_ENVIRONMENT: "test" })!;
    expect(options.dataCollection).toMatchObject({ userInfo: false, cookies: false, httpBodies: [], urlQueryParams: false });
    Sentry.init({
      ...options,
      defaultIntegrations: false,
      transport: () => ({
        send: async (envelope: Envelope) => {
          for (const [header, item] of envelope[1]) if (header.type === "event") events.push(item as Event);
          return {};
        },
        flush: async () => true,
      }),
    });

    const res = await app.request(
      "/api/test/crash?email=dana@example.com",
      { method: "POST", headers: { Authorization: "Bearer eyJhbGciOi.eyJzdWIi.sig", Cookie: "sb=1" }, body: JSON.stringify({ phone: "(540) 555-0199", email: "dana@example.com" }) },
      env,
    );
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Something went wrong. Try again." });
    await Sentry.flush(1000);

    expect(events).toHaveLength(1);
    const [event] = events;
    expect(event!.environment).toBe("test");
    expect(event!.exception?.values?.[0]?.value).toBe("Couldn't text [phone] or email [email]");
    expect(event!.extra).toEqual({ route: "/api/test/crash", method: "POST" });
    expect(event!.user).toBeUndefined();
    expect(JSON.stringify(event)).not.toMatch(/dana@example\.com|555-0199|eyJ|sb=1/);

    // A client's browser asking for a business's page: the route as it's written, never the address asked for.
    const open = await app.request("/api/test/public/helens-plumbing/drain-cleaning/crash?day=2026-12-12#top", { headers: { Referer: "https://ops.example.com/book/helens-plumbing/drain-cleaning" } }, env);
    expect(open.status).toBe(500);
    await Sentry.flush(1000);
    expect(events).toHaveLength(2);
    expect(events[1]!.extra).toEqual({ route: "/api/test/public/:company/:form/crash", method: "GET" });
    expect(events[1]!.request).toBeUndefined();
    expect(events[1]!.transaction).toBeUndefined();
    expect(JSON.stringify(events[1])).not.toMatch(/helens-plumbing|drain-cleaning|2026-12-12|ops\.example\.com/);
    await Sentry.close();
  });
});

describe("error reports to Crewtavo's own tracker", () => {
  const released = { ...env, CREWTAVO_VERSION: "0.5.76", APP_URL: "https://ops.joesplumbing.com" } as Env;

  it("are what a released server without its own tracker sends, and nothing else does", () => {
    expect(sentryOptions(released)).toMatchObject({ dsn: ERROR_REPORTS.server, release: "crewtavo@0.5.76", includeServerName: false });
    for (const off of [{ CREWTAVO_USAGE_REPORTS: "off" }, { CREWTAVO_DEMO: "1" }, { CREWTAVO_VERSION: "dev" }, { CREWTAVO_VERSION: undefined }]) {
      expect(sentryOptions({ ...released, ...off } as Env)).toBeUndefined();
    }
    // Its own tracker instead: none go to Crewtavo.
    expect(sentryOptions({ ...released, CREWTAVO_SENTRY_DSN: "https://public@errors.example.com/1" })!.dsn).toBe("https://public@errors.example.com/1");
  });

  it("go only once the owners are known to allow them, without the server's address or name", () => {
    const { beforeSend } = sentryOptions(released)! as { beforeSend: (event: Event) => Event | null };
    const event = (): Event => ({
      server_name: "joes-plumbing-box",
      exception: { values: [{ type: "TypeError", value: "fetch failed: https://ops.joesplumbing.com/api/hub/abc for dana@example.com" }] },
      extra: { route: "/api/quotes/:id/send", method: "POST" },
    });
    try {
      setOwnersAllowErrorReports(null);
      expect(beforeSend(event())).toBeNull();
      setOwnersAllowErrorReports(false);
      expect(beforeSend(event())).toBeNull();
      setOwnersAllowErrorReports(true);
      const sent = beforeSend(event())!;
      expect(sent.server_name).toBeUndefined();
      expect(sent.exception!.values![0]!.value).toBe("fetch failed: https://crewtavo.server/api/hub/[token] for [email]");
      expect(sent.extra).toEqual({ route: "/api/quotes/:id/send", method: "POST" });
      expect(JSON.stringify(sent)).not.toMatch(/joesplumbing|joes-plumbing|dana@/);
    } finally {
      setOwnersAllowErrorReports(null);
    }
  });
});

describe("the database out of reach", () => {
  // As one server reported 90 seconds of it: by code, or only in the words a caller kept.
  const outage = [
    new Error("Database error PGRST003: Timed out acquiring connection from connection pool."),
    new Error("Timed out acquiring connection from connection pool."),
    new Error("claim_autopay_charges failed: Timed out acquiring connection from connection pool."),
    new Error("Couldn't tell whether any company has a mailbox: Timed out acquiring connection from connection pool."),
  ];

  it("is told from a fault in what was asked", () => {
    for (const error of outage) expect(databaseUnreachable(error)).toBe(true);
    expect(databaseUnreachable({ code: "PGRST000", message: "Could not connect with the database due to an incorrect db-uri or due to the PostgreSQL service not running." })).toBe(true);
    expect(databaseUnreachable({ code: "PGRST002", message: "Could not connect with the database when building the Schema Cache" })).toBe(true);
    for (const other of [{ code: "23505", message: "duplicate key" }, { code: "PGRST116", message: "0 rows" }, new Error("fetch failed"), null, undefined, 3]) {
      expect(databaseUnreachable(other)).toBe(false);
    }
  });

  it("is told from the words PostgREST 16.4 uses, wherever a caller kept only them", () => {
    // As an instance's outbox task reported it, a second after its autopay task met the gateway not answering.
    const words = ["Database connection error.", "Database client error. Retrying the connection.", "Could not query the database for the schema cache. Retrying."];
    for (const said of words) {
      expect(databaseUnreachable(new Error(said)), said).toBe(true);
      expect(databaseUnreachable(new Error(`claim_autopay_sends failed: ${said}`)), said).toBe(true);
      const event = groupOutage({ exception: { values: [{ type: "Error", value: said }] } } as Event);
      expect(event.fingerprint, said).toEqual(["database-unreachable"]);
    }
    expect(databaseUnreachable(new Error("Connection error in the Stripe client"))).toBe(false);
  });

  it("answers a page with a 503 to try again in a moment, not a 500", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const answer = dbError({ code: "PGRST003", message: "Timed out acquiring connection from connection pool." });
    expect(answer.status).toBe(503);
    expect(answer.message).toBe("Something went wrong on our end. Try again in a moment.");
    expect(dbError({ code: "XX000", message: "internal" }).status).toBe(500);
    // An assistant's change the gateway turned away is a 403 with its words, and not reported.
    const refused = dbError({ code: "assistant_read_only", message: "This assistant can only read." });
    expect(refused.status).toBe(403);
    expect(refused.message).toBe("This assistant can only read.");
  });

  it("is one issue, reported once in ten minutes with how many were held back", async () => {
    const events: Event[] = [];
    const options = sentryOptions({ CREWTAVO_SENTRY_DSN: "https://public@errors.example.com/1", CREWTAVO_SENTRY_ENVIRONMENT: "test" })!;
    Sentry.init({
      ...options,
      defaultIntegrations: false,
      transport: () => ({
        send: async (envelope: Envelope) => {
          for (const [header, item] of envelope[1]) if (header.type === "event") events.push(item as Event);
          return {};
        },
        flush: async () => true,
      }),
    });
    resetOutageReports();
    try {
      const start = Date.parse("2026-12-14T07:35:10Z");
      outage.forEach((error, i) => reportError(error, { task: `task${i}` }, start + i * 10_000));
      // Something else going wrong meanwhile still goes, as itself.
      reportError(new Error("Couldn't list the openings"), undefined, start + 50_000);
      await Sentry.flush(1000);
      expect(events.map((e) => e.exception?.values?.[0]?.value)).toEqual([outage[0]!.message, "Couldn't list the openings"]);
      expect(events[0]!.fingerprint).toEqual(["database-unreachable"]);
      expect(events[0]!.extra).toEqual({ task: "task0" });
      expect(events[1]!.fingerprint).toBeUndefined();

      // Still out of reach ten minutes on: one more, saying how many weren't sent.
      reportError(outage[2], { task: "autopay" }, start + 10 * 60_000);
      await Sentry.flush(1000);
      expect(events).toHaveLength(3);
      expect(events[2]!.fingerprint).toEqual(["database-unreachable"]);
      expect(events[2]!.extra).toEqual({ task: "autopay", reports_held_back: 3 });

      // Another outage days later: what was held back in the last one isn't counted in it.
      reportError(outage[1], { task: "pins" }, start + 10 * 60_000 + 60_000);
      reportError(outage[1], { task: "pins" }, start + 3 * 24 * 60 * 60_000);
      await Sentry.flush(1000);
      expect(events).toHaveLength(4);
      expect(events[3]!.extra).toEqual({ task: "pins" });
    } finally {
      resetOutageReports();
      await Sentry.close();
    }
  });

  it("is grouped the same in what goes to Crewtavo's own tracker", () => {
    const { beforeSend } = sentryOptions({ ...env, CREWTAVO_VERSION: "0.5.80" } as Env)! as { beforeSend: (event: Event) => Event | null };
    try {
      setOwnersAllowErrorReports(true);
      const sent = beforeSend({ exception: { values: [{ type: "Error", value: "claim_autopay_sends failed: Timed out acquiring connection from connection pool." }] } })!;
      expect(sent.fingerprint).toEqual(["database-unreachable"]);
      expect(beforeSend({ exception: { values: [{ type: "Error", value: "Couldn't list the openings" }] } })!.fingerprint).toBeUndefined();
    } finally {
      setOwnersAllowErrorReports(null);
    }
  });
});

describe("a server that is still starting", () => {
  // What an update leaves for a minute or two: the gateway can't reach the sign-in or data service yet.
  const starting = [new Error(STILL_STARTING), new Error(`Database error: ${STILL_STARTING}`)];

  it("is logged but not reported, while another error still is", async () => {
    const events: Event[] = [];
    const options = sentryOptions({ CREWTAVO_SENTRY_DSN: "https://public@errors.example.com/1", CREWTAVO_SENTRY_ENVIRONMENT: "test" })!;
    Sentry.init({
      ...options,
      defaultIntegrations: false,
      transport: () => ({
        send: async (envelope: Envelope) => {
          for (const [header, item] of envelope[1]) if (header.type === "event") events.push(item as Event);
          return {};
        },
        flush: async () => true,
      }),
    });
    try {
      for (const error of starting) reportError(error, { route: "/api/jobs" });
      // One the SDK met itself, outside reportError, is let go in beforeSend.
      Sentry.captureException(starting[0]);
      reportError(new Error("Couldn't list the openings"));
      await Sentry.flush(1000);
      expect(events.map((e) => e.exception?.values?.[0]?.value)).toEqual(["Couldn't list the openings"]);
    } finally {
      await Sentry.close();
    }
  });

  it("isn't sent to Crewtavo's own tracker either", () => {
    const { beforeSend } = sentryOptions({ ...env, CREWTAVO_VERSION: "0.5.80" } as Env)! as { beforeSend: (event: Event) => Event | null };
    try {
      setOwnersAllowErrorReports(true);
      expect(beforeSend({ exception: { values: [{ type: "Error", value: STILL_STARTING }] } })).toBeNull();
      expect(beforeSend({ exception: { values: [{ type: "Error", value: "Couldn't list the openings" }] } })).not.toBeNull();
    } finally {
      setOwnersAllowErrorReports(null);
    }
  });
});

describe("a promise that fails with nothing handling it", () => {
  /** Start the server's monitoring, and give back what it now does with such a promise. */
  function started(e: Env) {
    const before = process.listeners("unhandledRejection");
    const crashes = process.listeners("uncaughtException");
    startMonitoring(e);
    const added = process.listeners("unhandledRejection").filter((listener) => !before.includes(listener));
    // Taken off again, so nothing here is left listening while the tests run.
    for (const listener of added) process.off("unhandledRejection", listener);
    for (const listener of process.listeners("uncaughtException")) if (!crashes.includes(listener)) process.off("uncaughtException", listener);
    return added;
  }
  const failure = new Error("Couldn't reach the mail server");

  it("is logged, and the server carries on, when Sentry is off", () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    // Node stops the process when nothing listens for these.
    const added = started(env);
    expect(added).toEqual([logUnhandledRejection]);
    expect(() => added[0]!(failure, Promise.resolve())).not.toThrow();
    expect(logged).toHaveBeenCalledTimes(1);
    expect(logged.mock.calls[0]).toEqual(["A promise failed and nothing handled it:", expect.stringContaining("Couldn't reach the mail server")]);
    // Whatever was thrown, an error or not.
    expect(() => added[0]!("timed out", Promise.resolve())).not.toThrow();
    expect(logged).toHaveBeenLastCalledWith("A promise failed and nothing handled it:", "timed out");
    logged.mockRestore();
  });

  it("is logged the same way when Sentry is on, which only reports it", async () => {
    const added = started({ ...env, CREWTAVO_SENTRY_DSN: "https://public@errors.example.com/1" });
    // Ours logs; Sentry's own is there to report, and is told not to log or stop the server ("none").
    expect(added).toContain(logUnhandledRejection);
    expect(added).toHaveLength(2);
    expect(Sentry.getClient()?.getIntegrationByName("OnUnhandledRejection")).toBeDefined();
    await Sentry.close();
  });
});

describe("a service behind the gateway not answering", () => {
  // As two servers reported it, a few minutes apart: each task's own failure, the words kept whole or inside its own.
  const down = [new Error(NOT_ANSWERING), new Error(`claim_autopay_charges failed: ${NOT_ANSWERING}`), new Error(`Database error: ${NOT_ANSWERING}`)];

  it("is an outage of its own, apart from the database's", () => {
    for (const error of down) expect(outageOf(error)).toBe("service-not-answering");
    expect(outageOf(new Error("Timed out acquiring connection from connection pool."))).toBe("database-unreachable");
    for (const other of [new Error(STILL_STARTING), new Error("Couldn't list the openings"), { code: "23505", message: "duplicate key" }, null]) expect(outageOf(other)).toBeNull();
  });

  it("is one issue, reported once in ten minutes with how many were held back, at a pace apart from the database's", async () => {
    const events: Event[] = [];
    const options = sentryOptions({ CREWTAVO_SENTRY_DSN: "https://public@errors.example.com/1", CREWTAVO_SENTRY_ENVIRONMENT: "test" })!;
    Sentry.init({
      ...options,
      defaultIntegrations: false,
      transport: () => ({
        send: async (envelope: Envelope) => {
          for (const [header, item] of envelope[1]) if (header.type === "event") events.push(item as Event);
          return {};
        },
        flush: async () => true,
      }),
    });
    resetOutageReports();
    try {
      const start = Date.parse("2026-12-20T16:50:00Z");
      for (const [i, task] of ["notify", "outbox", "automations", "reviews", "social"].entries()) reportError(down[i % 2], { task }, start + i * 400);
      // The database out of reach meanwhile is its own outage, reported as itself.
      reportError(new Error("Timed out acquiring connection from connection pool."), { task: "pins" }, start + 5_000);
      await Sentry.flush(1000);
      expect(events.map((e) => e.fingerprint)).toEqual([["service-not-answering"], ["database-unreachable"]]);
      expect(events[0]!.extra).toEqual({ task: "notify" });

      // Not answering again twenty minutes on: one more, saying how many weren't sent.
      reportError(new Error(NOT_ANSWERING), { task: "webhooks" }, start + 21 * 60_000);
      await Sentry.flush(1000);
      expect(events).toHaveLength(3);
      expect(events[2]!.fingerprint).toEqual(["service-not-answering"]);
      expect(events[2]!.extra).toEqual({ task: "webhooks", reports_held_back: 4 });
    } finally {
      resetOutageReports();
      await Sentry.close();
    }
  });

  it("is grouped the same in what goes to Crewtavo's own tracker", () => {
    const { beforeSend } = sentryOptions({ ...env, CREWTAVO_VERSION: "0.5.80" } as Env)! as { beforeSend: (event: Event) => Event | null };
    try {
      setOwnersAllowErrorReports(true);
      const sent = beforeSend({ exception: { values: [{ type: "Error", value: down[1]!.message }] } })!;
      expect(sent.fingerprint).toEqual(["service-not-answering"]);
    } finally {
      setOwnersAllowErrorReports(null);
    }
  });
});
