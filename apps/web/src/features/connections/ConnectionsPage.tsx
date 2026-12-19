/**
 * Connected businesses (/connections): other businesses that run their own Crewtavo, connected to
 * this one server to server (services/connections.ts). As an inbox: who's waiting for you to
 * approve them, who you're waiting on, who you're connected to, and the ones that ended.
 *
 * Owners and admins connect: Invite a business makes a code to send them, Enter a code uses the one
 * they sent. Both say who it's with (their name for themselves, beside their own address) and what
 * each side may do before anything goes either way, and a business that used your code waits for
 * someone here to approve it.
 */
import { CONNECTION_ALLOW_WORDS, CONNECTION_LIMITS, type ConnectionAllow, type ConnectionSummary } from "@crewtavo/core/connections";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { BrandMark } from "@/components/shell/BrandMark";
import { Button } from "@/components/ui/Button";
import { confirm } from "@/components/ui/Confirm";
import { Dialog } from "@/components/ui/Dialog";
import { Field, FormError } from "@/components/ui/Field";
import { InboxGroup, InboxList, InboxRow, RowAge } from "@/components/ui/InboxList";
import { PageHeader } from "@/components/ui/PageHeader";
import { EmptyState, NoAccess, PageError } from "@/components/ui/States";
import { api } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { t, T } from "@/lib/i18n";
import { useSession } from "@/lib/session";
import { CodeRow, kit } from "../apps/PanelKit";
import { ALLOW_ORDER, allowSummary, managesConnections, peerName, refreshConnections, theyCan, useConnections, usesConnections, youCan } from "./connectionsData";
import styles from "./Connections.module.css";

const DOCS = "https://crewtavo.com/docs/connections/businesses/";

export function ConnectionsPage() {
  const session = useSession();
  const manages = managesConnections(session);
  const list = useConnections();
  const [inviting, setInviting] = useState(false);
  const [entering, setEntering] = useState(false);
  if (!usesConnections(session)) return <NoAccess title={t("Connected businesses")} />;

  const rows = list.data ?? [];
  const approval = rows.filter((c) => c.status === "approval");
  const waiting = rows.filter((c) => c.status === "waiting" || c.status === "invited");
  const active = rows.filter((c) => c.status === "active");
  const ended = rows.filter((c) => c.status === "ended");

  return (
    <div className="page">
      <PageHeader
        title={t("Connected businesses")}
        lede={<T text="Work with businesses that run their own Crewtavo: pass clients on, message each other, see when they're busy and offer them work. Each business keeps its own records. <link>How it works</link>" link={(s) => <a href={DOCS} target="_blank" rel="noreferrer">{s}</a>} />}
        actions={manages && (
          <>
            <Button icon="link" onClick={() => setEntering(true)}>{t("Enter a code")}</Button>
            <Button variant="primary" icon="plus" onClick={() => setInviting(true)}>{t("Invite a business")}</Button>
          </>
        )}
      />
      {list.error ? (
        <PageError error={list.error} onRetry={() => list.refetch()} />
      ) : list.isPending ? (
        <InboxList label={t("Connected businesses")} stale><InboxGroup><li className={styles.loading} /></InboxGroup></InboxList>
      ) : !rows.length ? (
        <EmptyState icon="link" title={t("No connected businesses yet")} action={manages && <Button variant="primary" icon="plus" onClick={() => setInviting(true)}>{t("Invite a business")}</Button>}>
          {manages ? t("Invite a business you work with, or enter the code one sent you.") : t("An owner or admin can connect a business you work with.")}
        </EmptyState>
      ) : (
        <InboxList label={t("Connected businesses")}>
          {approval.length > 0 && (
            <InboxGroup label={t("Waiting for you to approve")} count={approval.length} tone="warning" icon="clock">
              {approval.map((c) => <ConnectionRow key={c.id} c={c} manages={manages} />)}
            </InboxGroup>
          )}
          {waiting.length > 0 && (
            <InboxGroup label={t("Waiting for them")} count={waiting.length}>
              {waiting.map((c) => <ConnectionRow key={c.id} c={c} manages={manages} />)}
            </InboxGroup>
          )}
          {active.length > 0 && (
            <InboxGroup label={t("Connected")} count={active.length}>
              {active.map((c) => <ConnectionRow key={c.id} c={c} manages={manages} />)}
            </InboxGroup>
          )}
          {ended.length > 0 && (
            <InboxGroup label={t("Ended")} count={ended.length}>
              {ended.map((c) => <ConnectionRow key={c.id} c={c} manages={manages} />)}
            </InboxGroup>
          )}
        </InboxList>
      )}
      {inviting && <InviteDialog onClose={() => setInviting(false)} />}
      {entering && <EnterCodeDialog onClose={() => setEntering(false)} />}
    </div>
  );
}

const Mark = () => <span className={styles.mark}><BrandMark size={22} /></span>;

function ConnectionRow({ c, manages }: { c: ConnectionSummary; manages: boolean }) {
  const session = useSession();
  const queryClient = useQueryClient();
  const takeBack = useMutation({
    meta: { success: t("Invite taken back") },
    mutationFn: () => api.post(`/connections/${c.id}/end`),
    onSettled: () => refreshConnections(queryClient, session.company.id),
  });
  const waitingFor = c.waiting.referrals + c.waiting.offers;
  if (c.status === "invited") {
    return (
      <InboxRow
        avatar={<Mark />}
        square
        title={c.invite_note || t("Invite code")}
        subject={t("Not used yet. It works once, until {date}.", { date: c.invite_expires_at ? formatDate(c.invite_expires_at) : "—" })}
        meta={[theyCan(c.allow)]}
        aside={<RowAge at={c.created_at} />}
        actions={manages && <Button size="sm" variant="ghost" loading={takeBack.isPending} onClick={async () => { if (await confirm({ title: t("Take back this invite?"), body: t("The code stops working at once."), confirmLabel: t("Take back", { context: "invite" }), danger: true })) takeBack.mutate(); }}>{t("Take back", { context: "invite" })}</Button>}
      />
    );
  }
  const subject =
    c.status === "approval" ? t("Used your invite code. Approve it to connect.")
    : c.status === "waiting" ? t("Waiting for them to approve your connection.")
    : c.status === "ended" ? (c.ended_side === "them" ? t("They ended the connection.") : t("You ended the connection."))
    : waitingFor ? t.plural(waitingFor, { one: "{count} thing waiting for you", other: "{count} things waiting for you" })
    : theyCan(c.allow);
  return (
    <InboxRow
      to={`/connections/${c.id}`}
      avatar={<Mark />}
      square
      title={peerName(c)}
      badge={<span className={styles.host}>{c.peer_host}</span>}
      subject={subject}
      meta={[c.status === "active" ? youCan(c.peer_allows) : null, c.last_error && c.status !== "ended" ? <span className={styles.problem}>{c.last_error}</span> : null]}
      aside={<RowAge at={c.ended_at ?? c.active_at ?? c.created_at} tone={c.status === "approval" ? "warning" : undefined} />}
      unread={c.status === "approval" || waitingFor > 0}
    />
  );
}

/** What they may do here, ticked: each with what it means for this business. */
export function AllowChoices({ allow, onChange, offered }: { allow: ConnectionAllow[]; onChange: (allow: ConnectionAllow[]) => void; offered?: ConnectionAllow[] }) {
  return (
    <fieldset className={kit.choices}>
      <legend className={kit.label}>{t("What they can do here")}</legend>
      {ALLOW_ORDER.map((a) => (
        <label key={a} className={kit.choice}>
          <input type="checkbox" checked={allow.includes(a)} onChange={(e) => onChange(e.target.checked ? [...allow, a] : allow.filter((x) => x !== a))} />
          <span className={kit.rowText}>
            <span className={kit.rowTitle}><span>{t(CONNECTION_ALLOW_WORDS[a].label)}</span></span>
            <span className={kit.rowSub}>
              {t(CONNECTION_ALLOW_WORDS[a].hint)}
              {offered?.includes(a) && <> {t("They already let you do this with them.")}</>}
            </span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

/** A note for who it's for and what they may do; then the code, this once, to send them. */
function InviteDialog({ onClose }: { onClose: () => void }) {
  const session = useSession();
  const queryClient = useQueryClient();
  const [note, setNote] = useState("");
  const [allow, setAllow] = useState<ConnectionAllow[]>(["referrals", "messages"]);
  const make = useMutation({
    meta: { inline: true },
    mutationFn: () => api.post<{ id: string; code: string; expires_at: string }>("/connections/invite", { note: note.trim() || null, allow }),
    onSuccess: () => refreshConnections(queryClient, session.company.id),
  });
  if (make.data) {
    return (
      <Dialog open onClose={onClose} title={t("Send them this code")} description={t("Send it however you like: an email, a text. Someone there who runs their Crewtavo enters it under Connected businesses. It works once, for 7 days, and you'll approve them before anything is shared.")}>
        <div className="stack-sm">
          <CodeRow label={t("Invite code")} value={make.data.code} done={t("Code copied")} />
          <p className={kit.note}>{t("Anyone with the code can ask to connect, so send it only to them. You'll see their name and web address before you approve.")}</p>
          <div className="form-actions">
            <Button variant="primary" onClick={onClose}>{t("Done")}</Button>
          </div>
        </div>
      </Dialog>
    );
  }
  return (
    <Dialog open onClose={onClose} title={t("Invite a business")} description={t("They need their own Crewtavo. You choose what they can do here; they choose what you can do there.")}>
      <form className="stack-sm" onSubmit={(e: FormEvent) => { e.preventDefault(); make.mutate(); }}>
        <Field label={t("Who it's for")} hint={t("Only you see this, until they connect.")}>
          <input className="input" value={note} onChange={(e) => setNote(e.target.value)} maxLength={CONNECTION_LIMITS.note} placeholder={t("Birch Lawn Care")} />
        </Field>
        <AllowChoices allow={allow} onChange={setAllow} />
        <FormError error={make.error} />
        <div className="form-actions">
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" variant="primary" loading={make.isPending}>{t("Make code")}</Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Their code: first who it's from, then what they may do here, then connect. */
function EnterCodeDialog({ onClose }: { onClose: () => void }) {
  const session = useSession();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [code, setCode] = useState("");
  const [allow, setAllow] = useState<ConnectionAllow[]>(["referrals", "messages"]);
  const preview = useMutation({
    meta: { inline: true },
    mutationFn: () => api.post<{ name: string; host: string; allows: ConnectionAllow[] }>("/connections/preview", { code: code.trim() }),
  });
  const accept = useMutation({
    meta: { inline: true, success: t("Asked to connect") },
    mutationFn: () => api.post<{ id: string }>("/connections/accept", { code: code.trim(), allow }),
    onSuccess: (r) => {
      refreshConnections(queryClient, session.company.id);
      onClose();
      navigate(`/connections/${r.id}`);
    },
  });
  const from = preview.data;
  return (
    <Dialog open onClose={onClose} title={from ? t("Connect to {name}?", { name: from.name }) : t("Enter a code")} description={from ? undefined : t("Paste the code a business sent you. You'll see who it's from before anything is shared.")}>
      {!from ? (
        <form className="stack-sm" onSubmit={(e: FormEvent) => { e.preventDefault(); preview.mutate(); }}>
          <Field label={t("Invite code")}>
            {/* i18n-ignore: the letters every invite code starts with */}
            <textarea className="input" rows={3} value={code} onChange={(e) => setCode(e.target.value)} maxLength={2000} required spellCheck={false} autoComplete="off" placeholder="CTC1-…" />
          </Field>
          <FormError error={preview.error} />
          <div className="form-actions">
            <Button onClick={onClose}>{t("Cancel")}</Button>
            <Button type="submit" variant="primary" loading={preview.isPending}>{t("Next")}</Button>
          </div>
        </form>
      ) : (
        <form className="stack-sm" onSubmit={(e: FormEvent) => { e.preventDefault(); accept.mutate(); }}>
          <div className={styles.who}>
            <Mark />
            <div>
              <strong>{from.name}</strong>
              <span className={styles.host}>{from.host}</span>
            </div>
          </div>
          <p className={kit.note}>
            {t("Their name is what they call themselves. Check the web address is theirs before you connect.")}{" "}
            {from.allows.length ? t("They'd let you {list}.", { list: allowSummary(from.allows, "ours") }) : null}
          </p>
          <AllowChoices allow={allow} onChange={setAllow} offered={from.allows} />
          <FormError error={accept.error} />
          <div className="form-actions">
            <Button onClick={() => preview.reset()}>{t("Back")}</Button>
            <Button type="submit" variant="primary" loading={accept.isPending}>{t("Connect")}</Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
