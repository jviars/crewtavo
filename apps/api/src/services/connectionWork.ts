/**
 * What connected businesses do together (services/connections.ts connects them): pass clients on,
 * message each other, see when the other is busy, and offer work to a sub who runs their own
 * Crewtavo (supabase/migrations/20261219000100…000300).
 *
 * Every message from the other side is theirs to word, so each is checked here before anything is
 * kept: its shape and sizes, and that this connection lets them do it (`allow`, chosen by people
 * here). Nothing they send names a company: everything is kept under the connection's own company,
 * and anything it points at (a referral, an offer's pay) must belong to this very connection. What
 * we send them is only what the person sending chose (a referral), or what a sub signed in to our
 * Crewtavo would see (an offer), or only when we're busy (the calendar).
 */
import { addDays, localDate, type IcsItem } from "@crewtavo/core";
import { CONNECTION_LIMITS, connectionHost, type ConnectionMessage, type ConnectionOffer, type ConnectionOfferState, type ConnectionReferral } from "@crewtavo/core/connections";
import { z } from "zod";
import type { Env } from "../env";
import { noteFailedWrite } from "../lib/dbWrite";
import { HttpError } from "../lib/http";
import type { Db } from "../lib/supabase";
import {
  CONNECTION_COLUMNS,
  ConnectRefusal,
  companyConnection,
  endedByThem,
  oneLine,
  plainText,
  queueMessage,
  sendToPeer,
  tell,
  type ConnectionRow,
} from "./connections";

const L = CONNECTION_LIMITS;

/** Whether this connection lets the other side do `what` here; a 403 they won't try again when it doesn't. */
function mustAllow(conn: ConnectionRow, what: "referrals" | "calendar" | "work" | "messages") {
  if (conn.status !== "active" || !conn.allow.includes(what)) throw new ConnectRefusal(403, "not_allowed", "This business doesn't allow that.");
}

/** Checked by zod, or a 400 they won't try again. */
function parse<S extends z.ZodType>(schema: S, data: unknown): z.infer<S> {
  const parsed = schema.safeParse(data);
  if (!parsed.success) throw new ConnectRefusal(400, "bad_request", "That message isn't one Crewtavo understands.");
  return parsed.data;
}

/** A person's name here, for the other side to see who sent something. */
async function personName(admin: Db, userId: string): Promise<string | null> {
  const { data } = await admin.from("profiles").select("full_name").eq("user_id", userId).maybeSingle();
  return oneLine(data?.full_name, L.name);
}

/** Their name and address, for words here. */
const who = (conn: ConnectionRow) => conn.peer_name ?? connectionHost(conn.peer_url);

/** One notice to one person here (the one who sent a referral). */
async function tellPerson(admin: Db, companyId: string, userId: string | null, title: string, body: string | null, link: string) {
  if (!userId) return;
  await noteFailedWrite(
    admin.from("notifications").insert({ company_id: companyId, user_id: userId, kind: "connection", title: title.slice(0, 300), body, link }),
    "tell someone about a connected business",
    { company_id: companyId },
  );
}

/** Whether a notice for this link went to this company in the last five minutes: a conversation makes one, not one per message. */
async function toldLately(admin: Db, companyId: string, link: string) {
  const { data } = await admin
    .from("notifications")
    .select("id")
    .eq("company_id", companyId)
    .eq("kind", "connection")
    .eq("link", link)
    .is("read_at", null)
    .gt("created_at", new Date(Date.now() - 5 * 60_000).toISOString())
    .limit(1);
  return Boolean(data?.length);
}

/** Whether one business has filled the bell with notices about its offers this hour (20 at most): the offers still show on its page. */
async function offerNoticesFull(admin: Db, companyId: string, link: string) {
  const { data, error } = await admin
    .from("notifications")
    .select("title, created_at")
    .eq("company_id", companyId)
    .eq("kind", "connection")
    .eq("link", link)
    .gt("created_at", new Date(Date.now() - 3_600_000).toISOString())
    .limit(1000);
  if (error) throw new Error(error.message);
  return new Set((data ?? []).map((n) => `${n.created_at}|${n.title}`)).size >= 20;
}

/** How many of a kind they've sent in the last day: a busy partner sends a few, never thousands. */
async function sentToday(admin: Db, table: "connection_referrals" | "connection_messages", conn: ConnectionRow, direction: "received" | "in") {
  const { count, error } = await admin
    .from(table)
    .select("id", { count: "exact", head: true })
    .eq("connection_id", conn.id)
    .eq("direction", direction)
    .gt("created_at", new Date(Date.now() - 86_400_000).toISOString());
  if (error) throw new Error(error.message);
  return count ?? 0;
}

// ---------------------------------------------------------------------------------------------
// Referrals: passing a client on
// ---------------------------------------------------------------------------------------------

const text = (max: number) => z.string().max(max * 4).transform((v) => oneLine(v, max)).nullable().optional();
const email = z.string().trim().max(254).regex(/^[^@\s]+@[^@\s]+\.[^@\s]+$/).nullable().optional();
const phone = z.string().trim().max(30).regex(/^[0-9+().\-\s]{3,30}$/).nullable().optional();

const referralClient = z.object({ name: text(120), company_name: text(120), email, phone });
const referralProperty = z.object({ line1: text(200), line2: text(200), city: text(100), region: text(100), postal_code: text(20) });
const referralIn = z.object({
  id: z.uuid(),
  client: referralClient,
  property: referralProperty.nullable().optional(),
  title: z.string().max(L.referralTitle * 4),
  details: z.string().max(L.referralDetails * 4).nullable().optional(),
  note: z.string().max(L.referralNote * 4).nullable().optional(),
  sent_by_name: z.string().max(L.name * 4).nullable().optional(),
});

const REFERRAL_COLUMNS = "id, connection_id, direction, client, property, title, details, note, sent_by_name, status, request_id, client_id, answered_at, created_at";

/** What the person sending chose to pass on, from what they can see (their own client, under row-level security). */
export interface SendReferralBody {
  client_id: string;
  request_id?: string | null;
  include: { email: boolean; phone: boolean; address: boolean };
  title: string;
  details?: string | null;
  note?: string | null;
}

/** A client passed on to a connected business. Read with the person's own access, so they can only send what they can see. */
export async function sendReferral(admin: Db, db: Db, companyId: string, userId: string, connId: string, body: SendReferralBody): Promise<ConnectionReferral> {
  const conn = await companyConnection(admin, companyId, connId);
  if (conn.status !== "active" || !conn.peer_allows.includes("referrals")) throw new HttpError(403, `${who(conn)} doesn't take clients from you through Crewtavo.`);
  const { data: client, error } = await db.from("clients").select("id, display_name, company_name, email, phone").eq("id", body.client_id).eq("company_id", companyId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!client) throw new HttpError(404, "That client isn't here.");
  let propertyId: string | null = null;
  if (body.request_id) {
    const { data: request } = await db.from("requests").select("id, client_id, property_id").eq("id", body.request_id).eq("company_id", companyId).maybeSingle();
    if (!request || request.client_id !== client.id) throw new HttpError(404, "That request isn't this client's.");
    propertyId = request.property_id;
  }
  let property: Record<string, string | null> | null = null;
  if (body.include.address) {
    let query = db.from("properties").select("line1, line2, city, region, postal_code").eq("client_id", client.id).eq("company_id", companyId);
    query = propertyId ? query.eq("id", propertyId) : query.order("created_at").limit(1);
    const { data: found } = await query.maybeSingle();
    property = found ? { line1: found.line1, line2: found.line2, city: found.city, region: found.region, postal_code: found.postal_code } : null;
  }
  const sent = {
    client: Object.fromEntries(Object.entries({
      name: oneLine(client.display_name, 120),
      company_name: oneLine(client.company_name, 120),
      email: body.include.email ? oneLine(client.email, 254) : null,
      phone: body.include.phone ? oneLine(client.phone, 30) : null,
    }).filter(([, v]) => v)),
    property: property && Object.fromEntries(Object.entries(property).map(([k, v]) => [k, oneLine(v, k === "postal_code" ? 20 : 200)]).filter(([, v]) => v)),
    title: oneLine(body.title, L.referralTitle) ?? "A client for you",
    details: plainText(body.details, L.referralDetails),
    note: plainText(body.note, L.referralNote),
    sent_by_name: await personName(admin, userId),
  };
  const { data: row, error: saved } = await admin
    .from("connection_referrals")
    .insert({ company_id: companyId, connection_id: conn.id, direction: "sent", ...sent, sent_by: userId, client_id: client.id, request_id: body.request_id ?? null })
    .select(REFERRAL_COLUMNS)
    .single();
  if (saved) throw new Error(saved.message);
  await queueMessage(admin, conn, "referral.new", { id: row.id, ...sent }, userId);
  return { ...(row as unknown as ConnectionReferral), peer_name: conn.peer_name, peer_host: connectionHost(conn.peer_url) };
}

/** referral.new: a client they passed to us, to look at. It isn't a client here until someone takes it on. */
export async function receiveReferral(admin: Db, conn: ConnectionRow, data: unknown) {
  mustAllow(conn, "referrals");
  const r = parse(referralIn, data);
  if ((await sentToday(admin, "connection_referrals", conn, "received")) >= 200) throw new ConnectRefusal(429, "too_many", "That's more clients than Crewtavo takes in a day from one business.");
  const client = Object.fromEntries(Object.entries(r.client).filter(([, v]) => v));
  const property = r.property ? Object.fromEntries(Object.entries(r.property).filter(([, v]) => v)) : null;
  const title = oneLine(r.title, L.referralTitle);
  if (!title || (!client.name && !client.company_name)) throw new ConnectRefusal(400, "bad_request", "A referral needs a client's name and what it's for.");
  const { error } = await admin.from("connection_referrals").insert({
    company_id: conn.company_id,
    connection_id: conn.id,
    direction: "received",
    remote_id: r.id,
    client,
    property: property && Object.keys(property).length ? property : null,
    title,
    details: plainText(r.details, L.referralDetails),
    note: plainText(r.note, L.referralNote),
    sent_by_name: oneLine(r.sent_by_name, L.name),
  });
  if (error?.code === "23505") return { ok: true };
  if (error) throw new Error(error.message);
  await tell(admin, conn.company_id, "sales", `${who(conn)} sent you a client: ${client.name ?? client.company_name}`, title, `/connections/${conn.id}?tab=referrals`);
  return { ok: true };
}

/** A referral sent to us, taken on (a client and a request here) or turned down; they're told which. */
export async function answerReferral(admin: Db, companyId: string, userId: string, referralId: string, take: boolean) {
  const { data: found, error } = await admin.from("connection_referrals").select("id, connection_id, remote_id, status").eq("id", referralId).eq("company_id", companyId).eq("direction", "received").maybeSingle();
  if (error) throw new Error(error.message);
  if (!found) throw new HttpError(404, "That referral isn't here.");
  if (found.status !== "waiting") throw new HttpError(409, "Someone has already answered this referral.");
  const conn = await companyConnection(admin, companyId, found.connection_id);
  let requestId: string | null = null;
  if (take) {
    const { data: made, error: takeError } = await admin.rpc("connection_take_referral", { p_company: companyId, p_referral: referralId, p_user: userId });
    if (takeError) throw new Error(takeError.message);
    if (!made) throw new HttpError(409, "Someone has already answered this referral.");
    requestId = (made as { request_id: string }).request_id;
  } else {
    const { data: declined, error: declineError } = await admin
      .from("connection_referrals")
      .update({ status: "declined", answered_at: new Date().toISOString(), answered_by: userId })
      .eq("id", referralId)
      .eq("company_id", companyId)
      .eq("status", "waiting")
      .select("id");
    if (declineError) throw new Error(declineError.message);
    if (!declined?.length) throw new HttpError(409, "Someone has already answered this referral.");
  }
  if (conn.status === "active") await queueMessage(admin, conn, "referral.answer", { id: found.remote_id, accepted: take }, userId);
  return { request_id: requestId };
}

/** referral.answer: they took on a client we sent them, or turned it down. Only a referral we sent over this connection. */
export async function receiveReferralAnswer(admin: Db, conn: ConnectionRow, data: unknown) {
  const r = parse(z.object({ id: z.uuid(), accepted: z.boolean() }), data);
  const { data: rows, error } = await admin
    .from("connection_referrals")
    .update({ status: r.accepted ? "accepted" : "declined", answered_at: new Date().toISOString() })
    .eq("id", r.id)
    .eq("connection_id", conn.id)
    .eq("company_id", conn.company_id)
    .eq("direction", "sent")
    .eq("status", "waiting")
    .select("sent_by, client");
  if (error) throw new Error(error.message);
  const row = rows?.[0];
  if (row) {
    const name = (row.client as { name?: string } | null)?.name ?? "your client";
    await tellPerson(admin, conn.company_id, row.sent_by, r.accepted ? `${who(conn)} took on ${name}` : `${who(conn)} turned down ${name}`, null, `/connections/${conn.id}?tab=referrals`);
  }
  return { ok: true };
}

/** Referrals for the app: one connection's, or every waiting one sent to us. */
export async function listReferrals(admin: Db, companyId: string, filter: { connectionId?: string; waiting?: boolean }): Promise<ConnectionReferral[]> {
  let query = admin.from("connection_referrals").select(`${REFERRAL_COLUMNS}, connection:connections(peer_name, peer_url)`).eq("company_id", companyId);
  if (filter.connectionId) query = query.eq("connection_id", filter.connectionId);
  if (filter.waiting) query = query.eq("direction", "received").eq("status", "waiting");
  const { data, error } = await query.order("created_at", { ascending: false }).limit(200);
  if (error) throw new Error(error.message);
  const rows = data ?? [];
  const matches = new Map<string, { id: string; name: string }>();
  if (rows.some((r) => r.direction === "received" && r.status === "waiting")) {
    const { data: found, error: matchError } = await admin.rpc("connection_referral_matches", { p_company: companyId });
    if (matchError) throw new Error(matchError.message);
    for (const m of found ?? []) matches.set(m.referral_id, { id: m.client_id, name: m.client_name });
  }
  return rows.map(({ connection, ...r }) => {
    const c = connection as unknown as { peer_name: string | null; peer_url: string | null } | null;
    return { ...(r as unknown as ConnectionReferral), peer_name: c?.peer_name ?? null, peer_host: connectionHost(c?.peer_url), matches: matches.get(r.id) ?? null };
  });
}

// ---------------------------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------------------------

export async function listMessages(admin: Db, companyId: string, connId: string): Promise<ConnectionMessage[]> {
  const { data, error } = await admin
    .from("connection_messages")
    .select("id, direction, body, author_name, created_at")
    .eq("company_id", companyId)
    .eq("connection_id", connId)
    .order("created_at", { ascending: false })
    .limit(300);
  if (error) throw new Error(error.message);
  return ((data ?? []) as ConnectionMessage[]).reverse();
}

export async function sendConnectionMessage(admin: Db, companyId: string, userId: string, connId: string, body: string): Promise<ConnectionMessage> {
  const conn = await companyConnection(admin, companyId, connId);
  if (conn.status !== "active" || !conn.peer_allows.includes("messages")) throw new HttpError(403, `${who(conn)} doesn't take messages through Crewtavo.`);
  const words = plainText(body, L.message);
  if (!words) throw new HttpError(400, "Write a message first.");
  const author = await personName(admin, userId);
  const { data: row, error } = await admin
    .from("connection_messages")
    .insert({ company_id: companyId, connection_id: conn.id, direction: "out", body: words, author_id: userId, author_name: author })
    .select("id, direction, body, author_name, created_at")
    .single();
  if (error) throw new Error(error.message);
  await queueMessage(admin, conn, "message.new", { id: row.id, body: words, author_name: author }, userId);
  return row as ConnectionMessage;
}

/** message.new: plain text from them, shown as text. */
export async function receiveMessage(admin: Db, conn: ConnectionRow, data: unknown) {
  mustAllow(conn, "messages");
  const m = parse(z.object({ id: z.uuid(), body: z.string().max(L.message * 4), author_name: z.string().max(L.name * 4).nullable().optional() }), data);
  const words = plainText(m.body, L.message);
  if (!words) throw new ConnectRefusal(400, "bad_request", "That message is empty.");
  if ((await sentToday(admin, "connection_messages", conn, "in")) >= 1000) throw new ConnectRefusal(429, "too_many", "That's more messages than Crewtavo takes in a day from one business.");
  const { error } = await admin
    .from("connection_messages")
    .insert({ company_id: conn.company_id, connection_id: conn.id, direction: "in", remote_id: m.id, body: words, author_name: oneLine(m.author_name, L.name) });
  if (error?.code === "23505") return { ok: true };
  if (error) throw new Error(error.message);
  const link = `/connections/${conn.id}`;
  if (!(await toldLately(admin, conn.company_id, link))) {
    await tell(admin, conn.company_id, null, `Message from ${who(conn)}`, Array.from(words).slice(0, 140).join(""), link);
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------
// The calendar: when we're busy, and theirs on our schedule
// ---------------------------------------------------------------------------------------------

const HALF_HOUR = 30 * 60_000;

/**
 * Our busy blocks: each visit rounded out to the half hour, and those that overlap or meet joined,
 * so neither a visit's exact times nor how many there were in a stretch goes out.
 */
export function mergeBusy(rows: Array<{ starts_at: string | null; ends_at: string | null; day: string | null }>) {
  const days = [...new Set(rows.flatMap((r) => (r.day ? [r.day] : [])))].sort();
  const timed = rows
    .flatMap((r) => (r.starts_at && r.ends_at ? [{ start: Date.parse(r.starts_at), end: Date.parse(r.ends_at) }] : []))
    .filter((b) => Number.isFinite(b.start) && Number.isFinite(b.end) && b.end > b.start)
    .map((b) => ({ start: Math.floor(b.start / HALF_HOUR) * HALF_HOUR, end: Math.ceil(b.end / HALF_HOUR) * HALF_HOUR }))
    .sort((a, b) => a.start - b.start);
  const blocks: Array<{ start: number; end: number }> = [];
  for (const b of timed) {
    const last = blocks[blocks.length - 1];
    if (last && b.start <= last.end) last.end = Math.max(last.end, b.end);
    else blocks.push({ ...b });
  }
  return { days, blocks: blocks.map((b) => ({ start: new Date(b.start).toISOString(), end: new Date(b.end).toISOString() })) };
}

/** calendar.read: when we're busy between two days, for a connection that lets them see it. */
export async function answerBusy(admin: Db, conn: ConnectionRow, data: unknown) {
  mustAllow(conn, "calendar");
  const r = parse(z.object({ from: z.iso.date(), to: z.iso.date() }), data);
  const { data: company } = await admin.from("companies").select("timezone").eq("id", conn.company_id).single();
  const today = localDate(new Date(), company?.timezone ?? "UTC");
  // A week back and about six months ahead at most, 190 days in all (as connection_busy_times takes): the future first.
  const to = r.to > addDays(today, 183) ? addDays(today, 183) : r.to;
  const earliest = [addDays(today, -7), addDays(to, -190)].sort().at(-1)!;
  const from = r.from < earliest ? earliest : r.from;
  if (to < from) return { days: [], blocks: [] };
  const { data: rows, error } = await admin.rpc("connection_busy_times", { p_company: conn.company_id, p_from: from, p_to: to });
  if (error) throw new Error(error.message);
  return mergeBusy((rows ?? []) as Array<{ starts_at: string | null; ends_at: string | null; day: string | null }>);
}

const busyAnswer = z.object({
  days: z.array(z.iso.date()).max(400),
  blocks: z.array(z.object({ start: z.iso.datetime({ offset: true }), end: z.iso.datetime({ offset: true }) })).max(5000),
});

/** Their busy times, asked of their Crewtavo, for our schedule. Null when they don't let us, or couldn't be reached (the reason). */
export async function readTheirBusy(env: Env, admin: Db, conn: ConnectionRow, from: string, to: string): Promise<{ days: string[]; blocks: Array<{ start: string; end: string }> } | { error: string }> {
  const answer = await sendToPeer(env, conn, "calendar.read", { from, to });
  if (answer.status === 410) {
    await endedByThem(admin, conn);
    return { error: "They've ended this connection." };
  }
  if (!answer.ok) return { error: answer.status === 403 ? "They don't share when they're busy any more." : answer.error ?? "Couldn't reach them." };
  const parsed = busyAnswer.safeParse(answer.json);
  if (!parsed.success) return { error: "Their Crewtavo answered with something this one can't read." };
  return parsed.data;
}

// ---------------------------------------------------------------------------------------------
// Work offered to us as a sub, from a business we sub for
// ---------------------------------------------------------------------------------------------

const money = z.number().min(0).max(100_000_000);
const day = z.iso.date();
const when = z.iso.datetime({ offset: true });
const words = (max: number) => z.string().max(max * 4);
const offerState = z.object({
  pay_id: z.uuid(),
  as_of: when,
  status: z.enum(["offered", "accepted", "declined", "withdrawn", "expired", "done", "paid", "cancelled"]),
  currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  round: z.number().int().min(0).max(100_000).optional(),
  is_change: z.boolean().optional(),
  can_answer: z.boolean().optional(),
  total: money.optional(),
  lines: z.array(z.object({
    description: words(200), basis: z.string().max(20), unit: words(20).nullable().optional(),
    quantity: z.number().min(0).max(1_000_000), rate: money, amount: money,
  })).max(100).optional(),
  agreed_total: money.optional(),
  job_title: words(200).optional(),
  city: words(100).optional(),
  region: words(100).optional(),
  address: z.object({ line1: words(200).optional(), line2: words(200).optional(), city: words(100).optional(), region: words(100).optional(), postal_code: words(20).optional() }).optional(),
  visits: z.array(z.object({ scheduled_on: day.nullable().optional(), starts_at: when.nullable().optional(), ends_at: when.nullable().optional(), status: z.string().max(20) })).max(400).optional(),
  scope: z.array(z.object({ name: words(200), description: words(2000).nullable().optional(), quantity: z.number().nullable().optional(), unit: words(20).nullable().optional() })).max(200).optional(),
  notes: words(2000).optional(),
  respond_by: when.optional(),
  offered_at: when.optional(),
  outcome: z.string().max(20).optional(),
  answered_at: when.optional(),
  decline_reason: words(500).optional(),
  earned_on: day.optional(),
  paid_at: when.optional(),
  paid_amount: money.optional(),
});

/** Strings in an offer as they're kept: one line each (notes and descriptions keep their lines). */
function cleanState(s: z.infer<typeof offerState>): ConnectionOfferState {
  const line = (v: string | null | undefined, max: number) => oneLine(v, max) ?? undefined;
  return {
    ...s,
    job_title: line(s.job_title, 200),
    city: line(s.city, 100),
    region: line(s.region, 100),
    address: s.address && {
      line1: line(s.address.line1, 200), line2: line(s.address.line2, 200), city: line(s.address.city, 100),
      region: line(s.address.region, 100), postal_code: line(s.address.postal_code, 20),
    },
    lines: s.lines?.map((l) => ({ ...l, description: line(l.description, 200) ?? "", unit: line(l.unit, 20) ?? null })),
    scope: s.scope?.map((l) => ({ ...l, name: line(l.name, 200) ?? "", description: plainText(l.description, 2000), unit: line(l.unit, 20) ?? null })),
    notes: plainText(s.notes, 2000) ?? undefined,
    decline_reason: line(s.decline_reason, 500),
  };
}

const formatMoney = (amount: number | undefined, currency = "USD") => {
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(amount ?? 0);
  } catch {
    return (amount ?? 0).toFixed(2);
  }
};

/** offer.update: an offer from a business we sub for, as it stands now. Kept when it's newer than what we hold. */
export async function receiveOffer(admin: Db, conn: ConnectionRow, data: unknown) {
  mustAllow(conn, "work");
  const { state: raw } = parse(z.object({ state: offerState }), data);
  const state = cleanState(raw);
  // New offers from one business: 200 a day at most (updates to ones we hold always count).
  const offers = () => admin.from("connection_offers").select("id", { count: "exact", head: true }).eq("connection_id", conn.id);
  const held = await offers().eq("remote_pay_id", state.pay_id);
  const today = held.count ? null : await offers().gt("created_at", new Date(Date.now() - 86_400_000).toISOString());
  if (held.error || today?.error) throw new Error((held.error ?? today?.error)!.message);
  if (today && (today.count ?? 0) >= 200) {
    throw new ConnectRefusal(429, "too_many", "That's more offers than Crewtavo takes in a day from one business.");
  }
  const { data: kept, error } = await admin.rpc("connection_offer_keep", {
    p_company: conn.company_id,
    p_connection: conn.id,
    p_pay: state.pay_id,
    p_as_of: state.as_of,
    p_status: state.status,
    p_state: state as never,
  });
  if (error) throw new Error(error.message);
  const result = (kept as Array<{ kept: boolean; was_status: string | null; was_round: number | null }> | null)?.[0];
  if (!result?.kept) return { ok: true };
  const job = state.job_title ?? "a job";
  const link = `/connections/${conn.id}?tab=work`;
  if (await offerNoticesFull(admin, conn.company_id, link)) return { ok: true };
  if (state.status === "offered" && (result.was_status !== "offered" || result.was_round !== (state.round ?? null))) {
    await tell(admin, conn.company_id, null, state.is_change ? `${who(conn)} sent a new price for ${job}` : `${who(conn)} offered you work: ${job}`,
      `${formatMoney(state.total, state.currency)}.${state.respond_by ? " Answer before it runs out." : ""}`, link);
  } else if (state.status === "paid" && result.was_status !== "paid") {
    await tell(admin, conn.company_id, null, `${who(conn)} paid you for ${job}`, `${formatMoney(state.paid_amount, state.currency)}.`, link);
  } else if ((state.status === "withdrawn" || state.status === "cancelled") && result.was_status === "offered") {
    await tell(admin, conn.company_id, null, `${who(conn)} took back the offer for ${job}`, "It can't be answered any more.", link);
  }
  return { ok: true };
}

const OFFER_COLUMNS = "id, connection_id, status, state, answer, answer_round, answered_at, done_at, updated_at";

/** Offers from the businesses we sub for: one connection's, or all that are waiting for an answer. */
export async function listOffers(admin: Db, companyId: string, filter: { connectionId?: string; waiting?: boolean }): Promise<ConnectionOffer[]> {
  let query = admin.from("connection_offers").select(`${OFFER_COLUMNS}, connection:connections(peer_name, peer_url)`).eq("company_id", companyId).neq("status", "cancelled");
  if (filter.connectionId) query = query.eq("connection_id", filter.connectionId);
  if (filter.waiting) query = query.eq("status", "offered");
  const { data, error } = await query.order("updated_at", { ascending: false }).limit(300);
  if (error) throw new Error(error.message);
  return (data ?? []).map(({ connection, ...o }) => {
    const c = connection as unknown as { peer_name: string | null; peer_url: string | null } | null;
    return { ...(o as unknown as ConnectionOffer), peer_name: c?.peer_name ?? null, peer_host: connectionHost(c?.peer_url) };
  });
}

async function ourOffer(admin: Db, companyId: string, id: string) {
  const { data, error } = await admin.from("connection_offers").select(`${OFFER_COLUMNS}, remote_pay_id`).eq("id", id).eq("company_id", companyId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new HttpError(404, "That offer isn't here.");
  return data as unknown as ConnectionOffer & { remote_pay_id: string };
}

/**
 * Our answer to an offer, sent at once so whoever answers hears whether it was taken: an offer can be
 * taken back or run out meanwhile. When their Crewtavo can't be reached it waits in the outbox.
 */
export async function answerOffer(env: Env, admin: Db, companyId: string, userId: string, id: string, body: { accept: boolean; reason?: string | null }) {
  const offer = await ourOffer(admin, companyId, id);
  const state = offer.state;
  const round = state.round ?? 0;
  if (offer.status !== "offered" || !state.can_answer || (state.respond_by && Date.parse(state.respond_by) <= Date.now())) throw new HttpError(409, "This offer isn't open for an answer any more.");
  if (offer.answer && offer.answer_round === round) throw new HttpError(409, "You've already answered this offer.");
  const conn = await companyConnection(admin, companyId, offer.connection_id);
  if (conn.status !== "active") throw new HttpError(409, "You're not connected to this business any more.");
  const reason = body.accept ? null : oneLine(body.reason, L.declineReason);
  const message = { pay_id: offer.remote_pay_id, round, accept: body.accept, reason };
  const answered = { answer: body.accept ? "accepted" : "declined", answer_round: round, answered_at: new Date().toISOString(), answered_by: userId };
  const sent = await sendToPeer(env, conn, "offer.answer", message);
  if (sent.status === 410) {
    await endedByThem(admin, conn);
    throw new HttpError(409, "They've ended this connection.");
  }
  if (!sent.reached || (sent.status !== null && sent.status >= 500)) {
    await queueMessage(admin, conn, "offer.answer", message, userId);
    const { error } = await admin.from("connection_offers").update(answered).eq("id", id);
    if (error) throw new Error(error.message);
    return { queued: true };
  }
  if (!sent.ok) throw new HttpError(409, sent.error ?? "They didn't take the answer.");
  if (sent.json?.taken !== true) throw new HttpError(409, "This offer isn't open for an answer any more. It may have been taken back or run out.");
  const { error } = await admin.from("connection_offers").update(answered).eq("id", id);
  if (error) throw new Error(error.message);
  return { queued: false };
}

/** Work we agreed to, marked done here: they're told (their office finishes it in their records). */
export async function offerDone(admin: Db, companyId: string, userId: string, id: string) {
  const offer = await ourOffer(admin, companyId, id);
  if (offer.status !== "accepted") throw new HttpError(409, "Only work you've agreed to can be marked done.");
  if (offer.done_at) return { ok: true };
  const conn = await companyConnection(admin, companyId, offer.connection_id);
  if (conn.status !== "active") throw new HttpError(409, "You're not connected to this business any more.");
  const { error } = await admin.from("connection_offers").update({ done_at: new Date().toISOString(), done_by: userId }).eq("id", id).is("done_at", null);
  if (error) throw new Error(error.message);
  await queueMessage(admin, conn, "offer.done", { pay_id: offer.remote_pay_id }, userId);
  return { ok: true };
}

/** offer.answer, on the hiring side: the sub's answer, taken only for our offer to the sub linked to this connection, at its round. */
export async function receiveOfferAnswer(admin: Db, conn: ConnectionRow, data: unknown) {
  if (conn.status !== "active") throw new ConnectRefusal(403, "not_allowed");
  const a = parse(z.object({ pay_id: z.uuid(), round: z.number().int().min(1).max(100_000), accept: z.boolean(), reason: z.string().max(L.declineReason * 4).nullable().optional() }), data);
  const { data: taken, error } = await admin.rpc("connection_answer_offer", {
    p_company: conn.company_id,
    p_connection: conn.id,
    p_pay: a.pay_id,
    p_round: a.round,
    p_accept: a.accept,
    p_reason: (a.accept ? null : oneLine(a.reason, L.declineReason)) as never,
  });
  if (error) throw new Error(error.message);
  return { taken: taken === true };
}

/** offer.done, on the hiring side: the sub says the work's done; the subs office hears it. */
export async function receiveOfferDone(admin: Db, conn: ConnectionRow, data: unknown) {
  if (conn.status !== "active") throw new ConnectRefusal(403, "not_allowed");
  const d = parse(z.object({ pay_id: z.uuid() }), data);
  const { data: taken, error } = await admin.rpc("connection_offer_done", { p_company: conn.company_id, p_connection: conn.id, p_pay: d.pay_id });
  if (error) throw new Error(error.message);
  return { taken: taken === true };
}

/**
 * A sub linked to the connection with their own Crewtavo (or unlinked), on the hiring side. Only to
 * an active connection whose business lets us offer it work; their offers out now go to it at once.
 */
export async function linkSub(admin: Db, db: Db, companyId: string, subId: string, connId: string | null) {
  const { data: sub, error } = await db.from("subcontractors").select("id").eq("id", subId).eq("company_id", companyId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!sub) throw new HttpError(404, "That sub isn't here.");
  if (connId) {
    const conn = await companyConnection(admin, companyId, connId);
    if (conn.status !== "active") throw new HttpError(409, "That connection isn't open.");
    if (!conn.peer_allows.includes("work")) throw new HttpError(403, `${who(conn)} hasn't let you offer them work through Crewtavo. They can turn it on for your connection in their own Crewtavo.`);
  }
  const { error: saved } = await admin.from("subcontractors").update({ connection_id: connId }).eq("id", subId).eq("company_id", companyId);
  if (saved) throw new HttpError(saved.code === "23505" ? 409 : 500, saved.code === "23505" ? "That connection is already linked to another sub." : saved.message);
  if (connId) {
    const { data: live } = await admin.from("job_pay").select("id").eq("company_id", companyId).eq("subcontractor_id", subId).in("status", ["offered", "accepted", "done"]).limit(200);
    for (const pay of live ?? []) {
      const { error: queued } = await admin.from("connection_outbox").insert({ company_id: companyId, connection_id: connId, type: "offer.update", subject_id: pay.id });
      if (queued && queued.code !== "23505") throw new Error(queued.message);
    }
  }
  return { connection_id: connId };
}

// ---------------------------------------------------------------------------------------------
// A connected business's calendar on our schedule (integrations/calendars.ts, kind "connection")
// ---------------------------------------------------------------------------------------------

/**
 * What a connection's calendar shows: their busy times when they let us see them, and the work
 * we've agreed to do for them, at its visits' times. `error` says why their busy times aren't there.
 */
export async function connectionCalendarItems(env: Env, admin: Db, connectionId: string, from: Date, to: Date, tz: string): Promise<{ items: IcsItem[]; error: string | null }> {
  const { data, error: readError } = await admin.from("connections").select(CONNECTION_COLUMNS).eq("id", connectionId).maybeSingle();
  if (readError) throw new Error(readError.message);
  const conn = data as ConnectionRow | null;
  if (!conn || conn.status !== "active") return { items: [], error: "You're not connected to this business any more." };
  const items: IcsItem[] = [];
  let error: string | null = null;
  if (conn.peer_allows.includes("calendar")) {
    const theirs = await readTheirBusy(env, admin, conn, localDate(from, tz), localDate(to, tz));
    if ("error" in theirs) error = theirs.error;
    else {
      for (const d of theirs.days) items.push({ key: `busy-day:${d}`, title: "Busy", location: null, description: null, url: null, allDay: true, start: d, end: addDays(d, 1), busy: true, tentative: false });
      for (const b of theirs.blocks) items.push({ key: `busy:${b.start}`, title: "Busy", location: null, description: null, url: null, allDay: false, start: new Date(b.start).toISOString(), end: new Date(b.end).toISOString(), busy: true, tentative: false });
    }
  }
  const { data: offers, error: offersError } = await admin.from("connection_offers").select("state").eq("connection_id", conn.id).in("status", ["accepted", "done"]);
  if (offersError) throw new Error(offersError.message);
  for (const { state } of (offers ?? []) as unknown as Array<{ state: ConnectionOfferState }>) {
    const place = state.address ? [state.address.line1, state.address.city, state.address.region].filter(Boolean).join(", ") : [state.city, state.region].filter(Boolean).join(", ");
    (state.visits ?? []).forEach((v, i) => {
      if (v.status === "cancelled") return;
      const common = { key: `work:${state.pay_id}:${i}`, title: state.job_title ?? "Work", location: place || null, description: `Work for ${who(conn)}`, url: null, busy: true, tentative: false };
      if (v.starts_at) items.push({ ...common, allDay: false, start: v.starts_at, end: v.ends_at ?? new Date(Date.parse(v.starts_at) + 3_600_000).toISOString() });
      else if (v.scheduled_on) items.push({ ...common, allDay: true, start: v.scheduled_on, end: addDays(v.scheduled_on, 1) });
    });
  }
  return { items, error };
}
