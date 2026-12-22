/**
 * Telling someone that Tavo's work in their own chat has come to a stop while they weren't looking
 * at it: it finished, it needs their OK or an answer, it couldn't finish, or it's waiting for them
 * to open Crewtavo. A notification of the "tavo" kind, so it's on the bell and goes to their phone,
 * email or texts as their "Other alerts" do (services/delivery.ts). Whoever has the chat open and
 * in view isn't told: assistantRuns.ts knows who that is.
 *
 * The title is one of the shapes in core's i18n/es/notices.ts, written in English and read in each
 * person's language; the body is Tavo's own words, left as it wrote them, or names the change that
 * waits in the language the question was asked in.
 */
import { answerPieces, type ChatChange, type ChatRun } from "@crewtavo/core/assistantChat";
import { translator, type Translate } from "@crewtavo/core/i18n";
import { botPath } from "@crewtavo/core/ongoing";
import { noteFailedWrite } from "../lib/dbWrite";
import type { Db } from "../lib/supabase";
import { awaitsDecision, type MessageRow } from "./assistantChat";

/** How much of what Tavo said goes in a notification: about what a phone shows before it's opened. */
const MOST_WORDS = 220;

/** An answer's words as a line or two of plain text: no headings, bold, links, tables or code. */
export function plainAnswer(markdown: string, most = MOST_WORDS): string {
  const text = markdown
    .replace(/```[\s\S]*?(?:```|$)/g, " ")
    .split("\n")
    // A table's rows, and the rule under its head, read as noise in a line of text.
    .filter((line) => !/^\s*\|/.test(line) && !/^\s*(?:[-*_]\s*){3,}$/.test(line))
    .map((line) => line.replace(/^\s*(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/, ""))
    .join(" ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__|`|~~)/g, "")
    .replace(/(^|[\s(])[*_](\S(?:[^*_]*\S)?)[*_](?=$|[\s).,;:!?])/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length <= most) return text;
  const cut = text.slice(0, most - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > most / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.]+$/, "")}…`;
}

/** A change waiting for an OK, in a few words: its own summary, or what kind it is and the title it would have ("Create a quote: Spring cleanup"). */
function changeLine(change: ChatChange, t: Translate): string {
  if (change.summary && change.summary !== change.label) return change.summary;
  const title = change.details.find(([name]) => name === "Title")?.[1];
  return title ? `${t(change.label)}: ${title}` : t(change.label);
}

/** What an answer waits for, in a line: its question, or the changes it asks an OK for. Empty when it waits for nothing. */
export function whatWaits(answer: MessageRow, t: Translate): string {
  if (!awaitsDecision(answer)) return "";
  const asked = (answer.questions ?? []).filter((q) => q.state === "waiting");
  // An OK and a question can't both be waiting: Tavo asks in a step of its own.
  if (asked.length) return plainAnswer(asked.map((q) => q.question).join(" "));
  const changes = answer.changes.filter((c) => c.state === "waiting").map((c) => changeLine(c, t));
  return plainAnswer(changes.slice(0, 3).join(" · "));
}

const oneName = (name: string) => name.replace(/\s+/g, " ").trim().slice(0, 120) || "Chat";

/** The same from a bot, which speaks for itself: a message from it, by its name. */
function botNotice(status: ChatRun["status"], answer: MessageRow | null, bot: string, t: Translate): { title: string; body: string | null } | null {
  if (status === "paused") return { title: `Waiting for you: ${bot}`, body: "Open the chat and it carries on." };
  if (status === "failed") return { title: `Couldn't finish: ${bot}`, body: "Open the chat to see how far it got." };
  if (status !== "done" || !answer) return null;
  if (!awaitsDecision(answer)) return { title: `Message from ${bot}`, body: plainAnswer(answerPieces(answer).words) || null };
  return { title: (answer.questions ?? []).some((q) => q.state === "waiting") ? `Question from ${bot}` : `Needs your OK: ${bot}`, body: whatWaits(answer, t) || null };
}

/** What a run that has stopped has to say to its person, or null when there's nothing to tell (they stopped it themselves). */
export function runNotice(status: ChatRun["status"], answer: MessageRow | null, chatTitle: string, t: Translate = translator("en")): { title: string; body: string | null } | null {
  const chat = oneName(chatTitle);
  if (status === "paused") return { title: `Tavo is waiting for you: ${chat}`, body: "Open the chat and it carries on." };
  if (status === "failed") return { title: `Tavo couldn't finish: ${chat}`, body: "Open the chat to see how far it got." };
  if (status !== "done" || !answer) return null;
  if (awaitsDecision(answer)) {
    const question = (answer.questions ?? []).some((q) => q.state === "waiting");
    return { title: question ? `Tavo has a question: ${chat}` : `Tavo needs your OK: ${chat}`, body: whatWaits(answer, t) || null };
  }
  return { title: `Tavo finished: ${chat}`, body: plainAnswer(answerPieces(answer).words) || null };
}

/**
 * Whether what stopped was a quiet check of ongoing work: Tavo said nothing in it needs its person
 * (finish_check), and it did simply finish. One that needs an OK or an answer, that failed, or that
 * waits for them isn't quiet whatever Tavo said of it, and shows in its bot's conversation. A check that
 * finished without finish_check gets the start of its answer as its line, so the bots' list says something.
 */
export async function quietCheck(admin: Db, run: { id: string; chat_id: string; answer_id: string }, status: ChatRun["status"]): Promise<boolean> {
  const { data: chat } = await admin.from("assistant_chats").select("quiet, prompt_id, check_result").eq("id", run.chat_id).maybeSingle();
  if (!chat || (!chat.quiet && (!chat.prompt_id || chat.check_result))) return false;
  if (status === "done") {
    const { data: answer } = await admin.from("assistant_messages").select("*").eq("id", run.answer_id).maybeSingle();
    if (answer && !awaitsDecision(answer as unknown as MessageRow)) {
      if (chat.quiet) return true;
      const line = plainAnswer(answerPieces(answer as unknown as MessageRow).words, 160);
      if (line) await noteFailedWrite(admin.from("assistant_chats").update({ check_result: line }).eq("id", run.chat_id), "write down what came of a check", { run_id: run.id });
    }
  }
  if (!chat.quiet) return false;
  await noteFailedWrite(admin.from("assistant_chats").update({ quiet: false }).eq("id", run.chat_id), "show a check in its bot's conversation", { run_id: run.id });
  return false;
}

/** Where the bell takes them: the chat itself, or, for a bot's own chat or a check of its work, that bot's conversation. */
export const noticeLink = (chat: { id: string; bot_id: string | null }) => (chat.bot_id ? botPath(chat.bot_id, chat.id) : `/assistant/${chat.id}`);

/** Puts it on their bell. It never holds up or fails the run it's about. */
export async function tellRunStopped(admin: Db, run: { id: string; company_id: string; user_id: string; chat_id: string; answer_id: string; payload?: unknown }, status: ChatRun["status"]): Promise<void> {
  const [chat, answer] = await Promise.all([
    admin.from("assistant_chats").select("id, title, check_result, bot_id").eq("id", run.chat_id).maybeSingle(),
    admin.from("assistant_messages").select("*").eq("id", run.answer_id).maybeSingle(),
  ]);
  // The chat was deleted meanwhile, or can't be read: there's nothing to open.
  if (chat.error || answer.error || !chat.data) return;
  const t = translator((run.payload as { locale?: string | null } | undefined)?.locale);
  const said = answer.data as unknown as MessageRow | null;
  // A check is named for its work, and what it says comes from the bot that keeps that up.
  const bot = chat.data.bot_id && chat.data.bot_id !== run.chat_id ? (await admin.from("assistant_chats").select("title").eq("id", chat.data.bot_id).maybeSingle()).data?.title : chat.data.title;
  const notice = chat.data.bot_id ? botNotice(status, said, oneName(bot ?? ""), t) : runNotice(status, said, chat.data.title ?? "", t);
  if (!notice) return;
  // A check of ongoing work says what came of it in a line of its own, better than the start of its answer does.
  if (status === "done" && chat.data.check_result && answer.data && !awaitsDecision(answer.data as unknown as MessageRow)) notice.body = plainAnswer(chat.data.check_result);
  // Somebody Tavo has just emailed doesn't get a second email to say so; the bell, a text and push are as they chose.
  const emailed = status === "done" && said !== null && !awaitsDecision(said) && (said.steps ?? []).some((step) => step.tool === "email_me" && step.ok);
  await noteFailedWrite(
    admin.from("notifications").insert({ company_id: run.company_id, user_id: run.user_id, kind: "tavo", title: notice.title, body: notice.body, link: noticeLink(chat.data), ...(emailed ? { delivery: { email: "sent" } } : {}) }),
    "tell someone Tavo has stopped working in their chat",
    { run_id: run.id },
  );
}
