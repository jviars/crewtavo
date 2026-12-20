/**
 * Other calendars on the schedule, managed from each calendar app's page and Settings: add one by
 * its ICS link or from a file, pick calendars from a connected Google account, assign a calendar
 * to a crew, and (Google) put visits on a Google calendar.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from "react";
import { Button, cx, Spinner } from "@/components/ui/Button";
import { confirm } from "@/components/ui/Confirm";
import { Dialog } from "@/components/ui/Dialog";
import { Field, FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { Menu, type MenuEntry } from "@/components/ui/Menu";
import { Section } from "@/components/ui/Section";
import { EmptyState, ErrorState } from "@/components/ui/States";
import { api, supabase, unwrap } from "@/lib/api";
import { errorMessage } from "@/lib/errors";
import { timeAgo } from "@/lib/format";
import { useSession } from "@/lib/session";
import { toast } from "@/lib/toast";
import { CALENDAR_FILE_TYPES, pickCalendar, readCalendarFiles } from "./calendarFiles";
import { dotted, Fold, kit, Row, RowsSkeleton, Step, Steps, SwitchLine } from "./PanelKit";
import { Select } from "@/components/ui/Select";
import { msg, t, T } from "@/lib/i18n";
import { translateError } from "@crewtavo/core/i18n/patterns";

export interface CalendarSource {
  id: string;
  kind: "ics" | "google" | "file";
  app: string;
  name: string;
  color: string | null;
  crew_id: string | null;
  /** Whose own calendar it is, if it's one person's: it sits on their row in the schedule's People view. */
  user_id: string | null;
  show_details: boolean;
  blocks_time: boolean;
  enabled: boolean;
  host: string | null;
  event_count: number;
  last_synced_at: string | null;
  last_error: string | null;
  /** Sent by another business from your invite (Settings → Calendars → Shared with other businesses): busy times only. */
  from_business?: boolean;
}

interface GoogleState {
  connected: boolean;
  status: string;
  account_label: string | null;
  last_sync_at: string | null;
  last_error: string | null;
  visits_calendar: { name: string } | null;
}

const COLORS = ["#2563eb", "#7c3aed", "#db2777", "#dc2626", "#ea580c", "#ca8a04", "#16a34a", "#0891b2", "#64748b"];
const COLOR_NAMES: Record<string, string> = { "#2563eb": msg("Blue"), "#7c3aed": msg("Violet"), "#db2777": msg("Pink"), "#dc2626": msg("Red"), "#ea580c": msg("Orange"), "#ca8a04": msg("Yellow"), "#16a34a": msg("Green"), "#0891b2": msg("Teal"), "#64748b": msg("Slate") };
const eventsWord = (n: number, shown: string = String(n)) => t.plural(n, { one: "{count} event", other: "{count} events" }, { count: shown, context: "calendar" });

/** "Add {a Zoho calendar}": the noun each calendar app is added as (catalog.ts's CALENDAR_NOUNS, said in the language). */
const KNOWN_NOUNS = ["google_calendar", "zoho_calendar", "outlook_calendar", "apple_calendar", "ics_calendar"];
function calendarNoun(app: string, appName: string): string {
  switch (app) {
    case "google_calendar": return t("a Google calendar");
    case "zoho_calendar": return t("a Zoho calendar");
    case "outlook_calendar": return t("an Outlook calendar");
    case "apple_calendar": return t("an iCloud calendar");
    case "ics_calendar": return t("a calendar");
    default: return t("a {name} calendar", { name: appName });
  }
}
const READ_AGAIN = msg("Read again every 15 minutes. Changes made here only affect Crewtavo.");

export function useCalendars(enabled = true) {
  const session = useSession();
  return useQuery({ queryKey: ["calendars", session.company.id], enabled, queryFn: () => api.get<{ calendars: CalendarSource[]; google: GoogleState }>("/calendars") });
}

export function useCrews() {
  const session = useSession();
  return useQuery({
    queryKey: ["crews", session.company.id, "calendar-picker"],
    staleTime: 5 * 60_000,
    queryFn: async () => unwrap(await supabase().from("crews").select("id, name").eq("company_id", session.company.id).eq("active", true).order("name")),
  });
}

/** The team, for whose own calendar one is (GET /api/team, former members too). */
function useTeam() {
  const session = useSession();
  return useQuery({
    queryKey: ["team", session.company.id],
    staleTime: 5 * 60_000,
    queryFn: () => api.get<Array<{ user_id: string; active: boolean; profile: { full_name: string | null } | null }>>("/team"),
  });
}

/** After any change: the calendars, the Apps grid's badges and the schedule. */
function useRefreshCalendars() {
  const queryClient = useQueryClient();
  return () => {
    for (const key of ["calendars", "apps", "google-calendars", "schedule"]) queryClient.invalidateQueries({ queryKey: [key] });
  };
}

/** Taking a calendar off the schedule, asked first. */
function useRemoveCalendar(source: CalendarSource, onDone?: () => void) {
  const refresh = useRefreshCalendars();
  const remove = useMutation({
    meta: { success: t("{name} removed", { name: source.name }) },
    mutationFn: () => api.delete(`/calendars/${source.id}`),
    onSuccess: () => {
      refresh();
      onDone?.();
    },
  });
  const ask = async () => {
    const body = source.kind === "file" ? t("Its events come off the schedule. Upload the file again to bring them back.") : t("Its events come off the schedule. The calendar itself isn't changed.");
    if (await confirm({ title: t("Remove {name}?", { name: source.name }), body, confirmLabel: t("Remove"), danger: true })) remove.mutate();
  };
  return { remove, ask };
}

// ---------------------------------------------------------------------------------------------
// One calendar
// ---------------------------------------------------------------------------------------------

/** A calendar's color, as a small swatch beside its name. */
function Swatch({ color }: { color: string | null }) {
  return <span className="cal-swatch" style={{ "--c": color ?? "var(--text-4)" } as CSSProperties} aria-hidden="true" />;
}

/** Calendars as hairline rows. */
export function CalendarList({ sources }: { sources: CalendarSource[] }) {
  return <div className={kit.rows}>{sources.map((s) => <CalendarRow key={s.id} source={s} />)}</div>;
}

/**
 * One calendar on a hairline row: its color and name, whose it is and how much is in it, and what
 * can be done with it: Refresh now (Upload again, for a file) beside it, the rest in its menu.
 * `lead` goes before the color (Google's on-the-schedule switch).
 */
export function CalendarRow({ source, lead }: { source: CalendarSource; lead?: ReactNode }) {
  const crews = useCrews();
  const team = useTeam();
  const refresh = useRefreshCalendars();
  const [editing, setEditing] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const { remove, ask: askRemove } = useRemoveCalendar(source);
  const file = source.kind === "file";
  const sync = useMutation({
    meta: { success: (s: CalendarSource) => t("{name} is up to date", { name: s.name }) },
    mutationFn: () => api.post<CalendarSource>(`/calendars/${source.id}/refresh`),
    onSettled: refresh,
  });
  // A file calendar changes when its file is uploaded again (a .zip's calendar of the same name).
  const reupload = useMutation({
    meta: { inline: true, success: (s: CalendarSource) => t("{name} updated · {events}", { name: s.name, events: eventsWord(s.event_count) }) },
    mutationFn: async (chosen: File) => {
      const picked = pickCalendar(await readCalendarFiles(chosen), source.name);
      return api.post<CalendarSource>(`/calendars/${source.id}/file`, { text: picked.text });
    },
    onSettled: refresh,
  });
  const crew = crews.data?.find((c) => c.id === source.crew_id);
  const owner = source.user_id && (team.data?.find((m) => m.user_id === source.user_id)?.profile?.full_name || t("Someone"));
  const where = source.kind === "google" ? "Google" : file ? t("From a file") : source.host;
  const when = source.last_synced_at ? (file ? t("uploaded {when}", { when: timeAgo(source.last_synced_at) }) : t("updated {when}", { when: timeAgo(source.last_synced_at) })) : null;
  const events = eventsWord(source.event_count);
  const sub = !source.enabled
    ? dotted(t("Off", { context: "calendar" }), where)
    : dotted(owner && t("{name}'s calendar", { name: owner }), crew ? t("{name}'s time", { name: crew.name }) : owner ? null : t("Whole team"), events, when, source.show_details ? null : t("shown as Busy"), where);
  const items: MenuEntry[] = [
    { label: t("Change calendar"), icon: "edit", kbd: "E", onSelect: () => setEditing(true) },
    file
      ? { label: t("Upload the file again"), icon: "upload", kbd: "U", disabled: reupload.isPending, onSelect: () => fileInput.current?.click() }
      : { label: t("Refresh now"), icon: "refresh", kbd: "R", hidden: !source.enabled, disabled: sync.isPending, onSelect: () => sync.mutate() },
    { separator: true },
    { label: t("Remove calendar"), icon: "trash", danger: true, disabled: remove.isPending, onSelect: askRemove },
  ];

  return (
    <>
      <Row
        off={!source.enabled}
        lead={<>{lead}<Swatch color={source.color} /></>}
        title={source.name}
        sub={sub}
        problem={source.last_error && source.enabled ? translateError(t.locale, source.last_error) : null}
        end={
          <>
            {file ? (
              <label className="btn btn-ghost btn-sm btn-icon" title={t("Upload the file again")} aria-busy={reupload.isPending || undefined}>
                {reupload.isPending ? <Spinner size={14} /> : <Icon name="upload" size={14} />}
                <span className="sr-only">{t("Upload {name} again", { name: source.name })}</span>
                <input
                  ref={fileInput}
                  type="file"
                  accept={CALENDAR_FILE_TYPES}
                  className="sr-only"
                  disabled={reupload.isPending}
                  onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) reupload.mutate(f); }}
                />
              </label>
            ) : source.enabled && (
              // On a phone the row keeps its room for the name: Refresh now is in the menu.
              <Button size="sm" variant="ghost" icon="refresh" className="hide-mobile" aria-label={t("Refresh {name} now", { name: source.name })} title={t("Refresh now")} loading={sync.isPending} onClick={() => sync.mutate()} />
            )}
            <Menu items={items} label={t("More for {name}", { name: source.name })} title={source.name} triggerClassName="btn btn-ghost btn-sm btn-icon" />
          </>
        }
      >
        {reupload.error && <FormError error={reupload.error} />}
      </Row>
      {/* Beside the row, not in it: the dialog is drawn in place, and the row's quiet small buttons would restyle its own. */}
      {editing && <EditCalendarDialog source={source} crews={crews.data ?? []} team={team.data ?? []} onClose={() => setEditing(false)} />}
    </>
  );
}

function ColorPicker({ value, onChange }: { value: string | null; onChange: (color: string | null) => void }) {
  return (
    <div className="color-swatches" role="radiogroup" aria-label={t("Color")}>
      {COLORS.map((c) => (
        <button key={c} type="button" role="radio" aria-checked={value === c} aria-label={COLOR_NAMES[c] ? t(COLOR_NAMES[c]) : c} title={COLOR_NAMES[c] ? t(COLOR_NAMES[c]) : undefined} className="color-swatch" style={{ "--c": c } as CSSProperties} onClick={() => onChange(c)}>
          {value === c && <Icon name="check" size={12} bold />}
        </button>
      ))}
    </div>
  );
}

function CrewSelect({ value, onChange, crews }: { value: string; onChange: (crew: string) => void; crews: Array<{ id: string; name: string }> }) {
  return (
    <Select className="select" value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{t("The whole team")}</option>
      {crews.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
    </Select>
  );
}

/** Whose own calendar it is: someone on the team (anyone already set stays, even after they leave), or nobody in particular. */
function OwnerSelect({ value, onChange, team }: { value: string; onChange: (id: string) => void; team: NonNullable<ReturnType<typeof useTeam>["data"]> }) {
  return (
    <Select className="select" value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{t("Nobody's in particular")}</option>
      {team.filter((m) => m.active || m.user_id === value).map((m) => <option key={m.user_id} value={m.user_id}>{m.profile?.full_name || t("Team member")}</option>)}
    </Select>
  );
}
const OWNER_HINT = msg("One person's sits on their row when the schedule shows People, and their busy time counts against them in Find a time.");

function EditCalendarDialog({ source, crews, team, onClose }: { source: CalendarSource; crews: Array<{ id: string; name: string }>; team: NonNullable<ReturnType<typeof useTeam>["data"]>; onClose: () => void }) {
  const refresh = useRefreshCalendars();
  const [name, setName] = useState(source.name);
  const [color, setColor] = useState(source.color);
  const [crewId, setCrewId] = useState(source.crew_id ?? "");
  const [userId, setUserId] = useState(source.user_id ?? "");
  const [details, setDetails] = useState(source.show_details);
  const [blocks, setBlocks] = useState(source.blocks_time);
  const [enabled, setEnabled] = useState(source.enabled);
  const save = useMutation({
    meta: { inline: true, success: t("Calendar saved") },
    mutationFn: () =>
      api.patch<CalendarSource>(`/calendars/${source.id}`, { name: name.trim(), color, crew_id: crewId || null, user_id: userId || null, show_details: details, blocks_time: blocks, ...(source.kind === "file" ? {} : { enabled }) }),
    onSuccess: () => {
      refresh();
      onClose();
    },
  });
  const { remove, ask: askRemove } = useRemoveCalendar(source, onClose);
  return (
    <Dialog open onClose={onClose} title={t("Change calendar")}>
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); if (name.trim()) save.mutate(); }}>
        <Field label={t("Name")}><input className="input" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} required /></Field>
        <Field label={t("Color")}><ColorPicker value={color} onChange={setColor} /></Field>
        <Field label={t("Whose time is it?")} hint={t("A crew's calendar sits in that crew's lane and only blocks its time.")}>
          <CrewSelect value={crewId} onChange={setCrewId} crews={crews} />
        </Field>
        <Field label={t("Whose own calendar is it?")} hint={t(OWNER_HINT)}>
          <OwnerSelect value={userId} onChange={setUserId} team={team} />
        </Field>
        <div className={kit.lines}>
          <CalendarSwitches details={details} setDetails={setDetails} blocks={blocks} setBlocks={setBlocks} busyOnly={source.from_business} />
          {source.kind !== "file" && <SwitchLine label={t("Show on the schedule")} checked={enabled} onChange={setEnabled} />}
        </div>
        {source.kind === "file" && details && !source.show_details && <p className={kit.note}>{t("The names were never kept, so they come back when you upload the file again.")}</p>}
        <FormError error={save.error ?? remove.error} />
        <div className="form-actions">
          <Button variant="ghost" className={kit.dangerText} icon="trash" loading={remove.isPending} onClick={askRemove}>{t("Remove")}</Button>
          <span className="spacer" />
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" variant="primary" loading={save.isPending}>{t("Save")}</Button>
        </div>
      </form>
    </Dialog>
  );
}

/** `busyOnly`: a business shared only when they're busy, so the details stay off. */
function CalendarSwitches({ details, setDetails, blocks, setBlocks, busyOnly }: { details: boolean; setDetails: (v: boolean) => void; blocks: boolean; setBlocks: (v: boolean) => void; busyOnly?: boolean }) {
  return (
    <>
      <SwitchLine
        label={t("Show event names and details")}
        hint={busyOnly ? t("This business shared only when they're busy, so their calendar's details stay off.") : t("Off shows events as Busy and keeps no names, places or notes. Good for someone's personal calendar.")}
        checked={busyOnly ? false : details}
        disabled={busyOnly}
        onChange={setDetails}
      />
      <SwitchLine label={t("Count as busy in Find a time")} hint={t("Events marked free in the calendar never count.")} checked={blocks} onChange={setBlocks} />
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// Calendars added by link (Zoho, Outlook, Apple, any ICS link, or Google's secret address)
// ---------------------------------------------------------------------------------------------

/** `addOnPaste`: a pasted link is added at once, so the last step is just pasting. */
export function AddCalendarForm({ app, appName, steps, onAdded, addOnPaste }: { app: string; appName: string; steps?: string[]; onAdded?: () => void; addOnPaste?: boolean }) {
  const crews = useCrews();
  const team = useTeam();
  const refresh = useRefreshCalendars();
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const [crewId, setCrewId] = useState("");
  const [userId, setUserId] = useState("");
  const [details, setDetails] = useState(true);
  const [blocks, setBlocks] = useState(true);
  const add = useMutation({
    meta: { inline: true, success: (s: CalendarSource) => (s.last_error ? t("{name} added, but it couldn't be read yet", { name: s.name }) : t("{name} added · {events}", { name: s.name, events: eventsWord(s.event_count) })) },
    mutationFn: (link: string) => api.post<CalendarSource>("/calendars", { url: link.trim(), app, name: name.trim() || undefined, crew_id: crewId || null, user_id: userId || null, show_details: details, blocks_time: blocks }),
    onSuccess: () => {
      setUrl("");
      setName("");
      refresh();
      onAdded?.();
    },
  });
  return (
    <form className={kit.form} onSubmit={(e: FormEvent) => { e.preventDefault(); if (url.trim()) add.mutate(url); }} aria-label={t("Add {noun}", { noun: calendarNoun(app, appName) })}>
      {steps && steps.length > 0 && (
        <Steps>
          {steps.map((s) => <Step key={s}>{s}</Step>)}
          <Step>{t("Paste it here.")}</Step>
        </Steps>
      )}
      <Field label={t("Calendar link")} hint={t("Starts with https:// or webcal://. It's kept encrypted and never shown again.")}>
        <input
          className="input"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          placeholder={t("webcal://… or https://….ics")}
          value={url}
          disabled={add.isPending}
          onChange={(e) => { setUrl(e.target.value); add.reset(); }}
          onPaste={(e) => {
            const pasted = e.clipboardData.getData("text").trim();
            // Links, and the calendar IDs people copy by mistake (the server says what to copy instead).
            if (!addOnPaste || !(/^(https?|webcals?):\/\//i.test(pasted) || /^[^\s/]+@[^\s/]+$/.test(pasted))) return;
            e.preventDefault();
            setUrl(pasted);
            add.reset();
            add.mutate(pasted);
          }}
          required
        />
      </Field>
      <div className={kit.fields}>
        <Field label={t("Name")} optional><input className="input" value={name} maxLength={80} placeholder={t("Uses the calendar's own name")} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label={t("Whose time is it?")}><CrewSelect value={crewId} onChange={setCrewId} crews={crews.data ?? []} /></Field>
        <Field label={t("Whose own calendar is it?")} hint={t(OWNER_HINT)} className={kit.full}><OwnerSelect value={userId} onChange={setUserId} team={team.data ?? []} /></Field>
      </div>
      <div className={kit.lines}>
        <CalendarSwitches details={details} setDetails={setDetails} blocks={blocks} setBlocks={setBlocks} />
      </div>
      <FormError error={add.error} />
      <div className={kit.actions}><Button type="submit" icon="plus" loading={add.isPending}>{add.isPending ? t("Adding…") : t("Add calendar")}</Button></div>
    </form>
  );
}

// ---------------------------------------------------------------------------------------------
// Calendars from a file (an .ics, or the .zip Google Calendar's Export downloads)
// ---------------------------------------------------------------------------------------------

interface Uploaded {
  name: string;
  ok: boolean;
  text: string;
}

export function UploadCalendarForm() {
  const crews = useCrews();
  const team = useTeam();
  const refresh = useRefreshCalendars();
  const [crewId, setCrewId] = useState("");
  const [userId, setUserId] = useState("");
  const [details, setDetails] = useState(true);
  const [blocks, setBlocks] = useState(true);
  const [over, setOver] = useState(false);
  const [results, setResults] = useState<Uploaded[]>([]);
  const upload = useMutation({
    meta: { inline: true },
    mutationFn: async (chosen: File) => {
      setResults([]);
      const done: Uploaded[] = [];
      // One calendar at a time: a .zip from Google has one file per calendar.
      for (const file of await readCalendarFiles(chosen)) {
        try {
          const s = await api.post<CalendarSource & { truncated?: boolean }>("/calendars/file", {
            text: file.text,
            file_name: file.fileName,
            crew_id: crewId || null,
            user_id: userId || null,
            show_details: details,
            blocks_time: blocks,
          });
          done.push({ name: s.name, ok: true, text: `${eventsWord(s.event_count, s.event_count.toLocaleString())}${s.truncated ? t(" (the earliest; the file has more)") : ""}` });
        } catch (error) {
          done.push({ name: file.name ?? file.fileName, ok: false, text: errorMessage(error) });
        }
      }
      return done;
    },
    onSuccess: (done) => {
      setResults(done);
      const added = done.filter((d) => d.ok).length;
      if (added) toast.success(added === 1 ? t("{name} is on the schedule", { name: done.find((d) => d.ok)!.name }) : t("{count} calendars are on the schedule", { count: added }));
    },
    onSettled: refresh,
  });
  const choose = (file: File | undefined) => file && !upload.isPending && upload.mutate(file);
  return (
    <div className={kit.form}>
      <Fold summary={t("How to export a calendar")}>
        <ul className={cx(kit.bullets, kit.note)}>
          <li><T text="<strong>Google Calendar</strong>, on a computer: open Settings (the gear), then <strong>Import & export</strong>, then <strong>Export</strong>. Choose the .zip file it downloads here. There's no need to open it." strong={(x) => <strong>{x}</strong>} /></li>
          <li><T text="<strong>Apple Calendar</strong> on a Mac: click the calendar, then <strong>File → Export → Export</strong>." strong={(x) => <strong>{x}</strong>} /></li>
          <li><T text="<strong>Outlook</strong> for Windows: <strong>File → Save Calendar</strong>." strong={(x) => <strong>{x}</strong>} /></li>
        </ul>
      </Fold>
      <div className={kit.fields}>
        <Field label={t("Whose time is it?")}><CrewSelect value={crewId} onChange={setCrewId} crews={crews.data ?? []} /></Field>
        <Field label={t("Whose own calendar is it?")} hint={t(OWNER_HINT)}><OwnerSelect value={userId} onChange={setUserId} team={team.data ?? []} /></Field>
      </div>
      <div className={kit.lines}>
        <CalendarSwitches details={details} setDetails={setDetails} blocks={blocks} setBlocks={setBlocks} />
      </div>
      <label
        className={cx("dropzone", kit.drop)}
        data-over={over || undefined}
        aria-busy={upload.isPending || undefined}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); choose(e.dataTransfer.files[0]); }}
      >
        {upload.isPending ? <Spinner size={20} /> : <Icon name="upload" size={20} />}
        <strong>{upload.isPending ? t("Reading your calendar…") : t("Drop a calendar file here, or click to choose")}</strong>
        <span>{t("An .ics file, or the .zip from Google Calendar's Export.")}</span>
        <input type="file" accept={CALENDAR_FILE_TYPES} className="sr-only" disabled={upload.isPending} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; choose(f); }} />
      </label>
      {results.length > 0 && (
        <ul className={kit.rows} aria-label={t("Upload results")}>
          {results.map((r, i) => (
            <li key={`${r.name}-${i}`} className={cx(kit.row, kit.result)} data-ok={r.ok || undefined}>
              <Icon name={r.ok ? "check" : "alert"} size={15} />
              <span className={kit.rowText}><span><strong>{r.name}</strong>: {r.ok ? t("added, {text}", { text: r.text }) : r.text}</span></span>
            </li>
          ))}
        </ul>
      )}
      <FormError error={upload.error} />
      <p className={kit.note}>
        {t("A file shows the calendar as it is today, from last month through the next year. It doesn't change when the calendar does: upload it again to catch up, or add the calendar by its link to keep it current.")}
      </p>
    </div>
  );
}

/** A calendar app's calendars and the form to add one. Installing it is adding the first. */
export function LinkCalendarsPanel({ app, appName, steps }: { app: string; appName: string; steps?: string[] }) {
  const calendars = useCalendars();
  const mine = (calendars.data?.calendars ?? []).filter((s) => s.app === app && s.kind !== "google");
  return (
    <>
      {(calendars.isPending || calendars.error || mine.length > 0) && (
        <Section id={`${app}-calendars`} title={t("Calendars on your schedule")} count={mine.length || undefined} className={kit.panel}>
          {calendars.isPending ? (
            <RowsSkeleton />
          ) : calendars.error ? (
            <ErrorState error={calendars.error} onRetry={() => calendars.refetch()} compact />
          ) : (
            <CalendarList sources={mine} />
          )}
          <p className={cx(kit.note, kit.small)}>{t(READ_AGAIN)}</p>
        </Section>
      )}
      <Section id={`${app}-add`} title={t("Add {noun}", { noun: app in KNOWN_NOUNS ? calendarNoun(app, appName) : t("a calendar") })} className={kit.panel}>
        <AddCalendarForm app={app} appName={appName} steps={steps} />
      </Section>
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// Google Calendar (signed in)
// ---------------------------------------------------------------------------------------------

interface GoogleCalendar {
  id: string;
  name: string;
  color: string | null;
  primary: boolean;
  source_id: string | null;
}

export function GoogleCalendarPanel() {
  const session = useSession();
  const calendars = useCalendars();
  const refresh = useRefreshCalendars();
  const google = calendars.data?.google;
  const list = useQuery({
    queryKey: ["google-calendars", session.company.id],
    enabled: Boolean(google?.connected),
    queryFn: () => api.get<{ calendars: GoogleCalendar[] }>("/calendars/google"),
  });
  const show = useMutation({
    meta: { success: (s: CalendarSource) => t("{name} is on the schedule", { name: s.name }) },
    mutationFn: (calendarId: string) => api.post<CalendarSource>("/calendars/google", { calendar_id: calendarId }),
    onSettled: refresh,
  });
  const hide = useMutation({
    meta: { success: t("Taken off the schedule") },
    mutationFn: (sourceId: string) => api.delete(`/calendars/${sourceId}`),
    onSettled: refresh,
  });
  const visits = useMutation({
    meta: { inline: true, success: (r: { google: GoogleState }) => (r.google.visits_calendar ? t("Visits are going to {name}", { name: r.google.visits_calendar.name }) : t("Visits no longer go to Google Calendar")) },
    mutationFn: (enabled: boolean) => api.put<{ google: GoogleState }>("/calendars/google/visits", { enabled }),
    onSettled: refresh,
  });
  const sources = new Map((calendars.data?.calendars ?? []).filter((s) => s.kind === "google").map((s) => [s.id, s]));
  if (!google?.connected) return null;
  const account = google.account_label ?? t("your Google account");
  const shown = list.data?.calendars.filter((c) => c.source_id).length ?? 0;

  return (
    <>
      <Section id="google-calendars" title={t("Calendars on your schedule")} count={shown || undefined} className={kit.panel}>
        {list.isPending ? (
          <RowsSkeleton rows={3} />
        ) : list.error ? (
          <ErrorState error={list.error} onRetry={() => list.refetch()} compact />
        ) : !list.data.calendars.length ? (
          <EmptyState inline title={t("No calendars found in this account.")} />
        ) : (
          <div className={kit.rows}>
            {list.data.calendars.map((cal) => {
              const source = cal.source_id ? sources.get(cal.source_id) : undefined;
              const busy = (show.isPending && show.variables === cal.id) || (hide.isPending && hide.variables === cal.source_id);
              const toggle = (
                <input
                  type="checkbox"
                  className="switch"
                  checked={Boolean(cal.source_id)}
                  disabled={busy}
                  aria-label={t("Show {name} on the schedule", { name: cal.name })}
                  onChange={(e) => (e.target.checked ? show.mutate(cal.id) : cal.source_id && hide.mutate(cal.source_id))}
                />
              );
              return source ? (
                <CalendarRow key={cal.id} source={source} lead={toggle} />
              ) : (
                <Row
                  key={cal.id}
                  off
                  lead={<>{toggle}<Swatch color={cal.color} /></>}
                  title={cal.name}
                  badge={cal.primary && <span className="chip">{t("Main")}</span>}
                  sub={t("Not on your schedule")}
                />
              );
            })}
          </div>
        )}
        <FormError error={show.error ?? hide.error} />
        <p className={cx(kit.note, kit.small)}>{t("Pick the calendars in {account} to show next to your visits. Read again every 15 minutes.", { account })}</p>
      </Section>

      <Section id="google-visits" title={t("Visits in Google Calendar")} className={kit.panel}>
        <SwitchLine
          label={t("Put visits on Google Calendar")}
          checked={Boolean(google.visits_calendar)}
          disabled={visits.isPending}
          onChange={async (on) => {
            if (on) visits.mutate(true);
            else if (await confirm({ title: t("Stop putting visits on Google Calendar?"), body: t("{name} is removed from {account}. Your own calendars aren't touched.", { name: google.visits_calendar?.name ?? t("The visits calendar"), account }), confirmLabel: t("Stop"), danger: true })) visits.mutate(false);
          }}
          hint={google.visits_calendar
            ? <T text="Visits go onto <strong>{name}</strong> in {account}. New, moved and finished visits show up there within a few minutes. Share that calendar in Google to let others see the schedule." strong={(x) => <strong>{x}</strong>} name={google.visits_calendar.name} account={account} />
            : <T text="Crewtavo makes a calendar called <strong>{name} visits</strong> in {account} and keeps every visit on it, from last week through the next six months." strong={(x) => <strong>{x}</strong>} name={session.company.name} account={account} />}
        >
          {google.visits_calendar && google.last_sync_at && <span className={kit.hint}>{t("Last change sent {when}.", { when: timeAgo(google.last_sync_at) })}</span>}
        </SwitchLine>
        <FormError error={visits.error} />
      </Section>
    </>
  );
}
