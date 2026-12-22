/**
 * What AI costs a company, and how much each person may spend on it a month: in US dollars, worked
 * out from what Claude or OpenAI charge for each answer (the tokens it read and wrote). An owner or
 * admin sets a monthly budget for a role and, over it, for one person (Settings → AI assistants);
 * the API stops a person's asks on the company's key once they've spent theirs
 * (apps/api/src/services/aiSpend.ts). Asks on a person's own ChatGPT plan cost the company nothing
 * and aren't counted.
 */
import type { Role } from "./roles";

/** Tokens one answer used. `input` leaves out what was read from the cache (`cached`) and written to it (`cacheWrite`). */
export interface AiTokens {
  input: number;
  cached: number;
  cacheWrite: number;
  output: number;
}

/** US dollars per million tokens. `long`: the higher price once a prompt is longer than `over` tokens. */
interface Price {
  input: number;
  cached: number;
  output: number;
  long?: { over: number; input: number; cached: number; output: number };
}

// Claude: Anthropic's model prices (a 5-minute cache write costs 1.25× input). OpenAI:
// developers.openai.com/api/docs/pricing, standard tier. Checked 2026-12-03; Claude's 2026-12-21.
export const AI_PRICES: Record<string, Price> = {
  "claude-fable-5-2": { input: 8, cached: 0.2, output: 40 },
  "claude-opus-5-6": { input: 4, cached: 0.2, output: 20 },
  "claude-opus-5-5": { input: 4, cached: 0.2, output: 20 },
  "claude-sonnet-5-6": { input: 2, cached: 0.1, output: 10 },
  "claude-sonnet-5-5": { input: 2, cached: 0.1, output: 10 },
  "claude-haiku-5-5": { input: 0.1, cached: 0.01, output: 0.5, long: { over: 100_000, input: 0.5, cached: 0.05, output: 2.5 } },
  "gpt-6-astra": { input: 10, cached: 1, output: 50, long: { over: 272_000, input: 20, cached: 2, output: 75 } },
  "gpt-6.1-sol": { input: 2, cached: 0.1, output: 10, long: { over: 272_000, input: 4, cached: 0.2, output: 15 } },
  "gpt-6.1-terra": { input: 1, cached: 0.05, output: 5, long: { over: 272_000, input: 2, cached: 0.1, output: 7.5 } },
  "gpt-6-luna": { input: 0.1, cached: 0.01, output: 0.5, long: { over: 272_000, input: 0.2, cached: 0.02, output: 0.75 } },
};

// shortcut: a model not in the table (a newer one, or a dated name of one) is priced as the dearest
// one listed, so a budget never runs long; add it to AI_PRICES when it's offered. A Claude model
// newer than those listed is in the menu before it's in the table (the menu goes by Anthropic's own
// list), so it's priced as the newest listed of its kind: a new Sonnet costs about what the last did.
const DEAREST = AI_PRICES["gpt-6-astra"]!;

/** A Claude model's kind and version, to tell a newer one: "claude-sonnet-5-6" is sonnet, 5.06. */
function claudeVersion(model: string): { line: string; version: number } | null {
  const m = /^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?=-|$)/.exec(model);
  return m ? { line: m[1]!, version: Number(m[2]) + Number(m[3] ?? 0) / 100 } : null;
}
const NEWEST_CLAUDE = new Map<string, { version: number; price: Price }>();
for (const [model, price] of Object.entries(AI_PRICES)) {
  const claude = claudeVersion(model);
  if (claude && claude.version > (NEWEST_CLAUDE.get(claude.line)?.version ?? 0)) NEWEST_CLAUDE.set(claude.line, { version: claude.version, price });
}

/** The price list a model's name falls under: its own, or the longest listed name it starts with ("gpt-6.1-sol-2026-11-04"). */
export function priceOf(model: string): Price {
  const name = Object.keys(AI_PRICES)
    .filter((k) => model === k || model.startsWith(`${k}-`))
    .sort((a, b) => b.length - a.length)[0];
  if (name) return AI_PRICES[name]!;
  const claude = claudeVersion(model);
  const newest = claude && NEWEST_CLAUDE.get(claude.line);
  return newest && claude.version > newest.version ? newest.price : DEAREST;
}

/** What one answer cost, in US dollars. */
export function aiCost(model: string, tokens: AiTokens): number {
  const base = priceOf(model);
  const prompt = tokens.input + tokens.cached + tokens.cacheWrite;
  const p = base.long && prompt > base.long.over ? base.long : base;
  return (tokens.input * p.input + tokens.cacheWrite * p.input * 1.25 + tokens.cached * p.cached + tokens.output * p.output) / 1_000_000;
}

/** OpenAI's price for writing out a minute of speech (gpt-transcribe, checked 2026-12-21). It charges by the minute, not by the token. */
const TRANSCRIBE_A_MINUTE = 0.0045;

/**
 * What writing out a recording cost. Its length is what the browser says, held to what a file that
 * size could be (8 to 256 kbps), so a wrong one can't make it free or run a budget out.
 */
export function transcribeCost(seconds: number, bytes: number): number {
  const least = bytes / 32_000;
  const most = Math.max(1, bytes / 1000);
  const length = Number.isFinite(seconds) ? Math.min(most, Math.max(least, seconds)) : most;
  return (length / 60) * TRANSCRIBE_A_MINUTE;
}

/** OpenAI's prices for its picture models, per million tokens (checked 2026-12-21): words in, a picture in, a picture out. */
const PICTURE_TOKENS = { text: 5, image: 8, out: 30 };
/** The tokens it says a 1024 by 1024 picture comes to, by quality, for an answer that doesn't say what it used. */
const PICTURE_OUT = { low: 824, medium: 1449, high: 1756 };

/** What making a picture cost: by what OpenAI's answer says it used, else its own estimate for that quality and size. */
export function pictureCost(quality: keyof typeof PICTURE_OUT, size: { width: number; height: number }, usage?: { input_tokens?: number; output_tokens?: number; input_tokens_details?: { text_tokens?: number; image_tokens?: number } } | null): number {
  const count = (n: unknown) => (typeof n === "number" && Number.isFinite(n) && n > 0 ? n : 0);
  const out = count(usage?.output_tokens) || PICTURE_OUT[quality] * Math.max(1, (size.width * size.height) / (1024 * 1024));
  const image = count(usage?.input_tokens_details?.image_tokens);
  const text = Math.max(0, count(usage?.input_tokens) - image);
  return (text * PICTURE_TOKENS.text + image * PICTURE_TOKENS.image + out * PICTURE_TOKENS.out) / 1_000_000;
}

/** Monthly budgets in US dollars: for each role, and for one person over their role's. Not set: no limit. */
export interface AiBudgets {
  roles?: Partial<Record<Role, number>>;
  people?: Record<string, number>;
}

const isAmount = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0;

/** How much a person may spend on AI a month, from `settings.assistants`: their own budget, else their role's; null for no limit. The owner has none. */
export function aiBudgetFor(assistants: { budgets?: unknown } | null | undefined, role: Role, userId: string): number | null {
  if (role === "owner") return null;
  const budgets = (assistants?.budgets ?? {}) as AiBudgets;
  const own = budgets.people?.[userId];
  if (isAmount(own)) return own;
  const theirs = budgets.roles?.[role];
  return isAmount(theirs) ? theirs : null;
}

/** In US dollars, whatever the company's own currency: "$4.20". */
export const usd = (amount: number) => `$${amount.toFixed(2)}`;
