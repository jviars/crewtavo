/**
 * Timesheets → Hours (Timesheets-Hours.dc.html), and the page around its three tabs (Hours, Mileage,
 * Pay: ?tab=, with the week in ?week= and the person opened in ?person=). Hours shows who is on the
 * clock right now with your own clock beside them, the week's figures beside its dates, then a grid
 * with a row for each person, each day drawn across the working day in the colors of the kinds of
 * work and the week against 40 hours. Under it are the chosen person's entries by day, the days all
 * approved folded away, with edits, approval and History. Every change to an entry is on record
 * (timeChanges.ts): an edited entry says who changed it, each entry has its History, and time that
 * was deleted stays listed under the person it belonged to.
 */
import { breakPay, isUnpaidBreak, SHORT_BREAK_MINUTES } from "@crewtavo/core/breaks";
import { mondayOf, OVERTIME_AFTER_HOURS, timeEntryProblem } from "@crewtavo/core/pay";
import { ROLE_LABELS, type Role } from "@crewtavo/core/roles";
import { localDate, localTime, zonedTimeToUtc } from "@crewtavo/core/time";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { Button, cx } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Field, FormChecks, FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { Menu } from "@/components/ui/Menu";
import { PageHeader } from "@/components/ui/PageHeader";
import { Loading, SectionSkeleton } from "@/components/ui/Skeleton";
import { EmptyState, ErrorState } from "@/components/ui/States";
import { Face } from "@/components/ui/Avatar";
import { Select } from "@/components/ui/Select";
import { supabase, unwrap } from "@/lib/api";
import { downloadCsv, toCsv } from "@/lib/csv";
import { addDaysIso, clockText, dateLocale, formatMoney, formatTime, todayIn } from "@/lib/format";
import { useListAnimation } from "@/lib/motion";
import { can, hasRole, keepsTime, useSession } from "@/lib/session";
import { undoable } from "@/lib/undo";
import { visitTitleText } from "@/lib/visitText";
import { ClockCard } from "../field/ClockCard";
import { CATEGORY_LABELS, type TimerCategory } from "../field/fieldData";
import { atPropertyNote, describePlace, type EntryPlaces, type StoredPlace } from "./clockPlace";
import { entrySpan } from "./entrySpan";
import { Mileage } from "./Mileage";
import { PayPeriods } from "./PayPeriods";
import { DeleteTimeDialog, TimeHistoryDialog } from "./TimeHistory";
import { editNote, sortEdits, spanLabel, type TimeChange } from "./timeChanges";
import { useCrewmates } from "./crewmates";
import { loadWeek, type Entry, type TeamMember, type WeekData } from "./weekData";
import { categoryColor, GridKey, WeekFigures, WeekGrid, type GridPerson } from "./WeekGrid";
import { dayWindow, daySegments, daysLabel, entryHours, firstToOpen, foldedDays, personWeek, type PersonWeek } from "./weekHours";
import { memberName } from "../subs/memberName";
import { inEnglish, t } from "@/lib/i18n";
import styles from "./Timesheets.module.css";

const hours = (start: string, end: string | null) => ((end ? Date.parse(end) : Date.now()) - Date.parse(start)) / 3_600_000;
/** A week as short as a phone's header needs it: "Nov 17 – 23", "Nov 30 – Dec 6" (each language's own way). */
const shortRange = (monday: string) =>
  new Intl.DateTimeFormat(dateLocale(), { month: "short", day: "numeric", timeZone: "UTC" }).formatRange(new Date(`${monday}T12:00:00Z`), new Date(`${addDaysIso(monday, 6)}T12:00:00Z`));
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
/** The kinds of work in the order the grid's key lists them. */
const CATEGORY_ORDER: TimerCategory[] = ["visit", "assessment", "drive", "shop", "other"];
type View = "hours" | "mileage" | "pay";

export function TimesheetsPage() {
  const session = useSession();
  const queryClient = useQueryClient();
  const tz = session.company.timezone;
  const isOffice = hasRole(session, "admin", "office") && can(session, "timesheets");
  // Crew leads see their crew's time (the database limits the rows) and approve it with the area.
  const isLead = session.role === "crew_lead";
  const canApprove = isOffice || (isLead && can(session, "timesheets"));
  // Nobody but an owner approves their own time (the database holds to it): it's what they're paid for.
  const approvable = (userId: string) => canApprove && (userId !== session.userId || session.role === "owner");
  // Where people clocked in and out: the office's to see, and a crew lead's for their crew (the
  // database decides which, and never shows someone their own).
  const seesPlaces = isOffice || isLead;
  // Breaks the company doesn't pay for (Settings → Company) are left out of paid hours.
  const pay = breakPay(session.company.settings);
  // Pay (each person's pay for a period, and marking it paid) is for the office with job costs.
  const seesPay = hasRole(session, "admin", "office") && can(session, "job_costs");
  // The tab, the week and the person opened are in the address, so a link (Pay's "Open their week") lands on them.
  const [params, setParams] = useSearchParams();
  const thisMonday = mondayOf(todayIn(tz));
  const askedWeek = params.get("week");
  const week = askedWeek && ISO_DAY.test(askedWeek) ? mondayOf(askedWeek) : thisMonday;
  const askedView = params.get("tab");
  const view: View = askedView === "mileage" || (askedView === "pay" && seesPay) ? askedView : "hours";
  const update = (next: Record<string, string | null>) =>
    setParams((current) => {
      const out = new URLSearchParams(current);
      for (const [k, v] of Object.entries(next)) {
        if (v == null) out.delete(k);
        else out.set(k, v);
      }
      return out;
    }, { replace: true });
  const setWeek = (monday: string) => update({ week: monday === thisMonday ? null : monday });
  const setView = (v: View) => update({ tab: v === "hours" ? null : v });
  const [editing, setEditing] = useState<{ entry: Entry | null; person?: string } | null>(null);
  // The entry whose history is open (one that's deleted has only its record), and the one being deleted.
  const [history, setHistory] = useState<{ id: string; what: string } | null>(null);
  const [deleting, setDeleting] = useState<Entry | null>(null);
  // The person whose approved days are unfolded.
  const [unfolded, setUnfolded] = useState<string | null>(null);
  const personHead = useRef<HTMLDivElement>(null);
  const days = Array.from({ length: 7 }, (_, i) => addDaysIso(week, i));

  const weekKey = ["time", session.company.id, week];
  const data = useQuery({
    queryKey: weekKey,
    queryFn: () => loadWeek({ companyId: session.company.id, week, timeZone: tz, seesPlaces }),
  });
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ["time", session.company.id] });
    queryClient.invalidateQueries({ queryKey: ["running-timer"] });
    queryClient.invalidateQueries({ queryKey: ["job"] });
    queryClient.invalidateQueries({ queryKey: ["time-history"] });
    queryClient.invalidateQueries({ queryKey: ["pay", session.company.id] });
  };
  const approve = useMutation({
    meta: { success: (n: number) => t.plural(n, { one: "Approved {count} entry", other: "Approved {count} entries" }) },
    mutationFn: async (userIds: string[]) => {
      let count = 0;
      for (const userId of userIds) {
        const rate = data.data?.team.find((m) => m.user_id === userId)?.labor_rate ?? null;
        const ids = data.data!.rows.filter((r) => r.user_id === userId && r.ended_at && !r.approved_at).map((r) => r.id);
        if (!ids.length) continue;
        unwrap(await supabase().from("time_entries").update({ approved_at: new Date().toISOString(), approved_by: session.userId, labor_rate: rate }).in("id", ids));
        count += ids.length;
      }
      return count;
    },
    onSuccess: refresh,
  });
  const unapprove = useMutation({
    meta: { success: t("Approval removed") },
    mutationFn: async (id: string) => unwrap(await supabase().from("time_entries").update({ approved_at: null, approved_by: null }).eq("id", id)),
    onSuccess: refresh,
  });
  const remove = useMutation({
    meta: { inline: true },
    mutationFn: async (id: string) => unwrap(await supabase().from("time_entries").delete().eq("id", id)),
    onSuccess: refresh,
  });
  // Gone from the week at once with Undo on the toast; deleted for real once the toast leaves.
  const removeLater = (entry: Entry) =>
    undoable({
      title: t("Time entry deleted"),
      hide: () => {
        void queryClient.cancelQueries({ queryKey: weekKey });
        queryClient.setQueryData<WeekData>(weekKey, (d) => d && { ...d, rows: d.rows.filter((r) => r.id !== entry.id) });
      },
      restore: () => queryClient.setQueryData<WeekData>(weekKey, (d) => (d && !d.rows.some((r) => r.id === entry.id) ? { ...d, rows: [...d.rows, entry].sort((a, b) => a.started_at.localeCompare(b.started_at)) } : d)),
      commit: () => remove.mutateAsync(entry.id),
    });

  const team = data.data?.team ?? [];
  const member = (id: string) => team.find((m) => m.user_id === id);
  const name = (id: string) => memberName(member(id), t("Team member"));
  const face = (id: string, className?: string) => (
    <span className={cx("avatar", styles.face, className)} style={{ background: member(id)?.profile?.color ?? "var(--avatar)" }} aria-hidden="true">
      <Face name={name(id)} photo={member(id)?.profile?.avatar_url} />
    </span>
  );
  const rows = data.data?.rows ?? [];
  // What's on record as edited this week, by entry, and the entries deleted from it.
  const edits = sortEdits(data.data?.changes ?? []);
  const people = [...new Set([...rows.map((r) => r.user_id), ...edits.deleted.map((c) => c.user_id)])].sort((a, b) => name(a).localeCompare(name(b)));
  const dayOf = (iso: string) => localDate(new Date(iso), tz);
  const fmtTime = (iso: string) => formatTime(iso, tz, { hour: "numeric" });
  const dayLabel = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString(dateLocale(), { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
  const monthDay = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString(dateLocale(), { month: "short", day: "numeric", timeZone: "UTC" });
  const weekday = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString(dateLocale(), { weekday: "short", timeZone: "UTC" });
  /** Which entry a history is of: "Mon, Nov 9 · 8:00 AM – 12:00 PM · Ray Crew". */
  const whatOf = (userId: string, start: string, end: string | null) => `${dayLabel(dayOf(start))} · ${spanLabel(start, end, tz)} · ${name(userId)}`;
  const pendingAll = rows.filter((r) => r.ended_at && !r.approved_at && approvable(r.user_id)).length;
  const paidHours = (r: Entry) => (isUnpaidBreak(r, pay) ? 0 : hours(r.started_at, r.ended_at));
  const placeOf = (id: string) => data.data?.places[id];
  const placeCell = (place: StoredPlace | null | undefined, entry: EntryPlaces | undefined) =>
    place ? `${describePlace(place, entry?.site ?? null).text}${place.lat != null ? ` (${place.lat}, ${place.lng})` : ""}` : "";
  const whatOfEntry = (r: Entry) => (r.visit?.title ? visitTitleText(r.visit.title) : (r.job?.title ?? t(CATEGORY_LABELS[r.category])));

  // A file for payroll: its dates, times and numbers are written the English way whatever language the screen is in.
  const exportCsv = () =>
    downloadCsv(
      `timesheets-${week}.csv`,
      inEnglish(() => toCsv(
        rows.map((r) => ({
          person: name(r.user_id), date: dayOf(r.started_at), start: fmtTime(r.started_at), end: r.ended_at ? fmtTime(r.ended_at) : "",
          hours: r.ended_at ? hours(r.started_at, r.ended_at).toFixed(2) : "", paid_hours: r.ended_at ? paidHours(r).toFixed(2) : "", category: CATEGORY_LABELS[r.category], work: r.visit?.title ?? r.job?.title ?? "", approved: r.approved_at ? "yes" : "no",
          clock_in: placeCell(placeOf(r.id)?.in_place, placeOf(r.id)), clock_out: placeCell(placeOf(r.id)?.out_place, placeOf(r.id)),
          by_phone: atPropertyNote(r) ?? "",
        })),
        [
          { key: "person", label: t("Person") }, { key: "date", label: t("Date") }, { key: "start", label: t("Start") }, { key: "end", label: t("End") }, { key: "hours", label: t("Hours") }, { key: "paid_hours", label: t("Paid hours") }, { key: "category", label: t("Type") }, { key: "work", label: t("Visit or job") }, { key: "approved", label: t("Approved") }, { key: "by_phone", label: t("At the property") },
          ...(seesPlaces ? [{ key: "clock_in" as const, label: t("Clock-in location") }, { key: "clock_out" as const, label: t("Clock-out location") }] : []),
        ],
      )),
    );

  // Hours, everyone's trips (Mileage), and pay for the office with job costs.
  const tabs = (
    <div className="underline-tabs" role="tablist" aria-label={t("Timesheets")}>
      <button type="button" role="tab" aria-selected={view === "hours"} onClick={() => setView("hours")}>{t("Hours")}</button>
      <button type="button" role="tab" aria-selected={view === "mileage"} onClick={() => setView("mileage")}>{t("Mileage")}</button>
      {seesPay && <button type="button" role="tab" aria-selected={view === "pay"} onClick={() => setView("pay")}>{t("Pay")}</button>}
    </div>
  );
  const isThisWeek = week === thisMonday;
  const weekNav = (
    <div className={styles.week} role="group" aria-label={t("Week")}>
      <span className={styles.weekButtons}>
        <button type="button" className={styles.prev} aria-label={t("Previous week")} onClick={() => setWeek(addDaysIso(week, -7))}><Icon name="chevronLeft" size={16} /></button>
        <button type="button" className={cx(styles.thisWeek, isThisWeek && "hide-mobile")} onClick={() => setWeek(thisMonday)}>{t("This week")}</button>
        <button type="button" className={styles.next} aria-label={t("Next week")} onClick={() => setWeek(addDaysIso(week, 7))}><Icon name="chevronRight" size={16} /></button>
      </span>
      <h2 className={styles.range} aria-live="polite">
        <span className="hide-mobile">{dayLabel(week)} – {dayLabel(addDaysIso(week, 6))}</span>
        {/* A phone has room for "Nov 17 – 23" between the arrows (Mobile-Business, Timesheets). */}
        <span className={styles.rangeShort}>{shortRange(week)}</span>
      </h2>
    </div>
  );
  const header = (actions: ReactNode) => (
    <>
      <PageHeader title={t("Timesheets")} actions={actions} />
      {tabs}
    </>
  );
  if (view === "mileage") return <Mileage week={week} weekNav={weekNav} team={team} header={header} />;
  if (view === "pay") return <PayPeriods header={header} team={team} onOpenWeek={(userId, monday) => update({ tab: null, week: monday === thisMonday ? null : monday, person: userId })} />;

  // The grid: each day's bars share one window, the working day widened for anyone's time outside it.
  const now = Date.now();
  const dayStarts = days.map((d) => zonedTimeToUtc(d, "00:00", tz).getTime());
  const dayIndex = (r: Entry) => days.indexOf(dayOf(r.started_at));
  const bars = dayWindow(rows.map((r) => entryHours(r, dayStarts[Math.max(0, dayIndex(r))]!, now)));
  const weeks = new Map<string, PersonWeek>(people.map((id) => [id, personWeek(rows.filter((r) => r.user_id === id), dayIndex, paidHours, (r) => hours(r.started_at, r.ended_at))]));
  const roleOf = (id: string) => {
    const m = member(id);
    if (!m || m.sub) return null;
    return m.role && m.role in ROLE_LABELS ? t(ROLE_LABELS[m.role as Role]) : null;
  };
  const gridPeople: GridPerson[] = people.map((id) => {
    const mine = rows.filter((r) => r.user_id === id);
    return {
      userId: id,
      name: name(id),
      role: roleOf(id),
      face: face(id),
      week: weeks.get(id)!,
      segments: days.map((d, i) => daySegments(mine.filter((r) => dayOf(r.started_at) === d), dayStarts[i]!, bars, now)),
    };
  });
  const askedPerson = params.get("person");
  const selected = askedPerson && people.includes(askedPerson) ? askedPerson : firstToOpen(people, weeks);
  const select = (userId: string) => {
    update({ person: userId });
    // Brought into view when it opens below the window (a long team).
    requestAnimationFrame(() => {
      const head = personHead.current;
      if (head && head.getBoundingClientRect().top > window.innerHeight - 160) head.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  };
  const today = todayIn(tz);
  const totals = [...weeks.values()];
  const paidTime = totals.reduce((s, w) => s + w.total, 0);
  const approvedTime = totals.reduce((s, w) => s + w.approved, 0);
  const overForty = totals.filter((w) => w.total > OVERTIME_AFTER_HOURS).length;
  const waiting = rows.filter((r) => r.ended_at && !r.approved_at).length;
  const present = new Set(rows.map((r) => r.category));
  const running = rows.filter((r) => !r.ended_at).sort((a, b) => a.started_at.localeCompare(b.started_at));
  const clocks = keepsTime(session);

  return (
    <>
      <PageHeader
        title={t("Timesheets")}
        actions={
          <>
            {isOffice && <Menu title={t("Timesheets")} items={[{ label: t("Download as spreadsheet"), icon: "download", onSelect: exportCsv, disabled: !rows.length }]} />}
            <Button icon="plus" onClick={() => setEditing({ entry: null })}>{t("Add time")}</Button>
            {canApprove && pendingAll > 0 && <Button variant="primary" icon="check" loading={approve.isPending && (approve.variables?.length ?? 0) > 1} onClick={() => approve.mutate(people.filter(approvable))}>{t("Approve all ({count})", { count: pendingAll })}</Button>}
          </>
        }
      />
      {tabs}
      <div className={cx(styles.page, "m-grouped")}>
        {/* Who's on the clock right now (the office and crew leads see their people), and your own clock. */}
        {isThisWeek && (clocks || (seesPlaces && running.length > 0)) && (
          <div className={styles.now} data-mine-only={!seesPlaces || undefined}>
            {seesPlaces && data.data && (
              <>
                <span className={styles.nowLabel} data-none={!running.length || undefined}>
                  {running.length ? t.plural(running.length, { one: "{count} on the clock", other: "{count} on the clock" }) : t("Nobody's on the clock")}
                </span>
                {running.length > 0 && (
                  <div className={styles.onClock}>
                    {running.slice(0, 3).map((r) => (
                      <button key={r.id} type="button" className={styles.onPerson} onClick={() => select(r.user_id)}>
                        {face(r.user_id)}
                        <span className={styles.onText}>
                          <b>{name(r.user_id).split(" ")[0]} <span>{t("since {time}", { time: formatTime(r.started_at, tz) })}</span></b>
                          <small>{whatOfEntry(r)}</small>
                        </span>
                      </button>
                    ))}
                    {running.length > 3 && <span className={styles.onMore}>{t("+ {count} more", { count: running.length - 3 })}</span>}
                  </div>
                )}
              </>
            )}
            {clocks && <div className={styles.mine}><ClockCard /></div>}
          </div>
        )}

        <div className={styles.weekRow}>
          {weekNav}
          {data.data && people.length > 0 && (
            <WeekFigures
              figures={[
                { value: `${paidTime.toFixed(1)} h`, label: t("paid time") },
                { value: `${approvedTime.toFixed(1)} h`, label: t("approved") },
                canApprove ? { value: String(pendingAll), label: t("entries to approve") } : { value: String(waiting), label: t("waiting for approval") },
                { value: String(overForty), label: t("over 40 hours"), tone: overForty ? "warning" : undefined },
              ]}
            />
          )}
        </div>

        {data.isPending && <Loading><div className={styles.page}>{[0, 1].map((i) => <SectionSkeleton key={i} rows={3} />)}</div></Loading>}
        {data.error && <ErrorState error={data.error} onRetry={() => data.refetch()} />}
        {data.data && people.length === 0 && <div className={styles.empty}><EmptyState icon="clock" title={t("No time recorded this week")} action={<Button icon="plus" onClick={() => setEditing({ entry: null })}>{t("Add time")}</Button>} /></div>}

        {data.data && people.length > 0 && (
          <section className={styles.gridSection} aria-label={t("Hours each day")}>
            <WeekGrid
              caption={t("Hours each day, {range}", { range: `${dayLabel(week)} – ${dayLabel(addDaysIso(week, 6))}` })}
              days={days.map((d) => ({ date: d, name: weekday(d), number: String(Number(d.slice(8))), today: d === today, label: dayLabel(d) }))}
              people={gridPeople}
              selected={selected}
              onSelect={select}
            />
            <GridKey
              categories={CATEGORY_ORDER.filter((c) => present.has(c)).map((c) => ({ key: c, label: t(CATEGORY_LABELS[c]) }))}
              breaks={present.has("break")}
              unpaidBreaks={pay === "unpaid"}
              window={t("Each day from {from} to {to}", { from: clockText(bars.from), to: clockText(bars.to) })}
              flagged={rows.some((r) => r.auto_stopped_at && !r.approved_at)}
            />
          </section>
        )}

        {selected && (() => {
          const userId = selected;
          const mine = rows.filter((r) => r.user_id === userId);
          const w = weeks.get(userId)!;
          const rate = member(userId)?.labor_rate;
          const gone = edits.deleted.filter((c) => c.user_id === userId);
          const groups = days
            .map((d, index) => ({ date: d, index, name: weekday(d), entries: mine.filter((r) => dayOf(r.started_at) === d), gone: gone.filter((c) => dayOf(c.old_started_at!) === d) }))
            .map((g) => ({ ...g, deleted: g.gone.length }))
            .filter((g) => g.entries.length || g.deleted);
          const folded = foldedDays(groups);
          const open = unfolded === userId;
          const foldedHours = folded.reduce((s, g) => s + g.entries.reduce((h, r) => h + paidHours(r), 0), 0);
          const foldedCount = folded.reduce((s, g) => s + g.entries.length, 0);
          const canAddFor = isOffice || isLead || userId === session.userId;
          return (
            <section className={styles.person} aria-labelledby={`ts-${userId}`}>
              <div className={styles.head} ref={personHead}>
                {face(userId, styles.faceLarge)}
                <div className={styles.headText}>
                  <h2 className={styles.name} id={`ts-${userId}`}>{name(userId)}</h2>
                  <div className={styles.meta}>
                    <span className={styles.hours}><b>{w.total.toFixed(2)} h</b>{isOffice && rate ? ` · ${formatMoney(w.total * Number(rate))}` : null}</span>
                    {w.unpaid > 0 && <span>{t("+ {hours} h unpaid breaks", { hours: w.unpaid.toFixed(2) })}</span>}
                    {w.total > 40 && <span className={styles.chip} data-tone="amber">{t("{hours} h over 40", { hours: (w.total - 40).toFixed(2) })}</span>}
                  </div>
                </div>
                <span className={styles.headActions}>
                  {canAddFor && <Button size="sm" icon="plus" onClick={() => setEditing({ entry: null, person: userId })}>{t("Add time")}</Button>}
                  {approvable(userId) && w.pending > 0 && <Button size="sm" variant="primary" className={styles.approve} icon="check" loading={approve.isPending && approve.variables?.length === 1 && approve.variables[0] === userId} onClick={() => approve.mutate([userId])}>{t("Approve {count}", { count: w.pending })}</Button>}
                </span>
              </div>
              <EntryRows>
                {folded.length > 0 && (
                  <button type="button" className={styles.fold} aria-expanded={open} onClick={() => setUnfolded(open ? null : userId)}>
                    <Icon name={open ? "chevronDown" : "chevronRight"} size={16} />
                    {t("{days}: {entries}, {hours} h, all approved", {
                      days: daysLabel(folded.map((g) => ({ index: g.index, name: g.name }))),
                      entries: t.plural(foldedCount, { one: "{count} entry", other: "{count} entries" }),
                      hours: foldedHours.toFixed(2),
                    })}
                  </button>
                )}
                {groups.filter((g) => open || !folded.includes(g)).map((g) => (
                  <div key={g.date} className={styles.dayGroup}>
                    <div className={styles.dayHead}>
                      <span>{g.name} <span>{monthDay(g.date)}</span></span>
                      <b>{(w.days[g.index] ?? 0).toFixed(2)} h</b>
                    </div>
                    {g.entries.map((r) => {
                      const canEdit = isOffice || (!r.approved_at && (r.user_id === session.userId || isLead));
                      const lastEdit = edits.byEntry.get(r.id)?.at(-1);
                      const openHistory = () => setHistory({ id: r.id, what: whatOf(r.user_id, r.started_at, r.ended_at) });
                      const unpaidBreak = isUnpaidBreak(r, pay);
                      const length = hours(r.started_at, r.ended_at).toFixed(2);
                      const what = whatOfEntry(r);
                      return (
                        <div key={r.id} className={styles.entry}>
                          <span className={styles.time}>{formatTime(r.started_at, tz)} – {r.ended_at ? formatTime(r.ended_at, tz) : t("now")}</span>
                          <span className={styles.what}>
                            <span className={styles.whatTitle}>
                              <i className={styles.swatch} data-rest={r.category === "break" || undefined} style={{ background: r.category === "break" ? undefined : categoryColor(r.category) }} aria-hidden="true" />
                              <span>{what}</span>
                            </span>
                            {(r.notes || placeOf(r.id) || atPropertyNote(r) || unpaidBreak) && (
                              <span className={styles.sub}>
                                {r.notes && <span>{r.notes}</span>}
                                {placeOf(r.id) && <ClockPlaces places={placeOf(r.id)!} userId={r.user_id} name={name} />}
                                {atPropertyNote(r) && (
                                  <span className={styles.place} title={t("The phone did this by itself as they got to or left a visit's property, not a tap (Settings → Workday and time clock).")}>
                                    <Icon name="clock" size={12} />
                                    {atPropertyNote(r)}
                                  </span>
                                )}
                                {unpaidBreak && <span>{pay === "unpaid" ? t("Breaks aren't paid time") : t("Breaks over {minutes} minutes aren't paid time", { minutes: SHORT_BREAK_MINUTES })}</span>}
                              </span>
                            )}
                            {lastEdit && (
                              <button type="button" className={styles.edited} onClick={openHistory}>
                                {editNote(lastEdit, session.userId, name)} · {dayLabel(dayOf(lastEdit.changed_at))} · {t("History")}
                              </button>
                            )}
                          </span>
                          {unpaidBreak ? (
                            <span className={styles.entryHours} data-unpaid=""><span aria-hidden="true">{length}</span><span className="sr-only">{t("{hours} h unpaid", { hours: length })}</span></span>
                          ) : (
                            <span className={styles.entryHours}>{length}<span className="sr-only"> h</span></span>
                          )}
                          <span className={styles.status}>
                            {r.auto_stopped_at && !r.approved_at ? (
                              <span className={styles.chip} data-tone="danger" title={t("The clock was left running, so Crewtavo stopped it. Check the end time.")}>{t("Check end time")}</span>
                            ) : r.approved_at ? (
                              <span className={styles.chip} data-tone="good">{t("Approved")}</span>
                            ) : r.ended_at ? (
                              <span className={styles.chip}>{t("Pending")}</span>
                            ) : (
                              <span className={styles.chip} data-tone="info" data-dot="">{t("Running")}</span>
                            )}
                          </span>
                          <span className={styles.more}>
                            <Menu
                              triggerClassName="btn btn-sm btn-ghost btn-icon"
                              title={`${weekday(dayOf(r.started_at))} · ${what}`}
                              items={[
                                { label: t("Edit"), icon: "edit", hidden: !canEdit || !r.ended_at, onSelect: () => setEditing({ entry: r }) },
                                { label: t("History"), icon: "clock", onSelect: openHistory },
                                { label: t("Remove approval"), icon: "undo", hidden: !canEdit || !approvable(r.user_id) || !r.approved_at, onSelect: () => unapprove.mutate(r.id) },
                                { separator: true, hidden: !canEdit },
                                // Their own goes at once, with Undo. Someone else's asks why first, and they're told.
                                { label: t("Delete"), icon: "trash", danger: true, hidden: !canEdit, onSelect: () => (r.user_id === session.userId ? removeLater(r) : setDeleting(r)) },
                              ]}
                            />
                          </span>
                        </div>
                      );
                    })}
                    {g.gone.map((c) => <DeletedRow key={c.entry_id} change={c} what={whatOf(c.user_id, c.old_started_at!, c.old_ended_at)} note={`${editNote(c, session.userId, name)} · ${dayLabel(dayOf(c.changed_at))}`} onHistory={setHistory} />)}
                  </div>
                ))}
              </EntryRows>
            </section>
          );
        })()}
      </div>

      {editing && <TimeEntryDialog entry={editing.entry} person={editing.person} team={team} defaultDate={isThisWeek ? todayIn(tz) : week} onClose={() => setEditing(null)} onSaved={refresh} />}
      {history && <TimeHistoryDialog entryId={history.id} what={history.what} name={name} onClose={() => setHistory(null)} />}
      {deleting && <DeleteTimeDialog entry={deleting} person={name(deleting.user_id)} onClose={() => setDeleting(null)} onDeleted={refresh} />}
    </>
  );
}

/** A person's entries for the week, sliding into place as they're added, deleted or put back. */
function EntryRows({ children }: { children: ReactNode }) {
  const ref = useListAnimation<HTMLDivElement>();
  return <div ref={ref} className={styles.entries}>{children}</div>;
}

/** Time that was deleted: still listed under the person, struck through, with who deleted it and why. It counts for no hours. */
function DeletedRow({ change, what, note, onHistory }: { change: TimeChange; what: string; note: string; onHistory: (entry: { id: string; what: string }) => void }) {
  const tz = useSession().company.timezone;
  return (
    <div className={cx(styles.entry, styles.gone)}>
      <s className={styles.time}>{spanLabel(change.old_started_at!, change.old_ended_at, tz)}</s>
      <span className={styles.what}>
        <span className={styles.sub}>{note}{change.reason ? ` · ${t("Why: {reason}", { reason: change.reason })}` : ""}</span>
      </span>
      <span className={styles.entryHours} />
      <span className={styles.status}><span className={styles.chip}>{t("Deleted")}</span></span>
      <span className={styles.more}>
        <Button size="sm" variant="ghost" icon="clock" aria-label={t("History")} title={t("History")} onClick={() => onHistory({ id: change.entry_id, what })} />
      </span>
    </div>
  );
}

/** Where the clock started and stopped, for the office and crew leads. Each place opens on a map. */
function ClockPlaces({ places, userId, name }: { places: EntryPlaces; userId: string; name: (id: string) => string }) {
  const ends = [["In", places.in_place], ["Out", places.out_place]] as const;
  return (
    <>
      {ends.map(([label, place]) => {
        if (!place) return null;
        const d = describePlace(place, places.site);
        // A crew lead clocking in the crew sends where their own phone is.
        const text = `${label}: ${d.text}${place.by && place.by !== userId ? ` (${name(place.by)}'s phone)` : ""}`;
        return (
          <span key={label} className={styles.place} data-tone={d.tone === "warning" ? "warning" : undefined}>
            <Icon name="pin" size={12} />
            {d.mapUrl ? <a href={d.mapUrl} target="_blank" rel="noreferrer" title={d.title}>{text}</a> : text}
          </span>
        );
      })}
    </>
  );
}

function TimeEntryDialog({ entry, person, team, defaultDate, onClose, onSaved }: { entry: Entry | null; person?: string; team: TeamMember[]; defaultDate: string; onClose: () => void; onSaved: () => void }) {
  const session = useSession();
  const tz = session.company.timezone;
  const isOffice = hasRole(session, "admin", "office", "crew_lead");
  const crew = useCrewmates(session.role === "crew_lead");
  const people = team.filter((m) => m.active && (session.role !== "crew_lead" || crew.has(m.user_id)));
  // Opened from someone's week: their time, when it's time this person may add for them.
  const [userId, setUserId] = useState(entry?.user_id ?? (isOffice && person ? person : session.userId));
  const [date, setDate] = useState(entry ? localDate(new Date(entry.started_at), tz) : defaultDate);
  const [start, setStart] = useState(entry ? localTime(new Date(entry.started_at), tz) : "08:00");
  const [end, setEnd] = useState(entry?.ended_at ? localTime(new Date(entry.ended_at), tz) : "16:30");
  const [category, setCategory] = useState<TimerCategory>(entry?.category ?? "other");
  const [notes, setNotes] = useState(entry?.notes ?? "");
  // Why an entry is being changed: kept with the record of the change, where whoever's time it is reads it.
  const [reason, setReason] = useState("");
  const theirs = entry && entry.user_id !== session.userId ? team.find((m) => m.user_id === entry.user_id) : null;
  // Null while the date or a time is cleared (past midnight means the next day).
  const span = entrySpan(date, start, end, tz);
  const length = span ? (span.endAt.getTime() - span.startAt.getTime()) / 3_600_000 : 0;
  const future = Boolean(span && span.startAt.getTime() > Date.now());
  const save = useMutation({
    meta: { inline: true, success: entry ? t("Time entry saved") : t("Time added") },
    mutationFn: async () => {
      if (!span) throw new Error(t("Enter the date and the start and end times."));
      const { startAt, endAt } = span;
      // The same checks AI assistants' time tools make (packages/core/src/pay.ts).
      const problem = timeEntryProblem({ startAt, endAt });
      if (problem) throw new Error(problem);
      // A fixed entry is no longer a guess. change_reason goes to the record of the change, never onto
      // the entry; sent even when empty, so the record knows this was an edit and not a tap on the clock.
      const row = { started_at: startAt.toISOString(), ended_at: endAt.toISOString(), category, notes: notes.trim() || null, ...(entry ? { auto_stopped_at: null, change_reason: reason.trim() } : {}) };
      if (entry) unwrap(await supabase().from("time_entries").update(row).eq("id", entry.id));
      else unwrap(await supabase().from("time_entries").insert({ ...row, company_id: session.company.id, user_id: userId }));
    },
    onSuccess: () => {
      onSaved();
      onClose();
    },
  });
  return (
    <Dialog open onClose={onClose} title={entry ? t("Edit time") : t("Add time")}>
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
        {isOffice && !entry && (
          <Field label={t("Person")}>
            <Select className="select" value={userId} onChange={(e) => setUserId(e.target.value)}>
              {people.map((m) => <option key={m.user_id} value={m.user_id}>{m.profile?.full_name || t("Team member")}</option>)}
            </Select>
          </Field>
        )}
        <Field label={t("Date")}><input className="input" type="date" value={date} max={todayIn(tz)} onChange={(e) => setDate(e.target.value)} required /></Field>
        <div className="form-grid">
          <Field label={t("Start")} error={future ? t("Pick a start time that has passed.") : null}><input className="input" type="time" value={start} onChange={(e) => setStart(e.target.value)} required /></Field>
          <Field label={t("End")} hint={length > 0 ? (end <= start ? t("{hours} hours (ends the next day)", { hours: length.toFixed(2) }) : t("{hours} hours", { hours: length.toFixed(2) })) : undefined}><input className="input" type="time" value={end} onChange={(e) => setEnd(e.target.value)} required /></Field>
        </div>
        <Field label={t("Type")}>
          <Select className="select" value={category} onChange={(e) => setCategory(e.target.value as TimerCategory)}>
            {(Object.keys(CATEGORY_LABELS) as TimerCategory[]).map((c) => <option key={c} value={c}>{t(CATEGORY_LABELS[c])}</option>)}
          </Select>
        </Field>
        <Field label={t("Note")} optional><input className="input" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={300} placeholder={t("Forgot to clock in at the Shah job")} /></Field>
        {entry && (
          <Field
            label={t("Why it's changing")}
            optional
            hint={entry.user_id !== session.userId ? t("{name} is told about the change and sees this. The entry's history keeps what it said before.", { name: memberName(theirs ?? undefined, t("Team member")) }) : t("Kept in the entry's history with what it said before.")}
          >
            <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
          </Field>
        )}
        {length > 12 && <div className="callout callout-warning"><Icon name="alert" size={16} /><div className="grow">{t("That's a {hours}-hour entry. Double-check the times.", { hours: length.toFixed(1) })}</div></div>}
        <FormError error={save.error} />
        <div className="form-actions">
          <FormChecks />
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" variant="primary" loading={save.isPending}>{entry ? t("Save") : t("Add time")}</Button>
        </div>
      </form>
    </Dialog>
  );
}
