/**
 * Vercel AI Gateway: one key for models from many makers (vercel.com/docs/ai-gateway), and the one
 * that Vercel Token Pass works with: a flat monthly plan for a few open models. The AI chat asks
 * through its Chat Completions API with the company's own key, and Vercel bills the company's team.
 *
 * A key reaches Token Pass in two ways. An ordinary one uses the pass first for the models it covers,
 * then the team's paid credits. One made for Token Pass only, or a company that chooses only the
 * pass's models here, never touches the credits (`passOnly`).
 */
import { msg } from "@crewtavo/core/i18n";
import { serviceUrl, type Env } from "../env";
import type { RouterAnswer, RouterModel } from "./openrouter";

type Reach = Pick<Env, "LOOKALYKE_URL">;
const api = (env: Reach) => serviceUrl(env, "vercel-ai-gateway", "https://ai-gateway.vercel.sh/v1");

/** What Vercel calls Token Pass among the providers an ask can go to. */
export const TOKEN_PASS = "token-pass";

/**
 * The models Token Pass covers, the ones to offer first at the front (vercel.com/docs/ai-gateway/token-pass,
 * read 2026-12-21: the model list itself doesn't say). Vercel may change them. One it drops is refused
 * or billed by Vercel, never by this list: only its answer says whether the pass paid (gatewayCharge).
 */
export const TOKEN_PASS_MODELS: readonly string[] = [
  "moonshotai/kimi-k3.1-pro",
  "zai/glm-5.3",
  "deepseek/deepseek-v4.1-flash-1214",
  "amazon/ergo-1.0",
  "moonshotai/kimi-k3",
  "zai/glm-5.3-flash",
  "deepseek/deepseek-v4.1-flash",
  "deepseek/deepseek-v4.1-flash-1017",
];

/** What the company chose on the app's page, kept in integrations.settings. */
export interface GatewaySettings {
  /** Only Token Pass's models, never billed to the team's credits. */
  pass_only: boolean;
  /** The key itself was made for Token Pass only, so the choice isn't theirs to change without another key. */
  scoped: boolean;
}
export function gatewaySettings(settings: unknown): GatewaySettings {
  const { pass_only, scoped } = (settings ?? {}) as Partial<Record<keyof GatewaySettings, unknown>>;
  return { pass_only: pass_only === true || scoped === true, scoped: scoped === true };
}

/** pass_window: Token Pass's five-hour limit; pass_month: its month is used up; no_pass: the team has none; scope: the key or the choice is Token Pass only, and the model isn't one of its. */
export type GatewayKind = "key" | "credit" | "blocked" | "model" | "busy" | "timeout" | "unavailable" | "error" | "pass_window" | "pass_month" | "no_pass" | "scope";

export class GatewayProblem extends Error {
  override name = "GatewayProblem";
  constructor(
    readonly kind: GatewayKind,
    readonly status = 0,
  ) {
    super(`Vercel AI Gateway ${kind}${status ? ` (${status})` : ""}`);
  }
}

/** Token Pass's own refusals share a status with others, and are told apart by what they say (vercel.com/docs/ai-gateway/token-pass/models-and-routing). */
export function gatewayProblem(status: number, message = ""): GatewayProblem {
  const says = message.toLowerCase();
  if (says.includes("token pass")) {
    if (status === 429 || says.includes("5-hour")) return new GatewayProblem("pass_window", status);
    if (says.includes("used up")) return new GatewayProblem("pass_month", status);
    if (says.includes("scoped") || says.includes("only be used with")) return new GatewayProblem("scope", status);
    if (says.includes("active")) return new GatewayProblem("no_pass", status);
  }
  const kind: GatewayKind =
    status === 401 ? "key" : status === 402 ? "credit" : status === 403 ? "blocked" : status === 400 || status === 404 ? "model" : status === 408 || status === 504 ? "timeout" : status === 429 ? "busy" : status === 502 || status === 503 ? "unavailable" : "error";
  return new GatewayProblem(kind, status);
}

/**
 * Whether Vercel takes the key, by asking for the team's credit balance (free). A key made for Token
 * Pass only is refused there with a 403, since it may ask its models and nothing else: that's how
 * it's known.
 */
export async function checkGatewayKey(env: Reach, apiKey: string): Promise<{ scoped: boolean } | { problem: string }> {
  let response: Response;
  try {
    response = await fetch(`${api(env)}/credits`, { headers: { Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(15_000) });
  } catch {
    return { problem: msg("Couldn't reach Vercel to check the key. Try again in a moment.") };
  }
  if (response.ok) return { scoped: false };
  if (response.status === 403) return { scoped: true };
  if (response.status === 401) return { problem: msg("Vercel didn't accept that key. Check that it was copied whole, from AI Gateway → API keys in your Vercel dashboard.") };
  return { problem: msg("Couldn't check the key with Vercel just now. Try again in a moment.") };
}

/** One of the gateway's models. Its id is Vercel's own ("zai/glm-5.3"); the chat's has VERCEL_MODEL before it. */
export interface GatewayModel extends RouterModel {
  /** Token Pass covers it. */
  pass: boolean;
}

interface Listed {
  id?: unknown;
  name?: unknown;
  type?: unknown;
  owned_by?: unknown;
  context_window?: unknown;
  tags?: unknown;
  modalities?: { input?: unknown } | null;
  reasoning_options?: unknown;
  pricing?: { input?: unknown; output?: unknown } | null;
  deprecated_at?: unknown;
  released?: unknown;
}

/** The makers whose names aren't their id with a capital. */
const MAKERS: Record<string, string> = {
  bytedance: "ByteDance", deepseek: "DeepSeek", inclusionai: "InclusionAI", minimax: "MiniMax", moonshotai: "Moonshot AI",
  nvidia: "NVIDIA", openai: "OpenAI", spacexai: "SpaceXAI", stepfun: "StepFun", zai: "Z.ai",
};
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : []);
/** A date as the list gives one: seconds since 1970, or written out. */
const dateOf = (v: unknown): number => (typeof v === "number" ? v * 1000 : typeof v === "string" ? Date.parse(v) : NaN);

/** One model of the gateway's list as the chat offers it; null for one it can't use: not a chat model, no tools, for batches only, or gone. */
export function gatewayModel(m: Listed, now = Date.now()): GatewayModel | null {
  if (typeof m.id !== "string" || !/^[\w.~-]+\/[\w.:~-]+$/.test(m.id) || m.id.length > 100) return null;
  if (m.type !== "language" || !strings(m.tags).includes("tool-use") || m.id.endsWith("-batch")) return null;
  if (dateOf(m.deprecated_at) <= now) return null;
  const owner = typeof m.owned_by === "string" && m.owned_by ? m.owned_by : m.id.split("/")[0]!;
  const per = (v: unknown) => (typeof v === "string" || typeof v === "number" ? Number(v) * 1_000_000 : NaN);
  const [paidIn, paidOut] = [per(m.pricing?.input), per(m.pricing?.output)];
  const takes = strings(m.modalities?.input);
  const options = Array.isArray(m.reasoning_options) ? (m.reasoning_options as Array<{ type?: unknown; values?: unknown } | null>) : [];
  const efforts = options.flatMap((o) => (o?.type === "effort" ? strings(o.values) : [])).filter((e) => e !== "none");
  return {
    id: m.id,
    name: typeof m.name === "string" && m.name.trim() ? m.name.trim().slice(0, 120) : m.id,
    maker: MAKERS[owner] ?? owner.replace(/[-_]+/g, " ").replace(/\b[a-z]/g, (c) => c.toUpperCase()),
    context: typeof m.context_window === "number" && m.context_window > 0 ? m.context_window : 0,
    price: paidIn >= 0 && paidOut >= 0 ? { in: paidIn, out: paidOut } : null,
    efforts: efforts.length ? efforts : null,
    photos: takes.includes("image"),
    files: takes.includes("pdf") || takes.includes("file"),
    pass: TOKEN_PASS_MODELS.includes(m.id),
  };
}

const KEPT_MS = 60 * 60_000;
// shortcut: kept per server process for an hour, as OpenRouter's list is.
const kept = new Map<string, { at: number; models: GatewayModel[] }>();
const loading = new Map<string, Promise<GatewayModel[]>>();

/**
 * The models the chat can use: Token Pass's first, then the newest. The list is public (no key goes
 * with the ask) and the same for every company, so one copy is kept for an hour; when Vercel can't be
 * reached, the last copy does.
 */
export async function gatewayModels(env: Reach): Promise<GatewayModel[]> {
  const base = api(env);
  const hit = kept.get(base);
  if (hit && Date.now() - hit.at < KEPT_MS) return hit.models;
  let asked = loading.get(base);
  if (!asked) {
    asked = (async () => {
      const response = await fetch(`${base}/models`, { signal: AbortSignal.timeout(20_000) });
      if (!response.ok) throw gatewayProblem(response.status);
      const body = (await response.json()) as { data?: unknown };
      const place = (m: GatewayModel) => (m.pass ? TOKEN_PASS_MODELS.indexOf(m.id) : TOKEN_PASS_MODELS.length);
      const models = (Array.isArray(body.data) ? (body.data as Listed[]) : [])
        .flatMap((listed) => {
          const model = gatewayModel(listed);
          return model ? [{ model, released: dateOf(listed.released) || 0 }] : [];
        })
        .sort((a, b) => place(a.model) - place(b.model) || b.released - a.released)
        .map(({ model }) => model)
        .slice(0, 1500);
      if (!models.length) throw new GatewayProblem("unavailable");
      kept.set(base, { at: Date.now(), models });
      return models;
    })()
      .catch((error: unknown) => {
        if (hit) return hit.models;
        throw error instanceof GatewayProblem ? error : new GatewayProblem("unavailable");
      })
      .finally(() => loading.delete(base));
    loading.set(base, asked);
  }
  return asked;
}

/** For tests: forget the kept list. */
export const forgetGatewayModels = () => kept.clear();

/**
 * What an answer cost the company's credits, in US dollars: nothing when Token Pass answered (it's a
 * flat monthly price), else what Vercel says it charged; null when it doesn't say, for the caller to
 * work out from the model's price.
 */
export function gatewayCharge(answer: RouterAnswer): number | null {
  type Told = { gateway?: { cost?: unknown; routing?: { finalProvider?: unknown } | null } | null } | null | undefined;
  const at = (holder: unknown): Told => {
    const h = holder as { provider_metadata?: Told; providerMetadata?: Told } | null | undefined;
    return h?.provider_metadata ?? h?.providerMetadata;
  };
  const gateway = (at(answer.choices?.[0]?.message) ?? at(answer.choices?.[0]) ?? at(answer))?.gateway;
  if (gateway?.routing?.finalProvider === TOKEN_PASS) return 0;
  const cost = typeof gateway?.cost === "string" && gateway.cost.trim() ? Number(gateway.cost) : gateway?.cost;
  if (typeof cost === "number" && Number.isFinite(cost) && cost >= 0) return cost;
  return typeof answer.usage?.cost === "number" ? answer.usage.cost : null;
}

/** A Chat Completions request with the company's key: the answer as the gateway sent it. `stopped` gives up the wait when the person stops the answer. */
export async function completeOnGateway(env: Reach, apiKey: string, body: Record<string, unknown>, timeoutMs: number, stopped?: AbortSignal): Promise<RouterAnswer> {
  let response: Response;
  try {
    response = await fetch(`${api(env)}/chat/completions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: stopped ? AbortSignal.any([stopped, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    if (stopped?.aborted) throw error;
    throw new GatewayProblem((error as Error)?.name === "TimeoutError" ? "timeout" : "unavailable");
  }
  const answer = (await response.json().catch(() => null)) as (RouterAnswer & { error?: { message?: unknown } | null }) | null;
  const inside = answer?.error ?? answer?.choices?.[0]?.error;
  if (!response.ok || !answer || inside) {
    const said = (inside as { message?: unknown } | null | undefined)?.message;
    throw gatewayProblem(response.ok ? Number(inside?.code) || 502 : response.status, typeof said === "string" ? said : "");
  }
  return answer;
}
