import { visitPrice } from "@crewtavo/core/promos";
import { profitAlertPercent } from "@crewtavo/core/reports";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useDeferredValue, useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Button, cx } from "@/components/ui/Button";
import { choose, confirm } from "@/components/ui/Confirm";
import { Dialog } from "@/components/ui/Dialog";
import { Field, FormError } from "@/components/ui/Field";
import { Icon, type IconName } from "@/components/ui/Icon";
import { InboxGroup, InboxList, InboxRow, ListFoot, RowPerson, type GroupTone } from "@/components/ui/InboxList";
import { Menu } from "@/components/ui/Menu";
import { PageHeader } from "@/components/ui/PageHeader";
import { archiveWithUndo, SelectionBar, useSelection } from "@/components/ui/Selection";
import { InboxPageSkeleton } from "@/components/ui/Skeleton";
import { EmptyState, ErrorState } from "@/components/ui/States";
import { EntityStatus } from "@/components/ui/StatusPill";
import { FilterTabs, SearchField, Toolbar } from "@/components/ui/Toolbar";
import { api, searchTerm, supabase, unwrap } from "@/lib/api";
import { BULK_CHUNK, bulkOutcome, inChunks, reportBulk, type BulkResult, type BulkWords } from "@/lib/bulk";
import { errorMessage } from "@/lib/errors";
import { addDaysIso, dateIn, formatDay, formatMoney, formatTime, todayIn } from "@/lib/format";
import { titleOrClientFilter, useStatusCounts } from "@/lib/listing";
import { firstRows } from "@/lib/paging";
import { can, hasRole, useSession } from "@/lib/session";
import { toast } from "@/lib/toast";
import { useSchedulingRights } from "../schedule/myCrews";
import { snowJobs } from "../snow/snowData";
import { ChangePricesDialog } from "./ChangePricesDialog";
import { NewJobDialog, useCrews } from "./JobDialogs";
import styles from "./jobs.module.css";
import { Select } from "@/components/ui/Select";
import { msg, t } from "@/lib/i18n";

/**
 * Each tab's job_state values: an active job's is late, today, upcoming, unscheduled or paused, another
 * job's is its status. Late, Today, Upcoming and Unscheduled are Active's groups, so each is a tab of
 * its own only while a link opens it (?status=late).
 */
const FILTERS = [
  { key: "active", label: msg("Active"), states: ["late", "today", "upcoming", "unscheduled"] },
  { key: "late", label: msg("Late"), states: ["late"] },
  { key: "today", label: msg("Today"), states: ["today"] },
  { key: "upcoming", label: msg("Upcoming"), states: ["upcoming"] },
  { key: "unscheduled", label: msg("Unscheduled"), states: ["unscheduled"] },
  { key: "invoice", label: msg("Requires invoicing"), states: ["requires_invoicing"] },
  { key: "paused", label: msg("Paused"), states: ["paused"] },
  { key: "completed", label: msg("Completed"), states: ["completed"] },
  { key: "archived", label: msg("Archived"), states: ["archived"] },
] as const;
type FilterKey = (typeof FILTERS)[number]["key"];
/** Active's groups, shown as tabs only when picked. */
const IN_ACTIVE = new Set<FilterKey>(["late", "today", "upcoming", "unscheduled"]);
/** Lists that only grow: their tabs go without a count. */
const UNCOUNTED = new Set<FilterKey>(["completed", "archived"]);
const KINDS = [
  { value: "", label: msg("One-off and recurring") },
  { value: "one_off", label: msg("One-off only") },
  { value: "recurring", label: msg("Recurring only") },
] as const;
type Kind = (typeof KINDS)[number]["value"];
const JOB_COLUMNS = "id, number, title, job_state, kind, default_crew_id, pricing, invoice_schedule, paused_at, resume_on, financials:job_financials(contract_total), lines:job_line_items(quantity, unit_price, discount_billing), client:clients(display_name), property:properties(line1, city), visits(id, status, scheduled_on, starts_at, crew_id, series_day, series_total)";
const BELOW_COLUMNS = "profit_alert:job_profit_alerts!inner(below)";
/** Below your margin lists jobs in every state but archived. */
const BELOW_STATES = FILTERS.filter((f) => f.key !== "active" && f.key !== "archived").flatMap((f) => f.states);
/** How many jobs the list shows at first, and how many more each "Load more" brings. */
const PAGE = 200;

/**
 * The first `limit` jobs in some states, newest first, and how many there are in all (`total`).
 * `term` narrows them to a job number, or a title or client that has it; `kind` to one-off or recurring.
 */
export async function loadJobs({ companyId, states, kind, term, below = false }: { companyId: string; states: readonly string[]; kind: "" | "one_off" | "recurring"; term: string; below?: boolean }, limit: number) {
  const match = term && !/^\d+$/.test(term) ? await titleOrClientFilter(companyId, term) : null;
  // Below your margin: only the jobs the hourly profit check last found below the company's line.
  const columns = (below ? `${JOB_COLUMNS}, ${BELOW_COLUMNS}` : JOB_COLUMNS) as typeof JOB_COLUMNS;
  const { rows, total } = await firstRows(
    () => {
      let q = supabase()
        .from("jobs")
        .select(columns, { count: "exact" })
        .eq("company_id", companyId)
        .in("job_state", [...(below ? BELOW_STATES : states)]);
      if (below) q = q.eq("profit_alert.below" as "id", true as never);
      if (kind) q = q.eq("kind", kind);
      if (term) q = match ? q.or(match) : q.eq("number", Number(term));
      return q;
    },
    limit,
    { order: { column: "created_at", ascending: false } },
  );
  return { rows, total: total ?? rows.length };
}

/** What an empty filter says, in the filter's own words. */
const EMPTY_TITLES: Record<FilterKey, string> = {
  active: msg("No active jobs"), late: msg("No late jobs"), today: msg("No jobs today"), upcoming: msg("No upcoming jobs"), unscheduled: msg("No unscheduled jobs"),
  paused: msg("No paused jobs"), invoice: msg("No jobs to invoice"), completed: msg("No completed jobs"), archived: msg("No archived jobs"),
};

/** What a row needs of a job to say where it stands. */
export interface ListedJob {
  kind: string;
  job_state: string | null;
  paused_at?: string | null;
  resume_on?: string | null;
  visits: ReadonlyArray<{ status: string; scheduled_on: string | null; starts_at?: string | null; series_day?: number | null; series_total?: number | null }>;
}

const OPEN = (v: { status: string }) => v.status !== "completed" && v.status !== "cancelled";
const day = (date: string) => formatDay(`${date}T12:00:00`);
const byDay = <V extends { scheduled_on: string | null; starts_at?: string | null }>(a: V, b: V) => (a.scheduled_on ?? "").localeCompare(b.scheduled_on ?? "") || (a.starts_at ?? "").localeCompare(b.starts_at ?? "");

/**
 * Where a job stands, as its row says it: when (the visit it's late on, today's time, the next day,
 * or not on the calendar; a paused job's day back), how many visits are done, and how many are overdue.
 */

type Sentences = NonNullable<BulkWords["sentences"]>;

/** What was done to jobs, said as whole sentences (lib/bulk.ts), in the English bulkOutcome always said. */
const JOB_SENTENCES: Record<"resumed" | "archived" | "paused", Sentences> = {
  resumed: {
    done: (n) => t.plural(n, { one: "{count} job resumed", other: "{count} jobs resumed" }),
    notDone: (n) => t.plural(n, { one: "{count} job not resumed", other: "{count} jobs not resumed" }),
    someDone: (n, failed) => t.plural(n, { one: "{count} job resumed, {failed} not", other: "{count} jobs resumed, {failed} not" }, { failed }),
    ofNotDone: (failed, n) => t.plural(n, { one: "{failed} of {count} job not resumed", other: "{failed} of {count} jobs not resumed" }, { failed }),
  },
  archived: {
    done: (n) => t.plural(n, { one: "{count} job archived", other: "{count} jobs archived" }),
    notDone: (n) => t.plural(n, { one: "{count} job not archived", other: "{count} jobs not archived" }),
    someDone: (n, failed) => t.plural(n, { one: "{count} job archived, {failed} not", other: "{count} jobs archived, {failed} not" }, { failed }),
    ofNotDone: (failed, n) => t.plural(n, { one: "{failed} of {count} job not archived", other: "{failed} of {count} jobs not archived" }, { failed }),
  },
  paused: {
    done: (n) => t.plural(n, { one: "{count} job paused", other: "{count} jobs paused" }),
    notDone: (n) => t.plural(n, { one: "{count} job not paused", other: "{count} jobs not paused" }),
    someDone: (n, failed) => t.plural(n, { one: "{count} job paused, {failed} not", other: "{count} jobs paused, {failed} not" }, { failed }),
    ofNotDone: (failed, n) => t.plural(n, { one: "{failed} of {count} job not paused", other: "{failed} of {count} jobs not paused" }, { failed }),
  },
};

/** Jobs given a crew, or left without one, as whole sentences. */
const crewSentences = (crew: string | null): Sentences =>
  crew
    ? {
        done: (n) => t.plural(n, { one: "{count} job assigned to {crew}", other: "{count} jobs assigned to {crew}" }, { crew }),
        notDone: (n) => t.plural(n, { one: "{count} job not assigned to {crew}", other: "{count} jobs not assigned to {crew}" }, { crew }),
        someDone: (n, failed) => t.plural(n, { one: "{count} job assigned to {crew}, {failed} not", other: "{count} jobs assigned to {crew}, {failed} not" }, { crew, failed }),
        ofNotDone: (failed, n) => t.plural(n, { one: "{failed} of {count} job not assigned to {crew}", other: "{failed} of {count} jobs not assigned to {crew}" }, { crew, failed }),
      }
    : {
        done: (n) => t.plural(n, { one: "{count} job unassigned", other: "{count} jobs unassigned" }),
        notDone: (n) => t.plural(n, { one: "{count} job not unassigned", other: "{count} jobs not unassigned" }),
        someDone: (n, failed) => t.plural(n, { one: "{count} job unassigned, {failed} not", other: "{count} jobs unassigned, {failed} not" }, { failed }),
        ofNotDone: (failed, n) => t.plural(n, { one: "{failed} of {count} job not unassigned", other: "{failed} of {count} jobs not unassigned" }, { failed }),
      };

export function jobProgress(j: ListedJob, today: string, timeZone: string): { when: string | null; part: string | null; done: number; total: number; overdue: number; sortKey: string } {
  const open = j.visits.filter(OPEN).filter((v) => v.scheduled_on).sort(byDay);
  const late = open.filter((v) => v.scheduled_on! < today);
  const next = open.find((v) => v.scheduled_on! >= today);
  const done = j.visits.filter((v) => v.status === "completed");
  const last = [...done].sort(byDay).at(-1);
  const series = (v: typeof next) => (v?.series_total && v.series_total > 1 ? t("day {day} of {total}", { day: v.series_day ?? 1, total: v.series_total }) : null);
  const base = { done: done.length, total: j.visits.length, overdue: late.length, part: null };
  switch (j.job_state) {
    case "late":
      return { ...base, when: late[0] ? t("Was due {day}", { day: day(late[0].scheduled_on!) }) : null, sortKey: late[0]?.scheduled_on ?? "" };
    case "today":
      return { ...base, when: next?.starts_at ? t("Today, {time}", { time: formatTime(next.starts_at, timeZone) }) : t("Today"), part: series(next), sortKey: next?.starts_at ?? "" };
    case "upcoming":
      return { ...base, when: next?.scheduled_on ? day(next.scheduled_on) : null, part: series(next), sortKey: `${next?.scheduled_on ?? ""}${next?.starts_at ?? ""}` };
    case "unscheduled":
      return { ...base, when: t("Not on the calendar"), sortKey: "" };
    case "paused":
      return { ...base, when: j.resume_on ? t("Resumes {day}", { day: day(j.resume_on) }) : j.paused_at ? t("Paused since {day}", { day: day(dateIn(j.paused_at, timeZone)) }) : null, sortKey: "" };
    default:
      return { ...base, when: last?.scheduled_on ? t("Last visit {day}", { day: day(last.scheduled_on) }) : null, sortKey: "" };
  }
}

/** The groups, what each needs first: late in red, then today, upcoming and unscheduled (amber: nobody has booked it), then the rest by state. */
const GROUPS: Array<{ state: string; label: string; tone?: GroupTone; icon?: IconName; byWhen?: boolean }> = [
  { state: "late", label: msg("Late"), tone: "danger", icon: "clock", byWhen: true },
  { state: "today", label: msg("Today"), byWhen: true },
  { state: "upcoming", label: msg("Upcoming"), byWhen: true },
  { state: "unscheduled", label: msg("Unscheduled"), tone: "warning", icon: "calendar" },
  { state: "requires_invoicing", label: msg("Requires invoicing"), tone: "good", icon: "invoice" },
  { state: "paused", label: msg("Paused") },
  { state: "completed", label: msg("Completed") },
  { state: "archived", label: msg("Archived") },
];
const ACTIVE_STATES = new Set(["late", "today", "upcoming", "unscheduled"]);

export type JobGroup<J> = { key: string; label?: string; tone?: GroupTone; icon?: IconName; rows: J[] };

/**
 * A list's jobs grouped by state, what needs doing first (GROUPS), the dated groups soonest first and
 * the rest in the list's order. One group of a single other state (a Completed tab) needs no heading.
 */
export function groupJobs<J extends ListedJob>(rows: readonly J[], today: string, timeZone: string): JobGroup<J>[] {
  const groups = GROUPS.map((g) => {
    const mine = rows.filter((j) => (j.job_state ?? "") === g.state);
    const sorted = g.byWhen ? mine.map((j) => [jobProgress(j, today, timeZone).sortKey, j] as const).sort((a, b) => a[0].localeCompare(b[0])).map(([, j]) => j) : mine;
    return { key: g.state, label: t(g.label), tone: g.tone, icon: g.icon, rows: sorted };
  }).filter((g) => g.rows.length);
  // A state the list doesn't know yet keeps its rows, at the end.
  const other = rows.filter((j) => !GROUPS.some((g) => g.state === j.job_state));
  if (other.length) groups.push({ key: "other", label: t("Other"), tone: undefined, icon: undefined, rows: [...other] });
  if (groups.length === 1 && !ACTIVE_STATES.has(groups[0]!.key)) return [{ key: groups[0]!.key, rows: groups[0]!.rows }];
  return groups;
}

export function JobsPage() {
  const session = useSession();
  const { company } = session;
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [filter, setFilter] = useState<FilterKey>(() => (FILTERS.find((x) => x.key === params.get("status"))?.key as FilterKey | undefined) ?? "active");
  const [kind, setKind] = useState<Kind>("");
  const [search, setSearch] = useState("");
  const term = useDeferredValue(searchTerm(search));
  const states = FILTERS.find((f) => f.key === filter)!.states;
  const canSell = hasRole(session, "admin", "office", "estimator") && can(session, "sales");
  const counts = useStatusCounts("jobs", company.id, Object.fromEntries(FILTERS.map((f) => [f.key, f.states])), "job_state");
  const today = todayIn(company.timezone);
  const queryClient = useQueryClient();
  const crews = useCrews();
  const [assigning, setAssigning] = useState(false);
  const [pausing, setPausing] = useState(false);
  const canDispatch = useSchedulingRights().canDispatch;
  // Change prices across repeating jobs: the office with Quotes and sales (the database checks the same).
  const canChangePrices = hasRole(session, "admin", "office") && can(session, "sales");
  const [pricing, setPricing] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  // Below your margin: for the people who see job costs, while the company has a profit line.
  const seesMargins = hasRole(session, "admin", "office") && can(session, "job_costs") && profitAlertPercent(company.settings) !== null;
  const [below, setBelow] = useState(() => params.get("margin") === "below");
  const showBelow = seesMargins && below;
  // The note after the margin changes links here, maybe from the Jobs page itself.
  useEffect(() => { if (params.get("margin") === "below") setBelow(true); }, [params]);
  useEffect(() => setLimit(PAGE), [filter, kind, term, showBelow]);
  const belowCount = useQuery({
    queryKey: ["jobs", company.id, "below-margin"],
    enabled: seesMargins,
    queryFn: async () => {
      const { count, error } = await supabase().from("job_profit_alerts").select("job_id, job:jobs!inner(status)", { count: "exact", head: true }).eq("company_id", company.id).eq("below", true).neq("job.status", "archived");
      if (error) throw error;
      return count ?? 0;
    },
  });
  const pickFilter = (key: FilterKey | "below") => {
    if (key === "below") return setBelow(true);
    setFilter(key);
    setBelow(false);
  };

  const listKey = ["jobs", company.id, showBelow ? "below" : filter, kind, term, limit];
  const jobs = useQuery({
    queryKey: listKey,
    placeholderData: keepPreviousData,
    queryFn: () => loadJobs({ companyId: company.id, states, kind, term, below: showBelow }, limit),
  });

  // Picking several: archiving them, pausing and resuming them, and setting their crew, as a job's menu and details do.
  // A phone's boxes show only in the selection bar's Select mode (Selection.tsx).
  const selection = useSelection(canSell ? (jobs.data?.rows ?? []).map((j) => j.id) : [], `${showBelow ? "below" : filter}|${kind}|${term}`);

  if (jobs.isPending) return <InboxPageSkeleton tabs={5} groups={3} />;
  const rows = jobs.data?.rows ?? [];
  const total = jobs.data?.total ?? 0;
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["jobs", company.id] });
  // Of the picked: the repeating jobs that are active, which can pause, and the ones paused, which can resume.
  const picked = rows.filter((j) => selection.has(j.id));
  const canPause = picked.filter((j) => j.kind === "recurring" && (FILTERS[0].states as readonly string[]).includes(j.job_state ?? ""));
  const paused = picked.filter((j) => j.job_state === "paused");
  /** The picked jobs that are paused start again, as Resume job on each one's page. */
  const resume = async () => {
    const numbers = new Map(paused.map((j) => [j.id, j.number]));
    if (!(await confirm({ title: t.plural(paused.length, { one: "Resume {count} job?", other: "Resume {count} jobs?" }), body: t("Their visits go back on the schedule from today."), confirmLabel: t("Resume") }))) return;
    selection.clear();
    const result = await inChunks([...numbers.keys()], async (chunk) => unwrap(await supabase().from("jobs").update({ paused_at: null }).in("id", chunk).not("paused_at", "is", null).select("id")).map((j) => j.id));
    if (canDispatch) await remakeVisits(result.done);
    reportBulk(result, { verb: "resumed", one: "job", many: "jobs", name: (id) => `#${numbers.get(id) ?? "?"}`, sentences: JOB_SENTENCES.resumed }, { tone: "job" });
    void refresh();
  };
  const archive = () => {
    const ids = selection.ids;
    const numbers = new Map(rows.map((j) => [j.id, j.number]));
    // No question first: they go at once with Undo. What it does to the schedule is said on the toast.
    const repeating = picked.filter((j) => j.kind === "recurring").length;
    selection.clear();
    archiveWithUndo<{ rows: typeof rows; total: number }>({
      key: listKey,
      ids,
      title: t.plural(ids.length, { one: "{count} job archived", other: "{count} jobs archived" }),
      description: repeating ? t.plural(repeating, { one: "A repeating job's upcoming visits come off the schedule.", other: "{count} repeating jobs' upcoming visits come off the schedule." }) : undefined,
      tone: "job",
      // Only the Archived tab shows archived jobs, and Archive isn't offered there.
      hide: (d, gone) => ({ rows: d.rows.filter((j) => !gone.has(j.id)), total: d.total - d.rows.filter((j) => gone.has(j.id)).length }),
      write: async (chunk) => unwrap(await supabase().from("jobs").update({ status: "archived" }).in("id", chunk).neq("status", "archived").select("id")).map((j) => j.id),
      words: { verb: "archived", one: "job", many: "jobs", name: (id) => `#${numbers.get(id) ?? "?"}`, sentences: JOB_SENTENCES.archived },
      refresh,
    });
  };
  const kindLabel = t(KINDS.find((k) => k.value === kind)!.label);
  const crewName = (id: string | null) => crews.data?.find((c) => c.id === id)?.name ?? null;
  /** Who's on it: the crews of its visits still to do, or its own crew. */
  const crewsOf = (j: (typeof rows)[number]) => {
    const names = [...new Set(j.visits.filter((v) => OPEN(v) && v.crew_id).map((v) => crewName(v.crew_id)))].filter((n): n is string => Boolean(n));
    const own = crewName(j.default_crew_id);
    return names.length ? names : own ? [own] : [];
  };
  
  return (
    <>
      <PageHeader
        title={t("Jobs")}
        actions={
          <>
            {canChangePrices && <Button icon="dollar" onClick={() => setPricing(true)}>{t("Change prices")}</Button>}
            {canSell && <Button variant="primary" icon="plus" onClick={() => setParams({ new: "1" }, { replace: true })}>{t("New job")}</Button>}
          </>
        }
      />
      <Toolbar
        filters={
          <FilterTabs<FilterKey | "below">
            label={t("Filter jobs")}
            value={showBelow ? "below" : filter}
            onChange={pickFilter}
            options={[
              ...FILTERS.map((f) => ({ value: f.key, label: t(f.label), count: counts.data && !UNCOUNTED.has(f.key) ? counts.data[f.key] : undefined, hidden: IN_ACTIVE.has(f.key) && (filter !== f.key || showBelow) })),
              // Jobs the hourly profit check found below the company's line, in any state but archived.
              { value: "below" as const, label: t("Below your margin"), count: belowCount.data, hidden: !seesMargins || !(showBelow || (belowCount.data ?? 0) > 0) },
            ]}
          />
        }
        search={<SearchField value={search} onChange={setSearch} placeholder={t("Search title, client or #")} label={t("Search jobs")} />}
        tools={
          <Menu
            items={KINDS.map((k) => ({ label: t(k.label), checked: kind === k.value, onSelect: () => setKind(k.value) }))}
            align="end"
            label={t("Job type: {kind}", { kind: kindLabel })}
            title={t("Job type")}
            triggerClassName={cx("btn btn-sm btn-ghost toolbar-btn", kind && "is-on")}
            trigger={<><Icon name="filter" size={15} /><span className="toolbar-btn-text">{kindLabel}</span></>}
          />
        }
      />
      {jobs.error && !jobs.data ? (
        <ErrorState error={jobs.error} onRetry={() => jobs.refetch()} />
      ) : rows.length === 0 ? (
        term || kind ? (
          <EmptyState icon="search" title={t("No jobs match")} action={<Button onClick={() => { setSearch(""); setKind(""); }}>{t("Clear filters")}</Button>} />
        ) : showBelow ? (
          <EmptyState icon="job" title={t("No jobs below your margin")} />
        ) : (
          // New job is the page header's green button, so the empty state points to quotes instead of repeating it.
          <EmptyState icon="job" title={t(EMPTY_TITLES[filter])} action={canSell && filter === "active" && <Link className="btn" to="/quotes">{t("Go to quotes")}</Link>}>
            {filter !== "active" ? null : canSell ? t("Jobs come from approved quotes. For work that doesn't need one, create the job directly with New job.") : t("Jobs come from approved quotes.")}
          </EmptyState>
        )
      ) : (
        <>
          {canSell && (
            <SelectionBar selection={selection} noun="jobs" always>
              <Button size="sm" icon="users" onClick={() => setAssigning(true)}>{t("Assign crew")}</Button>
              {canPause.length > 0 && <Button size="sm" icon="pause" onClick={() => setPausing(true)}>{t("Pause")}</Button>}
              {paused.length > 0 && <Button size="sm" icon="play" onClick={() => void resume()}>{t("Resume")}</Button>}
              {filter !== "archived" && <Button size="sm" icon="archive" onClick={archive}>{t("Archive")}</Button>}
            </SelectionBar>
          )}
          <InboxList
            label={t("Jobs")}
            className="il-plain"
            stale={jobs.isPlaceholderData}
            foot={
              <ListFoot more={rows.length < total ? { onClick: () => setLimit((l) => l + PAGE), loading: jobs.isFetching } : undefined}>
                {rows.length < total ? t("Showing {shown} of {total}", { shown: rows.length, total }) : filter === "active" && !showBelow ? t.plural(rows.length, { one: "{count} active job", other: "{count} active jobs" }) : t.plural(rows.length, { one: "{count} job", other: "{count} jobs" })}
              </ListFoot>
            }
          >
            {groupJobs(rows, today, company.timezone).map((g) => (
              <InboxGroup key={g.key} label={g.label} count={g.label ? g.rows.length : undefined} tone={g.tone} icon={g.icon} end={g.key === "today" && <Link to="/schedule">{t("Open schedule")}</Link>}>
                {g.rows.map((j) => {
                  const p = jobProgress(j, today, company.timezone);
                  const active = ACTIVE_STATES.has(j.job_state ?? "");
                  const on = active ? crewsOf(j) : [];
                  // A late job with several visits: how many are overdue, the row's one red words.
                  const overdue = j.job_state === "late" && p.total > 1 && p.overdue > 0 ? t.plural(p.overdue, { one: "{count} overdue", other: "{count} overdue" }) : null;
                  return (
                    <InboxRow
                      key={j.id}
                      to={`/jobs/${j.id}`}
                      title={j.client?.display_name ?? j.title}
                      number={j.number}
                      subject={j.client ? j.title : undefined}
                      badge={j.kind === "recurring" ? <span className={cx("tag", styles.recurring)}>{t("Recurring")}</span> : undefined}
                      selection={canSell ? selection : undefined}
                      id={j.id}
                      selectLabel={t("Select job #{number}", { number: j.number })}
                      meta={[
                        // A mixed list (Below your margin) says each job's state; a grouped one says it in the heading.
                        showBelow && <EntityStatus kind="job" status={j.job_state ?? "active"} />,
                        // Overdue visits: last on a desktop ("Was due Wed, Nov 4 · 2 of 7 done · 3 overdue"); first on
                        // a phone, where they stand for the day it was due, so the line fits (Mobile-Sales.dc.html).
                        overdue && <span className={cx(styles.overdue, styles.phoneOnly)}>{overdue}</span>,
                        p.when && <span className={cx(styles.when, overdue && styles.wideOnly)}><Icon name={j.job_state === "paused" ? "pause" : "calendar"} size={13} />{p.when}</span>,
                        p.part,
                        // A phone keeps the day of a multi-day visit ("day 1 of 2") over the count, so the line fits.
                        p.total > 1 && (p.part ? <span className={styles.wideOnly}>{t("{done} of {total} done", { done: p.done, total: p.total })}</span> : t("{done} of {total} done", { done: p.done, total: p.total })),
                        overdue && <span className={cx(styles.overdue, styles.wideOnly)}>{overdue}</span>,
                      ]}
                      aside={
                        (canSell || active) && (
                          <>
                            {/* A visit's price: a once-per-job promo code comes off the first invoice only, not every visit. A fixed price is the plan's. */}
                            {canSell && (j.kind === "recurring" && j.pricing === "fixed" ? <span className="il-money">{formatMoney(j.financials?.contract_total ?? 0)}{j.invoice_schedule === "monthly" && <span className={styles.per}>{t("/month")}</span>}</span>
                              : j.kind === "recurring" ? <span className="il-money">{formatMoney(visitPrice(j.financials?.contract_total, j.lines))}<span className={styles.per}>{t("/visit")}</span></span>
                                : <span className="il-money">{formatMoney(j.financials?.contract_total ?? 0)}</span>)}
                            {active && (on.length ? <span className="il-people">{on.slice(0, 3).map((n) => <RowPerson key={n} name={n} />)}</span> : <span className="il-sub" data-tone="warning">{t("No crew yet")}</span>)}
                          </>
                        )
                      }
                    />
                  );
                })}
              </InboxGroup>
            ))}
          </InboxList>
        </>
      )}
      <NewJobDialog open={params.get("new") === "1"} onClose={() => setParams({}, { replace: true })} onCreated={(id) => navigate(`/jobs/${id}`)} />
      {pricing && <ChangePricesDialog picked={selection.ids} onClose={() => setPricing(false)} onChanged={() => void refresh()} />}
      {pausing && (
        <PauseJobsDialog
          jobs={canPause}
          left={picked.length - canPause.length}
          canSchedule={canDispatch}
          onClose={() => setPausing(false)}
          onDone={() => {
            setPausing(false);
            selection.clear();
            void refresh();
          }}
        />
      )}
      {assigning && (
        <AssignCrewDialog
          jobs={rows.filter((j) => selection.has(j.id))}
          onClose={() => setAssigning(false)}
          onDone={() => {
            setAssigning(false);
            selection.clear();
            void refresh();
          }}
        />
      )}
    </>
  );
}

/** Upcoming visits refreshed at once: each is one call that works out the job's whole schedule. */
const VISIT_CALLS = 4;

/** These jobs' visits brought in line with their schedules now (generate-visits). One that fails is left to the nightly run, which does the same. */
async function remakeVisits(jobIds: readonly string[]) {
  for (let i = 0; i < jobIds.length; i += VISIT_CALLS) await Promise.allSettled(jobIds.slice(i, i + VISIT_CALLS).map((id) => api.post(`/jobs/${id}/generate-visits`)));
}

/**
 * Pause the picked jobs at once (the mowing season is over), as Pause job on each one's page:
 * upcoming visits come off and nothing is made or billed until they resume, by hand or on the day
 * given. `jobs` are the picked ones that can pause, repeating and active; `left` how many picked
 * can't. Snow customers among them are left out: Snow doesn't check a paused job, which is rarely
 * what ending a season means, so one of those is paused from its own page, where it says so.
 */
function PauseJobsDialog({ jobs, left, canSchedule, onClose, onDone }: { jobs: Array<{ id: string; number: number | null }>; left: number; canSchedule: boolean; onClose: () => void; onDone: () => void }) {
  const { company } = useSession();
  const tomorrow = addDaysIso(todayIn(company.timezone), 1);
  const [resumeOn, setResumeOn] = useState("");
  const name = (id: string) => `#${jobs.find((j) => j.id === id)?.number ?? "?"}`;
  const snow = useQuery({ queryKey: ["snow", company.id, "jobs", jobs.map((j) => j.id)], queryFn: () => snowJobs(jobs.map((j) => j.id)) });
  const kept = jobs.filter((j) => snow.data?.has(j.id));
  const going = jobs.filter((j) => !snow.data?.has(j.id));
  const pause = useMutation({
    meta: { inline: true },
    mutationFn: async () => {
      const result = await inChunks(going.map((j) => j.id), async (chunk) =>
        unwrap(await supabase().from("jobs").update({ paused_at: new Date().toISOString(), resume_on: resumeOn || null }).in("id", chunk).eq("kind", "recurring").eq("status", "active").is("paused_at", null).select("id")).map((j) => j.id));
      // Without the right to schedule the team, the nightly run takes the visits off.
      if (canSchedule) await remakeVisits(result.done);
      return result;
    },
    onSuccess: (result) => {
      reportBulk(result, { verb: "paused", one: "job", many: "jobs", name, sentences: JOB_SENTENCES.paused }, { tone: "job" });
      onDone();
    },
  });
  return (
    <Dialog open onClose={onClose} title={t("Pause jobs")} description={t("Upcoming visits come off the schedule, and no visits, monthly invoices or plan charges are made while they're paused. Visits with work logged stay.")}>
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); if (snow.data && going.length) pause.mutate(); }}>
        <Field label={t("Resume on")} optional hint={t("The day they start again by themselves, like the first day of next season. Leave it empty to resume them yourself.")}>
          <input className="input" type="date" value={resumeOn} min={tomorrow} onChange={(e) => setResumeOn(e.target.value)} />
        </Field>
        {kept.length > 0 && (
          <div className="callout callout-warning" role="status">
            <Icon name="snow" size={16} />
            <div className="grow">
            {kept.length === 1 ? t("Job {name} is a snow customer and is left out.", { name: name(kept[0]!.id) }) : kept.length > 5 ? t("{count} snow customers are left out ({names} and {more} more).", { count: kept.length, names: kept.slice(0, 5).map((j) => name(j.id)).join(", "), more: kept.length - 5 }) : t("{count} snow customers are left out ({names}).", { count: kept.length, names: kept.slice(0, 5).map((j) => name(j.id)).join(", ") })} {t("Snow doesn't check a paused job. To pause one anyway, use Pause job on its own page.")}
            </div>
          </div>
        )}
        {left > 0 && <span className="muted small" role="status">{t.plural(left, { one: "{count} job picked isn't paused: only repeating jobs that are active can be.", other: "{count} jobs picked aren't paused: only repeating jobs that are active can be." })}</span>}
        <FormError error={pause.error ?? snow.error} />
        <div className="form-actions">
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" variant="primary" icon="pause" loading={pause.isPending} disabled={!snow.data || !going.length}>
            {snow.data && !going.length ? t("Nothing to pause") : t.plural(snow.data ? going.length : jobs.length, { one: "Pause {count} job", other: "Pause {count} jobs" })}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/**
 * One crew for the picked jobs (default_crew_id), as a job's details set it. A recurring job's
 * visits already on the schedule keep their crew unless the office says to change them too (the
 * question the details dialog asks), and then the server moves them (generate-visits, upcoming).
 */
function AssignCrewDialog({ jobs, onClose, onDone }: { jobs: Array<{ id: string; number: number | null; kind: string; default_crew_id: string | null }>; onClose: () => void; onDone: () => void }) {
  const { company } = useSession();
  const crews = useCrews();
  // "" until one is chosen, so nothing is taken off its crew by accident; "none" for No crew.
  const [crewId, setCrewId] = useState("");
  const target = crewId === "none" ? null : crewId;
  // Only those it changes: a job on that crew already stays as it is.
  const changing = crewId ? jobs.filter((j) => j.default_crew_id !== target) : [];
  const crewName = crews.data?.find((c) => c.id === target)?.name;
  const assign = useMutation({
    meta: { inline: true },
    mutationFn: async () => {
      const today = todayIn(company.timezone);
      const recurring = changing.filter((j) => j.kind === "recurring").map((j) => j.id);
      let count = 0;
      for (let i = 0; i < recurring.length; i += BULK_CHUNK) {
        const { count: n, error } = await supabase()
          .from("visits")
          .select("id", { count: "exact", head: true })
          .in("job_id", recurring.slice(i, i + BULK_CHUNK))
          .eq("status", "scheduled")
          .not("recurrence_key", "is", null)
          .gte("scheduled_on", today);
        if (error) throw error;
        count += n ?? 0;
      }
      // Both buttons go ahead; closing the question (Escape, the X) changes nothing, as in the details dialog.
      let upcoming = false;
      if (count) {
        const one = count === 1;
        const choice = await choose({
          title: one ? t("Change the upcoming visit too?") : t("Change the {count} upcoming visits too?", { count }),
          body: crewName
            ? one ? t("It's already on the schedule with the old crew. Change it too, and it goes to {crew}. Visits that are done or started stay as they are.", { crew: crewName }) : t("They're already on the schedule with the old crew. Change them too, and they go to {crew}. Visits that are done or started stay as they are.", { crew: crewName })
            : one ? t("It's already on the schedule with the old crew. Change it too, and it has no crew. Visits that are done or started stay as they are.") : t("They're already on the schedule with the old crew. Change them too, and they have no crew. Visits that are done or started stay as they are."),
          confirmLabel: one ? t("Change it too") : t("Change them too"),
          cancelLabel: t("Only new visits"),
        });
        if (choice === null) return null;
        upcoming = choice;
      }
      const result = await inChunks(changing.map((j) => j.id), async (chunk) => unwrap(await supabase().from("jobs").update({ default_crew_id: target }).in("id", chunk).select("id")).map((j) => j.id));
      const visits: BulkResult = { done: [], failed: [] };
      const moved = upcoming ? recurring.filter((id) => result.done.includes(id)) : [];
      for (let i = 0; i < moved.length; i += VISIT_CALLS) {
        await Promise.all(
          moved.slice(i, i + VISIT_CALLS).map((id) =>
            api.post(`/jobs/${id}/generate-visits`, { upcoming: true }).then(
              () => visits.done.push(id),
              (error) => visits.failed.push({ id, reason: errorMessage(error) }),
            ),
          ),
        );
      }
      return { result, visits };
    },
    onSuccess: (r) => {
      if (!r) return;
      const numbers = new Map(jobs.map((j) => [j.id, j.number]));
      const name = (id: string) => `#${numbers.get(id) ?? "?"}`;
      // The sentences say it whole, with the crew's name; the verb is only bulk.ts's fallback.
      reportBulk(r.result, { verb: crewName ? "assigned" : "unassigned", one: "job", many: "jobs", name, sentences: crewSentences(crewName || null) }, { tone: "job" });
      // The crew is set either way; say which jobs' visits kept the old one, and why.
      const visits = bulkOutcome(r.visits, { verb: "changed", one: "job", many: "jobs", name }, true);
      if (visits) toast.warning(t.plural(r.visits.failed.length, { one: "Upcoming visits kept the old crew on {count} job", other: "Upcoming visits kept the old crew on {count} jobs" }), { description: visits.description, tone: "job" });
      onDone();
    },
  });
  return (
    <Dialog open onClose={onClose} title={t("Assign a crew")} description={t.plural(jobs.length, { one: "For the {count} job picked. New visits go to this crew.", other: "For the {count} jobs picked. New visits go to this crew." })}>
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); if (changing.length) assign.mutate(); }}>
        <Field label={t("Crew")}>
          <Select className="select" value={crewId} onChange={(e) => setCrewId(e.target.value)} required>
            <option value="" disabled>{t("Choose a crew")}</option>
            <option value="none">{t("No crew")}</option>
            {crews.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        </Field>
        {crewId && changing.length < jobs.length && (
          <span className="muted small" role="status">
            {changing.length
              ? target
                ? t.plural(jobs.length - changing.length, { one: "{count} job is on that crew already.", other: "{count} jobs are on that crew already." })
                : t.plural(jobs.length - changing.length, { one: "{count} job is without a crew already.", other: "{count} jobs are without a crew already." })
              : target ? t("They're all on that crew already.") : t("They're all without a crew already.")}
          </span>
        )}
        <FormError error={assign.error ?? crews.error} />
        <div className="form-actions">
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" variant="primary" icon="users" loading={assign.isPending} disabled={!changing.length}>
            {changing.length ? t.plural(changing.length, { one: "Assign to {count} job", other: "Assign to {count} jobs" }) : t("Assign crew")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
