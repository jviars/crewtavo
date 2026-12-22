/**
 * Crewtavo's own AI chat (the Assistant page, and its panel beside a record): what the person lets
 * it do in a chat, the models it can answer with, and what a message carries. The API
 * (routes/assistant.ts, services/assistantChat.ts) and the page share these.
 *
 * Whatever is chosen, it never does more than the person's own role allows (it runs as them), nor
 * past the limit an owner or admin set for their role (AiLimit), and an owner or admin can keep it
 * to looking things up, or turn it off, for everyone under Settings → AI assistants.
 */
import { msg } from "./i18n";
import { ongoingRunsFreely, WATCH_TOOL } from "./ongoing";
import { isMoneyArea, type AiLimit, type AssistantArea } from "./assistants";
import type { Role } from "./roles";
import type { Deck } from "./slides";

/**
 * How far it goes on its own. Look only offers it nothing that changes; Ask first puts every change
 * in front of the person to OK; Make changes asks only before deleting or anything with money;
 * chosen areas change there and ask about the rest; Full access asks only before sending a
 * campaign (chatAlwaysAsks). Below Full access, what reaches people outside the business waits too.
 * Whatever the level, the database holds the chat to the guards it holds every AI to: it sends
 * nothing to an address an AI put on file, and a rule that emails or texts clients is turned on by
 * a person (20261203100300_ai_chat_guards.sql).
 */
export type ChatLevel = "read" | "ask" | "changes" | "areas" | "full";
export const CHAT_LEVELS: readonly ChatLevel[] = ["read", "ask", "changes", "areas", "full"];
export interface ChatAccess {
  level: ChatLevel;
  /** What it changes without asking when the level is "areas". */
  areas: AssistantArea[];
}
export const DEFAULT_CHAT_ACCESS: ChatAccess = { level: "ask", areas: [] };

/** The levels a role's limit (assistants.ts AiLimit) leaves in the chat, the highest last. Under Make changes, chosen areas leave money out. */
export const CHAT_LEVELS_UNDER: Record<AiLimit, readonly ChatLevel[]> = {
  off: [],
  read: ["read"],
  ask: ["read", "ask"],
  changes: ["read", "ask", "areas", "changes"],
  full: ["read", "ask", "areas", "changes", "full"],
};

/**
 * Tavo's memory (public.assistant_memories): what a chat's remember and forget change. It isn't one of
 * the areas a person picks for the chat or for an assistant they connect (ASSISTANT_AREAS): it's only
 * in Tavo's own chat, and every role there may keep its own memories. A personal one follows the
 * person's level like any change but isn't held to the areas they picked; a company one always waits
 * for an OK (chatAlwaysAsks).
 */
export const MEMORY_AREA = "memory";
/**
 * The work Tavo keeps up between chats (core ongoing.ts): like its memory, only in Tavo's own chat and
 * every role's own. Which of its changes run as they're asked for, and where, is ongoingRunsFreely's
 * to say; the rest wait for an OK, Full access too.
 */
export const ONGOING_AREA = "ongoing";
/** What a tool in Tavo's chat changes: one of the areas, its memory, or its ongoing work. */
export type ChatArea = AssistantArea | typeof MEMORY_AREA | typeof ONGOING_AREA;
/** The tools that change Tavo's memory. */
export const MEMORY_TOOLS: readonly string[] = ["remember", "forget"];
/** The longest one memory may be, as the database holds it. */
export const MEMORY_CHARS = 500;
/** The most memories one person keeps, and one business keeps for everyone: the database holds both. */
export const MEMORIES_MOST = 100;
/** How much of Tavo's memory goes with a question, at most; past it the oldest are left out. */
export const MEMORY_NOTE_CHARS = 4000;

/** Whether a business has Tavo's memory on (companies.settings.assistants.memory): on unless an owner or admin turned it off. */
export function memoryOn(assistants: { memory?: unknown } | null | undefined): boolean {
  return assistants?.memory !== false;
}

/** Whether a change it makes runs straight away; otherwise it waits in "Needs your OK". */
export function runsWithoutAsking(access: ChatAccess, area: ChatArea, deleting = false): boolean {
  // The person's own memory runs at any level that changes things on its own, whichever areas they picked.
  if (area === MEMORY_AREA) return !deleting && (access.level === "full" || access.level === "changes" || access.level === "areas");
  if (area === ONGOING_AREA) return false;
  if (access.level === "full") return true;
  if (access.level === "changes") return !deleting && !isMoneyArea(area);
  if (access.level === "areas") return !deleting && access.areas.includes(area);
  return false;
}

/**
 * Changes that reach someone outside the business, or the public: sending to a client (answering
 * their request to move a visit emails them), posting, inviting someone, and turning a rule on (from
 * then on it acts by itself). So do the words clients read on what's sent to them later and on the
 * business's public forms: document terms, contract sections, booking forms, and the company's name
 * and contact details (CLIENT_FACING_DETAILS), whose email is the reply-to on every quote and
 * invoice. Below Full access they wait for an OK whatever the level lets it change on its own, so
 * nothing an AI read somewhere goes out, or into what goes out, without the person seeing it.
 */
export const CHAT_REACHES_OUT: readonly string[] = [
  "send_quote", "send_invoice", "send_reminders", "send_campaign", "request_review", "request_referral", "reply_to_review", "create_social_post", "invite_person",
  "answer_change_request", "save_document_template", "save_contract_section", "save_booking_form",
  "send_campaign_post", "send_campaign_postcards", "send_campaign_email",
  // The team reads it as the person's own words, and it can't be taken back once they have.
  "post_team_chat",
  // A sub hears at once: an offer, a change to one, one withdrawn, and their work marked paid.
  "offer_to_sub", "mark_sub_paid",
  // The crews and subs on it are told to go as it's made.
  "schedule_storm",
];
/** Of update_company_settings, what clients see: on every quote, invoice and email, and as where their replies go. */
export const CLIENT_FACING_DETAILS: readonly string[] = ["name", "phone", "email", "website", "address"];
/** What waits for an OK even at Full access: a campaign goes to many clients at once, and can't be taken back. */
export const FULL_ACCESS_ASKS: readonly string[] = ["send_campaign", "send_campaign_post", "send_campaign_postcards", "send_campaign_email"];
export function chatAlwaysAsks(level: ChatLevel, tool: string, input: unknown): boolean {
  const given = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  // A company memory is read by everyone at the business with every question they ask, so saving or
  // forgetting one waits for an OK at every level, Full access too. Forget names only a memory's id:
  // the API reads which kind it is and passes it as `scope`, and one it couldn't read waits too.
  if (MEMORY_TOOLS.includes(tool)) return given.scope !== "personal";
  // A rule that asks Tavo runs an AI by itself, on the company's key, from then on. Stopping one doesn't.
  if (tool === WATCH_TOOL) return !ongoingRunsFreely(tool, input);
  // A plan bills by itself from then on, and may charge a card the client saved.
  if (tool === "change_membership" && (given.change === "add to plan" || given.change === "renew again")) return true;
  if (level === "full") return FULL_ACCESS_ASKS.includes(tool);
  return (
    CHAT_REACHES_OUT.includes(tool) ||
    (tool === "save_automation" && given.enabled === true) ||
    // Each is one part of a tool whose every day use goes ahead: deleting a trip, and recording what work on a machine cost.
    (tool === "save_trip" && given.delete === true) ||
    (tool === "log_equipment" && given.cost !== undefined) ||
    // A storm's depth can change what visits already made will bill, and a snow customer's prices and messages act on every storm after.
    tool === "save_snowfall" ||
    (tool === "save_snow_customer" && (given.stop === true || given.tell_client === true || given.storm_prices !== undefined || given.standard_prices === true)) ||
    // Billing many jobs only makes drafts, unless it's told to send them too.
    (tool === "invoice_jobs" && given.send === true) ||
    // Nothing is emailed by it, but the business's own rules can answer an invoice that's marked sent.
    (tool === "update_invoice" && given.status === "sent") ||
    (tool === "update_company_settings" && CLIENT_FACING_DETAILS.some((field) => Object.hasOwn(given, field)))
  );
}

/**
 * What a change to the schedule may have Crewtavo tell clients by itself: the events (core
 * automations.ts) a rule of the business's can answer with an email or a text. `asks` is whether, with
 * such a rule on, the change waits for an OK below Full access: when it goes to many clients, or says
 * a crew is on its way or a visit is off. One visit booked or moved to the day they said doesn't: that
 * is what they asked for, and the message says no more than that. Nor does a visit marked started or
 * done, or a job marked complete, which is their own tap in the app. Their cards still say the client
 * is told. What a visit's end sets off besides, by finishing its job, is the server's to look up
 * (finishesVisit).
 */
export function scheduleTells(tool: string, input: unknown): { verbs: readonly string[]; asks: boolean } {
  const given = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  // A task or an event has no client, and one with no day yet isn't booked.
  if (tool === "create_visit") return { verbs: given.date && given.kind !== "task" && given.kind !== "event" ? ["visit.scheduled"] : [], asks: false };
  if (tool === "bulk_visits") return { verbs: ["visit.scheduled"], asks: true };
  if (tool === "schedule_storm") return { verbs: ["snow.scheduled", "visit.scheduled"], asks: true };
  if (tool === "delete_visit") return { verbs: ["visit.cancelled"], asks: true };
  if (tool === "rain_day" || tool === "move_visits" || tool === "organize_route" || tool === "undo_route") return { verbs: given.save === false ? [] : ["visit.rescheduled"], asks: true };
  if (tool === "update_visit" || tool === "mark_my_visit") {
    if (given.status === "en_route") return { verbs: ["visit.en_route"], asks: true };
    if (given.status === "cancelled" || given.status === "unscheduled" || given.date === null) return { verbs: ["visit.cancelled"], asks: true };
    if (given.status === "in_progress") return { verbs: ["visit.started"], asks: false };
    if (given.status === "completed") return { verbs: ["visit.completed"], asks: false };
    if (given.date !== undefined || given.start_time !== undefined) return { verbs: ["visit.scheduled", "visit.rescheduled"], asks: false };
  }
  if (tool === "update_job" && (given.status === "completed" || given.status === "requires_invoicing")) return { verbs: ["job.completed"], asks: false };
  // Joining a plan makes its job, and ending one stops it. What a renewal sends comes later, from the hourly run.
  if (tool === "change_membership") return { verbs: given.change === "add to plan" ? ["membership.started", "job.created"] : given.change === "end today" ? ["membership.ended"] : [], asks: true };
  return { verbs: [], asks: false };
}

/** How a change ends a visit, if it does: done, or off. Either can finish the visit's job, and a business may ask for a review then. */
export function finishesVisit(tool: string, input: unknown): "done" | "off" | null {
  const { status } = (input && typeof input === "object" ? input : {}) as { status?: unknown };
  if (tool === "delete_visit") return "off";
  if (tool !== "update_visit" && tool !== "mark_my_visit") return null;
  return status === "completed" ? "done" : status === "cancelled" ? "off" : null;
}

/** A change told to work out its plan and save nothing: it only looks, so it needs no OK. */
export function onlyShows(tool: string, input: unknown): boolean {
  return (tool === "move_visits" || tool === "organize_route") && Boolean(input) && typeof input === "object" && (input as { save?: unknown }).save === false;
}

/**
 * The level a bot on Auto may go up to: the highest its person's role is allowed in the chat. None
 * where the business has the AI ask that role before every change.
 */
export function autoLevel(limit: AiLimit): ChatLevel | null {
  const highest = CHAT_LEVELS_UNDER[limit].at(-1);
  return highest === "changes" || highest === "full" ? highest : null;
}

/**
 * What gets a card on Auto too, whatever they wrote: what the public or the team reads, a price offered
 * to a sub, a storm that sends crews out, a plan that bills by itself, who can get into the business and
 * what they can do there, rules that act by themselves from then on, the business's own settings, and
 * what can't be put back or comes in by the hundred. A campaign always asks everywhere (chatAlwaysAsks).
 */
const AUTO_ASKS: { areas: readonly string[]; tools: readonly string[] } = {
  areas: ["team", "automations", "company"],
  tools: ["create_social_post", "reply_to_review", "merge_clients", "import_clients", "import_schedule", "post_team_chat", "offer_to_sub", "schedule_storm", "change_membership", "delete_draft", "delete_expense"],
};

/**
 * Whether a bot on Auto may make this change without a card, once a second look has found it's
 * plainly what its person asked for (the API's assistantAuto.ts). Its own work and memory have their
 * own rules (ongoingRunsFreely), and Auto itself is never turned on this way.
 */
export function autoCouldMake(level: ChatLevel | null, change: { tool: string; area: ChatArea; deleting: boolean; input: unknown }): boolean {
  if (!level || change.area === MEMORY_AREA || change.area === ONGOING_AREA) return false;
  if (AUTO_ASKS.areas.includes(change.area) || AUTO_ASKS.tools.includes(change.tool)) return false;
  // What a roof estimate leaves off, and who's to see that, is the person's to say (the API's leftOff.ts).
  if (change.tool === "send_quote" && change.input && typeof change.input === "object" && ("left_off" in change.input || "warnings" in change.input)) return false;
  return runsWithoutAsking({ level, areas: [] }, change.area, change.deleting) && !chatAlwaysAsks(level, change.tool, change.input);
}

/** How long it thinks before answering. */
export type ChatThinking = "off" | "standard" | "extended";
export const CHAT_THINKING: readonly ChatThinking[] = ["off", "standard", "extended"];

/** "plan": the person's own ChatGPT plan (Apps → ChatGPT), which answers only their own chats. */
export type ChatService = "claude" | "chatgpt" | "openrouter" | "vercel" | "ollama" | "plan";
export interface ChatModel {
  id: string;
  service: ChatService;
  name: string;
  about: string;
  /** OpenRouter's and Vercel AI Gateway's models, which come from many makers: who made it, how much conversation it takes (tokens), and its price in US dollars per million tokens read and written (null where OpenRouter picks the model, and the price with it; left out where nothing is billed by the token, as with Vercel kept to Token Pass). */
  maker?: string;
  context?: number;
  price?: { in: number; out: number } | null;
  /** Vercel AI Gateway's: Vercel Token Pass, a flat monthly plan, covers it. */
  pass?: true;
  /** What it can't be given with a question. Left out, it takes photos and PDFs both, as Claude's and OpenAI's models do. */
  cant?: Array<"photos" | "pdfs">;
  /** A name the company gave a model (an alias, "alias:<key>"): the real model behind it. The chat shows only the name. */
  target?: { id: string; name: string };
  /** The ids of the models it took over from (an earlier Sonnet, for Sonnet): somebody who had picked one of those is on this one now. */
  replaces?: string[];
}

/** Ollama's models are kept as "ollama:" and the name Ollama gives them ("ollama:qwen3:8b"), since those names look like anyone's. */
export const OLLAMA_MODEL = "ollama:";
export const isOllamaModel = (id: string | null | undefined): boolean => typeof id === "string" && id.startsWith(OLLAMA_MODEL);
/** A ChatGPT plan's models are kept as "plan:" and OpenAI's slug ("plan:gpt-6.1-sol"), apart from the same model on the company's key. */
export const PLAN_MODEL = "plan:";
export const isPlanModel = (id: string | null | undefined): boolean => typeof id === "string" && id.startsWith(PLAN_MODEL);
/** Vercel AI Gateway's models are kept as "vercel:" and Vercel's own id ("vercel:zai/glm-5.3"), which would else read as OpenRouter's. */
export const VERCEL_MODEL = "vercel:";
export const isVercelModel = (id: string | null | undefined): boolean => typeof id === "string" && id.startsWith(VERCEL_MODEL);
/** OpenRouter's models are "maker/model"; Claude's and OpenAI's own ids never hold a slash. */
export const isRouterModel = (id: string | null | undefined): boolean => typeof id === "string" && id.includes("/") && !isOllamaModel(id) && !isPlanModel(id) && !isVercelModel(id);

/** The most of a question its chat is named by. */
const CHAT_TITLE_CHARS = 80;
/**
 * What a chat is called until its person renames it: the ask itself, which is the first line of the
 * question. What's pasted under it (a list of contacts, an email) isn't part of the name, nor is the
 * "/plan" or "/research" it was sent with. A long line is named by its first sentence, or ends at a whole word.
 */
export function chatTitle(text: string): string {
  const line = text.replace(/^\s*\/(?:plan|research|walk|design)(?=\s)/i, "").split("\n").map((l) => l.replace(/\s+/g, " ").trim()).find(Boolean) ?? text.trim();
  const named = line.replace(/\s*:$/, "");
  const name = named.charAt(0).toUpperCase() + named.slice(1);
  const sentence = name.length > CHAT_TITLE_CHARS / 2 ? /^.{12,80}?[.?!](?= [A-ZÁÉÍÓÚÑ¿¡])/u.exec(name)?.[0].replace(/\.$/, "") : null;
  if (sentence) return sentence;
  if (name.length <= CHAT_TITLE_CHARS) return name;
  const cut = name.slice(0, CHAT_TITLE_CHARS);
  const space = cut.lastIndexOf(" ");
  return `${(space > CHAT_TITLE_CHARS / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.-]+$/, "")}…`;
}

/**
 * A photo or file sent with a question (assistant_messages.files). It's stored in the person's own
 * folder, <company>/ai-chat/<user>/, which only they read; the AI is shown it with the question.
 */
export interface ChatFile {
  path: string;
  name: string;
  type: string;
  size: number;
  /** For a file an answer made: the message sent while it worked that it was made after, if one was (answerTurns). */
  after?: string;
}
/** The most sent with one question, and the largest each may be (a photo is shrunk before it's stored). */
export const CHAT_FILES_MOST = 6;
export const CHAT_FILE_BYTES = 10 * 1024 * 1024;
export const CHAT_PHOTO_TYPES: readonly string[] = ["image/jpeg", "image/png", "image/gif", "image/webp"];
/** Files read as words, by their ending: a browser's own guess at a type differs from one computer to the next. */
export const CHAT_TEXT_ENDINGS: readonly string[] = ["txt", "md", "csv", "tsv", "json", "xml", "html", "log", "yaml", "yml"];
export type ChatFileKind = "photo" | "pdf" | "text" | "sheet" | "doc";
const ending = (name: string) => (name.includes(".") ? name.split(".").pop()!.toLowerCase() : "");
/** The types spreadsheets and Word documents come with, or none at all (the ending decides then). */
export const CHAT_SHEET_TYPES: readonly string[] = ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"];
export const CHAT_DOC_TYPES: readonly string[] = ["application/vnd.openxmlformats-officedocument.wordprocessingml.document"];
/**
 * What a file is to the chat, by its type and name; null for one it can't take (a video, an old
 * .xls or .doc). Spreadsheets and Word documents are read into words on the server's own thread
 * before the AI sees them, so every model takes them.
 */
export function chatFileKind(file: { name: string; type: string }): ChatFileKind | null {
  if (CHAT_PHOTO_TYPES.includes(file.type)) return "photo";
  if (file.type === "application/pdf" || (!file.type && ending(file.name) === "pdf")) return "pdf";
  if (CHAT_TEXT_ENDINGS.includes(ending(file.name)) && !file.type.startsWith("image/") && !file.type.startsWith("video/") && !file.type.startsWith("audio/")) return "text";
  if (CHAT_SHEET_TYPES.includes(file.type) || ending(file.name) === "xlsx") return "sheet";
  if (CHAT_DOC_TYPES.includes(file.type) || ending(file.name) === "docx") return "doc";
  return null;
}
/**
 * chatFileKind as one install takes it: spreadsheets and Word documents come with the Tavo beta
 * switch (they're its files phase), so with it off they're refused as before.
 */
export function chatFileKindFor(file: { name: string; type: string }, office: boolean): ChatFileKind | null {
  const kind = chatFileKind(file);
  return kind === "sheet" || kind === "doc" ? (office ? kind : null) : kind;
}
/** Whether a model can be given a file of this kind. Every model reads words, and a spreadsheet or Word file is words by the time it does. */
export const modelTakes = (model: Pick<ChatModel, "cant"> | null | undefined, kind: ChatFileKind): boolean => kind === "text" || kind === "sheet" || kind === "doc" || !model?.cant?.includes(kind === "photo" ? "photos" : "pdfs");

/**
 * Who may search the web in the chat, set by an owner or admin (companies.settings.assistants.web_search,
 * decision 8): "everyone" (the default), "office" (owners, admins and the office) or "off". Searching
 * costs the business a little each time, so it can be kept to the people who need it.
 */
export type ChatWebSearch = "everyone" | "office" | "off";
export function webSearchFor(assistants: { web_search?: unknown } | null | undefined, role: Role): boolean {
  const set = assistants?.web_search;
  if (set === "off") return false;
  if (set === "office") return role === "owner" || role === "admin" || role === "office";
  return role !== "subcontractor";
}

/** The models an owner or admin keeps everyone's chats to (companies.settings.assistants.models, a list of model ids); null for every model. */
export function chatModelsAllowed(assistants: { models?: unknown } | null | undefined): string[] | null {
  const list = Array.isArray(assistants?.models) ? assistants.models.filter((id): id is string => typeof id === "string" && id.length > 0 && id.length <= 160).slice(0, 500) : [];
  return list.length ? list : null;
}

/**
 * The company's own names for models (companies.settings.assistants.aliases), set by an owner or
 * admin: with any, the chat offers these names and nothing else. Each person's pick is kept as the
 * name ("alias:<key>"), so pointing a name at another model moves everyone at once.
 */
export interface ChatAlias {
  /** Made when the name is added and kept when it's renamed. */
  key: string;
  name: string;
  about: string;
  /** The real model's id. */
  model: string;
}
export const ALIAS_MODEL = "alias:";
export const CHAT_ALIASES_MOST = 12;
export function chatAliases(assistants: { aliases?: unknown } | null | undefined): ChatAlias[] {
  const list = Array.isArray(assistants?.aliases) ? (assistants.aliases as Array<Partial<Record<keyof ChatAlias, unknown>> | null>) : [];
  const keys = new Set<string>();
  return list
    .flatMap((a) => {
      const text = (v: unknown, most: number) => (typeof v === "string" && v.trim().length <= most ? v.trim() : null);
      const key = typeof a?.key === "string" && /^[a-z0-9-]{1,40}$/.test(a.key) ? a.key : null;
      const name = text(a?.name, 40);
      const model = text(a?.model, 160);
      if (!key || !name || !model || keys.has(key)) return [];
      keys.add(key);
      return [{ key, name, about: text(a?.about, 120) ?? "", model }];
    })
    .slice(0, CHAT_ALIASES_MOST);
}

/** The kinds of Claude model it offers, best first, and what each is for in the menu. */
export const CLAUDE_LINES = [
  { line: "opus", about: msg("Best for big jobs: quotes, reports, setting things up") },
  { line: "sonnet", about: msg("Quick and capable, for most asks") },
  { line: "haiku", about: msg("Fastest, for quick look-ups") },
] as const;
const claudeModel = (at: number, id: string, name: string, replaces?: string[]): ChatModel => ({ id, service: "claude", name, about: CLAUDE_LINES[at]!.about, ...(replaces ? { replaces } : {}) });
/**
 * The Claude models this version of Crewtavo was made with. The menu goes by Anthropic's own list for
 * the key (the API's integrations/claudeModels.ts) and by these only when that can't be read.
 * ChatGPT's come from the company's key (Apps → ChatGPT).
 */
export const CLAUDE_CHAT_MODELS: readonly ChatModel[] = [
  claudeModel(0, "claude-opus-5-6", "Opus 5.6", ["claude-opus-5-5"]),
  claudeModel(1, "claude-sonnet-5-6", "Sonnet 5.6", ["claude-sonnet-5-5"]),
  claudeModel(2, "claude-haiku-5-5", "Haiku 5.5"),
];
/** Those before them that still answer, for a chat, a company's list or a name of its own that has one. */
export const EARLIER_CLAUDE_CHAT_MODELS: readonly ChatModel[] = [claudeModel(0, "claude-opus-5-5", "Opus 5.5"), claudeModel(1, "claude-sonnet-5-5", "Sonnet 5.5")];
export const DEFAULT_CLAUDE_CHAT_MODEL = "claude-sonnet-5-6";

/** What to call the model an answer was written by, once the menu no longer has it: "claude-sonnet-5-5" is Sonnet 5.5. Any other is called by its id. */
export function modelNameOf(id: string): string {
  const claude = /^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?=-|$)/.exec(id);
  return claude ? `${claude[1]![0]!.toUpperCase()}${claude[1]!.slice(1)} ${claude[2]}${claude[3] ? `.${claude[3]}` : ""}` : id;
}

/** The model a person picked, among those offered now: that one, or the one that took over from it. */
export const pickedModel = (offered: readonly ChatModel[], id: string | null | undefined): ChatModel | undefined =>
  id ? (offered.find((m) => m.id === id) ?? offered.find((m) => m.replaces?.includes(id))) : undefined;

/** What the person had open when they asked ("Job #1042 · Smith roof repair"). */
export type ChatContextKind = "job" | "client" | "quote" | "invoice" | "request";
export interface ChatContext {
  kind: ChatContextKind;
  id: string;
  label: string;
}

/** A tool it used while answering, as the page lists them ("Looked at the schedule"). */
export interface ChatFileEdit {
  file_id: string;
  path: string;
  previous_path?: string | null;
  action: "create" | "write" | "edit" | "move" | "delete" | "restore";
  version: number;
  added: number;
  removed: number;
  /** The design it draws on a board, so the page can name the design and open it rather than show a file's path. */
  frame?: { id: string; project_id: string; title: string; kind: string } | null;
}

export interface ChatStep {
  tool: string;
  /** The model call it came from, so a resumed run doesn't show the same step twice. */
  call_id?: string;
  label: string;
  ok: boolean;
  /** It changed something (rather than looked something up). */
  changed?: boolean;
  /** Crewtavo stopped while it ran, so whether the change happened is uncertain. */
  uncertain?: boolean;
  /** A project file this step wrote, for the edits list and diff under the answer. */
  file_edit?: ChatFileEdit;
  /** The board, website or campaign this step made or started: where the rest of the answer draws and writes. */
  project_id?: string;
  /** How many characters of the answer were written when this step was done (the Tavo beta), so what was said on the way can be told from the answer itself (answerPieces). */
  at?: number;
  /** What a read-only helper did for an ask_helper step: its answer and its own steps. */
  helper_answer?: string;
  helper_steps?: ChatStep[];
}

/** The board (or website, or campaign) an answer last drew a design on, if it drew any. */
export const drawnOn = (answer: { steps?: ChatStep[] | null } | null | undefined): string | null =>
  (answer?.steps ?? []).filter((step) => step.ok && step.file_edit?.frame && step.file_edit.action !== "delete").at(-1)?.file_edit?.frame?.project_id ?? null;

/** A change it wants to make, shown in "Needs your OK" until the person decides. */
export interface ChatChange {
  id: string;
  tool: string;
  /** What kind of change it is ("Scheduled a visit" as "Schedule a visit"). */
  label: string;
  /** Its own words for exactly what it will do. */
  summary: string;
  /** The details it would be made with, as label and value. */
  details: Array<[string, string]>;
  state: "waiting" | "done" | "skipped" | "failed";
  /** Why it failed, when it did. */
  note?: string;
  /** In a bot's conversation, why a skipped one was when nobody pressed Skip: a newer card took its place, or it waited too long. */
  why?: "replaced" | "expired";
  /** When it was decided, where that was after the conversation had gone on: what a bot is told of next. */
  settled_at?: string;
  /** Made without a card, on a bot its person has on Auto: what they wrote asked for just this. */
  auto?: true;
  /** Asked for once something from the web, a stored file or clients' messages were in the conversation: only its button can OK it, never a written yes. */
  outside?: true;
  /** How much of the answer was written when it was asked for, as a step's (ChatStep.at): a skipped one leaves no step. */
  at?: number;
  /** The arguments a campaign send would run with, so the review can show exactly what goes out (only those tools carry one). */
  input?: Record<string, unknown>;
}

/** What the person answers to one question in Tavo's card: option labels or their own words, or a skip and why. */
export interface ChatQuestionReply {
  picks?: string[];
  other?: string;
  skipped?: boolean;
  reason?: string;
}

/** A question Tavo asks while it works. The card's options are its own; "Type another" and a skipped reason are the person's. */
export interface ChatQuestion {
  id: string;
  /** The tool call whose questions these are. */
  call_id: string;
  question: string;
  options: Array<{ label: string; description?: string }>;
  multi_select: boolean;
  /** Its answer is an action on the open board rather than a choice in this card. */
  on_board?: boolean;
  /** The board that action belongs to, when Crewtavo knows it, so the card can open it. */
  board_id?: string;
  state: "waiting" | "answered" | "skipped";
  /** The option labels picked, or what the person typed. */
  answer?: string[];
  /** Why it was skipped, when they said. */
  reason?: string;
}

/** What it thought before answering, folded under "Thought for 12s": the service's summary of it, and how long. */
export interface ChatThought {
  text: string;
  ms: number;
}

/**
 * A page on the web an answer says it used (assistant_messages.sources): the search found it or the
 * person linked it, and it was read or cited. In the answer the page is a numbered chip in the
 * order it was first linked, and the chips are listed under it.
 */
export interface ChatSource {
  url: string;
  title: string | null;
  /** The site's name for the chips (the link's host). */
  host: string;
}
/** The host a source's chips name, www dropped. */
export const sourceHost = (url: string): string => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
};
/** Markdown links in an answer's words, in the order they first appear: [text](https://…) out on the web. */
export function answerLinks(text: string): string[] {
  const urls: string[] = [];
  for (const match of text.matchAll(/\[[^\]]*\]\((https?:\/\/[^)\s]+)\)/g)) {
    const url = match[1]!.replace(/[).,;:'"!]+$/, "");
    if (!urls.includes(url)) urls.push(url);
  }
  return urls;
}

/**
 * The pages an answer used, numbered in the order they're first linked in it: the numbers the
 * citations in the text point to, and what the chips under it open. A page the answer linked that
 * isn't among them (a Crewtavo screen, say) is no source of its.
 */
export function citationOrder(text: string, sources: ChatSource[]): ChatSource[] {
  const linked = answerLinks(text);
  const first = sources.filter((s) => linked.includes(s.url)).sort((a, b) => linked.indexOf(a.url) - linked.indexOf(b.url));
  return [...first, ...sources.filter((s) => !first.includes(s))];
}

/** The first heading in an answer, which is what a written-up one (a research report) is called. Null when it has none. */
export const answerHeading = (text: string): string | null => /^ {0,3}#{1,4} +(.+?) *#* *$/m.exec(text.replace(/^```[\s\S]*?^```/gm, ""))?.[1]?.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_`]/g, "").trim() || null;

/**
 * The writing service's own record of a piece of thinking, kept with it: Claude's signed thinking
 * block, OpenAI's sealed reasoning, OpenRouter's and Vercel AI Gateway's reasoning_details. It goes back only to the same
 * model on the same key — Claude ties its signatures to what it was written under, and OpenAI's
 * sealed reasoning is an organization's own — so the model's id and a fingerprint of the key
 * (never the key itself) are kept with it.
 */
export interface ChatPartNative {
  service: "claude" | "chatgpt" | "plan" | "openrouter" | "vercel" | "ollama";
  model: string;
  key: string;
  /** The service's record, exactly as it came: put back unchanged when it's sent again. */
  data: unknown;
}

/** A file Tavo made in the answer, as its card shows it. The bytes are in the person's own chat folder. */
export interface ChatPartFile {
  path: string;
  name: string;
  /** A `picture` is always one made with AI, and says so wherever it shows. */
  kind: "spreadsheet" | "document" | "pdf" | "picture" | "slides";
  /** What the card says under the name: how many sheets or rows, or the size. A picture's width and height keep its place while it loads; a deck's slides are drawn from what's on them. */
  meta?: { sheets?: string[]; rows?: number; bytes?: number; width?: number; height?: number; deck?: Deck };
}

/**
 * One piece of an answer, in no service's shape (assistant_messages.parts): what it said, what it
 * thought, a tool it called or what the call came back with, or a note Crewtavo gave it. The
 * history every service reads, whoever wrote it: converted for the service being asked, where the
 * transcript — the writing service's own shape — can't go. A tool call's id is as the service
 * wrote it; a service that can't take it (Claude allows no colons) cleans it when it's converted.
 */
export type ChatPart =
  | { type: "text"; text: string }
  | { type: "thinking"; text: string; native?: ChatPartNative }
  | { type: "tool-call"; id: string; name: string; input: unknown; malformed?: boolean }
  | { type: "tool-result"; id: string; name: string; ok: boolean; text: string }
  | { type: "file"; file: ChatPartFile }
  | { type: "note"; text: string }
  /** Where a message sent while the answer worked was taken: its id. Its words and files stay on its own row. */
  | { type: "sent"; id: string };

/** One piece of work Tavo is doing in a run, shown in the folded to-dos dock. */
export interface ChatTodo {
  content: string;
  status: "pending" | "in_progress" | "done";
  /** What the dock shows for the one under way ("Picking the header phone number"). */
  active_form?: string;
}

/** A resumable run writing one answer (assistant_runs), as the person following it reads it. */
export interface ChatRun {
  id: string;
  chat_id: string;
  answer_id: string;
  kind: "answer" | "decide";
  status: "running" | "paused" | "done" | "failed" | "stopped";
  /** Why it paused ("presence": open Crewtavo to carry on), when it did. */
  pause_reason: string | null;
  stop_requested: boolean;
  rounds: number;
  /** What the model steps in this run have cost so far, in US dollars, when the price is known. */
  cost_usd: number;
  /** The run's to-dos, while it's working. */
  todos?: ChatTodo[];
  created_at: string;
  updated_at: string;
  /** When it finished, paused aside; with created_at, how long it worked. */
  ended_at?: string | null;
}

/** The step kept where a message sent while Tavo worked was taken: its call_id is that message's id (answerTurns). */
export const SENT_STEP = "read_sent_message";

/** Steps that only keep the books: what's written before one of these can be the answer itself, so they don't fold it away. */
export const BOOKKEEPING_STEPS = new Set(["write_todos", "remember", "forget", "compact_chat"]);

/**
 * An answer's own words apart from what was said on the way. While it works, everything it writes
 * shows; once it's done, the notes written before its last step ("Next I'll check the schedule") fold in
 * with the steps, as ChatGPT does, and what's left is the answer. `before` is the step a note came
 * ahead of. An answer that failed, or ended on a step without another word, keeps all of its words.
 */
export function answerPieces(answer: Pick<ChatMessage, "text" | "steps" | "state">): { notes: Array<{ before: number; text: string }>; words: string } {
  const last = answer.steps.reduce((at, step) => (BOOKKEEPING_STEPS.has(step.tool) ? at : Math.max(at, step.at ?? 0)), 0);
  const words = answer.text.slice(last).trim();
  if (!last || answer.state === "failed" || (!words && answer.state !== "waiting")) return { notes: [], words: answer.text };
  const notes: Array<{ before: number; text: string }> = [];
  let from = 0;
  answer.steps.forEach((step, before) => {
    const to = Math.min(step.at ?? 0, last);
    if (to <= from) return;
    const text = answer.text.slice(from, to).trim();
    if (text) notes.push({ before, text });
    from = to;
  });
  return { notes, words };
}

/** A stretch of an answer, and the messages sent while it worked that were taken just before it. */
export interface AnswerTurn {
  sent: string[];
  answer: ChatMessage;
}

/**
 * An answer cut where it took a message sent while it worked, so a page shows that message where it
 * came in: what was said and done before it, the message, then what came after. An answer that took
 * none is one stretch, itself. What can't be placed (what it thought, a change with no step yet)
 * goes with the last stretch, which is also the only one that can still be working or waiting.
 */
export function answerTurns(answer: ChatMessage): AnswerTurn[] {
  if (!answer.steps.some((step) => step.tool === SENT_STEP)) return [{ sent: [], answer }];
  const cuts: Array<{ sent: string[]; from: number; steps: ChatStep[] }> = [{ sent: [], from: 0, steps: [] }];
  for (const step of answer.steps) {
    const open = cuts.at(-1)!;
    if (step.tool !== SENT_STEP) {
      open.steps.push(step);
      continue;
    }
    const from = Math.max(open.from, step.at ?? open.from);
    // Taken together, or before a word was said or a thing done: nothing stands between them.
    if (!open.steps.length && !answer.text.slice(open.from, from).trim()) {
      open.from = from;
      open.sent.push(step.call_id ?? "");
    } else cuts.push({ sent: [step.call_id ?? ""], from, steps: [] });
  }
  const placed = new Set<unknown>();
  return cuts.map((cut, i) => {
    const last = i === cuts.length - 1;
    const written = answer.text.slice(cut.from, cuts[i + 1]?.from);
    const text = written.trimStart();
    const start = cut.from + written.length - text.length;
    const calls = new Set(cut.steps.flatMap((step) => (step.call_id ? [step.call_id] : [])));
    // Each thing goes with the stretch it was done in; the last takes whatever no other did.
    const here = <T>(things: T[] | undefined, mine: (thing: T) => boolean): T[] =>
      (things ?? []).filter((thing) => {
        if (placed.has(thing) || !(last || mine(thing))) return false;
        placed.add(thing);
        return true;
      });
    const steps = cut.steps.map((step) => (step.at === undefined ? step : { ...step, at: Math.max(0, step.at - start) }));
    const files = here(answer.files, (file) => (file.after ? cut.sent.includes(file.after) : i === 0));
    const changes = here(answer.changes, (change) => calls.has(change.id));
    const questions = here(answer.questions, (question) => calls.has(question.call_id));
    // A page both stretches cite is numbered in each.
    const sources = (answer.sources ?? []).filter((source) => text.includes(source.url) || (last && !answer.text.slice(0, cut.from).includes(source.url)));
    return { sent: cut.sent, answer: { ...answer, text, steps, files, changes, questions, sources, ...(last ? {} : { thought: null, state: "done" as const }) } };
  });
}

/** A run that has had its last word: done, failed or stopped. A paused one carries on later. */
export const runEnded = (run: Pick<ChatRun, "status">): boolean => run.status === "done" || run.status === "failed" || run.status === "stopped";

/**
 * What a page knows of a chat's newest run: what its stream last said, unless the saved run has
 * ended since. A stream can close before the run's last word reaches it, and "still working" must
 * not outlast the run: the chat would wait on an answer that is already finished.
 */
export function newestRunState<R extends Pick<ChatRun, "id" | "status">>(heard: R | null, saved: R | null): R | null {
  if (!heard) return saved;
  if (saved && saved.id === heard.id && runEnded(saved) && !runEnded(heard)) return saved;
  return heard;
}

/** A record, file or board picked with @ for a question. Its id is what Tavo uses; its label is only what it was called then. */
export interface ChatMention {
  kind: "client" | "quote" | "file" | "board";
  id: string;
  label: string;
  detail?: string;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  reply_to: string | null;
  current: boolean;
  text: string;
  context: ChatContext | null;
  /** What was sent with a question. */
  files: ChatFile[];
  /** Records, files or boards picked with @ for a question. */
  mentions?: ChatMention[];
  /** A user message asked in plan mode (/plan or a planning command). */
  plan?: boolean;
  steps: ChatStep[];
  changes: ChatChange[];
  /** Questions waiting in this answer, if Tavo asked any. */
  questions?: ChatQuestion[];
  thought: ChatThought | null;
  state: "working" | "waiting" | "done" | "failed";
  model: string | null;
  /** The web pages the answer used, in the order first cited (empty before web search). */
  sources?: ChatSource[];
  created_at: string;
}

/** What the page hears while an answer is written (server-sent events). */
export type ChatEvent =
  | { type: "start"; chat: { id: string; title: string }; question: ChatMessage | null; answer: ChatMessage }
  | { type: "text"; text: string }
  /** More of what it's thinking (text), or how much longer it thought (ms), as it goes. */
  | { type: "thinking"; text: string; ms: number }
  | { type: "step"; step: ChatStep }
  /** It has begun a tool that takes a while (ASSISTANT_TOOL_DOING): what to say until that tool's step comes. Never saved. */
  | { type: "doing"; tool: string; label: string }
  /** The run's state changed (paused, stopped, or picked up again): the page reads the answer itself for its words. */
  | { type: "run"; run: ChatRun }
  | { type: "done"; answer: ChatMessage }
  | { type: "error"; message: string };

/**
 * What an event says about the stream of a run it came on: "run" when the run itself has ended and
 * nothing follows, "answer" when the answer has (the run's own last word comes a moment later, once
 * it is saved), and null while there is more to come.
 */
export function streamEnding(event: ChatEvent): "run" | "answer" | null {
  if (event.type === "run") return runEnded(event.run) ? "run" : null;
  return event.type === "done" || event.type === "error" ? "answer" : null;
}

/** Longest the notes an owner or admin writes for Tavo may be (Settings → AI assistants): they go with every question. */
export const TAVO_NOTES_CHARS = 1500;
