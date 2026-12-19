import { ADMINS, canMakeResetLink, LEVEL_SUMMARY, PERMISSIONS, ROLE_LABELS, seesPayRates, type Role } from "@crewtavo/core/roles";
import { formatBytes } from "@crewtavo/core/storage";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/Button";
import { confirm } from "@/components/ui/Confirm";
import { Dialog } from "@/components/ui/Dialog";
import { Field, FormChecks, FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { MoneyInput } from "@/components/ui/MoneyInput";
import { SaveStatus, useSaveStatus } from "@/components/ui/SaveStatus";
import { MetaLine } from "@/components/ui/InboxList";
import { Menu, type MenuEntry } from "@/components/ui/Menu";
import { Section } from "@/components/ui/Section";
import { SectionSkeleton } from "@/components/ui/Skeleton";
import { ErrorState } from "@/components/ui/States";
import { StatusPill } from "@/components/ui/StatusPill";
import { Face } from "@/components/ui/Avatar";
import { Select } from "@/components/ui/Select";
import { api, supabase, unwrap } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import { inMyLanguage } from "@/lib/errors";
import { formatMoneyCents, timeAgo } from "@/lib/format";
import { useListAnimation } from "@/lib/motion";
import { can, useSession } from "@/lib/session";
import { RatesCard } from "../subs/RatesCard";
import { handlesTeamPay, useTeamRateCounts } from "../subs/payData";
import { PhotoButtons } from "./ProfilePhoto";
import { accessFor, choiceFor, givesAdmin, patchFor, roleChoices, roleName, useCompanyRoles } from "./roles";
import { limitable, setsAllowances, useStorageOverview, type StoragePerson } from "./storage";
import { AllowanceDialog } from "./StorageSettings";
import { PASSWORD_HINT } from "../apps/catalog";
import { SettingsActions } from "./SettingsKit";
import styles from "./settings.module.css";
import { SpanishBetaLine, languageOption } from "@/components/SpanishBeta";
import { languageChoice, t, type Locale } from "@/lib/i18n";

export interface Member { user_id: string; role: Role; role_id: string | null; active: boolean; labor_rate: number | null; profile: { full_name: string; email: string | null; color: string | null; avatar_url: string | null; locale?: string | null } | null }
/** Someone invited who hasn't set up their account yet, and when their latest link went out. */
interface PendingInvite { user_id: string; sent_at: string }
/** What an invite (new or resent) did: emailed or not, and the link to copy either way. */
interface InviteSent { emailed: boolean; reason: string | null; link: string | null }

export function TeamSettings() {
  const session = useSession();
  const queryClient = useQueryClient();
  const location = useLocation();
  const navigate = useNavigate();
  // A hired applicant's "Invite to your team" (features/careers/ApplicantPage.tsx) opens the invite filled in.
  const handed = (location.state as { invite?: { name: string; email: string } } | null)?.invite;
  const [inviting, setInviting] = useState(Boolean(handed));
  const stopInviting = () => {
    setInviting(false);
    if (handed) navigate(`${location.pathname}${location.search}`, { replace: true, state: null });
  };
  const [resetting, setResetting] = useState<Member | null>(null);
  const [resending, setResending] = useState<Member | null>(null);
  // A role change that gives admin access, waiting on the changer's password.
  const [granting, setGranting] = useState<{ member: Member; choice: string } | null>(null);
  // Admin access given back, waiting on the restorer's password.
  const [restoring, setRestoring] = useState<Member | null>(null);
  const [photoFor, setPhotoFor] = useState<string | null>(null);
  const [ratesFor, setRatesFor] = useState<Member | null>(null);
  const [storageFor, setStorageFor] = useState<{ member: Member; usage: StoragePerson | undefined } | null>(null);
  // Piece rates (per square, per job, per day) are pay, for the office with job costs, as hourly pay is.
  const pieceRates = handlesTeamPay(session);
  const rateCounts = useTeamRateCounts(session.company.id, pieceRates);
  // The team only: a sub's sign-in is on their page under Subcontractors (GET /team leaves them out).
  const team = useQuery({ queryKey: ["team", session.company.id], queryFn: () => api.get<Member[]>("/team") });
  const invites = useQuery({ queryKey: ["team-invites", session.company.id], queryFn: () => api.get<PendingInvite[]>("/team/invites") });
  const pending = new Map((invites.data ?? []).map((i) => [i.user_id, i.sent_at]));
  const roles = useCompanyRoles();
  const refreshTeam = () => {
    queryClient.invalidateQueries({ queryKey: ["team", session.company.id] });
    queryClient.invalidateQueries({ queryKey: ["team-invites", session.company.id] });
    queryClient.invalidateQueries({ queryKey: ["dispatch-options", session.company.id] });
  };
  const update = useMutation({
    // Access and roles change things elsewhere, so they're announced.
    meta: { success: t("Access removed") },
    mutationFn: async ({ userId, patch }: { userId: string; patch: { active: false } }) =>
      unwrap(await supabase().from("memberships").update(patch).eq("company_id", session.company.id).eq("user_id", userId)),
    onSettled: refreshTeam,
  });
  // Access goes back through the API, which asks for the restorer's password when it's admin access.
  const restore = useMutation({
    meta: { success: t("Access restored"), inline: Boolean(restoring) },
    mutationFn: ({ userId, password }: { userId: string; password?: string }) => api.post(`/team/${userId}/restore`, { current_password: password || undefined }),
    onSettled: refreshTeam,
  });
  const restoreAccess = (member: Member) => (givesAdmin(choiceFor(member), roles.data) ? setRestoring(member) : restore.mutate({ userId: member.user_id }));
  // Roles go through the API, which asks for the changer's password when one gives admin access.
  const access = useMutation({
    meta: { success: t("Role changed"), inline: Boolean(granting) },
    mutationFn: ({ userId, choice, password }: { userId: string; choice: string; password?: string }) =>
      api.patch(`/team/${userId}/access`, { ...accessFor(choice, roles.data), current_password: password || undefined }),
    onSettled: refreshTeam,
  });
  const changeRole = (member: Member, choice: string) => (givesAdmin(choice, roles.data) ? setGranting({ member, choice }) : access.mutate({ userId: member.user_id, choice }));
  // A labor cost saves when its field loses focus, and says so beside the head count.
  const saving = useSaveStatus();
  const rate = useMutation({
    meta: { inline: true },
    mutationFn: async ({ userId, labor_rate }: { userId: string; labor_rate: number | null }) =>
      unwrap(await supabase().from("memberships").update({ labor_rate }).eq("company_id", session.company.id).eq("user_id", userId)),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["team", session.company.id] }),
  });
  const isOwner = session.role === "owner";
  // A storage limit of their own, which only owners set (Settings → Storage has who's using what).
  const storage = useStorageOverview(setsAllowances(session));
  const storageOf = new Map((storage.data?.by_person ?? []).flatMap((p) => (p.user_id ? [[p.user_id, p] as const] : [])));
  const members = [...(team.data ?? [])].sort((a, b) => Number(b.active) - Number(a.active) || (a.profile?.full_name ?? "").localeCompare(b.profile?.full_name ?? ""));
  // Your own photo, and for those who manage the team, anyone's (an owner's only by an owner).
  const canSetPhoto = (m: Member) => m.user_id === session.userId || (ADMINS.includes(session.role) && can(session, "team") && (isOwner || m.role !== "owner"));
  const photoMember = members.find((m) => m.user_id === photoFor);
  const rows = useListAnimation<HTMLUListElement>();
  const active = members.filter((m) => m.active);
  const removed = members.filter((m) => !m.active);
  const joining = active.filter((m) => pending.has(m.user_id)).length;
  const paySeen = seesPayRates(session.role, session.permissions);

  const person = (m: Member) => {
    const me = m.user_id === session.userId;
    const locked = me || (m.role === "owner" && !isOwner);
    const name = m.profile?.full_name || t("Invited user");
    const sentAt = m.active ? pending.get(m.user_id) : undefined;
    const usage = storageOf.get(m.user_id);
    const rates = rateCounts.data?.[m.user_id];
    const resets = !sentAt && m.active && !me && can(session, "team") && canMakeResetLink(session.role, m.role);
    const limits = isOwner && Boolean(storage.data) && m.active && limitable(m);
    const ownPay = me && !isOwner;
    const more: MenuEntry[] = [
      { label: m.profile?.avatar_url ? t("Change photo") : t("Add a photo"), icon: "camera", hidden: !canSetPhoto(m), onSelect: () => setPhotoFor(m.user_id) },
      { label: t("Resend invite"), icon: "send", hidden: !sentAt || locked, onSelect: () => setResending(m) },
      { label: t("Reset password"), icon: "lock", hidden: !resets, onSelect: () => setResetting(m) },
      // Your own pay is an owner's to set, unless you're an owner.
      { label: t("Piece rates"), icon: "dollar", end: rates ? String(rates) : undefined, hidden: !pieceRates || ownPay, onSelect: () => setRatesFor(m) },
      { label: t("Storage limit"), icon: "hardDrive", end: usage?.limit_bytes ? formatBytes(usage.limit_bytes) : undefined, hidden: !limits, onSelect: () => setStorageFor({ member: m, usage }) },
      { label: t("Restore access"), icon: "undo", hidden: locked || m.active, onSelect: () => restoreAccess(m) },
      { separator: true },
      {
        label: t("Remove access"),
        icon: "x",
        danger: true,
        hidden: locked || !m.active,
        onSelect: async () => {
          if (await confirm({ title: t("Remove {name}'s access?", { name }), body: t("They're signed out of this company right away. Their visits, time and notes stay on record, and you can restore access later."), confirmLabel: t("Remove access"), danger: true })) update.mutate({ userId: m.user_id, patch: { active: false } });
        },
      },
    ];
    const face = <Face name={name} photo={m.profile?.avatar_url} />;
    return (
      <li key={m.user_id} className={styles.person} data-removed={m.active ? undefined : true}>
        {canSetPhoto(m) ? (
          <button type="button" className={`avatar avatar-edit ${styles.face}`} style={{ background: m.profile?.color || "var(--avatar)" }} onClick={() => setPhotoFor(m.user_id)} aria-label={me ? t("Your photo") : t("{name}'s photo", { name })} title={m.profile?.avatar_url ? t("Change photo") : t("Add a photo")}>
            {face}
          </button>
        ) : (
          <span className={`avatar ${styles.face}`} style={{ background: m.profile?.color || "var(--avatar)" }}>{face}</span>
        )}
        <div className={styles.who}>
          <div className={styles.name}>
            <strong>{name}</strong>
            {me && <span className="chip">{t("You")}</span>}
            {/* Their own choice of language (Settings → Profile → Language): their screens and notices are in it. */}
            {languageChoice() && m.profile?.locale === "es" && <span className="chip" title={t("Uses Crewtavo in Spanish")}>{t("Español")}</span>}
          </div>
          <MetaLine
            className={styles.meta}
            parts={[
              m.profile?.email,
              !m.active && t("No access"),
              pieceRates && rates ? `${rates} piece ${rates === 1 ? "rate" : "rates"}` : null,
              limits && usage?.limit_bytes ? storageLink(usage) : null,
            ]}
          />
          {/* On a line of its own, so it never wraps away from a dangling dot. */}
          {sentAt && <div className={styles.status}><StatusPill label={t("Invite pending, sent {when}", { when: timeAgo(sentAt) })} tone="pending" /></div>}
        </div>
        <div className={styles.role}>
          {locked || !m.active ? <span className={styles.roleText}>{roleName(m, roles.data)}</span> : (
            <RolePicker value={choiceFor(m)} roles={roles.data} viewerIsOwner={isOwner || m.role === "owner"} label={t("Role for {name}", { name })} onChange={(choice) => changeRole(m, choice)} />
          )}
        </div>
        <div className={styles.cost}>
          {/* Someone who isn't given pay rates has none to show here, and $0 would be a lie. */}
          {!paySeen ? <span className="muted small" title={t("Pay rates are for people who manage the team or have Job costs and profit.")}>{t("Hidden", { context: "pay" })}</span> : m.active && (
            <>
              {ownPay ? (
                <span className="tabular" title={t("Ask an owner to change your own pay.")}>{m.labor_rate === null ? "—" : formatMoneyCents(Number(m.labor_rate))}</span>
              ) : (
                <MoneyInput value={Number(m.labor_rate ?? 0)} max={1000} width={92} label={t("Labor cost for {name}", { name })} onSave={(v) => void saving.track(rate.mutateAsync({ userId: m.user_id, labor_rate: v || null }))} />
              )}
              <span className={styles.per} aria-hidden="true">{t("/ hr")}</span>
            </>
          )}
        </div>
        <div className={styles.more}>
          {more.some((e) => "label" in e && !e.hidden) && <Menu items={more} label={t("More for {name}", { name })} title={name} triggerClassName="btn btn-sm btn-ghost btn-icon" />}
        </div>
      </li>
    );
  };

  return (
    <>
      <SettingsActions><Button variant="primary" icon="plus" onClick={() => setInviting(true)}>{t("Invite someone")}</Button></SettingsActions>
      {team.isPending ? <SectionSkeleton rows={4} /> : team.error ? <ErrorState error={team.error} onRetry={() => team.refetch()} /> : (
        <>
          <Section level={3} title={t("With access")} count={active.length} action={<SaveStatus status={saving.status} />}>
            {joining > 0 && <p className="set-note">{t.plural(joining, { one: "{count} person hasn't joined yet.", other: "{count} people haven't joined yet." })} {t("Their invite works once and expires in a day; resend it from their menu.")}</p>}
            <div className={styles.head} aria-hidden="true">
              <span>{t("Person")}</span>
              <span>{t("Role")}</span>
              <span>{t("Labor cost")}</span>
            </div>
            <ul className={styles.people} role="list" ref={rows}>{active.map(person)}</ul>
          </Section>
          {removed.length > 0 && (
            <Section level={3} title={t("No access")} count={removed.length}>
              <p className="set-note">{t("Signed out of this company. Their visits, time and notes stay on record.")}</p>
              <ul className={styles.people} role="list">{removed.map(person)}</ul>
            </Section>
          )}
        </>
      )}
      {inviting && <InviteDialog prefill={handed} onClose={stopInviting} />}
      {resetting && <ResetPasswordDialog member={resetting} onClose={() => setResetting(null)} />}
      {resending && <ResendInviteDialog member={resending} onClose={() => setResending(null)} />}
      {granting && (
        <GrantWithPassword
          name={granting.member.profile?.full_name || granting.member.profile?.email || t("this person")}
          roleLabel={roleName(accessFor(granting.choice, roles.data), roles.data)}
          busy={access.isPending}
          error={access.error}
          onGrant={(password) => access.mutate({ userId: granting.member.user_id, choice: granting.choice, password }, { onSuccess: () => setGranting(null) })}
          onClose={() => {
            setGranting(null);
            access.reset();
          }}
        />
      )}
      {restoring && (
        <RestoreWithPassword
          name={restoring.profile?.full_name || restoring.profile?.email || t("this person")}
          roleLabel={roleName(restoring, roles.data)}
          busy={restore.isPending}
          error={restore.error}
          onRestore={(password) => restore.mutate({ userId: restoring.user_id, password }, { onSuccess: () => setRestoring(null) })}
          onClose={() => {
            setRestoring(null);
            restore.reset();
          }}
        />
      )}
      {photoMember && <PhotoDialog member={photoMember} onClose={() => setPhotoFor(null)} />}
      {storageFor && (
        <AllowanceDialog
          target={{ user: storageFor.member.user_id }}
          name={storageFor.member.profile?.full_name || storageFor.member.profile?.email || t("this person")}
          current={storageFor.usage?.limit_source === "person" ? storageFor.usage.limit_bytes : null}
          roleLimit={storageFor.usage?.limit_source === "role" ? storageFor.usage.limit_bytes : null}
          onClose={() => setStorageFor(null)}
        />
      )}
      {ratesFor && (
        <Dialog open onClose={() => setRatesFor(null)} title={ratesFor.profile?.full_name ? t("Piece rates for {name}", { name: ratesFor.profile.full_name }) : t("Piece rates")} size="lg" description={t("Pay per square, per job or per day, on top of or instead of their hourly cost. Pay on a job is filled in from these, and goes into their pay period once the work is done.")}>
          <div className="dialog-body">
            <RatesCard payee={{ user_id: ratesFor.user_id }} bare />
            <div className="form-actions"><Button variant="primary" onClick={() => setRatesFor(null)}>{t("Done")}</Button></div>
          </div>
        </Dialog>
      )}
    </>
  );
}

/** A person's storage limit, as the link to change it says it: their own, their role's, or none yet. */
function storageLink(usage: StoragePerson | undefined): string {
  if (!usage?.limit_bytes) return t("Storage limit");
  return usage.limit_source === "role" ? t("Storage: {size} (role)", { size: formatBytes(usage.limit_bytes) }) : t("Storage: {size}", { size: formatBytes(usage.limit_bytes) });
}

/** The changer's own password, for anything that gives admin access (the API checks it with confirmPassword). */
export function YourPassword({ value, onChange, autoFocus }: { value: string; onChange: (password: string) => void; autoFocus?: boolean }) {
  return (
    <Field label={t("Your Crewtavo password")} hint={t(PASSWORD_HINT)} requiredMessage={t("Enter your password to give someone admin access.")}>
      <input className="input" type="password" value={value} onChange={(e) => onChange(e.target.value)} autoComplete="current-password" maxLength={200} required autoFocus={autoFocus} />
    </Field>
  );
}

/** A role change that gives admin access, with the changer's password; it's cleared once sent, and a wrong one says so here. */
function GrantWithPassword({ name, roleLabel, busy, error, onGrant, onClose }: { name: string; roleLabel: string; busy: boolean; error: unknown; onGrant: (password: string) => void; onClose: () => void }) {
  const [password, setPassword] = useState("");
  const first = name.split(/\s+/)[0];
  return (
    <Dialog open onClose={onClose} title={t("Give {name} the {role} role?", { name: first, role: roleLabel })} size="sm">
      <form
        className="stack-sm"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          onGrant(password);
          setPassword("");
        }}
      >
        <div className="muted" style={{ marginTop: -6 }}>{t("This gives {name} admin access, including payments, email and who's on the team.", { name: first })}</div>
        <YourPassword value={password} onChange={setPassword} autoFocus />
        <FormError error={error} />
        <div className="form-actions">
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" variant="primary" loading={busy}>{t("Change role")}</Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Admin access given back, with the restorer's password; it's cleared once sent, and a wrong one says so here. */
function RestoreWithPassword({ name, roleLabel, busy, error, onRestore, onClose }: { name: string; roleLabel: string; busy: boolean; error: unknown; onRestore: (password: string) => void; onClose: () => void }) {
  const [password, setPassword] = useState("");
  const first = name.split(/\s+/)[0];
  return (
    <Dialog open onClose={onClose} title={t("Restore {name}'s access?", { name: first })} size="sm">
      <form
        className="stack-sm"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          onRestore(password);
          setPassword("");
        }}
      >
        <div className="muted" style={{ marginTop: -6 }}>{t("{name} comes back as {role}, with admin access, including payments, email and who's on the team.", { name: first, role: roleLabel })}</div>
        <YourPassword value={password} onChange={setPassword} autoFocus />
        <FormError error={error} />
        <div className="form-actions">
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" variant="primary" loading={busy}>{t("Restore access")}</Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Someone's photo, from their avatar in the list: shown wherever the team sees them. */
function PhotoDialog({ member, onClose }: { member: Member; onClose: () => void }) {
  const session = useSession();
  const me = member.user_id === session.userId;
  const name = member.profile?.full_name || member.profile?.email || t("Team member");
  const first = name.split(/\s+/)[0];
  return (
    <Dialog open onClose={onClose} title={me ? t("Your photo") : t("{name}'s photo", { name: first })} size="sm">
      <div className="dialog-body">
        <div className="stack-sm" style={{ justifyItems: "center", textAlign: "center" }}>
          <span className="avatar" style={{ width: 96, height: 96, fontSize: 32, background: member.profile?.color || "var(--avatar)" }}><Face name={name} photo={member.profile?.avatar_url} /></span>
          <PhotoButtons userId={member.user_id} photo={member.profile?.avatar_url} />
          <p className="muted small" style={{ margin: 0 }}>
            {me
              ? t("It shows wherever your team sees you: the schedule, timesheets and team chat.")
              : t("It shows wherever your team sees {name}: the schedule, timesheets and team chat. {name} can also change it in Settings → Profile.", { name: first })}
          </p>
        </div>
        <div className="form-actions"><Button variant="primary" onClick={onClose}>{t("Done")}</Button></div>
      </div>
    </Dialog>
  );
}

/**
 * A one-time link for someone to choose a new password, for when they're locked out (POST
 * /api/team/:id/password-link). Emailed when the company can send email; otherwise the admin hands
 * it over. Only for people below the admin's own level (canMakeResetLink).
 */
export function ResetPasswordDialog({ member, onClose }: { member: Member; onClose: () => void }) {
  const session = useSession();
  const name = member.profile?.full_name || member.profile?.email || t("this person");
  const first = name.split(/\s+/)[0];
  // Whoever opens the link has their account, so for someone with admin access it takes your password.
  const admin = givesAdmin(choiceFor(member), useCompanyRoles().data);
  const [password, setPassword] = useState("");
  const reset = useMutation({
    meta: { inline: true },
    mutationFn: (current_password: string) => api.post<{ emailed: boolean; link: string | null }>(`/team/${member.user_id}/password-link`, { current_password: current_password || undefined }),
  });
  return (
    <Dialog open onClose={onClose} title={reset.data ? (reset.data.emailed ? t("Reset link sent") : t("Reset link ready")) : t("Reset {name}'s password?", { name: first })}>
      {reset.data ? (
        <div className="dialog-body">
          {reset.data.emailed ? (
            <div className="stack-sm" style={{ justifyItems: "center", textAlign: "center" }}>
              <span className="success-mark"><Icon name="check" size={30} bold /></span>
              <p style={{ margin: 0 }}>{t("We emailed {email} a link to choose a new password.", { email: member.profile?.email ?? first })}</p>
              {session.config.features.devMail && <span className="muted small">{t("Test mode: the email is in the local Mailpit inbox.")}</span>}
            </div>
          ) : (
            <div className="stack-sm">
              <div className="callout callout-warning">
                <Icon name="lock" size={20} />
                <div className="grow small">
                  {t("Give this link to {name} yourself, in person or by text. Whoever opens it can choose a new password for {name}'s account, so don't share it anywhere else. It works once and stops working within a day.", { name: first })}
                </div>
              </div>
              <Button icon="copy" onClick={() => copyText(reset.data!.link!, t("Reset link copied"))}>{t("Copy reset link")}</Button>
            </div>
          )}
          <p className="muted small" style={{ margin: 0 }}>{t("{name} will see a note about this when they're back in, and it's in your activity log.", { name: first })}</p>
          <div className="form-actions"><Button variant="primary" onClick={onClose}>{t("Done")}</Button></div>
        </div>
      ) : (
        <form className="dialog-body" onSubmit={(e: FormEvent) => { e.preventDefault(); reset.mutate(password); setPassword(""); }}>
          <p style={{ margin: 0 }}>{t("This makes a one-time link for {name} to choose a new password. Their current password keeps working until they do.", { name })}</p>
          {admin && <YourPassword value={password} onChange={setPassword} autoFocus />}
          <FormError error={reset.error} />
          <div className="form-actions">
            <Button onClick={onClose}>{t("Cancel")}</Button>
            <Button type="submit" variant="primary" icon="lock" loading={reset.isPending}>{t("Make reset link")}</Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

function InviteDialog({ onClose, prefill }: { onClose: () => void; prefill?: { name: string; email: string } }) {
  const session = useSession();
  const queryClient = useQueryClient();
  const [email, setEmail] = useState(prefill?.email ?? "");
  const [name, setName] = useState(prefill?.name ?? "");
  const roles = useCompanyRoles();
  const [choice, setChoice] = useState<string | null>(null);
  const employee = roles.data?.find((r) => r.base_role === "field_crew");
  const picked = choice ?? (employee ? `role:${employee.id}` : "level:field_crew");
  const admin = givesAdmin(picked, roles.data);
  const [password, setPassword] = useState("");
  // The language someone new starts in: the business's, unless it's changed here. Only asked while anyone may choose one.
  const [locale, setLocale] = useState<Locale>(() => ((session.company.settings as { locale?: unknown } | null)?.locale === "es" ? "es" : "en"));
  const invite = useMutation({
    meta: { inline: true },
    mutationFn: (current_password: string) =>
      api.post<InviteSent & { invited: boolean }>("/team/invite", { email: email.trim(), full_name: name.trim() || undefined, ...accessFor(picked, roles.data), ...(languageChoice() && { locale }), current_password: current_password || undefined }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["team", session.company.id] });
      queryClient.invalidateQueries({ queryKey: ["team-invites", session.company.id] });
    },
  });
  return (
    <Dialog open onClose={onClose} title={invite.data ? (invite.data.invited ? (invite.data.emailed ? t("Invite sent") : t("Invite ready")) : t("Added to your team")) : t("Invite someone")}>
      {invite.data ? (
        <InviteResult
          sent={invite.data}
          message={invite.data.invited
            ? invite.data.emailed ? t("We emailed {email} a link to set up their account.", { email }) : t("{email} can join with the link below.", { email })
            : t("{email} already had an account and now has access.", { email }) + (invite.data.emailed ? t(" We emailed them to let them know.") : "")}
          onClose={onClose}
        />
      ) : (
        <form onSubmit={(e: FormEvent) => { e.preventDefault(); invite.mutate(admin ? password : ""); setPassword(""); }}>
          <div className="form-grid">
            <Field label={t("Email")}><input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required maxLength={200} /></Field>
            <Field label={t("Name")} optional><input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} /></Field>
          </div>
          <Field label={t("Role")} hint={levelHint(picked, roles.data)}>
            <RolePicker value={picked} roles={roles.data} viewerIsOwner={session.role === "owner"} onChange={setChoice} label={t("Role")} />
          </Field>
          {languageChoice() && (
            <Field label={t("Language")} hint={<>{t("For someone new to Crewtavo: their invite email and screens start in it. They can change it in their profile.")}{locale === "es" && <> <SpanishBetaLine /></>}</>}>
              <Select className="select" value={locale} onChange={(e) => setLocale(e.target.value === "es" ? "es" : "en")}>
                {(["en", "es"] as const).map((l) => <option key={l} value={l} lang={l}>{languageOption(l)}</option>)}
              </Select>
            </Field>
          )}
          {admin && <YourPassword value={password} onChange={setPassword} />}
          <FormError error={invite.error} />
          <div className="form-actions">
            <FormChecks />
            <Button onClick={onClose}>{t("Cancel")}</Button>
            <Button type="submit" variant="primary" icon="send" loading={invite.isPending}>{t("Send invite")}</Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

/**
 * After an invite goes out: what happened, and the one-time link to copy. Always offered, so the
 * admin can text it too when the email lands in spam or isn't read.
 */
function InviteResult({ sent, message, onClose }: { sent: InviteSent; message: string; onClose: () => void }) {
  const session = useSession();
  return (
    <div className="dialog-body">
      <div className="stack-sm" style={{ justifyItems: "center", textAlign: "center" }}>
        <span className="success-mark"><Icon name="check" size={30} bold /></span>
        <p style={{ margin: 0 }}>{message}</p>
        {session.config.features.devMail && sent.emailed && <span className="muted small">{t("Test mode: the email is in the local Mailpit inbox.")}</span>}
      </div>
      {sent.link && (
        <div className="stack-sm">
          {sent.emailed ? (
            <p className="muted small" style={{ margin: 0 }}>
              {t("You can also text them the link. It works once and expires in a day. Only send it to them: it lets whoever opens it into their account.")}
            </p>
          ) : (
            <div className="callout callout-info">
              <Icon name="info" size={20} />
              <div className="grow small">
                {sent.reason ? inMyLanguage(sent.reason) : t("Email isn't connected yet.")} {t("Copy the link and text it to them. It works once and expires in a day.")}
                {can(session, "apps") || session.role === "owner" ? <> {t("To send invites automatically,")} <Link to="/settings?tab=email">{t("connect your email")}</Link>.</> : null}
              </div>
            </div>
          )}
          <Button icon="copy" onClick={() => copyText(sent.link!, t("Invite link copied"))}>{t("Copy invite link")}</Button>
        </div>
      )}
      <div className="form-actions"><Button variant="primary" onClick={onClose}>{t("Done")}</Button></div>
    </div>
  );
}

/** A new invite for someone who hasn't set up their account yet (POST /api/team/:id/invite-link). */
export function ResendInviteDialog({ member, onClose }: { member: Member; onClose: () => void }) {
  const session = useSession();
  const queryClient = useQueryClient();
  const email = member.profile?.email;
  const name = member.profile?.full_name || email || t("this person");
  const first = name.split(/\s+/)[0];
  // The link opens their account, so for someone with admin access it takes your password.
  const admin = givesAdmin(choiceFor(member), useCompanyRoles().data);
  const [password, setPassword] = useState("");
  const resend = useMutation({
    meta: { inline: true },
    mutationFn: (current_password: string) => api.post<InviteSent>(`/team/${member.user_id}/invite-link`, { current_password: current_password || undefined }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["team-invites", session.company.id] }),
  });
  return (
    <Dialog open onClose={onClose} title={resend.data ? (resend.data.emailed ? t("Invite sent") : t("Invite ready")) : t("Resend {name}'s invite?", { name: first })}>
      {resend.data ? (
        <InviteResult sent={resend.data} message={resend.data.emailed ? t("We emailed {email} a new link to set up their account.", { email: email ?? first }) : t("{name} can join with the link below.", { name: first })} onClose={onClose} />
      ) : (
        <form className="dialog-body" onSubmit={(e: FormEvent) => { e.preventDefault(); resend.mutate(password); setPassword(""); }}>
          <p style={{ margin: 0 }}>{t("{name} hasn't set up their account yet. This makes a new one-time link for them to join {company}, and emails it if your email is connected.", { name: first, company: session.company.name })}</p>
          {admin && <YourPassword value={password} onChange={setPassword} autoFocus />}
          <FormError error={resend.error} />
          <div className="form-actions">
            <Button onClick={onClose}>{t("Cancel")}</Button>
            <Button type="submit" variant="primary" icon="send" loading={resend.isPending}>{t("Resend invite")}</Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

/** What a choice gives: a built-in level's summary, or a role's level and the areas it actually has (a trimmed admin role isn't "Everything"). */
function levelHint(choice: string, roles: ReturnType<typeof useCompanyRoles>["data"]): string {
  const patch = patchFor(choice);
  const custom = roles?.find((r) => r.id === patch.role_id);
  const level = patch.role ?? custom?.base_role;
  if (!level) return "";
  if (!custom) return t(LEVEL_SUMMARY[level]);
  const on = PERMISSIONS.filter((p) => custom.permissions.includes(p.key)).map((p) => t(p.label));
  return on.length ? t("{role} access. Can use: {areas}.", { role: t(ROLE_LABELS[level]), areas: on.join(", ") }) : t("{role} access. Their own work only.", { role: t(ROLE_LABELS[level]) });
}

function RolePicker({ value, roles, viewerIsOwner, disabled, label, onChange }: { value: string; roles: ReturnType<typeof useCompanyRoles>["data"]; viewerIsOwner: boolean; disabled?: boolean; label: string; onChange: (choice: string) => void }) {
  const choices = roleChoices(roles, viewerIsOwner);
  return (
    <Select className="select input-sm" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} aria-label={label}>
      {(["custom", "builtin"] as const).map((g) => {
        const items = choices.filter((c) => c.group === g);
        return items.length ? <optgroup key={g} label={g === "custom" ? t("Your roles") : t("Built-in")}>{items.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}</optgroup> : null;
      })}
    </Select>
  );
}
