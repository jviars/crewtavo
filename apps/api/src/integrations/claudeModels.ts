/**
 * The Claude models the chat offers, read from Anthropic's own list for the key (GET /v1/models,
 * which costs nothing), so a new Opus, Sonnet or Haiku is in the menu within the hour with no new
 * version of Crewtavo. The newest of each is offered. One before it, that somebody still has picked
 * or an owner keeps the team to, answers for as long as Anthropic serves it, and hands over to the
 * newest of its kind after that. With no list (the service is down, or a stand-in that has none),
 * the models this version of Crewtavo was made with.
 */
import Anthropic from "@anthropic-ai/sdk";
import { CLAUDE_CHAT_MODELS, CLAUDE_LINES, DEFAULT_CLAUDE_CHAT_MODEL, EARLIER_CLAUDE_CHAT_MODELS, type ChatModel } from "@crewtavo/core/assistantChat";
import type { Env } from "../env";
import { keptList } from "../lib/keptList";
import { claudeApi } from "../services/ai";

export interface ClaudeModels {
  /** The newest Opus, Sonnet and Haiku, each with the ids of those it took over from. */
  newest: readonly ChatModel[];
  /** Those before them that still answer. */
  earlier: readonly ChatModel[];
  /**
   * The one a chat starts on: the Sonnet this version of Crewtavo was made with, for as long as it's
   * served. A newer one is in the menu at once, but everyone's chats and every bot's checks move to
   * it with a version of Crewtavo that has been tried with it.
   */
  usual: string;
}

export const BUILT_IN_CLAUDE: ClaudeModels = { newest: CLAUDE_CHAT_MODELS, earlier: EARLIER_CLAUDE_CHAT_MODELS, usual: DEFAULT_CLAUDE_CHAT_MODEL };

/** What's read of a model in the list. A stand-in's may leave any of it out. */
type Listed = Pick<Anthropic.ModelInfo, "id" | "display_name"> & Partial<Pick<Anthropic.ModelInfo, "line" | "lifecycle" | "capabilities">>;

/** The list, newest first as Anthropic gives it, as what the chat offers; null when it names no model the chat can use. */
export function claudeModelsFrom(list: readonly Listed[]): ClaudeModels | null {
  const shaped = (m: Listed, about: string): ChatModel => ({ id: m.id, service: "claude", name: m.display_name.replace(/^Claude\s+/i, "") || m.id, about });
  const newest: ChatModel[] = [];
  const earlier: ChatModel[] = [];
  let sonnet: string | null = null;
  for (const { line, about } of CLAUDE_LINES) {
    const all = list.filter((m) => m.line === line);
    // Tavo asks every Claude model to think as much as the question needs; one that can't isn't offered.
    const served = all.filter((m) => m.lifecycle !== "retired" && m.capabilities?.thinking?.types?.adaptive?.supported !== false);
    const first = served.find((m) => m.lifecycle !== "deprecated") ?? served[0];
    if (!first) continue;
    newest.push({ ...shaped(first, about), replaces: all.slice(all.indexOf(first) + 1).map((m) => m.id) });
    earlier.push(...served.slice(served.indexOf(first) + 1).map((m) => shaped(m, about)));
    if (line === "sonnet") sonnet = first.id;
  }
  if (!newest.length) return null;
  const usual = [...newest, ...earlier].some((m) => m.id === DEFAULT_CLAUDE_CHAT_MODEL) ? DEFAULT_CLAUDE_CHAT_MODEL : (sonnet ?? newest[0]!.id);
  return { newest, earlier, usual };
}

const lists = keptList<ClaudeModels>();

/** The models a Claude key can use, from the last hour's reading of Anthropic's list. */
export async function claudeModels(env: Env, apiKey: string): Promise<ClaudeModels> {
  const baseURL = claudeApi(env);
  const read = async () => {
    const client = new Anthropic({ apiKey, baseURL, timeout: 5_000, maxRetries: 0 });
    const page = await client.models.list({ limit: 1000, lifecycle: ["active", "deprecated", "retired"] });
    const models = claudeModelsFrom(page.data);
    if (!models) throw new Error("Anthropic's list has no model the chat can use");
    return models;
  };
  return (await lists.get(`${baseURL} ${apiKey}`, read)) ?? BUILT_IN_CLAUDE;
}

/** For tests: forget the kept lists. */
export const forgetClaudeModels = () => lists.forget();

/**
 * What a saved choice of a Claude model (the company's list of models, or one behind a name of its
 * own) stands for now: itself while it's served, else the newest of its kind.
 */
export function claudeNow(models: ClaudeModels, id: string): string {
  if (models.earlier.some((m) => m.id === id)) return id;
  return models.newest.find((m) => m.replaces?.includes(id))?.id ?? id;
}
