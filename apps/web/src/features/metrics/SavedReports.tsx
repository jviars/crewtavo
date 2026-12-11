/**
 * Metrics → Saved: views kept under a name with their dates and filters, and emailed weekly or
 * monthly at 7am, or now, as a PDF and/or CSVs, to team members who can open Metrics
 * (routes/metrics.ts, services/savedReports.ts; packages/core/src/savedReports.ts has the rules).
 * Everyone who opens Metrics sees them; who saved one, owners and admins change, send and delete it;
 * anyone it's sent to stops their own emails.
 */
import { periodWords, REPORT_WEEKDAYS, SAVED_REPORT_VIEWS, type ReportFormat, type ReportSchedule, type SavedReportView } from "@crewtavo/core/savedReports";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { confirm } from "@/components/ui/Confirm";
import { Dialog } from "@/components/ui/Dialog";
import { Field, FormError } from "@/components/ui/Field";
import { Menu } from "@/components/ui/Menu";
import { RelatedList, RelatedRow } from "@/components/ui/Section";
import { Select } from "@/components/ui/Select";
import { Skeleton } from "@/components/ui/Skeleton";
import { EmptyState, ErrorState } from "@/components/ui/States";
import { StatusPill } from "@/components/ui/StatusPill";
import { api } from "@/lib/api";
import { companyCountry, formatDate } from "@/lib/format";
import { useSession } from "@/lib/session";
import { toast } from "@/lib/toast";
import { calendarWords, PRESETS, shortDate } from "../finance/range";
import type { RangeParams } from "../finance/shared";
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
                    {!p.has_email && <span className={own.quiet}> · no email</span>}
                    {report?.recipients.some((r) => r.user_id === p.user_id && r.stopped) && <span className={own.quiet}> · stopped it</span>}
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

/** Metrics → Saved: the company's saved reports, to open, send, change or stop. */
export function SavedReports() {
  const qc = useQueryClient();
  const { company } = useSession();
  const saved = useSaved();
  const [editing, setEditing] = useState<SavedReport | null>(null);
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
  return (
    <>
      <RelatedList label="Saved reports">
        {reports.map((r) => {
          const people = r.recipients.filter((p) => !p.stopped).map((p) => p.name);
          const stopped = r.recipients.filter((p) => p.stopped).length;
          return (
            <RelatedRow
              key={r.id}
              to={reportLink(r)}
              title={r.name}
              detail={viewLabel(r.view)}
              sub={[
                rangeLabel(r),
                r.schedule_words ?? "Sent when someone sends it",
                people.length ? `To ${names(people)}` : "Nobody on its list",
                ...(stopped ? [`${stopped} stopped it`] : []),
                ...(r.last_sent_at ? [`Last sent ${formatDate(r.last_sent_at)}`] : []),
              ]}
              end={r.mine.on_list && r.mine.stopped ? <StatusPill label="You stopped it" tone="muted" /> : undefined}
              actions={
                <Menu
                  triggerClassName="btn btn-sm btn-ghost btn-icon"
                  label={`Actions for ${r.name}`}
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
              }
            />
          );
        })}
      </RelatedList>
      {editing && <ReportDialog scope={editing} report={editing} onClose={() => setEditing(null)} />}
    </>
  );
}
