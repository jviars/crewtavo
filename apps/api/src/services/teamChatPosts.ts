/**
 * Writing in Team chat as the signed-in person: a message sent now (POST /chat/channels/:id/messages
 * in routes/chat.ts, and Tavo's post_team_chat), one to send later, and the conversation a direct
 * message goes in. The database decides who may (chat_messages_insert, chat_scheduled_insert,
 * chat_start_direct) and notifies the people it should (private.chat_notify_mentions).
 */
import type { z } from "zod";
import type { Env } from "../env";
import { toChannel, toUser, type ChatEvent } from "../lib/chatHub";
import { HttpError } from "../lib/http";
import { allow } from "../lib/limit";
import { reportError } from "../lib/monitoring";
import { adminClient, type Db } from "../lib/supabase";
import { attachment, chatDbError, chatEnabled, MESSAGE_COLUMNS, OFF, shapeMessages, type ChatMessageOut, type MessageRow } from "../routes/chat";

/** Messages one person can send in a minute: far more than anyone types, few enough that no one floods everyone's notifications. */
const POSTS_PER_MINUTE = 30;

/** The person writing, with their own client: row-level security holds every write here to what they may do. */
export interface ChatWriter {
  db: Db;
  env: Env;
  companyId: string;
  userId: string;
}

interface NewMessage {
  /** Chosen by the browser, so one sent again is the same message. */
  id?: string;
  body: string;
  attachments?: Array<z.infer<typeof attachment>>;
  job_id?: string | null;
  reply_to?: string | null;
  thread_root?: string | null;
  also_in_channel?: boolean;
}

/** Tell the channel, without holding up the answer to the person who wrote. */
function publish(who: ChatWriter, channelId: string, event: ChatEvent) {
  toChannel(adminClient(who.env), who.companyId, channelId, event).catch((error) => reportError(error, { feature: "chat-live" }));
}

/** A thread's root with its new count of replies, to everyone looking at its channel (after the answer, like publish). */
export async function publishRoot(who: ChatWriter, rootId: string) {
  const { data, error } = await who.db.from("chat_messages").select(MESSAGE_COLUMNS).eq("id", rootId).maybeSingle();
  if (error || !data) return;
  const [root] = await shapeMessages(who.db, who.companyId, [data as MessageRow]);
  publish(who, root.channel_id, { type: "message_updated", channel_id: root.channel_id, message: root });
}

/** Sends a message to a channel, and to the open screens looking at it. `sentBefore`: it was sent already under the same id, so nothing new went out. */
export async function postTeamChat(who: ChatWriter, channelId: string, given: NewMessage): Promise<{ message: ChatMessageOut; sentBefore: boolean }> {
  const { db, env, companyId, userId } = who;
  if (!(await chatEnabled(env, companyId))) throw new HttpError(409, OFF);
  // Each message can notify a whole channel, so one person can't send a flood of them.
  if (!(await allow(env, `chat-post:${userId}`, POSTS_PER_MINUTE, 60))) {
    throw new HttpError(429, "That's a lot of messages at once. Wait a moment, then send it again.");
  }
  const { data, error } = await db
    .from("chat_messages")
    .insert({
      ...(given.id && { id: given.id }),
      company_id: companyId, channel_id: channelId, author_id: userId, body: given.body, attachments: (given.attachments ?? []) as never, job_id: given.job_id ?? null, reply_to: given.reply_to ?? null,
      thread_root: given.thread_root ?? null, also_in_channel: given.thread_root ? given.also_in_channel ?? false : false,
    })
    .select(MESSAGE_COLUMNS)
    .single();
  if (error) {
    // Sent before: the answer is that message, once, as long as it's theirs in this channel.
    if (error.code === "23505" && given.id) {
      const sent = (await db.from("chat_messages").select(MESSAGE_COLUMNS).eq("id", given.id).maybeSingle()).data as MessageRow | null;
      if (sent && sent.author_id === userId && sent.channel_id === channelId) return { message: (await shapeMessages(db, companyId, [sent]))[0], sentBefore: true };
      throw new HttpError(409, "That message can't be sent again. Write it again.");
    }
    throw chatDbError(error);
  }
  const [message] = await shapeMessages(db, companyId, [data as MessageRow]);
  publish(who, channelId, { type: "message", channel_id: channelId, message });
  if (message.thread_root) publishRoot(who, message.thread_root).catch((error) => reportError(error, { feature: "chat-live" }));
  return { message, sentBefore: false };
}

/** Keeps a message to be sent at a time, as Send later does (POST /chat/channels/:id/scheduled in routes/chatField.ts): the server sends it as its author, who can change it or take it back until then. */
export async function scheduleTeamChat(who: ChatWriter, channelId: string, given: { body: string; job_id?: string | null; send_at: string }) {
  if (!(await chatEnabled(who.env, who.companyId))) throw new HttpError(409, OFF);
  const { error } = await who.db
    .from("chat_scheduled_messages")
    .insert({ company_id: who.companyId, channel_id: channelId, author_id: who.userId, body: given.body, job_id: given.job_id ?? null, send_at: given.send_at });
  if (error) throw error.code === "22023" && /next year/.test(error.message) ? new HttpError(400, "Pick a time from now to a year ahead.") : chatDbError(error);
  toUser(who.companyId, who.userId, { type: "scheduled", channel_id: channelId });
}

/** The conversation with these people, the one there already is or a new one, as POST /chat/direct has it (routes/chatDirect.ts). The database checks direct messages are on and that everyone is on the team. */
export async function directChat(who: ChatWriter, people: string[]): Promise<string> {
  const { data, error } = await who.db.rpc("chat_start_direct", { p_company: who.companyId, p_people: people });
  if (error) throw chatDbError(error);
  // Their open tabs list it at once; the others hear of it with its first message.
  toUser(who.companyId, who.userId, { type: "channels" });
  return data;
}
