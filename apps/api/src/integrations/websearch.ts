/**
 * Crewtavo's own web search (Phase 2), for the services with no search of their own: Tavily or
 * Brave on the business's own key, or a SearXNG server the business runs — never a keyless free
 * endpoint, which every business on a server would share (the handoff). Ollama's cloud has a
 * search of its own on the business's Ollama key, and is here beside them.
 *
 * Each search costs the business a little (Tavily about $0.008, Brave $0.005, its own server
 * nothing), so what was spent comes back with the hits and is counted in the person's AI budget.
 */
import { serviceUrl, type Env } from "../env";
import { privateHost, publicGet, publicPost, readLimited, PrivateAddressError } from "../lib/publicHttp";
import type { Db } from "../lib/supabase";
import { loadSecret } from "./tokens";

export interface WebHit {
  title: string;
  url: string;
  snippet: string;
  published?: string | null;
}

export interface SearchBackend {
  kind: "tavily" | "brave" | "searxng";
  /** Tavily's or Brave's key; SearXNG has none of its own. */
  key: string | null;
  /** SearXNG: the server the business runs. */
  url: string | null;
}

export type SearchProblem = "none" | "key" | "unreachable" | "busy" | "over_limit" | "private" | "error";

export class WebSearchProblem extends Error {
  constructor(readonly kind: SearchProblem, readonly detail?: string) {
    super(detail ?? kind);
    this.name = "WebSearchProblem";
  }
}

/** A search's JSON is small: a handful of results, each a few lines. */
const MOST_BYTES = 1024 * 1024;
const AGENT = "Crewtavo-Assistant/1.0 (+https://crewtavo.com)";

/** What one search costs the business, in dollars: Tavily's pay-as-you-go credit, Brave's thousandths, a server's own nothing. */
export const SEARCH_COSTS = { tavily: 0.008, brave: 0.005, searxng: 0 } as const;

/** The private servers whoever runs Crewtavo lets a SearXNG be, exact names and addresses as with Ollama. */
const allowedHere = (env: Env, url: URL) => (env.CREWTAVO_SEARXNG_PRIVATE_HOSTS ?? "").split(/[\s,]+/).map((h) => h.trim().toLowerCase()).filter(Boolean).includes(url.hostname.replace(/^\[|\]$/g, "").toLowerCase());

async function getJson(url: URL, headers: Record<string, string>, signal: AbortSignal): Promise<unknown> {
  const response = await publicGet(url, { Accept: "application/json", "User-Agent": AGENT, ...headers }, signal);
  const status = response.statusCode ?? 0;
  const text = await readLimited(response, MOST_BYTES);
  if (status === 401 || status === 403) throw new WebSearchProblem("key", text.slice(0, 200));
  if (status === 429) throw new WebSearchProblem("busy", text.slice(0, 200));
  if (status === 432 || status === 433) throw new WebSearchProblem("over_limit", text.slice(0, 200));
  if (status < 200 || status >= 300) throw new WebSearchProblem("unreachable", `The search answered ${status}.`);
  try {
    return JSON.parse(text);
  } catch {
    throw new WebSearchProblem("error", "The search's answer wasn't readable.");
  }
}

async function postJson(url: URL, headers: Record<string, string>, body: unknown, signal: AbortSignal): Promise<unknown> {
  const bytes = new TextEncoder().encode(JSON.stringify(body));
  const response = await publicPost(url, { Accept: "application/json", "Content-Type": "application/json", "User-Agent": AGENT, ...headers }, bytes, signal);
  const status = response.statusCode ?? 0;
  const text = await readLimited(response, MOST_BYTES);
  if (status === 401 || status === 403) throw new WebSearchProblem("key", text.slice(0, 200));
  if (status === 429) throw new WebSearchProblem("busy", text.slice(0, 200));
  if (status === 432 || status === 433) throw new WebSearchProblem("over_limit", text.slice(0, 200));
  if (status < 200 || status >= 300) throw new WebSearchProblem("unreachable", `The search answered ${status}.`);
  try {
    return JSON.parse(text);
  } catch {
    throw new WebSearchProblem("error", "The search's answer wasn't readable.");
  }
}

/** The addresses these answers come from, for tests (the Lookalyke fakes) and for a deployment that proxies them. */
const HOSTS = {
  tavily: "https://api.tavily.com/search",
  brave: "https://api.search.brave.com/res/v1/web/search",
  ollama: "https://ollama.com/api/web_search",
  ollama_fetch: "https://ollama.com/api/web_fetch",
};

const hitOf = (row: unknown, snippetKeys: string[]): WebHit | null => {
  const r = row as { title?: unknown; url?: unknown; published_date?: unknown; page_age?: unknown };
  const url = typeof r?.url === "string" ? r.url : null;
  if (!url || !/^https?:\/\//.test(url)) return null;
  const snippet = snippetKeys.map((k) => (r as Record<string, unknown>)[k]).find((v) => typeof v === "string" && v);
  return {
    title: typeof r.title === "string" && r.title.trim() ? r.title.trim().slice(0, 200) : url,
    url,
    snippet: typeof snippet === "string" ? snippet.trim().slice(0, 500) : "",
    published: typeof r.published_date === "string" ? r.published_date : typeof r.page_age === "string" ? r.page_age : null,
  };
};

/**
 * One search with the business's backend: the hits, what it cost the business, and the engine that
 * answered. `count` is at most 10; fewer where the backend answers fewer.
 */
export async function searchWeb(env: Env, backend: SearchBackend, query: string, count: number, signal: AbortSignal): Promise<{ hits: WebHit[]; cost: number; engine: string }> {
  const most = Math.min(Math.max(count, 1), 10);
  if (backend.kind === "tavily") {
    const json = (await postJson(new URL(serviceUrl(env, "tavily", HOSTS.tavily)), { Authorization: `Bearer ${backend.key}` }, { query, max_results: most, include_answer: false }, signal)) as { results?: unknown };
    const hits = (Array.isArray(json.results) ? json.results : []).flatMap((r) => {
      const hit = hitOf(r, ["content"]);
      return hit ? [hit] : [];
    });
    return { hits, cost: SEARCH_COSTS.tavily, engine: "Tavily" };
  }
  if (backend.kind === "brave") {
    const url = new URL(serviceUrl(env, "brave", HOSTS.brave));
    url.searchParams.set("q", query);
    url.searchParams.set("count", String(most));
    const json = (await getJson(url, { "X-Subscription-Token": backend.key ?? "" }, signal)) as { web?: { results?: unknown } };
    const hits = (Array.isArray(json.web?.results) ? json.web.results : []).flatMap((r) => {
      const hit = hitOf(r, ["description"]);
      return hit ? [hit] : [];
    });
    return { hits, cost: SEARCH_COSTS.brave, engine: "Brave" };
  }
  // SearXNG, on the server the business runs: json among its formats (searxng's settings).
  const base = backend.url!;
  const url = new URL(`${base.replace(/\/+$/, "")}/search`);
  url.searchParams.set("q", query);
  url.searchParams.set("format", "json");
  const json = (await searxngAsk(env, url, signal)) as { results?: unknown };
  const hits = (Array.isArray(json.results) ? json.results : []).flatMap((r) => {
    const hit = hitOf(r, ["content"]);
    return hit ? [hit] : [];
  }).slice(0, most);
  return { hits, cost: SEARCH_COSTS.searxng, engine: "SearXNG" };
}

/** SearXNG answers its own server, which may be on the business's private network when whoever runs Crewtavo allows it. */
async function searxngAsk(env: Env, url: URL, signal: AbortSignal): Promise<unknown> {
  if (allowedHere(env, url)) {
    const response = await fetch(url, { headers: { Accept: "application/json", "User-Agent": AGENT }, redirect: "error", signal });
    const text = await response.text();
    if (response.status === 429) throw new WebSearchProblem("busy");
    if (response.status === 403) throw new WebSearchProblem("error", "The server's JSON answers are off. In its settings.yml, add json to search.formats.");
    if (response.status < 200 || response.status >= 300) throw new WebSearchProblem("unreachable", `The search answered ${response.status}.`);
    try {
      return JSON.parse(text);
    } catch {
      throw new WebSearchProblem("error", "The server's answer wasn't readable. Is json in its search.formats?");
    }
  }
  if (privateHost(url)) throw new WebSearchProblem("private");
  return getJson(url, {}, signal).catch((error) => {
    if (error instanceof WebSearchProblem && error.kind === "error") throw new WebSearchProblem("error", "The server's answer wasn't readable. Is json in its search.formats?");
    throw error;
  });
}

/**
 * The search backend the business connected (Apps), if any: Tavily or Brave with its key, or the
 * address of its SearXNG. None of them, and services without a search of their own just don't
 * search — a typed link can still be read.
 */
export async function searchBackendFor(env: Env, admin: Db, companyId: string): Promise<SearchBackend | null> {
  const { data } = await admin.from("integrations").select("provider, status, settings").eq("company_id", companyId).in("provider", ["tavily", "brave", "searxng"]);
  const rows = (data ?? []).filter((r) => r.status === "connected");
  for (const kind of ["tavily", "brave"] as const) {
    const row = rows.find((r) => r.provider === kind);
    if (!row) continue;
    const secret = await loadSecret(env, admin, companyId, kind).catch(() => null);
    if (secret?.api_key) return { kind, key: secret.api_key, url: null };
  }
  const searxng = rows.find((r) => r.provider === "searxng");
  const url = (searxng?.settings as { url?: unknown } | null)?.url;
  if (searxng && typeof url === "string" && url) return { kind: "searxng", key: null, url };
  return null;
}

/** Ollama's own web search, for a chat on its cloud: the business's Ollama key, no extra cost written down. */
export async function ollamaWebSearch(env: Env, apiKey: string | null, query: string, count: number, signal: AbortSignal): Promise<WebHit[]> {
  const headers: Record<string, string> = {};
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const json = (await postJson(new URL(serviceUrl(env, "ollama_web_search", HOSTS.ollama)), headers, { query, max_results: Math.min(Math.max(count, 1), 10) }, signal)) as { results?: unknown };
  return (Array.isArray(json.results) ? json.results : []).flatMap((r) => {
    const hit = hitOf(r, ["content"]);
    return hit ? [hit] : [];
  });
}

/** Ollama's own page read, for a chat on its cloud. */
export async function ollamaWebFetch(env: Env, apiKey: string | null, link: string, signal: AbortSignal): Promise<{ title: string | null; text: string }> {
  const headers: Record<string, string> = {};
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const json = (await postJson(new URL(serviceUrl(env, "ollama_web_fetch", HOSTS.ollama_fetch)), headers, { url: link }, signal)) as { title?: unknown; content?: unknown };
  if (typeof json.content !== "string" || !json.content.trim()) throw new WebSearchProblem("error", "Ollama couldn't read that page.");
  return { title: typeof json.title === "string" && json.title.trim() ? json.title.trim().slice(0, 200) : null, text: json.content.slice(0, 20_000) };
}

/** A key checked the cheap way before it's saved: a wrong one says so now, as the other apps' keys do. */
export async function checkSearchKey(env: Env, kind: "tavily" | "brave", key: string): Promise<string | null> {
  try {
    if (kind === "tavily") await postJson(new URL(serviceUrl(env, "tavily", HOSTS.tavily)), { Authorization: `Bearer ${key}` }, { query: "crewtavo", max_results: 1 }, AbortSignal.timeout(15_000));
    else {
      const url = new URL(serviceUrl(env, "brave", HOSTS.brave));
      url.searchParams.set("q", "crewtavo");
      url.searchParams.set("count", "1");
      await getJson(url, { "X-Subscription-Token": key }, AbortSignal.timeout(15_000));
    }
    return null;
  } catch (error) {
    if (error instanceof WebSearchProblem) {
      if (error.kind === "key") return kind === "tavily" ? "Tavily didn't take that key. Copy the whole key from your Tavily account." : "Brave didn't take that key. Copy the whole key from your Brave Search account.";
      return "The search couldn't be reached just now. Try again in a minute.";
    }
    return "The search couldn't be reached just now. Try again in a minute.";
  }
}

/** A SearXNG server checked before its address is saved: answered JSON for one small search. */
export async function checkSearxng(env: Env, address: string): Promise<{ url: string } | { problem: string }> {
  let url: URL;
  try {
    url = new URL(address.trim());
  } catch {
    return { problem: "That doesn't look like an address. It should be like https://search.example.com." };
  }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash) return { problem: "That doesn't look like an address. It should be like https://search.example.com." };
  const base = `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
  try {
    const ask = new URL(`${base}/search`);
    ask.searchParams.set("q", "crewtavo");
    ask.searchParams.set("format", "json");
    await searxngAsk(env, ask, AbortSignal.timeout(15_000));
    return { url: base };
  } catch (error) {
    if (error instanceof WebSearchProblem) {
      if (error.kind === "private") return { problem: "That address is on a private network. Whoever runs this Crewtavo can allow it in CREWTAVO_SEARXNG_PRIVATE_HOSTS." };
      if (error.kind === "busy") return { problem: "The server's bot protection answered instead. Turn its limiter off for a private search server." };
      return { problem: error.detail?.includes("json") ? error.detail : "That server didn't answer as SearXNG. Check the address, and that json is in its search.formats." };
    }
    return { problem: "That server couldn't be reached. Check the address." };
  }
}
