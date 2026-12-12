/**
 * Inventory's Stock tab (Inventory-Stock.dc.html): four figures (what's on hand at cost, what's
 * running low, what's on order, what was used in four weeks); Running low, each part that's below
 * its restock level somewhere with its count in each place against that level, red where it's out,
 * amber where it's low, and one thing to do about it (order it, move some from a place with more
 * than it keeps, or wait for what's on order), parts not used in four weeks dimmed with nothing to
 * do; a line for the parts stocked at their levels everywhere; what was used each week by what the
 * parts are for, at cost; what's on order; and the trucks and places, with the search that finds a
 * part or a truck. Costs, orders and the money are the office's (buysParts). On a phone the grid is
 * a list, a part a row.
 */
import { addDays } from "@crewtavo/core/time";
import { Fragment, useDeferredValue, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Button, cx } from "@/components/ui/Button";
import { Icon, type IconName } from "@/components/ui/Icon";
import { InboxGroup, InboxList, InboxRow, ListFoot, type GroupTone } from "@/components/ui/InboxList";
import { SectionSkeleton, StatsSkeleton } from "@/components/ui/Skeleton";
import { EmptyState, ErrorState } from "@/components/ui/States";
import { Stat, StatStrip } from "@/components/ui/StatStrip";
import { SearchField } from "@/components/ui/Toolbar";
import { dateLocale, formatMoney, formatMoneyCents, formatMoneyCompact, timeAgo, todayIn, weekStartOf } from "@/lib/format";
import { t } from "@/lib/i18n";
import { useSession } from "@/lib/session";
import { niceScale } from "../equipment/equipmentFigures";
import { useNarrow } from "../equipment/useNarrow";
import { buysParts, managesStock, qty, stockLines, useLastCounts, useLocations, useOnHand, useOpenOrderLines, usePartCosts, useParts, useTargets, useUsedParts, type OpenLine, type Part, type StockLocation } from "./inventoryData";
import type { OrderPart } from "./OrderDialogs";
import { columnsFor, stockRows, usedBetween, usedByWeek, type PartOnOrder, type RestockAction, type StockCell, type StockRow } from "./stockFigures";
import styles from "./Inventory.module.css";

/** Weeks in Used each week. */
const WEEKS = 13;
/** The category colors, biggest first, then everything else. */
const PALETTE = ["var(--inv-1)", "var(--inv-2)", "var(--inv-3)", "var(--inv-4)"];
const OTHER = "var(--inv-other)";

const shortDay = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString(dateLocale(), { month: "short", day: "numeric", timeZone: "UTC" });

/** What the Stock tab asks the page to open. */
export interface StockOpeners {
  onAddPlace: () => void;
  onOrder: (order: { location?: string; parts?: OrderPart[] }) => void;
  onMove: (move: { from?: string; to?: string; parts?: Array<{ service_id: string; quantity?: number }> }) => void;
  onOrders: () => void;
}

type PlaceGroup = { key: string; label: string; tone?: GroupTone; icon?: IconName; rows: StockLocation[] };

export function StockTab({ onAddPlace, onOrder, onMove, onOrders }: StockOpeners) {
  const session = useSession();
  const office = buysParts(session);
  const narrow = useNarrow();
  const tz = session.company.timezone;
  const today = todayIn(tz);
  const starts = useMemo(() => {
    const last = weekStartOf(today);
    return Array.from({ length: WEEKS }, (_, i) => addDays(last, (i - WEEKS + 1) * 7));
  }, [today]);
  const locations = useLocations(session.company.id);
  const onHand = useOnHand(session.company.id);
  const targets = useTargets(session.company.id);
  const parts = useParts(session.company.id);
  const counts = useLastCounts(session.company.id);
  const costs = usePartCosts(session.company.id, office);
  const used = useUsedParts(session.company.id, starts[0]!, tz);
  const open = useOpenOrderLines(session.company.id, office);
  const [search, setSearch] = useState("");
  const [showAll, setShowAll] = useState(false);
  const term = useDeferredValue(search.trim().toLowerCase());
  const placesRef = useRef<HTMLElement>(null);
  // A part's label scanned with the phone's own camera opens Inventory finding the part (scan.ts).
  const [params, setParams] = useSearchParams();
  const askedPart = params.get("part");
  useEffect(() => {
    if (!askedPart || !parts.data) return;
    const part = parts.data.find((p) => p.id === askedPart);
    if (part) {
      setSearch(part.name);
      requestAnimationFrame(() => placesRef.current?.scrollIntoView({ block: "start" }));
    }
    setParams((now) => {
      now.delete("part");
      return now;
    }, { replace: true });
  }, [askedPart, parts.data, setParams]);

  // Each place's parts, what's low and below zero, and what it's worth at cost (the office's).
  const summary = useMemo(() => {
    const map = new Map<string, { parts: number; low: number; negative: number; value: number }>();
    if (!locations.data || !onHand.data || !targets.data || !parts.data) return map;
    for (const l of locations.data) {
      const lines = stockLines(l.id, onHand.data, targets.data, parts.data);
      map.set(l.id, {
        parts: lines.filter((x) => x.quantity > 0).length,
        low: lines.filter((x) => x.low && x.quantity >= 0).length,
        negative: lines.filter((x) => x.quantity < 0).length,
        value: lines.reduce((sum, x) => sum + Math.max(x.quantity, 0) * (costs.data?.get(x.service_id) ?? 0), 0),
      });
    }
    return map;
  }, [locations.data, onHand.data, targets.data, parts.data, costs.data]);

  // What's on order of each part: still to come, and when the last of it is expected.
  const ordered = useMemo(() => {
    const map = new Map<string, PartOnOrder>();
    for (const l of open.data ?? []) {
      if (l.toCome <= 0) continue;
      const was = map.get(l.service_id);
      map.set(l.service_id, { quantity: (was?.quantity ?? 0) + l.toCome, arrives: [was?.arrives, l.expected_on].filter(Boolean).sort().at(-1) ?? null });
    }
    return map;
  }, [open.data]);

  const fourWeeks = addDays(today, -27);
  const usedNow = useMemo(() => usedBetween(used.data ?? [], fourWeeks, today), [used.data, fourWeeks, today]);
  const usedEarlier = useMemo(() => usedBetween(used.data ?? [], starts[0]!, addDays(fourWeeks, -1)), [used.data, starts, fourWeeks]);
  const rows = useMemo(
    () =>
      locations.data && onHand.data && targets.data && parts.data
        ? stockRows({ parts: parts.data, locations: locations.data, onHand: onHand.data, targets: targets.data, used: usedNow, usedBefore: usedEarlier, onOrder: ordered, canOrder: office })
        : [],
    [locations.data, onHand.data, targets.data, parts.data, usedNow, usedEarlier, ordered, office],
  );
  const partById = useMemo(() => new Map((parts.data ?? []).map((p) => [p.id, p])), [parts.data]);
  const weekly = useMemo(() => (office && costs.data ? usedByWeek(used.data ?? [], starts, partById, costs.data) : null), [office, costs.data, used.data, starts, partById]);

  if (locations.isPending || onHand.isPending || targets.isPending || parts.isPending) {
    return (
      <div className={styles.stock}>
        <StatsSkeleton count={office ? 4 : 3} />
        <SectionSkeleton rows={5} />
      </div>
    );
  }
  if (locations.error) return <ErrorState error={locations.error} onRetry={() => locations.refetch()} />;

  const all = locations.data ?? [];
  if (all.length === 0) {
    return (
      <EmptyState icon="package" title={t("Set up your trucks and shop")} action={managesStock(session) && <Button variant="primary" icon="plus" onClick={onAddPlace}>{t("Add a truck or place")}</Button>}>
        {t("Add each truck from Equipment and the shop, then count what's on them. Parts a tech logs on a visit come off their truck, and a part taken from another van moves in one step, so both counts stay right.")}
      </EmptyState>
    );
  }

  const placeName = (id: string) => all.find((l) => l.id === id)?.name ?? t("another place");
  const active = all.filter((l) => l.active);
  const low = rows.filter((r) => r.low);
  const fine = rows.filter((r) => !r.low);
  const shownRows = showAll ? rows : low;
  const columns = columnsFor(shownRows, all);
  const outPlaces = low.reduce((n, r) => n + [...r.cells.values()].filter((c) => c.state === "out").length, 0);
  const quiet = low.filter((r) => r.quiet);

  // Category colors: by what was used at cost (the office's), else by how many parts each has.
  const catOrder = weekly?.categories.filter(Boolean) ?? rankCategories(rows.map((r) => r.part));
  const colorOf = (p: Part) => {
    const i = catOrder.indexOf(p.category?.trim() ?? "");
    return i >= 0 && i < PALETTE.length ? PALETTE[i]! : OTHER;
  };

  // The figures.
  const cost = (id: string) => costs.data?.get(id) ?? 0;
  const onHandValue = office ? [...summary.entries()].filter(([id]) => active.some((l) => l.id === id)).reduce((s, [, x]) => s + x.value, 0) : 0;
  const openOrders = groupOrders(open.data ?? []);
  const onOrderValue = openOrders.reduce((s, o) => s + o.value, 0);
  const latest = openOrders.every((o) => o.expected) ? openOrders.map((o) => o.expected!).sort().at(-1) : null;
  const late = openOrders.filter((o) => o.expected && o.expected < today).length;
  const usedValue = [...usedNow.entries()].reduce((s, [id, n]) => s + n * cost(id), 0);
  const topUsed = [...usedNow.entries()].map(([id, n]) => ({ id, value: n * cost(id) })).filter((x) => x.value > 0).sort((a, b) => b.value - a.value).slice(0, 2).map((x) => partById.get(x.id)?.name).filter(Boolean) as string[];

  return (
    <div className={styles.stock}>
      <StatStrip label={t("Stock at a glance")}>
        {office && <Stat label={t("On hand")} value={costs.isPending ? "…" : formatMoney(onHandValue)} note={t.plural(active.length, { one: "at what it cost, in {count} place", other: "at what it cost, in {count} places" })} />}
        <Stat
          label={t("Running low")}
          value={String(low.length)}
          tone={low.length ? "warning" : undefined}
          note={outPlaces ? t.plural(outPlaces, { one: "and out in {count} place", other: "and out in {count} places" }) : low.length ? t("none out anywhere") : t("nothing below its level")}
        />
        {office && (
          <Stat
            label={t("On order")}
            value={open.isPending ? "…" : formatMoney(onOrderValue)}
            tone={late ? "danger" : undefined}
            note={
              !openOrders.length
                ? t("nothing on its way")
                : late
                  ? t.plural(openOrders.length, { one: "{count} order, {late} late", other: "{count} orders, {late} late" }, { late })
                  : latest
                    ? t.plural(openOrders.length, { one: "{count} order, here by {date}", other: "{count} orders, here by {date}" }, { date: shortDay(latest) })
                    : t.plural(openOrders.length, { one: "{count} order", other: "{count} orders" })
            }
            onClick={openOrders.length ? onOrders : undefined}
          />
        )}
        {office ? (
          <Stat label={t("Used in 4 weeks")} value={used.isPending ? "…" : formatMoney(usedValue)} note={topUsed.length ? t("mostly {parts}", { parts: topUsed.join(t(" and ")) }) : t("nothing used on jobs")} />
        ) : (
          <Stat label={t("Out")} value={String(outPlaces)} tone={outPlaces ? "danger" : undefined} note={t("places with none of a part they keep")} />
        )}
        {!office && <Stat label={t("Trucks and places")} value={String(active.length)} note={t("in use")} />}
      </StatStrip>

      {rows.length > 0 && (
        <section className={styles.section} aria-labelledby="running-low">
          <div className={styles.head}>
            <h2 className={styles.h2} id="running-low">{showAll ? t("Restock levels") : t("Running low")}</h2>
            <span className={styles.secCount}>{showAll ? rows.length : low.length}</span>
            <span className={styles.headNote}>{t("each place against the level you restock at")}</span>
          </div>
          {shownRows.length > 0 &&
            (narrow ? (
              <ul className={styles.lowList}>
                {shownRows.map((r) => (
                  <li key={r.part.id} data-quiet={r.quiet || undefined}>
                    <span className={styles.lowPart}>
                      <i className={styles.swatch} style={{ background: colorOf(r.part) }} aria-hidden="true" />
                      <span>
                        <b>{r.part.name}</b>
                        <small>{t("{unit} · used {count} in 4 weeks", { unit: r.part.unit, count: qty(r.used) })}</small>
                      </span>
                    </span>
                    <span className={styles.lowDo}><Action row={r} placeName={placeName} cost={cost} onOrder={onOrder} onMove={onMove} today={today} /></span>
                    <span className={styles.lowCells}>
                      {columns.filter((l) => r.cells.has(l.id)).map((l) => (
                        <span key={l.id}>
                          <span className={styles.lowPlace}>{l.name}</span>
                          <Cell cell={r.cells.get(l.id)!} />
                        </span>
                      ))}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <div className={styles.gridScroll}>
                <table className={styles.grid}>
                  <thead>
                    <tr>
                      <th scope="col">{t("Part")}</th>
                      {columns.map((l) => <th key={l.id} scope="col">{l.name}</th>)}
                      <th scope="col" className={styles.num}>{t("Used, 4 weeks")}</th>
                      <th scope="col"><span className="sr-only">{t("What to do")}</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {shownRows.map((r) => (
                      <tr key={r.part.id} data-quiet={r.quiet || undefined}>
                        <th scope="row">
                          <span className={styles.lowPart}>
                            <i className={styles.swatch} style={{ background: colorOf(r.part) }} aria-hidden="true" />
                            <span>
                              <b>{r.part.name}</b>
                              <small>{r.part.unit}</small>
                            </span>
                          </span>
                        </th>
                        {columns.map((l) => <td key={l.id}>{r.cells.has(l.id) ? <Cell cell={r.cells.get(l.id)!} /> : <span className={styles.na} aria-label={t("Not kept here")}>—</span>}</td>)}
                        <td className={styles.num}>{qty(r.used)}</td>
                        <td className={styles.doCell}><Action row={r} placeName={placeName} cost={cost} onOrder={onOrder} onMove={onMove} today={today} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ))}
          {shownRows.length > 0 && (
            <div className={styles.keys}>
              <span><i style={{ background: "var(--danger)" }} />{t("Out")}</span>
              <span><i style={{ background: "var(--inv-amber)" }} />{t("Below its restock level")}</span>
              {quiet.length > 0 && (
                <span className={styles.keysQuiet}>
                  {t.plural(quiet.length, { one: "{parts} hasn't been used in 4 weeks, so it can wait", other: "{parts} haven't been used in 4 weeks, so they can wait" }, { parts: listWords(quiet.map((r) => r.part.name)) })}
                </span>
              )}
            </div>
          )}
          <div className={styles.fine}>
            <Icon name="check" size={16} />
            <span className="grow">
              {low.length === 0
                ? t.plural(fine.length, { one: "The {count} part with a restock level is stocked at or above it in every place", other: "All {count} parts with a restock level are stocked at or above them in every place" })
                : t.plural(fine.length, { one: "{count} more part is stocked at or above its levels in every place", other: "{count} more parts are stocked at or above their levels in every place" })}
            </span>
            {fine.length > 0 && <button type="button" className={styles.link} aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>{showAll ? t("Show only what's low") : t("Show all")}</button>}
          </div>
        </section>
      )}

      {office && (
        <div className={styles.pair}>
          <section className={styles.section} aria-labelledby="used-weeks">
            <div className={styles.head}>
              <h2 className={styles.h2} id="used-weeks">{t("Used each week")}</h2>
              <span className={styles.headNote}>{t("at cost, by what it's for")}</span>
            </div>
            {used.isPending || costs.isPending ? <SectionSkeleton rows={4} /> : weekly && weekly.weeks.some((w) => w.total > 0) ? <UsedWeeksChart weekly={weekly} /> : <p className={styles.none}>{t("Parts used on jobs from a truck or the shop add up here, week by week.")}</p>}
          </section>
          <section className={styles.section} aria-labelledby="on-order">
            <div className={styles.head}>
              <h2 className={styles.h2} id="on-order">{t("On order")}</h2>
              {openOrders.length > 0 && <span className={styles.secCount}>{openOrders.length}</span>}
              <button type="button" className={cx(styles.link, styles.headAction)} onClick={onOrders}>{t("All orders")}</button>
            </div>
            {open.isPending ? (
              <SectionSkeleton rows={2} />
            ) : openOrders.length === 0 ? (
              <p className={styles.none}>{t("Nothing on its way. Orders sent to a supplier show here until they come in.")}</p>
            ) : (
              <div className={styles.orders}>
                {openOrders.map((o) => (
                  <Link key={o.id} to={`/inventory/orders/${o.id}`} className={styles.order}>
                    <span>
                      <b>{o.supplier ?? t("No supplier yet")}</b>
                      <small>{[o.number != null ? `#${o.number}` : null, o.lines].filter(Boolean).join(" · ")}</small>
                    </span>
                    <span className={styles.orderAmt}>
                      {formatMoneyCents(o.value)}
                      <small data-late={o.expected && o.expected < today ? "" : undefined}>
                        {!o.expected ? t("No date yet") : o.expected < today ? t("Late, expected {date}", { date: shortDay(o.expected) }) : t("Arrives {date}", { date: o.expected === today ? t("today") : shortDay(o.expected) })}
                      </small>
                    </span>
                  </Link>
                ))}
              </div>
            )}
            <p className={styles.note}>{t("Receiving an order adds its parts to the truck or shelf it was for.")}</p>
          </section>
        </div>
      )}

      <section className={styles.section} aria-labelledby="places" ref={placesRef}>
        <div className={styles.head}>
          <h2 className={styles.h2} id="places">{t("Trucks and places")}</h2>
          <span className={styles.secCount}>{all.length}</span>
          <span className={styles.headSearch}>
            <SearchField value={search} onChange={setSearch} placeholder={t("Find a part or a truck")} label={t("Find a part or a truck")} />
          </span>
        </div>
        {term ? <SearchResults term={term} all={all} parts={parts.data ?? []} onHand={onHand.data ?? []} summary={summary} counts={counts.data} office={office} onClear={() => setSearch("")} /> : <PlaceList all={all} summary={summary} counts={counts.data} office={office} />}
      </section>
    </div>
  );
}

/** Categories by how many parts are in each, biggest first. */
function rankCategories(parts: readonly Part[]) {
  const n = new Map<string, number>();
  for (const p of parts) if (p.category?.trim()) n.set(p.category.trim(), (n.get(p.category.trim()) ?? 0) + 1);
  return [...n.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([c]) => c);
}

/** "Line paint", "Line paint and Sealcoat", "Line paint, Sealcoat and 2 more". */
function listWords(names: readonly string[]) {
  if (names.length <= 2) return names.join(t(" and "));
  return t("{first}, {second} and {count} more", { first: names[0]!, second: names[1]!, count: names.length - 2 });
}

/** A part in one place: its count, a bar of it against the level, and the level. */
function Cell({ cell }: { cell: StockCell }) {
  if (cell.min == null) return <span className={styles.cell}><b>{qty(cell.have)}</b><small>{t("no level")}</small></span>;
  const share = cell.min > 0 ? Math.min(1, Math.max(0, cell.have / cell.min)) : 1;
  return (
    <span className={styles.cell} data-state={cell.state} title={t("{have} of {level}", { have: qty(cell.have), level: qty(cell.min) })}>
      <b>{qty(cell.have)}</b>
      <span className={styles.cellBar}><i style={{ width: `${share * 100}%` }} /></span>
      <small>{t("of {level}", { level: qty(cell.min) })}</small>
    </span>
  );
}

/** The one thing to do about a part that's low. */
function Action({ row, placeName, cost, onOrder, onMove, today }: { row: StockRow; placeName: (id: string) => string; cost: (id: string) => number; today: string } & Pick<StockOpeners, "onOrder" | "onMove">) {
  if (row.quiet) return <span className={styles.quietDo}>{t("Not used in 4 weeks")}</span>;
  const a: RestockAction | null = row.action;
  if (!a) return null;
  if (a.kind === "order") {
    const part: OrderPart = { service_id: row.part.id, name: row.part.name, unit: row.part.unit, quantity: a.quantity, unit_cost: cost(row.part.id) || null };
    return (
      <>
        <Button size="sm" onClick={() => onOrder({ location: a.to, parts: [part] })}>{a.coming > 0 ? t("Order {count} more", { count: qty(a.quantity) }) : t("Order {count}", { count: qty(a.quantity) })}</Button>
        {a.first && (
          <button type="button" className={styles.firstMove} onClick={() => onMove({ from: a.to, to: a.first!.to, parts: [{ service_id: row.part.id, quantity: a.first!.quantity }] })}>
            {t("Move {count} to {place} first", { count: qty(a.first.quantity), place: placeName(a.first.to) })}
          </button>
        )}
      </>
    );
  }
  if (a.kind === "move") return <Button size="sm" onClick={() => onMove({ from: a.from, to: a.to, parts: [{ service_id: row.part.id, quantity: a.quantity }] })}>{t("Move {count} from {place}", { count: qty(a.quantity), place: placeName(a.from) })}</Button>;
  if (a.kind === "onOrder") {
    return (
      <span className={styles.waiting}>
        {t("On order, {count}", { count: qty(a.quantity) })}
        {a.arrives && <small>{a.arrives < today ? t("Late, expected {date}", { date: shortDay(a.arrives) }) : t("Arrives {date}", { date: shortDay(a.arrives) })}</small>}
      </span>
    );
  }
  return <span className={styles.waiting}>{t("{count} short", { count: qty(a.quantity) })}</span>;
}

/** Open orders from their lines still to come: what's left of each at its cost. */
function groupOrders(lines: readonly OpenLine[]) {
  const map = new Map<string, { id: string; number: number | null; supplier: string | null; expected: string | null; value: number; parts: OpenLine[] }>();
  for (const l of lines) {
    if (l.toCome <= 0) continue;
    const o = map.get(l.order_id) ?? { id: l.order_id, number: l.number, supplier: l.supplier, expected: l.expected_on, value: 0, parts: [] };
    o.value += l.toCome * (l.unit_cost ?? 0);
    o.parts.push(l);
    map.set(l.order_id, o);
  }
  return [...map.values()]
    .map((o) => ({ ...o, value: Math.round(o.value * 100) / 100, lines: o.parts.length === 1 ? `${qty(o.parts[0]!.toCome)} ${o.parts[0]!.name.toLowerCase()}` : t("{first} and {count} more", { first: `${qty(o.parts[0]!.toCome)} ${o.parts[0]!.name.toLowerCase()}`, count: o.parts.length - 1 }) }))
    .sort((a, b) => (a.expected ?? "9999").localeCompare(b.expected ?? "9999"));
}

/** Used each week: a column a week, stacked by what the parts are for, at cost. */
function UsedWeeksChart({ weekly }: { weekly: NonNullable<ReturnType<typeof usedByWeek>> }) {
  const max = Math.max(...weekly.weeks.map((w) => w.total), 0);
  const { top, step } = niceScale(max);
  const color = (i: number) => (weekly.categories[i] ? PALETTE[i] ?? OTHER : OTHER);
  const name = (c: string) => c || t("Everything else");
  const label = (i: number) => (weekly.weeks.length - 1 - i) % 2 === 0;
  return (
    <>
      <div className={styles.cols} role="img" aria-label={t("Parts used each week at cost, {count} weeks, up to {amount} in a week", { count: weekly.weeks.length, amount: formatMoney(max) })}>
        <div className={styles.colsAxis} aria-hidden="true">
          <span>{formatMoneyCompact(top)}</span>
          <span>{formatMoneyCompact(step)}</span>
          <span>{formatMoneyCompact(0)}</span>
        </div>
        <div className={styles.colsPlot} style={{ "--n": weekly.weeks.length } as CSSProperties}>
          {weekly.weeks.map((w) => (
            <span key={w.start} className={styles.col} title={`${t("Week of {date}", { date: shortDay(w.start) })}: ${formatMoney(w.total)}`}>
              {top > 0 && w.values.map((v, i) => (v > 0 ? <i key={i} style={{ height: `${(v / top) * 100}%`, background: color(i) }} /> : <Fragment key={i} />))}
            </span>
          ))}
        </div>
        <div className={styles.colsDates} style={{ "--n": weekly.weeks.length } as CSSProperties} aria-hidden="true">
          {weekly.weeks.map((w, i) => <span key={w.start}>{label(i) ? shortDay(w.start) : ""}</span>)}
        </div>
      </div>
      <div className={styles.keys}>
        {weekly.categories.map((c, i) => <span key={c || "other"}><i style={{ background: color(i) }} />{name(c)}</span>)}
        {weekly.uncosted > 0 && <span className={styles.keysQuiet}>{t.plural(weekly.uncosted, { one: "{count} use of a part with no cost isn't counted", other: "{count} uses of parts with no cost aren't counted" })}</span>}
      </div>
    </>
  );
}

/** The trucks and places, grouped: those needing restocking first. */
function PlaceList({ all, summary, counts, office }: { all: StockLocation[]; summary: Map<string, { parts: number; low: number; negative: number; value: number }>; counts?: Map<string, { counted_at: string }>; office: boolean }) {
  const short = (l: StockLocation) => l.active && ((summary.get(l.id)?.low ?? 0) > 0 || (summary.get(l.id)?.negative ?? 0) > 0);
  const groups: PlaceGroup[] = [
    { key: "low", label: t("Needs restocking"), tone: "warning", icon: "alert", rows: all.filter(short) },
    { key: "trucks", label: t("Trucks"), rows: all.filter((l) => l.active && l.equipment_id && !short(l)) },
    { key: "places", label: t("Shop and storage"), rows: all.filter((l) => l.active && !l.equipment_id && !short(l)) },
    { key: "off", label: t("Turned off"), rows: all.filter((l) => !l.active) },
  ];
  const totalValue = office ? [...summary.values()].reduce((s, x) => s + x.value, 0) : 0;
  return (
    <InboxList label={t("Trucks and places")} foot={<ListFoot>{t.plural(all.length, { one: "{count} place", other: "{count} places" })}{office && totalValue > 0 ? ` · ${t("{amount} in parts at cost", { amount: formatMoneyCents(totalValue) })}` : ""}</ListFoot>}>
      {groups.filter((g) => g.rows.length).map((g) => (
        <InboxGroup key={g.key} label={g.label} count={g.rows.length} tone={g.tone} icon={g.icon}>
          {g.rows.map((l) => <PlaceRow key={l.id} place={l} summary={summary.get(l.id)} counted={counts?.get(l.id)?.counted_at} office={office} />)}
        </InboxGroup>
      ))}
    </InboxList>
  );
}

/** A search finds parts first: where each one is, and how many; then trucks and places by name. */
function SearchResults({ term, all, parts, onHand, summary, counts, office, onClear }: { term: string; all: StockLocation[]; parts: Part[]; onHand: Array<{ location_id: string; service_id: string; quantity: number }>; summary: Map<string, { parts: number; low: number; negative: number; value: number }>; counts?: Map<string, { counted_at: string }>; office: boolean; onClear: () => void }) {
  const byPart = new Map<string, Array<{ location: StockLocation; quantity: number }>>();
  for (const r of onHand) {
    if (r.quantity === 0) continue;
    const location = all.find((l) => l.id === r.location_id);
    if (location) byPart.set(r.service_id, [...(byPart.get(r.service_id) ?? []), { location, quantity: r.quantity }]);
  }
  const found = parts.filter((p) => p.name.toLowerCase().includes(term) && byPart.has(p.id));
  const places = all.filter((l) => l.name.toLowerCase().includes(term));
  if (found.length === 0 && places.length === 0) {
    return <EmptyState icon="search" title={t("Nothing matches")} action={<Button onClick={onClear}>{t("Clear search")}</Button>}>{t("A part shows here once it's on a truck or in the shop.")}</EmptyState>;
  }
  return (
    <InboxList label={t("Search results")}>
      {found.length > 0 && (
        <InboxGroup label={t("Parts")} count={found.length}>
          {found.map((p) => {
            const where = byPart.get(p.id)!.sort((a, b) => b.quantity - a.quantity);
            const total = where.reduce((s, w) => s + w.quantity, 0);
            return (
              <InboxRow
                key={p.id}
                to={`/inventory/locations/${where[0]!.location.id}`}
                title={p.name}
                avatar={<Icon name="package" size={16} />}
                square
                subject={<span className={styles.places}>{where.map((w) => <span key={w.location.id} className={w.quantity < 0 ? "text-danger" : undefined}>{w.location.name}: {qty(w.quantity)}</span>)}</span>}
                aside={<span className={styles.count}>{qty(total)}<small>{p.unit}</small></span>}
              />
            );
          })}
        </InboxGroup>
      )}
      {places.length > 0 && <InboxGroup label={t("Trucks and places")} count={places.length}>{places.map((l) => <PlaceRow key={l.id} place={l} summary={summary.get(l.id)} counted={counts?.get(l.id)?.counted_at} office={office} />)}</InboxGroup>}
    </InboxList>
  );
}

function PlaceRow({ place, summary, counted, office }: { place: StockLocation; summary?: { parts: number; low: number; negative: number; value: number }; counted?: string; office: boolean }) {
  const crew = place.equipment?.crew;
  return (
    <InboxRow
      to={`/inventory/locations/${place.id}`}
      title={place.name}
      avatar={<Icon name={place.equipment_id ? "truck" : "package"} size={16} />}
      square
      subject={place.equipment_id ? (crew ? <span className={styles.crew}><i aria-hidden="true" style={{ background: crew.color || "var(--fill-3)" }} />{crew.name}</span> : t("No crew")) : place.notes || undefined}
      meta={[
        summary ? t.plural(summary.parts, { one: "{count} part", other: "{count} parts" }) : null,
        summary?.negative ? <span key="neg" className="text-danger">{t("{count} below zero", { count: summary.negative })}</span> : null,
        summary?.low ? <span key="low" className={styles.low}>{t("{count} low", { count: summary.low })}</span> : null,
        counted ? t("Counted {when}", { when: timeAgo(counted) }) : t("Never counted"),
      ]}
      aside={office && summary && summary.value > 0 ? <span className="tabular">{formatMoneyCents(summary.value)}</span> : undefined}
    />
  );
}

