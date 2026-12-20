/**
 * On a sub's page: their sign-in to the field app, where they see only the visits they're put on and
 * their own paperwork. The office texts or emails them a one-time link (or copies it), sees whether
 * they've used it, and can take it away. There's no password: the link signs them in and they stay
 * signed in on their phone. A link works once, within a day, and making a new one stops the last one
 * working, so the office is told before it makes another. Someone with their own Crewtavo account
 * gets access but no link (`shared`). On a new phone they get a code by text or email to what's on
 * their record, or a new link (newPhone.ts). Two switches set what their sign-in shows: the client's
 * phone and email, and a clock for their hours. On the sub's page (Sub-Page.dc.html) it reads as a
 * few short facts with an icon each, the buttons and switches under them.
 */
import { isPlaceholderEmail } from "@crewtavo/core/email";
import { subAccessText, subSettings } from "@crewtavo/core/subs";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button, cx } from "@/components/ui/Button";
import { confirm } from "@/components/ui/Confirm";
import { Dialog } from "@/components/ui/Dialog";
import { FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { Menu } from "@/components/ui/Menu";
import { Skeleton } from "@/components/ui/Skeleton";
import { ErrorState } from "@/components/ui/States";
import { api, supabase, unwrap } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import { inMyLanguage } from "@/lib/errors";
import { companyCountry } from "@/lib/format";
import { useSession } from "@/lib/session";
import { newPhoneWay } from "./newPhone";
import { signInPhoneNote } from "./signInCountries";
import { refreshSubs, useSubAccess, type SignInLinkResult, type Sub } from "./subsData";
import styles from "./Subs.module.css";
import { t } from "@/lib/i18n";

type Send = "text" | "email" | "none";

export function SubAccessCard({ sub }: { sub: Sub }) {
  const session = useSession();
  const queryClient = useQueryClient();
  const access = useSubAccess(session.company.id, sub.id);
  const [result, setResult] = useState<SignInLinkResult | null>(null);
  const email = sub.email && !isPlaceholderEmail(sub.email) ? sub.email : null;
  const who = sub.contact_name || sub.name;

  const sendLink = useMutation({
    meta: { inline: true },
    mutationFn: (send: Send) => api.post<SignInLinkResult>(`/subs/${sub.id}/sign-in-link`, { send }),
    onSuccess: (r) => {
      setResult(r);
      refreshSubs(queryClient);
    },
  });
  const removeAccess = useMutation({
    meta: { success: t("Sign-in removed") },
    mutationFn: () => api.delete(`/subs/${sub.id}/access`),
    onSuccess: () => refreshSubs(queryClient),
  });
  const setOption = useMutation({
    meta: { success: (_: unknown, v: Partial<Pick<Sub, "can_contact_clients" | "uses_clock">>) => ("uses_clock" in v ? (v.uses_clock ? t("Clock turned on") : t("Clock turned off")) : v.can_contact_clients ? t("They can contact clients") : t("They see client names only")) },
    mutationFn: async (patch: Partial<Pick<Sub, "can_contact_clients" | "uses_clock">>) => unwrap(await supabase().from("subcontractors").update(patch).eq("id", sub.id)),
    onSuccess: () => refreshSubs(queryClient),
  });

  const a = access.data;
  const has = Boolean(a && a.state !== "none");
  const sending = (send: Send) => sendLink.isPending && sendLink.variables === send;
  const { sms, email: canEmail } = session.config.features;
  const countries = subSettings(session.company.settings).sign_in_countries;
  // A sign-in made here gets a code on a new phone, by text or email to what's kept above, or a new link.
  const ownSignIn = has && !a?.shared && sub.active;
  const shared = useSharedEmail(session.company.id, sub.id, ownSignIn && canEmail ? email : null);
  const newPhone = ownSignIn ? newPhoneWay({ sms, email: canEmail, phone: sub.phone, emailAddress: email, countries, emailShared: shared.data }) : null;
  // Why the number kept above can't get codes by text, when it can't.
  const phoneNote = ownSignIn ? signInPhoneNote(sub.phone, countries, sms) : null;
  // A new link stops the one already sent working: once they have a sign-in, say so first.
  const newLink = async () => {
    if (has) {
      const ok = await confirm({
        title: t("Make a new sign-in link?"),
        body: t("The link you sent {who} before stops working. To send the same one again, use Copy in the box that opened when you sent it.", { who }),
        confirmLabel: t("Make a new link"),
      });
      if (!ok) return;
    }
    sendLink.mutate("none");
  };
  const askRemove = async () => {
    const ok = await confirm({
      title: t("Remove {name}'s sign-in?", { name: sub.name }),
      body: a?.shared
        ? t("They can't see {company} anymore. Their visits and paperwork stay, and you can give them access again any time.", { company: session.company.name })
        : t("It stops working right away, and their phone is signed out. Their visits and paperwork stay, and you can give them a sign-in again any time."),
      confirmLabel: t("Remove sign-in"),
      danger: true,
    });
    if (ok) removeAccess.mutate();
  };

  const more = a && sub.active && (
    <Menu
      triggerClassName="btn btn-sm btn-ghost btn-icon"
      label={t("More sign-in actions")}
      title={t("Sign-in")}
      items={[
        { label: has ? t("New sign-in link") : t("Copy sign-in link"), icon: "copy", hidden: a.shared, disabled: sendLink.isPending, onSelect: () => void newLink() },
        { separator: true, hidden: !has || a.shared },
        { label: t("Remove sign-in"), icon: "trash", danger: true, hidden: !has, onSelect: askRemove },
      ]}
    />
  );

  const state = a ? subAccessText(a, session.company.timezone, companyCountry()) : null;
  return (
    <section className={styles.section} aria-labelledby="sub-sign-in">
      <div className={styles.head}>
        <h2 className={styles.h2} id="sub-sign-in">{t("Sign-in")}</h2>
        {more && <span className={styles.headAction}>{more}</span>}
      </div>
      {access.error && !a ? (
        <ErrorState compact title={t("Couldn't load their sign-in")} error={access.error} onRetry={() => access.refetch()} />
      ) : (
        <ul className={styles.facts} role="list">
          <li data-tone={a && a.state !== "none" && !a.shared && a.state !== "invited" ? "good" : undefined}>
            <Icon name="lock" size={16} />
            {access.isPending ? <Skeleton width={110} height={12} /> : <span><b>{state}</b></span>}
          </li>
          {!sub.active ? (
            <li><Icon name="archive" size={16} /><span>{t("Turned off: they can't sign in. Turn them back on to give them a sign-in.")}</span></li>
          ) : a?.shared ? (
            <li><Icon name="user" size={16} /><span>{t("They already have their own Crewtavo sign-in, so there's no link to send. They sign in as they usually do, and {company} is there.", { company: session.company.name })}</span></li>
          ) : (
            <li>
              <Icon name="check" size={16} />
              <span>
                {has
                  ? t("Sees only the visits you put them on and their own paperwork. No password: they stay signed in on their phone.")
                  : t("Text them a link to see the visits you put them on and send their paperwork from their phone. No password: they tap the link once and stay signed in.")}
              </span>
            </li>
          )}
          {newPhone && <li><Icon name="smartphone" size={16} /><span>{newPhone.text}</span></li>}
          {/* With a sign-in, the new-phone line says to add a number to text them a link too: one line, not two. */}
          {!sub.phone && sub.active && a && !a.shared && !newPhone && <li><Icon name="phone" size={16} /><span>{t("Add their mobile number under Details to text them a link.")}</span></li>}
        </ul>
      )}

      {sub.active && a && !a.shared && (
        <div className={styles.accessButtons}>
          <Button size="sm" icon="messages" loading={sending("text")} disabled={!sub.phone || sendLink.isPending} title={sub.phone ? undefined : t("Add their phone number first")} onClick={() => sendLink.mutate("text")}>
            {t("Text sign-in link")}
          </Button>
          {email && (
            <Button size="sm" icon="mail" loading={sending("email")} disabled={sendLink.isPending} onClick={() => sendLink.mutate("email")}>
              {t("Email sign-in link")}
            </Button>
          )}
        </div>
      )}
      {[phoneNote && !phoneNote.ok && phoneNote.text, newPhone?.warning].filter(Boolean).map((text) => (
        <div key={text as string} className={cx("callout callout-warning", styles.accessWarning)}><Icon name="alert" size={16} /><span className="grow">{text}</span></div>
      ))}
      <FormError error={sendLink.error ?? removeAccess.error} />

      <div className={styles.switches}>
        <label className="switch-row">
          <input type="checkbox" className="switch" checked={sub.can_contact_clients} disabled={setOption.isPending} onChange={(e) => setOption.mutate({ can_contact_clients: e.target.checked })} />
          {t("Can contact clients")}
        </label>
        <span className={styles.hint}>{sub.can_contact_clients ? t("They see the client's phone and email on their visits, to call or text them.") : t("They see the client's name but not their phone or email.")}</span>
        <label className="switch-row">
          <input type="checkbox" className="switch" checked={sub.uses_clock} disabled={setOption.isPending} onChange={(e) => setOption.mutate({ uses_clock: e.target.checked })} />
          {t("Uses the clock")}
        </label>
        <span className={styles.hint}>{sub.uses_clock ? t("They clock in and out on their visits, like your crew, and their hours show on Timesheets for your records. They're still paid by the job, not with a pay period.") : t("They're paid by the job. Turn this on if you also want their hours.")}</span>
      </div>

      {result && <SignInLinkDialog result={result} who={who} phone={sub.phone} email={email} onClose={() => setResult(null)} />}
    </section>
  );
}

/**
 * Whether another of the company's subs' sign-ins has this email too, by the rule codes by email go
 * by (GET /api/subs/:id/code-email): then a code by email goes to neither. A sub at another business
 * with the same address doesn't matter: each business's sign-in gets its own code.
 */
function useSharedEmail(companyId: string, subId: string, email: string | null) {
  return useQuery({
    queryKey: ["subs", companyId, "code-email", subId, email],
    enabled: Boolean(email),
    meta: { silent: true },
    queryFn: async () => (await api.get<{ shared: boolean }>(`/subs/${subId}/code-email`)).shared,
  });
}

/** What happened to the link, and the link itself to copy, or to send from this phone's Messages. */
function SignInLinkDialog({ result, who, phone, email, onClose }: { result: SignInLinkResult; who: string; phone: string | null; email: string | null; onClose: () => void }) {
  const title = result.texted ? t("Sign-in link texted") : result.emailed ? t("Sign-in link emailed") : result.sms_link ? t("Text them the link") : result.link ? t("Sign-in link ready") : t("They have access");
  const message = result.texted
    ? phone
      ? t("We texted {who} a link to sign in at {phone}.", { who, phone })
      : t("We texted {who} a link to sign in.", { who })
    : result.emailed
      ? email
        ? t("We emailed {who} a link to sign in at {email}.", { who, email })
        : t("We emailed {who} a link to sign in.", { who })
      : result.sms_link
        ? t("Open Messages to send it from this phone. The text is filled in for you.")
        : result.link
          ? t("Copy the link and send it to {who}.", { who })
          : null;
  return (
    <Dialog open onClose={onClose} title={title}>
      <div className="dialog-body">
        {(result.texted || result.emailed) && (
          <div className="stack-sm" style={{ justifyItems: "center", textAlign: "center" }}>
            <span className="success-mark"><Icon name="check" size={30} bold /></span>
          </div>
        )}
        {message && <p style={{ margin: 0 }}>{message}</p>}
        {result.reason && (
          <div className="callout callout-info">
            <Icon name="info" size={20} />
            <div className="grow small">{inMyLanguage(result.reason)}</div>
          </div>
        )}
        {result.sms_link && (
          <>
            <a className="btn btn-primary btn-block" href={result.sms_link}><Icon name="messages" size={16} />{t("Open Messages")}</a>
            <span className="muted small">{t("On a computer, copy the link and text it from your phone.")}</span>
          </>
        )}
        {result.link && (
          <div className="stack-sm">
            <span className="muted small">{t("It works once, within a day. Sending a new link stops this one working. Whoever opens it signs in as {who}, so send it only to them.", { who })}</span>
            <Button icon="copy" onClick={() => copyText(result.link!, t("Sign-in link copied"))}>{t("Copy sign-in link")}</Button>
          </div>
        )}
        <div className="form-actions"><Button variant="primary" onClick={onClose}>{t("Done")}</Button></div>
      </div>
    </Dialog>
  );
}
