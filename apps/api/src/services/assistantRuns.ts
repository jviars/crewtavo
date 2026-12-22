/**
 * Resumable Tavo runs (the phase-4 beta). A run row in assistant_runs is the durable owner of an
 * answer: the server that received the question starts it at once, renews the lease while it works,
 * and every tool call is journaled before execution. Another server adopts the run only when that
 * lease has expired, so a deploy or crash hands work over without running a change twice.
 *
 * In stack mode each round acts as the person through a short-lived sign-in minted from JWT_SECRET,
 * after their membership and role are read again. Elsewhere Crewtavo can't mint that sign-in: a run
 * carries on only while the person has Crewtavo open, and pauses with "Open Crewtavo to carry on".
 */
import { randomUUID } from "node:crypto";
import { isRole } from "@crewtavo/core";
import { autoLevel, CHAT_LEVELS, CHAT_THINKING, memoryOn, webSearchFor, type ChatEvent, type ChatRun } from "@crewtavo/core/assistantChat";
import { msg } from "@crewtavo/core/i18n";
import { z } from "zod";
import { tavoBeta, type Env } from "../env";
import { MEMBERSHIP_ROLE, membershipPermissions } from "../lib/auth";
import { mustWrite, noteFailedWrite } from "../lib/dbWrite";
import { HttpError } from "../lib/http";
import { reportError } from "../lib/monitoring";
import { personToken } from "../lib/stack";
import { adminClient, aiChatClient, type Db } from "../lib/supabase";
import { boardProjectMentioned, buildingWebsite, chatProjectFor } from "../assistant-tools/projectFiles";
import { isOllamaCloud } from "../integrations/ollama";
import { searchBackendFor } from "../integrations/websearch";
import { linkKey, typedLinks } from "../assistant-tools/web";
import { holdToBudget } from "./aiSpend";
import { quietCheck, tellRunStopped } from "./assistantNotices";
import { assistantSkillCatalog, businessFacts, companyOf, messagesOf } from "./assistantShared";
import { awaitsDecision, carryOn, chatAccessFor, chatModels, chatServices, decide, sentIn, serviceOf, sinceShortened, webAlreadyRead, type ChatRunState, type MessageRow, type RunControl, type Turn } from "./assistantChat";
import type { ChatAccess, ChatModel } from "@crewtavo/core/assistantChat";

/** The person need only reopen Crewtavo; the run picks up where it paused. */
export const PRESENCE_PAUSE = msg("Open Crewtavo to carry on.");

const LEASE_MS = 60_000;
const LEASE_RENEW_MS = 15_000;
const PRESENCE_QUIET_MS = 45_000;
/** Nobody has had the chat in view for this long: they're told when its run stops (assistantNotices.ts). The page says it's in view every ten seconds. */
const UNSEEN_MS = 25_000;
const SERVER_ID = randomUUID();

interface RunRow {
  id: string;
  company_id: string;
  user_id: string;
  chat_id: string;
  answer_id: string;
  kind: "answer" | "decide";
  status: ChatRun["status"];
  lease_owner: string | null;
  lease_until: string | null;
  stop_requested: boolean;
  pause_reason: string | null;
  rounds: number;
  cost_usd: number | string;
  payload: unknown;
  run_state: unknown;
  created_at: string;
  updated_at: string;
  ended_at?: string | null;
}

const payloadInput = z.object({
  question_id: z.uuid(),
  model: z.string().min(1).max(160),
  thinking: z.enum(CHAT_THINKING),
  access: z.object({ level: z.enum(CHAT_LEVELS), areas: z.array(z.string()).max(30).default([]) }),
  web: z.boolean().default(true),
  locale: z.string().max(20).nullable().optional(),
  origin: z.string().max(300),
  plan: z.boolean().optional(),
  /**
   * Asked in the person's own chat (routes/assistant.ts): its memory tools may be offered. Never set
   * by a scheduled question or Team chat's @Tavo, so a run without it never saves or forgets one.
   */
  memory: z.boolean().optional(),
  /** Asked there too, by the person themselves: ongoing work and bots may be set up. Never set where nobody is there. */
  ongoing: z.boolean().optional(),
  /** Started with nobody there (a scheduled prompt): its person is told how it ended unless they've opened the chat since. */
  unattended: z.boolean().optional(),
  approved: z.array(z.string().max(200)).max(50).optional(),
  answers: z
    .record(
      z.string().max(260),
      z.object({
        picks: z.array(z.string().trim().min(1).max(240)).max(4).default([]),
        other: z.string().trim().max(240).optional(),
        skipped: z.boolean().default(false),
        reason: z.string().trim().max(500).optional(),
      }),
    )
    .optional(),
});
type RunPayload = z.infer<typeof payloadInput>;

interface BufferedEvent {
  seq: number;
  event: ChatEvent;
}

interface LocalRun {
  row: RunRow;
  payload: RunPayload;
  stop: AbortController;
  handoff: AbortController;
  presence: AbortController | null;
  /** The person's sign-in where the server can't mint one: renewed every time their page beats. */
  actorToken: string | null;
  lastPresence: number;
  /** When its person last had the chat in view: open in a window they can see, not one behind another or on a locked phone. */
  lastSeen: number;
  control: RunControl | null;
  listeners: Set<(event: ChatEvent) => void>;
  events: BufferedEvent[];
  seq: number;
  done: Promise<void>;
}

/** Runs this server is executing, or has just finished (kept briefly so a follower can catch up). */
const localRuns = new Map<string, LocalRun>();
/** The active run in each chat, for presence and for never starting two. */
const activeInChat = new Map<string, string>();

const numeric = (value: number | string | null | undefined) => {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
};

/** What a run keeps between rounds, as it was last written: only what's known, since it's read back from the database. */
export const runStateOf = (row: Pick<RunRow, "run_state">): ChatRunState => {
  const state = row.run_state && typeof row.run_state === "object" && !Array.isArray(row.run_state) ? (row.run_state as ChatRunState) : {};
  return {
    ...(typeof state.empty_cutoffs === "number" ? { empty_cutoffs: state.empty_cutoffs } : {}),
    ...(Array.isArray(state.held) && state.held.length ? { held: state.held } : {}),
    ...(Array.isArray(state.todos)
      ? {
          todos: state.todos
            .filter((todo) => todo && typeof todo.content === "string" && ["pending", "in_progress", "done"].includes(todo.status))
            .slice(0, 20)
            .map((todo) => ({ content: todo.content.slice(0, 160), status: todo.status, ...(typeof todo.active_form === "string" ? { active_form: todo.active_form.slice(0, 160) } : {}) })),
        }
      : {}),
  };
};

export const runView = (row: RunRow): ChatRun => ({
  id: row.id,
  chat_id: row.chat_id,
  answer_id: row.answer_id,
  kind: row.kind,
  status: row.status,
  pause_reason: row.pause_reason,
  stop_requested: row.stop_requested,
  rounds: row.rounds,
  cost_usd: numeric(row.cost_usd),
  todos: runStateOf(row).todos,
  created_at: row.created_at,
  updated_at: row.updated_at,
  ended_at: (row as { ended_at?: string | null }).ended_at ?? null,
});

function publish(local: LocalRun, event: ChatEvent) {
  local.seq += 1;
  local.events.push({ seq: local.seq, event });
  if (local.events.length > 1000) local.events.splice(0, local.events.length - 1000);
  for (const listener of local.listeners) listener(event);
}

function publishRun(local: LocalRun) {
  publish(local, { type: "run", run: runView(local.row) });
}

/**
 * Follow a run on this server: events already written since it started here, then live ones. The
 * follower also receives the answer's stored state first, so adoption on another server (where the
 * buffer starts empty) is still usable.
 */
export function listenToRun(runId: string, listener: (event: ChatEvent) => void): { backlog: ChatEvent[]; close: () => void } | null {
  const local = localRuns.get(runId);
  if (!local) return null;
  const backlog = local.events.map((e) => e.event);
  local.listeners.add(listener);
  return { backlog, close: () => local.listeners.delete(listener) };
}

export const localRunView = (runId: string): ChatRun | null => {
  const row = localRuns.get(runId)?.row;
  return row ? runView(row) : null;
};

/** The newest active run in a chat, if there is one. */
export async function activeRun(admin: Db, chatId: string): Promise<RunRow | null> {
  const { data, error } = await admin
    .from("assistant_runs")
    .select("*")
    .eq("chat_id", chatId)
    .in("status", ["running", "paused"])
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return (data as unknown as RunRow | null) ?? null;
}

/** Create the durable row and start it on this server in the same breath, as the handoff requires. */
export async function createRun(
  env: Env,
  input: {
    companyId: string;
    userId: string;
    chatId: string;
    answerId: string;
    kind: "answer" | "decide";
    payload: RunPayload;
    actorToken: string;
  },
): Promise<ChatRun> {
  const admin = adminClient(env);
  const leaseUntil = new Date(Date.now() + LEASE_MS).toISOString();
  const { data, error } = await admin
    .from("assistant_runs")
    .insert({
      company_id: input.companyId,
      user_id: input.userId,
      chat_id: input.chatId,
      answer_id: input.answerId,
      kind: input.kind,
      status: "running",
      lease_owner: SERVER_ID,
      lease_until: leaseUntil,
      payload: input.payload,
    } as never)
    .select("*")
    .single();
  if (error) {
    if ((error as { code?: string }).code === "23505") throw new HttpError(409, msg("It's still answering in this chat. Wait for it to finish, or start a new chat."));
    throw new Error(error.message);
  }
  const row = data as unknown as RunRow;
  executeRun(env, row, input.actorToken, !input.payload.unattended);
  return runView(row);
}

/** Read one run for a signed-in owner of its chat. */
export async function readRun(admin: Db, runId: string): Promise<RunRow | null> {
  const { data, error } = await admin.from("assistant_runs").select("*").eq("id", runId).maybeSingle();
  if (error) throw new Error(error.message);
  return (data as unknown as RunRow | null) ?? null;
}

/**
 * Whether a message sent while a run worked was never taken by it, now that the run has ended: it
 * came in as the last words were being written, after the last step that could take it, and would
 * otherwise sit in the chat unanswered. Only after an answer that finished: one that was stopped,
 * failed or waits for an OK leaves the next word to the person, but for one that waits in a bot's
 * conversation (`inBot`), which goes on while its card is open. Of several left so, the newest is
 * the one to answer, since the ones before it are read with it.
 */
export async function leftUnanswered(admin: Db, run: Pick<RunRow, "chat_id" | "answer_id" | "status">, message: Pick<MessageRow, "id" | "created_at">, inBot = false): Promise<boolean> {
  if (run.status !== "done") return false;
  const { data, error } = await admin.from("assistant_messages").select("id, role, state, parts, reply_to, created_at").eq("chat_id", run.chat_id).order("created_at", { ascending: false }).limit(200);
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as unknown as MessageRow[];
  const answer = rows.find((r) => r.id === run.answer_id);
  if (!answer || !(answer.state === "done" || (inBot && answer.state === "waiting")) || !rows.some((r) => r.id === message.id)) return false;
  const taken = new Set(rows.filter((r) => r.role === "assistant").flatMap(sentIn));
  if (taken.has(message.id) || rows.some((r) => r.role === "assistant" && r.reply_to === message.id)) return false;
  return !rows.some((r) => r.role === "user" && r.id !== message.id && !taken.has(r.id) && (r.created_at > message.created_at || (r.created_at === message.created_at && r.id > message.id)));
}

/** Set the cross-server stop flag; the server holding the lease sees it within a few seconds. */
export async function requestStop(env: Env, runId: string): Promise<void> {
  const admin = adminClient(env);
  await mustWrite(admin.from("assistant_runs").update({ stop_requested: true, updated_at: new Date().toISOString() } as never).eq("id", runId).in("status", ["running", "paused"]));
  const local = localRuns.get(runId);
  if (local) local.stop.abort();
}

/** The page is open in this chat: keep a presence-bound run going, and pick a paused one up. */
export async function presenceInChat(env: Env, chatId: string, actorToken: string, inView = true): Promise<ChatRun | null> {
  const admin = adminClient(env);
  const activeId = activeInChat.get(chatId);
  const local = activeId ? localRuns.get(activeId) : null;
  if (local && ["running", "paused"].includes(local.row.status)) {
    local.actorToken = actorToken;
    local.lastPresence = Date.now();
    // Put away (another tab, a locked phone) is said at once, so an answer a few seconds later still reaches them.
    local.lastSeen = inView ? Date.now() : 0;
    // This server still owns the work: nothing more to do. A paused one is finished here, so it's
    // claimed and started afresh below; one handed away belongs to the database row's new owner.
    if (local.row.status === "running" && local.row.lease_owner === SERVER_ID) return runView(local.row);
    if (local.row.status === "paused") {
      localRuns.delete(local.row.id);
      if (activeInChat.get(chatId) === local.row.id) activeInChat.delete(chatId);
    }
  }
  const row = await activeRun(admin, chatId);
  if (!row) return null;
  const expired = !row.lease_until || new Date(row.lease_until).getTime() <= Date.now();
  if (row.status !== "paused" && !expired) return runView(row);
  const claimed = await claimRun(admin, row);
  if (claimed) executeRun(env, claimed, actorToken, inView);
  return runView(claimed ?? row);
}

/** Claim a paused or expired run for this server, with the database row itself as the compare-and-swap. */
async function claimRun(admin: Db, row: RunRow): Promise<RunRow | null> {
  const leaseUntil = new Date(Date.now() + LEASE_MS).toISOString();
  let query = admin
    .from("assistant_runs")
    .update({ status: "running", lease_owner: SERVER_ID, lease_until: leaseUntil, pause_reason: null, updated_at: new Date().toISOString() } as never)
    .eq("id", row.id)
    .in("status", ["running", "paused"]);
  query = row.lease_owner ? query.eq("lease_owner", row.lease_owner) : query.is("lease_owner", null);
  const { data, error } = await query.select("*");
  if (error) throw new Error(error.message);
  return (data?.[0] as unknown as RunRow | undefined) ?? null;
}

/** Adopt runs whose leases expired. Outside stack mode they can only pause until their person reopens Crewtavo. */
export async function adoptExpiredRuns(env: Env, limit = 10): Promise<{ adopted: number; paused: number }> {
  const admin = adminClient(env);
  const now = new Date().toISOString();
  const { data, error } = await admin.from("assistant_runs").select("*").eq("status", "running").lt("lease_until", now).order("lease_until").limit(limit);
  if (error) {
    // Before the beta migration exists on a database, or while it is unreachable, the next tick tries again.
    return { adopted: 0, paused: 0 };
  }
  let adopted = 0;
  let paused = 0;
  for (const row of (data ?? []) as unknown as RunRow[]) {
    if (localRuns.has(row.id)) continue;
    if (!env.JWT_SECRET) {
      const result = await noteFailedWrite(
        admin.from("assistant_runs").update({ status: "paused", pause_reason: PRESENCE_PAUSE, lease_owner: null, lease_until: null, updated_at: new Date().toISOString() } as never).eq("id", row.id).eq("status", "running"),
        "pause an assistant run whose server went away",
        { run_id: row.id },
      );
      if (!result.error) paused += 1;
      continue;
    }
    const claimed = await claimRun(admin, row);
    if (claimed) {
      adopted += 1;
      executeRun(env, claimed, null);
    }
  }
  return { adopted, paused };
}

/** How long a server asked to stop waits for a run's tool under way to finish, inside the drain's 25 seconds. */
const HANDOFF_WAIT_MS = 15_000;

/**
 * Hand this server's runs back when it is asked to stop. A run among its tools finishes the one under
 * way, stops there and hands itself back; one waiting on its model is handed back at once, and the
 * next server asks that round again. Nothing more is written to the answer here after the handoff.
 * A tool still running when the wait ends is resolved by the journal (uncertain for a change, retried
 * for a read), and a change is only ever started by one server.
 */
export async function handoffRuns(env: Env, waitMs = HANDOFF_WAIT_MS): Promise<void> {
  const admin = adminClient(env);
  const locals = [...localRuns.values()].filter((local) => local.row.status === "running" && local.row.lease_owner === SERVER_ID);
  for (const local of locals) local.handoff.abort();
  await Promise.all(
    locals.map(async (local) => {
      if (local.control?.inCalls) await Promise.race([local.done, new Promise((resolve) => setTimeout(resolve, waitMs).unref())]);
      await noteFailedWrite(
        admin.from("assistant_runs").update({ lease_owner: null, lease_until: new Date().toISOString(), updated_at: new Date().toISOString() } as never).eq("id", local.row.id).eq("lease_owner", SERVER_ID).eq("status", "running"),
        "hand an assistant run back",
        { run_id: local.row.id },
      );
    }),
  );
}

/**
 * Start (or continue) executing a claimed run on this server. Never awaited by the request that
 * started it. `inView`: its person has the chat in front of them now, as far as this server knows.
 */
function executeRun(env: Env, row: RunRow, actorToken: string | null, inView = false): void {
  if (localRuns.has(row.id)) return;
  let payload: RunPayload;
  try {
    payload = payloadInput.parse(row.payload);
  } catch (error) {
    reportError(error, { feature: "assistant_run", run: row.id });
    const admin = adminClient(env);
    void noteFailedWrite(admin.from("assistant_messages").update({ state: "failed", pending: null } as never).eq("id", row.answer_id).eq("state", "working"), "mark an assistant answer failed", { run_id: row.id });
    void noteFailedWrite(admin.from("assistant_runs").update({ status: "failed", lease_owner: null, lease_until: null, updated_at: new Date().toISOString(), ended_at: new Date().toISOString() } as never).eq("id", row.id), "mark an assistant run failed", { run_id: row.id });
    return;
  }
  const local: LocalRun = {
    row,
    payload,
    stop: new AbortController(),
    handoff: new AbortController(),
    presence: env.JWT_SECRET ? null : new AbortController(),
    actorToken,
    lastPresence: Date.now(),
    lastSeen: inView ? Date.now() : 0,
    control: null,
    listeners: new Set(),
    events: [],
    seq: 0,
    done: Promise.resolve(),
  };
  localRuns.set(row.id, local);
  activeInChat.set(row.chat_id, row.id);
  // A stop asked while the run was paused or between servers applies before anything else runs.
  if (row.stop_requested) local.stop.abort();

  const presenceWatch = local.presence
    ? setInterval(() => {
        if (Date.now() - local.lastPresence > PRESENCE_QUIET_MS) local.presence?.abort();
      }, 5_000)
    : null;
  presenceWatch?.unref();

  const leaseWatch = setInterval(() => void renewLease(env, local), LEASE_RENEW_MS);
  leaseWatch.unref();

  local.done = execute(env, local, actorToken)
    .catch(async (error) => {
      reportError(error, { feature: "assistant_run", run: row.id });
      if (local.control?.halted === "handoff") return;
      if (local.control?.halted === "presence") return;
      await finishAnswerFailed(env, local, error);
    })
    .finally(() => {
      clearInterval(leaseWatch);
      if (presenceWatch) clearInterval(presenceWatch);
      const handedAway = local.row.status === "running" && local.row.lease_owner !== SERVER_ID;
      if (activeInChat.get(row.chat_id) === row.id && (local.row.status !== "running" || handedAway)) activeInChat.delete(row.chat_id);
      // A paused run is no longer executing here at all: presence claims it afresh. One handed
      // away belongs to its new server. Finished runs stay briefly for a follower opening just
      // after the last event.
      if (local.row.status === "paused" || handedAway) localRuns.delete(row.id);
      const forget = setTimeout(() => {
        if (!["running", "paused"].includes(local.row.status)) localRuns.delete(row.id);
      }, 5 * 60_000);
      forget.unref();
    });
}

/** Renew the lease and read the cross-server stop flag in the same write/read cycle. */
async function renewLease(env: Env, local: LocalRun): Promise<void> {
  if (local.row.status !== "running") return;
  const admin = adminClient(env);
  const until = new Date(Date.now() + LEASE_MS).toISOString();
  const { data, error } = await admin
    .from("assistant_runs")
    .update({ lease_until: until } as never)
    .eq("id", local.row.id)
    .eq("lease_owner", SERVER_ID)
    .eq("status", "running")
    .select("status, stop_requested, lease_until");
  if (error) {
    reportError(new Error(`Couldn't renew an assistant run lease: ${error.message}`), { run_id: local.row.id });
    return;
  }
  const row = data?.[0] as { status?: string; stop_requested?: boolean; lease_until?: string } | undefined;
  if (!row) {
    // Another server owns it now: finish nothing more here. The journal decides what its last tool did.
    local.handoff.abort();
    return;
  }
  local.row.lease_until = row.lease_until ?? until;
  if (row.stop_requested) local.stop.abort();
}

interface MemberNow {
  role: import("@crewtavo/core").Role;
  permissions: import("@crewtavo/core").Permission[];
}

async function memberNow(admin: Db, companyId: string, userId: string): Promise<MemberNow> {
  const { data, error } = await admin.from("memberships").select(MEMBERSHIP_ROLE).eq("company_id", companyId).eq("user_id", userId).eq("active", true).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data || !isRole(data.role)) throw new HttpError(403, msg("You're not a member of this company anymore."));
  return { role: data.role, permissions: membershipPermissions({ ...data, role: data.role }) };
}

/** The model an answer was written with, as offered now (or as it was, if no longer offered). */
function runModel(offered: ChatModel[], id: string, fallback: ChatModel | undefined): ChatModel {
  const known = offered.find((m) => m.id === id || m.target?.id === id);
  if (known) return { ...known, id };
  if (fallback?.id === id) return fallback;
  return { id, service: serviceOf(id), name: id, about: "" };
}

/** Everything before and including the question, except the question's other tries. */
function historyUpTo(rows: MessageRow[], questionId: string): MessageRow[] {
  const at = rows.findIndex((r) => r.id === questionId);
  return rows.slice(0, at + 1).filter((r) => r.role === "user" || r.reply_to !== questionId);
}

/** Rebuild the answer's turn from the database: nothing the model needs lives only in this process. */
async function turnForRun(env: Env, local: LocalRun, actorToken: string | null): Promise<Turn> {
  const admin = adminClient(env);
  const { row, payload } = local;
  const [{ data: chat, error: chatError }, member, company] = await Promise.all([
    admin.from("assistant_chats").select("id, title, user_id, company_id, web, chat_message, prompt_id, bot_id, compaction").eq("id", row.chat_id).maybeSingle(),
    memberNow(admin, row.company_id, row.user_id),
    companyOf(admin, row.company_id),
  ]);
  if (chatError) throw new Error(chatError.message);
  if (!chat || chat.user_id !== row.user_id || chat.company_id !== row.company_id) throw new HttpError(404, msg("That chat isn't there anymore."));
  if (!company.enabled) throw new HttpError(403, msg("AI assistants are turned off for this company. An owner or admin can turn them on under Settings → AI assistants."));

  const rows = await messagesOf(admin, row.chat_id);
  const answer = rows.find((r) => r.id === row.answer_id);
  const question = rows.find((r) => r.id === payload.question_id);
  if (!answer || !question) throw new HttpError(404, msg("That answer isn't there anymore."));
  const history = historyUpTo(rows, question.id);

  const services = await chatServices(env, admin, row.company_id, false, { userId: row.user_id, role: member.role, permissions: member.permissions });
  const model = runModel(chatModels(env, services).models, payload.model, undefined);
  if (!services[model.service]) throw new HttpError(409, msg("The AI that was answering isn't connected anymore. Ask again with another model."));

  const limit = company.limitFor(member.role);
  if (limit === "off") throw new HttpError(403, msg("Crewtavo's AI isn't turned on for your role. An owner or admin can turn it on under Settings → AI assistants."));
  const readOnly = company.readOnly || limit === "read";
  const access = chatAccessFor(payload.access as ChatAccess, member.role, member.permissions, company.readOnly, limit);
  const webAllowed = webSearchFor((company.settings as { assistants?: { web_search?: unknown } } | null)?.assistants, member.role);
  const backend = payload.web && webAllowed ? await searchBackendFor(env, admin, row.company_id).catch(() => null) : null;
  // A bot's conversation never ends, so there it's what is still in it since it was last shortened.
  const alreadyRead = webAlreadyRead(chat.bot_id === chat.id ? sinceShortened(history, chat.compaction as { through_id?: string } | null) : history, answer);
  const web =
    payload.web && webAllowed
      ? {
          urls: new Set(history.filter((r) => r.role === "user").flatMap((r) => typedLinks(r.text)).map(linkKey)),
          read: alreadyRead,
          backend,
          ollamaKey: model.service === "ollama" && services.ollama && isOllamaCloud(services.ollama) ? services.ollama.apiKey ?? null : null,
          model: model.id,
        }
      : null;

  // The memory tools: only for a run asked in the person's own chat, with the beta and the business's memory on.
  const memoryHere = (settings: unknown) => payload.memory === true && !chat.chat_message && tavoBeta(env) && memoryOn((settings as { assistants?: { memory?: unknown } } | null)?.assistants);

  // A check of ongoing work: only the question the check asked, while the work is still there and repeats.
  const checkOf = chat.prompt_id && tavoBeta(env) && rows.find((r) => r.role === "user")?.id === question.id ? chat.prompt_id : null;
  const { data: work } = checkOf ? await admin.from("assistant_scheduled_prompts").select("id, every_unit").eq("id", checkOf).eq("user_id", row.user_id).maybeSingle() : { data: null };

  const tokenFor = () => (env.JWT_SECRET ? personToken(env.JWT_SECRET, row.user_id) : local.actorToken);
  const firstToken = tokenFor();
  if (!firstToken) throw new HttpError(409, PRESENCE_PAUSE);
  let current = { member, company, access, readOnly };
  const skillDb = aiChatClient(env, firstToken);
  const skills = await assistantSkillCatalog(skillDb, row.company_id, company.settings, question.text).catch(() => []);
  const turn: Turn = {
    env,
    admin,
    ctx: {
      db: aiChatClient(env, firstToken),
      env,
      userId: row.user_id,
      companyId: row.company_id,
      timezone: company.timezone,
      country: company.country,
      role: member.role,
      permissions: member.permissions,
      access: null,
      origin: payload.origin,
      assistants: { enabled: company.enabled, read_only: readOnly },
      chatFiles: history.filter((r) => r.role === "user").flatMap((r) => r.files ?? []),
      ...(skills.length ? { chatSkills: skills } : {}),
      ...(web ? { chatWeb: web } : {}),
      ...(memoryHere(company.settings) ? { chatMemory: { chatId: row.chat_id } } : {}),
      ...(payload.ongoing === true && !chat.chat_message && tavoBeta(env) ? { chatOngoing: chat.bot_id === chat.id ? { bot: chat.id, mayAuto: autoLevel(limit) !== null } : {} } : {}),
      ...(work?.every_unit ? { chatCheck: { promptId: work.id, chatId: row.chat_id, unattended: payload.unattended === true, ...(chat.bot_id ? { bot: chat.bot_id } : {}) } } : {}),
    },
    access,
    limit,
    locale: payload.locale ?? "en",
    readOnly,
    model,
    thinking: payload.thinking,
    services,
    history,
    answer,
    emit: (event) => publish(local, event),
    stopped: local.stop.signal,
    ...(payload.plan ? { plan: true } : {}),
    ...(chat.bot_id === chat.id ? { lasting: true } : {}),
    ...(chat.bot_id ? { fromBot: true } : {}),
    ...(/^\/compact(?:\s+|$)/i.test((history.at(-1)?.text ?? "").trim()) ? { compactNow: true } : {}),
    web,
    webRead: alreadyRead,
  };
  const boardProjectId = boardProjectMentioned(history);
  turn.ctx.chatProject = chatProjectFor(turn.ctx, row.chat_id, answer.id, row.id, boardProjectId, buildingWebsite(answer.steps));

  const control: RunControl = {
    id: row.id,
    durableIdentity: Boolean(env.JWT_SECRET),
    ...(local.presence ? { presence: local.presence.signal } : {}),
    handoff: local.handoff.signal,
    beforeRound: async (turnNow, checkBudget) => {
      const freshMember = await memberNow(admin, row.company_id, row.user_id);
      const freshCompany = await companyOf(admin, row.company_id);
      const freshLimit = freshCompany.limitFor(freshMember.role);
      if (!freshCompany.enabled || freshLimit === "off") throw new HttpError(403, msg("Crewtavo's AI isn't turned on for your role anymore."));
      current = { member: freshMember, company: freshCompany, access: chatAccessFor(payload.access as ChatAccess, freshMember.role, freshMember.permissions, freshCompany.readOnly, freshLimit), readOnly: freshCompany.readOnly || freshLimit === "read" };
      turnNow.ctx.role = freshMember.role;
      turnNow.ctx.permissions = freshMember.permissions;
      turnNow.access = current.access;
      turnNow.limit = freshLimit;
      if (turnNow.ctx.chatOngoing?.bot) turnNow.ctx.chatOngoing = { bot: turnNow.ctx.chatOngoing.bot, mayAuto: autoLevel(freshLimit) !== null };
      turnNow.readOnly = current.readOnly;
      turnNow.ctx.assistants = { enabled: freshCompany.enabled, read_only: current.readOnly };
      // Memory turned off while it works: the memory tools aren't offered from the next round.
      if (!memoryHere(freshCompany.settings)) delete turnNow.ctx.chatMemory;
      const token = tokenFor();
      if (!token) throw new HttpError(409, PRESENCE_PAUSE);
      turnNow.ctx.db = aiChatClient(env, token);
      // What was sent while the run worked is taken at this next step: it's already a message in
      // the chat, so carrying the run to another server loses none of it.
      const known = new Set(turnNow.history.map((message) => message.id));
      const sent = await admin.from("assistant_messages").select("*").eq("chat_id", row.chat_id).eq("role", "user").gt("created_at", question.created_at).order("created_at").order("id");
      if (sent.error) throw new Error(sent.error.message);
      for (const message of sent.data as unknown as MessageRow[]) {
        if (known.has(message.id)) continue;
        turnNow.history.push(message);
        // A link typed in it may be read, as one typed in the question may.
        for (const link of typedLinks(message.text)) turnNow.web?.urls.add(linkKey(link));
      }
      turnNow.ctx.chatFiles = turnNow.history.filter((message) => message.role === "user").flatMap((message) => message.files ?? []);
      if (checkBudget && model.service !== "plan") await holdToBudget(admin, row.company_id, row.user_id);
    },
    noteCost: async (cost) => {
      local.row.cost_usd = numeric(local.row.cost_usd) + cost;
      await noteFailedWrite(admin.from("assistant_runs").update({ cost_usd: local.row.cost_usd, updated_at: new Date().toISOString() } as never).eq("id", row.id), "write down an assistant run's cost", { run_id: row.id });
    },
    noteRound: async (rounds) => {
      local.row.rounds = Math.max(local.row.rounds, rounds);
      await noteFailedWrite(admin.from("assistant_runs").update({ rounds: local.row.rounds, updated_at: new Date().toISOString() } as never).eq("id", row.id), "write down an assistant run's rounds", { run_id: row.id });
    },
    state: runStateOf(row),
    noteState: async (change) => {
      const state = { ...runStateOf(local.row), ...change };
      local.row.run_state = state;
      await noteFailedWrite(admin.from("assistant_runs").update({ run_state: state as never, updated_at: new Date().toISOString() } as never).eq("id", row.id), "write down an assistant run's working state", { run_id: row.id });
      publishRun(local);
    },
  };
  local.control = control;
  turn.run = control;
  return turn;
}

/** The run's work itself. carryOn saves every round; this only decides what its return means. */
async function execute(env: Env, local: LocalRun, actorToken: string | null): Promise<void> {
  if (local.stop.signal.aborted) {
    await finishRun(env, local, "stopped", null);
    return;
  }
  // Started with nobody there (a scheduled prompt) where this Crewtavo can't sign in as the person:
  // it waits for them, as a run whose page was closed does, and carries on when they open the chat.
  if (!env.JWT_SECRET && !actorToken) {
    await finishRun(env, local, "paused", PRESENCE_PAUSE);
    return;
  }
  const turn = await turnForRun(env, local, actorToken);
  publishRun(local);
  // Picked up on another server after its OKs were applied, a decide run carries on from there.
  if (local.row.kind === "decide" && awaitsDecision(turn.answer)) await decide(turn, new Set(local.payload.approved ?? []), true, local.payload.answers ?? {});
  else await carryOn(turn);

  if (local.control?.halted === "handoff") {
    await releaseForHandoff(env, local);
    return;
  }
  if (local.control?.halted === "presence") {
    await finishRun(env, local, "paused", PRESENCE_PAUSE);
    return;
  }
  if (local.stop.signal.aborted) {
    await finishRun(env, local, "stopped", null);
    return;
  }
  if (turn.answer.state === "failed") {
    await finishRun(env, local, "failed", null);
    return;
  }
  // A waiting answer has no model work left in this run: the person's OK starts a decide run.
  await finishRun(env, local, "done", null);
}

async function releaseForHandoff(env: Env, local: LocalRun): Promise<void> {
  await noteFailedWrite(
    adminClient(env).from("assistant_runs").update({ lease_owner: null, lease_until: new Date().toISOString(), updated_at: new Date().toISOString() } as never).eq("id", local.row.id).eq("lease_owner", SERVER_ID).eq("status", "running"),
    "hand an assistant run back",
    { run_id: local.row.id },
  );
  local.row.lease_owner = null;
}

async function finishRun(env: Env, local: LocalRun, status: ChatRun["status"], pauseReason: string | null): Promise<void> {
  const now = new Date().toISOString();
  const { data, error } = await adminClient(env)
    .from("assistant_runs")
    .update({ status, pause_reason: pauseReason, lease_owner: null, lease_until: null, updated_at: now, ...(status === "paused" ? {} : { ended_at: now }) } as never)
    .eq("id", local.row.id)
    .eq("lease_owner", SERVER_ID)
    .eq("status", "running")
    .select("*");
  if (error) {
    reportError(new Error(`Couldn't finish an assistant run: ${error.message}`), { run_id: local.row.id, status });
  } else if (data?.[0]) {
    local.row = data[0] as unknown as RunRow;
    // A check of ongoing work that came to nothing new isn't told, whether or not they're looking.
    const quiet = local.payload.unattended === true && (await quietCheck(adminClient(env), local.row, status).catch(() => false));
    if (!quiet && Date.now() - local.lastSeen > UNSEEN_MS) {
      await tellRunStopped(adminClient(env), local.row, status).catch((problem) => reportError(problem, { feature: "assistant_run", run: local.row.id }));
    }
  } else {
    Object.assign(local.row, { status, pause_reason: pauseReason, lease_owner: null, lease_until: null, updated_at: now });
  }
  publishRun(local);
}

/** A failure before or outside carryOn: the answer can't stay 'working' forever, so say it failed. */
async function finishAnswerFailed(env: Env, local: LocalRun, error: unknown): Promise<void> {
  const admin = adminClient(env);
  await noteFailedWrite(admin.from("assistant_messages").update({ state: "failed", pending: null } as never).eq("id", local.row.answer_id).eq("state", "working"), "mark an assistant answer failed", { run_id: local.row.id });
  await finishRun(env, local, "failed", null);
  publish(local, { type: "error", message: error instanceof HttpError ? error.message : msg("Something went wrong. Try again.") });
}
