/**
 * What an error report says about the page it came from (lib/reportSafe.ts, wired up in
 * lib/sentry.ts): the kind of element clicked, never its label; a screen's route, never its address;
 * a request's area, never its path. With the app's real screens (routes.tsx).
 */
import { describe, expect, it } from "vitest";
import { requestAddress, requestArea, safeBreadcrumb, safeEvent, screenAddress, screenPattern, type Site } from "../src/lib/reportSafe";
import { routes } from "../src/routes";

const site: Site = { origin: "https://ops.example.com", routes };
const TOKEN = "eyJjIjoiYzEifQ.c2lnbmF0dXJl";

/** A stand-in for an element on the page, with everything a real one could say about a client. */
function element(tag: string, attributes: Record<string, string> = {}, parent: unknown = null) {
  return {
    tagName: tag.toUpperCase(),
    id: "client-helen-miller",
    className: "btn helen-miller",
    textContent: "Call Helen Miller",
    innerText: "Call Helen Miller",
    value: "Helen Miller",
    dataset: { sentryComponent: "HelenMillerCard" },
    getAttribute: (key: string) => attributes[key] ?? null,
    parentNode: parent,
  };
}

describe("a screen's address in a report", () => {
  it("is the route that shows it, for the pages a business's clients open", () => {
    expect(screenPattern("/book/acme-lawn/spring-cleanup", routes)).toBe("/book/:company/:form");
    expect(screenPattern(`/hub/${TOKEN}`, routes)).toBe("/hub/:token");
    expect(screenPattern(`/u/${TOKEN}`, routes)).toBe("/u/:token");
    expect(screenPattern(`/refer/${TOKEN}`, routes)).toBe("/refer/:token");
    expect(screenPattern("/s/abc123", routes)).toBe("/s/:token");
    expect(screenPattern("/g/abc123", routes)).toBe("/g/:token");
    expect(screenPattern("/paperwork/abc123", routes)).toBe("/paperwork/:token");
    expect(screenPattern("/reports/stop/abc123", routes)).toBe("/reports/stop/:token");
  });

  it("is the route for the team's screens too, and says nothing of one the app doesn't have", () => {
    expect(screenPattern("/", routes)).toBe("/");
    expect(screenPattern("/jobs", routes)).toBe("/jobs");
    expect(screenPattern("/jobs/8b3e2f6a-1d2e-4f50-8a9b-0c1d2e3f4a5b", routes)).toBe("/jobs/:id");
    expect(screenPattern("/chat/north-crew", routes)).toBe("/chat/:channelId");
    expect(screenPattern("/roofing/42/visit", routes)).toBe("/roofing/:id/visit");
    expect(screenPattern("/helen-miller/notes", routes)).toBe("/*");
  });

  it("has no query, fragment or host, and another site's address is only that", () => {
    expect(screenAddress("https://ops.example.com/book/acme-lawn/spring?email=helen@example.com#step-2", site)).toBe("/book/:company/:form");
    expect(screenAddress("/clients/77?q=Helen+Miller", site)).toBe("/clients/:id");
    expect(screenAddress("https://helens-plumbing.example/contact", site)).toBe("[another site]");
    expect(screenAddress(undefined, site)).toBe("[another site]");
  });
});

describe("a request in a report", () => {
  it("is the part of its address the code chose", () => {
    expect(requestArea("/api/public/forms/acme-lawn/spring-cleanup/openings")).toBe("/api/public/…");
    expect(requestArea(`/api/hub/${TOKEN}/pay`)).toBe("/api/hub/…");
    expect(requestArea("/api/quotes/8b3e2f6a-1d2e-4f50-8a9b-0c1d2e3f4a5b/send")).toBe("/api/quotes/…");
    expect(requestArea("/api/me")).toBe("/api/me");
    expect(requestArea("/rest/v1/clients")).toBe("/rest/v1/clients");
    expect(requestArea("/rest/v1/rpc/merge_company_settings")).toBe("/rest/v1/rpc/merge_company_settings");
    expect(requestArea("/auth/v1/token")).toBe("/auth/v1/token");
    expect(requestArea("/storage/v1/object/sign/files/c1/helen-miller-roof.jpg")).toBe("/storage/v1/object/…");
    expect(requestArea("/f/acme-lawn-contact/check")).toBe("/…");
    expect(requestArea("/api/Helen Miller")).toBe("/api/:x");
  });

  it("has no query, and one to another site says only that", () => {
    expect(requestAddress("https://ops.example.com/rest/v1/clients?name=ilike.*Helen*&select=*", site)).toBe("/rest/v1/clients");
    expect(requestAddress("/api/public/forms/acme-lawn/spring/promo?code=HELEN10", site)).toBe("/api/public/…");
    expect(requestAddress("https://maps.example.net/geocode?address=12+Oak+St", site)).toBe("[another site]");
    expect(requestAddress("https://abcdefgh.supabase.co/rest/v1/clients", site)).toBe("[another site]");
  });
});

describe("what happened before an error", () => {
  it("names a clicked element by its tag, role and type, never by its label, title, name, id or text", () => {
    const row = element("li", { role: "listitem", "aria-label": "Helen Miller, 12 Oak St" }, element("ul", {}, element("section", { title: "Helen Miller" })));
    const button = element("button", { "aria-label": "Call Helen Miller", title: "Call Helen Miller", name: "helen-miller", alt: "Helen Miller", type: "button", role: "menuitem" }, row);
    const icon = element("svg", { "aria-label": "Helen Miller" }, button);
    // As the SDK hands it over: its own description of the element as the message, the browser's event beside it.
    const crumb = { category: "ui.click", timestamp: 1765459200.5, message: 'li[aria-label="Helen Miller, 12 Oak St"] > button#client-helen-miller.btn[aria-label="Call Helen Miller"]', data: { "ui.component_name": "HelenMillerCard" } };
    const kept = safeBreadcrumb(crumb, { event: { target: icon }, name: "click" }, site);
    expect(kept).toEqual({ category: "ui.click", timestamp: 1765459200.5, message: "section > ul > li[role=listitem] > button[role=menuitem][type=button] > svg" });
    expect(JSON.stringify(kept)).not.toMatch(/helen|miller|oak/i);
  });

  it("names a key press the same way, and an element it can't read as nothing more", () => {
    const input = element("input", { type: "email", name: "client_email", "aria-label": "Helen's email", placeholder: "helen@example.com", role: "Helen Miller" });
    expect(safeBreadcrumb({ category: "ui.input", message: 'input[name="client_email"]' }, { event: { target: input } }, site)).toEqual({ category: "ui.input", message: "input[type=email]" });
    expect(safeBreadcrumb({ category: "ui.click", message: 'button[aria-label="Call Helen Miller"]' }, undefined, site)).toEqual({ category: "ui.click", message: "[element]" });
    expect(safeBreadcrumb({ category: "ui.click", message: "x" }, { event: { target: { tagName: "Helen Miller" } } }, site)).toEqual({ category: "ui.click", message: "[element]" });
  });

  it("gives a move between screens as their routes", () => {
    const kept = safeBreadcrumb({ category: "navigation", data: { from: "/book/acme-lawn/spring?email=helen@example.com", to: `https://ops.example.com/hub/${TOKEN}#pay` } }, undefined, site);
    expect(kept).toEqual({ category: "navigation", data: { from: "/book/:company/:form", to: "/hub/:token" } });
  });

  it("gives a request as its method, status and area, and nothing else it was given", () => {
    const crumb = {
      category: "fetch", type: "http", level: "error",
      data: { method: "post", url: "/api/public/forms/acme-lawn/spring/bookings/77/cancel?reason=Helen+moved", status_code: 500, request_body_size: 120, body: '{"name":"Helen Miller"}' },
    };
    expect(safeBreadcrumb(crumb, { input: ["/api/…", { body: "Helen Miller" }] }, site)).toEqual({ category: "fetch", type: "http", level: "error", data: { method: "POST", url: "/api/public/…", status_code: 500 } });
    expect(safeBreadcrumb({ category: "xhr", type: "http", data: { method: "GET", url: "https://ops.example.com/rest/v1/clients?name=eq.Helen", status_code: 200 } }, undefined, site)?.data).toEqual({ method: "GET", url: "/rest/v1/clients", status_code: 200 });
  });

  it("keeps an earlier error's words with this site's addresses as routes, and drops any kind it doesn't know", () => {
    const earlier = safeBreadcrumb({ category: "sentry.event", event_id: "0123456789abcdef0123456789abcdef", level: "error", message: "Couldn't load https://ops.example.com/book/acme-lawn/spring?x=1" }, undefined, site);
    expect(earlier).toEqual({ category: "sentry.event", event_id: "0123456789abcdef0123456789abcdef", level: "error", message: "Couldn't load https://ops.example.com/book/:company/:form" });
    expect(safeBreadcrumb({ category: "console", message: "Saved Helen Miller" }, undefined, site)).toBeNull();
    expect(safeBreadcrumb({ message: "Helen Miller" }, undefined, site)).toBeNull();
    expect(safeBreadcrumb({ category: "ui.click", level: "Helen Miller", type: "Helen Miller", message: "x" }, undefined, site)).toEqual({ category: "ui.click", message: "[element]" });
  });
});

describe("an error report's own page and details", () => {
  it("says which screen by its route, on the pages clients open", () => {
    const event = safeEvent({ request: { url: `https://ops.example.com/hub/${TOKEN}?tab=invoices#pay`, headers: { Referer: "https://ops.example.com/book/acme-lawn/spring", "User-Agent": "Firefox" } } }, site);
    expect(event.request.url).toBe("https://ops.example.com/hub/:token");
    expect(safeEvent({ request: { url: "https://ops.example.com/book/acme-lawn/spring-cleanup" } }, site).request.url).toBe("https://ops.example.com/book/:company/:form");
    // No address, or one that isn't this site's: none is made up.
    expect(safeEvent({ request: { url: "", headers: { "User-Agent": "Firefox" } } }, site).request).toEqual({ headers: { "User-Agent": "Firefox" } });
    expect(safeEvent({ request: { url: "https://helens-plumbing.example/contact" } }, site).request).toEqual({});
  });

  it("rewrites this site's addresses in the error's words, and leaves the app's own files named", () => {
    const event = safeEvent(
      {
        message: "Couldn't open https://ops.example.com/book/acme-lawn/spring?email=helen@example.com.",
        exception: {
          values: [
            { type: "Error", value: `Request to https://ops.example.com/api/hub/${TOKEN}/pay failed, then "https://ops.example.com/rest/v1/clients?name=eq.Helen" (see https://ops.example.com/jobs/42)` },
            { type: "TypeError", value: "Failed to load https://ops.example.com/assets/JobPage-B3x9.js and https://ops.example.com.evil.example/book/a/b" },
          ],
        },
      },
      site,
    );
    expect(event.message).toBe("Couldn't open https://ops.example.com/book/:company/:form");
    expect(event.exception.values[0]!.value).toBe('Request to https://ops.example.com/api/hub/… failed, then "https://ops.example.com/rest/v1/clients" (see https://ops.example.com/jobs/:id)');
    expect(event.exception.values[1]!.value).toBe("Failed to load https://ops.example.com/assets/JobPage-B3x9.js and https://ops.example.com.evil.example/book/a/b");
  });

  it("keeps the short names the app's code gave as extra details, not what the browser attached", () => {
    const event = safeEvent(
      {
        extra: {
          screen: "route",
          feature: "review_compare",
          retries: 2,
          background: true,
          // A handler's arguments, as the SDK attaches them: the event, with the element it was on.
          arguments: [{ type: "click", target: 'button[aria-label="Call Helen Miller"]', currentTarget: "div#client-helen-miller" }],
          __serialized__: { message: "duplicate key", details: "Key (name)=(Helen Miller) already exists." },
          note: "x".repeat(81),
        },
      },
      site,
    );
    expect(event.extra).toEqual({ screen: "route", feature: "review_compare", retries: 2, background: true });
    expect(safeEvent({ tags: { feature: "chat", element: { label: "Call Helen Miller" } } }, site).tags).toEqual({ feature: "chat" });
  });
});
