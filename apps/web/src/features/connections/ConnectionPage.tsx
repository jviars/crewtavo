/**
 * One connected business (/connections/:id): approving it, messages with them, the clients passed
 * either way, the work they offer us as their sub, and what each side may do. Their name is what
 * they call themselves, so their web address is always beside it. What they send is shown as plain
 * text: never a link Crewtavo made, never their HTML.
 */
import type { ConnectionAllow, ConnectionOffer, ConnectionReferral, ConnectionSummary } from "@crewtavo/core/connections";
import { CONNECTION_ALLOW_WORDS, CONNECTION_LIMITS } from "@crewtavo/core/connections";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Button } from "@/components/ui/Button";
import { confirm } from "@/components/ui/Confirm";
import { DetailColumns, DetailHeader } from "@/components/ui/DetailPage";
import { Dialog } from "@/components/ui/Dialog";
import { Field, FormError } from "@/components/ui/Field";
import { Fact, Facts, Section } from "@/components/ui/Section";
import { Skeleton } from "@/components/ui/Skeleton";
import { NoAccess, PageError } from "@/components/ui/States";
import { StatusPill } from "@/components/ui/StatusPill";
import { api } from "@/lib/api";
import { formatDate, formatDateTime, formatMoney, timeAgo } from "@/lib/format";
import { t } from "@/lib/i18n";
import { useSession } from "@/lib/session";
import { kit, RowsSkeleton, SwitchLine } from "../apps/PanelKit";
import { ALLOW_ORDER, managesConnections, passesClients, peerName, refreshConnections, theyCan, useCheckCode, useConnection, useMessages, useOffers, useReferrals, usesConnections, youCan } from "./connectionsData";
import styles from "./Connections.module.css";

function statusOf(c: ConnectionSummary): { label: string; tone: "good" | "warning" | "muted" | "danger" } {
  switch (c.status) {
    case "active": return { label: t("Connected"), tone: "good" };
    case "approval": return { label: t("Waiting for you"), tone: "warning" };
    case "waiting": return { label: t("Waiting for them"), tone: "muted" };
    case "ended": return { label: t("Ended"), tone: "muted" };
    default: return { label: t("Invited"), tone: "muted" };
  }
}

export function ConnectionPage() {
  const { id = "" } = useParams();
  const session = useSession();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { data: c, isPending, error, refetch } = useConnection(id);
  const manages = managesConnections(session);
  const checkCode = useCheckCode(id, manages && (c?.status === "approval" || c?.status === "waiting"));
  const refresh = () => refreshConnections(queryClient, session.company.id, id);
  const approve = useMutation({ meta: { success: t("Connected") }, mutationFn: () => api.post(`/connections/${id}/approve`), onSettled: refresh });
  const end = useMutation({
    meta: { success: t("Connection ended") },
    mutationFn: () => api.post(`/connections/${id}/end`),
    onSettled: refresh,
    onSuccess: () => navigate("/connections"),
  });
  if (!usesConnections(session)) return <NoAccess title={t("Connected businesses")} />;
  if (error) return <PageError error={error} onRetry={() => refetch()} />;
  if (isPending) return <div className="page"><Skeleton height={40} /><RowsSkeleton rows={3} /></div>;
  if (!c) return <PageError error={new Error(t("That connection isn't here."))} />;

  const name = peerName(c);
  const askEnd = async (declining: boolean) => {
    const ok = await confirm({
      title: declining ? t("Turn down {name}?", { name }) : t("End your connection with {name}?", { name }),
      body: declining
        ? t("They won't be connected, and their code can't be used again. They're told.")
        : t("Nothing more goes either way, at once: no messages, clients, busy times or work. What's here stays here, and what's there stays there. They're told."),
      confirmLabel: declining ? t("Turn down") : t("End connection"),
      danger: true,
    });
    if (ok) end.mutate();
  };
  const state = statusOf(c);
  const open = c.status === "active";
  return (
    <div className="page">
      <DetailHeader
        crumb={{ to: "/connections", label: t("Connected businesses") }}
        title={name}
        status={<StatusPill label={state.label} tone={state.tone} />}
        meta={[c.peer_host, c.active_at ? t("Connected {date}", { date: formatDate(c.active_at) }) : null]}
        actions={c.status === "approval" && manages ? (
          <>
            <Button icon="x" onClick={() => askEnd(true)} disabled={end.isPending}>{t("Turn down")}</Button>
            <Button variant="primary" icon="check" loading={approve.isPending} onClick={() => approve.mutate()}>{t("Approve")}</Button>
          </>
        ) : undefined}
        more={manages && c.status !== "ended" && c.status !== "approval" ? [{ label: t("End connection"), icon: "x", danger: true, onSelect: () => void askEnd(false) }] : undefined}
      />
      <DetailColumns side={<Side c={c} manages={manages} />}>
        {c.status === "approval" && (
          <Section title={t("They used your invite code")}>
            <p className={kit.note}>
              {t("{name} at {host} wants to connect. Approve it only if that's the business you sent the code to.", { name, host: c.peer_host })}
            </p>
            <p className={kit.note}>{theyCan(c.allow)} {youCan(c.peer_allows)}</p>
            {checkCode.data && <CheckCode code={checkCode.data} text={t("Ask {name} to read you the check code their Crewtavo shows. If it isn't this one, turn this down.", { name })} />}
            <FormError error={approve.error} />
          </Section>
        )}
        {c.status === "waiting" && (
          <Section title={t("Waiting for them")}>
            <p className={kit.note}>{t("{name} approves the connection in their Crewtavo. You'll be told when they do.", { name })}</p>
            {checkCode.data && <CheckCode code={checkCode.data} text={t("{name} may ask you for this check code before they approve. Theirs shows the same one.", { name })} />}
          </Section>
        )}
        {c.status === "ended" && (
          <Section title={t("This connection ended")}>
            <p className={kit.note}>{c.ended_side === "them" ? t("{name} ended it {date}.", { name, date: formatDate(c.ended_at!) }) : t("You ended it {date}.", { date: formatDate(c.ended_at!) })} {t("To work together again, one of you sends the other a new invite code.")}</p>
          </Section>
        )}
        {(open || c.status === "ended") && <Work c={c} />}
        {(open || c.status === "ended") && <Clients c={c} />}
        {(open || c.status === "ended") && <Messages c={c} />}
      </DetailColumns>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// The side: what each may do, and their calendar on our schedule
// ---------------------------------------------------------------------------------------------

function Side({ c, manages }: { c: ConnectionSummary; manages: boolean }) {
  const session = useSession();
  const queryClient = useQueryClient();
  const change = useMutation({
    meta: { success: t("Saved") },
    mutationFn: (body: { allow?: ConnectionAllow[]; show_on_schedule?: boolean }) => api.patch(`/connections/${c.id}`, body),
    onSettled: () => refreshConnections(queryClient, session.company.id, c.id),
  });
  const editable = manages && c.status !== "ended";
  return (
    <>
      <Section title={t("What they can do here")} level={3}>
        {editable ? (
          <div className={styles.switches}>
            {ALLOW_ORDER.map((a) => (
              <SwitchLine
                key={a}
                label={t(CONNECTION_ALLOW_WORDS[a].label)}
                hint={t(CONNECTION_ALLOW_WORDS[a].hint)}
                checked={c.allow.includes(a)}
                disabled={change.isPending}
                onChange={(on) => change.mutate({ allow: on ? [...c.allow, a] : c.allow.filter((x) => x !== a) })}
              />
            ))}
          </div>
        ) : (
          <p className={kit.note}>{theyCan(c.allow)}</p>
        )}
      </Section>
      <Section title={t("What you can do there")} level={3}>
        <p className={kit.note}>{youCan(c.peer_allows)} {c.status !== "ended" && t("They choose this in their Crewtavo.")}</p>
        {c.status === "active" && c.peer_allows.includes("calendar") && (
          <SwitchLine
            label={t("Show when they're busy on your schedule")}
            hint={t("As Busy, with the work you've agreed to do for them. Refreshed every 15 minutes.")}
            checked={c.show_on_schedule}
            disabled={!manages || change.isPending}
            onChange={(on) => change.mutate({ show_on_schedule: on })}
          />
        )}
      </Section>
      <Section title={t("Details")} level={3}>
        <Facts>
          <Fact label={t("Their web address")}>{c.peer_host}</Fact>
          {c.last_contact_at && <Fact label={t("Last heard from")}>{timeAgo(c.last_contact_at)}</Fact>}
          {c.last_error && c.status !== "ended" && <Fact label={t("Problem")} tone="danger">{c.last_error}</Fact>}
        </Facts>
        <FormError error={change.error} />
      </Section>
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------------------------

function Messages({ c }: { c: ConnectionSummary }) {
  const queryClient = useQueryClient();
  const canSend = c.status === "active" && c.peer_allows.includes("messages");
  const shown = canSend || c.allow.includes("messages");
  const messages = useMessages(c.id, shown);
  const [body, setBody] = useState("");
  const end = useRef<HTMLDivElement>(null);
  const send = useMutation({
    meta: { inline: true },
    mutationFn: () => api.post(`/connections/${c.id}/messages`, { body: body.trim() }),
    onSuccess: () => {
      setBody("");
      void queryClient.invalidateQueries({ queryKey: ["connection-messages", c.id] });
    },
  });
  useEffect(() => {
    end.current?.scrollIntoView({ block: "nearest" });
  }, [messages.data?.length]);
  if (!shown && !messages.data?.length) return null;
  return (
    <Section title={t("Messages")} count={messages.data?.length || undefined}>
      {messages.isPending ? (
        <RowsSkeleton rows={2} />
      ) : !messages.data?.length ? (
        <p className={kit.note}>{canSend ? t("No messages yet. What you write here goes to the people at {name} who look after connected businesses.", { name: peerName(c) }) : t("No messages yet.")}</p>
      ) : (
        <div className={styles.thread} aria-live="polite">
          {messages.data.map((m) => (
            <div key={m.id} className={styles.bubble} data-out={m.direction === "out" || undefined}>
              <div className={styles.bubbleText}>{m.body}</div>
              <div className={styles.bubbleMeta}>{[m.author_name ?? (m.direction === "in" ? peerName(c) : null), formatDateTime(m.created_at)].filter(Boolean).join(" · ")}</div>
            </div>
          ))}
          <div ref={end} />
        </div>
      )}
      {canSend && (
        <form className={styles.compose} onSubmit={(e: FormEvent) => { e.preventDefault(); if (body.trim()) send.mutate(); }}>
          <textarea
            className="input"
            rows={2}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            maxLength={CONNECTION_LIMITS.message}
            placeholder={t("Message {name}", { name: peerName(c) })}
            aria-label={t("Message {name}", { name: peerName(c) })}
            onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && body.trim()) send.mutate(); }}
          />
          <Button type="submit" variant="primary" icon="send" loading={send.isPending} disabled={!body.trim()}>{t("Send")}</Button>
          <FormError error={send.error} />
        </form>
      )}
    </Section>
  );
}

// ---------------------------------------------------------------------------------------------
// Clients passed on
// ---------------------------------------------------------------------------------------------

const clientLabel = (r: ConnectionReferral) => r.client.name || r.client.company_name || t("A client");

function Clients({ c }: { c: ConnectionSummary }) {
  const session = useSession();
  const queryClient = useQueryClient();
  const allowed = passesClients(session);
  const shown = allowed && (c.allow.includes("referrals") || c.peer_allows.includes("referrals"));
  const referrals = useReferrals(c.id, shown);
  const answer = useMutation({
    meta: { success: (r: { request_id: string | null }) => (r.request_id ? t("Taken on: it's a request now") : t("Turned down")) },
    mutationFn: (v: { id: string; take: boolean }) => api.post<{ request_id: string | null }>(`/connection-referrals/${v.id}/answer`, { take: v.take }),
    onSettled: () => refreshConnections(queryClient, session.company.id, c.id),
  });
  if (!shown) return null;
  const list = referrals.data ?? [];
  const waiting = list.filter((r) => r.direction === "received" && r.status === "waiting");
  const rest = list.filter((r) => !(r.direction === "received" && r.status === "waiting"));
  return (
    <Section title={t("Clients")} count={list.length || undefined}>
      {referrals.isPending ? (
        <RowsSkeleton rows={1} />
      ) : !list.length ? (
        <p className={kit.note}>
          {c.peer_allows.includes("referrals") ? t("To send {name} a client, open the client and choose Send to a connected business.", { name: peerName(c) }) : t("No clients passed on yet.")}
        </p>
      ) : (
        <div className={kit.rows}>
          {waiting.map((r) => (
            <div key={r.id} className={styles.referral}>
              <div className={styles.referralHead}>
                <strong>{clientLabel(r)}</strong>
                <StatusPill label={t("Waiting for you")} tone="warning" />
              </div>
              <div className={styles.referralTitle}>{r.title}</div>
              <ClientFacts r={r} />
              {r.details && <p className={styles.plain}>{r.details}</p>}
              {r.note && <p className={styles.plain}>{t("Their note: {note}", { note: r.note })}</p>}
              {r.matches && (
                <p className={kit.note}>
                  {t("Same email as your client {client}. Taking it on adds the request to them, without adding the address they sent.", { client: r.matches.name })}{" "}
                  <Link to={`/clients/${r.matches.id}`}>{t("Open {client}", { client: r.matches.name })}</Link>
                </p>
              )}
              <div className={styles.referralMeta}>{[r.sent_by_name && t("From {name}", { name: r.sent_by_name }), timeAgo(r.created_at)].filter(Boolean).join(" · ")}</div>
              <div className="form-actions">
                <Button size="sm" onClick={() => answer.mutate({ id: r.id, take: false })} disabled={answer.isPending}>{t("Turn down")}</Button>
                <Button size="sm" variant="primary" loading={answer.isPending && answer.variables?.id === r.id && answer.variables.take} onClick={() => answer.mutate({ id: r.id, take: true })}>{t("Take on as a request")}</Button>
              </div>
            </div>
          ))}
          {rest.map((r) => (
            <div key={r.id} className={styles.referral}>
              <div className={styles.referralHead}>
                <strong>{r.direction === "received" && r.client_id ? <Link to={`/clients/${r.client_id}`}>{clientLabel(r)}</Link> : clientLabel(r)}</strong>
                <StatusPill label={referralState(r)} tone={r.status === "accepted" ? "good" : r.status === "declined" ? "muted" : "warning"} />
              </div>
              <div className={styles.referralTitle}>
                {r.direction === "received" && r.request_id ? <Link to={`/requests/${r.request_id}`}>{r.title}</Link> : r.title}
              </div>
              <div className={styles.referralMeta}>{[r.direction === "sent" ? t("You sent this") : t("They sent this"), timeAgo(r.created_at)].join(" · ")}</div>
            </div>
          ))}
        </div>
      )}
      <FormError error={answer.error} />
    </Section>
  );
}

function referralState(r: ConnectionReferral) {
  if (r.status === "accepted") return r.direction === "sent" ? t("They took it on") : t("Taken on");
  if (r.status === "declined") return r.direction === "sent" ? t("They turned it down") : t("Turned down");
  return r.direction === "sent" ? t("Waiting for them") : t("Waiting for you");
}

function ClientFacts({ r }: { r: ConnectionReferral }) {
  const where = r.property ? [r.property.line1, r.property.line2, r.property.city, r.property.region, r.property.postal_code].filter(Boolean).join(", ") : null;
  const parts = [r.client.company_name && r.client.name ? r.client.company_name : null, r.client.phone, r.client.email, where].filter(Boolean);
  if (!parts.length) return null;
  return <div className={styles.referralMeta}>{parts.join(" · ")}</div>;
}

// ---------------------------------------------------------------------------------------------
// Work they offer us as their sub
// ---------------------------------------------------------------------------------------------

function Work({ c }: { c: ConnectionSummary }) {
  const offers = useOffers(c.id, c.allow.includes("work") || c.waiting.offers > 0);
  const [declining, setDeclining] = useState<ConnectionOffer | null>(null);
  if (!c.allow.includes("work") && !offers.data?.length) return null;
  return (
    <Section title={t("Work offered to you")} count={offers.data?.length || undefined}>
      {offers.isPending ? (
        <RowsSkeleton rows={1} />
      ) : !offers.data?.length ? (
        <p className={kit.note}>{t("When {name} offers you a job as their sub, it comes here with your pay, to accept or decline.", { name: peerName(c) })}</p>
      ) : (
        <div className={kit.rows}>
          {offers.data.map((o) => <OfferCard key={o.id} o={o} c={c} onDecline={() => setDeclining(o)} />)}
        </div>
      )}
      {declining && <DeclineDialog o={declining} c={c} onClose={() => setDeclining(null)} />}
    </Section>
  );
}

function offerState(o: ConnectionOffer): { label: string; tone: "good" | "warning" | "muted" | "danger" } {
  if (o.status === "offered" && o.answer) return { label: o.answer === "accepted" ? t("Accepting…") : t("Declining…"), tone: "muted" };
  switch (o.status) {
    case "offered": return { label: o.state.is_change ? t("New price") : t("Offered"), tone: "warning" };
    case "accepted": return { label: o.done_at ? t("You marked it done") : t("Accepted"), tone: "good" };
    case "done": return { label: t("Done"), tone: "good" };
    case "paid": return { label: t("Paid"), tone: "good" };
    case "declined": return { label: t("Declined"), tone: "muted" };
    case "withdrawn": return { label: t("Taken back"), tone: "muted" };
    case "expired": return { label: t("Ran out"), tone: "muted" };
    default: return { label: t("Cancelled"), tone: "muted" };
  }
}

function OfferCard({ o, c, onDecline }: { o: ConnectionOffer; c: ConnectionSummary; onDecline: () => void }) {
  const session = useSession();
  const queryClient = useQueryClient();
  const s = o.state;
  const refresh = () => refreshConnections(queryClient, session.company.id, c.id);
  const accept = useMutation({
    meta: { success: (r: { queued: boolean }) => (r.queued ? t("Accepted. It goes to them as soon as their Crewtavo answers.") : t("Accepted")) },
    mutationFn: () => api.post<{ queued: boolean }>(`/connection-offers/${o.id}/answer`, { accept: true }),
    onSettled: refresh,
  });
  const done = useMutation({ meta: { success: t("They've been told it's done") }, mutationFn: () => api.post(`/connection-offers/${o.id}/done`), onSettled: refresh });
  const state = offerState(o);
  const open = o.status === "offered" && !o.answer && s.can_answer && (!s.respond_by || new Date(s.respond_by).getTime() > Date.now());
  const where = s.address ? [s.address.line1, s.address.line2, s.address.city, s.address.region, s.address.postal_code].filter(Boolean).join(", ") : [s.city, s.region].filter(Boolean).join(", ");
  const visits = (s.visits ?? []).filter((v) => v.status !== "cancelled");
  return (
    <div className={styles.referral}>
      <div className={styles.referralHead}>
        <strong>{s.job_title ?? t("A job")}</strong>
        <StatusPill label={state.label} tone={state.tone} />
        <span className={styles.money}>{formatMoney(s.status === "paid" ? s.paid_amount ?? s.total : s.agreed_total ?? s.total)}</span>
      </div>
      <div className={styles.referralMeta}>
        {[where, visits.length ? visits.map((v) => (v.starts_at ? formatDateTime(v.starts_at) : v.scheduled_on ? formatDate(v.scheduled_on) : t("Not scheduled yet"))).join(", ") : null].filter(Boolean).join(" · ")}
      </div>
      {s.lines?.length ? (
        <ul className={styles.lines}>
          {s.lines.map((l, i) => <li key={i}><span>{l.description}</span><span>{formatMoney(l.amount)}</span></li>)}
        </ul>
      ) : null}
      {s.scope?.length ? <div className={styles.referralMeta}>{t("The work: {list}", { list: s.scope.map((x) => x.name).join(", ") })}</div> : null}
      {s.notes && <p className={styles.plain}>{s.notes}</p>}
      {open && s.respond_by && <div className={styles.referralMeta}>{t("Answer by {when}", { when: formatDateTime(s.respond_by) })}</div>}
      {open && (
        <div className="form-actions">
          <Button size="sm" onClick={onDecline}>{t("Decline")}</Button>
          <Button size="sm" variant="primary" loading={accept.isPending} onClick={() => accept.mutate()}>{t("Accept")}</Button>
        </div>
      )}
      {o.status === "accepted" && !o.done_at && c.status === "active" && (
        <div className="form-actions">
          <Button size="sm" icon="check" loading={done.isPending} onClick={() => done.mutate()}>{t("Mark done")}</Button>
        </div>
      )}
      <FormError error={accept.error ?? done.error} />
    </div>
  );
}

function DeclineDialog({ o, c, onClose }: { o: ConnectionOffer; c: ConnectionSummary; onClose: () => void }) {
  const session = useSession();
  const queryClient = useQueryClient();
  const [reason, setReason] = useState("");
  const decline = useMutation({
    meta: { inline: true, success: t("Declined") },
    mutationFn: () => api.post(`/connection-offers/${o.id}/answer`, { accept: false, reason: reason.trim() || null }),
    onSuccess: onClose,
    onSettled: () => refreshConnections(queryClient, session.company.id, c.id),
  });
  return (
    <Dialog open onClose={onClose} title={t("Decline {job}?", { job: o.state.job_title ?? t("this job") })}>
      <form className="stack-sm" onSubmit={(e: FormEvent) => { e.preventDefault(); decline.mutate(); }}>
        <Field label={t("Why, for {name} (optional)", { name: peerName(c) })}>
          <textarea className="input" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={CONNECTION_LIMITS.declineReason} />
        </Field>
        <FormError error={decline.error} />
        <div className="form-actions">
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" variant="danger" loading={decline.isPending}>{t("Decline")}</Button>
        </div>
      </form>
    </Dialog>
  );
}

/** The six digits both sides see while a connection waits: read out over the phone, they show it's really them. */
function CheckCode({ code, text }: { code: string; text: string }) {
  return (
    <div className={styles.checkCode}>
      <span className={styles.checkCodeLabel}>{t("Check code")}</span>
      <strong className={styles.checkCodeDigits}>{code}</strong>
      <p className={kit.note}>{text}</p>
    </div>
  );
}
