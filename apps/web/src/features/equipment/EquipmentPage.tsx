/**
 * Everything the company owns (Equipment-List.dc.html): filters for what's in use, what needs
 * attention, what's in the shop and what's retired, by crew and by search; five figures (in service,
 * overdue, due in 30 days, upkeep this year against last year's by the same date, the share that was
 * repairs); Coming due, a line for each schedule and paper from when it was last done to when it's
 * due, hours and miles dated by how much each machine runs; and the list, grouped needs attention, in
 * the shop, in service and retired, with each machine's crew, meter, what's next and its upkeep this
 * year split into service and repairs. Costs only for those who see them (seesEquipmentCosts). On a
 * phone the list is the app's inbox rows.
 */
import { dueTone, formatMeter } from "@crewtavo/core/equipment";
import { addDays } from "@crewtavo/core/time";
import { useQuery } from "@tanstack/react-query";
import { useDeferredValue, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Button, cx } from "@/components/ui/Button";
import { Icon, type IconName } from "@/components/ui/Icon";
import { InboxGroup, InboxList, InboxRow, ListFoot, type GroupTone } from "@/components/ui/InboxList";
import { Menu } from "@/components/ui/Menu";
import { PageHeader } from "@/components/ui/PageHeader";
import { InboxPageSkeleton, SectionSkeleton } from "@/components/ui/Skeleton";
import { EmptyState, ErrorState } from "@/components/ui/States";
import { Stat, StatStrip } from "@/components/ui/StatStrip";
import { StatusPill } from "@/components/ui/StatusPill";
import { SearchField } from "@/components/ui/Toolbar";
import { searchTerm, supabase, unwrap } from "@/lib/api";
import { formatMoney, formatNumber, todayIn } from "@/lib/format";
import { useSession } from "@/lib/session";
import { ComingDueChart, dayInYear, UpkeepBar } from "./EquipmentCharts";
import { EquipmentDialog } from "./EquipmentDialogs";
import {
  EQUIPMENT_FIELDS,
  groupByEquipment,
  managesEquipment,
  nextUp,
  seesEquipmentCosts,
  useEquipmentDue,
  usePaperwork,
  useReadings,
  useUpkeepCosts,
  type Equipment,
  type NextUp,
} from "./equipmentData";
import { comingDue, upkeepByMachine, upkeepChange, upkeepTotal, usageRate, type MachineUsage, type Reading, type UpkeepSplit } from "./equipmentFigures";
import { useNarrow } from "./useNarrow";
import styles from "./Equipment.module.css";

const FILTERS = [
  { key: "all", label: "In use" },
  { key: "due", label: "Needs attention" },
  { key: "in_shop", label: "In the shop" },
  { key: "retired", label: "Retired" },
] as const;
type FilterKey = (typeof FILTERS)[number]["key"];

/** What an empty filter says, in the filter's own words. */
const EMPTY_TITLES: Record<FilterKey, string> = { all: "Nothing in use", due: "Everything is up to date", in_shop: "Nothing in the shop", retired: "Nothing retired" };

/** Each kind of equipment's mark in the list: a thing, so a rounded square rather than a face. */
export const KIND_ICONS: Record<string, IconName> = { truck: "truck", trailer: "truck", mower: "mower", machine: "gauge", tool: "wrench", other: "package" };

type GroupKey = "attention" | "in_shop" | "active" | "retired";
const GROUPS: Array<{ key: GroupKey; label: string; tone?: GroupTone; icon?: IconName; dot: string }> = [
  { key: "attention", label: "Needs attention", tone: "danger", icon: "alert", dot: "var(--danger)" },
  { key: "in_shop", label: "In the shop", dot: "var(--info)" },
  { key: "active", label: "In service", dot: "var(--job)" },
  { key: "retired", label: "Retired", dot: "var(--text-4)" },
];

/**
 * The list in what-needs-doing order: machines in service with maintenance or paperwork overdue or
 * coming due, then what's in the shop, then the rest in service, then retired. Empty groups are left out.
 */
export function groupEquipment(rows: readonly Equipment[], next: ReadonlyMap<string, Pick<NextUp, "state">>) {
  const groupOf = (e: Equipment): GroupKey => (e.status === "retired" ? "retired" : e.status === "in_shop" ? "in_shop" : (next.get(e.id)?.state ?? "ok") !== "ok" ? "attention" : "active");
  return GROUPS.map((g) => ({ ...g, rows: rows.filter((e) => groupOf(e) === g.key) })).filter((g) => g.rows.length > 0);
}

/** A group longer than this shows its first rows and a line to show the rest. */
const FOLD_AT = 10;
const FOLDED = 8;

/** "48,062 mi", "2,318 h": a meter in the list's narrow column. */
const shortMeter = (value: number | null, meter: Equipment["meter"]) => (value == null || meter === "none" ? null : `${formatNumber(value)} ${meter === "miles" ? "mi" : "h"}`);

/** What's next, as the list says it: "Oil change, 210 miles over", "Registration runs out in 19 days". */
function nextWords(n: NextUp, today: string) {
  if (n.paper) return `${n.name} ${n.paper.days_left != null && n.paper.days_left > 30 && n.paper.expires_on ? `runs out ${dayInYear(n.paper.expires_on, today)}` : n.summary.toLowerCase()}`;
  return `${n.name}, ${n.summary.charAt(0).toLowerCase()}${n.summary.slice(1)}`;
}

/** "the roller and Truck 2", "Truck 2, the paver and 3 more". */
function names(list: readonly string[]) {
  if (list.length <= 2) return list.join(" and ");
  return `${list.slice(0, 2).join(", ")} and ${list.length - 2} more`;
}

type CrewPick = "all" | "none" | string;

export function EquipmentPage() {
  const session = useSession();
  const { company } = session;
  const navigate = useNavigate();
  const narrow = useNarrow();
  const [params, setParams] = useSearchParams();
  const [filter, setFilter] = useState<FilterKey>(() => (FILTERS.find((f) => f.key === params.get("show"))?.key as FilterKey | undefined) ?? "all");
  const [crew, setCrew] = useState<CrewPick>("all");
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState<Set<GroupKey>>(new Set());
  const term = useDeferredValue(searchTerm(search).toLowerCase());
  const canManage = managesEquipment(session);
  const showCosts = seesEquipmentCosts(session);
  const today = todayIn(company.timezone);
  const year = today.slice(0, 4);

  const list = useQuery({
    queryKey: ["equipment", company.id, "list"],
    queryFn: async () => unwrap(await supabase().from("equipment").select(EQUIPMENT_FIELDS).eq("company_id", company.id).order("name").limit(1000)) as unknown as Equipment[],
  });
  const due = useEquipmentDue(company.id);
  const papers = usePaperwork(company.id);
  // How much each machine runs: its readings over the past 90 days.
  const readings = useReadings(company.id, addDays(today, -95));
  // Upkeep this year and last, to compare by the same date.
  const upkeep = useUpkeepCosts(company.id, { since: `${Number(year) - 1}-01-01`, enabled: showCosts });

  // What each machine needs next: its most urgent schedule or paperwork.
  const next = useMemo(() => {
    const plans = groupByEquipment(due.data);
    const docs = groupByEquipment(papers.data);
    const map = new Map<string, NextUp>();
    for (const id of new Set([...plans.keys(), ...docs.keys()])) {
      const n = nextUp(plans.get(id) ?? [], docs.get(id) ?? []);
      if (n) map.set(id, n);
    }
    return map;
  }, [due.data, papers.data]);

  const all = useMemo(() => list.data ?? [], [list.data]);
  // The crews that have equipment, for the crew filter.
  const crews = useMemo(() => {
    const map = new Map<string, string>();
    for (const e of all) if (e.crew_id && e.crew) map.set(e.crew_id, e.crew.name);
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [all]);
  const inCrew = (e: Equipment) => crew === "all" || (crew === "none" ? !e.crew_id : e.crew_id === crew);
  const mine = all.filter(inCrew);
  const ids = new Set(mine.map((e) => e.id));

  const machines = useMemo(() => {
    const byMachine = new Map<string, Reading[]>();
    for (const r of readings.data ?? []) byMachine.set(r.equipment_id, [...(byMachine.get(r.equipment_id) ?? []), r]);
    const map = new Map<string, MachineUsage>();
    for (const e of all) {
      if (e.meter === "none") continue;
      const points = [...(byMachine.get(e.id) ?? []), ...(e.meter_reading != null && e.meter_read_on ? [{ on: e.meter_read_on, value: Number(e.meter_reading) }] : [])];
      map.set(e.id, { usage: usageRate(points, today), readOn: e.meter_read_on });
    }
    return map;
  }, [all, readings.data, today]);

  const lines = comingDue((due.data ?? []).filter((p) => ids.has(p.equipment_id)), (papers.data ?? []).filter((p) => ids.has(p.equipment_id)), machines, today);

  const needing = (e: Equipment) => e.status !== "retired" && (next.get(e.id)?.state ?? "ok") !== "ok";
  const counts: Record<FilterKey, number> = {
    all: mine.filter((e) => e.status !== "retired").length,
    due: mine.filter(needing).length,
    in_shop: mine.filter((e) => e.status === "in_shop").length,
    retired: mine.filter((e) => e.status === "retired").length,
  };
  const rows = mine
    .filter((e) => (filter === "all" ? e.status !== "retired" : filter === "due" ? needing(e) : e.status === filter))
    .filter((e) => !term || [e.name, e.make, e.model, e.serial, e.plate, e.crew?.name].some((v) => v?.toLowerCase().includes(term)));

  // The figures.
  const inUse = mine.filter((e) => e.status !== "retired");
  const inService = inUse.filter((e) => e.status === "active").length;
  const overdue = inUse.filter((e) => next.get(e.id)?.state === "overdue");
  const soon = lines.filter((l) => l.tone !== "danger" && (l.due ? l.due <= addDays(today, 30) : l.state === "due_soon"));
  const soonPapers = soon.filter((l) => l.paper).length;
  const costs = (upkeep.data ?? []).filter((c) => ids.has(c.equipment_id));
  const perMachine = upkeepByMachine(costs, `${year}-01-01`, today);
  const thisYear = upkeepTotal(costs, `${year}-01-01`, today);
  const change = upkeepChange(costs, today);
  const upMax = Math.max(0, ...rows.filter((e) => e.status !== "retired").map((e) => perMachine.get(e.id)?.total ?? 0));

  if (list.isPending) return <InboxPageSkeleton tabs={4} groups={2} />;

  const crewLabel = crew === "all" ? "All crews" : crew === "none" ? "No crew" : crews.find(([id]) => id === crew)?.[1] ?? "All crews";
  const changeNote = (() => {
    if (change.change == null) return change.now > 0 ? `logged since Jan 1` : "nothing logged since Jan 1";
    const pct = Math.round(Math.abs(change.change) * 100);
    return pct === 0 ? "the same as last year by now" : `${pct}% ${change.change > 0 ? "more" : "less"} than last year by now`;
  })();

  return (
    <div className={styles.page}>
      <PageHeader title="Equipment" actions={canManage && <Button variant="primary" icon="plus" onClick={() => setParams({ new: "1" }, { replace: true })}>Add equipment</Button>} />

      {all.length > 0 && (
        <div className={styles.controls}>
          <div className={styles.chips} role="group" aria-label="Show">
            {FILTERS.map((f) => (
              <button key={f.key} type="button" className={styles.chip} aria-pressed={filter === f.key} onClick={() => setFilter(f.key)}>
                {f.label}
                {(f.key === "all" || counts[f.key] > 0) && <span>{counts[f.key]}</span>}
              </button>
            ))}
          </div>
          <span className={styles.grow} />
          {crews.length > 0 && (
            <Menu
              label="Filter by crew"
              title="Crew"
              align="end"
              triggerClassName={cx("btn", styles.select)}
              trigger={<>{crewLabel}<Icon name="chevronDown" size={15} /></>}
              items={[
                { label: "All crews", checked: crew === "all", onSelect: () => setCrew("all") },
                ...crews.map(([id, name]) => ({ label: name, checked: crew === id, onSelect: () => setCrew(id) })),
                { label: "No crew", checked: crew === "none", onSelect: () => setCrew("none") },
              ]}
            />
          )}
          <div className={styles.search}>
            <SearchField value={search} onChange={setSearch} placeholder="Search equipment" label="Search equipment: name, make, serial or crew" />
          </div>
        </div>
      )}

      {all.length > 0 && (
        <StatStrip label="Equipment at a glance">
          <Stat label="In service" value={formatNumber(inService)} note={counts.in_shop ? `${counts.in_shop} in the shop` : `none in the shop`} onClick={counts.in_shop ? () => setFilter("in_shop") : undefined} />
          <Stat
            label="Overdue"
            value={formatNumber(overdue.length)}
            tone={overdue.length ? "danger" : undefined}
            note={overdue.length ? names(overdue.map((e) => e.name)) : "nothing overdue"}
            onClick={overdue.length ? () => setFilter("due") : undefined}
            title={overdue.length ? "Show what needs attention" : undefined}
          />
          <Stat label="Due in 30 days" value={formatNumber(soon.length)} note={soonPapers ? `${soonPapers} ${soonPapers === 1 ? "is tags or an inspection" : "are tags or inspections"}` : soon.length ? "all maintenance" : "nothing coming due"} />
          {showCosts && <Stat label="Upkeep this year" value={upkeep.isPending ? "…" : formatMoney(thisYear.total)} note={upkeep.isPending ? undefined : changeNote} />}
          {showCosts && thisYear.total > 0 && <Stat label="Repairs" value={`${Math.round((thisYear.repairs / thisYear.total) * 100)}%`} note="of upkeep, the rest is service" />}
        </StatStrip>
      )}

      {all.length > 0 && (due.isPending || papers.isPending) && <SectionSkeleton rows={4} />}
      {all.length > 0 && due.data && papers.data && lines.length > 0 && (
        <section className={styles.section} aria-labelledby="coming-due">
          <div className={styles.head}>
            <h2 className={styles.h2} id="coming-due">Coming due</h2>
            <span className={styles.count}>{lines.length}</span>
            <span className={styles.headNote}>from when each was last done</span>
          </div>
          <ComingDueChart lines={lines} today={today} />
        </section>
      )}

      {list.error && !list.data ? (
        <ErrorState error={list.error} onRetry={() => list.refetch()} />
      ) : all.length === 0 ? (
        // Add equipment is the page header's button, so it isn't repeated here.
        <EmptyState icon="truck" title="Keep track of your trucks, mowers and tools">
          Log engine hours and miles, see what maintenance is coming up, and keep every repair and receipt in one place.
        </EmptyState>
      ) : rows.length === 0 ? (
        term ? (
          <EmptyState icon="search" title="Nothing matches" action={<Button onClick={() => setSearch("")}>Clear search</Button>} />
        ) : (
          <EmptyState icon={filter === "due" ? "check" : "truck"} title={EMPTY_TITLES[filter]} />
        )
      ) : narrow ? (
        <InboxList label="Equipment" className={styles.list} foot={<ListFoot>{rows.length} {rows.length === 1 ? "item" : "items"}</ListFoot>}>
          {groupEquipment(rows, next).map((g) => (
            <InboxGroup key={g.key} label={g.label} count={g.rows.length} tone={g.tone} icon={g.icon}>
              {g.rows.map((e) => {
                const n = next.get(e.id);
                const model = [e.year, e.make, e.model].filter(Boolean).join(" ");
                const reading = e.meter !== "none" && e.meter_reading != null ? formatMeter(e.meter_reading, e.meter) : null;
                return (
                  <InboxRow
                    key={e.id}
                    to={`/equipment/${e.id}`}
                    title={e.name}
                    badge={model ? <span className="il-num">{model}</span> : undefined}
                    avatar={<Icon name={KIND_ICONS[e.kind] ?? "package"} size={16} />}
                    square
                    subject={n && e.status !== "retired" ? <span className={styles.dueText} data-tone={n.state === "ok" ? undefined : dueTone(n.state)}>{nextWords(n, today)}</span> : <span className={styles.dueNone}>Nothing due</span>}
                    meta={[e.crew ? <span className={styles.crew}><i aria-hidden="true" style={{ background: e.crew.color || "var(--fill-3)" }} />{e.crew.name}</span> : "No crew", reading]}
                  />
                );
              })}
            </InboxGroup>
          ))}
        </InboxList>
      ) : (
        <table className={styles.table}>
          <thead>
            <tr>
              <th scope="col" style={{ width: showCosts ? "26%" : "30%" }}>Equipment</th>
              <th scope="col" style={{ width: "14%" }}>Who has it</th>
              <th scope="col" className={styles.num} style={{ width: "10%" }}>Meter</th>
              <th scope="col">Next</th>
              {showCosts && <th scope="col" style={{ width: "17%" }}>Upkeep this year</th>}
            </tr>
          </thead>
          <tbody>
            {groupEquipment(rows, next).map((g) => {
              const folded = g.rows.length > FOLD_AT && !open.has(g.key);
              const shown = folded ? g.rows.slice(0, FOLDED) : g.rows;
              return [
                <tr key={`h-${g.key}`} className={styles.groupHead}>
                  <th colSpan={showCosts ? 5 : 4} scope="colgroup"><i style={{ background: g.dot }} aria-hidden="true" />{g.label}<span>{g.rows.length}</span></th>
                </tr>,
                ...shown.map((e) => <MachineRow key={e.id} e={e} n={next.get(e.id)} today={today} upkeep={showCosts ? perMachine.get(e.id) ?? ZERO : null} upMax={upMax} />),
                g.rows.length > FOLD_AT && (
                  <tr key={`f-${g.key}`} className={styles.foldRow}>
                    <td colSpan={showCosts ? 5 : 4}>
                      <button type="button" className={styles.fold} aria-expanded={!folded} onClick={() => setOpen((s) => { const n = new Set(s); if (n.has(g.key)) n.delete(g.key); else n.add(g.key); return n; })}>
                        <Icon name={folded ? "chevronRight" : "chevronDown"} size={15} />
                        {folded ? `${g.rows.length - FOLDED} more ${g.label.toLowerCase()}` : "Show less"}
                      </button>
                    </td>
                  </tr>
                ),
              ];
            })}
          </tbody>
        </table>
      )}
      {params.get("new") === "1" && canManage && <EquipmentDialog equipment={null} onClose={() => setParams({}, { replace: true })} onSaved={(id) => navigate(`/equipment/${id}`)} />}
    </div>
  );
}

const ZERO: UpkeepSplit = { service: 0, repairs: 0, total: 0 };

/** One machine in the list: the whole row opens its page. */
function MachineRow({ e, n, today, upkeep, upMax }: { e: Equipment; n: NextUp | undefined; today: string; upkeep: UpkeepSplit | null; upMax: number }) {
  const model = [e.year, e.make, e.model].filter(Boolean).join(" ");
  const meter = shortMeter(e.meter_reading, e.meter);
  const retired = e.status === "retired";
  const pill = retired ? (
    <StatusPill label="Retired" tone="muted" />
  ) : e.status === "in_shop" ? (
    <span className={styles.pill} data-tone="info">In the shop</span>
  ) : n && n.state !== "ok" ? (
    <span className={styles.pill} data-tone={n.state === "overdue" ? "danger" : "warning"}>{n.state === "overdue" ? "Overdue" : "Due soon"}</span>
  ) : null;
  return (
    <tr className={styles.machine}>
      <td>
        <span className={styles.name}>
          <span className={styles.kind}><Icon name={KIND_ICONS[e.kind] ?? "package"} size={17} /></span>
          <span>
            <Link to={`/equipment/${e.id}`} className={styles.rowLink}>{e.name}</Link>
            {model && <small>{model}</small>}
          </span>
        </span>
      </td>
      <td>
        <span className={styles.crew}><i aria-hidden="true" style={{ background: e.crew ? e.crew.color || "var(--fill-3)" : "var(--text-4)" }} />{e.crew?.name ?? "No crew"}</span>
      </td>
      <td className={styles.num}>{meter ?? <span className={styles.quiet} aria-label="No meter">—</span>}</td>
      <td>
        <span className={styles.next}>
          {pill}
          {retired ? null : n ? <span className={pill ? undefined : styles.quiet}>{nextWords(n, today)}</span> : <span className={styles.quiet}>Nothing due</span>}
        </span>
      </td>
      {upkeep && (
        <td>
          <span className={styles.upkeep}>
            <UpkeepBar split={upkeep} max={upMax} />
            <b>{formatMoney(upkeep.total)}</b>
          </span>
        </td>
      )}
    </tr>
  );
}
