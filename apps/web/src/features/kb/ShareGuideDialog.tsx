/**
 * Share a guide with people outside the team, by link (apps/api/src/routes/guideShares.ts): only
 * the people added here by email address, who each prove the address with a code sent to it, or
 * anyone who has the link. For owners and admins who edit guides. Changes save as they're made.
 * KB-Extras, Share with a link: add people, who has access (hairline rows), general access and the
 * link to copy, Get a new link and Done at the foot.
 */
import { ACCESS_LABELS, GUIDE_SHARE_ACCESS, MAX_SHARE_ADD, MAX_SHARE_PEOPLE, readAddresses, type GuideShareAccess } from "@crewtavo/core/guideShares";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { Button, cx, useJustDone } from "@/components/ui/Button";
import { confirm } from "@/components/ui/Confirm";
import { Dialog } from "@/components/ui/Dialog";
import { Icon } from "@/components/ui/Icon";
import { Menu } from "@/components/ui/Menu";
import { Skeleton } from "@/components/ui/Skeleton";
import { ErrorState } from "@/components/ui/States";
import { api } from "@/lib/api";
import { ApiError } from "@/lib/errors";
import { copyText } from "@/lib/clipboard";
import { timeAgo } from "@/lib/format";
import { msg, t, T } from "@/lib/i18n";
import { useSession } from "@/lib/session";
import { toast } from "@/lib/toast";
import s from "./kbWrite.module.css";
import { addedNote } from "./shareWords";

export interface SharedPerson { id: string; email: string; created_at: string; last_opened_at: string | null }
export interface GuideShare {
  access: GuideShareAccess;
  /** The guide's page for people outside the team. */
  url: string;
  /** A draft's link says the guide isn't available. */
  published: boolean;
  /** Without email, nobody can be sent a code. */
  email_ready: boolean;
  people: SharedPerson[];
}
interface Added extends GuideShare { added: string[]; emailed: string[]; not_emailed: string[]; problem: string | null }

const WHO: Record<GuideShareAccess, string> = {
  restricted: msg("Only people with access can open the link. Someone you add types their email address and gets a code there."),
  anyone: msg("Anyone who has the link can read this guide, with no code or sign-in. Keep prices and anything private out of it."),
};
/** Each choice in the General access menu, in a line. */
const CHOICE: Record<GuideShareAccess, string> = {
  restricted: msg("Only people you add. They get a code by email."),
  anyone: msg("No code or sign-in needed."),
};

export function ShareGuideDialog({ pageId, title, onClose }: { pageId: string; title: string; onClose: () => void }) {
  const { company } = useSession();
  const queryClient = useQueryClient();
  const key = ["kb", company.id, "share", pageId];
  // Opening Share gives the guide its link, for nobody outside the team until someone is added.
  const share = useQuery({ queryKey: key, queryFn: () => api.post<GuideShare>(`/guides/${pageId}/share`), staleTime: 0 });
  const keep = (state: GuideShare) => {
    const { access, url, published, email_ready, people } = state;
    queryClient.setQueryData<GuideShare>(key, { access, url, published, email_ready, people });
    // The guide's own page, and its card in the knowledge base, say that it's shared.
    queryClient.invalidateQueries({ queryKey: ["kb", company.id, "shared"] });
  };
  const [typed, setTyped] = useState("");

  const setAccess = useMutation({
    mutationFn: (access: GuideShareAccess) => api.patch<GuideShare>(`/guides/${pageId}/share`, { access }),
    onSuccess: keep,
    meta: { success: (state: GuideShare) => (state.access === "anyone" ? t("Anyone with the link can open it now") : t("Only people with access can open it now")) },
  });
  const add = useMutation({
    meta: { inline: true },
    mutationFn: async (text: string) => {
      const { emails, bad } = readAddresses(text);
      // Said here before anything is sent: expected, so not reported as a fault.
      if (bad.length) throw new ApiError(t("{address} isn't an email address.", { address: bad[0] }), 400);
      if (!emails.length) throw new ApiError(t("Type an email address, like dana@example.com."), 400);
      if (emails.length > MAX_SHARE_ADD) throw new ApiError(t("Add up to {count} people at a time.", { count: MAX_SHARE_ADD }), 400);
      return { result: await api.post<Added>(`/guides/${pageId}/share/people`, { emails }), count: emails.length };
    },
    onSuccess: ({ result, count }) => {
      keep(result);
      setTyped("");
      const note = addedNote(result, count);
      if (note.ok) toast.success(note.text);
      else toast.info(note.text);
    },
  });
  const remove = useMutation({
    mutationFn: (person: SharedPerson) => api.delete<GuideShare>(`/guides/${pageId}/share/people/${person.id}`),
    onSuccess: keep,
    // With a link for anyone, taking someone off the list doesn't shut them out, so it doesn't say so.
    meta: { success: (state: GuideShare, person: SharedPerson) => (state.access === "anyone" ? t("{email} taken off the list", { email: person.email }) : t("{email} can't open it any more", { email: person.email })) },
  });
  const emailAgain = useMutation({
    mutationFn: (person: SharedPerson) => api.post<{ emailed: string }>(`/guides/${pageId}/share/people/${person.id}/email`),
    meta: { success: (res: { emailed: string }) => t("Link emailed to {email}", { email: res.emailed }) },
  });
  const newLink = useMutation({
    mutationFn: () => api.post<GuideShare>(`/guides/${pageId}/share/link`),
    onSuccess: keep,
    meta: { success: t("New link made. The old one doesn't work any more.") },
  });
  const added = useJustDone(add);

  const d = share.data;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (typed.trim()) add.mutate(typed);
  };
  const full = (d?.people.length ?? 0) >= MAX_SHARE_PEOPLE;
  const addError = add.error instanceof Error ? add.error.message : null;

  return (
    <Dialog open onClose={onClose} title={t("Share “{title}”", { title })} description={t("A link lets people outside your team read this guide: a new hire, a subcontractor, a client.")}>
      {share.error ? (
        <div className="dialog-body"><ErrorState compact error={share.error} onRetry={() => share.refetch()} /></div>
      ) : !d ? (
        <div className="dialog-body" aria-busy="true" aria-label={t("Loading")}><Skeleton height={36} radius={8} /><Skeleton height={50} radius={8} /><Skeleton height={50} radius={8} /></div>
      ) : (
        <div className={cx("dialog-body", s.shareBody)}>
          {!d.published && (
            <div className="callout callout-warning" role="status">
              <Icon name="alert" size={16} />
              <div className="grow">{t("This guide is a draft, so its link says it isn't available. It works once the guide is published.")}</div>
            </div>
          )}

          <form className={s.addrow} onSubmit={submit}>
            <input
              className="input" type="text" inputMode="email" autoComplete="off" spellCheck={false}
              placeholder={t("Add people by email address")} aria-label={t("Email addresses to add")} disabled={full}
              aria-invalid={addError ? true : undefined} aria-describedby="share-add-note"
              value={typed} onChange={(e) => { setTyped(e.target.value); add.reset(); }}
            />
            <Button type="submit" loading={add.isPending} done={added} doneLabel={t("Added")} disabled={full || (!typed.trim() && !added)}>{t("Add")}</Button>
          </form>
          <p className={s.hintP} id="share-add-note" role={addError ? "alert" : undefined} data-tone={addError ? "danger" : undefined}>
            {addError ?? (full
              ? t("A guide is shared with up to {count} people. To reach more, let anyone with the link open it.", { count: MAX_SHARE_PEOPLE })
              : t("Several at once with commas between them. Each gets an email with the link."))}
          </p>
          {!d.email_ready && (
            <div className="callout callout-warning" role="status" style={{ marginTop: 12 }}>
              <Icon name="mail" size={16} />
              <div className="grow">
                <T
                  text={d.access === "anyone"
                    ? "Email isn't set up in Crewtavo yet, so nobody can be sent the link or a code. <connect>Connect your email</connect> to email it from here."
                    : "Email isn't set up in Crewtavo yet, so nobody can be sent the link or a code. <connect>Connect your email</connect>, or let anyone with the link open it."}
                  connect={(inner) => <Link to="/settings?tab=email" className="strong">{inner}</Link>}
                />
              </div>
            </div>
          )}

          <h3 className={s.fl} id="share-people">{t("People with access")}</h3>
          <ul className={s.plist} aria-labelledby="share-people">
            <li className={s.person}>
              <span className={cx(s.ava, s.avaSq)} aria-hidden="true"><Icon name="users" size={15} /></span>
              <span style={{ minWidth: 0 }}>
                <span className={s.who}>{t("Your team")}</span>
                <span className={s.ps}>{t("Reads it in Crewtavo, signed in")}</span>
              </span>
              <span />
            </li>
            {d.people.map((p) => (
              <li key={p.id} className={s.person}>
                <span className={s.ava} aria-hidden="true">{p.email[0]!.toUpperCase()}</span>
                <span style={{ minWidth: 0 }}>
                  <span className={s.who}>{p.email}</span>
                  <span className={s.ps}>{p.last_opened_at ? t("Opened it {when}", { when: timeAgo(p.last_opened_at) }) : d.access === "anyone" ? t("Added {when}", { when: timeAgo(p.created_at) }) : t("Hasn't opened it yet")}</span>
                </span>
                <span className={s.acts}>
                  <button type="button" className={s.iconBtn} title={t("Email them the link again")} aria-label={t("Email the link to {email} again", { email: p.email })} disabled={!d.email_ready || !d.published || (emailAgain.isPending && emailAgain.variables?.id === p.id)} onClick={() => emailAgain.mutate(p)}>
                    <Icon name="mail" size={15} />
                  </button>
                  <button type="button" className={s.iconBtn} title={t("Take them off")} aria-label={t("Take {email} off", { email: p.email })} disabled={remove.isPending && remove.variables?.id === p.id} onClick={() => remove.mutate(p)}>
                    <Icon name="x" size={15} />
                  </button>
                </span>
              </li>
            ))}
          </ul>

          <h3 className={s.fl} id="share-who">{t("General access")}</h3>
          <div className={s.gax}>
            <span className={cx(s.ava, s.avaSq)} aria-hidden="true"><Icon name={d.access === "anyone" ? "globe" : "lock"} size={15} /></span>
            <div style={{ minWidth: 0 }}>
              <Menu
                label={t("General access: {access}", { access: t(ACCESS_LABELS[d.access]) })}
                title={t("General access")}
                align="start"
                triggerClassName={s.selbtn}
                trigger={<>{t(ACCESS_LABELS[d.access])}<Icon name="chevronDown" size={14} /></>}
                items={GUIDE_SHARE_ACCESS.map((access) => ({
                  label: t(ACCESS_LABELS[access]),
                  description: t(CHOICE[access]),
                  icon: access === "anyone" ? "globe" as const : "lock" as const,
                  checked: d.access === access,
                  disabled: setAccess.isPending,
                  onSelect: () => { if (d.access !== access) setAccess.mutate(access); },
                }))}
              />
              <div className={s.ps} role="status">{t(WHO[d.access])}</div>
              <div className={s.urlf}>
                <input type="text" readOnly value={d.url.replace(/^https?:\/\//, "")} aria-label={t("Link to this guide")} onFocus={(e) => e.currentTarget.select()} />
                <Button size="sm" icon="copy" onClick={() => copyText(d.url, t("Link copied"))}>{t("Copy link")}</Button>
              </div>
            </div>
          </div>
        </div>
      )}
      {d && (
        <div className="form-actions">
          <Button
            variant="ghost" icon="refresh" loading={newLink.isPending}
            onClick={async () => {
              const ok = await confirm({
                title: t("Get a new link for this guide?"),
                body: d.people.length
                  ? t("The link people have now stops working right away. The people you've added stay on the list: email them the new link from here.")
                  : t("The link you've given out stops working right away. Use this when it's gone somewhere it shouldn't."),
                confirmLabel: t("Get a new link"),
              });
              if (ok) newLink.mutate();
            }}
          >
            {t("Get a new link")}
          </Button>
          <span className="spacer" />
          <Button variant="primary" onClick={onClose}>{t("Done")}</Button>
        </div>
      )}
    </Dialog>
  );
}
