/**
 * Crewtavo's own web search (integrations/websearch.ts): each backend's own way of being asked —
 * Tavily's bearer POST, Brave's subscription-token GET, SearXNG's format=json — and what their
 * answers and errors become. The internet is faked as in chatLinks.test.ts: names resolve here and
 * the connection lands on this machine's servers.
 */
import dns from "node:dns";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createServer as createSecureServer } from "node:https";
import { isIP, type AddressInfo, type LookupFunction } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { checkSearxng, ollamaWebFetch, ollamaWebSearch, searchWeb, WebSearchProblem, type SearchBackend } from "../src/integrations/websearch";

type Seen = { method?: string; url?: string; headers: Record<string, unknown>; body: string };
const internet = vi.hoisted(() => ({
  requests: [] as Seen[],
  ports: { http: 0, https: 0 },
  // The self-signed certificate for "calendar.example.com" from chatLinks.test.ts: the fake trusts it everywhere here.
  KEY: `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgcG2Qxe/EWmbkmAVP
88oqvApREAb/8X8fu4GiynvpJ2ShRANCAATqaUXV8kbtVRR96IaW73eGMEunCaA4
B4iOa57TK5CncFpCJ3TXTHIGHyQGG3rYNDALn6xC46xfYnIQFoUEzFui
-----END PRIVATE KEY-----`,
  CERT: `-----BEGIN CERTIFICATE-----
MIIBtjCCAVygAwIBAgIUZKbcdnwzrXP9OEjE5k29Wgktun0wCgYIKoZIzj0EAwIw
HzEdMBsGA1UEAwwUY2FsZW5kYXIuZXhhbXBsZS5jb20wIBcNMjYxMDE4MDUwMTA3
WhgPMjEyNjA5MjQwNTAxMDdaMB8xHTAbBgNVBAMMFGNhbGVuZGFyLmV4YW1wbGUu
Y29tMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE6mlF1fJG7VUUfeiGlu93hjBL
pwmgOAeIjmue0yuQp3BaQid010xyBh8kBht62DQwC5+sQuOsX2JyEBaFBMxboqN0
MHIwHQYDVR0OBBYEFJnUFQIorgFzW+VGFcJ02rjk1MFjMB8GA1UdIwQYMBaAFJnU
FQIorgFzW+VGFcJ02rjk1MFjMB8GA1UdEQQYMBaCFGNhbGVuZGFyLmV4YW1wbGUu
Y29tMA8GA1UdEwEB/wQFMAMBAf8wCgYIKoZIzj0EAwIDSAAwRQIgPJUo81jJVB5b
9Pfp7Uc+XMUudig54jnSm9MXfYwlENICIQDF8I5sE3ikHpmALQC2j7EhJNhQFuvi
XkTVq3/Yn0mwYw==
-----END CERTIFICATE-----`,
}));

// As in chatLinks.test.ts: the code's own lookup decides on the name (public, so the checks pass),
// and where it says yes the connection goes to this machine's server instead.
const onThisMachine = (lookup: LookupFunction): LookupFunction => (host, options, done) =>
  lookup(host, options, (error, address, family) =>
    error ? done(error, address, family) : done(null, Array.isArray(address) ? address.map(() => ({ address: "127.0.0.1", family: 4 })) : "127.0.0.1", 4));

vi.mock("node:http", async (importOriginal) => {
  const http = await importOriginal<typeof import("node:http") & { default: typeof import("node:http") }>();
  const request = (url: URL, options: Record<string, unknown>, callback: (response: IncomingMessage) => void) =>
    http.request(url, { ...options, port: internet.ports.http, lookup: onThisMachine(options.lookup as LookupFunction) }, callback);
  return { ...http, request, default: { ...http.default, request } };
});
vi.mock("node:https", async (importOriginal) => {
  const https = await importOriginal<typeof import("node:https") & { default: typeof import("node:https") }>();
  // TLS still checks the certificate against the link's own name: the cert above is only trusted here.
  const request = (url: URL, options: Record<string, unknown>, callback: (response: IncomingMessage) => void) =>
    https.request(url, { ...options, port: internet.ports.https, rejectUnauthorized: false, lookup: onThisMachine(options.lookup as LookupFunction) }, callback);
  return { ...https, request, default: { ...https.default, request } };
});

// Every connection's lookup answers from here: public addresses only, so the network checks pass.
const names = new Map<string, string[]>();
function answer(host: string, options: { all?: boolean }, callback: (error: Error | null, address?: unknown, family?: number) => void) {
  const found = names.get(host)?.map((address) => ({ address, family: isIP(address) }));
  if (!found) return callback(Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: "ENOTFOUND" }));
  if (options.all) callback(null, found);
  else callback(null, found[0]!.address, found[0]!.family);
}

// The fakes: each host's pages by method+path, a status and a JSON body.
type Page = { status?: number; body?: unknown; type?: string };
let pages: Record<string, Page> = {};
const serve = (req: IncomingMessage, res: ServerResponse) => {
  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", () => {
    const host = String(req.headers.host ?? "").replace(/:\d+$/, "");
    internet.requests.push({ method: req.method, url: `${host}${req.url}`, headers: { ...req.headers }, body });
    const page = pages[`${host}${req.url?.split("?")[0]}`] ?? pages[`${host}*`] ?? { status: 404, body: { error: "not found" } };
    res.writeHead(page.status ?? 200, { "Content-Type": page.type ?? "application/json" }).end(typeof page.body === "string" ? page.body : JSON.stringify(page.body ?? {}));
  });
};
const plain = createServer(serve);
const secure = createSecureServer({ key: internet.KEY, cert: internet.CERT }, serve);
const listen = (server: Server) => new Promise<number>((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)));

beforeAll(async () => {
  internet.ports.http = await listen(plain);
  internet.ports.https = await listen(secure);
});
afterAll(() => {
  for (const server of [plain, secure]) {
    server.closeAllConnections();
    server.close();
  }
});
beforeEach(() => {
  // The search services' own names resolve to public test addresses; the connection itself lands here.
  names.set("api.tavily.com", ["203.0.113.10"]);
  names.set("api.search.brave.com", ["203.0.113.11"]);
  names.set("search.example.com", ["203.0.113.12"]);
  names.set("ollama.com", ["203.0.113.13"]);
  vi.spyOn(dns, "lookup").mockImplementation(answer as unknown as typeof dns.lookup);
  pages = {};
  internet.requests.length = 0;
});
afterEach(() => {
  vi.restoreAllMocks();
  names.clear();
});

const env = {} as Env;
const tavily: SearchBackend = { kind: "tavily", key: "tvly-test-key", url: null };
const brave: SearchBackend = { kind: "brave", key: "brave-test-key", url: null };
const searxng: SearchBackend = { kind: "searxng", key: null, url: "http://search.example.com" };
const signal = () => AbortSignal.timeout(5000);

describe("Tavily", () => {
  it("searches with a bearer POST and reads its results", async () => {
    pages["api.tavily.com/search"] = { body: { results: [{ title: "Copper prices", url: "https://news.example.com/copper", content: "Copper is up…", published_date: "2026-12-01" }] } };
    const out = await searchWeb(env, tavily, "copper prices", 5, signal());
    expect(out.hits).toEqual([{ title: "Copper prices", url: "https://news.example.com/copper", snippet: "Copper is up…", published: "2026-12-01" }]);
    expect(out.cost).toBeCloseTo(0.008);
    expect(out.engine).toBe("Tavily");
    const sent = internet.requests.find((r) => r.url?.startsWith("api.tavily.com"));
    expect(sent?.method).toBe("POST");
    expect(sent?.headers.authorization).toBe("Bearer tvly-test-key");
    expect(JSON.parse(sent?.body ?? "{}")).toMatchObject({ query: "copper prices", max_results: 5 });
  });

  it("a key it refuses is the key problem, its limit the limit problem", async () => {
    pages["api.tavily.com/search"] = { status: 401, body: { error: "bad key" } };
    await expect(searchWeb(env, tavily, "x", 5, signal())).rejects.toMatchObject({ kind: "key" });
    pages["api.tavily.com/search"] = { status: 432, body: { error: "over" } };
    await expect(searchWeb(env, tavily, "x", 5, signal())).rejects.toMatchObject({ kind: "over_limit" });
    pages["api.tavily.com/search"] = { status: 429, body: {} };
    await expect(searchWeb(env, tavily, "x", 5, signal())).rejects.toMatchObject({ kind: "busy" });
  });
});

describe("Brave", () => {
  it("searches with the subscription token in a GET, never a bearer", async () => {
    pages["api.search.brave.com/res/v1/web/search"] = { body: { web: { results: [{ title: "Pipe wrenches", url: "https://shop.example.com/wrench", description: "Heavy duty…", page_age: "2026-11-20" }] } } };
    const out = await searchWeb(env, brave, "pipe wrenches", 3, signal());
    expect(out.hits[0]).toMatchObject({ title: "Pipe wrenches", url: "https://shop.example.com/wrench", snippet: "Heavy duty…" });
    expect(out.cost).toBeCloseTo(0.005);
    const sent = internet.requests.find((r) => r.url?.startsWith("api.search.brave.com"));
    expect(sent?.method).toBe("GET");
    expect(sent?.headers["x-subscription-token"]).toBe("brave-test-key");
    expect(sent?.headers.authorization).toBeUndefined();
    expect(sent?.url).toContain("q=pipe+wrenches");
    expect(sent?.url).toContain("count=3");
  });
});

describe("SearXNG", () => {
  it("asks with format=json and reads results, at no cost", async () => {
    pages["search.example.com/search"] = { body: { results: [{ title: "Weather", url: "https://w.example.com/", content: "Rain…" }] } };
    const out = await searchWeb(env, searxng, "weather", 5, signal());
    expect(out.hits[0]).toMatchObject({ title: "Weather", url: "https://w.example.com/" });
    expect(out.cost).toBe(0);
    const sent = internet.requests.find((r) => r.url?.startsWith("search.example.com"));
    expect(sent?.url).toContain("format=json");
    // No key of its own, ever.
    expect(sent?.headers.authorization).toBeUndefined();
  });

  it("a private server is never asked unless whoever runs Crewtavo allows it exactly", async () => {
    // searxng.internal resolves to a private address, as a server on the office network would.
    names.set("searxng.internal", ["192.168.1.9"]);
    const inside: SearchBackend = { kind: "searxng", key: null, url: "http://searxng.internal:8888" };
    pages["searxng.internal/search"] = { body: { results: [{ title: "T", url: "https://x.example.com/", content: "C" }] } };
    await expect(searchWeb(env, inside, "x", 5, signal())).rejects.toMatchObject({ kind: "private" });
    await expect(searchWeb({ CREWTAVO_SEARXNG_PRIVATE_HOSTS: "other.internal" } as Env, inside, "x", 5, signal())).rejects.toMatchObject({ kind: "private" });
    expect(internet.requests.length).toBe(0);
    // Allowed exactly it IS asked — on the plain fetch the allow-list uses, as Ollama's own does.
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (input: unknown) => {
      asked.push(String(input));
      return new Response(JSON.stringify({ results: [{ title: "T", url: "https://x.example.com/", content: "C" }] }), { status: 200 });
    });
    try {
      const out = await searchWeb({ CREWTAVO_SEARXNG_PRIVATE_HOSTS: "searxng.internal" } as Env, inside, "x", 5, signal());
      expect(out.hits[0]?.title).toBe("T");
      expect(asked[0]).toContain("searxng.internal");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("JSON off answers in words that say so", async () => {
    pages["search.example.com/search"] = { status: 403, type: "text/html", body: "<html>forbidden</html>" };
    const checked = await checkSearxng(env, "http://search.example.com");
    expect("problem" in checked && checked.problem).toMatch(/json/i);
  });

  it("its bot limiter is the busy problem", async () => {
    pages["search.example.com/search"] = { status: 429, type: "text/html", body: "too many" };
    await expect(searchWeb(env, searxng, "x", 5, signal())).rejects.toMatchObject({ kind: "busy" });
  });
});

describe("Ollama's own", () => {
  it("searches on the business's key", async () => {
    pages["ollama.com/api/web_search"] = { body: { results: [{ title: "T", url: "https://x.example.com/", content: "C" }] } };
    const hits = await ollamaWebSearch(env, "ollama-key", "test", 3, signal());
    expect(hits[0]).toMatchObject({ title: "T", url: "https://x.example.com/", snippet: "C" });
    const sent = internet.requests.find((r) => r.url?.includes("web_search"));
    expect(sent?.headers.authorization).toBe("Bearer ollama-key");
    expect(JSON.parse(sent?.body ?? "{}")).toMatchObject({ query: "test", max_results: 3 });
  });

  it("reads a page on the business's key", async () => {
    pages["ollama.com/api/web_fetch"] = { body: { title: "A page", content: "The page's words." } };
    const page = await ollamaWebFetch(env, "ollama-key", "https://x.example.com/a", signal());
    expect(page).toEqual({ title: "A page", text: "The page's words." });
    const sent = internet.requests.find((r) => r.url?.includes("web_fetch"));
    expect(JSON.parse(sent?.body ?? "{}")).toEqual({ url: "https://x.example.com/a" });
  });
});
