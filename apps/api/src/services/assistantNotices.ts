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

/** What a run that has stopped has to say to its person, or null when there's nothing to tell (they stopped it themselves). */
export function runNotice(status: ChatRun["status"], answer: MessageRow | null, chatTitle: string, t: Translate = translator("en")): { title: string; body: string | null } | null {
  const chat = chatTitle.replace(/\s+/g, " ").trim().slice(0, 120) || "Chat";
  if (status === "paused") return { title: `Tavo is waiting for you: ${chat}`, body: "Open the chat and it carries on." };
  if (status === "failed") return { title: `Tavo couldn't finish: ${chat}`, body: "Open the chat to see how far it got." };
  if (status !== "done" || !answer) return null;
  if (awaitsDecision(answer)) {
    const asked = (answer.questions ?? []).filter((q) => q.state === "waiting");
    // An OK and a question can't both be waiting: Tavo asks in a step of its own.
    if (asked.length) return { title: `Tavo has a question: ${chat}`, body: plainAnswer(asked.map((q) => q.question).join(" ")) || null };
    const changes = answer.changes.filter((c) => c.state === "waiting").map((c) => changeLine(c, t));
    return { title: `Tavo needs your OK: ${chat}`, body: plainAnswer(changes.slice(0, 3).join(" · ")) || null };
  }
  return { title: `Tavo finished: ${chat}`, body: plainAnswer(answerPieces(answer).words) || null };
}

/** Puts it on their bell. It never holds up or fails the run it's about. */
export async function tellRunStopped(admin: Db, run: { id: string; company_id: string; user_id: string; chat_id: string; answer_id: string; payload?: unknown }, status: ChatRun["status"]): Promise<void> {
  const [chat, answer] = await Promise.all([
    admin.from("assistant_chats").select("title").eq("id", run.chat_id).maybeSingle(),
    admin.from("assistant_messages").select("*").eq("id", run.answer_id).maybeSingle(),
  ]);
  // The chat was deleted meanwhile, or can't be read: there's nothing to open.
  if (chat.error || answer.error || !chat.data) return;
  const notice = runNotice(status, answer.data as unknown as MessageRow | null, chat.data.title ?? "", translator((run.payload as { locale?: string | null } | undefined)?.locale));
  if (!notice) return;
  await noteFailedWrite(
    admin.from("notifications").insert({ company_id: run.company_id, user_id: run.user_id, kind: "tavo", title: notice.title, body: notice.body, link: `/assistant/${run.chat_id}` }),
    "tell someone Tavo has stopped working in their chat",
    { run_id: run.id },
  );
}
