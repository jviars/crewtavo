/**
 * Settings → Calendars → Shared with other businesses (API routes/calendarShares.ts): show another
 * business when you're busy, and ask to see when they are. Each business gets its own calendar link
 * and an invite page, where they add yours to any calendar app and send the link to theirs, which
 * then shows on your schedule as busy times. They don't need Crewtavo.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { confirm } from "@/components/ui/Confirm";
import { Dialog } from "@/components/ui/Dialog";
import { Field, FormError } from "@/components/ui/Field";
import { Menu, type MenuEntry } from "@/components/ui/Menu";
import { Section } from "@/components/ui/Section";
import { Select } from "@/components/ui/Select";
import { ErrorState } from "@/components/ui/States";
import { api } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import { inMyLanguage } from "@/lib/errors";
import { formatDate, timeAgo } from "@/lib/format";
import { msg, t } from "@/lib/i18n";
import { useSession } from "@/lib/session";
import { toast } from "@/lib/toast";
import { useCrews } from "../apps/CalendarPanels";
import { dotted, kit, Row, RowsSkeleton, SwitchLine } from "../apps/PanelKit";
import p from "./Prefs.module.css";

type Shows = "none" | "busy" | "work";

export interface CalendarShare {
  id: string;
  name: string;
  email: string | null;
  shows: Shows;
  crew_id: string | null;
  ask_theirs: boolean;
  invite_until: string;
  invite_open: boolean;
  emailed_at: string | null;
  last_used_at: string | null;
  created_at: string;
  feed_url: string | null;
  invite_url: string;
  /** Their calendar, once they sent it. */
  theirs: { id: string; name: string; enabled: boolean; event_count: number; last_synced_at: string | null; last_error: string | null } | null;
}

interface Emailed {
  sent: boolean;
  reason?: string;
}

const SHOWS: Array<{ value: Shows; label: string; hint: string }> = [
  { value: "busy", label: msg("When you're busy"), hint: msg("Only the times. Never what the work is or who it's for.") },
  { value: "work", label: msg("When you're busy, and the work"), hint: msg("Each visit's title, as you wrote it, and its town. Never the address, notes or prices.") },
  { value: "none", label: msg("Nothing of yours"), hint: msg("Only ask to see when they're busy.") },
];
const SEES: Record<Shows, string> = { busy: msg("Sees when you're busy"), work: msg("Sees when you're busy, and the work"), none: msg("Sees nothing of yours") };

function useShares() {
  const session = useSession();
  return useQuery({ queryKey: ["calendar-shares", session.company.id], queryFn: () => api.get<{ shares: CalendarShare[]; off: boolean }>("/calendar-shares") });
}

/** After a change: the shares, and the calendars on the schedule (theirs comes and goes with them). */
function useRefresh() {
  const queryClient = useQueryClient();
  return () => {
    for (const key of ["calendar-shares", "calendars", "schedule"]) queryClient.invalidateQueries({ queryKey: [key] });
  };
}

export function CalendarSharesSection() {
  const shares = useShares();
  const [adding, setAdding] = useState(false);
  const list = shares.data?.shares ?? [];
  const off = shares.data?.off;
  return (
    <Section
      level={3}
      title={t("Shared with other businesses")}
      count={list.length || undefined}
      action={!off && <Button size="sm" icon="plus" onClick={() => setAdding(true)}>{t("Share with a business")}</Button>}
    >
      <p className="set-note">
        {off
          ? t("Sharing calendars with other businesses is off on the demo.")
          : t("Show a business you work with when you're busy, and see when they are. They don't need Crewtavo: Google, Outlook and Apple calendars all work.")}
      </p>
      {shares.isPending ? (
        <RowsSkeleton rows={1} />
      ) : shares.error ? (
        <ErrorState error={shares.error} onRetry={() => shares.refetch()} compact />
      ) : (
        list.length > 0 && <div className={kit.rows}>{list.map((s) => <ShareRow key={s.id} share={s} />)}</div>
      )}
      {adding && <ShareDialog onClose={() => setAdding(false)} />}
    </Section>
  );
}

function ShareRow({ share }: { share: CalendarShare }) {
  const crews = useCrews();
  const refresh = useRefresh();
  const [emailing, setEmailing] = useState(false);
  const change = useMutation({ mutationFn: (shows: Shows) => api.patch(`/calendar-shares/${share.id}`, { shows }), onSettled: refresh });
  const stop = useMutation({
    meta: { success: t("Stopped sharing with {name}", { name: share.name }) },
    mutationFn: () => api.delete(`/calendar-shares/${share.id}`),
    onSettled: refresh,
  });
  const crew = share.crew_id ? crews.data?.find((c) => c.id === share.crew_id)?.name : null;
  const yours =
    share.shows === "none" ? t(SEES.none) : dotted(t(SEES[share.shows]), share.last_used_at ? t("checked {when}", { when: timeAgo(share.last_used_at) }) : t("not added yet"));
  const theirs = share.theirs
    ? t("Their calendar is on your schedule")
    : share.ask_theirs
      ? share.invite_open
        ? t("Waiting for theirs, until {date}", { date: formatDate(share.invite_until) })
        : t("Their invite ran out")
      : null;
  const items: MenuEntry[] = [
    { label: t("Copy invite link"), icon: "link", onSelect: () => copyText(share.invite_url, t("Invite link copied")) },
    { label: t("Copy calendar link"), icon: "copy", hidden: !share.feed_url, onSelect: () => copyText(share.feed_url!, t("Calendar link copied")) },
    { label: share.emailed_at ? t("Email the invite again") : t("Email the invite"), icon: "mail", onSelect: () => setEmailing(true) },
    { separator: true },
    ...SHOWS.filter((o) => o.value !== share.shows && (o.value !== "none" || share.ask_theirs)).map((o) => ({
      label: t("Show: {what}", { what: t(o.label) }),
      icon: "calendar" as const,
      disabled: change.isPending,
      onSelect: () => change.mutate(o.value),
    })),
    { separator: true },
    {
      label: t("Stop sharing"),
      icon: "x",
      danger: true,
      disabled: stop.isPending,
      onSelect: async () =>
        (await confirm({
          title: t("Stop sharing with {name}?", { name: share.name }),
          body: share.theirs ? t("Your calendar link stops working for them, and their calendar comes off your schedule.") : t("Your calendar link and their invite stop working."),
          confirmLabel: t("Stop sharing"),
          danger: true,
        })) && stop.mutate(),
    },
  ];
  return (
    <>
      <Row
        title={share.name}
        sub={dotted(yours, crew && t("{name}'s time", { name: crew }), theirs)}
        problem={share.theirs?.last_error ?? null}
        end={<Menu items={items} label={t("More for {name}", { name: share.name })} title={share.name} triggerClassName="btn btn-ghost btn-sm btn-icon" />}
      >
        <FormError error={change.error ?? stop.error} />
      </Row>
      {emailing && <EmailDialog share={share} onClose={() => setEmailing(false)} />}
    </>
  );
}

function ShareDialog({ onClose }: { onClose: () => void }) {
  const crews = useCrews();
  const refresh = useRefresh();
  const [name, setName] = useState("");
  const [shows, setShows] = useState<Shows>("busy");
  const [crewId, setCrewId] = useState("");
  const [ask, setAsk] = useState(true);
  const [email, setEmail] = useState("");
  const create = useMutation({
    mutationFn: () =>
      api.post<{ share: CalendarShare; emailed: Emailed | null }>("/calendar-shares", {
        name: name.trim(),
        shows,
        crew_id: crewId || null,
        ask_theirs: ask || shows === "none",
        email: email.trim() || undefined,
        send: Boolean(email.trim()),
      }),
    onSuccess: refresh,
  });
  const done = create.data;
  if (done) return <SharedDialog share={done.share} emailed={done.emailed} onClose={onClose} />;
  return (
    <Dialog open onClose={onClose} title={t("Share with a business")}>
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); create.mutate(); }}>
        <Field label={t("Business")} requiredMessage={t("Enter who it's for.")}>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} placeholder="Birch Lawn Care" /* i18n-ignore: an example business name */ autoFocus />
        </Field>
        <fieldset className={`field ${p.choices}`}>
          <legend className="field-label">{t("What they see of yours")}</legend>
          {SHOWS.map((o) => (
            <label key={o.value} className={p.choice}>
              <input type="radio" name="shows" value={o.value} checked={shows === o.value} onChange={() => setShows(o.value)} />
              <span className={p.rowText}>
                {t(o.label)}
                <span className={p.hint}>{t(o.hint)}</span>
              </span>
            </label>
          ))}
        </fieldset>
        {shows !== "none" && (crews.data?.length ?? 0) > 0 && (
          <Field label={t("Whose schedule")}>
            <Select className="select" value={crewId} onChange={(e) => setCrewId(e.target.value)}>
              <option value="">{t("The whole schedule")}</option>
              {crews.data!.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </Field>
        )}
        {shows !== "none" && (
          <div className={kit.lines}>
            <SwitchLine label={t("Ask to see when they're busy")} hint={t("Their invite has a place for their calendar's link. Only when they're busy shows on your schedule.")} checked={ask} onChange={setAsk} />
          </div>
        )}
        <Field label={t("Their email")} optional hint={t("The invite goes from your company's email. Leave it empty to copy the link and send it yourself.")}>
          <input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={254} autoComplete="off" />
        </Field>
        <FormError error={create.error} />
        <div className="form-actions">
          <span className="spacer" />
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" variant="primary" loading={create.isPending}>{email.trim() ? t("Share and email") : t("Share")}</Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Made: the invite link to send, and whether the email went. */
function SharedDialog({ share, emailed, onClose }: { share: CalendarShare; emailed: Emailed | null; onClose: () => void }) {
  return (
    <Dialog open onClose={onClose} title={t("Shared with {name}", { name: share.name })}>
      <div className="set-stack">
        <p className="set-note">
          {emailed?.sent
            ? t("The invite is on its way to {email}. You can copy its link too.", { email: share.email ?? "" })
            : t("Send them this invite link. It shows them your calendar to add, and where to send theirs.")}
        </p>
        {emailed && !emailed.sent && <FormError error={new Error(emailed.reason ? inMyLanguage(emailed.reason) : t("The email didn't go. Copy the invite link and send it yourself."))} />}
        <div style={{ display: "flex", gap: 8, width: "100%" }}>
          <input className="input" value={share.invite_url} readOnly aria-label={t("Invite link")} onFocus={(e) => e.target.select()} style={{ flex: 1, minWidth: 0 }} />
          <Button icon="copy" onClick={() => copyText(share.invite_url, t("Invite link copied"))}>{t("Copy link")}</Button>
        </div>
      </div>
      <div className="form-actions">
        <span className="spacer" />
        <Button variant="primary" onClick={onClose}>{t("Done")}</Button>
      </div>
    </Dialog>
  );
}

function EmailDialog({ share, onClose }: { share: CalendarShare; onClose: () => void }) {
  const refresh = useRefresh();
  const [email, setEmail] = useState(share.email ?? "");
  const send = useMutation({
    mutationFn: () => api.post<{ share: CalendarShare; emailed: Emailed }>(`/calendar-shares/${share.id}/email`, { email: email.trim() }),
    onSuccess: (result) => {
      refresh();
      if (result.emailed.sent) {
        toast.success(t("Invite sent to {email}", { email: email.trim() }));
        onClose();
      }
    },
  });
  const failed = send.data && !send.data.emailed.sent ? new Error(send.data.emailed.reason ? inMyLanguage(send.data.emailed.reason) : t("The email didn't go. Copy the invite link and send it yourself.")) : null;
  return (
    <Dialog open onClose={onClose} title={t("Email the invite")}>
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); send.mutate(); }}>
        <Field label={t("Their email")} requiredMessage={t("Enter their email address.")}>
          <input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required maxLength={254} autoFocus />
        </Field>
        {share.ask_theirs && !share.theirs && !share.invite_open && <p className="set-note">{t("Sending it again opens the invite for another 30 days.")}</p>}
        <FormError error={send.error ?? failed} />
        <div className="form-actions">
          <span className="spacer" />
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" variant="primary" icon="send" loading={send.isPending}>{t("Send")}</Button>
        </div>
      </form>
    </Dialog>
  );
}
