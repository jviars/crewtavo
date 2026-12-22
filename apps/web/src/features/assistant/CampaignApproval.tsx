/**
 * The campaign's one OK. When everything waiting is a campaign send, the card reads as the
 * Campaign screen's does: what each send is, where it goes and when — never a list of tool names —
 * with "Review each" walking the sends one at a time (the piece as it goes out, exactly who it
 * reaches and what it costs) and "Send all" sending them together. Nothing is sent or posted until
 * one of those is pressed: the sends are the assistant's most far-reaching changes.
 */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ChatChange } from "@crewtavo/core/assistantChat";
import { Icon, type IconName } from "@/components/ui/Icon";
import { api, supabase, unwrap } from "@/lib/api";
import { signedUrls } from "@/lib/files";
import { t } from "@/lib/i18n";
import { frameDocument } from "./boardData";
import styles from "./assistant.module.css";

const SEND_TOOLS = ["send_campaign_post", "send_campaign_postcards", "send_campaign_email"] as const;
type SendTool = (typeof SEND_TOOLS)[number];

export const isCampaignSend = (tool: string): tool is SendTool => (SEND_TOOLS as readonly string[]).includes(tool);
/** The card is the campaign's only when every change waiting is one of its sends. */
export const allCampaignSends = (changes: ChatChange[]) => changes.length > 0 && changes.every((change) => isCampaignSend(change.tool));

interface SendInput {
  project_id?: string;
  piece_path?: string;
  caption?: string;
  networks?: string[];
  scheduled_at?: string;
  size?: string;
  name?: string;
  message?: string;
  subject?: string;
  expected_count?: number;
  audience?: Record<string, unknown>;
}

const inputOf = (change: ChatChange): SendInput => (change.input ?? {}) as SendInput;

const KIND_ICON: Record<SendTool, IconName> = { send_campaign_post: "share", send_campaign_postcards: "mailbox", send_campaign_email: "mail" };
const KIND_WORD: Record<SendTool, string> = {
  get send_campaign_post() { return t("Post"); },
  get send_campaign_postcards() { return t("Postcards"); },
  get send_campaign_email() { return t("Email"); },
};

function networkWords(networks: readonly string[] | undefined): string {
  const names: Record<string, string> = { facebook: "Facebook", instagram: "Instagram", google: "Google" };
  return new Intl.ListFormat(undefined, { type: "conjunction" }).format((networks ?? []).map((n) => names[n] ?? n));
}

function whenWords(iso: string | undefined): string {
  if (!iso) return t("now");
  const at = new Date(iso);
  return at.toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/** "6x9" as the mockup writes it: "6×9". */
const sizeWords = (size: string | undefined) => (size ?? "").replace(/x/gi, "×");

/** The server's postcardFacts and emailFacts (services/assistantCampaigns.ts). */
interface AudienceFacts {
  /** no_address names at most 20; no_address_count is all of them. */
  postcards?: { count: number; no_address: string[]; no_address_count: number; opted_out: number; archived: number; same_address: number };
  email?: { count: number; opted_out: number; no_email: number; assistant_added: number };
}

/** Who the sends reach now, read live as the card opens: the counts it shows are the counts as they will be when the send goes. */
function useAudienceFacts(projectId: string | undefined, changes: ChatChange[]) {
  const postcardAudience = changes.find((c) => c.tool === "send_campaign_postcards")?.input as SendInput | undefined;
  const emailAudience = changes.find((c) => c.tool === "send_campaign_email")?.input as SendInput | undefined;
  const postcard = postcardAudience?.audience;
  const email = emailAudience?.audience;
  return useQuery({
    queryKey: ["campaign-audience-facts", projectId, JSON.stringify(postcard ?? null), JSON.stringify(email ?? null)],
    enabled: Boolean(projectId && (postcard || email)),
    queryFn: async () =>
      api.post<AudienceFacts>(`/assistant/campaigns/${projectId}/audience-facts`, {
        ...(postcard ? { postcard_audience: postcard } : {}),
        ...(email ? { email_audience: email } : {}),
      }),
  });
}

/** The send's title as the Campaign screen writes it: the count as it stands, not as it was when the sends were presented. */
export function sendTitle(change: ChatChange, facts: AudienceFacts | undefined): string {
  const input = inputOf(change);
  if (change.tool === "send_campaign_post") return t("{networks} post", { networks: networkWords(input.networks) });
  if (change.tool === "send_campaign_postcards") {
    const count = facts?.postcards?.count ?? input.expected_count ?? 0;
    return t("{count} postcards, {size}", { count, size: sizeWords(input.size) });
  }
  // The live count, or the one Crewtavo pinned when the card was made, never the model's own number.
  const count = facts?.email?.count ?? input.expected_count;
  if (count != null) return t("Email to {count} clients", { count });
  return t("Email — {subject}", { subject: input.subject ?? "" });
}

/** The send's own line under its title: where it goes and what the person should know before it does. */
export function sendDetail(change: ChatChange, facts: AudienceFacts | undefined): string {
  const input = inputOf(change);
  if (change.tool === "send_campaign_post") return input.scheduled_at ? t("The picture and its caption, posted {when}.", { when: whenWords(input.scheduled_at) }) : t("The picture and its caption, posted now.");
  if (change.tool === "send_campaign_postcards") {
    const missing = facts?.postcards ? (facts.postcards.no_address_count ?? facts.postcards.no_address.length) : 0;
    const price = t("Printed and mailed by Lob. The price per card is in your Lob account.");
    if (!facts) return price;
    if (missing === 0) return `${price} ${t("Everyone in the audience can be mailed to.")}`;
    return `${price} ${t.plural(missing, { one: "{count} client has no mailing address.", other: "{count} clients have no mailing address." })}`;
  }
  const optedOut = facts?.email?.opted_out ?? 0;
  const added = facts?.email?.assistant_added ?? 0;
  const base = t("With your unsubscribe link and address added.");
  if (!facts) return base;
  const parts = [base];
  if (optedOut > 0) parts.push(t.plural(optedOut, { one: "{count} who opted out of marketing is left off.", other: "{count} who opted out of marketing are left off." }));
  if (added > 0) parts.push(t.plural(added, { one: "{count} whose email an AI assistant put on file is left off.", other: "{count} whose email an AI assistant put on file are left off." }));
  return parts.join(" ");
}

export function CampaignApproval({ changes, busy, onDecide }: { changes: ChatChange[]; busy: boolean; onDecide: (approve: string[]) => void }) {
  const [reviewing, setReviewing] = useState(false);
  const info = usePiecesInfo(inputOf(changes[0]!).project_id);
  const facts = useAudienceFacts(inputOf(changes[0]!).project_id, changes);
  if (reviewing) {
    return <CampaignReview changes={changes} busy={busy} onClose={() => setReviewing(false)} onDecide={onDecide} />;
  }
  return (
    <section className={styles.ask} aria-label={t("Needs your OK")}>
      <header className={styles.askHead}>
        <Icon name="alertCircle" size={16} />
        <span>{t("Needs your OK")}</span>
        <span className={styles.askCount}>{t.plural(changes.length, { one: "{count} send", other: "{count} sends" })}</span>
      </header>
      {changes.map((change) => (
        <div key={change.id} className={styles.change}>
          <span className={styles.changeIcon}><Icon name={KIND_ICON[change.tool as SendTool] ?? "send"} size={16} /></span>
          <div className={styles.changeBody}>
            <div className={styles.changeTitle}>{sendTitle(change, facts.data)}</div>
            <div className={styles.changeSummary}>{sendDetail(change, facts.data)}</div>
          </div>
        </div>
      ))}
      {info.data?.flyer && <p className={styles.campaignFlyerNote}>{t("The flyer is a print PDF, nothing to send. Export it from the board.")}</p>}
      <footer className={styles.askFoot}>
        <button type="button" className="btn btn-ghost" onClick={() => setReviewing(true)} disabled={busy}>{t("Review each")}</button>
        <button type="button" className="btn btn-primary" onClick={() => onDecide(changes.map((change) => change.id))} disabled={busy}>
          {t("Send all {count}", { count: changes.length })}
        </button>
      </footer>
    </section>
  );
}

/** The board's pieces and what the sends go through, read once for the card: which of Meta, Lob and email are really connected now, and whether a flyer is among the pieces. */
function usePiecesInfo(projectId: string | undefined) {
  return useQuery({
    queryKey: ["campaign-connections", projectId],
    enabled: Boolean(projectId),
    queryFn: async () => {
      const data = await api.get<{ pieces: Array<{ kind: string }>; connections: { meta: boolean; lob: boolean; email: boolean } }>(`/assistant/campaigns/${projectId}/pieces`);
      return { connections: data.connections, flyer: data.pieces.some((piece) => piece.kind === "flyer") };
    },
  });
}

/** The connection a send can't go without, and the words for it missing. */
function connectionFor(tool: SendTool): { key: "meta" | "lob" | "email"; problem: string } {
  if (tool === "send_campaign_post") return { key: "meta", problem: t("Meta isn't connected, so this post can't go out. An owner or admin can connect it in Apps.") };
  if (tool === "send_campaign_postcards") return { key: "lob", problem: t("Lob isn't connected, so these cards can't be mailed. An owner or admin can connect it in Apps.") };
  return { key: "email", problem: t("Email isn't set up here, so this email can't go out.") };
}

/** The piece a send is made of, read as the person: its file (the email's HTML) and its picture. */
function usePiece(projectId: string | undefined, path: string | undefined) {
  return useQuery({
    queryKey: ["campaign-review-piece", projectId, path],
    enabled: Boolean(projectId && path),
    queryFn: async () => {
      const [file, rendition] = await Promise.all([
        supabase().from("assistant_project_files").select("content, version").eq("project_id", projectId!).eq("path", path!).eq("deleted", false).maybeSingle(),
        supabase().from("assistant_campaign_renditions").select("storage_path, width, height").eq("project_id", projectId!).eq("path", path!).maybeSingle(),
      ]);
      const fileRow = unwrap(file);
      const renditionRow = rendition.data as { storage_path: string; width: number; height: number } | null;
      const urls = renditionRow ? await signedUrls([renditionRow.storage_path], 1800) : {};
      return {
        html: (fileRow as { content?: string } | null)?.content ?? null,
        picture: renditionRow ? (urls[renditionRow.storage_path] ?? null) : null,
      };
    },
  });
}

/**
 * One send at a time: what goes out, as it goes out. Send this one or Skip this one settles it and
 * steps to the next; once every send is decided the whole batch goes as one decision, because the
 * answer waits on all of them together. Closing the review decides nothing.
 */
function CampaignReview({ changes, busy, onClose, onDecide }: { changes: ChatChange[]; busy: boolean; onClose: () => void; onDecide: (approve: string[]) => void }) {
  const [decisions, setDecisions] = useState<Record<string, "send" | "skip">>({});
  const [index, setIndex] = useState(0);
  const change = changes[index]!;
  const input = inputOf(change);
  const piece = usePiece(input.project_id, input.piece_path);
  const info = usePiecesInfo(input.project_id);
  const facts = useAudienceFacts(input.project_id, changes);
  const connection = connectionFor(change.tool as SendTool);
  const blocked = info.data ? !info.data.connections[connection.key] : false;
  const decide = (id: string, choice: "send" | "skip") => {
    const next = { ...decisions, [id]: choice };
    setDecisions(next);
    if (Object.keys(next).length === changes.length) {
      onDecide(changes.filter((c) => next[c.id] === "send").map((c) => c.id));
    } else {
      const remaining = changes.findIndex((c, i) => i > index && !next[c.id]);
      setIndex(remaining >= 0 ? remaining : changes.findIndex((c) => !next[c.id]));
    }
  };
  return (
    <section className={styles.ask} aria-label={t("Review each send")}>
      <header className={styles.askHead}>
        <Icon name={KIND_ICON[change.tool as SendTool] ?? "send"} size={16} />
        <span>{KIND_WORD[change.tool as SendTool]}</span>
        <span className={styles.askCount}>{t("{current} of {total}", { current: index + 1, total: changes.length })}</span>
      </header>
      <div className={styles.campaignReview}>
        {piece.data?.picture && (
          <img className={styles.campaignReviewPicture} src={piece.data.picture} alt={input.name ?? input.piece_path ?? ""} />
        )}
        {!piece.data?.picture && piece.data?.html && (
          <iframe className={styles.campaignReviewFrame} sandbox="" title={input.subject ?? input.piece_path ?? ""} srcDoc={frameDocument(piece.data.html, change.tool === "send_campaign_email" ? "email" : undefined)} />
        )}
        {piece.isLoading && <p className={styles.campaignReviewLoading}>{t("Loading the piece…")}</p>}
        <dl className={styles.lines}>
          {change.tool === "send_campaign_post" && (
            <>
              <div className={styles.line}><dt>{t("Words")}</dt><dd>{input.caption}</dd></div>
              <div className={styles.line}><dt>{t("Goes to")}</dt><dd>{networkWords(input.networks)}</dd></div>
              <div className={styles.line}><dt>{t("When")}</dt><dd>{whenWords(input.scheduled_at)}</dd></div>
            </>
          )}
          {change.tool === "send_campaign_postcards" && (
            <>
              <div className={styles.line}><dt>{t("Back of the card")}</dt><dd>{input.message}</dd></div>
              <div className={styles.line}><dt>{t("Cards")}</dt><dd>{facts.data?.postcards?.count ?? input.expected_count}</dd></div>
              <div className={styles.line}><dt>{t("Size")}</dt><dd>{sizeWords(input.size)}</dd></div>
              <div className={styles.line}><dt>{t("Price")}</dt><dd>{t("Lob charges per card; see your Lob account.")}</dd></div>
              {facts.data?.postcards?.no_address?.length ? (
                <div className={styles.line}><dt>{t("No mailing address")}</dt><dd>{facts.data.postcards.no_address.join(", ")}</dd></div>
              ) : null}
            </>
          )}
          {change.tool === "send_campaign_email" && (
            <>
              <div className={styles.line}><dt>{t("Subject")}</dt><dd>{input.subject}</dd></div>
              {facts.data?.email != null && <div className={styles.line}><dt>{t("Reaches")}</dt><dd>{t.plural(facts.data.email.count, { one: "{count} client", other: "{count} clients" })}</dd></div>}
              {facts.data?.email?.opted_out ? <div className={styles.line}><dt>{t("Opted out")}</dt><dd>{t.plural(facts.data.email.opted_out, { one: "{count} client", other: "{count} clients" })}</dd></div> : null}
              {facts.data?.email?.no_email ? <div className={styles.line}><dt>{t("No email address")}</dt><dd>{t.plural(facts.data.email.no_email, { one: "{count} client", other: "{count} clients" })}</dd></div> : null}
              <div className={styles.line}><dt>{t("When")}</dt><dd>{whenWords(input.scheduled_at)}</dd></div>
            </>
          )}
        </dl>
        {blocked && (
          <p className={styles.campaignBlocked} role="status">
            <Icon name="alertCircle" size={14} /> {connection.problem}
          </p>
        )}
      </div>
      <footer className={styles.askFoot}>
        <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>{t("Back")}</button>
        <button type="button" className="btn btn-ghost" onClick={() => decide(change.id, "skip")} disabled={busy}>{t("Skip this one")}</button>
        <button type="button" className="btn btn-primary" onClick={() => decide(change.id, "send")} disabled={busy || blocked} title={blocked ? connection.problem : undefined}>{t("Send this one")}</button>
      </footer>
    </section>
  );
}
