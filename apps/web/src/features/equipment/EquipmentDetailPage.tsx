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
import { confirm, TYPE_DELETE } from "@/components/ui/Confirm";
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
import { msg, t } from "@/lib/i18n";

/** A plan's interval inside a line ("every 250 hours · …"), but "No schedule" kept as it reads on its own. */
const intervalPhrase = (words: string) => (words === t("No schedule") ? words : lowerFirst(words));

/** A history entry with who logged it. */
type Logged = EquipmentLog & { by: string | null };
const KIND_WORDS: Record<EquipmentLog["kind"], string> = { service: msg("Service"), repair: msg("Repair"), reading: msg("Reading"), note: msg("Note") };
/** The status as a tinted pill, as the list draws it. */
const STATUS_PILL = { active: "good", in_shop: "info", retired: undefined } as const;
/** How many history entries show before "N more". */
const HISTORY_SHOWN = 8;
const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);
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
      const row = unwrapOne(await supabase().from("equipment").select(EQUIPMENT_FIELDS).eq("id", id).maybeSingle(), t("This equipment")) as unknown as Equipment;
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
  useDocumentTitle(e?.name ?? t("Equipment"));
  useRememberRecent(session.company.id, e ? { kind: "equipment", id: e.id, title: e.name, subtitle: kindLabel(e.kind), path: `/equipment/${e.id}` } : null);

  const update = useMutation({
    meta: { success: (_: unknown, patch: Partial<Equipment>) => (patch.status === "in_shop" ? t("Marked in the shop") : patch.status === "retired" ? t("Retired") : t("Back in service")) },
    mutationFn: async (patch: Partial<Pick<Equipment, "status">>) => unwrap(await supabase().from("equipment").update(patch).eq("id", id)),
    onSuccess: () => refreshEquipment(queryClient),
  });
  const remove = useMutation({
    meta: { success: t("Equipment deleted") },
    mutationFn: async () => unwrap(await supabase().from("equipment").delete().eq("id", id)),
    onSuccess: () => {
      refreshEquipment(queryClient);
      navigate("/equipment", { replace: true });
    },
  });
  const removePlan = useMutation({
    meta: { success: t("Schedule removed") },
    mutationFn: async (planId: string) => unwrap(await supabase().from("equipment_plans").delete().eq("id", planId)),
    onSuccess: () => refreshEquipment(queryClient),
  });
  const setPlanActive = useMutation({
    meta: { success: (_: unknown, v: { active: boolean }) => (v.active ? t("Schedule turned back on") : t("Schedule paused")) },
    mutationFn: async ({ planId, active }: { planId: string; active: boolean }) => unwrap(await supabase().from("equipment_plans").update({ active }).eq("id", planId)),
    onSuccess: () => refreshEquipment(queryClient),
  });
  const removePaper = useMutation({
    meta: { success: t("Removed") },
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
      title: t("Entry deleted"),
      description: l.kind === "service" && l.plan_id ? t("Its schedule goes back to when it was done before.") : undefined,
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
  if (item.error || !e) return <PageError error={item.error} onRetry={() => item.refetch()} back={<BackLink to="/equipment">{t("Equipment")}</BackLink>} />;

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

  const askRetire = async () => (await confirm({ title: t("Retire {name}?", { name: e.name }), body: t("Use this when it's sold or scrapped. Its history stays and its maintenance stops coming due."), confirmLabel: t("Retire") })) && update.mutate({ status: "retired" });
  const setStatus = (status: Equipment["status"]) => (status === e.status ? undefined : status === "retired" ? void askRetire() : update.mutate({ status }));
  const more: MenuEntry[] = [
    { label: miles ? t("Log miles") : t("Log hours"), icon: "gauge", kbd: "M", hidden: retired || !metered, onSelect: () => setDialog({ log: "reading" }) },
    { label: t("Add a note"), icon: "note", kbd: "N", onSelect: () => setDialog({ log: "note" }) },
    { separator: true, hidden: !canManage },
    { label: t("Edit details"), icon: "edit", kbd: "E", hidden: !canManage, onSelect: () => setDialog("edit") },
    {
      label: t("Add"),
      icon: "plus",
      hidden: !canManage || retired,
      items: [
        { label: t("Maintenance schedule"), icon: "wrench", onSelect: () => setDialog({ plan: null }) },
        { label: t("Tags or inspection"), icon: "file", onSelect: () => setDialog({ paper: null }) },
      ],
    },
    {
      label: t("Status"),
      icon: "circle",
      end: t(STATUS_LABELS[e.status]),
      hidden: !canManage,
      items: [
        { label: t(STATUS_LABELS.active), checked: e.status === "active", onSelect: () => setStatus("active") },
        { label: t(STATUS_LABELS.in_shop), description: t("Crews know not to count on it"), checked: e.status === "in_shop", onSelect: () => setStatus("in_shop") },
        { label: t(STATUS_LABELS.retired), description: t("Sold or scrapped"), checked: retired, onSelect: () => setStatus("retired") },
      ],
    },
    { separator: true, hidden: !canManage },
    {
      label: t("Delete"),
      icon: "trash",
      danger: true,
      hidden: !canManage,
      onSelect: async () => {
        if (await confirm({ title: t("Delete {name}?", { name: e.name }), body: history.length ? t("Its maintenance history is deleted too. To keep the history, retire it instead.") : t("This can't be undone."), confirmLabel: t("Delete"), danger: true, typeToConfirm: history.length > 5 ? TYPE_DELETE : undefined })) remove.mutate();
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
        ? t("the same as last year by now")
        : change.change > 0
          ? t("{pct}% more than last year by now", { pct: Math.round(Math.abs(change.change) * 100) })
          : t("{pct}% less than last year by now", { pct: Math.round(Math.abs(change.change) * 100) });

  // Retired with no readings in the weeks shown: nothing to log any more, so no chart to ask for.
  const weeksSection = metered && !(retired && !weeks.some((w) => w != null)) && (
    <section className={styles.section} aria-labelledby="eq-weeks">
      <div className={styles.head}>
        <h2 className={styles.h2} id="eq-weeks">{miles ? t("Miles each week") : t("Hours each week")}</h2>
        <span className={styles.headNote}>{(readings.data ?? []).some((r) => r.trip) ? t("from trips and readings") : t("from readings")}</span>
      </div>
      {readings.isPending ? (
        <Skeleton height={220} radius={8} />
      ) : weeks.some((w) => w != null) ? (
        <>
          <MeterWeeksChart weeks={weeks} starts={starts} events={events} meter={e.meter} today={today} />
          <div className={styles.keys}>
            <span><i style={{ background: "var(--eq-slate)" }} />{miles ? t("Miles") : t("Hours")}</span>
            <span><em style={{ background: "var(--job)" }} />{t("Service")}</span>
            <span><em style={{ background: "var(--eq-amber)" }} />{t("Repair")}</span>
            {trend && (
              <span className={styles.keysQuiet}>
                {trend === "same" ? t("About as many {unit} the last 4 weeks as the 8 before", { unit }) : trend === "fewer" ? t("Fewer {unit} the last 4 weeks than the 8 before", { unit }) : t("More {unit} the last 4 weeks than the 8 before", { unit })}
              </span>
            )}
          </div>
        </>
      ) : (
        <p className={styles.none}>{miles ? t("Log the odometer at least twice, a week or more apart, to see miles each week.") : t("Log the hour meter at least twice, a week or more apart, to see hours each week.")}</p>
      )}
    </section>
  );

  const costSection = showCosts && (
    <section className={styles.section} aria-labelledby="eq-cost">
      <div className={styles.head}>
        <h2 className={styles.h2} id="eq-cost">{t("Cost to own")}</h2>
        <span className={styles.headNote}>{t("upkeep each year")}</span>
      </div>
      {upkeep.isPending ? (
        loadingRows(3)
      ) : years.length === 0 ? (
        <p className={styles.none}>{t("No upkeep logged yet. What a service or repair costs, logged with it, adds up here.")}</p>
      ) : (
        <>
          <CostYears years={years} boughtOn={e.purchased_on} thisYear={Number(year)} />
          <div className={styles.keys}>
            <span><i style={{ background: "var(--job)" }} />{t("Service")}</span>
            <span><i style={{ background: "var(--eq-amber)" }} />{t("Repairs")}</span>
          </div>
          <p className={styles.sentence}>
            {thisYear.total > 0
              ? lastYear.repairs > 0 && thisYear.repairs !== lastYear.repairs
                ? thisYear.repairs > lastYear.repairs
                  ? t("Repairs are {repairs} of this year's {total}, up from {last} last year.", { repairs: formatMoney(thisYear.repairs), total: formatMoney(thisYear.total), last: formatMoney(lastYear.repairs) })
                  : t("Repairs are {repairs} of this year's {total}, down from {last} last year.", { repairs: formatMoney(thisYear.repairs), total: formatMoney(thisYear.total), last: formatMoney(lastYear.repairs) })
                : t("Repairs are {repairs} of this year's {total}.", { repairs: formatMoney(thisYear.repairs), total: formatMoney(thisYear.total) })
              : t("Nothing logged this year yet.")}
            {" "}
            {e.purchased_on ? t("Upkeep since it was bought is {amount}.", { amount: formatMoney(allUpkeep) }) : t("Upkeep logged in all is {amount}.", { amount: formatMoney(allUpkeep) })}
          </p>
        </>
      )}
    </section>
  );

  return (
    <>
      <DetailHeader
        crumb={{ to: "/equipment", label: t("Equipment") }}
        title={e.name}
        status={<span className={styles.pill} data-tone={STATUS_PILL[e.status]}>{t(STATUS_LABELS[e.status])}</span>}
        meta={[
          model || kindLabel(e.kind),
          e.plate && t("Plate {plate}", { plate: e.plate }),
          e.crew ? <span key="crew" className={styles.crew}><i aria-hidden="true" style={{ background: e.crew.color || "var(--fill-3)" }} />{e.crew.name}</span> : t("No crew"),
        ]}
        actions={
          <>
            {!retired && <Button icon="wrench" onClick={() => setDialog({ log: "repair" })}>{t("Log a repair")}</Button>}
            {!retired && <Button variant="primary" icon="check" onClick={() => setDialog({ log: "service" })}>{t("Log service")}</Button>}
          </>
        }
        more={more}
      />

      <div className={styles.page}>
        {e.status === "in_shop" && (
          <div className="callout callout-warning">
            <Icon name="alert" size={16} />
            <div className="grow">{t("In the shop. Crews know not to count on it.")}</div>
            {canManage && <button type="button" className="link-btn" onClick={() => update.mutate({ status: "active" })}>{t("Back in service")}</button>}
          </div>
        )}

        <StatStrip label={t("{name} at a glance", { name: e.name })}>
          {metered && e.meter_reading != null && (
            <Stat
              label={miles ? t("Odometer") : t("Hour meter")}
              value={`${formatNumber(Number(e.meter_reading))} ${miles ? "mi" : "h"}`}
              note={e.meter_read_on ? (lastRead?.trip ? t("from a trip {date}", { date: dayInYear(e.meter_read_on, today) }) : t("read {date}", { date: dayInYear(e.meter_read_on, today) })) : undefined}
            />
          )}
          {metered && e.meter_reading == null && <Stat label={miles ? t("Odometer") : t("Hour meter")} value={t("Not read yet")} note={retired ? undefined : t("Log {unit} from More", { unit })} />}
          {rate && usage && <Stat label={miles ? t("Miles a day") : t("Hours a day")} value={rate} note={t("on average since {date}", { date: dayInYear(usage.from, today) })} />}
          {!retired && (
            <Stat
              label={t("Next due")}
              value={next ? next.name : t("Nothing")}
              tone={next?.state === "overdue" ? "danger" : next?.state === "due_soon" ? "warning" : undefined}
              note={next ? next.summary : due.length ? undefined : t("no schedules yet")}
            />
          )}
          {showCosts && <Stat label={t("Upkeep this year")} value={upkeep.isPending ? "…" : formatMoney(thisYear.total)} note={changeNote ?? undefined} />}
          {showCosts && (bought > 0 || allUpkeep > 0) && (
            <Stat
              label={t("Cost to own")}
              value={formatMoney(bought + allUpkeep)}
              note={bought > 0 ? (e.purchased_on ? t("bought for {price} in {month}", { price: formatMoney(bought), month: monthYear(e.purchased_on) }) : t("bought for {price}", { price: formatMoney(bought) })) : t("upkeep only, no price entered")}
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
              <h2 className={styles.h2} id="eq-plans">{t("Maintenance")}</h2>
              {due.length > 0 && <span className={styles.count}>{due.length}</span>}
              {canManage && !retired && <span className={styles.headAction}><Button size="sm" icon="plus" onClick={() => setDialog({ plan: null })}>{t("Add a schedule")}</Button></span>}
            </div>
            {plans.isPending && loadingRows(2)}
            {plans.data && due.length === 0 && (
              <p className={styles.none}>
                {retired ? t("Retired equipment has no maintenance due.") : paused.length ? t("No schedules running.") : t("No maintenance schedules yet. Oil changes, blade sharpening, inspections: anything that comes due by date, hours or miles.")}
              </p>
            )}
            {due.length > 0 && (
              <div className={styles.plans}>
                {due.map((p) => {
                  const left = dueProgress(p);
                  const used = left == null ? 0 : Math.min(1, Math.max(0, 1 - left));
                  const tone = p.state === "overdue" ? "danger" : p.state === "due_soon" ? "warning" : undefined;
                  const last = p.last_done_on
                    ? p.last_done_meter != null && p.every_meter && metered
                      ? t("Last at {reading} on {date}", { reading: formatMeter(p.last_done_meter, e.meter), date: dayInYear(p.last_done_on, today) })
                      : t("Last {date}", { date: dayInYear(p.last_done_on, today) })
                    : null;
                  // How long what's left of hours or miles lasts at the rate it runs.
                  const about = usage && p.meter_left != null && Number(p.meter_left) > 0 && p.days_left == null ? meterDueDate(Number(p.meter_left), usage, e.meter_read_on, today) : null;
                  const weeksLeft = about ? Math.round((Date.parse(about) - Date.parse(today)) / (7 * 86_400_000)) : null;
                  return (
                    <div key={p.plan_id} className={styles.plan}>
                      <span className={styles.planName}>
                        <b>{p.name}</b>
                        <span>{[intervalPhrase(describeInterval(p, e.meter)), last, p.notes].filter(Boolean).join(" · ")}</span>
                      </span>
                      <span className={styles.prog} data-tone={tone}>
                        <span className={styles.progBar} role="img" aria-label={t("{pct}% of the interval used", { pct: Math.round(used * 100) })}><i style={{ width: `${used * 100}%` }} /></span>
                        <span>
                          {weeksLeft != null && weeksLeft >= 1
                            ? weeksLeft === 1
                              ? t("{summary}, about a week", { summary: dueSummary(p) })
                              : t("{summary}, about {count} weeks", { summary: dueSummary(p), count: weeksLeft })
                            : dueSummary(p)}
                        </span>
                      </span>
                      <span className={styles.rowActions}>
                        <Button size="sm" icon="check" onClick={() => setDialog({ log: "service", planId: p.plan_id })}>{t("Log it done")}</Button>
                        {canManage && (
                          <Menu
                            triggerClassName="btn btn-sm btn-ghost btn-icon"
                            label={t("{name} actions", { name: p.name })}
                            title={p.name}
                            items={[
                              { label: t("Edit schedule"), icon: "edit", onSelect: () => setDialog({ plan: p }) },
                              { label: t("Pause"), icon: "pause", onSelect: () => setPlanActive.mutate({ planId: p.plan_id, active: false }) },
                              { separator: true },
                              { label: t("Remove"), icon: "trash", danger: true, onSelect: async () => (await confirm({ title: t("Remove \"{name}\"?", { name: p.name }), body: t("Past maintenance stays in the history."), confirmLabel: t("Remove"), danger: true })) && removePlan.mutate(p.plan_id) },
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
                <span>{t("Paused:")} {paused.map((p) => p.name).join(", ")}</span>
                {canManage && <button type="button" className="link-btn" onClick={() => paused.forEach((p) => setPlanActive.mutate({ planId: p.id, active: true }))}>{t("Turn back on")}</button>}
              </div>
            )}
          </section>

          {showPapers && (
            <section className={styles.section} aria-labelledby="eq-papers">
              <div className={styles.head}>
                <h2 className={styles.h2} id="eq-papers">{t("Tags and inspection")}</h2>
                {paperRows.length > 0 && <span className={styles.count}>{paperRows.length}</span>}
                {canManage && <span className={styles.headAction}><Button size="sm" icon="plus" onClick={() => setDialog({ paper: null })}>{t("Add")}</Button></span>}
              </div>
              {papers.isPending && loadingRows(1)}
              {papers.data && paperRows.length === 0 && <p className={styles.none}>{t("Registration, inspection sticker, insurance: anything that runs out on a date. You hear 30 days before.")}</p>}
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
                          {!p.expires_on ? t("Doesn't expire") : near ? expirySummary(p.days_left, p.expires_on) : t("Runs out {date}", { date: dayInYear(p.expires_on, today) })}
                        </span>
                        {canManage && (
                          <span className={styles.rowActions}>
                            {p.expires_on && <Button size="sm" variant="ghost" onClick={() => setDialog({ renew: p })}>{t("Renew")}</Button>}
                            <Menu
                              triggerClassName="btn btn-sm btn-ghost btn-icon"
                              label={t("{name} actions", { name: label })}
                              title={label}
                              items={[
                                { label: t("Edit"), icon: "edit", onSelect: () => setDialog({ paper: p }) },
                                { separator: true },
                                { label: t("Remove"), icon: "trash", danger: true, onSelect: async () => (await confirm({ title: t("Remove \"{name}\"?", { name: label }), body: t("Renewals stay in the history."), confirmLabel: t("Remove"), danger: true })) && removePaper.mutate(p.id) },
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
            <h2 className={styles.h2} id="eq-history">{t("History")}</h2>
            {history.length > 0 && <span className={styles.count}>{history.length}{history.length === 200 ? "+" : ""}</span>}
            <span className={styles.headNote}>{t("service, repairs, readings and notes")}</span>
          </div>
          {logs.isPending && loadingRows(3)}
          {logs.data && history.length === 0 && <p className={styles.none}>{t("Nothing logged yet.")}</p>}
          {history.length > 0 && (
            <div className={styles.log} ref={historyRef}>
              {shown.map((l) => {
                const mine = l.user_id === session.userId;
                const baseTitle = l.title || (l.kind === "note" ? t("Note") : l.kind === "repair" ? t("Repair") : t("Maintenance"));
                const title =
                  l.kind === "reading"
                    ? /^Trip( · |$)/.test(l.notes ?? "")
                      ? t("{reading}, from a trip", { reading: formatMeter(l.meter_reading, e.meter) })
                      : formatMeter(l.meter_reading, e.meter)
                    : l.kind === "service" && l.plan_id && l.meter_reading != null && metered
                      ? t("{title} at {reading}", { title: baseTitle, reading: formatMeter(l.meter_reading, e.meter) })
                      : baseTitle;
                const notes = l.kind === "reading" ? (l.notes ?? "").replace(/^Trip( · )?/, "") : l.notes;
                return (
                  <div key={l.id} className={styles.logRow}>
                    <span className={styles.logDay}>{dayInYear(l.done_on, today)}</span>
                    <i className={styles.logDot} data-kind={l.kind} aria-hidden="true" />
                    <span>
                      <b>{title}</b>
                      <small>{[t(KIND_WORDS[l.kind]), l.by, l.expense?.vendor].filter(Boolean).join(" · ")}</small>
                      {notes && <p className={styles.logNotes}>{notes}</p>}
                    </span>
                    <span className={styles.logAmount}>{l.expense ? (Number(l.expense.amount) % 1 ? formatMoneyCents(l.expense.amount) : formatMoney(l.expense.amount)) : null}</span>
                    <span className={styles.logActions}>
                      {(mine || canManage) && <Menu triggerClassName="btn btn-sm btn-ghost btn-icon" label={t("Entry actions")} title={title} items={[{ label: t("Delete entry"), icon: "trash", danger: true, onSelect: () => removeLater(l) }]} />}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
          {history.length > HISTORY_SHOWN && (
            <button type="button" className={styles.fold} aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>
              <Icon name={showAll ? "chevronDown" : "chevronRight"} size={15} />
              {showAll ? t("Show less") : t("{count} more", { count: history.length - HISTORY_SHOWN })}
            </button>
          )}
        </section>

        <div className={styles.columns}>
          <EquipmentPhotos photos={photos} name={e.name} />
          <section className={styles.section} aria-labelledby="eq-details">
            <div className={styles.head}>
              <h2 className={styles.h2} id="eq-details">{t("Details")}</h2>
              {canManage && <span className={styles.headAction}><Button size="sm" variant="ghost" icon="edit" onClick={() => setDialog("edit")}>{t("Edit")}</Button></span>}
            </div>
            {cover && (
              <a href={cover} target="_blank" rel="noreferrer" className={styles.cover}>
                <img src={cover} alt={e.name} />
              </a>
            )}
            <Facts>
              <Fact label={t("Type")}>{kindLabel(e.kind)}</Fact>
              <Fact label={t("Make and model")}>{model}</Fact>
              <Fact label={e.kind === "truck" || e.kind === "trailer" ? t("VIN or serial") : t("Serial")}>{e.serial}</Fact>
              <Fact label={t("Plate")}>{e.plate}</Fact>
              {stock.data && <Fact label={t("Parts")}><Link to={`/inventory/locations/${stock.data.id}`}>{t("See what's on it")}</Link></Fact>}
              <Fact label={t("Crew")}>{e.crew ? <span className={styles.crew}><i aria-hidden="true" style={{ background: e.crew.color || "var(--fill-3)" }} />{e.crew.name}</span> : t("Shared")}</Fact>
              <Fact label={t("Bought")}>{e.purchased_on ? formatDate(e.purchased_on) : null}</Fact>
              {showCosts && <Fact label={t("Bought for")}>{bought > 0 ? formatMoneyCents(bought) : null}</Fact>}
              <Fact label={t("Notes")} wide>{e.notes && <span className="pre-wrap">{e.notes}</span>}</Fact>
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
