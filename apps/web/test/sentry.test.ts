/**
 * The web app's error reports as they leave the browser (lib/sentry.ts): what the SDK is told to
 * collect, and what its two hooks (one for each breadcrumb, one for each event) let through. The SDK
 * itself is a stand-in that keeps the options it was started with; the events and breadcrumbs are
 * shaped as the real one makes them. A client's name, the business in a booking page's address, a
 * client's private link and this server's address must not be in what's sent.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sdk = vi.hoisted(() => ({ options: null as any, closed: 0 }));
vi.mock("@sentry/browser", () => {
  const integration = () => ({ name: "stand-in" });
  return {
    init: (options: unknown) => void (sdk.options = options),
    getClient: () => ({ close: async () => void sdk.closed++ }),
    captureException: () => undefined,
    breadcrumbsIntegration: integration, browserApiErrorsIntegration: integration, dedupeIntegration: integration, eventFiltersIntegration: integration,
    functionToStringIntegration: integration, globalHandlersIntegration: integration, httpContextIntegration: integration, linkedErrorsIntegration: integration,
  };
});

const { start, stop } = await import("../src/lib/sentry");

const TOKEN = "eyJjIjoiYzEifQ.c2lnbmF0dXJl";
const HUB = `https://ops.helens-plumbing.example/hub/${TOKEN}?tab=invoices#pay`;

/** An element as the page has it, labelled with a client's name. */
const button = { tagName: "BUTTON", id: "call-helen-miller", className: "btn", getAttribute: (key: string) => ({ "aria-label": "Call Helen Miller", title: "Helen Miller", type: "button" })[key] ?? null, parentNode: null };

/** An error on a client's page, with the breadcrumbs the hook let through, as the SDK hands it to beforeSend. */
function crash(breadcrumbs: unknown[]) {
  return {
    event_id: "0123456789abcdef0123456789abcdef",
    exception: { values: [{ type: "TypeError", value: `Couldn't load ${HUB} for helen@example.com`, stacktrace: { frames: [{ filename: "https://ops.helens-plumbing.example/assets/HubPage-B3x9.js", function: "pay", lineno: 12 }] } }] },
    request: { url: HUB, headers: { Referer: "https://ops.helens-plumbing.example/book/helens-plumbing/drain-cleaning", "User-Agent": "Mozilla/5.0 Firefox/140" } },
    breadcrumbs,
    extra: { screen: "route", arguments: [{ type: "click", target: 'button#call-helen-miller[aria-label="Call Helen Miller"]' }] },
    user: { ip_address: "{{auto}}" },
    server_name: "ops.helens-plumbing.example",
  };
}

beforeEach(() => {
  sdk.options = null;
  sdk.closed = 0;
  vi.stubGlobal("location", { origin: "https://ops.helens-plumbing.example", host: "ops.helens-plumbing.example", href: HUB });
});
afterEach(() => vi.unstubAllGlobals());

describe("an error report from a page a business's client has open", () => {
  it("holds no client's name, no business's name, no private link and no address of this server", () => {
    start({ dsn: "https://public@errors.example.com/1", environment: "production", release: "crewtavo@0.5.76", anonymous: true });
    const crumbs = [
      sdk.options.beforeBreadcrumb({ category: "navigation", data: { from: "/book/helens-plumbing/drain-cleaning?name=Helen+Miller", to: `/hub/${TOKEN}` } }),
      sdk.options.beforeBreadcrumb({ category: "ui.click", message: 'div.card > button#call-helen-miller.btn[aria-label="Call Helen Miller"][title="Helen Miller"]' }, { event: { target: button }, name: "click" }),
      sdk.options.beforeBreadcrumb({ category: "fetch", type: "http", level: "error", data: { method: "POST", url: `/api/hub/${TOKEN}/pay`, status_code: 500 } }, { input: [] }),
      sdk.options.beforeBreadcrumb({ category: "xhr", type: "http", data: { method: "GET", url: "https://ops.helens-plumbing.example/api/public/forms/helens-plumbing/drain-cleaning/openings?day=2026-12-12", status_code: 200 } }),
      sdk.options.beforeBreadcrumb({ category: "console", level: "log", message: "Helen Miller" }),
    ];
    expect(crumbs.at(-1)).toBeNull();
    const sent = sdk.options.beforeSend(crash(crumbs.filter(Boolean)));
    const text = JSON.stringify(sent);
    expect(text).not.toMatch(/helen|miller|plumbing|drain/i);
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain("eyJ");
    expect(sent.request).toEqual({ url: "https://crewtavo.server/hub/[token]", headers: { "User-Agent": "Mozilla/5.0 Firefox/140" } });
    expect(sent.breadcrumbs).toEqual([
      { category: "navigation", data: { from: "/book/:company/:form", to: "/hub/[token]" } },
      { category: "ui.click", message: "button[type=button]" },
      // (The scrubber that runs last writes a client's link its own way, whatever stood there.)
      { category: "fetch", type: "http", level: "error", data: { method: "POST", url: "/api/hub/[token]", status_code: 500 } },
      { category: "xhr", type: "http", data: { method: "GET", url: "/api/public/…", status_code: 200 } },
    ]);
    expect(sent.exception.values[0].value).toBe("Couldn't load https://crewtavo.server/hub/[token] for [email]");
    // Which of the app's files it was in is what makes the report useful.
    expect(sent.exception.values[0].stacktrace.frames[0]).toEqual({ filename: "https://crewtavo.server/assets/HubPage-B3x9.js", function: "pay", lineno: 12 });
    expect(sent.extra).toEqual({ screen: "route" });
    expect(sent.user).toBeUndefined();
    expect(sent.server_name).toBeUndefined();
  });

  it("says which screen by its route on the server's own tracker too, where its address stays", () => {
    start({ dsn: "https://public@errors.example.com/1", environment: "production", anonymous: false });
    vi.stubGlobal("location", { origin: "https://ops.helens-plumbing.example", host: "ops.helens-plumbing.example" });
    const sent = sdk.options.beforeSend({ request: { url: "https://ops.helens-plumbing.example/book/helens-plumbing/drain-cleaning?name=Helen" }, breadcrumbs: [] });
    expect(sent.request.url).toBe("https://ops.helens-plumbing.example/book/:company/:form");
  });

  it("collects no console output, and nothing about people or requests", () => {
    start({ dsn: "https://public@errors.example.com/1", environment: "production", anonymous: true });
    expect(sdk.options.defaultIntegrations).toBe(false);
    expect(sdk.options.dataCollection).toMatchObject({ userInfo: false, cookies: false, urlQueryParams: false });
  });
});

describe("a page open while the server updates", () => {
  it("doesn't report the server's wait-a-moment answer, but still reports a crash", () => {
    start({ dsn: "https://public@errors.example.com/1", environment: "production", anonymous: true });
    const starting = { exception: { values: [{ type: "Error", value: "This part of Crewtavo is still starting. Try again in a moment." }] } };
    expect(sdk.options.beforeSend(starting)).toBeNull();
    expect(sdk.options.beforeSend({ exception: { values: [{ type: "TypeError", value: "Couldn't list the openings" }] } })).not.toBeNull();
  });
});

describe("a page left open after reports are turned off", () => {
  it("sends nothing more, and starts again only when told to", () => {
    const config = { dsn: "https://public@errors.example.com/1", environment: "production", anonymous: true };
    start(config);
    expect(sdk.options.beforeSend({ message: "It broke" })).toMatchObject({ message: "It broke" });
    stop();
    expect(sdk.closed).toBe(1);
    // An error caught by a handler the SDK left on the page.
    expect(sdk.options.beforeSend({ message: "It broke again" })).toBeNull();
    start(config);
    expect(sdk.options.beforeSend({ message: "It broke later" })).toMatchObject({ message: "It broke later" });
  });
});
