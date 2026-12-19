/**
 * Connected businesses: one Crewtavo working with another's (apps/api/src/services/connections.ts),
 * shared by the web app and the API. What each side may let the other do, the invite code one passes
 * to the other, and the limits both check.
 */
import { msg } from "./i18n";

/** The version of the conversation between two Crewtavos. A message names it; a newer major one is refused politely. */
export const CONNECT_PROTOCOL = 1;

/** What a connected business may do here, each chosen by people here (connections.allow). */
export const CONNECTION_ALLOWS = ["referrals", "calendar", "work", "messages"] as const;
export type ConnectionAllow = (typeof CONNECTION_ALLOWS)[number];
export const isConnectionAllow = (value: unknown): value is ConnectionAllow => typeof value === "string" && (CONNECTION_ALLOWS as readonly string[]).includes(value);

/** Each choice in words: what it lets them do here ("They may…"), and what it lets us do there. */
export const CONNECTION_ALLOW_WORDS: Record<ConnectionAllow, { label: string; hint: string; ours: string }> = {
  referrals: {
    label: msg("Send you clients"),
    hint: msg("They can pass a client on to you. It waits for someone here to take it on or turn it down."),
    ours: msg("You can send them clients"),
  },
  calendar: {
    label: msg("See when you're busy"),
    hint: msg("Only the times you have visits: no clients, addresses, crews or what the work is."),
    ours: msg("You can see when they're busy"),
  },
  work: {
    label: msg("Offer you work as their sub"),
    hint: msg("Their job offers to you come here to accept or decline, with your pay on each."),
    ours: msg("You can offer them work as your sub"),
  },
  messages: {
    label: msg("Message you"),
    hint: msg("Plain text messages to the people here who look after connected businesses."),
    ours: msg("You can message them"),
  },
};

/** pairing: a code pasted here, while their Crewtavo checks our address (never listed). */
export type ConnectionStatus = "invited" | "pairing" | "approval" | "waiting" | "active" | "ended";

/** How long an invite code works, and how much of a pasted one is read. */
export const INVITE_DAYS = 7;
export const INVITE_CODE_MAX = 600;

/** Limits both sides check (the database checks them too). */
export const CONNECTION_LIMITS = {
  name: 120,
  note: 120,
  message: 4000,
  referralTitle: 200,
  referralDetails: 4000,
  referralNote: 1000,
  declineReason: 500,
} as const;

const PREFIX = "CTC1-";

/** What an invite code carries: the inviting Crewtavo's address, the invite's id there, and its secret. */
export interface InviteCode {
  url: string;
  id: string;
  secret: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SECRET = /^[A-Za-z0-9_-]{40,64}$/;

const toBase64Url = (text: string) => btoa(String.fromCharCode(...new TextEncoder().encode(text))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromBase64Url = (text: string) => new TextDecoder().decode(Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4)), (c) => c.charCodeAt(0)));

/** The code to pass on: CTC1- and the three parts, so it can be pasted from an email or a text in one piece. */
export function makeInviteCode(code: InviteCode): string {
  return PREFIX + toBase64Url(JSON.stringify({ u: code.url, i: code.id, s: code.secret }));
}

/** An origin a connection can use: http(s), a host, no name or password, nothing after it. Null when it isn't one. */
export function connectionOrigin(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password || !url.hostname) return null;
  return url.origin;
}

/**
 * A pasted invite code, or null when it isn't one. Spaces and line breaks an email or text put in
 * it are taken out. Only the shape is checked here: whether it works is the inviting Crewtavo's to say.
 */
export function readInviteCode(pasted: string): InviteCode | null {
  const text = pasted.replace(/\s+/g, "");
  if (!text.toUpperCase().startsWith(PREFIX) || text.length > INVITE_CODE_MAX) return null;
  try {
    const parsed = JSON.parse(fromBase64Url(text.slice(PREFIX.length))) as { u?: unknown; i?: unknown; s?: unknown };
    if (typeof parsed.u !== "string" || typeof parsed.i !== "string" || typeof parsed.s !== "string") return null;
    const url = connectionOrigin(parsed.u);
    if (!url || url !== parsed.u.replace(/\/$/, "") || !UUID.test(parsed.i) || !SECRET.test(parsed.s)) return null;
    return { url, id: parsed.i.toLowerCase(), secret: parsed.s };
  } catch {
    return null;
  }
}

/** The host to show beside a business's own name for itself ("app.greenlawn.com"). */
export function connectionHost(url: string | null | undefined): string {
  if (!url) return "";
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

/** One connection as the app lists it (GET /api/connections). */
export interface ConnectionSummary {
  id: string;
  status: ConnectionStatus;
  peer_name: string | null;
  peer_host: string;
  invite_note: string | null;
  invite_expires_at: string | null;
  allow: ConnectionAllow[];
  peer_allows: ConnectionAllow[];
  show_on_schedule: boolean;
  last_contact_at: string | null;
  last_error: string | null;
  created_at: string;
  active_at: string | null;
  ended_at: string | null;
  ended_side: "us" | "them" | null;
  waiting: { referrals: number; offers: number };
  /** Six digits to compare with theirs while it waits for approval (owners and admins only). */
  check_code?: string | null;
}

/** A referral as the app shows it. */
export interface ConnectionReferral {
  id: string;
  connection_id: string;
  direction: "sent" | "received";
  client: { name?: string; company_name?: string; email?: string; phone?: string };
  property: { line1?: string; line2?: string; city?: string; region?: string; postal_code?: string } | null;
  title: string;
  details: string | null;
  note: string | null;
  sent_by_name: string | null;
  status: "waiting" | "accepted" | "declined";
  request_id: string | null;
  client_id: string | null;
  answered_at: string | null;
  created_at: string;
  peer_name?: string | null;
  peer_host?: string;
  /** Waiting, with the email of a client we already have: taking it on adds the request to them. */
  matches?: { id: string; name: string } | null;
}

/** A message as the app shows it. */
export interface ConnectionMessage {
  id: string;
  direction: "out" | "in";
  body: string;
  author_name: string | null;
  created_at: string;
}

/** An offer from a business we sub for, as it's kept and shown (the hiring Crewtavo's connection_offer_state). */
export interface ConnectionOfferState {
  pay_id: string;
  as_of: string;
  status: "offered" | "accepted" | "declined" | "withdrawn" | "expired" | "done" | "paid" | "cancelled";
  currency?: string;
  round?: number;
  is_change?: boolean;
  can_answer?: boolean;
  total?: number;
  lines?: Array<{ description: string; basis: string; unit?: string | null; quantity: number; rate: number; amount: number }>;
  agreed_total?: number;
  job_title?: string;
  city?: string;
  region?: string;
  address?: { line1?: string; line2?: string; city?: string; region?: string; postal_code?: string };
  visits?: Array<{ scheduled_on?: string | null; starts_at?: string | null; ends_at?: string | null; status: string }>;
  scope?: Array<{ name: string; description?: string | null; quantity?: number | null; unit?: string | null }>;
  notes?: string;
  respond_by?: string;
  offered_at?: string;
  outcome?: string;
  answered_at?: string;
  decline_reason?: string;
  earned_on?: string;
  paid_at?: string;
  paid_amount?: number;
}

export interface ConnectionOffer {
  id: string;
  connection_id: string;
  status: ConnectionOfferState["status"];
  state: ConnectionOfferState;
  answer: "accepted" | "declined" | null;
  answer_round: number | null;
  answered_at: string | null;
  done_at: string | null;
  updated_at: string;
  peer_name?: string | null;
  peer_host?: string;
}
