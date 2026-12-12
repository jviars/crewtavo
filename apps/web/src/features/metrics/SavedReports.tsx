/**
 * Metrics → Saved (Metrics-Saved.dc.html): views kept under a name with their dates and filters, and
 * emailed weekly or monthly at 7am, or now, as a PDF and/or CSVs, to team members who can open
 * Metrics (routes/metrics.ts, services/savedReports.ts; packages/core/src/savedReports.ts has the
 * rules). Each report shows its view and dates, its files, when it goes and to whom, with Open and
 * a More menu (Send now, Edit, Stop emailing it to me, Delete). Beside the list, the email a report
 * sends: its subject, the first figures it lists for its period as they stand now, the link back
 * and the files attached, named as the API names them. Everyone who opens Metrics sees them; who
 * saved one, owners and admins change, send and delete it; anyone it's sent to stops their own emails.
 */
import { resolveRange, type ReportPreset, type ReportRange } from "@crewtavo/core/reports";
import { fileSlug, periodWords, REPORT_SEND_HOUR, REPORT_WEEKDAYS, reportPeriod, SAVED_REPORT_VIEWS, type ReportFormat, type ReportSchedule, type SavedReportView } from "@crewtavo/core/savedReports";
import { localDate } from "@crewtavo/core/time";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/Button";
import { confirm } from "@/components/ui/Confirm";
import { Dialog } from "@/components/ui/Dialog";
import { Field, FormError } from "@/components/ui/Field";
import { Icon, type IconName } from "@/components/ui/Icon";
import { Menu } from "@/components/ui/Menu";
import { Select } from "@/components/ui/Select";
import { Skeleton } from "@/components/ui/Skeleton";
import { EmptyState, ErrorState } from "@/components/ui/States";
import { StatusPill } from "@/components/ui/StatusPill";
import { api, supabase } from "@/lib/api";
import { companyCountry, dateLocale, formatMoney, formatNumber } from "@/lib/format";
import { everyRow } from "@/lib/paging";
import { can, useSession } from "@/lib/session";
import { toast } from "@/lib/toast";
import { calendarWords, PRESETS, shortDate } from "../finance/range";
import { hrs, useTeam, type RangeParams } from "../finance/shared";
import { Face, Head, Split, type Part } from "./Parts";
import { quoteTotals } from "./metricsData";
import { personOf, type Member } from "./people";
import { readTime, timed, totals } from "./Team";
import own from "./Metrics.module.css";

interface Recipient { user_id: string; name: string; stopped: boolean }
export interface SavedReport {
  id: string;
  name: string;
  view: SavedReportView;
  range_preset: string;
  range_from: string | null;
  range_to: string | null;
  filters: { person?: string | null; callback_days?: number | null };
  schedule: ReportSchedule;
  send_day: number;
  formats: ReportFormat[];
  next_send_at: string | null;
  last_sent_at: string | null;
  saved_by: string | null;
  can_edit: boolean;
  schedule_words: string | null;
  recipients: Recipient[];
  mine: { on_list: boolean; stopped: boolean };
}
interface Person { user_id: string; name: string; compares_team: boolean; has_email: boolean }
interface Saved { reports: SavedReport[]; people: Person[] }
interface SendResult { sent: Array<{ name: string }>; skipped: Array<{ name: string; reason: string }>; failed: Array<{ name: string; reason: string }>; retrying: boolean }

/** What a saved report shows, kept with it: the view, its dates and its filters. */
export interface ReportScope { view: SavedReportView; range_preset: string; range_from: string | null; range_to: string | null; filters: { person?: string | null; callback_days?: number | null } }

const viewLabel = (view: SavedReportView) => SAVED_REPORT_VIEWS.find((v) => v.key === view)?.label ?? view;
const names = (list: string[]) => (list.length <= 2 ? list.join(" and ") : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`);

/** "Last month", or a custom range's dates ("Jun 1 – Aug 31"). */
export function rangeLabel(s: Pick<ReportScope, "range_preset" | "range_from" | "range_to">) {
  if (s.range_preset === "custom" && s.range_from && s.range_to) return calendarWords(s.range_from, s.range_to, companyCountry()) ?? `${shortDate(s.range_from)} – ${shortDate(s.range_to)}`;
  return PRESETS.find((p) => p.key === s.range_preset)?.label ?? s.range_preset;
}

/** Where the saved view opens in Metrics, with its dates and filters. */
export function reportLink(s: ReportScope) {
  const q = new URLSearchParams();
  if (s.view !== "sales") q.set("tab", s.view);
  q.set("range", s.range_preset);
  if (s.range_preset === "custom" && s.range_from && s.range_to) { q.set("from", s.range_from); q.set("to", s.range_to); }
  if (s.filters.person) q.set("person", s.filters.person);
  if (s.filters.callback_days) q.set("callback_days", String(s.filters.callback_days));
  return `/metrics?${q}`;
}

function useSaved() {
  const { company } = useSession();
  return useQuery({ queryKey: ["saved-reports", company.id], queryFn: () => api.get<Saved>("/metrics/reports") });
}

/** The view on screen now, to save: its tab, dates and (on scorecards) person and callback window. */
function currentScope(view: SavedReportView, state: RangeParams): ReportScope {
  const p = state.params;
  const days = Number(p.get("callback_days"));
  return {
    view,
    range_preset: state.presetKey,
    range_from: state.presetKey === "custom" ? state.range.from : null,
    range_to: state.presetKey === "custom" ? state.range.to : null,
    filters: view === "scorecards" ? { person: p.get("person") || null, callback_days: Number.isFinite(days) && days > 0 ? days : null } : {},
  };
}

/** The header's Save view: keeps the view on screen under a name, to open again or email. */
export function SaveViewButton({ view, state }: { view: SavedReportView; state: RangeParams }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button icon="bookmark" onClick={() => setOpen(true)}>Save view</Button>
      {open && <ReportDialog scope={currentScope(view, state)} onClose={() => setOpen(false)} />}
    </>
  );
}

function ReportDialog({ scope, report, onClose }: { scope: ReportScope; report?: SavedReport; onClose: () => void }) {
  const qc = useQueryClient();
  const { company } = useSession();
  const saved = useSaved();
  const [name, setName] = useState(report?.name ?? `${viewLabel(scope.view)}, ${rangeLabel(scope).toLowerCase()}`);
  const [schedule, setSchedule] = useState<ReportSchedule>(report?.schedule ?? "none");
  const [day, setDay] = useState(report?.send_day ?? 1);
  const [formats, setFormats] = useState<ReportFormat[]>(report?.formats ?? ["pdf", "csv"]);
  const [to, setTo] = useState<string[]>(report?.recipients.map((r) => r.user_id) ?? []);
  const wholeTeam = scope.view === "scorecards" && !scope.filters.person;
  const people = saved.data?.people ?? [];
  const person = scope.filters.person ? people.find((p) => p.user_id === scope.filters.person)?.name : null;
  const save = useMutation({
    mutationFn: () => {
      const body = { ...scope, name, schedule, send_day: schedule === "weekly" ? Math.min(day, 7) : day, formats, recipients: to };
      return report ? api.put(`/metrics/reports/${report.id}`, body) : api.post("/metrics/reports", body);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["saved-reports", company.id] });
      toast.success(report ? "Saved" : "Saved. It's in Metrics → Saved.");
      onClose();
    },
  });
  const toggle = (list: string[], value: string, on: boolean) => (on ? [...new Set([...list, value])] : list.filter((v) => v !== value));
  const shows = [`Metrics → ${viewLabel(scope.view)}`, wholeTeam ? "the whole team" : person, rangeLabel(scope)].filter(Boolean).join(" · ");
  return (
    <Dialog open onClose={onClose} title={report ? "Edit saved report" : "Save this view"} description={shows} size="md">
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
        <Field label="Name">
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required />
        </Field>
        <div className={own.formRow}>
          <Field label="Email it">
            <Select className="select" value={schedule} onChange={(e) => setSchedule(e.target.value as ReportSchedule)}>
              <option value="none">Only when I send it</option>
              <option value="weekly">Every week</option>
              <option value="monthly">Every month</option>
            </Select>
          </Field>
          {schedule === "weekly" && (
            <Field label="On">
              <Select className="select" value={String(Math.min(day, 7))} onChange={(e) => setDay(Number(e.target.value))}>
                {REPORT_WEEKDAYS.map((d) => <option key={d.day} value={d.day}>{d.label}</option>)}
              </Select>
            </Field>
          )}
          {schedule === "monthly" && (
            <Field label="On the">
              <Select className="select" value={String(day)} onChange={(e) => setDay(Number(e.target.value))}>
                {Array.from({ length: 28 }, (_, i) => i + 1).map((d) => <option key={d} value={d}>{d === 1 ? "1st" : d === 2 ? "2nd" : d === 3 ? "3rd" : d === 21 ? "21st" : d === 22 ? "22nd" : d === 23 ? "23rd" : `${d}th`}</option>)}
              </Select>
            </Field>
          )}
        </div>
        <p className={own.hint}>
          {schedule === "none"
            ? `Send it when you like from Metrics → Saved. It holds ${rangeLabel(scope).toLowerCase()} as of the day it's sent.`
            : `At 7am your time. Each email covers ${periodWords(schedule)}${schedule === "weekly" && day === 1 ? ", Monday to Sunday" : ""}.`}
        </p>
        <Field label="Send it as">
          <div className={own.checks}>
            <label className="checkbox small"><input type="checkbox" checked={formats.includes("pdf")} onChange={(e) => setFormats(toggle(formats, "pdf", e.target.checked) as ReportFormat[])} />PDF</label>
            <label className="checkbox small"><input type="checkbox" checked={formats.includes("csv")} onChange={(e) => setFormats(toggle(formats, "csv", e.target.checked) as ReportFormat[])} />Spreadsheet (CSV)</label>
          </div>
        </Field>
        <Field label="Email it to" hint={wholeTeam ? "The whole team's scorecards go only to owners and admins." : "Only people who can open Metrics can get it. Each gets what they'd see there."}>
          {saved.isPending ? (
            <Skeleton width="50%" />
          ) : (
            <div className={own.people}>
              {people.map((p) => {
                const off = (wholeTeam && !p.compares_team) || !p.has_email;
                return (
                  <label key={p.user_id} className="checkbox small" data-off={off || undefined}>
                    <input type="checkbox" disabled={off && !to.includes(p.user_id)} checked={to.includes(p.user_id)} onChange={(e) => setTo(toggle(to, p.user_id, e.target.checked))} />
                    {p.name}
                    {!p.has_email && <span className={own.quietWords}> · no email</span>}
                    {report?.recipients.some((r) => r.user_id === p.user_id && r.stopped) && <span className={own.quietWords}> · stopped it</span>}
                  </label>
                );
              })}
            </div>
          )}
        </Field>
        <FormError error={save.error} />
        <div className="form-actions">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" loading={save.isPending} disabled={!formats.length}>{report ? "Save" : "Save view"}</Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Each view's mark in the list: its icon on its tint. */
const LOOKS: Record<SavedReportView, { icon: IconName; tint: string; ink: string }> = {
  sales: { icon: "metrics", tint: "var(--quote-tint)", ink: "var(--quote-text)" },
  work: { icon: "job", tint: "var(--mk-review-tint)", ink: "var(--mk-review-text)" },
  team: { icon: "clock", tint: "var(--job-tint)", ink: "var(--job-text)" },
  scorecards: { icon: "star", tint: "var(--invoice-tint)", ink: "var(--invoice-text)" },
  clients: { icon: "users", tint: "var(--req-tint)", ink: "var(--req-text)" },
};

/** The tables a view's email attaches as spreadsheets, by the names the API gives them (services/savedReports.ts). */
const TABLES: Record<SavedReportView, string[]> = {
  sales: ["by-salesperson", "lead-sources", "lost-reasons"],
  work: ["over-time"],
  team: ["by-person", "time-kinds"],
  scorecards: ["by-person"],
  clients: ["lead-sources", "win-back"],
};

const sendTime = (iso: string, tz: string) =>
  new Date(iso).toLocaleString(dateLocale(), { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: tz });

/**
 * The email a report sends, as the API makes it: the last one sent, or else the next one. A scheduled
 * report covers the 7 days or the month before the day it goes; one sent by hand, its own dates as of then.
 */
function emailOf(r: SavedReport, tz: string, country: string | null, today: string) {
  const sent = r.last_sent_at ? localDate(new Date(r.last_sent_at), tz) : null;
  const next = r.next_send_at ? localDate(new Date(r.next_send_at), tz) : null;
  const day = sent ?? next ?? today;
  const range: ReportRange =
    r.schedule === "weekly" || r.schedule === "monthly"
      ? resolveRange("custom", day, tz, reportPeriod(r.schedule, day), country)
      : resolveRange(r.range_preset as ReportPreset, day, tz, { from: r.range_from, to: r.range_to }, country);
  const custom = resolveRange("custom", range.to, tz, { from: range.from, to: range.to }, country).label;
  const label = /\d{4}/.test(custom) ? custom : `${custom}, ${range.to.slice(0, 4)}`;
  const base = `${fileSlug(r.name)}-${range.from}-to-${range.to}`;
  const tables = r.view === "scorecards" && r.filters.person ? ["callbacks", "late-arrivals", "reviews"] : TABLES[r.view];
  // Each file's name in two: the long start, which may be cut short on screen, and the end that tells them apart.
  const files = [...(r.formats.includes("pdf") ? [{ base, end: ".pdf" }] : []), ...(r.formats.includes("csv") ? tables.map((k) => ({ base, end: `-${k}.csv` })) : [])];
  const when = r.last_sent_at ? `Sent ${sendTime(r.last_sent_at, tz)}` : r.next_send_at ? `Goes ${sendTime(r.next_send_at, tz)}` : "Goes when someone sends it";
  return { range, label, files, when, sent: Boolean(sent), future: !sent && day >= today };
}

interface MailFigure { label: string; value: string }

/** The first figures the email lists for its view, worked out here as the API does for the same dates. */
function useMailFigures(r: SavedReport | null, range: ReportRange | null) {
  const session = useSession();
  const { company } = session;
  const team = useTeam();
  return useQuery({
    queryKey: ["metrics", company.id, "email", r?.id, r?.view, range?.from, range?.to, r?.filters.person, r?.filters.callback_days],
    enabled: Boolean(r && range && team.data),
    queryFn: async (): Promise<{ figures: MailFigure[]; parts?: Part[] }> => {
      const cid = company.id;
      const db = supabase();
      const head = (q: PromiseLike<{ count: number | null; error: unknown }>) => Promise.resolve(q).then((x) => { if (x.error) throw x.error; return x.count ?? 0; });
      const n = (x: number) => formatNumber(x);
      switch (r!.view) {
        case "sales": {
          const t = quoteTotals(await everyRow(() => db.from("quotes").select("id, status, total, sent_at, approved_at").eq("company_id", cid).gte("sent_at", range!.start).lt("sent_at", range!.end)));
          return {
            figures: [{ label: "won", value: formatMoney(t.wonValue) }, { label: t.sent === 1 ? "quote sent" : "quotes sent", value: n(t.sent) }, { label: "won of sent", value: t.sent ? `${Math.round((t.won / t.sent) * 100)}%` : "0%" }],
            parts: [{ key: "won", label: "Won", value: t.won, color: "var(--quote)" }, { key: "waiting", label: "Waiting", value: t.waiting, color: "var(--mt-wait)" }, { key: "lost", label: "Lost", value: t.lost, color: "var(--border-strong)" }],
          };
        }
        case "work": {
          const [visits, requests, jobs] = await Promise.all([
            head(db.from("visits").select("id", { count: "exact", head: true }).eq("company_id", cid).eq("status", "completed").gte("completed_at", range!.start).lt("completed_at", range!.end)),
            head(db.from("requests").select("id", { count: "exact", head: true }).eq("company_id", cid).gte("created_at", range!.start).lt("created_at", range!.end)),
            head(db.from("jobs").select("id", { count: "exact", head: true }).eq("company_id", cid).in("status", ["requires_invoicing", "completed"]).gte("updated_at", range!.start).lt("updated_at", range!.end)),
          ]);
          return { figures: [{ label: "visits completed", value: n(visits) }, { label: "requests received", value: n(requests) }, { label: "jobs completed", value: n(jobs) }] };
        }
        case "team": {
          const costs = can(session, "job_costs");
          const { rows, rates } = await readTime(cid, costs, range!.start, range!.end);
          const entries = timed(rows, rates, company.settings);
          const t = totals(entries, (team.data ?? []) as Member[]);
          const pending = entries.filter((e) => !e.approved_at && !e.running).reduce((a, e) => a + e.paid, 0);
          return {
            figures: [
              { label: "paid hours", value: hrs(t.total) },
              { label: "on visits", value: t.total ? `${Math.round((t.onVisits / t.total) * 100)}%` : "0%" },
              costs ? { label: "labor cost", value: formatMoney(t.cost) } : { label: "awaiting approval", value: hrs(pending) },
            ],
          };
        }
        case "clients": {
          const [created, active, leads] = await Promise.all([
            head(db.from("clients").select("id", { count: "exact", head: true }).eq("company_id", cid).gte("created_at", range!.start).lt("created_at", range!.end)),
            head(db.from("clients").select("id", { count: "exact", head: true }).eq("company_id", cid).eq("status", "active")),
            head(db.from("clients").select("id", { count: "exact", head: true }).eq("company_id", cid).eq("status", "lead")),
          ]);
          return { figures: [{ label: "new clients", value: n(created) }, { label: "active clients", value: n(active) }, { label: "leads", value: n(leads) }] };
        }
        case "scorecards": {
          const q = new URLSearchParams({ from: range!.from, to: range!.to, callback_days: String(r!.filters.callback_days ?? 30), ...(r!.filters.person ? { user_id: r!.filters.person } : {}) });
          const report = await api.get<{ people: Array<{ visits: number; on_time_rate: number | null; callbacks: unknown[] }>; team: { visits: number; on_time_rate: number | null; callbacks: number } | null }>(`/metrics/scorecards?${q}`);
          const one = r!.filters.person ? report.people[0] : null;
          const visits = one ? one.visits : (report.team?.visits ?? 0);
          const onTime = one ? one.on_time_rate : (report.team?.on_time_rate ?? null);
          const callbacks = one ? one.callbacks.length : (report.team?.callbacks ?? 0);
          return { figures: [{ label: "visits done", value: n(visits) }, { label: "on time", value: onTime === null ? "–" : `${Math.round(onTime * 100)}%` }, { label: "callbacks", value: n(callbacks) }] };
        }
      }
    },
  });
}

/** The email a chosen report sends, beside the list. */
function MailPreview({ reports, chosen, onChoose }: { reports: SavedReport[]; chosen: SavedReport; onChoose: (id: string) => void }) {
  const { company } = useSession();
  const tz = company.timezone;
  const today = localDate(new Date(), tz);
  const mail = emailOf(chosen, tz, companyCountry(), today);
  const figures = useMailFigures(chosen, mail.range);
  const open = reportLink({ ...chosen, range_preset: "custom", range_from: mail.range.from, range_to: mail.range.to });
  return (
    <section aria-labelledby="saved-inbox">
      <Head id="saved-inbox" title="What lands in their inbox" />
      {reports.length > 1 && (
        <label className={own.inlinePick} style={{ marginBottom: 12 }}>
          <span>The email of</span>
          <Select className="select" value={chosen.id} onChange={(e) => onChoose(e.target.value)} aria-label="Saved report to preview">
            {reports.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </Select>
        </label>
      )}
      <div className={own.mail}>
        <div className={own.mailHead}>
          <span>{mail.when} · from {company.name}</span>
          <b>{chosen.name}: {mail.label}</b>
        </div>
        <div className={own.mailBody}>
          <h3>{chosen.name}, {mail.label}</h3>
          {figures.data ? (
            <>
              <div className={own.mailFigures}>
                {figures.data.figures.map((f) => <div key={f.label}><b>{f.value}</b>{f.label}</div>)}
              </div>
              {figures.data.parts && <Split label="Quotes by how they turned out" parts={figures.data.parts} height={8} />}
            </>
          ) : figures.error ? (
            <p className={own.none}>The figures couldn't be read just now.</p>
          ) : (
            <Skeleton width="80%" />
          )}
          <Link className={own.link} to={open}>Open in Metrics</Link>
        </div>
        {mail.files.length > 0 && (
          <div className={own.files}>
            {mail.files.map((f) => (
              <span key={f.end} className={own.file} title={`${f.base}${f.end}`}>
                <Icon name={f.end === ".pdf" ? "filePdf" : "fileCsv"} size={16} />
                <span>{f.base}</span>
                <span className={own.fileEnd}>{f.end}</span>
              </span>
            ))}
          </div>
        )}
      </div>
      <p className={own.note}>
        Each person gets what they'd see in Metrics themselves, and anyone on the list can stop their own emails.{" "}
        {mail.future ? "The figures are these dates' so far." : "The figures are as they stand today."}
      </p>
    </section>
  );
}

/** Metrics → Saved: the company's saved reports, to open, send, change or stop, and the email each sends. */
export function SavedReports() {
  const qc = useQueryClient();
  const { company } = useSession();
  const saved = useSaved();
  const team = useTeam();
  const [editing, setEditing] = useState<SavedReport | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ["saved-reports", company.id] });
  const send = useMutation({
    mutationFn: (r: SavedReport) => api.post<SendResult>(`/metrics/reports/${r.id}/send`),
    onSuccess: (res) => {
      void refresh();
      const parts = [
        res.sent.length ? `Sent to ${names(res.sent.map((p) => p.name))}.` : "Nobody was sent it.",
        ...res.skipped.map((s) => `Not ${s.name}: ${s.reason.charAt(0).toLowerCase()}${s.reason.slice(1)}`),
        ...res.failed.map((f) => `Couldn't reach ${f.name}: ${f.reason}${res.retrying ? " It'll be tried again." : ""}`),
      ];
      (res.failed.length || !res.sent.length ? toast.info : toast.success)(parts.join(" "));
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const remove = useMutation({ mutationFn: (r: SavedReport) => api.delete(`/metrics/reports/${r.id}`), onSuccess: refresh, onError: (e) => toast.error((e as Error).message) });
  const mine = useMutation({
    mutationFn: ({ r, stopped }: { r: SavedReport; stopped: boolean }) => api.put(`/metrics/reports/${r.id}/mine`, { stopped }),
    onSuccess: (_, v) => { void refresh(); toast.success(v.stopped ? "You won't get it by email anymore" : "It'll be emailed to you again"); },
  });

  if (saved.isPending) return <Skeleton width="60%" />;
  if (saved.error) return <ErrorState compact error={saved.error} onRetry={() => saved.refetch()} />;
  const reports = saved.data.reports;
  if (!reports.length) {
    return (
      <EmptyState icon="bookmark" title="No saved reports yet">
        Open a view with the dates and filters you want, then Save view to keep it here and email it every week or month.
      </EmptyState>
    );
  }
  const members = (team.data ?? []) as Member[];
  const personName = (id: string | null | undefined) => (id ? (saved.data.people.find((p) => p.user_id === id)?.name ?? personOf(members, id).name) : null);
  const emailed = reports.filter((r) => r.recipients.length > 0);
  const showing = emailed.find((r) => r.id === chosen) ?? emailed[0] ?? null;
  const tz = company.timezone;
  const day = (iso: string) => shortDate(localDate(new Date(iso), tz));
  return (
    <div className={own.saved}>
      <section aria-labelledby="saved-list">
        <Head id="saved-list" title="Saved reports" count={formatNumber(reports.length)} note="open one with its dates and filters" />
        <ul className={own.reports}>
          {reports.map((r) => {
            const look = LOOKS[r.view];
            const going = r.recipients.filter((p) => !p.stopped);
            const stopped = r.recipients.length - going.length;
            const scope = [viewLabel(r.view), r.view === "scorecards" ? (personName(r.filters.person) ?? "Whole team") : null, rangeLabel(r)].filter(Boolean).join(" · ");
            const dates = [r.next_send_at ? `Next ${day(r.next_send_at)}` : null, r.last_sent_at ? `sent ${day(r.last_sent_at)}` : null].filter(Boolean).join(" · ");
            return (
              <li key={r.id} className={own.report} data-showing={showing?.id === r.id && emailed.length > 1 ? "" : undefined}>
                <span className={own.icon} style={{ background: look.tint, color: look.ink }} aria-hidden="true"><Icon name={look.icon} size={19} /></span>
                <div style={{ minWidth: 0 }}>
                  <Link className={`${own.reportName} ${own.whoLink}`} to={reportLink(r)}>{r.name}</Link>
                  <div className={own.reportWhat}>
                    <span>{scope}</span>
                    {r.formats.map((f) => <span key={f} className={own.format}>{f.toUpperCase()}</span>)}
                  </div>
                </div>
                <div className={own.when}>
                  {r.schedule_words || r.recipients.length ? (
                    <>
                      <b style={{ fontWeight: 500 }}>{r.schedule_words ?? "Sent when someone sends it"}</b>
                      {dates && <span>{dates}</span>}
                      {r.recipients.length > 0 && (
                        <div className={own.faces} aria-label={`To ${names(going.map((p) => p.name)) || "nobody"}${stopped ? `; ${stopped} stopped it` : ""}`} role="img">
                          {going.slice(0, 5).map((p) => <Face key={p.user_id} who={{ ...personOf(members, p.user_id), name: p.name }} size={26} />)}
                          {going.length > 5 && <span className={own.when}><span>&nbsp;+{going.length - 5}</span></span>}
                        </div>
                      )}
                      {stopped > 0 && <span>{stopped} stopped it</span>}
                      {r.mine.on_list && r.mine.stopped && <StatusPill label="You stopped it" tone="muted" />}
                    </>
                  ) : (
                    <>
                      <b style={{ fontWeight: 500 }}>Not emailed</b>
                      <span>Kept here to open again</span>
                    </>
                  )}
                </div>
                <div className={own.actions}>
                  <Link className="btn btn-sm" to={reportLink(r)}>Open</Link>
                  <Menu
                    triggerClassName="btn btn-sm btn-ghost btn-icon"
                    label={`More for ${r.name}`}
                    title={r.name}
                    items={[
                      ...(r.can_edit
                        ? [
                            {
                              label: "Send now",
                              icon: "send" as const,
                              disabled: !r.recipients.length || send.isPending,
                              onSelect: async () =>
                                (await confirm({ title: `Send ${r.name} now?`, body: `It goes to ${names(r.recipients.map((p) => p.name))}, each with what they'd see in Metrics${r.schedule === "none" ? "" : `, covering ${periodWords(r.schedule)}`}.`, confirmLabel: "Send" })) && send.mutate(r),
                            },
                            { label: "Edit", icon: "edit" as const, onSelect: () => setEditing(r) },
                          ]
                        : []),
                      ...(r.mine.on_list ? [{ label: r.mine.stopped ? "Email it to me again" : "Stop emailing it to me", icon: "mail" as const, onSelect: () => mine.mutate({ r, stopped: !r.mine.stopped }) }] : []),
                      ...(r.can_edit
                        ? [
                            { separator: true as const },
                            { label: "Delete", icon: "trash" as const, danger: true, onSelect: async () => (await confirm({ title: `Delete ${r.name}?`, body: "It won't be emailed anymore. The figures in Metrics stay as they are.", confirmLabel: "Delete", danger: true })) && remove.mutate(r) },
                          ]
                        : []),
                    ]}
                  />
                </div>
              </li>
            );
          })}
        </ul>
        <p className={own.note}>Save a view from any tab with Save view. More (…) has Send now, Edit, Stop emailing it to me and Delete, as far as you can use them. Emails go at {REPORT_SEND_HOUR}am your time.</p>
      </section>
      {showing ? (
        <MailPreview reports={emailed} chosen={showing} onChoose={setChosen} />
      ) : (
        <section aria-labelledby="saved-inbox">
          <Head id="saved-inbox" title="What lands in their inbox" />
          <p className={own.none}>None of these is emailed to anyone yet. Edit one and choose who gets it to see its email here.</p>
        </section>
      )}
      {editing && <ReportDialog scope={editing} report={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}
