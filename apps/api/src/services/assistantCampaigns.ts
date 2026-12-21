/**
 * What a campaign board's pieces become when the person says go: a social post, a postcard
 * campaign and an email campaign, made through the same services the marketing pages use, so
 * everything those check (connected accounts, opt-outs, mailing addresses, audience sizes) holds
 * here too. The board stays the pieces' home: a send reads the piece's rendition (the picture the
 * browser drew of it) or its HTML, never a copy made earlier.
 *
 * The rendition is how a piece leaves the board as a picture: no server draws HTML, so the browser
 * renders the locked frame and uploads it, stamped with the file version it drew. A send whose
 * piece changed since is refused with "open the board", because the picture would no longer be the
 * piece.
 */
import { CAMPAIGN_SEND_KINDS, postcardSizeForFrame, renditionCovers, type CampaignSendKind } from "@crewtavo/core/assistantCampaign";
import { audienceKeys, type CampaignAudience } from "@crewtavo/core/campaigns";
import { msg } from "@crewtavo/core/i18n";
import type { LeftOut } from "@crewtavo/core/postcards";
import type { Env } from "../env";
import { HttpError } from "../lib/http";
import { adminClient, type Db } from "../lib/supabase";
import { outsideFetches } from "../lib/designedEmail";
import { campaignArtUrl } from "../lib/campaignArt";

export interface CampaignFrame {
  id: string;
  path: string;
  title: string;
  kind: string;
  x: number;
  y: number;
  width: number;
  height: number;
  page: string;
  picked: boolean;
}

export interface CampaignFile {
  path: string;
  kind: string;
  content: string | null;
  version: number;
}

export interface CampaignRendition {
  path: string;
  file_version: number;
  storage_path: string;
  width: number;
  height: number;
  bytes: number;
  updated_at: string;
}

export interface CampaignPiece {
  frame: CampaignFrame;
  file: CampaignFile | null;
  rendition: CampaignRendition | null;
  /** What a send of this piece needs before it can go, or null when it's ready. */
  problem: string | null;
}

/** The board's campaign pieces: frames of the send kinds, each with its file and rendition state. */
export async function loadCampaignPieces(db: Db, projectId: string): Promise<CampaignPiece[]> {
  const [frames, files, renditions] = await Promise.all([
    db.from("assistant_board_frames").select("id, path, title, kind, x, y, width, height, page, picked").eq("project_id", projectId).order("y").order("x").limit(200),
    db.from("assistant_project_files").select("path, kind, content, version").eq("project_id", projectId).eq("deleted", false).limit(300),
    db.from("assistant_campaign_renditions").select("path, file_version, storage_path, width, height, bytes, updated_at").eq("project_id", projectId).limit(200),
  ]);
  if (frames.error) throw new Error(frames.error.message);
  if (files.error) throw new Error(files.error.message);
  if (renditions.error) throw new Error(renditions.error.message);
  const fileMap = new Map((files.data ?? []).map((f) => [f.path, f as CampaignFile]));
  const renditionMap = new Map((renditions.data ?? []).map((r) => [r.path, r as CampaignRendition]));
  return ((frames.data ?? []) as CampaignFrame[])
    .filter((frame) => ["post", "postcard", "email", "flyer"].includes(frame.kind))
    .map((frame) => {
      const file = fileMap.get(frame.path) ?? null;
      const rendition = renditionMap.get(frame.path) ?? null;
      return { frame, file, rendition, problem: pieceProblem(frame, file, rendition) };
    });
}

/** What one piece still needs, or null when a send could read it as it is now. */
function pieceProblem(frame: CampaignFrame, file: CampaignFile | null, rendition: CampaignRendition | null): string | null {
  if (!file || !(file.content ?? "").trim()) return "empty";
  if (frame.kind === "post" || frame.kind === "postcard") {
    if (!rendition) return "no_rendition";
    if (rendition.file_version !== file.version) return "stale_rendition";
    if (!renditionCovers(frame.kind, frame, rendition)) return "low_rendition";
  }
  // The email's footer (the business's address and its unsubscribe link) is added when it's sent,
  // never written into the piece; what the piece must not carry is anything fetched from another
  // address when it's opened (a picture, a srcset, a background, a stylesheet), which no mail app
  // can be sure to draw, the send can't copy, and a stranger could count opens with.
  if (frame.kind === "email" && outsideFetches(file.content ?? "").length) return "outside_pictures";
  return null;
}

/** The deterministic finish check Tavo runs before presenting the sends: every piece the campaign needs is there, filled in and current. */
export function checkCampaignPieces(pieces: CampaignPiece[]): { problems: string[]; ready: string[] } {
  const problems: string[] = [];
  const ready: string[] = [];
  const byKind = new Map<string, CampaignPiece[]>();
  for (const piece of pieces) {
    const list = byKind.get(piece.frame.kind) ?? [];
    list.push(piece);
    byKind.set(piece.frame.kind, list);
  }
  for (const [kind, list] of byKind) {
    for (const piece of list) {
      // Computed here, not read from the row, so the check answers the piece as it is now however
      // it was loaded.
      const problem = pieceProblem(piece.frame, piece.file, piece.rendition);
      if (problem) problems.push(`${kind}:${piece.frame.path}:${problem}`);
      else ready.push(`${kind}:${piece.frame.path}`);
    }
  }
  return { problems, ready };
}

/**
 * The picture a send is made of: the rendition's bytes out of storage, checked one last time
 * against the piece's version as it is now — a rendition that no longer draws the piece is never
 * sent, whatever the card said when it was presented. Read only from the one place the upload route
 * writes this piece's drawing of this version, so a row naming any other file (someone else's, or
 * another piece's) never goes out as the piece.
 */
export async function renditionForSend(db: Db, admin: Db, companyId: string, projectId: string, path: string, kind: "post" | "postcard"): Promise<{ bytes: Uint8Array; rendition: CampaignRendition; file: CampaignFile }> {
  const [fileRow, renditionRow, frameRow] = await Promise.all([
    admin.from("assistant_project_files").select("path, kind, content, version").eq("project_id", projectId).eq("path", path).eq("deleted", false).maybeSingle(),
    admin.from("assistant_campaign_renditions").select("path, file_version, storage_path, width, height, bytes, updated_at").eq("project_id", projectId).eq("path", path).maybeSingle(),
    admin.from("assistant_board_frames").select("id, width, height").eq("project_id", projectId).eq("path", path).maybeSingle(),
  ]);
  const file = fileRow.data as CampaignFile | null;
  const rendition = renditionRow.data as CampaignRendition | null;
  const frame = frameRow.data as { width: number; height: number } | null;
  if (!file || !frame) throw new HttpError(400, msg("That piece isn't on the board anymore. Ask Tavo to make it again."));
  if (
    !rendition ||
    rendition.file_version !== file.version ||
    rendition.storage_path !== renditionStoragePath(companyId, projectId, path, file.version) ||
    !renditionCovers(kind, frame, rendition)
  ) {
    throw new HttpError(409, msg("The picture of this piece isn't current. Open the campaign board so Crewtavo can draw it again, then send once more."));
  }
  const { data, error } = await admin.storage.from("files").download(rendition.storage_path);
  if (error || !data) throw new HttpError(500, msg("The piece's picture couldn't be read. Open the campaign board so Crewtavo can draw it again."));
  return { bytes: new Uint8Array(await data.arrayBuffer()), rendition, file };
}

/** The storage path of a piece rendition: inside the project's own folder, one per file version. */
export function renditionStoragePath(companyId: string, projectId: string, path: string, fileVersion: number): string {
  const safe = path.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "piece";
  return `${companyId}/assistant-projects/${projectId}/renditions/${safe}-v${fileVersion}.jpg`;
}

/** The send kinds a campaign project carries, for the card: what pieces it has and whether each is ready. */
export function sendKindsOf(pieces: CampaignPiece[]): CampaignSendKind[] {
  const kinds = new Set<CampaignSendKind>();
  for (const piece of pieces) {
    if (piece.frame.kind === "post") kinds.add("post");
    if (piece.frame.kind === "postcard") kinds.add("postcards");
    if (piece.frame.kind === "email") kinds.add("email");
  }
  return CAMPAIGN_SEND_KINDS.filter((kind: CampaignSendKind) => kinds.has(kind));
}

export const CAMPAIGN_AUDIENCE_LIMIT = 5000;

/** Why a client gets no card because of their address: the reasons the card names as "no mailing address". */
const ADDRESS_PROBLEMS: readonly LeftOut[] = ["no_address", "outside_us", "bad_state", "too_long"];

export interface PostcardFacts {
  /** The cards the send mails: the audience's clients left out for nothing, as postcard_audience_summary counts them and startPostcards confirms. */
  count: number;
  /** Up to 20 of the clients with an address problem, by name, and how many there are in all. */
  no_address: string[];
  no_address_count: number;
  opted_out: number;
  archived: number;
  /** At an address another client's card goes to: they're reached, on that one card. */
  same_address: number;
}

/**
 * Who a postcard audience reaches, as the card says it and the send mails it. The count and the
 * totals are postcard_audience_summary's, the number startPostcards confirms (counted in the
 * database, so never cut short at the Data API's row limit); the names are the first 20 with an
 * address problem.
 */
export async function postcardFacts(db: Db, companyId: string, audience: CampaignAudience): Promise<PostcardFacts> {
  const clean = audienceKeys(audience) as never;
  const [summaryResult, namesResult] = await Promise.all([
    db.rpc("postcard_audience_summary", { p_company: companyId, p_audience: clean }),
    db.rpc("postcard_audience", { p_company: companyId, p_audience: clean }).in("left_out", [...ADDRESS_PROBLEMS]).limit(20),
  ]);
  if (summaryResult.error) throw new Error(summaryResult.error.message);
  if (namesResult.error) throw new Error(namesResult.error.message);
  const summary = (summaryResult.data ?? {}) as { count?: number; left_out?: Partial<Record<LeftOut, number>> };
  const left = summary.left_out ?? {};
  const named = ((namesResult.data ?? []) as Array<{ display_name: string; left_out: string | null }>).filter((row) => ADDRESS_PROBLEMS.includes(row.left_out as LeftOut));
  return {
    count: Number(summary.count ?? 0),
    no_address: named.slice(0, 20).map((row) => row.display_name),
    no_address_count: ADDRESS_PROBLEMS.reduce((sum, key) => sum + Number(left[key] ?? 0), 0),
    opted_out: Number(left.opted_out ?? 0),
    archived: Number(left.archived ?? 0),
    same_address: Number(left.same_address ?? 0),
  };
}

export interface EmailFacts {
  /** The clients the send emails: the audience without those whose email an AI assistant put on file, as startCampaign leaves them off. */
  count: number;
  opted_out: number;
  no_email: number;
  assistant_added: number;
}

/** Who an email audience reaches, as the card says it and the send emails it. */
export async function emailFacts(db: Db, admin: Db, companyId: string, audience: CampaignAudience): Promise<EmailFacts> {
  const clean = audienceKeys(audience) as never;
  const [audienceResult, leftOutResult] = await Promise.all([
    db.rpc("campaign_audience", { p_company_id: companyId, p_audience: clean }),
    db.rpc("campaign_audience_left_out", { p_company_id: companyId, p_audience: clean }),
  ]);
  if (audienceResult.error) throw new Error(audienceResult.error.message);
  if (leftOutResult.error) throw new Error(leftOutResult.error.message);
  const matched = (audienceResult.data ?? []) as Array<{ client_id: string }>;
  const added = (await addedByAssistant(admin, companyId, matched.map((row) => row.client_id))).clients;
  const reasons = new Map(((leftOutResult.data ?? []) as unknown as Array<{ reason: string; clients: number }>).map((row) => [row.reason, Number(row.clients)]));
  return {
    count: matched.filter((row) => !added.has(row.client_id)).length,
    opted_out: reasons.get("opted_out") ?? 0,
    no_email: reasons.get("no_email") ?? 0,
    assistant_added: matched.filter((row) => added.has(row.client_id)).length,
  };
}

// ---------------------------------------------------------------------------------------------
// The sends themselves. Each runs when its change is approved, as the person who approved, and
// makes the same artifact the marketing pages would — nothing about them is a campaign-board-only
// shortcut.
// ---------------------------------------------------------------------------------------------

import { randomUUID } from "node:crypto";
import { checkPost } from "./social";
import { startPostcards } from "./postcards";
import { startCampaign } from "./campaigns";
import { mustWrite, noteFailedWrite } from "../lib/dbWrite";
import { addedByAssistant } from "./recipients";

/** Said when a piece was changed between the card that asked for the OK and the send. */
export const PIECE_CHANGED = msg("This piece changed after the send was put to you. Look it over on the board, then ask Tavo to send it again.");

/** The piece is still the version the card showed, or the send is refused. */
function sameAsTheCard(file: { version: number }, pinned: number | undefined) {
  if (pinned !== undefined && file.version !== pinned) throw new HttpError(409, PIECE_CHANGED);
}

/** The project a send belongs to, or the refusal. Reads as the approving person: a project they can't see is simply not there. */
async function campaignProject(db: Db, companyId: string, projectId: string): Promise<{ id: string; title: string }> {
  const { data, error } = await db.from("assistant_projects").select("id, title, kind").eq("id", projectId).eq("company_id", companyId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new HttpError(404, msg("That campaign board isn't there anymore."));
  if (data.kind !== "campaign") throw new HttpError(400, msg("That project isn't a campaign."));
  return data as { id: string; title: string };
}

/**
 * The post piece goes out: its rendition becomes an attachment of the project's (artwork, never a
 * client photo), and a post exactly as Social makes one — checked the same, posted by the same
 * minute's work. `when` is "now" or a time; a draft is never made here because the board's piece
 * is already the draft.
 */
export async function executeCampaignPost(
  env: Env,
  db: Db,
  companyId: string,
  userId: string,
  args: { project_id: string; piece_path: string; caption: string; networks: Array<"facebook" | "instagram" | "google">; scheduled_at?: string; piece_version?: number },
): Promise<{ post_id: string; status: string; scheduled_for: string | null; warnings: string[] }> {
  const project = await campaignProject(db, companyId, args.project_id);
  const admin = adminClient(env);
  const { bytes, rendition, file } = await renditionForSend(db, admin, companyId, project.id, args.piece_path, "post");
  sameAsTheCard(file, args.piece_version);
  // The attachment is the rendition itself: the posting minute copies it into the post's own image
  // files anyway, so nothing here duplicates bytes. Artwork the business owns, marked OK to share
  // by the approval this send is: it shows no client's place.
  const attachmentId = randomUUID();
  const { error: attachError } = await admin.from("attachments").insert({
    id: attachmentId,
    company_id: companyId,
    owner_type: "assistant_project",
    owner_id: project.id,
    path: rendition.storage_path,
    file_name: `${args.piece_path.split("/").pop() ?? "post"}.jpg`,
    content_type: "image/jpeg",
    size_bytes: bytes.length,
    shareable: true,
    shareable_by: userId,
    shareable_at: new Date().toISOString(),
    created_by: userId,
  } as never);
  if (attachError) throw new Error(attachError.message);
  const when = args.scheduled_at ? { at: args.scheduled_at } : ("now" as const);
  const { row, warnings } = await checkPost({ env, companyId }, {
    source: "photos",
    attachment_ids: [attachmentId],
    caption: args.caption,
    caption_by: "ai",
    networks: args.networks,
    when,
  });
  const { data, error } = await admin.from("social_posts")
    .insert({ ...row, company_id: companyId, caption_by: "ai", created_by: userId, updated_by: userId } as never)
    .select("id, status, scheduled_for").single();
  if (error) {
    await noteFailedWrite(admin.from("attachments").delete().eq("id", attachmentId), "remove the post picture's attachment");
    if ((error as { code?: string }).code === "55000") throw new HttpError(409, msg("This post has started posting, so it can't be changed."));
    throw new Error(error.message);
  }
  return { post_id: data.id, status: data.status, scheduled_for: data.scheduled_for, warnings };
}

/**
 * The postcard piece is mailed: the rendition copied to the cards' own folder (a card's front must
 * live there, and the copy is what Lob is later asked for), the draft written as the postcards page
 * writes one, and the same start as Send there — its checks (Lob's key, the return address, who in
 * the audience has no mailing address, how many a live key charges for) all run again here.
 */
export async function executeCampaignPostcards(
  env: Env,
  db: Db,
  companyId: string,
  userId: string,
  args: {
    project_id: string;
    piece_path: string;
    size: "4x6" | "6x9" | "6x11";
    name: string;
    message: string;
    audience: CampaignAudience;
    expected_count?: number;
    piece_version?: number;
    /** Whoever OK'd it may spend with a live Lob key: an owner or admin, as on the postcards page. */
    sendLive?: boolean;
  },
): Promise<{ campaign_id: string; status: string; recipients: number; mode: string | null }> {
  const project = await campaignProject(db, companyId, args.project_id);
  const admin = adminClient(env);
  const { bytes, file } = await renditionForSend(db, admin, companyId, project.id, args.piece_path, "postcard");
  sameAsTheCard(file, args.piece_version);
  const frontPath = `${companyId}/postcards/${randomUUID()}.jpg`;
  const { error: uploadError } = await admin.storage.from("files").upload(frontPath, bytes, { contentType: "image/jpeg", upsert: false });
  if (uploadError) throw new Error(`Couldn't save the card's front: ${uploadError.message}`);
  const { data: campaign, error: insertError } = await admin.from("postcard_campaigns").insert({
    company_id: companyId,
    name: args.name,
    size: args.size,
    front_path: frontPath,
    front_marked: false,
    message: args.message,
    audience: audienceKeys(args.audience) as never,
    created_by: userId,
  } as never).select("id").single();
  if (insertError) {
    await admin.storage.from("files").remove([frontPath]);
    throw new Error(insertError.message);
  }
  try {
    // What the person approved is the number of cards: with a live key, Lob charges for each, so a
    // count that has drifted since the OK refuses rather than mailing a different number.
    const started = await startPostcards(env, db, companyId, campaign.id, { confirm: args.expected_count ?? null, sendLive: args.sendLive === true });
    return { campaign_id: campaign.id, ...started };
  } catch (error) {
    // A draft whose start was refused stays a draft, exactly as one written on the postcards page:
    // the office can read why and send it there. The board's send says the same refusal.
    throw error;
  }
}

/**
 * The email piece goes out: the piece's HTML is the designed body, its merge fields filled for each
 * client as the plain pipeline fills them, its styles inlined and its links tracked the same way,
 * with the unsubscribe link and the company's postal address every marketing email carries. Started
 * as the campaigns page starts one: scheduled or within the minute.
 */
export async function executeCampaignEmail(
  env: Env,
  db: Db,
  companyId: string,
  userId: string,
  args: { project_id: string; piece_path: string; name: string; subject: string; audience: CampaignAudience; scheduled_at?: string; piece_version?: number },
): Promise<{ campaign_id: string; status: string; recipients?: number; scheduled_at?: string | null }> {
  const project = await campaignProject(db, companyId, args.project_id);
  const admin = adminClient(env);
  const { data: file, error: fileError } = await admin.from("assistant_project_files").select("content, version").eq("project_id", project.id).eq("path", args.piece_path).eq("deleted", false).maybeSingle();
  if (fileError) throw new Error(fileError.message);
  const html = (file?.content ?? "").trim();
  if (!file || !html) throw new HttpError(400, msg("That email piece isn't on the board anymore. Ask Tavo to make it again."));
  sameAsTheCard(file, args.piece_version);
  if (html.length > 100_000) throw new HttpError(400, msg("This email is too large to send. Make the piece smaller first."));
  // The check the board shows, enforced: a piece that fetches from another address isn't sent (the
  // send would strip it anyway, and what went out wouldn't be what was approved).
  if (outsideFetches(html).length) throw new HttpError(400, OUTSIDE_PICTURES);
  const text = htmlToText(html);
  const { data: campaign, error: insertError } = await admin.from("campaigns").insert({
    company_id: companyId,
    name: args.name,
    subject: args.subject,
    body: text,
    html_body: html,
    audience: audienceKeys(args.audience) as never,
    created_by: userId,
  } as never).select("id").single();
  if (insertError) throw new Error(insertError.message);
  // The piece's pictures can't stay crewtavo:file references: mail apps fetch real addresses, and a
  // picture someone later deletes from the board would break in mail already sent. Each is copied
  // under the campaign once, and the frozen body pointed at the copy's public address.
  const frozen = await freezeEmailArt(env, admin, companyId, project.id, campaign.id, html);
  // A picture that couldn't be copied would be a broken picture in every client's email.
  if (/crewtavo:file\//i.test(frozen)) {
    await noteFailedWrite(admin.from("campaigns").delete().eq("id", campaign.id).eq("status", "draft"), "remove a campaign email that couldn't be sent");
    throw new HttpError(409, msg("A picture in this email couldn't be copied for sending. Open the campaign board, check its pictures, then send again."));
  }
  if (frozen !== html) {
    const { error: updateError } = await admin.from("campaigns").update({ html_body: frozen } as never).eq("id", campaign.id);
    if (updateError) throw new Error(updateError.message);
  }
  try {
    const started = await startCampaign(env, db, companyId, campaign.id, args.scheduled_at, { assistant: true });
    return { campaign_id: campaign.id, ...started };
  } catch (error) {
    // Refused before anything went: the draft was only ever this send's, so it doesn't stay behind
    // in Marketing → Campaigns. Asked again, Tavo writes it afresh.
    await noteFailedWrite(admin.from("campaigns").delete().eq("id", campaign.id).eq("status", "draft"), "remove a campaign email whose send was refused");
    throw error;
  }
}

const EMAIL_REF = /crewtavo:file\/([0-9a-f-]{36})/gi;
export const OUTSIDE_PICTURES = msg("This email uses pictures or styles from other websites, which can't be sent. Ask Tavo to use the project's own pictures, then send again.");
const ART_TYPES: Record<string, string> = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif" };

/**
 * The piece's crewtavo:file pictures copied beside the campaign and the references rewritten to the
 * copies' public addresses. A picture that isn't the project's own artwork, isn't there, or whose
 * stored copy lies outside the project's own folder keeps its reference, and the send refuses: the
 * copy is public, so only what the project holds is ever copied.
 */
export async function freezeEmailArt(env: Env, admin: Db, companyId: string, projectId: string, campaignId: string, html: string): Promise<string> {
  const ids = [...new Set([...html.matchAll(EMAIL_REF)].map((match) => match[1]!.toLowerCase()))];
  if (!ids.length) return html;
  const base = env.APP_URL ?? "";
  if (!base) return html;
  let out = html;
  for (const id of ids) {
    const { data: fileRow } = await admin.from("assistant_project_files").select("id, kind, storage_path").eq("id", id).eq("project_id", projectId).eq("deleted", false).maybeSingle();
    if (!fileRow || fileRow.kind !== "picture" || !fileRow.storage_path) continue;
    if (!inProjectFolder(fileRow.storage_path, companyId, projectId)) continue;
    const extension = (/\.([a-z0-9]{1,5})$/i.exec(fileRow.storage_path)?.[1] ?? "jpg").toLowerCase();
    if (!ART_TYPES[extension]) continue;
    const downloaded = await admin.storage.from("files").download(fileRow.storage_path);
    if (downloaded.error || !downloaded.data) continue;
    const copyPath = `${companyId}/campaign-art/${campaignId}/${id}.${extension}`;
    const uploaded = await admin.storage.from("files").upload(copyPath, await downloaded.data.arrayBuffer(), { contentType: ART_TYPES[extension], upsert: true });
    if (uploaded.error) continue;
    out = out.replace(new RegExp(`crewtavo:file/${id}`, "gi"), campaignArtUrl(base, companyId, campaignId, `${id}.${extension}`));
  }
  return out;
}

/** Whether a stored file is inside the project's own folder, with no step back out of it. */
function inProjectFolder(storagePath: string, companyId: string, projectId: string): boolean {
  const folder = `${companyId}/assistant-projects/${projectId}/`;
  return storagePath.startsWith(folder) && storagePath.length > folder.length && !storagePath.split("/").some((part) => part === ".." || part === "." || part === "");
}

/** The piece's visible words, for the text part of the email: tags stripped, entities the few a piece uses. */
export function htmlToText(html: string): string {
  return html
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|h[1-6]|li|tr)>/gi, "\n\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
