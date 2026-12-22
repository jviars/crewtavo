/**
 * What an MCP tool is (mcp.ts serves them). Each runs as the person who connected the assistant,
 * through the Data API under row-level security, so it can't see or do more than they can. A tool
 * that changes something names its area; the person chooses which areas the assistant may change,
 * and deleting needs full access (packages/core/src/assistants.ts).
 */
import { assistantRefusal, mayChange, type AssistantAccess, type AssistantArea, type Permission, type Role } from "@crewtavo/core";
import type { ChatArea } from "@crewtavo/core/assistantChat";
import { z } from "zod";
import type { Env } from "../env";
import { ASSISTANT_READ_ONLY } from "../lib/assistants";
import type { Db } from "../lib/supabase";

export interface ToolContext {
  db: Db;
  env: Env;
  userId: string;
  companyId: string;
  timezone: string;
  /** Where the business is (companies.country): words the tools write for people (an invoice line's days) follow it. */
  country?: string | null;
  /** In Tavo, while a change's card is being written (a tool's `pin`): the language the person reads, for the words it adds to the card. Not set when a tool runs, whose answer the AI reads. */
  locale?: string | null;
  /** The person's level and the areas their role gives them, as requireCompany works them out. */
  role: Role;
  permissions: Permission[];
  /** What the person let this assistant change; null for an ordinary sign-in. */
  access: AssistantAccess | null;
  /** Where this Crewtavo is, for links people share (booking forms). */
  origin: string;
  /** How the company has assistants set up for this person: off, only looking, or (no_money) changing nothing with money and deleting nothing. */
  assistants: { enabled: boolean; read_only: boolean; no_money?: boolean };
  /** In Tavo, the chat inside Crewtavo: the files the person attached in this chat, oldest first. None for an assistant from outside. */
  chatFiles?: ReadonlyArray<{ path: string; name: string; type: string; size: number }>;
  /** In the person's own Tavo chat: the spreadsheets this chat has, oldest first: the ones Tavo made in it (`made`), and the ones that came with a message. */
  chatSheets?: () => Array<{ path: string; name: string; made: boolean }>;
  /** In the person's own Tavo chat: the pictures Tavo made in it with AI, oldest first (pictures.ts). */
  chatPictures?: () => Array<{ path: string; name: string }>;
  /** In the person's own Tavo chat: every file Tavo made in it, oldest first (what email_me may send them). */
  chatMade?: () => Array<{ path: string; name: string }>;
  /** In a resumable Tavo run: what a tool itself paid for (a picture, a web search), so the answer's own cost has it too. */
  chatCost?: (usd: number) => Promise<void>;
  /** In a resumable Tavo run: read another slice of a journaled tool result that was cut short. */
  chatResult?: (callId: string, start: number, length: number) => Promise<unknown>;
  /** In Tavo: replace the run's to-dos, shown folded above the message box. */
  chatTodos?: (todos: Array<{ content: string; status: "pending" | "in_progress" | "done"; active_form?: string }>) => Promise<void>;
  /** In Tavo: the scratch project of this chat, made the first time a project-file tool needs it. */
  chatProject?: {
    chatId: string;
    answerId: string;
    runId?: string;
    /** The tool call being written down, when the runner knows it. */
    callId?: string;
    ensure: () => Promise<string>;
    /** The board, website or campaign project this chat works in, or null: never makes one. */
    existing?: () => Promise<string | null>;
    /** From here on in this answer, files and pages go to this project: the website just started from the board, say. */
    workIn?: (projectId: string) => void;
    /** This chat's website or campaign, when nothing says which project is meant: null beside a board, or once the answer has gone on to one. Refuses to choose between several. */
    latest?: (kind: "website" | "campaign") => Promise<string | null>;
    /** The other projects with a file at that path, when nothing says which project is meant. */
    elsewhere?: (path: string, writing?: boolean) => Promise<Array<{ id: string; title: string }>>;
  };
  /** In Tavo: run a read-only helper on a piece of the work. */
  chatHelper?: (task: string) => Promise<{ answer: string; steps: import("@crewtavo/core/assistantChat").ChatStep[]; pages: Array<{ url: string; title: string | null }> }>;
  /** In Tavo: load one skill's full body by key. */
  chatSkill?: (key: string) => Promise<{ name: string; body: string }>;
  /** In Tavo: the skills this question may use (names and descriptions only until use_skill). */
  chatSkills?: Array<{ key: string; name: string; description: string }>;
  /** In Tavo with its web search on: this answer's web state (assistant-tools/web.ts). None where the web is off, and none for an assistant from outside. */
  chatWeb?: {
    urls: Set<string>;
    titles?: Map<string, string>;
    read: boolean;
    backend: import("../integrations/websearch").SearchBackend | null;
    ollamaKey: string | null;
    model: string;
  };
  /**
   * In the person's own Tavo chat, with its beta on and the business's memory on: the chat its memory
   * tools (memory.ts) save from. Never set for Team chat's @Tavo, a scheduled question, a helper, or an
   * assistant from outside: a memory is read with every question after, so it's never saved from
   * words other people wrote.
   */
  chatMemory?: { chatId: string };
  /** In the person's own Tavo chat, with its beta on: ongoing work and bots (ongoing.ts) may be listed and set up, and which bot this is when it's a bot's conversation. Never set where nobody is there, nor for Team chat, a helper or an assistant from outside. */
  chatOngoing?: { bot?: string; mayAuto?: boolean };
  /** In a bot's conversation: settles a card still open in it, or in one of its checks, for what the person just wrote (ongoing.ts answer_card). */
  chatCards?: (id: string, ok: boolean) => Promise<Record<string, unknown>>;
  /** This answer is a check of ongoing work: what finish_check (ongoing.ts) writes to, and whether its person is away. */
  chatCheck?: { promptId: string; chatId: string; unattended: boolean; bot?: string };
}

/**
 * For a tool whose work the database doesn't hold to the person's role (figures it adds up, or
 * work done with the server's own key): the same check the API's requireCompany makes.
 */
export function requireRole(ctx: ToolContext, roles?: readonly Role[], permission?: Permission) {
  if ((roles && ctx.role !== "owner" && !roles.includes(ctx.role)) || (permission && !ctx.permissions.includes(permission))) {
    throw new Error("Your role in Crewtavo doesn't allow that. An owner or admin can change your role.");
  }
}

/** For a tool that also changes another area (a job's visits are the schedule's): the same check as its own. */
export function requireArea(ctx: ToolContext, area: AssistantArea, deleting = false) {
  if (ctx.access && !mayChange(ctx.access, area, deleting)) throw new Error(assistantRefusal(area, deleting, ctx.access));
}

/** Whether the assistant may change that area too (for doing the part it may, and saying what it skipped). */
export const areaAllows = (ctx: ToolContext, area: AssistantArea) => !ctx.access || mayChange(ctx.access, area);

/** The person's level and areas, for the shared services (services/schedule.ts and others). */
export const scopeOf = (ctx: ToolContext) => ({ db: ctx.db, companyId: ctx.companyId, role: ctx.role, permissions: ctx.permissions, userId: ctx.userId });

/** Whether the person's role would allow it (for leaving out what they can't see). */
export const roleAllows = (ctx: ToolContext, roles?: readonly Role[], permission?: Permission) =>
  !((roles && ctx.role !== "owner" && !roles.includes(ctx.role)) || (permission && !ctx.permissions.includes(permission)));

export interface Tool<S extends z.ZodType, A extends ChatArea = ChatArea> {
  description: string;
  input: S;
  /** The area it changes. Tools without one only read. Tavo's memory (core MEMORY_AREA) is only ever its own chat's. */
  area?: A;
  /**
   * Roles Tavo offers it to though its area isn't theirs, because Crewtavo lets them do this one thing:
   * a crew's note on a client, an estimator's ask for a review. The database, or the tool, still holds
   * them to what's theirs.
   */
  offeredTo?: readonly Role[];
  /** It deletes something: only an assistant with full access may. */
  destructive?: boolean;
  /** Unfinished Tavo work: offered only while the server's hidden beta switch is on. */
  beta?: boolean;
  run: (ctx: ToolContext, args: z.infer<S>) => Promise<unknown>;
  /**
   * For a change that waits for an OK: what its card pins, worked out as the card is made and
   * written into the call itself over whatever the model gave, so what runs after the OK is what
   * the card said (the campaign sends: the project, the piece's version, how many it reaches).
   * Throwing means no card: the model is told why instead.
   */
  pin?: (ctx: ToolContext, args: z.infer<S>) => Promise<Record<string, unknown>>;
}
export const tool = <S extends z.ZodType, A extends ChatArea = AssistantArea>(t: Tool<S, A>) => t;
export type AnyTool = Tool<z.ZodType>;
/** A tool an assistant from outside may be offered (mcp.ts): one of the areas a person picks, never Tavo's memory. */
export type SharedTool = Tool<z.ZodType, AssistantArea>;

/** Database errors, worded for a person (no table or policy names). */
export function friendly(message: string) {
  if (/row-level security|permission denied|violates.*policy/i.test(message)) return "You don't have permission to do that in Crewtavo.";
  if (/violates foreign key|not present in table/i.test(message)) return "That record doesn't exist (or you can't see it).";
  if (/duplicate key/i.test(message)) return "There's already one with that name or link.";
  if (/quotes_template_check/i.test(message)) return "A quote template is never sent, approved or closed. Make a quote from it first (create_quote with template_id).";
  if (/invalid input syntax|violates check constraint/i.test(message)) return "One of the values isn't valid.";
  if (/read-only transaction/i.test(message)) return ASSISTANT_READ_ONLY;
  return message.length > 160 || /relation|column|function|syntax/i.test(message) ? "That didn't work. Try again." : message;
}

type Result<T> = PromiseLike<{ data: T | null; error: { message: string } | null }>;

export async function rows<T = Record<string, unknown>>(query: Result<T[]>) {
  const { data, error } = await query;
  if (error) throw new Error(friendly(error.message));
  return data ?? [];
}

/** One row back from an insert, update or lookup; `what` names it when there's none. */
export async function one<T>(query: PromiseLike<{ data: T; error: { message: string } | null }>, what: string): Promise<NonNullable<T>> {
  const { data, error } = await query;
  if (error) throw new Error(friendly(error.message));
  if (!data) throw new Error(`${what} not found (or you can't see it).`);
  return data as NonNullable<T>;
}

/** Ids of the rows a change reached; none means it wasn't there to change. */
export async function changed(query: Result<Array<{ id: string }>>, what: string) {
  const found = await rows(query);
  if (!found.length) throw new Error(`${what} not found (or you can't change it).`);
  return found;
}

export const companyArg = { company_id: z.uuid().optional().describe("Only needed if you belong to more than one company.") };
