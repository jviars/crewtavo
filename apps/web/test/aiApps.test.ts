/**
 * Claude and ChatGPT under Apps are what powers Crewtavo's own AI (a key, or for ChatGPT a person's
 * own plan). Using Crewtavo from inside either chat app is the connector, which is added and
 * managed in Settings → AI assistants and nowhere else: the app pages only point there.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { companyFeatures } from "../src/lib/api";
import { APP_INFO, type AppRow } from "../src/features/apps/catalog";
import { ChatGptPlanCard, planKey, type PlanData } from "../src/features/apps/ChatGptPlan";
import { errorMessage, looksTechnical } from "../src/lib/errors";
import { isInstalled } from "../src/features/apps/installed";
import { installSpanish, parts } from "@crewtavo/core/i18n/es";
import { translateError } from "@crewtavo/core/i18n/patterns";

const session = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("../src/lib/session", () => ({
  useSession: () => session.current,
  hasRole: (s: { role: string }, ...roles: string[]) => s.role === "owner" || roles.includes(s.role),
  can: (s: { role: string; permissions: string[] }, p: string) => s.role === "owner" || s.permissions.includes(p),
}));

const source = (path: string) => readFileSync(fileURLToPath(new URL(`../src/${path}`, import.meta.url)), "utf8");
const app = (more: Partial<AppRow>) => ({ id: "chatgpt", auth: "api_key", status: "disconnected", ...more }) as AppRow;

describe("the Claude and ChatGPT apps", () => {
  it.each(["anthropic", "chatgpt"])("%s is about Crewtavo's own AI, and points to Settings for the connector", (id) => {
    const info = APP_INFO[id]!;
    expect(info.about).toContain("add the connector in Settings → AI assistants");
    expect(info.connectsWith).not.toMatch(/connector/i);
    // What goes to the AI service and what doesn't, as the other AI app (fal.ai) says it.
    expect(info.access[0]).toMatch(/^Send (Anthropic|OpenAI) what an ask is about/);
    // The Assistant chat does look things up and change things, with this key: said, with whose access.
    expect(info.access.some((line) => line.startsWith("In the Assistant chat") && line.includes("the records that person's role can see") && line.includes("only as that person"))).toBe(true);
    expect(info.access.join(" ")).not.toContain("it can't look things up in Crewtavo");
    expect(info.about).toContain("the Assistant, Crewtavo's own AI chat");
    // Nothing left that says it reads clients or changes the price list: that was the connector.
    expect(JSON.stringify(info)).not.toMatch(/Search clients|once you allow it|full access/);
  });

  it("OpenRouter says where what the Assistant looks up goes, and that it's the Assistant's alone", () => {
    const info = APP_INFO.openrouter!;
    expect(info.access[0]).toMatch(/^Send OpenRouter, and through it the maker of the model picked/);
    expect(info.about).toContain("It powers the Assistant chat only");
    expect(info.open).toBe("/assistant");
  });

  it("Vercel AI Gateway says where what the Assistant looks up goes, and what each choice may bill", () => {
    const info = APP_INFO.vercel_gateway!;
    expect(info.access[0]).toMatch(/^Send Vercel, and through it whoever runs the model picked/);
    expect(info.about).toContain("Token Pass models only, which never touches your credits");
    expect(info.about).toContain("use only companies that don't train their AI on it");
    // Its models search the web only through a search app, and those apps' pages say so. They're listed only with the Tavo
    // beta on, so Vercel's own page names them only then (vercelGatewayPanel.test.ts).
    expect(info.about).not.toContain("SearXNG");
    for (const search of ["tavily", "brave", "searxng"]) expect(APP_INFO[search]!.about).toContain("a model on Vercel AI Gateway or on your own computer");
    expect(info.about).toContain("It powers the Assistant chat only");
    expect(info.open).toBe("/assistant");
  });

  it("a Token Pass limit is shown as it's said, not taken for developers' words about a token", () => {
    expect(looksTechnical("Your Vercel Token Pass has reached its limit for these five hours. Try again later, or pick another model.")).toBe(false);
    expect(looksTechnical("Tu Token Pass de Vercel se agotó hasta su próximo mes de facturación.")).toBe(false);
    expect(looksTechnical("invalid token")).toBe(true);
    // Nothing the chat or the app's page says of Vercel is hidden, in either language. (Long ones are the app page's own text, never an error.)
    const lines = Object.values(parts).flatMap((part) => Object.entries(part as Record<string, unknown>)).filter((line): line is [string, string] => typeof line[1] === "string" && /Token Pass|AI Gateway|Vercel/.test(line[0]) && line[0].length <= 300);
    expect(lines.length).toBeGreaterThan(30);
    expect(lines.flat().filter(looksTechnical)).toEqual([]);
    // The ones with a model's name in them (services/assistantChat.ts).
    installSpanish();
    for (const line of [
      "Vercel Token Pass doesn't cover GLM 5.3. Pick another model.",
      "Vercel turned this ask down for GLM 5.3. Pick another model.",
      "GLM 5.3 needs AI Gateway credit you've bought, not Vercel's free credit. Add credit in your Vercel dashboard, or pick another model.",
      "GLM 5.3 couldn't take this ask through Vercel AI Gateway. Pick another model.",
      "GLM 5.3 isn't answering through Vercel AI Gateway right now. Try again, or pick another model.",
    ]) {
      const spanish = translateError("es", line);
      expect(spanish).not.toBe(line);
      expect([line, spanish].filter(looksTechnical)).toEqual([]);
    }
  });

  it("a model called Nano isn't taken for a developer's NaN", () => {
    const line = "GPT 5.4 Nano isn't answering through Vercel AI Gateway right now. Try again, or pick another model.";
    expect(errorMessage(new Error(line))).toBe(line);
    expect([looksTechnical("The maintenance plan isn't there anymore."), looksTechnical("the total is NaN")]).toEqual([false, true]);
  });

  it("Ollama says where what the Assistant looks up goes, both ways it runs, and what it can't do", () => {
    const info = APP_INFO.ollama!;
    expect(info.access[0]).toMatch(/^Send Ollama's cloud, or the server whose address you give/);
    expect(info.access.join(" ")).toContain("one on a private network only when whoever runs Crewtavo allows it");
    expect(info.about).toContain("It powers the Assistant chat only");
    expect(info.about).toContain("don't count toward the monthly AI budgets");
    expect(info.about).toContain("none of them read PDFs here");
    expect(info.open).toBe("/assistant");
    // Its own setup (cloud or an address), not the one-key card the other AI apps use.
    expect(source("features/apps/AppDetailPage.tsx")).toContain("<OllamaPanel");
  });

  it("ChatGPT says both ways to pay, and whose asks a plan covers", () => {
    const info = APP_INFO.chatgpt!;
    expect(info.access).toContain("With an API key, OpenAI bills your API account directly for what's used");
    expect(info.access.some((line) => line.startsWith("With Continue with ChatGPT, your own ChatGPT plan pays for what you ask yourself"))).toBe(true);
    expect(info.about).toContain("ChatGPT Plus or Pro plan");
    expect(info.about).toContain("never anyone else's asks");
  });

  it("have no connector link on their pages: that's in Settings alone", () => {
    const page = source("features/apps/AppDetailPage.tsx");
    expect(page).not.toMatch(/ConnectorCard|mcp_url|mcpUrl|CONNECTOR_STEPS|Connector link copied/);
    expect(page).toContain('<div>{t("Using Crewtavo from inside {app}", { app: app.name })}</div>');
    expect(page).toContain('<T text="Add the connector in <link>Settings → AI assistants</link>." link={(s) => <Link to="/settings?tab=assistants" style={{ textDecoration: "underline" }}>{s}</Link>} />');
    const settings = source("features/settings/AssistantSettings.tsx");
    expect(settings).toContain("Connector link copied");
    expect(settings).toContain("CONNECTOR_STEPS.chatgpt");
  });
});

describe("whether ChatGPT is installed", () => {
  it("is so with the company's OpenAI key, or with the person's own plan connected, and not otherwise", () => {
    expect(isInstalled(app({}))).toBe(false);
    expect(isInstalled(app({ status: "connected" }))).toBe(true);
    expect(isInstalled(app({ my_plan: true }))).toBe(true);
    // Or at a company that lets its team connect theirs: there's something of ChatGPT's turned on to uninstall.
    expect(isInstalled(app({ team_plans: true }))).toBe(true);
    expect(isInstalled(app({ id: "anthropic", status: "connected" }))).toBe(true);
    expect(isInstalled(app({ id: "anthropic" }))).toBe(false);
  });

  it("isn't decided by an assistant someone connected in Settings anymore", () => {
    // A server from before this still calls ChatGPT a connector: nothing to install there.
    expect(isInstalled(app({ auth: "connector" }))).toBe(false);
    expect(source("features/apps/installed.ts")).not.toMatch(/assistantAppFor|useAssistantConnections/);
  });
});

describe("AI across the app", () => {
  const features = { ai: false, payments: false, email: false, sms: false, roofInsights: false };

  it("is on for a company with a key, and for a person whose own ChatGPT plan is connected", () => {
    expect(companyFeatures(features, {})).toMatchObject({ ai: false, chatgptPlan: false });
    expect(companyFeatures(features, { ai_connected: true })).toMatchObject({ ai: true, chatgptPlan: false });
    expect(companyFeatures(features, { ai_connected: true, chatgpt_plan: true })).toMatchObject({ ai: true, chatgptPlan: true });
  });
});

describe("words that name the AI", () => {
  const screens = ["kb/KnowledgeBasePage.tsx", "quotes/QuotePage.tsx", "quotes/DraftedCallout.tsx", "requests/RequestPage.tsx", "marketing/CampaignPage.tsx", "marketing/ShowcaseDialog.tsx", "marketing/GoogleReviews.tsx", "marketing/SocialComposer.tsx", "settings/QuoteSettings.tsx", "settings/JobCostSettings.tsx"];

  it("say AI, not Claude, on the screens that use Crewtavo's own AI: it may be OpenAI answering", () => {
    for (const screen of screens) {
      // Words people read: text between tags and quoted sentences, not code comments or the "claude" value drafts are saved with.
      const words = source(`features/${screen}`).split("\n").filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join("\n").replace(/Claude or OpenAI key/g, "");
      expect([screen, /\bClaude\b/.test(words)]).toEqual([screen, false]);
    }
    expect(source("features/settings/QuoteSettings.tsx")).toContain("Draft quotes with AI");
    expect(source("features/settings/JobCostSettings.tsx")).toContain("Read receipts and supplier invoices with AI");
  });

  it("say Using ChatGPT plan, with Manage usage, beside the AI buttons of someone whose plan is answering", () => {
    for (const screen of ["kb/KnowledgeBasePage.tsx", "quotes/QuotePage.tsx", "marketing/CampaignPage.tsx", "marketing/ShowcaseDialog.tsx", "marketing/GoogleReviews.tsx", "marketing/SocialComposer.tsx"]) {
      expect([screen, source(`features/${screen}`).includes("<UsingChatGptPlan />")]).toEqual([screen, true]);
    }
    const note = source("features/apps/UsingChatGptPlan.tsx");
    expect(note).toContain("if (!session.config.features.chatgptPlan) return null;");
    expect(note).toContain('href="https://chatgpt.com/settings/usage"');
    // A crew sees it under an answer from the guides, so it has its Spanish.
    expect((parts.team as Record<string, unknown>)["Using ChatGPT plan"]).toBe("Usando tu plan de ChatGPT");
    expect((parts.team as Record<string, unknown>)["Manage usage"]).toBe("Administrar uso");
  });

  it("keep OpenAI's own words on the plan's card, as it renders", () => {
    const plan = (more: Partial<PlanData["plan"]>): PlanData => ({
      allowed: true,
      team_plans: false,
      fallback: true,
      redirect_uri: "http://127.0.0.1:1455/auth/callback",
      usage_url: "https://chatgpt.com/settings/usage",
      plan: { status: "disconnected", email: null, model: null, models: [], model_locked: false, problem: null, notice_seen: true, registered: false, connected_at: null, ...more },
    });
    const card = (data: PlanData) => {
      session.current = {
        userId: "user-1",
        role: "owner",
        permissions: [],
        company: { id: "company-1", name: "Kilo Gardens", settings: {} },
        profile: { full_name: "Fran Field", email: "fran@kilo.test", phone: null, color: null },
        config: { singleCompany: true },
        refresh: async () => undefined,
      };
      const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false } } });
      client.setQueryData(planKey("user-1", "company-1"), data);
      return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(ChatGptPlanCard, { where: "settings" })));
    };

    // Offered, before connecting: the words OpenAI asks for, as they render.
    const offered = card(plan({}));
    for (const said of [
      "Use your ChatGPT plan",
      "Complete eligible AI requests in this app with usage included in your ChatGPT plan or credits balance.",
      "Continue with ChatGPT",
      "ChatGPT Plus and Pro plans can be used; an OpenAI API key is the other way.",
    ]) expect([said, offered.includes(said)]).toEqual([said, true]);

    // Connected: Using ChatGPT plan, with Manage usage beside it.
    const working = card(plan({ status: "connected", email: "fran@kilo.test", model: "gpt-5.2", models: [{ slug: "gpt-5.2", display_name: "GPT-5.2" }], connected_at: "2026-12-01T10:00:00Z" }));
    expect(working).toContain("<strong>Using ChatGPT plan</strong>");
    expect(working).toContain("Manage usage");
    expect(working).toContain('href="https://chatgpt.com/settings/usage"');

    // At the plan's limit: the warning says so, and Manage usage is the main action.
    const limited = card(plan({ status: "connected", email: "fran@kilo.test", model: "gpt-5.2", models: [], problem: "usage_limit" }));
    expect(limited).toContain("Usage limit reached");
    expect(limited).toContain("Review your plan or this app&#x27;s limit in ChatGPT settings.");
    const actions = limited.slice(limited.indexOf("Usage limit reached"));
    expect(actions.indexOf("Manage usage")).toBeLessThan(actions.indexOf("Try again"));
    expect(actions).toContain("btn btn-primary btn-sm");

    // The welcome dialog and the sign-in steps only render mid-sign-in, which a static render can't
    // reach; their words are the t() keys in the same file, kept honest by the catalog's unused-key check.
    const catalog = parts.assistants as Record<string, unknown>;
    expect(catalog["You're using your ChatGPT plan"]).toBeTruthy();
    expect(catalog["Eligible usage in this app uses your ChatGPT plan. Manage usage in your ChatGPT settings."]).toBeTruthy();
    expect(catalog["Paste and connect"]).toBeTruthy();
    expect(typeof catalog["That tab then goes to an address that starts with <code>http://127.0.0.1:1455</code> and says the page can't be reached. That's expected: ChatGPT only sends you back to your own computer. Copy that whole address from the address bar."]).toBe("string");
  });
});
