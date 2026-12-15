/**
 * The estimate in the office as a table (Trade-Roofing-Estimate on the design canvas): each line
 * with what it's worked out from under its name, a chip for where its amount comes from (the roof,
 * its edges, ridge or valleys, the package, or added), the amount, the price for one and the total,
 * and a quiet × to take it off. Counts and the tear-off's layers keep their − and + in the Amount
 * column; a line taken off since the range stays crossed out with Put back; the roof itself stays
 * (change the package to change it). The foot is what the lines come to.
 *
 * Under it, QuickAdds: the package's quick adds as dashed chips (the same tiles the iPad shows on
 * the visit) and "Anything from your price list", with where a pick goes on an estimate with options.
 *
 * The iPad keeps the list (EstimateList, size "large"); this is the office's view of the same rows
 * (rows.ts estimateRows), so the two never disagree.
 */
import type { LineChange } from "@crewtavo/core/estimates";
import { toCents } from "@crewtavo/core/money";
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { AnimatedNumber, MONEY_CENTS } from "@/components/ui/AnimatedNumber";
import { Spinner } from "@/components/ui/Button";
import { Icon, type IconName } from "@/components/ui/Icon";
import { EmptyState } from "@/components/ui/States";
import { formatMoneyCents } from "@/lib/format";
import { useListAnimation } from "@/lib/motion";
import { takeoffVariables, type TakeoffRow } from "../../paving/data";
import type { EstimateEditor } from "./data";
import { ServiceSearch, type EstimateView } from "./EstimateList";
import {
  amountText,
  counts,
  destinationText,
  estimateRows,
  isPendingLine,
  lineDestination,
  lineSource,
  money,
  ownServices,
  quickAddPrice,
  SOURCE_WORDS,
  tableDetail,
  type EstimateRow,
  type LinePlace,
  type LineSource,
  type RowTag,
} from "./rows";
import type { EstimateQuote, EstimateService, QuickAddService } from "./types";
import styles from "./table.module.css";
import { msg, T, t } from "@/lib/i18n";

const TAGS: Record<RowTag, string> = { added: msg("Added", "estimate line"), changed: msg("Changed", "estimate line"), removed: msg("Taken off", "estimate line") };
const SOURCE_ICONS: Record<LineSource, IconName> = { roof: "roofing", steep: "pitch", edges: "ruler", ridge: "ruler", valleys: "ruler", package: "package", added: "plus", site: "tablet" };
const NO_SERVICES: ReadonlySet<string> = new Set();

export interface EstimateTableProps {
  quote: EstimateQuote;
  /** What changed since the range, to tag and cross out. */
  changes?: readonly LineChange[] | null;
  editable: boolean;
  editor?: EstimateEditor | null;
  takeoff?: TakeoffRow | null;
  /** On an estimate with options: the option looked at. */
  view?: EstimateView | null;
  /** The package's own services (rows.ts packageServices), for "Package" against "Added". */
  own: ReadonlySet<string>;
}

export function EstimateTable({ quote, changes, editable, editor, takeoff, view, own }: EstimateTableProps) {
  const canEdit = editable && Boolean(editor);
  const optionId = view?.optionId ?? null;
  const rowsRef = useListAnimation<HTMLTableSectionElement>();
  const language = t.locale;
  const { roof, other } = useMemo(
    () => {
      void language;
      return estimateRows(quote.lines, {
        changes,
        rangeLines: quote.range_lines,
        added: editor?.added,
        changed: editor?.changed,
        removed: editor?.removed,
        wastePct: takeoff ? Number(takeoff.waste_pct) : null,
        optionId,
      });
    },
    [quote.lines, quote.range_lines, changes, editor?.added, editor?.changed, editor?.removed, takeoff, optionId, language],
  );
  const rows = [...roof, ...other];
  const total = rows.reduce((sum, r) => (r.tag === "removed" ? sum : sum + toCents(r.amount)), 0) / 100;
  const wastePct = takeoff ? Number(takeoff.waste_pct) : null;

  if (!rows.length) return <EmptyState inline title={t("Nothing on the estimate yet")}>{canEdit ? t("Add something from the quick adds or your price list below.") : null}</EmptyState>;
  return (
    <div className={styles.wrap}>
      {canEdit && (
        <span className={styles.saving} role="status" aria-live="polite">
          {editor?.busy && <><Spinner size={12} /> {t("Saving…")}</>}
        </span>
      )}
      <table className={styles.table}>
        <thead>
          <tr>
            <th scope="col">{t("Line")}</th>
            <th scope="col">{t("Comes from")}</th>
            <th scope="col" className={styles.num}>{t("Amount")}</th>
            <th scope="col" className={styles.num}>{t("Price")}</th>
            <th scope="col" className={styles.num}>{t("Total")}</th>
            <th scope="col"><span className="sr-only">{t("Take off")}</span></th>
          </tr>
        </thead>
        <tbody ref={rowsRef}>
          {rows.map((row) => <Row key={row.key} row={row} editor={canEdit ? editor : null} own={own} wastePct={wastePct} />)}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row" colSpan={4}>{view ? t("{label}, before tax", { label: view.label }) : t("Estimate, before tax")}</th>
            <td className={styles.num}><AnimatedNumber value={total} format={MONEY_CENTS} /></td>
            <td />
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

function Row({ row, editor, own, wastePct }: { row: EstimateRow; editor?: EstimateEditor | null; own: ReadonlySet<string>; wastePct: number | null }) {
  const removed = row.tag === "removed";
  const line = row.line;
  const base = line ?? row.removed!;
  const saving = Boolean(line && isPendingLine(line));
  const source = lineSource(base, own);
  const detail = tableDetail(base, own, wastePct);
  const stepper = Boolean(editor && line && !removed && (row.kind === "count" || row.kind === "layers"));
  return (
    <tr className={styles.row} data-removed={removed || undefined} data-line={row.key}>
      <td className={styles.line}>
        <span className={styles.name}>
          {row.name}
          {row.tag && <span className={styles.tag} data-tag={row.tag}>{t(TAGS[row.tag])}</span>}
        </span>
        {detail && <span className={styles.detail}>{detail}</span>}
      </td>
      <td className={styles.from}>
        <span className={styles.src} data-source={source}>
          <Icon name={SOURCE_ICONS[source]} size={12} />
          {t(SOURCE_WORDS[source])}
        </span>
      </td>
      <td className={`${styles.num} ${styles.amountCell}`}>
        {stepper ? (
          <span className={styles.stepper}>
            <button type="button" className={styles.round} aria-label={row.lessLabel} disabled={saving} onClick={() => editor!.dec(line!)}>
              <Icon name="minus" size={14} />
            </button>
            <span className={styles.qty} aria-live="polite">{row.kind === "layers" ? row.quantity : amountText(Number(base.quantity), base.unit)}</span>
            <button type="button" className={styles.round} aria-label={row.moreLabel} disabled={saving || !row.more} onClick={() => editor!.inc(line!)}>
              <Icon name="plus" size={14} />
            </button>
          </span>
        ) : (
          row.kind !== "adjustment" && amountText(Number(base.quantity), base.unit)
        )}
      </td>
      <td className={styles.num}>{row.kind === "adjustment" ? "" : money(Number(base.unit_price))}</td>
      <td className={`${styles.num} ${styles.total}`}>{removed ? formatMoneyCents(row.amount) : <AnimatedNumber value={row.amount} format={MONEY_CENTS} />}</td>
      <td className={styles.x}>
        {editor && removed && row.removed ? (
          <button type="button" className={styles.putBack} aria-label={t("Put {name} back", { name: row.name })} onClick={() => editor.putBack(row.removed!)}>{t("Put back")}</button>
        ) : editor && line && row.less && row.kind !== "roof" ? (
          <button type="button" className={styles.xBtn} aria-label={row.kind === "measured" ? row.lessLabel : row.shared ? t("Take {what} off every option", { what: row.name }) : t("Take {what} off", { what: row.name })} disabled={saving} onClick={() => editor.remove(line)}>
            <Icon name="x" size={14} />
          </button>
        ) : null}
      </td>
    </tr>
  );
}

/**
 * The package's quick adds, one tap each (the same tiles as the iPad's), and the price list's search.
 * On an estimate with options a quick add goes on every option unless it's the option's own, and a
 * pick from the price list goes where the control beside the search says.
 */
export function QuickAdds({ quote, editor, quickAdds, services, takeoff, view }: {
  quote: EstimateQuote;
  editor: EstimateEditor;
  quickAdds: readonly QuickAddService[];
  services?: readonly EstimateService[] | null;
  takeoff?: TakeoffRow | null;
  view?: EstimateView | null;
}) {
  const optionId = view?.optionId ?? null;
  const [place, setPlace] = useState<LinePlace | null>(null);
  const picks = place ?? view?.picks ?? "every";
  const vars = useMemo(() => (takeoff ? takeoffVariables(takeoff, null) : null), [takeoff]);
  const onEstimate = useMemo(() => new Set(quote.lines.filter((l) => counts(l, optionId)).flatMap((l) => (l.service_id ? [l.service_id] : []))), [quote.lines, optionId]);
  const removed = editor.removed;
  const own = useMemo(() => (view ? ownServices(view.own, view.optionId, [...(quote.range_lines ?? []), ...removed]) : NO_SERVICES), [view, quote.range_lines, removed]);
  const whereTo = (s: EstimateService, from: "quick" | "search") => lineDestination(s, optionId, { own, lines: quote.lines, place: from === "search" ? picks : "every" });
  const onlyHere = (s: EstimateService, from: "quick" | "search") => (view && whereTo(s, from) ? destinationText(optionId, view.label) : null);
  const chips = quickAdds.filter((s) => !onEstimate.has(s.id));

  return (
    <div className={styles.adds}>
      {view && chips.length > 0 && <p className={styles.hint}>{t("They go on every option, unless they're part of {label}'s package.", { label: view.label })}</p>}
      <div className={styles.chips}>
        {chips.map((s) => {
          const adding = editor.adding.includes(s.id);
          const price = quickAddPrice(s, vars);
          const only = onlyHere(s, "quick");
          return (
            <button key={s.id} type="button" className={styles.chip} disabled={adding} aria-busy={adding || undefined} aria-label={only && view ? t("Add {name}, {price}, only on {option}", { name: s.name, price, option: t.locale === "en" ? view.label.toLowerCase() : view.label }) : t("Add {name}, {price}", { name: s.name, price })} onClick={() => editor.addService(s, s.quantity, whereTo(s, "quick"))}>
              {adding ? <Spinner size={14} /> : <Icon name="plus" size={14} bold />}
              <b>{s.name}</b>
              <small>{only ? `${price} · ${only}` : price}</small>
            </button>
          );
        })}
        {services?.length === 0 ? (
          <span className={styles.hint}><T text="Your price list is empty. Add services in <link>Settings → Price list</link>." link={(inner) => <Link to="/settings?tab=prices">{inner}</Link>} /></span>
        ) : services ? (
          <div className={styles.find}>
            <ServiceSearch services={services} onEstimate={onEstimate} onlyHere={(s) => (picks === "every" ? onlyHere(s, "search") : null)} onPick={(s) => editor.addService(s, undefined, whereTo(s, "search"))} placeholder={t("Anything from your price list")} />
          </div>
        ) : (
          <span className={styles.hint}><Spinner size={12} /> {t("Loading your price list…")}</span>
        )}
      </div>
      {view && services && services.length > 0 && (
        <div className={`segmented ${styles.place}`} role="group" aria-label={t("What you pick from your price list goes")}>
          <button type="button" aria-pressed={picks === "only"} onClick={() => setPlace("only")}><span>{t("Only on {option}", { option: view.label })}</span></button>
          <button type="button" aria-pressed={picks === "every"} onClick={() => setPlace("every")}><span>{t("On every option")}</span></button>
        </div>
      )}
    </div>
  );
}
