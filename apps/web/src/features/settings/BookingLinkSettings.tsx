/**
 * Settings → Booking link (API routes/meetings.ts): your own link, which anyone can open to pick a
 * time with you. What it books, on which days and hours, and its address; then what's booked from it
 * next, each with Cancel. A time booked is an entry on the schedule with you on it, so the rest of
 * Crewtavo sees you busy then, and the times it offers skip whatever already keeps you busy.
 */
import { slotLabel } from "@crewtavo/core/slots";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button, useJustDone } from "@/components/ui/Button";
import { confirm } from "@/components/ui/Confirm";
import { Field, FormChecks, FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { Menu } from "@/components/ui/Menu";
import { Section } from "@/components/ui/Section";
import { Select } from "@/components/ui/Select";
import { SectionSkeleton } from "@/components/ui/Skeleton";
import { ErrorState } from "@/components/ui/States";
import { api } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import { companyCountry } from "@/lib/format";
import { getLocale, msg, t } from "@/lib/i18n";
import { useSession } from "@/lib/session";
import { dotted, kit, Row } from "../apps/PanelKit";
import { SaveBar, SwitchRow, unsavedCount, unsavedNote, usePagePart } from "./SettingsKit";
import styles from "./BookingLinkSettings.module.css";

interface Link {
  slug: string;
  active: boolean;
  title: string;
  minutes: number;
  days: number[];
  day_start: string;
  day_end: string;
  notice_minutes: number;
  horizon_days: number;
  buffer_minutes: number;
  max_per_day: number | null;
  place: string | null;
  note: string | null;
}
interface Meeting { id: string; guest_name: string; guest_email: string; guest_phone: string | null; guest_note: string | null; starts_at: string; ends_at: string }
interface View { off: boolean; link: Link | null; url: string | null; base: string; suggested_slug: string; timezone: string; coming: Meeting[] }

// Monday first, as the week reads; kept as 0 (Sunday) to 6.
const WEEK = [[1, msg("Mon")], [2, msg("Tue")], [3, msg("Wed")], [4, msg("Thu")], [5, msg("Fri")], [6, msg("Sat")], [0, msg("Sun")]] as const;
const LENGTHS = [15, 20, 30, 45, 60, 90, 120];
const NOTICE = [0, 60, 120, 240, 1440, 2880];
const AHEAD = [7, 14, 30, 60, 90];
const BETWEEN = [0, 5, 10, 15, 30];
const minutesWords = (m: number) =>
  m < 60 ? t.plural(m, { one: "{count} minute", other: "{count} minutes" }) : m % 60 ? t("{hours} hr {minutes} min", { hours: Math.floor(m / 60), minutes: m % 60 }) : t.plural(m / 60, { one: "{count} hour", other: "{count} hours" });
const noticeWords = (m: number) => (m === 0 ? t("Any time before") : m < 1440 ? t.plural(m / 60, { one: "{count} hour before", other: "{count} hours before" }) : t.plural(m / 1440, { one: "{count} day before", other: "{count} days before" }));

const fresh = (slug: string): Link => ({
  slug, active: true, title: t("Meeting"), minutes: 30, days: [1, 2, 3, 4, 5], day_start: "09:00", day_end: "17:00",
  notice_minutes: 240, horizon_days: 30, buffer_minutes: 0, max_per_day: null, place: null, note: null,
});
/** The form's values from the saved link: times as "09:00", days in order. */
const asForm = (link: Link): Link => ({ ...link, day_start: link.day_start.slice(0, 5), day_end: link.day_end.slice(0, 5), days: [...link.days].sort() });

export function BookingLinkSettings() {
  const session = useSession();
  const queryClient = useQueryClient();
  const key = ["booking-link", session.company.id];
  const view = useQuery({ queryKey: key, queryFn: () => api.get<View>("/booking-link") });
  const [f, setF] = useState<Link | null>(null);
  const v = view.data;
  useEffect(() => {
    if (v && !f) setF(v.link ? asForm(v.link) : fresh(v.suggested_slug));
  }, [v, f]);
  const save = useMutation({
    meta: { inline: true },
    mutationFn: async () => {
      const x = f!;
      if (!x.days.length) throw new Error(t("Pick at least one day."));
      if (x.day_end <= x.day_start) throw new Error(t("End the day after it starts."));
      return api.put<{ link: Link; url: string }>("/booking-link", { ...x, title: x.title.trim(), place: x.place?.trim() || null, note: x.note?.trim() || null });
    },
    onSuccess: (r) => {
      setF(asForm(r.link));
      // What's saved now, at once: the page's save bar goes away without waiting for it to load again.
      queryClient.setQueryData<View>(key, (was) => was && { ...was, link: r.link, url: r.url });
      queryClient.invalidateQueries({ queryKey: key });
    },
  });
  const remove = useMutation({
    meta: { success: t("Your booking link is taken down") },
    mutationFn: () => api.delete("/booking-link"),
    onSuccess: () => {
      setF(null);
      queryClient.invalidateQueries({ queryKey: key });
    },
  });
  const saved = useJustDone(save);
  const form = useRef<HTMLFormElement>(null);
  // Changes to a link already made go on the page's save bar; making the link is its own button.
  const unsaved = v?.link && f ? unsavedCount(f, asForm(v.link)) : 0;
  const bar = usePagePart({
    count: unsaved,
    save: () => save.mutateAsync(),
    discard: () => {
      if (v?.link) setF(asForm(v.link));
      save.reset();
    },
    form,
  });
  if (view.isPending || !f) return view.error ? <ErrorState error={view.error} onRetry={() => view.refetch()} /> : <SectionSkeleton rows={6} />;
  const link = v!.link;
  const set = <K extends keyof Link>(k: K, value: Link[K]) => {
    setF({ ...f, [k]: value });
    save.reset();
  };

  if (v!.off) return <p className="set-note">{t("Booking links are off on the demo.")}</p>;

  return (
    <div className="settings-body">
      {link && v!.url && (
        <Section level={3} title={t("Your link")}>
          <div style={{ display: "flex", gap: 8, width: "100%" }}>
            <input className="input" readOnly value={v!.url} aria-label={t("Your booking link")} onFocus={(e) => e.target.select()} style={{ flex: 1, minWidth: 0 }} />
            <Button icon="copy" onClick={() => copyText(v!.url!, t("Booking link copied"))}>{t("Copy")}</Button>
            <a className="btn" href={v!.url} target="_blank" rel="noreferrer"><Icon name="external" size={16} />{t("Open")}</a>
          </div>
          <p className="set-note">{t("Send it to anyone: a client, a supplier, someone new. They pick a time you're free, and it goes on the schedule with you on it.")}</p>
        </Section>
      )}

      <form ref={form} onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }} style={{ display: "contents" }}>
        {!link && <p className="set-note">{t("A link anyone can open to pick a time with you: a client, a supplier, someone new. Times you're busy are never offered, and what they book goes on the schedule with you on it.")}</p>}
        <Section level={3} title={t("What they book")}>
          <div className="set-grid">
            <Field label={t("Name")} hint={t("What they see, like “Estimate visit” or “Call with Dana”.")} requiredMessage={t("Give it a name.")}>
              <input className="input" value={f.title} onChange={(e) => set("title", e.target.value)} required maxLength={80} />
            </Field>
            <Field label={t("How long")}>
              <Select className="select" value={f.minutes} onChange={(e) => set("minutes", Number(e.target.value))}>
                {[...new Set([...LENGTHS, f.minutes])].sort((a, b) => a - b).map((m) => <option key={m} value={m}>{minutesWords(m)}</option>)}
              </Select>
            </Field>
            <Field label={t("Where")} optional className="set-full" hint={t("A phone number, a video call link or an address. Shown on the page and in their email.")}>
              <input className="input" value={f.place ?? ""} onChange={(e) => set("place", e.target.value)} maxLength={200} />
            </Field>
            <Field label={t("A note for them")} optional className="set-full" hint={t("Shown above the times, like what to have ready.")}>
              <textarea className="textarea" value={f.note ?? ""} onChange={(e) => set("note", e.target.value)} maxLength={1000} rows={3} />
            </Field>
          </div>
        </Section>

        <Section level={3} title={t("When")}>
          <div className="set-grid">
            <div className="field set-full">
              <span id="meet-days-label">{t("Days")}</span>
              <div className="segmented set-days" role="group" aria-labelledby="meet-days-label">
                {WEEK.map(([d, label]) => {
                  const on = f.days.includes(d);
                  return (
                    <button key={d} type="button" aria-pressed={on} onClick={() => set("days", (on ? f.days.filter((x) => x !== d) : [...f.days, d]).sort())}>
                      {t(label)}
                    </button>
                  );
                })}
              </div>
            </div>
            <Field label={t("From")}><input className="input" type="time" value={f.day_start} onChange={(e) => set("day_start", e.target.value)} required /></Field>
            <Field label={t("Until")}><input className="input" type="time" value={f.day_end} onChange={(e) => set("day_end", e.target.value)} required /></Field>
            <Field label={t("Soonest they can book")}>
              <Select className="select" value={f.notice_minutes} onChange={(e) => set("notice_minutes", Number(e.target.value))}>
                {[...new Set([...NOTICE, f.notice_minutes])].sort((a, b) => a - b).map((m) => <option key={m} value={m}>{noticeWords(m)}</option>)}
              </Select>
            </Field>
            <Field label={t("How far ahead")}>
              <Select className="select" value={f.horizon_days} onChange={(e) => set("horizon_days", Number(e.target.value))}>
                {[...new Set([...AHEAD, f.horizon_days])].sort((a, b) => a - b).map((d) => <option key={d} value={d}>{t.plural(d, { one: "{count} day", other: "{count} days" })}</option>)}
              </Select>
            </Field>
            <Field label={t("Free time around each")}>
              <Select className="select" value={f.buffer_minutes} onChange={(e) => set("buffer_minutes", Number(e.target.value))}>
                {[...new Set([...BETWEEN, f.buffer_minutes])].sort((a, b) => a - b).map((m) => <option key={m} value={m}>{m ? minutesWords(m) : t("None")}</option>)}
              </Select>
            </Field>
            <Field label={t("Most in a day")}>
              <Select className="select" value={f.max_per_day ?? 0} onChange={(e) => set("max_per_day", Number(e.target.value) || null)}>
                <option value={0}>{t("No limit")}</option>
                {[1, 2, 3, 4, 5, 6, 8].map((n) => <option key={n} value={n}>{n}</option>)}
              </Select>
            </Field>
          </div>
          <p className="set-note">{t("Times are where your business is ({timezone}). A time you're already busy is never offered: visits you're on, your crew's visits with nobody picked, and calendars that block time.", { timezone: v!.timezone })}</p>
        </Section>

        <Section level={3} title={t("Its address")}>
          <Field label={t("Link name")} hint={t("Letters, numbers and dashes. Changing it stops the old link working.")} requiredMessage={t("Give it a name.")}>
            <div className={`input ${styles.prefixed}`} onClick={(e) => e.currentTarget.querySelector("input")?.focus()}>
              <span className={styles.prefix} aria-hidden="true">{v!.base.replace(/^https?:\/\//, "")}</span>
              <input value={f.slug} onChange={(e) => set("slug", e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "-"))} required minLength={3} maxLength={40} pattern="[a-z0-9][a-z0-9\-]{1,38}[a-z0-9]" spellCheck={false} autoComplete="off" />
            </div>
          </Field>
          {link && (
            <div className="set-rows">
              <SwitchRow label={t("Taking bookings")} hint={t("Off: the link says it isn't taking bookings. What's booked stays.")} checked={f.active} onChange={(on) => set("active", on)} />
            </div>
          )}
        </Section>

        <FormError error={save.error} />
        {(!bar || !link) && (
          <SaveBar note={unsavedNote(unsaved)}>
            <Button type="submit" variant="primary" loading={save.isPending} done={saved}>{link ? t("Save booking link") : t("Make my booking link")}</Button>
            <FormChecks />
          </SaveBar>
        )}
      </form>

      {link && <Coming meetings={v!.coming} timezone={v!.timezone} onChanged={() => queryClient.invalidateQueries({ queryKey: key })} />}

      {link && (
        <Section level={3} title={t("Take it down")}>
          <p className="set-note">{t("The link stops working. What's already booked stays on your schedule.")}</p>
          <div>
            <Button
              variant="danger"
              icon="x"
              loading={remove.isPending}
              onClick={async () => (await confirm({ title: t("Take down your booking link?"), body: t("Anyone who opens it is told it isn't taking bookings. What's already booked stays on your schedule."), confirmLabel: t("Take it down"), danger: true })) && remove.mutate()}
            >
              {t("Take down my booking link")}
            </Button>
          </div>
        </Section>
      )}
    </div>
  );
}

/** What's booked from the link next: who, when, and how to reach them. Cancel tells them. */
function Coming({ meetings, timezone, onChanged }: { meetings: Meeting[]; timezone: string; onChanged: () => void }) {
  const cancel = useMutation({
    meta: { success: t("Cancelled. They've been told.") },
    mutationFn: (id: string) => api.post(`/booking-link/meetings/${id}/cancel`),
    onSettled: onChanged,
  });
  const when = (iso: string) => slotLabel({ date: new Date(iso).toLocaleDateString("en-CA", { timeZone: timezone }), starts_at: iso }, timezone, 0, companyCountry(), getLocale());
  return (
    <Section level={3} title={t("Coming up")} count={meetings.length || undefined}>
      {meetings.length === 0 ? (
        <p className="set-note">{t("Nothing booked yet.")}</p>
      ) : (
        <div className={kit.rows}>
          {meetings.map((m) => (
            <Row
              key={m.id}
              lead={<Icon name="calendar" size={18} />}
              title={m.guest_name}
              sub={dotted(when(m.starts_at), m.guest_email, m.guest_phone)}
              end={
                <Menu
                  label={t("More for {name}", { name: m.guest_name })}
                  items={[
                    { label: t("Email {name}", { name: m.guest_name }), icon: "mail", onSelect: () => window.open(`mailto:${m.guest_email}`) },
                    { separator: true },
                    {
                      label: t("Cancel this time"),
                      icon: "x",
                      danger: true,
                      disabled: cancel.isPending,
                      onSelect: async () =>
                        (await confirm({ title: t("Cancel your time with {name}?", { name: m.guest_name }), body: t("It comes off your schedule, and they get an email saying so."), confirmLabel: t("Cancel it"), cancelLabel: t("Keep it"), danger: true })) && cancel.mutate(m.id),
                    },
                  ]}
                />
              }
            >
              {m.guest_note && <p className="set-note" style={{ whiteSpace: "pre-line", margin: "4px 0 0" }}>{m.guest_note}</p>}
            </Row>
          ))}
        </div>
      )}
    </Section>
  );
}
