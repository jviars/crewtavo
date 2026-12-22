/**
 * The web tools' own rules (assistant-tools/web.ts): the reader opens only links the person typed
 * or a search returned — never one the model made up — the searches' costs are written down, and
 * once web content is in an answer what it would change waits for an OK (decision 7).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { hitsForModel, linkKey, typedLinks, webTools, type ChatWeb } from "../src/assistant-tools/web";
import type { ToolContext } from "../src/assistant-tools/tool";

const state = vi.hoisted(() => ({
  searches: [] as Array<{ query: string; count: number }>,
  reads: [] as string[],
  recorded: [] as Array<{ cost: number }>,
  hits: [
    { title: "Copper prices today", url: "https://news.example.com/copper", snippet: "Copper is up 4%…" },
    { title: "LME copper", url: "https://lme.example.com/copper", snippet: "Per tonne…" },
  ] as Array<{ title: string; url: string; snippet: string }>,
  page: { url: "https://news.example.com/copper", title: "Copper prices today", text: "Copper is up 4% this week.", cut: false },
  searchError: null as Error | null,
}));

vi.mock("../src/integrations/websearch", async (original) => {
  const real = (await original()) as Record<string, unknown>;
  return {
    ...real,
    searchWeb: async (_env: unknown, _backend: unknown, query: string, count: number) => {
      if (state.searchError) throw state.searchError;
      state.searches.push({ query, count });
      return { hits: state.hits, cost: 0.008, engine: "Tavily" };
    },
    ollamaWebSearch: async () => state.hits,
    ollamaWebFetch: async () => ({ title: state.page.title, text: state.page.text }),
  };
});
vi.mock("../src/services/webReader", async (original) => {
  const real = (await original()) as Record<string, unknown>;
  return {
    ...real,
    readWebPage: async (url: string) => {
      state.reads.push(url);
      return state.page;
    },
  };
});
vi.mock("../src/services/aiSpend", async (original) => {
  const real = (await original()) as Record<string, unknown>;
  return {
    ...real,
    recordAiUse: async (_admin: unknown, _who: unknown, _model: string, _tokens: unknown, cost?: number) => {
      state.recorded.push({ cost: cost ?? -1 });
    },
  };
});
vi.mock("../src/lib/supabase", async (original) => {
  const real = (await original()) as Record<string, unknown>;
  return { ...real, adminClient: () => ({}) };
});

const backend = { kind: "tavily" as const, key: "tvly-key", url: null };

function webOf(over: Partial<ChatWeb> = {}): ChatWeb {
  return { urls: new Set(), read: false, backend, ollamaKey: null, model: "claude-sonnet-5-5", ...over };
}

function ctxOf(chatWeb?: ChatWeb): ToolContext {
  return {
    env: {} as never,
    db: {} as never,
    companyId: "co1",
    userId: "u1",
    role: "owner",
    permissions: [],
    assistants: { enabled: true, read_only: false },
    ...(chatWeb ? { chatWeb } : {}),
  } as unknown as ToolContext;
}

beforeEach(() => {
  state.searches.length = 0;
  state.reads.length = 0;
  state.recorded.length = 0;
  state.searchError = null;
});

describe("search_web", () => {
  it("searches, numbers the hits for the model, and joins their links to the ones the reader opens", async () => {
    const web = webOf();
    const out = (await webTools.search_web.run(ctxOf(web), { query: "copper prices", count: 5 })) as { results: Array<{ n: number; url: string }> };
    expect(state.searches).toEqual([{ query: "copper prices", count: 5 }]);
    expect(out.results.map((r) => r.n)).toEqual([1, 2]);
    expect(out.results[0]!.url).toBe("https://news.example.com/copper");
    expect(web.urls.has(linkKey("https://news.example.com/copper"))).toBe(true);
    expect(web.urls.has(linkKey("https://lme.example.com/copper"))).toBe(true);
  });

  it("writes down what the search cost, on the chat's model", async () => {
    await webTools.search_web.run(ctxOf(webOf()), { query: "x" });
    expect(state.recorded).toEqual([{ cost: 0.008 }]);
  });

  it("marks the web as read: what changes after it waits for an OK", async () => {
    const web = webOf();
    expect(web.read).toBe(false);
    await webTools.search_web.run(ctxOf(web), { query: "x" });
    expect(web.read).toBe(true);
  });

  it("with no backend connected, says an owner can connect one", async () => {
    await expect(webTools.search_web.run(ctxOf(webOf({ backend: null })), { query: "x" })).rejects.toThrow(/no web search connected/i);
  });

  it("a search the service can't take says what happened, never the keys", async () => {
    const { WebSearchProblem } = await import("../src/integrations/websearch");
    state.searchError = new WebSearchProblem("key", "bad key tvly-secret-detail");
    await expect(webTools.search_web.run(ctxOf(webOf()), { query: "x" })).rejects.toThrow(/isn't being taken/i);
    state.searchError = new WebSearchProblem("over_limit");
    await expect(webTools.search_web.run(ctxOf(webOf()), { query: "x" })).rejects.toThrow(/at its plan's limit/i);
  });

  it("on Ollama's cloud the search is Ollama's own, never the business's backend's cost", async () => {
    const web = webOf({ ollamaKey: "ollama-key" });
    await webTools.search_web.run(ctxOf(web), { query: "x" });
    // Ollama's search is on the Ollama key already counted for the answer: nothing extra is written.
    expect(state.recorded).toEqual([]);
  });
});

describe("read_web_page", () => {
  it("opens a link the person typed", async () => {
    const web = webOf({ urls: new Set([linkKey("https://news.example.com/copper")]) });
    const out = (await webTools.read_web_page.run(ctxOf(web), { url: "https://news.example.com/copper" })) as { title: string };
    expect(out.title).toBe("Copper prices today");
    expect(state.reads).toEqual(["https://news.example.com/copper"]);
    expect(web.read).toBe(true);
  });

  it("opens a link a search returned", async () => {
    const web = webOf();
    await webTools.search_web.run(ctxOf(web), { query: "copper" });
    const out = (await webTools.read_web_page.run(ctxOf(web), { url: "https://lme.example.com/copper" })) as { text: string };
    expect(out.text).toContain("Copper is up");
  });

  it("never opens one the model made up", async () => {
    const web = webOf();
    await expect(webTools.read_web_page.run(ctxOf(web), { url: "https://invented.example.com/fake" })).rejects.toThrow(/didn't come from the person or a search result/);
    expect(state.reads).toEqual([]);
  });

  it("a hash or trailing slash doesn't change which link it is", async () => {
    const web = webOf({ urls: new Set([linkKey("https://news.example.com/copper")]) });
    await webTools.read_web_page.run(ctxOf(web), { url: "https://news.example.com/copper#prices" });
    expect(state.reads.length).toBe(1);
  });

  it("with no web in the chat at all, it isn't there to use", async () => {
    await expect(webTools.read_web_page.run(ctxOf(), { url: "https://news.example.com/copper" })).rejects.toThrow(/isn't on in this chat/);
  });
});

describe("typedLinks", () => {
  it("finds the links in a question, punctuation off", () => {
    expect(typedLinks("Look at https://news.example.com/a, and https://x.example.com/b).")).toEqual(["https://news.example.com/a", "https://x.example.com/b"]);
    expect(typedLinks("no links here")).toEqual([]);
  });

  it("takes a site said without its https, and not an email's, a file's or a sentence run together", () => {
    expect(typedLinks("grab the logo off greenlawn.com, or www.greenlawn.com/about.")).toEqual(["https://greenlawn.com", "https://www.greenlawn.com/about"]);
    expect(typedLinks("email pat@greenlawn.com the logo.png and price-list.xlsx, about 3.5 in")).toEqual([]);
    expect(typedLinks("https://x.example.com/a.b.com/c")).toEqual(["https://x.example.com/a.b.com/c"]);
  });

  it("takes a site the ways people type one, whole, and nothing that's inside another link", () => {
    expect(typedLinks("la página es césped.com")).toEqual(["https://césped.com"]);
    expect(typedLinks("Https://greenlawn.com")).toEqual(["Https://greenlawn.com"]);
    expect(typedLinks("Website:greenlawn.com, logo.eps")).toEqual(["https://greenlawn.com"]);
    expect(typedLinks("https://a.example/?u=other.com and https://me:pw@b.example/x")).toEqual(["https://a.example/?u=other.com", "https://me:pw@b.example/x"]);
  });
});

describe("hitsForModel", () => {
  it("nothing back says to try other words", () => {
    expect((hitsForModel([]) as { note: string }).note).toMatch(/other words/);
  });
});
