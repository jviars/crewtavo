/**
 * One machine (Equipment-Truck.dc.html), any kind: miles for trucks, hours for mowers and machines
 * (EQUIPMENT_KINDS), none for trailers and tools. Five figures (the odometer or hour meter and when
 * it was read, miles or hours a day, what's next, upkeep this year against last year's by the same
 * date, what it has cost to own); miles or hours each week with its service and repairs marked under
 * the weeks; its cost to own by year, service and repairs; maintenance with how much of each interval
 * is used and Log it done; tags and inspection; its history; photos; and its details. Costs only for
 * those who see them (seesEquipmentCosts). Every action is where it was: Log service and Log a repair
 * in the header, the rest under More.
 */
import { describeInterval, documentLabel, dueProgress, dueSummary, expirySummary, formatMeter, kindLabel, meterUnit } from "@crewtavo/core/equipment";
import { addDays } from "@crewtavo/core/time";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { featureOn } from "@/components/shell/nav";
import { Button } from "@/components/ui/Button";
import { confirm } from "@/components/ui/Confirm";
import { DetailHeader } from "@/components/ui/DetailPage";
import { Icon } from "@/components/ui/Icon";
import { Menu, type MenuEntry } from "@/components/ui/Menu";
import { BackLink, useDocumentTitle } from "@/components/ui/PageHeader";
import { Fact, Facts } from "@/components/ui/Section";
import { DetailSkeleton, Skeleton } from "@/components/ui/Skeleton";
import { PageError } from "@/components/ui/States";
import { Stat, StatStrip } from "@/components/ui/StatStrip";
import { supabase, unwrap, unwrapOne } from "@/lib/api";
import { signedUrls } from "@/lib/files";
import { dateLocale, formatDate, formatMoney, formatMoneyCents, formatNumber, todayIn, weekStartOf } from "@/lib/format";
import { useListAnimation } from "@/lib/motion";
import { useRememberRecent } from "@/lib/recent";
import { useSession } from "@/lib/session";
import { undoable } from "@/lib/undo";
import { CostYears, dayInYear, MeterWeeksChart, type WeekEvent } from "./EquipmentCharts";
import { EquipmentDialog, LogDialog, PaperDialog, PlanDialog, RenewDialog, type LogKind } from "./EquipmentDialogs";
import { EquipmentPhotos, useEquipmentPhotos } from "./EquipmentPhotos";
import {
  EQUIPMENT_FIELDS,
  managesEquipment,
  nextUp,
  refreshEquipment,
  seesEquipmentCosts,
  STATUS_LABELS,
  useEquipmentDue,
  usePaperwork,
  useReadings,
  useUpkeepCosts,
  type DueRow,
  type Equipment,
  type EquipmentLog,
  type PaperRow,
} from "./equipmentData";
import { meterDueDate, meterWeeks, upkeepByYear, upkeepChange, upkeepTotal, usageRate, weeksTrend, type Reading } from "./equipmentFigures";
import styles from "./Equipment.module.css";

/** A history entry with who logged it. */
type Logged = EquipmentLog & { by: string | null };
const KIND_WORDS: Record<EquipmentLog["kind"], string> = { service: "Service", repair: "Repair", reading: "Reading", note: "Note" };
/** The status as a tinted pill, as the list draws it. */
const STATUS_PILL = { active: "good", in_shop: "info", retired: undefined } as const;
/** How many history entries show before "N more". */
const HISTORY_SHOWN = 8;
/** Weeks in the miles or hours chart. */
const WEEKS = 26;

export function EquipmentDetailPage() {
  const { id = "" } = useParams();
  const session = useSession();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const canManage = managesEquipment(session);
  const showCosts = seesEquipmentCosts(session);
  const today = todayIn(session.company.timezone);
  const [dialog, setDialog] = useState<null | "edit" | { plan: DueRow | null } | { log: LogKind; planId?: string | null } | { paper: PaperRow | null } | { renew: PaperRow }>(null);
  const [showAll, setShowAll] = useState(false);
  const historyRef = useListAnimation<HTMLDivElement>();

  const starts = useMemo(() => {
    const last = weekStartOf(today);
    return Array.from({ length: WEEKS }, (_, i) => addDays(last, (i - WEEKS + 1) * 7));
  }, [today]);

  const item = useQuery({
    queryKey: ["equipment", session.company.id, "item", id],
    queryFn: async () => {
      const row = unwrapOne(await supabase().from("equipment").select(EQUIPMENT_FIELDS).eq("id", id).maybeSingle(), "This equipment") as unknown as Equipment;
      const photo = row.photo_path ? (await signedUrls([row.photo_path]).catch(() => ({}) as Record<string, string>))[row.photo_path] ?? null : null;
      return { ...row, photo_url: photo };
    },
  });
  const plans = useEquipmentDue(session.company.id, { equipmentId: id });
  const papers = usePaperwork(session.company.id, { equipmentId: id });
  const photos = useEquipmentPhotos(id);
  // Readings from three weeks before the chart's first week, so its first week has a start.
  const readings = useReadings(session.company.id, addDays(starts[0]!, -21), { equipmentId: id });
  // With Inventory, the parts a truck carries are on its own page there.
  const stock = useQuery({
    queryKey: ["inventory", session.company.id, "for-equipment", id],
    enabled: featureOn(session.company.settings, "inventory_app"),
    queryFn: async () => unwrap(await supabase().from("stock_locations").select("id").eq("equipment_id", id).maybeSingle()),
  });
  // Paused schedules and retired equipment aren't in equipment_due, so the full list comes from the table.
  const allPlans = useQuery({
    queryKey: ["equipment", session.company.id, "plans", id],
    queryFn: async () => unwrap(await supabase().from("equipment_plans").select("id, name, every_count, every_unit, every_meter, last_done_on, last_done_meter, baseline_on, notes, active").eq("equipment_id", id).order("name")),
  });
  const logsKey = ["equipment", session.company.id, "logs", id];
  const logs = useQuery({
    queryKey: logsKey,
    queryFn: async () => {
      const rows = unwrap(
        await supabase()
          .from("equipment_logs")
          .select("id, kind, plan_id, title, done_on, meter_reading, notes, user_id, created_at, expense:expenses(amount, vendor)")
          .eq("equipment_id", id)
          .order("done_on", { ascending: false })
          .order("created_at", { ascending: false })
          .limit(200),
      ) as unknown as EquipmentLog[];
      const ids = [...new Set(rows.flatMap((r) => (r.user_id ? [r.user_id] : [])))];
      const people = ids.length ? unwrap(await supabase().from("profiles").select("user_id, full_name").in("user_id", ids)) : [];
      const names = new Map(people.map((p) => [p.user_id, p.full_name]));
      return rows.map((r) => ({ ...r, by: r.user_id ? names.get(r.user_id) ?? null : null }));
    },
  });
  const price = useQuery({
    queryKey: ["equipment", session.company.id, "price", id],
    enabled: showCosts,
    queryFn: async () => Number(unwrap(await supabase().from("equipment_financials").select("purchase_price").eq("equipment_id", id).maybeSingle())?.purchase_price ?? 0),
  });
  const upkeep = useUpkeepCosts(session.company.id, { equipmentId: id, enabled: showCosts });

  const e = item.data;
  useDocumentTitle(e?.name ?? "Equipment");
  useRememberRecent(session.company.id, e ? { kind: "equipment", id: e.id, title: e.name, subtitle: kindLabel(e.kind), path: `/equipment/${e.id}` } : null);

  const update = useMutation({
    meta: { success: (_: unknown, patch: Partial<Equipment>) => (patch.status === "in_shop" ? "Marked in the shop" : patch.status === "retired" ? "Retired" : "Back in service") },
    mutationFn: async (patch: Partial<Pick<Equipment, "status">>) => unwrap(await supabase().from("equipment").update(patch).eq("id", id)),
    onSuccess: () => refreshEquipment(queryClient),
  });
  const remove = useMutation({
    meta: { success: "Equipment deleted" },
    mutationFn: async () => unwrap(await supabase().from("equipment").delete().eq("id", id)),
    onSuccess: () => {
      refreshEquipment(queryClient);
      navigate("/equipment", { replace: true });
    },
  });
  const removePlan = useMutation({
    meta: { success: "Schedule removed" },
    mutationFn: async (planId: string) => unwrap(await supabase().from("equipment_plans").delete().eq("id", planId)),
    onSuccess: () => refreshEquipment(queryClient),
  });
  const setPlanActive = useMutation({
    meta: { success: (_: unknown, v: { active: boolean }) => (v.active ? "Schedule turned back on" : "Schedule paused") },
    mutationFn: async ({ planId, active }: { planId: string; active: boolean }) => unwrap(await supabase().from("equipment_plans").update({ active }).eq("id", planId)),
    onSuccess: () => refreshEquipment(queryClient),
  });
  const removePaper = useMutation({
    meta: { success: "Removed" },
    mutationFn: async (paperId: string) => unwrap(await supabase().from("equipment_documents").delete().eq("id", paperId)),
    onSuccess: () => refreshEquipment(queryClient),
  });
  const removeLog = useMutation({
    meta: { inline: true },
    mutationFn: async (logId: string) => unwrap(await supabase().from("equipment_logs").delete().eq("id", logId)),
    onSuccess: () => refreshEquipment(queryClient),
  });
  // Gone from the history at once with Undo on the toast; deleted for real (and the schedule it
  // counted for moved back) once the toast leaves.
  const removeLater = (l: Logged) =>
    undoable({
      title: "Entry deleted",
      description: l.kind === "service" && l.plan_id ? "Its schedule goes back to when it was done before." : undefined,
      hide: () => {
        void queryClient.cancelQueries({ queryKey: logsKey });
        queryClient.setQueryData<Logged[]>(logsKey, (rows) => rows?.filter((r) => r.id !== l.id));
      },
      restore: () =>
        queryClient.setQueryData<Logged[]>(logsKey, (rows) =>
          rows && !rows.some((r) => r.id === l.id) ? [...rows, l].sort((a, b) => b.done_on.localeCompare(a.done_on) || b.created_at.localeCompare(a.created_at)) : rows,
        ),
      commit: () => removeLog.mutateAsync(l.id),
    });

  if (item.isPending) return <DetailSkeleton />;
  if (item.error || !e) return <PageError error={item.error} onRetry={() => item.refetch()} back={<BackLink to="/equipment">Equipment</BackLink>} />;

  const due = plans.data ?? [];
  const paused = (allPlans.data ?? []).filter((p) => !p.active);
  const planOptions = due.map((p) => ({ plan_id: p.plan_id, name: p.name }));
  const history = logs.data ?? [];
  const shown = showAll ? history : history.slice(0, HISTORY_SHOWN);
  const retired = e.status === "retired";
  const metered = e.meter !== "none";
  const miles = e.meter === "miles";
  // The main photo, or else the first one added.
  const cover = e.photo_url ?? photos.photos.find((p) => p.url)?.url ?? null;
  const paperRows = papers.data ?? [];
  // Trucks and trailers have tags and stickers; anything else shows the section once it has paperwork.
  const showPapers = !retired && (e.kind === "truck" || e.kind === "trailer" || paperRows.length > 0);
  const hasHistory = (planId: string) => history.some((l) => l.plan_id === planId && l.kind === "service");
  const model = [e.year, e.make, e.model].filter(Boolean).join(" ");

  // How much it runs, from its readings and the meter it's at now.
  const points: Reading[] = [...(readings.data ?? []), ...(e.meter_reading != null && e.meter_read_on ? [{ on: e.meter_read_on, value: Number(e.meter_reading) }] : [])];
  const usage = metered ? usageRate(points, today) : null;
  const lastRead = (readings.data ?? []).filter((r) => r.on === e.meter_read_on).at(-1);
  const weeks = metered ? meterWeeks(points, starts, today) : [];
  const events: Array<WeekEvent | null> = starts.map((s) => {
    const inWeek = history.filter((l) => l.done_on >= s && l.done_on < addDays(s, 7));
    return inWeek.some((l) => l.kind === "repair") ? "repair" : inWeek.some((l) => l.kind === "service") ? "service" : null;
  });
  const trend = weeksTrend(weeks);
  const unit = meterUnit(e.meter);
  const next = nextUp(due, paperRows);

  // Upkeep.
  const costs = upkeep.data ?? [];
  const year = today.slice(0, 4);
  const thisYear = upkeepTotal(costs, `${year}-01-01`, today);
  const lastYear = upkeepTotal(costs, `${Number(year) - 1}-01-01`, `${Number(year) - 1}-12-31`);
  const change = upkeepChange(costs, today);
  const allUpkeep = upkeepTotal(costs, "0000-01-01", "9999-12-31").total;
  const years = upkeepByYear(costs, today, e.purchased_on);
  const bought = price.data ?? 0;
  const monthYear = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString(dateLocale(), { month: "short", year: "numeric", timeZone: "UTC" });

  const askRetire = async () => (await confirm({ title: `Retire ${e.name}?`, body: "Use this when it's sold or scrapped. Its history stays and its maintenance stops coming due.", confirmLabel: "Retire" })) && update.mutate({ status: "retired" });
  const setStatus = (status: Equipment["status"]) => (status === e.status ? undefined : status === "retired" ? void askRetire() : update.mutate({ status }));
  const more: MenuEntry[] = [
    { label: miles ? "Log miles" : "Log hours", icon: "gauge", kbd: "M", hidden: retired || !metered, onSelect: () => setDialog({ log: "reading" }) },
    { label: "Add a note", icon: "note", kbd: "N", onSelect: () => setDialog({ log: "note" }) },
    { separator: true, hidden: !canManage },
    { label: "Edit details", icon: "edit", kbd: "E", hidden: !canManage, onSelect: () => setDialog("edit") },
    {
      label: "Add",
      icon: "plus",
      hidden: !canManage || retired,
      items: [
        { label: "Maintenance schedule", icon: "wrench", onSelect: () => setDialog({ plan: null }) },
        { label: "Tags or inspection", icon: "file", onSelect: () => setDialog({ paper: null }) },
      ],
    },
    {
      label: "Status",
      icon: "circle",
      end: STATUS_LABELS[e.status],
      hidden: !canManage,
      items: [
        { label: STATUS_LABELS.active, checked: e.status === "active", onSelect: () => setStatus("active") },
        { label: STATUS_LABELS.in_shop, description: "Crews know not to count on it", checked: e.status === "in_shop", onSelect: () => setStatus("in_shop") },
        { label: STATUS_LABELS.retired, description: "Sold or scrapped", checked: retired, onSelect: () => setStatus("retired") },
      ],
    },
    { separator: true, hidden: !canManage },
    {
      label: "Delete",
      icon: "trash",
      danger: true,
      hidden: !canManage,
      onSelect: async () => {
        if (await confirm({ title: `Delete ${e.name}?`, body: history.length ? "Its maintenance history is deleted too. To keep the history, retire it instead." : "This can't be undone.", confirmLabel: "Delete", danger: true, typeToConfirm: history.length > 5 ? "delete" : undefined })) remove.mutate();
      },
    },
  ];
  const loadingRows = (n: number) => (
    <div aria-hidden="true" className={styles.plans}>
      {Array.from({ length: n }, (_, i) => <div key={i} className={styles.plan}><span className="stack-sm"><Skeleton width="50%" /><Skeleton width="35%" height={10} /></span><Skeleton width={160} height={8} /><span /></div>)}
    </div>
  );

  // The figures.
  const rate = usage ? (usage.perDay < 10 ? formatNumber(usage.perDay, 1) : formatNumber(Math.round(usage.perDay))) : null;
  const changeNote =
    change.change == null
      ? null
      : Math.round(Math.abs(change.change) * 100) === 0
        ? "the same as last year by now"
        : `${Math.round(Math.abs(change.change) * 100)}% ${change.change > 0 ? "more" : "less"} than last year by now`;

  // Retired with no readings in the weeks shown: nothing to log any more, so no chart to ask for.
  const weeksSection = metered && !(retired && !weeks.some((w) => w != null)) && (
    <section className={styles.section} aria-labelledby="eq-weeks">
      <div className={styles.head}>
        <h2 className={styles.h2} id="eq-weeks">{miles ? "Miles each week" : "Hours each week"}</h2>
        <span className={styles.headNote}>{(readings.data ?? []).some((r) => r.trip) ? "from trips and readings" : "from readings"}</span>
      </div>
      {readings.isPending ? (
        <Skeleton height={220} radius={8} />
      ) : weeks.some((w) => w != null) ? (
        <>
          <MeterWeeksChart weeks={weeks} starts={starts} events={events} meter={e.meter} today={today} />
          <div className={styles.keys}>
            <span><i style={{ background: "var(--eq-slate)" }} />{miles ? "Miles" : "Hours"}</span>
            <span><em style={{ background: "var(--job)" }} />Service</span>
            <span><em style={{ background: "var(--eq-amber)" }} />Repair</span>
            {trend && (
              <span className={styles.keysQuiet}>
                {trend === "same" ? `About as many ${unit} the last 4 weeks as the 8 before` : `${trend === "fewer" ? "Fewer" : "More"} ${unit} the last 4 weeks than the 8 before`}
              </span>
            )}
          </div>
        </>
      ) : (
        <p className={styles.none}>{miles ? "Log the odometer at least twice, a week or more apart, to see miles each week." : "Log the hour meter at least twice, a week or more apart, to see hours each week."}</p>
      )}
    </section>
  );

  const costSection = showCosts && (
    <section className={styles.section} aria-labelledby="eq-cost">
      <div className={styles.head}>
        <h2 className={styles.h2} id="eq-cost">Cost to own</h2>
        <span className={styles.headNote}>upkeep each year</span>
      </div>
      {upkeep.isPending ? (
        loadingRows(3)
      ) : years.length === 0 ? (
        <p className={styles.none}>No upkeep logged yet. What a service or repair costs, logged with it, adds up here.</p>
      ) : (
        <>
          <CostYears years={years} boughtOn={e.purchased_on} thisYear={Number(year)} />
          <div className={styles.keys}>
            <span><i style={{ background: "var(--job)" }} />Service</span>
            <span><i style={{ background: "var(--eq-amber)" }} />Repairs</span>
          </div>
          <p className={styles.sentence}>
            {thisYear.total > 0 ? `Repairs are ${formatMoney(thisYear.repairs)} of this year's ${formatMoney(thisYear.total)}` : "Nothing logged this year yet"}
            {thisYear.total > 0 && lastYear.repairs > 0 && thisYear.repairs !== lastYear.repairs ? `, ${thisYear.repairs > lastYear.repairs ? "up" : "down"} from ${formatMoney(lastYear.repairs)} last year` : ""}
            {". "}
            {e.purchased_on ? `Upkeep since it was bought is ${formatMoney(allUpkeep)}.` : `Upkeep logged in all is ${formatMoney(allUpkeep)}.`}
          </p>
        </>
      )}
    </section>
  );

  return (
    <>
      <DetailHeader
        crumb={{ to: "/equipment", label: "Equipment" }}
        title={e.name}
        status={<span className={styles.pill} data-tone={STATUS_PILL[e.status]}>{STATUS_LABELS[e.status]}</span>}
        meta={[
          model || kindLabel(e.kind),
          e.plate && `Plate ${e.plate}`,
          e.crew ? <span key="crew" className={styles.crew}><i aria-hidden="true" style={{ background: e.crew.color || "var(--fill-3)" }} />{e.crew.name}</span> : "No crew",
        ]}
        actions={
          <>
            {!retired && <Button icon="wrench" onClick={() => setDialog({ log: "repair" })}>Log a repair</Button>}
            {!retired && <Button variant="primary" icon="check" onClick={() => setDialog({ log: "service" })}>Log service</Button>}
          </>
        }
        more={more}
      />

      <div className={styles.page}>
        {e.status === "in_shop" && (
          <div className="callout callout-warning">
            <Icon name="alert" size={16} />
            <div className="grow">In the shop. Crews know not to count on it.</div>
            {canManage && <button type="button" className="link-btn" onClick={() => update.mutate({ status: "active" })}>Back in service</button>}
          </div>
        )}

        <StatStrip label={`${e.name} at a glance`}>
          {metered && e.meter_reading != null && (
            <Stat
              label={miles ? "Odometer" : "Hour meter"}
              value={`${formatNumber(Number(e.meter_reading))} ${miles ? "mi" : "h"}`}
              note={e.meter_read_on ? `${lastRead?.trip ? "from a trip" : "read"} ${dayInYear(e.meter_read_on, today)}` : undefined}
            />
          )}
          {metered && e.meter_reading == null && <Stat label={miles ? "Odometer" : "Hour meter"} value="Not read yet" note={retired ? undefined : `Log ${unit} from More`} />}
          {rate && usage && <Stat label={miles ? "Miles a day" : "Hours a day"} value={rate} note={`on average since ${dayInYear(usage.from, today)}`} />}
          {!retired && (
            <Stat
              label="Next due"
              value={next ? next.name : "Nothing"}
              tone={next?.state === "overdue" ? "danger" : next?.state === "due_soon" ? "warning" : undefined}
              note={next ? next.summary : due.length ? undefined : "no schedules yet"}
            />
          )}
          {showCosts && <Stat label="Upkeep this year" value={upkeep.isPending ? "…" : formatMoney(thisYear.total)} note={changeNote ?? undefined} />}
          {showCosts && (bought > 0 || allUpkeep > 0) && (
            <Stat
              label="Cost to own"
              value={formatMoney(bought + allUpkeep)}
              note={bought > 0 ? `bought for ${formatMoney(bought)}${e.purchased_on ? ` in ${monthYear(e.purchased_on)}` : ""}` : "upkeep only, no price entered"}
            />
          )}
        </StatStrip>

        {(weeksSection || costSection) && (
          <div className={styles.columns} data-one={!(weeksSection && costSection) || undefined}>
            {weeksSection}
            {costSection}
          </div>
        )}

        <div className={styles.columns} data-one={!showPapers || undefined}>
          <section className={styles.section} aria-labelledby="eq-plans">
            <div className={styles.head}>
              <h2 className={styles.h2} id="eq-plans">Maintenance</h2>
              {due.length > 0 && <span className={styles.count}>{due.length}</span>}
              {canManage && !retired && <span className={styles.headAction}><Button size="sm" icon="plus" onClick={() => setDialog({ plan: null })}>Add a schedule</Button></span>}
            </div>
            {plans.isPending && loadingRows(2)}
            {plans.data && due.length === 0 && (
              <p className={styles.none}>
                {retired ? "Retired equipment has no maintenance due." : paused.length ? "No schedules running." : "No maintenance schedules yet. Oil changes, blade sharpening, inspections: anything that comes due by date, hours or miles."}
              </p>
            )}
            {due.length > 0 && (
              <div className={styles.plans}>
                {due.map((p) => {
                  const left = dueProgress(p);
                  const used = left == null ? 0 : Math.min(1, Math.max(0, 1 - left));
                  const tone = p.state === "overdue" ? "danger" : p.state === "due_soon" ? "warning" : undefined;
                  const last = p.last_done_on ? `Last ${p.last_done_meter != null && p.every_meter && metered ? `at ${formatMeter(p.last_done_meter, e.meter)} on ` : ""}${dayInYear(p.last_done_on, today)}` : null;
                  // How long what's left of hours or miles lasts at the rate it runs.
                  const about = usage && p.meter_left != null && Number(p.meter_left) > 0 && p.days_left == null ? meterDueDate(Number(p.meter_left), usage, e.meter_read_on, today) : null;
                  const weeksLeft = about ? Math.round((Date.parse(about) - Date.parse(today)) / (7 * 86_400_000)) : null;
                  return (
                    <div key={p.plan_id} className={styles.plan}>
                      <span className={styles.planName}>
                        <b>{p.name}</b>
                        <span>{[describeInterval(p, e.meter).replace(/^Every/, "every"), last, p.notes].filter(Boolean).join(" · ")}</span>
                      </span>
                      <span className={styles.prog} data-tone={tone}>
                        <span className={styles.progBar} role="img" aria-label={`${Math.round(used * 100)}% of the interval used`}><i style={{ width: `${used * 100}%` }} /></span>
                        <span>
                          {dueSummary(p)}
                          {weeksLeft != null && weeksLeft >= 1 ? `, about ${weeksLeft === 1 ? "a week" : `${weeksLeft} weeks`}` : ""}
                        </span>
                      </span>
                      <span className={styles.rowActions}>
                        <Button size="sm" icon="check" onClick={() => setDialog({ log: "service", planId: p.plan_id })}>Log it done</Button>
                        {canManage && (
                          <Menu
                            triggerClassName="btn btn-sm btn-ghost btn-icon"
                            label={`${p.name} actions`}
                            title={p.name}
                            items={[
                              { label: "Edit schedule", icon: "edit", onSelect: () => setDialog({ plan: p }) },
                              { label: "Pause", icon: "pause", onSelect: () => setPlanActive.mutate({ planId: p.plan_id, active: false }) },
                              { separator: true },
                              { label: "Remove", icon: "trash", danger: true, onSelect: async () => (await confirm({ title: `Remove "${p.name}"?`, body: "Past maintenance stays in the history.", confirmLabel: "Remove", danger: true })) && removePlan.mutate(p.plan_id) },
                            ]}
                          />
                        )}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
            {paused.length > 0 && (
              <div className={styles.foot}>
                <span>Paused: {paused.map((p) => p.name).join(", ")}</span>
                {canManage && <button type="button" className="link-btn" onClick={() => paused.forEach((p) => setPlanActive.mutate({ planId: p.id, active: true }))}>Turn back on</button>}
              </div>
            )}
          </section>

          {showPapers && (
            <section className={styles.section} aria-labelledby="eq-papers">
              <div className={styles.head}>
                <h2 className={styles.h2} id="eq-papers">Tags and inspection</h2>
                {paperRows.length > 0 && <span className={styles.count}>{paperRows.length}</span>}
                {canManage && <span className={styles.headAction}><Button size="sm" icon="plus" onClick={() => setDialog({ paper: null })}>Add</Button></span>}
              </div>
              {papers.isPending && loadingRows(1)}
              {papers.data && paperRows.length === 0 && <p className={styles.none}>Registration, inspection sticker, insurance: anything that runs out on a date. You hear 30 days before.</p>}
              {paperRows.length > 0 && (
                <div className={styles.papers}>
                  {paperRows.map((p) => {
                    const label = documentLabel(p.kind, p.name);
                    const near = p.state !== "ok" || (p.days_left != null && p.days_left <= 30);
                    return (
                      <div key={p.id} className={styles.paper}>
                        <span className={styles.paperIcon}><Icon name="tag" size={16} /></span>
                        <span>
                          <b>{label}</b>
                          {p.notes && <small>{p.notes}</small>}
                        </span>
                        <span className={styles.paperWhen} data-tone={p.state === "overdue" ? "danger" : p.state === "due_soon" ? "warning" : undefined}>
                          {!p.expires_on ? "Doesn't expire" : near ? expirySummary(p.days_left, p.expires_on) : `Runs out ${dayInYear(p.expires_on, today)}`}
                        </span>
                        {canManage && (
                          <span className={styles.rowActions}>
                            {p.expires_on && <Button size="sm" variant="ghost" onClick={() => setDialog({ renew: p })}>Renew</Button>}
                            <Menu
                              triggerClassName="btn btn-sm btn-ghost btn-icon"
                              label={`${label} actions`}
                              title={label}
                              items={[
                                { label: "Edit", icon: "edit", onSelect: () => setDialog({ paper: p }) },
                                { separator: true },
                                { label: "Remove", icon: "trash", danger: true, onSelect: async () => (await confirm({ title: `Remove "${label}"?`, body: "Renewals stay in the history.", confirmLabel: "Remove", danger: true })) && removePaper.mutate(p.id) },
                              ]}
                            />
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}
        </div>

        <section className={styles.section} aria-labelledby="eq-history">
          <div className={styles.head}>
            <h2 className={styles.h2} id="eq-history">History</h2>
            {history.length > 0 && <span className={styles.count}>{history.length}{history.length === 200 ? "+" : ""}</span>}
            <span className={styles.headNote}>service, repairs, readings and notes</span>
          </div>
          {logs.isPending && loadingRows(3)}
          {logs.data && history.length === 0 && <p className={styles.none}>Nothing logged yet.</p>}
          {history.length > 0 && (
            <div className={styles.log} ref={historyRef}>
              {shown.map((l) => {
                const mine = l.user_id === session.userId;
                const title =
                  l.kind === "reading"
                    ? `${formatMeter(l.meter_reading, e.meter)}${/^Trip( · |$)/.test(l.notes ?? "") ? ", from a trip" : ""}`
                    : `${l.title || (l.kind === "note" ? "Note" : l.kind === "repair" ? "Repair" : "Maintenance")}${l.kind === "service" && l.plan_id && l.meter_reading != null && metered ? ` at ${formatMeter(l.meter_reading, e.meter)}` : ""}`;
                const notes = l.kind === "reading" ? (l.notes ?? "").replace(/^Trip( · )?/, "") : l.notes;
                return (
                  <div key={l.id} className={styles.logRow}>
                    <span className={styles.logDay}>{dayInYear(l.done_on, today)}</span>
                    <i className={styles.logDot} data-kind={l.kind} aria-hidden="true" />
                    <span>
                      <b>{title}</b>
                      <small>{[KIND_WORDS[l.kind], l.by, l.expense?.vendor].filter(Boolean).join(" · ")}</small>
                      {notes && <p className={styles.logNotes}>{notes}</p>}
                    </span>
                    <span className={styles.logAmount}>{l.expense ? (Number(l.expense.amount) % 1 ? formatMoneyCents(l.expense.amount) : formatMoney(l.expense.amount)) : null}</span>
                    <span className={styles.logActions}>
                      {(mine || canManage) && <Menu triggerClassName="btn btn-sm btn-ghost btn-icon" label="Entry actions" title={title} items={[{ label: "Delete entry", icon: "trash", danger: true, onSelect: () => removeLater(l) }]} />}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
          {history.length > HISTORY_SHOWN && (
            <button type="button" className={styles.fold} aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>
              <Icon name={showAll ? "chevronDown" : "chevronRight"} size={15} />
              {showAll ? "Show less" : `${history.length - HISTORY_SHOWN} more`}
            </button>
          )}
        </section>

        <div className={styles.columns}>
          <EquipmentPhotos photos={photos} name={e.name} />
          <section className={styles.section} aria-labelledby="eq-details">
            <div className={styles.head}>
              <h2 className={styles.h2} id="eq-details">Details</h2>
              {canManage && <span className={styles.headAction}><Button size="sm" variant="ghost" icon="edit" onClick={() => setDialog("edit")}>Edit</Button></span>}
            </div>
            {cover && (
              <a href={cover} target="_blank" rel="noreferrer" className={styles.cover}>
                <img src={cover} alt={e.name} />
              </a>
            )}
            <Facts>
              <Fact label="Type">{kindLabel(e.kind)}</Fact>
              <Fact label="Make and model">{model}</Fact>
              <Fact label={e.kind === "truck" || e.kind === "trailer" ? "VIN or serial" : "Serial"}>{e.serial}</Fact>
              <Fact label="Plate">{e.plate}</Fact>
              {stock.data && <Fact label="Parts"><Link to={`/inventory/locations/${stock.data.id}`}>See what's on it</Link></Fact>}
              <Fact label="Crew">{e.crew ? <span className={styles.crew}><i aria-hidden="true" style={{ background: e.crew.color || "var(--fill-3)" }} />{e.crew.name}</span> : "Shared"}</Fact>
              <Fact label="Bought">{e.purchased_on ? formatDate(e.purchased_on) : null}</Fact>
              {showCosts && <Fact label="Bought for">{bought > 0 ? formatMoneyCents(bought) : null}</Fact>}
              <Fact label="Notes" wide>{e.notes && <span className="pre-wrap">{e.notes}</span>}</Fact>
            </Facts>
          </section>
        </div>
      </div>

      {dialog === "edit" && <EquipmentDialog equipment={e} onClose={() => setDialog(null)} onSaved={() => undefined} />}
      {dialog && typeof dialog === "object" && "plan" in dialog && <PlanDialog equipment={e} plan={dialog.plan} hasHistory={dialog.plan ? hasHistory(dialog.plan.plan_id) : false} onClose={() => setDialog(null)} />}
      {dialog && typeof dialog === "object" && "paper" in dialog && <PaperDialog equipment={e} paper={dialog.paper} taken={paperRows.map((p) => p.kind)} onClose={() => setDialog(null)} />}
      {dialog && typeof dialog === "object" && "renew" in dialog && <RenewDialog equipment={e} paper={dialog.renew} onClose={() => setDialog(null)} />}
      {dialog && typeof dialog === "object" && "log" in dialog && <LogDialog equipment={e} plans={planOptions} kind={dialog.log} planId={dialog.planId} onClose={() => setDialog(null)} />}
    </>
  );
}
