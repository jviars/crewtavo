/**
 * The businesses the company hires for jobs (Subs-List.dc.html): chips for the active subs, those
 * whose paperwork needs something, those owed and those turned off, by trade and by search; four
 * figures (paperwork to chase, owed now, paid this year with how many get a 1099, offers waiting for
 * an answer); the subs grouped needs paperwork, then all in order, each with their contact, their
 * W-9, liability and workers' comp as dots with the problem in words, what they were paid this year
 * and what they're owed, and Ask for it; then what's owed by sub, to mark paid, beside what was paid
 * to subs each month this year; and a quiet line saying how subs are reminded, which opens the
 * reminders and sign-in codes. Year-end totals and the workers' comp audit are a click away. On a
 * phone the list is the app's inbox rows.
 */
import { subSettings, usesIrsForms } from "@crewtavo/core/subs";
import { useQuery } from "@tanstack/react-query";
import { useDeferredValue, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Button, cx } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { InboxGroup, InboxList, InboxRow, ListFoot, type GroupTone } from "@/components/ui/InboxList";
import { Menu, type MenuEntry } from "@/components/ui/Menu";
import { PageHeader } from "@/components/ui/PageHeader";
import { InboxPageSkeleton } from "@/components/ui/Skeleton";
import { EmptyState, ErrorState, NoAccess } from "@/components/ui/States";
import { Stat, StatStrip } from "@/components/ui/StatStrip";
import { SearchField } from "@/components/ui/Toolbar";
import { searchTerm } from "@/lib/api";
import { companyCountry, formatMoney, formatNumber, todayIn } from "@/lib/format";
import { useSession } from "@/lib/session";
import { money, OwedCard } from "./OwedCard";
import { inOrder, needsAttention, paperworkBySub, type PaperworkRow } from "./paperwork";
import { useOffersOut, useOwed, useSubsPaid, useYearTotals } from "./payData";
import { MonthBars, PaperDots, Tile, useNarrow } from "./SubCharts";
import { SendLinkDialog, SubDialog } from "./SubDialogs";
import { chaseCounts, chaseNote, dayWords, monthName, owedBySub, paidThisYear, paperworkProblem, reminderLine, waiting, waitingNote, type OwedGroup } from "./subFigures";
import { SubSettingsDialog } from "./SubSettings";
import styles from "./Subs.module.css";
import { loadSubs, managesSubs, useSubPaperwork, type Sub } from "./subsData";
import { msg, t, T } from "@/lib/i18n";

type Show = "all" | "attention" | "owed" | "off";
const SHOWS: ReadonlyArray<{ key: Show; label: string }> = [
  { key: "all", label: msg("Active") },
  { key: "attention", label: msg("Needs paperwork") },
  { key: "owed", label: msg("Owed") },
  { key: "off", label: msg("Inactive") },
];

/** The list in what-needs-doing order: subs whose paperwork needs something, then the rest. Empty groups are left out. */
export function groupSubs<T>(rows: readonly T[], needs: (row: T) => boolean) {
  return [
    { key: "attention", label: t("Needs paperwork"), tone: "danger" as GroupTone, icon: "alert" as const, dot: "var(--danger)", rows: rows.filter(needs) },
    { key: "ok", label: t("All in order"), tone: undefined, icon: undefined, dot: "var(--dot-good)", rows: rows.filter((r) => !needs(r)) },
  ].filter((g) => g.rows.length > 0);
}

/** A group longer than this shows its first rows and a line to show the rest. */
const FOLD_AT = 30;
const FOLDED = 25;

export function SubsPage() {
  const session = useSession();
  if (!managesSubs(session)) return <NoAccess title={t("Subcontractors")} />;
  return <SubsList />;
}

function SubsList() {
  const session = useSession();
  // The year-end totals are for 1099s, and the W-9 is asked for: a US business's (core usesIrsForms).
  const irs = usesIrsForms(companyCountry());
  const { company } = session;
  const tz = company.timezone;
  const today = todayIn(tz);
  const year = Number(today.slice(0, 4));
  const thisMonth = Number(today.slice(5, 7)) - 1;
  const navigate = useNavigate();
  const narrow = useNarrow();
  const [params, setParams] = useSearchParams();
  const shown = params.get("show");
  const show: Show = shown === "attention" || shown === "owed" || shown === "off" ? shown : "all";
  const setShow = (key: Show) => setParams(key === "all" ? {} : { show: key }, { replace: true });
  // null: every trade; "": subs with none.
  const [trade, setTrade] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [asking, setAsking] = useState<Sub | null>(null);
  const [settings, setSettings] = useState(false);
  const [unfolded, setUnfolded] = useState<Set<string>>(new Set());
  const term = useDeferredValue(searchTerm(search).toLowerCase());

  const list = useQuery({
    queryKey: ["subs", company.id, "list"],
    queryFn: () => loadSubs(company.id),
  });
  const all = useMemo(() => list.data ?? [], [list.data]);
  const any = all.length > 0;
  const paperwork = useSubPaperwork(company.id);
  const owed = useOwed(company.id, any);
  const paid = useSubsPaid(company.id, year, any);
  const offers = useOffersOut(company.id, any);
  const paidFig = useMemo(() => paidThisYear(paid.data ?? [], year, tz), [paid.data, year, tz]);
  const totals = useYearTotals(year, irs && paidFig.jobs > 0);
  const bySub = useMemo(() => paperworkBySub(paperwork.data ?? []), [paperwork.data]);
  const statusOf = (s: Sub): PaperworkRow[] => bySub.get(s.id) ?? inOrder([]);
  // Chips and groups only from statuses that loaded: a failed load isn't "missing".
  const ready = Boolean(paperwork.data);
  const owedGroups = useMemo(() => owedBySub(owed.data ?? []), [owed.data]);
  const owedOf = useMemo(() => new Map(owedGroups.map((g) => [g.subId, g])), [owedGroups]);
  const out = waiting(offers.data ?? []);

  // The trades there are, for the trade filter.
  const trades = useMemo(() => [...new Set(all.map((s) => s.trade?.trim()).filter((t): t is string => Boolean(t)))].sort((a, b) => a.localeCompare(b)), [all]);
  const inTrade = (s: Sub) => trade === null || (trade === "" ? !s.trade?.trim() : s.trade?.trim() === trade);
  const mine = all.filter(inTrade);
  const active = mine.filter((s) => s.active);
  const needs = (s: Sub) => s.active && ready && needsAttention(statusOf(s));
  const lists: Record<Show, Sub[]> = {
    all: active,
    attention: active.filter(needs),
    owed: mine.filter((s) => owedOf.has(s.id)),
    off: mine.filter((s) => !s.active),
  };
  const rows = lists[show].filter((s) => !term || [s.name, s.contact_name, s.trade, s.phone, s.email].some((v) => v?.toLowerCase().includes(term)));
  const groups = show === "off" || !ready ? [{ key: "all", label: null, tone: undefined, icon: undefined, dot: null, rows }] : groupSubs(rows, needs);
  const paidMax = Math.max(0, ...rows.map((s) => paidFig.bySub.get(s.id)?.amount ?? 0));

  // The figures, for every active sub whatever the filters.
  const everyActive = all.filter((s) => s.active);
  const chase = chaseCounts(everyActive.map(statusOf));
  const toChase = ready ? everyActive.filter((s) => needsAttention(statusOf(s))).length : 0;
  const owedTotal = Math.round(owedGroups.reduce((s, g) => s + g.total * 100, 0)) / 100;
  const owedJobs = owedGroups.reduce((s, g) => s + g.pays.length, 0);
  const subsPaid = totals.data ? totals.data.subs.filter((s) => s.payments > 0 || Number(s.total) > 0).length : paidFig.bySub.size;
  // In January this year's 1099s are a year off; the rest of the year they go out next January.
  const when1099 = thisMonth === 0 ? t("next January") : t("in January");
  const noW9 = useMemo(() => new Set(irs && paperwork.data ? [...bySub].filter(([, r]) => r.some((p) => p.requirement === "w9" && p.state === "missing")).map(([id]) => id) : []), [irs, paperwork.data, bySub]);

  if (list.isPending) return <InboxPageSkeleton tabs={4} groups={2} />;

  const more: MenuEntry[] = [
    { label: t("Year-end totals"), icon: "file", hidden: !irs || !narrow, onSelect: () => navigate("/subs/1099") },
    { label: t("Workers' comp audit"), icon: "clipboard", onSelect: () => navigate("/subs/workers-comp") },
    { separator: true },
    { label: t("Reminders and sign-in codes"), icon: "settings", onSelect: () => setSettings(true) },
  ];
  const tradeLabel = trade === null ? t("All trades") : trade === "" ? t("No trade") : trade;
  const emptyTitle: Record<Show, string> = { all: t("No active subs"), attention: t("Everyone's paperwork is in order"), owed: t("Nobody is owed anything"), off: t("No subs are turned off") };

  return (
    <div className={styles.page}>
      <PageHeader
        title={t("Subcontractors")}
        actions={
          <>
            {any && <Menu label={t("More")} title={t("Subcontractors")} items={more} />}
            {any && irs && <Link className="btn hide-mobile" to="/subs/1099">{t("Year-end totals")}</Link>}
            <Button variant="primary" icon="plus" onClick={() => setParams({ new: "1" }, { replace: true })}>{t("Add a sub")}</Button>
          </>
        }
      />

      {any && (
        <div className={styles.controls}>
          <div className={styles.chips} role="group" aria-label={t("Show")}>
            {SHOWS.map((f) => {
              const count = f.key === "attention" && !ready ? null : f.key === "owed" && !owed.data ? null : lists[f.key].length;
              return (
                <button key={f.key} type="button" className={styles.chip} aria-pressed={show === f.key} onClick={() => setShow(f.key)}>
                  {t(f.label)}
                  {count != null && <span>{formatNumber(count)}</span>}
                </button>
              );
            })}
          </div>
          <span className={styles.grow} />
          {trades.length > 0 && (
            <Menu
              label={t("Filter by trade")}
              title={t("Trade")}
              align="end"
              triggerClassName={cx("btn", styles.select)}
              trigger={<>{tradeLabel}<Icon name="chevronDown" size={15} /></>}
              items={[
                { label: t("All trades"), checked: trade === null, onSelect: () => setTrade(null) },
                ...trades.map((t) => ({ label: t, checked: trade === t, onSelect: () => setTrade(t) })),
                ...(all.some((s) => !s.trade?.trim()) ? [{ label: t("No trade"), checked: trade === "", onSelect: () => setTrade("") }] : []),
              ]}
            />
          )}
          <div className={styles.search}>
            <SearchField value={search} onChange={setSearch} placeholder={t("Name, trade or phone")} label={t("Search subs: name, contact, trade or phone")} />
          </div>
        </div>
      )}

      {any && (
        <StatStrip label={t("Subcontractors at a glance")}>
          <Stat
            label={t("Paperwork to chase")}
            value={ready ? formatNumber(toChase) : "…"}
            tone={chase.bad ? "danger" : toChase ? "warning" : undefined}
            note={ready ? chaseNote(chase) : paperwork.error ? t("couldn't load") : undefined}
            onClick={toChase ? () => setShow("attention") : undefined}
            title={toChase ? t("Show whose paperwork needs something") : undefined}
          />
          <Stat
            label={t("Owed now")}
            value={owed.data ? money(owedTotal) : "…"}
            note={owed.data ? (owedJobs ? t.plural(owedJobs, { one: "{count} job done, not paid", other: "{count} jobs done, not paid" }, { count: owedJobs }) : t("nothing waiting to be paid")) : undefined}
            onClick={owedJobs ? () => setShow("owed") : undefined}
            title={owedJobs ? t("Show who's owed") : undefined}
          />
          <Stat
            label={t("Paid this year")}
            value={paid.data ? formatMoney(paidFig.amount) : "…"}
            note={
              !paid.data ? undefined
              : !paidFig.jobs ? t("nothing paid yet")
              : irs && totals.data ? t("{needing} of {paid} get a 1099 {when}", { needing: totals.data.needing_1099, paid: subsPaid, when: when1099 })
              : t("{jobs}, {subs}", { jobs: t.plural(paidFig.jobs, { one: "{count} job", other: "{count} jobs" }), subs: t.plural(paidFig.bySub.size, { one: "{count} sub", other: "{count} subs" }) })
            }
            to={irs ? `/subs/1099?year=${year}` : undefined}
            title={irs ? t("Year-end totals") : undefined}
          />
          <Stat label={t("Offers waiting")} value={offers.data ? formatNumber(out.length) : "…"} note={offers.data ? waitingNote(out, tz, today) : undefined} />
        </StatStrip>
      )}

      {paperwork.error && !paperwork.data && everyActive.length > 0 && (
        <ErrorState compact title={t("Couldn't load their paperwork")} error={paperwork.error} onRetry={() => paperwork.refetch()} />
      )}

      {list.error && !list.data ? (
        <ErrorState error={list.error} onRetry={() => list.refetch()} />
      ) : !any ? (
        // Add a sub is the page header's button, so it isn't repeated here.
        <EmptyState icon="users" title={t("Keep your subs' paperwork in one place")}>
          {irs
            ? t("Add the crews you hire for jobs and keep their W-9 and insurance certificates current. Up-to-date certificates can save you real money at your workers' comp audit.")
            : t("Add the crews you hire for jobs and keep their insurance certificates current. Up-to-date certificates can save you real money at your workers' comp audit.")}
        </EmptyState>
      ) : rows.length === 0 ? (
        term ? (
          <EmptyState icon="search" title={t("Nothing matches")} action={<Button onClick={() => setSearch("")}>{t("Clear search")}</Button>} />
        ) : (
          <EmptyState icon={show === "attention" ? "check" : "users"} title={emptyTitle[show]} action={trade !== null ? <Button onClick={() => setTrade(null)}>{t("Show all trades")}</Button> : undefined} />
        )
      ) : narrow ? (
        <InboxList label={t("Subcontractors")} foot={<ListFoot>{rows.length} {rows.length === 1 ? t("sub") : t("subs")}</ListFoot>}>
          {groups.map((g) => (
            <InboxGroup key={g.key} label={g.label ?? undefined} count={g.label ? g.rows.length : undefined} tone={g.tone} icon={g.icon}>
              {g.rows.map((s) => {
                const problem = s.active && ready ? paperworkProblem(statusOf(s), today) : null;
                const owes = owedOf.get(s.id);
                return (
                  <InboxRow
                    key={s.id}
                    to={`/subs/${s.id}`}
                    title={s.name}
                    square
                    avatar={<Tile id={s.id} name={s.name} />}
                    badge={s.trade ? <span className="tag">{s.trade}</span> : undefined}
                    subject={[s.contact_name, s.phone].filter(Boolean).join(" · ") || s.email || undefined}
                    meta={!s.active ? t("Turned off") : problem ? <span className={styles.issue} data-tone={problem.tone}>{problem.text}</span> : ready ? <PaperDots statuses={statusOf(s)} /> : null}
                    aside={owes ? <span className={styles.asideOwed}><b>{money(owes.total)}</b>{t("owed")}</span> : undefined}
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
              <th scope="col" style={{ width: "23%" }}>{t("Subcontractor")}</th>
              <th scope="col" style={{ width: "15%" }}>{t("Contact")}</th>
              <th scope="col">{t("Paperwork")}</th>
              <th scope="col" style={{ width: "18%" }}>{t("Paid this year")}</th>
              <th scope="col" className={styles.num} style={{ width: "9%" }}>{t("Owed")}</th>
              <th scope="col" className={styles.num} style={{ width: "11%" }}><span className="sr-only">{t("Action")}</span></th>
            </tr>
          </thead>
          <tbody>
            {groups.map((g) => {
              const folded = g.rows.length > FOLD_AT && !unfolded.has(g.key);
              const list = folded ? g.rows.slice(0, FOLDED) : g.rows;
              return [
                g.label && (
                  <tr key={`h-${g.key}`} className={styles.groupHead}>
                    <th colSpan={6} scope="colgroup"><i style={{ background: g.dot ?? undefined }} aria-hidden="true" />{g.label}<span>{g.rows.length}</span></th>
                  </tr>
                ),
                ...list.map((s) => (
                  <SubRow key={s.id} s={s} statuses={statusOf(s)} ready={ready} paid={paidFig.bySub.get(s.id)} paidMax={paidMax} owed={owedOf.get(s.id)} today={today} onAsk={() => setAsking(s)} />
                )),
                g.rows.length > FOLD_AT && (
                  <tr key={`f-${g.key}`} className={styles.foldRow}>
                    <td colSpan={6}>
                      <button type="button" className={styles.fold} aria-expanded={!folded} onClick={() => setUnfolded((u) => { const n = new Set(u); if (n.has(g.key)) n.delete(g.key); else n.add(g.key); return n; })}>
                        <Icon name={folded ? "chevronRight" : "chevronDown"} size={15} />
                        {folded ? t("{count} more", { count: g.rows.length - FOLDED }) : t("Show less")}
                      </button>
                    </td>
                  </tr>
                ),
              ];
            })}
          </tbody>
        </table>
      )}

      {any && (owedJobs > 0 || paidFig.jobs > 0 || owed.error) && (
        <div className={styles.two}>
          <OwedCard groups={owedGroups as OwedGroup<NonNullable<typeof owed.data>[number]>[]} total={owedTotal} noW9={noW9} today={today} error={owed.error} onRetry={() => owed.refetch()} />
          <section className={styles.section} aria-labelledby="subs-paid">
            <div className={styles.head}>
              <h2 className={styles.h2} id="subs-paid">{t("Paid to subs")}</h2>
              <span className={styles.headFigure}>{formatMoney(paidFig.amount)}</span>
              <span className={styles.headNote}>{t("by month, {year}", { year })}</span>
            </div>
            {paid.error && !paid.data ? (
              <ErrorState compact title={t("Couldn't load what was paid")} error={paid.error} onRetry={() => paid.refetch()} />
            ) : (
              <>
                <MonthBars months={paidFig.months.map((m, i) => (i > thisMonth ? { amount: 0, jobs: 0 } : m))} now={thisMonth} label={t("Paid to subs each month of {year}", { year })} />
                <p className={styles.note}>
                  {t("{month} so far.", { month: monthName(thisMonth) })}
                  {irs && <> <T text="Year-end totals for 1099s are under <link>Year-end totals</link>." link={(inner) => <Link to={`/subs/1099?year=${year}`}>{inner}</Link>} /></>}
                </p>
              </>
            )}
          </section>
        </div>
      )}

      {any && (
        <p className={styles.foot}>
          {reminderLine(subSettings(company.settings).remind_subs, session.config.features)}
          {" · "}
          <button type="button" className={styles.footLink} onClick={() => setSettings(true)}>{t("Change")}</button>
        </p>
      )}

      {params.get("new") === "1" && <SubDialog sub={null} onClose={() => setParams({}, { replace: true })} onSaved={(id) => navigate(`/subs/${id}`)} />}
      {asking && <SendLinkDialog sub={asking} paperwork={statusOf(asking)} onClose={() => setAsking(null)} />}
      {settings && <SubSettingsDialog onClose={() => setSettings(false)} />}
    </div>
  );
}

/** One sub in the list: the whole row opens their page; Ask for it (or Check it) stays a button of its own. */
function SubRow({ s, statuses, ready, paid, paidMax, owed, today, onAsk }: {
  s: Sub;
  statuses: PaperworkRow[];
  ready: boolean;
  paid: { amount: number; jobs: number; last: string } | undefined;
  paidMax: number;
  owed: OwedGroup<unknown> | undefined;
  today: string;
  onAsk: () => void;
}) {
  const problem = s.active && ready ? paperworkProblem(statuses, today) : null;
  return (
    <tr className={styles.row}>
      <td>
        <span className={styles.name}>
          <Tile id={s.id} name={s.name} />
          <span>
            <Link to={`/subs/${s.id}`} className={styles.rowLink}>{s.name}</Link>
            {s.trade && <small>{s.trade}</small>}
          </span>
        </span>
      </td>
      <td>
        <span className={styles.who}>
          {s.contact_name && <b>{s.contact_name}</b>}
          {(s.phone || (!s.contact_name && s.email)) && <small>{s.phone || s.email}</small>}
          {!s.contact_name && !s.phone && !s.email && <span className={styles.quiet}>—</span>}
        </span>
      </td>
      <td>
        {!s.active ? (
          <span className={styles.quiet}>{t("Turned off")}</span>
        ) : ready ? (
          <>
            <PaperDots statuses={statuses} />
            {problem && <span className={styles.issue} data-tone={problem.tone}>{problem.text}{problem.more ? t(" · {count} more", { count: problem.more }) : ""}</span>}
          </>
        ) : null}
      </td>
      <td>
        {paid ? (
          <>
            <span className={styles.paidBar}>
              <span><i style={{ width: `${paidMax ? Math.max(2, (paid.amount / paidMax) * 100) : 0}%` }} /></span>
              <b>{formatMoney(paid.amount)}</b>
            </span>
            <small className={styles.jobs}>{t("{jobs} · last {when}", { jobs: t.plural(paid.jobs, { one: "{count} job", other: "{count} jobs" }), when: dayWords(paid.last, today) })}</small>
          </>
        ) : (
          <span className={styles.quiet}>{t("Nothing yet")}</span>
        )}
      </td>
      <td className={styles.num}>
        {owed ? (
          <>
            <b>{money(owed.total)}</b>
            <small className={styles.jobs}>{owed.pays.length} {owed.pays.length === 1 ? t("job") : t("jobs")}</small>
          </>
        ) : (
          <span className={styles.quiet} aria-label={t("Nothing owed")}>—</span>
        )}
      </td>
      <td className={styles.num}>
        {problem && (problem.tone === "check" ? (
          <Link className={cx("btn btn-sm", styles.ask)} to={`/subs/${s.id}`}><Icon name="check" size={15} />{t("Check it")}</Link>
        ) : (
          <Button size="sm" icon="send" className={styles.ask} onClick={onAsk}>{t("Ask for it")}</Button>
        ))}
      </td>
    </tr>
  );
}
