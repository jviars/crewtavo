/**
 * Crewtavo's AI chat (the API's routes/assistant.ts). Chats and their messages are read straight
 * from the database (each person sees only their own); an answer streams from the API as it's
 * written, into the same cache the thread reads, so a page or panel that opens mid-answer shows it.
 */
import { getLocale, languageChoice, msg, t } from "@/lib/i18n";
import type { AiLimit } from "@crewtavo/core/assistants";
import { CHAT_FILE_BYTES, CHAT_LEVELS, CHAT_THINKING, chatFileKind, DEFAULT_CHAT_ACCESS, newestRunState, pickedModel, runEnded, type ChatAccess, type ChatContext, type ChatEvent, type ChatFile, type ChatMention, type ChatMessage, type ChatModel, type ChatRun, type ChatThinking } from "@crewtavo/core/assistantChat";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { activeCompany, api, ApiError, refreshSignIn, supabase, unwrap } from "@/lib/api";
import { errorMessage } from "@/lib/errors";
import { isSvg, packagePicture, refuseIncompleteSvg, seeThroughPicture, signedUrls, storedType, uploadFile } from "@/lib/files";
import { useSession } from "@/lib/session";
import { readEvents } from "../chat/data";

export interface AssistantArea {
  key: ChatAccess["areas"][number];
  label: string;
  group: string;
  money?: boolean;
}

export interface AssistantOptions {
  on: boolean;
  /** The business has an AI, whether or not this person may use it. */
  set_up?: boolean;
  off_reason: string | null;
  read_only: boolean;
  /** How far the person's role may take it, set by an owner or admin. */
  limit: AiLimit;
  /** The models in the menu itself. With OpenRouter, Vercel AI Gateway or Ollama installed that's a few of theirs. */
  models: ChatModel[];
  model: string | null;
  /** How many models OpenRouter, Vercel AI Gateway and Ollama offer in all (useRouterModels), a search away; 0 when the menu has them all. */
  more_models?: number;
  /** Which of those three are installed, their list read just now or not. */
  model_apps?: Array<ChatModel["service"]>;
  areas: AssistantArea[];
  /** The person's role may search the web in the chat (the owners' setting, decision 8). */
  web_search?: boolean;
  /** Resumable runs are on (the server's Tavo beta switch). */
  durable_runs?: boolean;
  /** The server can write out a recording, on the company's OpenAI key (talk.ts). */
  voice?: boolean;
  name: string | null;
}

export interface ChatRow {
  id: string;
  title: string;
  pinned: boolean;
  updated_at: string;
}

export const assistantKeys = {
  all: (company: string) => ["assistant", company] as const,
  options: (company: string) => ["assistant", company, "options"] as const,
  chats: (company: string) => ["assistant", company, "chats"] as const,
  messages: (company: string, chatId: string) => ["assistant", company, "messages", chatId] as const,
};

export function useAssistantOptions(enabled = true) {
  const { company } = useSession();
  return useQuery({ queryKey: assistantKeys.options(company.id), queryFn: () => api.get<AssistantOptions>("/assistant/options"), enabled, staleTime: 5 * 60_000 });
}

/** Every model of Ollama's, Vercel AI Gateway's and OpenRouter's this person may pick, OpenRouter's most used first: read when the picker opens, hundreds of them. */
export function useRouterModels(enabled: boolean) {
  const { company } = useSession();
  return useQuery({ queryKey: [...assistantKeys.all(company.id), "models"], queryFn: async () => (await api.get<{ models: ChatModel[] }>("/assistant/models")).models, enabled, staleTime: 30 * 60_000 });
}

/** Every model the company's AI apps offer, whatever is chosen for the team: what an owner or admin picks from (TeamAiModels). */
export function useAllModels(enabled: boolean) {
  const { company } = useSession();
  return useQuery({ queryKey: [...assistantKeys.all(company.id), "models", "all"], queryFn: async () => (await api.get<{ models: ChatModel[] }>("/assistant/models/all")).models, enabled, staleTime: 60_000 });
}


export interface AssistantCommand {
  id: string;
  personal: boolean;
  name: string;
  description: string;
  template: string;
  plan: boolean;
  helper: boolean;
  enabled: boolean;
}

/** Company and personal slash commands, read under their rows' own rules: company ones everyone sees, personal ones only their writer. */
export function useAssistantCommands(enabled = true) {
  const { company } = useSession();
  return useQuery({
    queryKey: [...assistantKeys.all(company.id), "commands"],
    enabled,
    staleTime: 30_000,
    queryFn: async () =>
      unwrap(
        await supabase()
          .from("assistant_commands")
          .select("id, personal, name, description, template, plan, helper, enabled")
          .eq("company_id", company.id)
          .eq("enabled", true)
          .order("personal", { ascending: false })
          .order("name")
          .limit(200),
      ) as AssistantCommand[],
  });
}

export interface MentionSuggestion extends ChatMention {
  detail?: string;
}

/** Clients, quotes, Drive files and boards matching an @ word. */
export function useMentionSuggestions(query: string, enabled: boolean) {
  const { company } = useSession();
  const wanted = query.trim().replace(/[%,()*]/g, " ").slice(0, 80);
  return useQuery({
    queryKey: [...assistantKeys.all(company.id), "mentions", wanted],
    enabled,
    staleTime: 10_000,
    queryFn: async (): Promise<{ clients: MentionSuggestion[]; quotes: MentionSuggestion[]; files: MentionSuggestion[]; boards: MentionSuggestion[] }> => {
      const db = supabase();
      const like = `%${wanted.replace(/[%_]/g, "")}%`;
      const [clients, quotes, files, boards] = await Promise.all([
        db.from("clients").select("id, display_name, company_name, status").eq("company_id", company.id).neq("status", "archived").ilike("display_name", like).order("updated_at", { ascending: false }).limit(4),
        db.from("quotes").select("id, number, title, status, total").eq("company_id", company.id).eq("is_template", false).ilike("title", like).order("updated_at", { ascending: false }).limit(4),
        db.from("plan_files").select("id, title, file_name, content_type").eq("company_id", company.id).is("deleted_at", null).eq("archived", false).or(`title.ilike.${like},file_name.ilike.${like}`).order("updated_at", { ascending: false }).limit(4),
        db.from("assistant_projects").select("id, title, kind").eq("company_id", company.id).in("kind", ["board", "website", "campaign"]).ilike("title", like).order("updated_at", { ascending: false }).limit(4),
      ]);
      if (clients.error) throw clients.error;
      if (quotes.error) throw quotes.error;
      if (files.error) throw files.error;
      if (boards.error) throw boards.error;
      return {
        clients: (clients.data ?? []).map((row) => ({ kind: "client", id: row.id, label: row.display_name, detail: row.company_name ?? undefined })),
        quotes: (quotes.data ?? []).map((row) => ({ kind: "quote", id: row.id, label: `${row.number ? `#${row.number} ` : ""}${row.title}`, detail: row.status })),
        files: (files.data ?? []).map((row) => ({ kind: "file", id: row.id, label: row.title || row.file_name, detail: row.file_name })),
        boards: (boards.data ?? []).map((row) => ({ kind: "board", id: row.id, label: row.title })),
      };
    },
  });
}

/**
 * Whether there's an Assistant for this person to use: the business added Claude, ChatGPT, OpenRouter or Ollama in Apps
 * (or the server has an AI of its own), and AI is on for them. The sidebar's link, search and the
 * top bar's button go by it. Remembered on this device, so the link is there with the rest of the
 * sidebar rather than a moment after it.
 */
/** Tavo is in Team chat's @ list once the business has an AI: someone who can't use it (switched off, their role, a
 *  budget used up) still mentions it, and its reply says why, where silence would leave them wondering. */
export function useTavoInChat(): boolean {
  return useAssistantOptions().data?.set_up === true;
}

export function useAssistantOffered(enabled = true): boolean {
  const { company } = useSession();
  const options = useAssistantOptions(enabled);
  const key = `crewtavo.assistant.offered.${company.id}`;
  const offered = options.data ? !options.data.off_reason : null;
  useEffect(() => {
    if (offered === null) return;
    try {
      localStorage.setItem(key, offered ? "1" : "0");
    } catch {
      // Private browsing: asked again on the next visit.
    }
  }, [key, offered]);
  if (!enabled) return false;
  if (offered !== null) return offered;
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

export function useChats() {
  const { company } = useSession();
  return useQuery({
    queryKey: assistantKeys.chats(company.id),
    queryFn: async () =>
      unwrap(
        await supabase()
          .from("assistant_chats")
          .select("id, title, pinned, updated_at")
          .eq("company_id", company.id)
          // Tavo's answers in Team chat are kept there, not listed here.
          .is("chat_message", null)
          // Nor a bot's conversation and its checks: those are Tavo Bot's (BotsPage).
          .is("bot_id", null)
          .order("pinned", { ascending: false })
          .order("updated_at", { ascending: false })
          .limit(300),
      ) as ChatRow[],
  });
}

/**
 * With the Tavo beta, which of this person's chats have a run working right now: the chat list shows a
 * spinner on them, as ChatGPT's does. Asked more often while one is working, rarely otherwise.
 */
export function useWorkingChats(enabled: boolean) {
  const { company } = useSession();
  return useQuery({
    queryKey: [...assistantKeys.chats(company.id), "working"],
    enabled,
    refetchInterval: (query) => (query.state.data?.length ? 4_000 : 15_000),
    queryFn: async () => {
      const rows = unwrap(await supabase().from("assistant_runs").select("chat_id").eq("company_id", company.id).eq("status", "running").limit(50)) as Array<{ chat_id: string }>;
      return [...new Set(rows.map((row) => row.chat_id))];
    },
  });
}

/** Every field of a message, each a column of assistant_messages: one left out of the read is lost as soon as the chat is read again. */
export const MESSAGE_FIELDS: Record<keyof Required<ChatMessage>, true> = {
  id: true, role: true, reply_to: true, current: true, text: true, context: true, files: true, mentions: true, plan: true, steps: true,
  changes: true, questions: true, thought: true, state: true, model: true, sources: true, created_at: true,
};

/**
 * A chat's messages oldest first. Left alone while an answer streams into them (see `ask`). `newest`
 * reads only that many of the last ones: a bot's one lasting conversation goes on for years.
 */
export function useMessages(chatId: string | null, newest = 1000) {
  const { company } = useSession();
  return useQuery({
    queryKey: assistantKeys.messages(company.id, chatId ?? ""),
    enabled: Boolean(chatId),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    // An answer still being written that isn't streaming into this tab (the page was reloaded, another tab asked, or the
    // connection dropped while the server carried on) is read again until it's done, for as long as one takes.
    refetchInterval: (query) => (chatId && !answering.has(chatId) && query.state.data?.some((m) => m.state === "working" && Date.now() - Date.parse(m.created_at) < 15 * 60_000) ? 3000 : false),
    queryFn: async () =>
      (
        unwrap(
          await supabase()
            .from("assistant_messages")
            .select(Object.keys(MESSAGE_FIELDS).join(", "))
            .eq("chat_id", chatId!)
            .order("created_at", { ascending: false })
            .order("id", { ascending: false })
            .limit(newest),
        ) as unknown as ChatMessage[]
      ).reverse(),
  });
}

/**
 * Whether searching the web is on in a chat (assistant_chats.web, the handoff's pill): on by default,
 * flipped with a tap and saved then, so the next question in it knows. A new chat has no row yet: the
 * first question carries the choice, and the chat is made with it.
 */
export function useChatWeb(chatId: string | null) {
  const { company } = useSession();
  const queryClient = useQueryClient();
  const key = ["assistant", company.id, "web", chatId ?? ""] as const;
  const query = useQuery({
    queryKey: key,
    enabled: Boolean(chatId),
    staleTime: 60_000,
    queryFn: async () => {
      const row = unwrap(await supabase().from("assistant_chats").select("web").eq("id", chatId!).maybeSingle()) as { web?: boolean } | null;
      return row?.web !== false;
    },
  });
  // A chat never read (or none yet) is on; the pill only ever turns it off for the one it's flipped in.
  const local = query.data;
  const on = chatId ? local !== false : true;
  const set = (next: boolean) => {
    queryClient.setQueryData(key, next);
    if (chatId) void supabase().from("assistant_chats").update({ web: next } as never).eq("id", chatId).then(() => queryClient.invalidateQueries({ queryKey: key }));
  };
  return { on, set };
}

/** Where the docked panel remembers its chat, for this visit, this business and this person. */
export const panelChatKey = (company: string, user: string) => `crewtavo.assistant.panel.${company}.${user}`;

// Chats being answered in this tab: the composer waits, and the answer shows it's still writing.
const answering = new Set<string>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l));

/** Whether this tab is writing an answer into a chat now: its messages are left alone until it's done. */
export const isAnswering = (chatId: string) => answering.has(chatId);

export function useAnswering(chatId: string | null) {
  return useSyncExternalStore(subscribe, () => (chatId ? answering.has(chatId) : false), () => false);
}

// What went wrong with an answer, said while it streamed (it isn't saved: a reload shows it stopped).
const failures = new Map<string, string>();

export function useFailure(answerId: string) {
  return useSyncExternalStore(subscribe, () => failures.get(answerId) ?? null, () => null);
}

/** What the person last picked, kept on this device for every chat. */
export interface ChatPrefs {
  model: string | null;
  thinking: ChatThinking;
  access: ChatAccess;
  /** The OpenRouter, Vercel AI Gateway and Ollama models this person picked from the full list, newest first: they join the menu's few. */
  recent: ChatModel[];
}
const RECENT_MODELS = 5;
/** `picked` at the front of the recent ones. */
export const withRecent = (recent: ChatModel[], picked: ChatModel) => [picked, ...recent.filter((m) => m.id !== picked.id)].slice(0, RECENT_MODELS);

// Each person's own, on a device several share: one person's Full access is never the next one's starting point.
const prefsKey = (user: string) => `crewtavo.assistant.${user}`;

function storedPrefs(user: string): ChatPrefs {
  try {
    const saved = JSON.parse(localStorage.getItem(prefsKey(user)) ?? "{}") as Partial<ChatPrefs>;
    return {
      model: typeof saved.model === "string" ? saved.model : null,
      thinking: CHAT_THINKING.includes(saved.thinking!) ? saved.thinking! : "standard",
      access: saved.access && CHAT_LEVELS.includes(saved.access.level) ? { level: saved.access.level, areas: Array.isArray(saved.access.areas) ? saved.access.areas : [] } : DEFAULT_CHAT_ACCESS,
      recent: (Array.isArray(saved.recent) ? saved.recent : []).filter((m) => m && typeof m.id === "string" && typeof m.name === "string" && (m.service === "openrouter" || m.service === "vercel" || m.service === "ollama")).slice(0, RECENT_MODELS),
    };
  } catch {
    return { model: null, thinking: "standard", access: DEFAULT_CHAT_ACCESS, recent: [] };
  }
}

export function useChatPrefs() {
  const { userId } = useSession();
  const [prefs, setPrefs] = useState(() => storedPrefs(userId));
  const update = useCallback((change: Partial<ChatPrefs>) => {
    setPrefs((was) => {
      const next = { ...was, ...change };
      try {
        localStorage.setItem(prefsKey(userId), JSON.stringify(next));
      } catch {
        // Private browsing: kept for this visit only.
      }
      return next;
    });
  }, [userId]);
  return [prefs, update] as const;
}

/** Vercel AI Gateway kept to Token Pass: its models have no price by the token. */
export const keptToPass = (m: ChatModel) => Boolean(m.pass) && m.price === undefined;
/** What Token Pass does for a model, for a line about it. With every model allowed the business may have no Token Pass, so it only can. */
export const passWords = (m: ChatModel) => (!m.pass ? "" : keptToPass(m) ? "Token Pass" : t("Token Pass can cover it"));

/**
 * The models this person picked lately from the full list, as they're offered now. One is left out once its
 * app is gone, or once Vercel is kept to Token Pass and it isn't covered (the menu then has every one that
 * is): the API would refuse every question to it. One whose app only couldn't be asked for its list stays, so
 * nobody's questions move from their own computer to another AI while it's off.
 */
export function recentModels(prefs: ChatPrefs, options: AssistantOptions | undefined): ChatModel[] {
  if (!options?.more_models) return [];
  const passOnly = options.models.some(keptToPass);
  return prefs.recent.flatMap((m) => {
    const now = pickedModel(options.models, m.id);
    if (now) return now;
    if ((options.model_apps && !options.model_apps.includes(m.service)) || (m.service === "vercel" && passOnly)) return [];
    // Picked while Vercel was kept to Token Pass, and every model is allowed now: it may bill credits again.
    return keptToPass(m) && options.models.some((o) => o.service === "vercel") ? { ...m, price: null } : m;
  });
}

/**
 * The model picked, while it's still offered (in the menu, itself or as the newer one that took over from
 * it, or past it: recentModels), or the company's. Null when
 * there's neither, as while the company's own computer with Ollama is off: where the model isn't shown before
 * asking (Team chat), nobody's words go to another AI for that, and the API says what's wrong.
 */
export const pickedOrUsual = (prefs: ChatPrefs, options: AssistantOptions | undefined) =>
  pickedModel(options?.models ?? [], prefs.model) ??
  recentModels(prefs, options).find((m) => m.id === prefs.model) ??
  options?.models.find((m) => m.id === options.model) ??
  null;

/** The model to ask with in the chat, which names it by the Send button: that one, or the first there is. */
export const modelFor = (prefs: ChatPrefs, options: AssistantOptions | undefined) => pickedOrUsual(prefs, options) ?? options?.models[0] ?? null;

/** What Tavo answers with when it's asked in Team chat (the API's routes/chatTavo.ts): what the person last picked here. */
export interface TavoSettings {
  /** Null: the company's model. */
  model: string | null;
  thinking: ChatThinking;
  access: ChatAccess;
}

export function useTavoSettings(enabled = true): TavoSettings {
  const [prefs] = useChatPrefs();
  const options = useAssistantOptions(enabled);
  return { model: pickedOrUsual(prefs, options.data)?.id ?? null, thinking: prefs.thinking, access: prefs.access };
}

// Photos attached in this tab, by where they're stored: shown from the device, with no wait for a link.
const previews = new Map<string, string>();

/**
 * Stores a photo or file to send with a question, in the person's own chat folder (which only they
 * read). A photo is shrunk first. One that's never sent is cleared away overnight (the API's tidyAiChatFiles).
 */
export async function attach(company: string, user: string, file: File, preview?: string): Promise<ChatFile> {
  const kind = chatFileKind(file);
  if (kind !== "photo" && file.size > CHAT_FILE_BYTES) throw new Error(t("{name} is larger than {mb} MB.", { name: file.name, mb: CHAT_FILE_BYTES / 1024 / 1024 }));
  const path = await uploadFile(company, `ai-chat/${user}`, file);
  if (preview) previews.set(path, preview);
  return { path, name: file.name, type: kind === "photo" ? storedType(path, file) : file.type, size: file.size };
}

/** The most a picture sent to Tavo weighs, and its longest side, without being made smaller (lib/files.ts compressImage). */
const PICTURE_BYTES = 1_450_000;
const PICTURE_PX = 2000;

/**
 * A picture as it's attached with the Tavo beta switch on: an SVG drawn as a picture, since no AI reads
 * one, and a big one with nothing behind it (a logo) kept that way instead of getting a black ground as
 * a photo would. Any other file as it is.
 */
export async function asAttached(file: File): Promise<File> {
  const svg = isSvg(file);
  if (!svg && !(/^image\/(?:png|webp)$/.test(file.type) && (file.size > PICTURE_BYTES || (await longestSide(file)) > PICTURE_PX))) return file;
  await refuseIncompleteSvg(file);
  const clear = await seeThroughPicture(file, PICTURE_BYTES, PICTURE_PX);
  const drawn = clear ?? (svg ? await packagePicture(file) : null);
  if (!drawn && svg) throw new Error(t("Crewtavo can't read that photo. Try a JPEG or PNG."));
  return drawn ? new File([drawn], `${file.name.replace(/\.\w+$/, "")}.${clear ? "png" : "jpg"}`, { type: drawn.type }) : file;
}

async function longestSide(file: File): Promise<number> {
  try {
    const { width, height } = await createImageBitmap(file);
    return Math.max(width, height);
  } catch {
    return 0;
  }
}

/** Takes back one that was attached and not sent. */
export const unattach = (file: ChatFile) => void supabase().storage.from("files").remove([file.path]);

/** Where to load each of a question's photos and files from: this device's own copy of a photo just attached, else a link good for an hour. */
export function useFileLinks(files: ChatFile[]): Record<string, string> {
  const wanted = files.map((f) => f.path).filter((path) => !previews.has(path));
  const { data } = useQuery({ queryKey: ["assistant-files", ...wanted], queryFn: () => signedUrls(wanted), enabled: wanted.length > 0, staleTime: 50 * 60_000 });
  return Object.fromEntries(files.flatMap((f) => { const url = previews.get(f.path) ?? data?.[f.path]; return url ? [[f.path, url]] : []; }));
}

/** "$3 in · $15 out", "Free", or that OpenRouter picks: a model's price per million tokens. */
export function modelPrice(model: Pick<ChatModel, "price">): string {
  if (model.price === undefined) return "";
  if (model.price === null) return t("Price varies");
  if (!model.price.in && !model.price.out) return t("Free");
  // Money to the cent ("$0.30", "$2.50"), whole dollars bare ("$3"), and a third place only where cents can't say it ("$0.075").
  const amount = (n: number) => (n >= 100 || Number.isInteger(n) ? String(Math.round(n)) : Number.isInteger(Math.round(n * 1000) / 10) ? n.toFixed(2) : n.toFixed(3));
  const usd = (n: number) => "$" + amount(n);
  return t("{priceIn} in · {priceOut} out", { priceIn: usd(model.price.in), priceOut: usd(model.price.out) });
}

/** "1M", "200K": how much conversation a model takes, in tokens. */
export const modelContext = (tokens: number | undefined) => (!tokens ? "" : tokens >= 1_000_000 ? `${+(tokens / 1_000_000).toFixed(1)}M` : `${Math.round(tokens / 1000)}K`);

/** The server sends something every quarter minute while it answers (routes/assistant.ts); this long with nothing is a connection that died without saying so. */
const QUIET_MS = 50_000;
const DROPPED = msg("The connection dropped. If it was still answering, the answer shows here when it's done.");

/** POSTs to the API and hands each server-sent event to `handle` until the answer is done. */
export async function streamFrom(path: string, body: unknown, handle: (event: ChatEvent) => void, method: "POST" | "GET" = "POST") {
  const gone = new AbortController();
  const post = async () => {
    const { data } = await supabase().auth.getSession();
    const headers: Record<string, string> = { Accept: "text/event-stream", ...(method === "POST" ? { "Content-Type": "application/json" } : {}) };
    if (data.session) headers.Authorization = `Bearer ${data.session.access_token}`;
    const company = activeCompany();
    if (company) headers["X-Company-Id"] = company;
    // As lib/api.ts sends it: Tavo answers in it, and the cards and receipts are written in it.
    if (languageChoice()) headers["X-Crewtavo-Locale"] = getLocale();
    return fetch(`/api${path}`, { method, headers, ...(method === "POST" ? { body: JSON.stringify(body) } : {}), cache: "no-store", signal: gone.signal });
  };
  let res = await post().catch(() => null);
  if (res?.status === 401 && (await refreshSignIn()) === "ok") res = await post().catch(() => null);
  if (!res) throw new ApiError(t("You're offline. Check your connection and try again."), 0, "network");
  if (!res.ok || !res.body) {
    const json = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ApiError(json.error ?? t("Something went wrong. Try again."), res.status);
  }
  // Every chunk, the server's quiet "still here" included, puts the timer off.
  let quiet = setTimeout(() => gone.abort(), QUIET_MS);
  const heard = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      clearTimeout(quiet);
      quiet = setTimeout(() => gone.abort(), QUIET_MS);
      controller.enqueue(chunk);
    },
  });
  try {
    await readEvents(res.body.pipeThrough(heard), (event) => handle(event as unknown as ChatEvent));
  } catch (error) {
    if (gone.signal.aborted) throw new ApiError(t(DROPPED), 0, "network");
    throw error;
  } finally {
    clearTimeout(quiet);
  }
}

type Patch = (rows: ChatMessage[]) => ChatMessage[];

// What an answer is in the middle of (a sheet, a file, a helper), said by the server as that begins
// and dropped when its step comes: the answer's line reads it while it works. Never saved.
const doing = new Map<string, string>();

/** What the answer is doing right now, when it's something that takes a while: its words, untranslated. */
export function useDoing(answerId: string) {
  const now = () => doing.get(answerId) ?? null;
  return useSyncExternalStore(subscribe, now, now);
}

// Answers whose words are coming in right now, each with the timer that says they've stopped.
const writing = new Map<string, ReturnType<typeof setTimeout>>();
/** Words that stop coming for this long mean it has gone on to something else (writing out a change, say). */
const WORDS_PAUSE_MS = 1_200;

function heardWords(answerId: string) {
  const before = writing.get(answerId);
  clearTimeout(before);
  writing.set(answerId, setTimeout(() => wordsOver(answerId), WORDS_PAUSE_MS));
  if (!before) changed();
}

function wordsOver(answerId: string) {
  clearTimeout(writing.get(answerId));
  if (writing.delete(answerId)) changed();
}

/** Whether an answer's words are coming in this moment, so its page needn't also say it's working. */
export function useWriting(answerId: string) {
  const now = () => writing.has(answerId);
  return useSyncExternalStore(subscribe, now, now);
}

/** Run states heard while following them, for paused/stopped/cost display beside the answer. */
const runs = new Map<string, ChatRun>();

function useRun(runId: string | null) {
  return useSyncExternalStore(subscribe, () => (runId ? (runs.get(runId) ?? null) : null), () => null);
}

// Which stream writes each answer coming in. A message sent while it works opens a second stream of the
// same run beside the first: with both writing, every word and step after it came twice until the end.
const writers = new Map<string, object>();

// The streams open on each chat in this tab. One closing while another still writes (it went on to the
// answer of a message sent as the last one ended) leaves the chat answering, and doesn't read it again:
// what came back could be from before that answer was there, and would take its first words off the page.
const streams = new Map<string, Set<object>>();

/** The streaming events of one answer applied to its chat's React Query cache. Shared by asking and by following a run after a reload. */
export function wireEvents(queryClient: QueryClient, company: string, chatId: string | null, onChat: ((id: string) => void) | undefined, onError: (message: string) => void) {
  let id = chatId;
  let answerId: string | null = null;
  const me = {};
  const join = (chat: string) => void streams.set(chat, (streams.get(chat) ?? new Set()).add(me));
  if (id) join(id);
  /** Whether another stream is writing this answer right now. */
  const othersWrite = () => {
    const writer = answerId && writers.get(answerId);
    return Boolean(writer) && writer !== me;
  };
  const patch = (change: Patch) => id && queryClient.setQueryData<ChatMessage[]>(assistantKeys.messages(company, id), (rows) => change(rows ?? []));
  const patchAnswer = (change: (answer: ChatMessage) => ChatMessage) => patch((rows) => rows.map((r) => (r.id === answerId ? change(r) : r)));
  const failed = (message: string) => {
    if (!answerId) return onError(message);
    failures.set(answerId, message);
    changed();
  };
  // What was under way is over once its step, the answer's words or its end come.
  const settled = () => {
    if (answerId && doing.delete(answerId)) changed();
  };
  const handle = (event: ChatEvent) => {
    // Only the answer's own stream adds to it. One whose writer has gone takes it over from a whole
    // answer (a snapshot, or its end), never partway, where it could have missed some.
    if (event.type !== "start" && event.type !== "run" && answerId && writers.get(answerId) !== me && (othersWrite() || !["done", "error"].includes(event.type))) return;
    switch (event.type) {
      case "start": {
        // The stream went on to another answer: a message sent as the last one ended has its own.
        const wentOn = answerId !== null && answerId !== event.answer.id;
        if (wentOn) {
          settled();
          wordsOver(answerId!);
          if (writers.get(answerId!) === me) writers.delete(answerId!);
        }
        id ??= event.chat.id;
        join(id);
        if (!chatId || wentOn) {
          answering.add(id);
          changed();
        }
        answerId = event.answer.id;
        const beside = othersWrite();
        if (!beside) {
          writers.set(answerId, me);
          failures.delete(answerId);
        }
        const answer = event.answer;
        patch((rows) => {
          let next = rows;
          if (event.question) next = next.some((r) => r.id === event.question!.id) ? next.map((r) => (r.id === event.question!.id ? event.question! : r)) : [...next, event.question];
          if (beside) return next;
          // Asked again: the earlier tries of this answer step aside. A follow snapshot replaces the
          // answer rather than adding it again.
          next = next.map((r) => (r.reply_to === answer.reply_to && r.id !== answer.id ? { ...r, current: false } : r));
          return next.some((r) => r.id === answer.id) ? next.map((r) => (r.id === answer.id ? answer : r)) : [...next, answer];
        });
        if (!chatId) onChat?.(id!);
        void queryClient.invalidateQueries({ queryKey: assistantKeys.chats(company) });
        return;
      }
      case "text":
        settled();
        if (answerId) heardWords(answerId);
        patchAnswer((a) => ({ ...a, text: a.text + event.text }));
        return;
      case "step":
        settled();
        if (answerId) wordsOver(answerId);
        patchAnswer((a) => ({ ...a, steps: [...a.steps, event.step] }));
        return;
      case "doing":
        if (answerId) wordsOver(answerId);
        if (answerId && doing.get(answerId) !== event.label) {
          doing.set(answerId, event.label);
          changed();
        }
        return;
      case "thinking":
        if (answerId) wordsOver(answerId);
        patchAnswer((a) => ({ ...a, thought: { text: (a.thought?.text ?? "") + event.text, ms: (a.thought?.ms ?? 0) + event.ms } }));
        return;
      case "run":
        runs.set(event.run.id, event.run);
        changed();
        return;
      case "done":
        settled();
        patchAnswer(() => event.answer);
        // Whole now: what comes next for it (an OK's own stream) is another's to write.
        if (answerId) writers.delete(answerId);
        return;
      case "error":
        settled();
        failed(errorMessage({ message: event.message }));
        return;
    }
  };
  const finish = () => {
    const open = id ? streams.get(id) : undefined;
    open?.delete(me);
    if (id && !open?.size) streams.delete(id);
    // The answer is still coming in through the other stream, which ends it when it's done.
    if (othersWrite()) return;
    settled();
    if (answerId) {
      wordsOver(answerId);
      writers.delete(answerId);
    }
    if (id && !streams.has(id)) {
      answering.delete(id);
      changed();
      void queryClient.invalidateQueries({ queryKey: assistantKeys.messages(company, id) });
    }
    void queryClient.invalidateQueries({ queryKey: assistantKeys.chats(company) });
  };
  return { handle, failed, finish };
}

/**
 * Asks, asks again or answers a change's OK, writing what streams back into the chat's messages.
 * Calls `onChat` once the chat exists (a new one is made by the first question) and resolves when
 * the answer is done. A problem shows on the answer (useFailure), or, when it stopped before there
 * was one (the company turned the assistant off, say), goes to `onError`.
 */
export async function ask(
  queryClient: QueryClient,
  company: string,
  path: string,
  body: unknown,
  { chatId, onChat, onError, onGone }: { chatId: string | null; onChat?: (id: string) => void; onError: (message: string) => void; /** The chat isn't there anymore (deleted elsewhere). */ onGone?: () => void },
) {
  const wire = wireEvents(queryClient, company, chatId, onChat, onError);
  if (chatId) {
    answering.add(chatId);
    changed();
  }
  try {
    await streamFrom(path, body, wire.handle);
  } catch (error) {
    wire.failed(errorMessage(error));
    if (error instanceof ApiError && error.status === 404) onGone?.();
  } finally {
    wire.finish();
  }
}

/** Runs already being followed in this tab: a React effect rerunning never opens a second stream. */
const following = new Set<string>();

/** Follow a durable run after a reload or from another device, applying its events exactly as asking does. */
export async function followRun(queryClient: QueryClient, company: string, chatId: string, runId: string, onError: (message: string) => void): Promise<void> {
  if (following.has(runId)) return;
  following.add(runId);
  answering.add(chatId);
  changed();
  const wire = wireEvents(queryClient, company, chatId, undefined, onError);
  try {
    await streamFrom(`/assistant/runs/${runId}/follow`, null, wire.handle, "GET");
  } catch (error) {
    wire.failed(errorMessage(error));
  } finally {
    following.delete(runId);
    wire.finish();
  }
}

/**
 * The chat's newest durable run, kept open while Crewtavo is. Presence both keeps a presence-bound
 * run awake and picks a paused one up; following streams it into this tab after a reload. What its
 * stream said last stands (it carries the changing to-dos and cost) until the saved run has ended:
 * a stream that closed before the run's last word doesn't leave the chat waiting on a finished answer.
 */
export function useDurableRun(chatId: string | null, enabled: boolean) {
  const { company } = useSession();
  const queryClient = useQueryClient();
  const locallyAnswering = useAnswering(chatId);
  const query = useQuery({
    queryKey: [...assistantKeys.messages(company.id, chatId ?? ""), "run"],
    enabled: Boolean(chatId && enabled),
    refetchInterval: 4_000,
    queryFn: async () => {
      const row = unwrap(
        await supabase()
          .from("assistant_runs")
          .select("id, chat_id, answer_id, kind, status, pause_reason, stop_requested, rounds, cost_usd, created_at, updated_at, ended_at, run_state")
          .eq("chat_id", chatId!)
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle(),
      ) as (ChatRun & { run_state?: { todos?: ChatRun["todos"] } | null }) | null;
      return row ? { ...row, todos: row.run_state?.todos ?? row.todos } : null;
    },
  });
  const saved = query.data ?? null;
  const run = newestRunState(useRun(saved?.id ?? null), saved);
  const openId = run && (run.status === "running" || run.status === "paused") ? run.id : null;
  useEffect(() => {
    if (!chatId || !enabled || !openId) return;
    const beat = () => void api.post<{ run: ChatRun | null }>(`/assistant/chats/${chatId}/presence`, { in_view: document.visibilityState === "visible" }).then(() => queryClient.invalidateQueries({ queryKey: [...assistantKeys.messages(company.id, chatId), "run"] })).catch(() => undefined);
    beat();
    const timer = setInterval(beat, 10_000);
    // Said at once when the page is put away or looked at again: whoever isn't looking is told how it ended.
    document.addEventListener("visibilitychange", beat);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", beat);
    };
  }, [chatId, enabled, openId, company.id, queryClient]);
  useEffect(() => {
    if (!chatId || !enabled || !openId || locallyAnswering) return;
    void followRun(queryClient, company.id, chatId, openId, () => undefined);
  }, [chatId, enabled, openId, locallyAnswering, company.id, queryClient]);
  return run;
}

/** How long an answer's runs worked, and what they cost together. */
export interface Worked {
  ms: number;
  cost: number;
}

const NONE_WORKED: Record<string, Worked> = {};

/**
 * What each finished answer in a chat took. An answer carried on after an OK is written by more than
 * one run, so its time and cost are theirs together. Read again whenever an answer ends (its key is
 * under the chat's messages, which are).
 */
export function useWorked(chatId: string | null, enabled: boolean): Record<string, Worked> {
  const { company } = useSession();
  const { data } = useQuery({
    queryKey: [...assistantKeys.messages(company.id, chatId ?? ""), "worked"],
    enabled: Boolean(chatId && enabled),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    queryFn: async () =>
      workedByAnswer(
        unwrap(await supabase().from("assistant_runs").select("answer_id, status, cost_usd, created_at, ended_at").eq("chat_id", chatId!)) as Array<Pick<ChatRun, "answer_id" | "status" | "cost_usd" | "created_at" | "ended_at">>,
      ),
  });
  return data ?? NONE_WORKED;
}

/** The runs of a chat added up by the answer they wrote; an answer with one still going isn't in it yet. */
export function workedByAnswer(rows: ReadonlyArray<Pick<ChatRun, "answer_id" | "status" | "cost_usd" | "created_at" | "ended_at">>): Record<string, Worked> {
  const out: Record<string, Worked> = {};
  const open = new Set(rows.filter((r) => !runEnded(r) || !r.ended_at).map((r) => r.answer_id));
  for (const row of rows) {
    if (open.has(row.answer_id)) continue;
    const was = out[row.answer_id] ?? { ms: 0, cost: 0 };
    out[row.answer_id] = { ms: was.ms + Math.max(0, Date.parse(row.ended_at!) - Date.parse(row.created_at)), cost: was.cost + (Number(row.cost_usd) || 0) };
  }
  return out;
}

export function useChatActions() {
  const queryClient = useQueryClient();
  const { company, userId } = useSession();
  const chats = assistantKeys.chats(company.id);
  return {
    rename: async (id: string, title: string) => {
      unwrap(await supabase().from("assistant_chats").update({ title }).eq("id", id).select("id"));
      await queryClient.invalidateQueries({ queryKey: chats });
    },
    pin: async (id: string, pinned: boolean) => {
      unwrap(await supabase().from("assistant_chats").update({ pinned }).eq("id", id).select("id"));
      await queryClient.invalidateQueries({ queryKey: chats });
    },
    remove: async (id: string) => {
      unwrap(await supabase().from("assistant_chats").delete().eq("id", id).select("id"));
      queryClient.removeQueries({ queryKey: assistantKeys.messages(company.id, id) });
      if (sessionStorage.getItem(panelChatKey(company.id, userId)) === id) sessionStorage.removeItem(panelChatKey(company.id, userId));
      await queryClient.invalidateQueries({ queryKey: chats });
    },
    /** Stops the answer being written: what it has said and done stays, and nothing more runs. */
    stop: async (chatId: string) => {
      await api.post(`/assistant/chats/${chatId}/stop`);
    },
    /** Carry on from another try of the last answer. */
    show: async (chatId: string, answer: ChatMessage) => {
      await api.post(`/assistant/answers/${answer.id}/show`);
      queryClient.setQueryData<ChatMessage[]>(assistantKeys.messages(company.id, chatId), (rows) =>
        rows?.map((r) => (r.reply_to === answer.reply_to ? { ...r, current: r.id === answer.id } : r)),
      );
    },
  };
}

/** The record open on screen, from its address, for the side panel to ask about. */
const RECORD = /^\/(jobs|clients|quotes|invoices|requests)\/([0-9a-f-]{36})(?:\/|$)/;
const KINDS = { jobs: "job", clients: "client", quotes: "quote", invoices: "invoice", requests: "request" } as const;

export function useRecordContext(pathname: string): ChatContext | null {
  const match = RECORD.exec(pathname);
  const kind = match ? KINDS[match[1] as keyof typeof KINDS] : null;
  const id = match?.[2] ?? null;
  const { company } = useSession();
  const { data } = useQuery({
    queryKey: ["assistant", company.id, "record", kind, id],
    enabled: Boolean(kind && id),
    staleTime: 60_000,
    queryFn: async (): Promise<string> => {
      const db = supabase();
      switch (kind) {
        case "job": {
          const row = unwrap(await db.from("jobs").select("number, title").eq("id", id!).single());
          return `Job #${row.number}${row.title ? ` · ${row.title}` : ""}`; // i18n-ignore: the model is told this label, and a chat keeps it; contextWords puts it into the screen's language
        }
        case "client":
          return unwrap(await db.from("clients").select("display_name").eq("id", id!).single()).display_name ?? "This client";
        case "quote": {
          const row = unwrap(await db.from("quotes").select("number, title").eq("id", id!).single());
          return `Quote #${row.number}${row.title ? ` · ${row.title}` : ""}`; // i18n-ignore: the model is told this label, and a chat keeps it; contextWords puts it into the screen's language
        }
        case "invoice": {
          const row = unwrap(await db.from("invoices").select("number, subject").eq("id", id!).single());
          return `Invoice #${row.number}${row.subject ? ` · ${row.subject}` : ""}`; // i18n-ignore: the model is told this label, and a chat keeps it; contextWords puts it into the screen's language
        }
        default: {
          const row = unwrap(await db.from("requests").select("number, title").eq("id", id!).single());
          return `Request #${row.number}${row.title ? ` · ${row.title}` : ""}`; // i18n-ignore: the model is told this label, and a chat keeps it; contextWords puts it into the screen's language
        }
      }
    },
  });
  if (!kind || !id) return null;
  return { kind, id, label: (data ?? `This ${kind}`).slice(0, 120) }; // i18n-ignore: the model is told this label, and a chat keeps it; contextWords puts it into the screen's language
}

/**
 * A context's label as the person reads it. The label itself stays English (it is what the model is told and
 * what a chat keeps), so this puts only its fixed words into the screen's language; a title stays as typed.
 */
export function contextWords(context: Pick<ChatContext, "label">): string {
  const found = /^(Job|Quote|Invoice|Request) #(\d+)([\s\S]*)$/.exec(context.label);
  if (found) {
    const number = found[2]!;
    const named = found[1] === "Job" ? t("Job #{number}", { number }) : found[1] === "Quote" ? t("Quote #{number}", { number }) : found[1] === "Invoice" ? t("Invoice #{number}", { number }) : t("Request #{number}", { number });
    return `${named}${found[3]}`;
  }
  switch (context.label) {
    case "This client": return t("This client");
    case "This job": return t("This job");
    case "This quote": return t("This quote");
    case "This invoice": return t("This invoice");
    case "This request": return t("This request");
    default: return context.label;
  }
}

/** A model's note for the menu, in the language of the screen: a size is kept, and "On your own server" and the rest are put into Spanish piece by piece ("8B · On your own server"). */
export function modelAbout(about: string | undefined): string {
  return (about ?? "").split(" · ").map((part) => t(part)).join(" · ");
}
