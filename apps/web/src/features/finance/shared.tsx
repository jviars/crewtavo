/**
 * What Finance and Metrics share: the date range in the address bar and its control (‹ the range ⌄ ›
 * as one hairline group), the sections' tabs, and the loading and error wrapper around a tab.
 */
import { useQuery } from "@tanstack/react-query";
import type { KeyboardEvent, ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { Button, cx } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { Menu, type MenuEntry } from "@/components/ui/Menu";
import { PageHeader } from "@/components/ui/PageHeader";
import { CardSkeleton, Loading, StatsSkeleton } from "@/components/ui/Skeleton";
import { ErrorState } from "@/components/ui/States";
import { api } from "@/lib/api";
import { companyCountry, formatNumber, todayIn } from "@/lib/format";
import { useSession } from "@/lib/session";
import styles from "./Finance.module.css";
import { beforeWords } from "./figures";
import { calendarWords, PRESETS, resolveRange, shortDate, stepRange, type PresetKey, type Range } from "./range";
import { getLocale, msg, t } from "@/lib/i18n";

export interface TeamMember { user_id: string; labor_rate: number | null; active: boolean; profile: { full_name: string; color: string | null } | null; sub?: { id: string; name: string } }
export { memberName } from "../subs/memberName";

export { timeRates, type Rates } from "./jobCosts";

/** A share in whole percent; nothing (an empty cell, not "—") when there's nothing to divide by. */
export const pct = (n: number, d: number) => (d > 0 ? `${Math.round((n / d) * 100)}%` : "");
export const hrs = (n: number) => (n > 0 && n < 1 ? `${Math.max(1, Math.round(n * 60))} min` : `${formatNumber(n, n < 10 && n % 1 ? 1 : 0)} h`);
/** Hours written out in a sentence; English keeps the exact long form the reports have always used ("1 hours"). */
export const longHours = (n: number) => {
  if (n > 0 && n < 1) return hrs(n);
  const count = formatNumber(n, n < 10 && n % 1 ? 1 : 0);
  return t.locale === "en" ? `${count} hours` : t.plural(n, { one: "{count} hour", other: "{count} hours" }, { count });
};
export const sum = <T,>(rows: T[], f: (r: T) => number) => rows.reduce((s, r) => s + (f(r) || 0), 0);
export const plural = (n: number, one: string, many = `${one}s`) => `${formatNumber(n)} ${n === 1 ? one : many}`;

/** Counted nouns as the reports use them, grouped in the reader's language ("1,234 jobs"). */
const counted = (n: number) => ({ count: formatNumber(n) });
export const dayCount = (n: number) => t.plural(n, { one: "{count} day", other: "{count} days" }, counted(n));
export const invoiceCount = (n: number) => t.plural(n, { one: "{count} invoice", other: "{count} invoices" }, counted(n));
export const openInvoiceCount = (n: number) => t.plural(n, { one: "{count} open invoice", other: "{count} open invoices" }, counted(n));
export const paymentCount = (n: number) => t.plural(n, { one: "{count} payment", other: "{count} payments" }, counted(n));
export const refundCount = (n: number) => t.plural(n, { one: "{count} refund", other: "{count} refunds" }, counted(n));
export const clientCount = (n: number) => t.plural(n, { one: "{count} client", other: "{count} clients" }, counted(n));
export const jobCount = (n: number) => t.plural(n, { one: "{count} job", other: "{count} jobs" }, counted(n));
export const itemCount = (n: number) => t.plural(n, { one: "{count} item", other: "{count} items" }, counted(n));
export const serviceCount = (n: number) => t.plural(n, { one: "{count} service", other: "{count} services" }, counted(n));
export const visitCount = (n: number) => t.plural(n, { one: "{count} visit", other: "{count} visits" }, counted(n));
export const quoteCount = (n: number) => t.plural(n, { one: "{count} quote", other: "{count} quotes" }, counted(n));
export const requestCount = (n: number) => t.plural(n, { one: "{count} request", other: "{count} requests" }, counted(n));
export const personCount = (n: number) => t.plural(n, { one: "{count} person", other: "{count} people" }, counted(n));
export const timedArrivalCount = (n: number) => t.plural(n, { one: "{count} timed arrival", other: "{count} timed arrivals" }, counted(n));

export function useTeam() {
  const session = useSession();
  // Subs too: one the office keeps hours for has time in these reports (GET /team?with_subs=1).
  return useQuery({ queryKey: ["team", session.company.id, "with-subs"], staleTime: 5 * 60_000, queryFn: () => api.get<TeamMember[]>("/team?with_subs=1") });
}

/** The date range (and tab) kept in the address bar, so a view can be bookmarked or shared. */
export function useRangeParams() {
  const session = useSession();
  const [params, setParams] = useSearchParams();
  const tz = session.company.timezone;
  const today = todayIn(tz);
  const presetKey = (PRESETS.find((p) => p.key === params.get("range"))?.key ?? "month") as PresetKey;
  const range = resolveRange(presetKey, today, tz, { from: params.get("from"), to: params.get("to") }, companyCountry(), getLocale());
  const update = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) v === null ? next.delete(k) : next.set(k, v);
    setParams(next, { replace: true });
  };
  return { params, today, presetKey, range, update };
}
export type RangeParams = ReturnType<typeof useRangeParams>;

/** Carries the date range to another page's address: "range=month", or a custom range's dates. */
export const rangeQuery = (range: Range) => (range.key === "custom" ? `range=custom&from=${range.from}&to=${range.to}` : `range=${range.key}`);

/** The preset names, kept here rather than in core's REPORT_PRESETS: assistants read those in English. */
export const PRESET_WORDS: Record<PresetKey, string> = {
  month: msg("This month"),
  last_month: msg("Last month"),
  "30d": msg("Last 30 days"),
  "90d": msg("Last 90 days"),
  quarter: msg("This quarter"),
  last_quarter: msg("Last quarter"),
  year: msg("This year"),
  last_year: msg("Last year"),
  custom: msg("Custom"),
};
export const presetWords = (key: PresetKey) => t(PRESET_WORDS[key]);

/** The button's words: the preset ("This month"), a whole month, quarter or year ("October 2026"), or "Custom range". */
const rangeButtonWords = (range: Pick<Range, "key" | "from" | "to">) =>
  range.key === "custom" ? (calendarWords(range.from, range.to, companyCountry(), getLocale()) ?? t("Custom range")) : presetWords(range.key);

/**
 * A custom range's two date boxes: for dates of the person's own, or once they pick Custom range. A
 * whole month, quarter or year stepped to with ‹ › is named on the button ("September 2026"), so it
 * needs no boxes under it.
 */
const showDates = ({ presetKey, range, params }: RangeParams) => presetKey === "custom" && (params.get("dates") === "edit" || !calendarWords(range.from, range.to));

/** ‹ or ›: the range one step earlier or later by its own length (core stepRange); later stops at today. */
function StepRange({ state, by }: { state: RangeParams; by: -1 | 1 }) {
  const { range, today, update } = state;
  const next = stepRange(range, by, today);
  const words = next && rangeButtonWords(resolveRange(next.key, today, "UTC", next, undefined, getLocale()));
  const name = by < 0 ? t("Earlier: {range}", { range: words }) : next ? t("Later: {range}", { range: words }) : t("Later: this range already reaches today");
  return (
    <Button
      variant="ghost"
      size="sm"
      icon={by < 0 ? "chevronLeft" : "chevronRight"}
      className={styles.step}
      disabled={!next}
      aria-label={name}
      title={name}
      onClick={() => next && update({ range: next.key, from: next.from ?? null, to: next.to ?? null, dates: null })}
    />
  );
}

/** A custom range's two dates. */
export function CustomRange({ state }: { state: RangeParams }) {
  const { range, update } = state;
  return (
    <div className={styles.custom} role="group" aria-label={t("Custom range")}>
      <input className="input" type="date" value={range.from} max={range.to} onChange={(e) => e.target.value && update({ from: e.target.value })} aria-label={t("From")} />
      <span>{t("to", { context: "date range" })}</span>
      <input className="input" type="date" value={range.to} min={range.from} onChange={(e) => e.target.value && update({ to: e.target.value })} aria-label={t("To")} />
    </div>
  );
}

/**
 * The date range: a small button saying the range ("This month ⌄") that opens a menu of the presets,
 * the chosen one checked, then Custom range. With a custom range its two dates follow, unless
 * `dates` is false (RangeHeader puts them on their own line under the title).
 */
export function RangePicker({ state, dates = true }: { state: RangeParams; dates?: boolean }) {
  const { presetKey, range, update } = state;
  const items: MenuEntry[] = [
    ...PRESETS.filter((p) => p.key !== "custom").map((p) => ({ label: presetWords(p.key), checked: presetKey === p.key, onSelect: () => update({ range: p.key, from: null, to: null, dates: null }) })),
    { separator: true },
    { label: t("Custom range"), checked: presetKey === "custom", onSelect: () => update({ range: "custom", from: range.from, to: range.to, dates: "edit" }) },
  ];
  const menu = (
    <Menu
      items={items}
      label={t("Date range: {range}", { range: rangeButtonWords(range) })}
      title={t("Date range")}
      align="end"
      triggerClassName={cx("btn btn-sm", styles.rangeBtn)}
      trigger={<>{rangeButtonWords(range)}<Icon name="chevronDown" size={14} /></>}
    />
  );
  // One hairline group, ‹ the range ⌄ › (Finance and Metrics boards' .rng), on a phone as on a computer.
  const stepped = <div className={styles.rng} role="group" aria-label={t("Date range")}><StepRange state={state} by={-1} />{menu}<StepRange state={state} by={1} /></div>;
  if (!dates || !showDates(state)) return stepped;
  return <div className={styles.picker}><CustomRange state={state} />{stepped}</div>;
}

/** Two dates in words: "Oct 1 – Oct 20", with the year when it isn't this one ("Jan 2 – Dec 31, 2024"). */
export function datesWords(from: string, to: string, today: string): string {
  const year = to.slice(0, 4) !== today.slice(0, 4) || from.slice(0, 4) !== today.slice(0, 4) ? to.slice(0, 4) : null;
  if (from === to) return year ? t("{date}, {year}", { date: shortDate(from), year }) : shortDate(from);
  return year ? t("{from} – {to}, {year}", { from: shortDate(from), to: shortDate(to), year }) : t("{from} – {to}", { from: shortDate(from), to: shortDate(to) });
}

/** The range in words: "Oct 1 – Oct 20 · 20 days", with the year when it isn't this one. */
export function rangeWords(range: Range, today: string): string {
  return t("{dates} · {days}", { dates: datesWords(range.from, range.to, today), days: dayCount(range.days) });
}

/** Ids that tie a section's tab to its panel. */
export const tabId = (key: string) => `report-tab-${key}`;
export const PANEL_ID = "report-panel";

/**
 * The page title with the range in words under it and its menu beside it, then the sections as
 * underline tabs (chips on a phone). Arrow keys, Home and End move between the tabs. `compared`
 * says what the figures are set against: "Sep 13 – Dec 11 · 90 days, compared with the 90 days before".
 */
export function RangeHeader<K extends string>({ title, state, tabs, tab, extra, undated, compared }: { title: string; state: RangeParams; tabs: ReadonlyArray<{ key: K; label: string }>; tab: K; /** Shown before the range picker (Metrics' Save view). */ extra?: ReactNode; /** A tab with no dates of its own (Metrics → Saved) shows this line instead of the range and its picker. */ undated?: string; /** The tabs compare each figure with the same length of time before. */ compared?: boolean }) {
  const { range, today, update } = state;
  const first = tabs[0]?.key;
  const open = (key: K) => update({ tab: key === first ? null : key });
  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    const at = tabs.findIndex((t) => t.key === tab);
    const to = e.key === "ArrowRight" ? (at + 1) % tabs.length : e.key === "ArrowLeft" ? (at - 1 + tabs.length) % tabs.length : e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    open(tabs[to]!.key);
    document.getElementById(tabId(tabs[to]!.key))?.focus();
  };
  return (
    <>
      <PageHeader title={title} lede={undated ?? (compared ? t("{range}, compared with {before}", { range: rangeWords(range, today), before: beforeWords(range.days) }) : rangeWords(range, today))} actions={undated === undefined && <>{extra}<RangePicker state={state} dates={false} /></>}>
        {undated === undefined && showDates(state) && <CustomRange state={state} />}
      </PageHeader>
      <div className={cx("underline-tabs", styles.tabs)} role="tablist" aria-label={title} onKeyDown={keys}>
        {tabs.map((one) => (
          <button key={one.key} id={tabId(one.key)} type="button" role="tab" aria-selected={tab === one.key} aria-controls={PANEL_ID} tabIndex={tab === one.key ? 0 : -1} onClick={() => open(one.key)}>
            {t(one.label)}
          </button>
        ))}
      </div>
    </>
  );
}

/** The panel under the tabs: the chosen section's parts, a grouped look on a phone. */
export function TabPanel({ tab, children }: { tab: string; children: ReactNode }) {
  return (
    <div key={tab} id={PANEL_ID} role="tabpanel" aria-labelledby={tabId(tab)} className={cx("m-grouped", styles.panel)} style={{ animation: "page-in var(--dur-slow) var(--ease-out)" }}>
      {children}
    </div>
  );
}

export interface Loaded<T> { data: T | undefined; error: unknown; isPlaceholderData: boolean; refetch: () => unknown }

/** Two queries shown as one: loaded when both are. */
export function both<A, B>(a: Loaded<A>, b: Loaded<B>): Loaded<[A, B]> {
  return {
    data: a.data !== undefined && b.data !== undefined ? [a.data, b.data] : undefined,
    error: a.error ?? b.error,
    isPlaceholderData: a.isPlaceholderData || b.isPlaceholderData,
    refetch: () => Promise.all([a.refetch(), b.refetch()]),
  };
}

/** Shared loading/error/stale wrapper for a tab's queries. */
export function TabBody<T>({ query, skeleton, children }: { query: Loaded<T>; skeleton?: ReactNode; children: (data: T) => ReactNode }) {
  if (query.error && !query.data) return <ErrorState error={query.error} onRetry={() => query.refetch()} />;
  if (!query.data)
    return (
      <Loading label={t("Loading figures")} className={styles.body}>
        {skeleton ?? (
          <>
            <StatsSkeleton count={4} />
            <div className={styles.cols2}><CardSkeleton lines={6} /><CardSkeleton lines={4} /></div>
          </>
        )}
      </Loading>
    );
  return <div className={cx(styles.body, query.isPlaceholderData && "is-stale")} aria-busy={query.isPlaceholderData || undefined}>{children(query.data)}</div>;
}
