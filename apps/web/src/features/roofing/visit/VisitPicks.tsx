/**
 * "Add items" on the iPad's site visit (VisitPage), as the Trade-Roofing-iPad-Visit board draws it: the
 * package's quick adds and the price list by category as small tiles, three across, each its picture
 * (the business's own, else a drawing: ServicePicture), name and price. A tap puts it on the estimate,
 * another tap adds one more (a count, a layer), and holding a tile (or Delete on the keyboard) takes
 * one off, or the line off. One added or changed since the range is ringed in ink with how many; one
 * that was on already says "In" and how much. The paper beside shows each change as it lands, and
 * Line items keeps the − and + for every line. On an estimate with options they go where the line
 * list's quick adds go (rows.ts lineDestination): on every option, unless they're the option's own.
 */
import { useId, useMemo, useRef, useState, type PointerEvent } from "react";
import { Link } from "react-router-dom";
import { Spinner } from "@/components/ui/Button";
import type { LineChange } from "@crewtavo/core/estimates";
import { Icon } from "@/components/ui/Icon";
import { Skeleton } from "@/components/ui/Skeleton";
import { takeoffVariables, type TakeoffRow } from "../../paving/data";
import type { EstimateEditor } from "../estimate/data";
import type { EstimateView } from "../estimate/EstimateList";
import { estimateRows, isPendingLine, lineDestination, money, ownServices, quantityText, quickAddPrice, searchServices, type EstimateRow } from "../estimate/rows";
import type { EstimateLine, EstimateQuote, EstimateService, QuickAddService } from "../estimate/types";
import { ServicePicture } from "./ServicePicture";
import styles from "./picks.module.css";
import { T, t } from "@/lib/i18n";

export interface VisitPicksProps {
  quote: EstimateQuote;
  editor: EstimateEditor;
  /** The package's quick adds, first under "For this roof". */
  quickAdds: readonly QuickAddService[];
  /** The price list (useActiveServices); null while it loads. */
  services: readonly EstimateService[] | null | undefined;
  takeoff: TakeoffRow | null;
  /** On an estimate with options: the option looked at. */
  view: EstimateView | null;
  /** What changed since the range (visitChanges): those tiles are ringed. Without a range, this screen's own changes. */
  changes?: readonly LineChange[] | null;
  /** Show a line that's already on where it is on the paper (a tap on its picture that can't add more). */
  onShow?: (line: EstimateLine) => void;
}

const QUICK = "quick";
const NO_SERVICES: ReadonlySet<string> = new Set();

export function VisitPicks({ quote, editor, quickAdds, services, takeoff, view, changes, onShow }: VisitPicksProps) {
  const hintId = useId();
  const optionId = view?.optionId ?? null;
  const vars = useMemo(() => (takeoff ? takeoffVariables(takeoff, null) : null), [takeoff]);
  const [term, setTerm] = useState("");
  const [picked, setPicked] = useState<string | null>(null);

  // How many a quick add starts at (6 sheets of decking), by service.
  const starts = useMemo(() => new Map(quickAdds.map((s) => [s.id, s.quantity])), [quickAdds]);
  const language = t.locale;
  const groups = useMemo(() => {
    void language;
    const out: Array<{ key: string; label: string; items: EstimateService[] }> = [];
    if (quickAdds.length) out.push({ key: QUICK, label: t("For this roof"), items: [...quickAdds] });
    const byCategory = new Map<string, EstimateService[]>();
    for (const s of services ?? []) {
      const category = s.category?.trim() || t("Everything else");
      byCategory.set(category, [...(byCategory.get(category) ?? []), s]);
    }
    for (const [category, items] of byCategory) out.push({ key: `category:${category}`, label: category, items });
    return out;
  }, [quickAdds, services, language]);
  const group = groups.find((g) => g.key === picked) ?? groups[0] ?? null;
  const searching = term.trim() !== "";
  const shown = searching ? searchServices(services ?? [], term).slice(0, 60) : (group?.items ?? []);

  // What's on the estimate now, by service: its row, with what − and + do.
  const rows = useMemo(() => {
    void language;
    const { roof, other } = estimateRows(quote.lines, { optionId, changes, added: editor.added, changed: editor.changed, removed: editor.removed });
    const byService = new Map<string, EstimateRow>();
    for (const row of [...roof, ...other]) if (row.line?.service_id && !byService.has(row.line.service_id)) byService.set(row.line.service_id, row);
    return byService;
  }, [quote.lines, optionId, changes, editor.added, editor.changed, editor.removed, language]);
  const own = useMemo(() => (view ? ownServices(view.own, view.optionId, [...(quote.range_lines ?? []), ...editor.removed]) : NO_SERVICES), [view, quote.range_lines, editor.removed]);
  const add = (s: EstimateService) => editor.addService(s, starts.get(s.id) ?? undefined, lineDestination(s, optionId, { own, lines: quote.lines, place: "every" }));

  if (services && services.length === 0 && !quickAdds.length) {
    return (
      <p className={styles.note}>
        <T text="Your price list is empty. Add services in <link>Settings → Price list</link>." link={(s) => <Link to="/settings?tab=prices">{s}</Link>} />
      </p>
    );
  }
  return (
    <div className={styles.picks}>
      <p id={hintId} className={styles.hint}>{t("Tap what the roof needs; tap again for one more. Hold to take one off.")}</p>
      <div className={styles.search}>
        <span className={styles.searchIcon} aria-hidden="true"><Icon name="search" size={16} /></span>
        <input
          className={`input ${styles.searchInput}`}
          type="search"
          aria-label={t("Search your price list")}
          placeholder={t("Search your price list")}
          autoComplete="off"
          enterKeyHint="search"
          value={term}
          onChange={(e) => setTerm(e.target.value)}
        />
      </div>
      {groups.length > 1 && (
        <div className={styles.groups} role="group" aria-label={t("Kinds of work")}>
          {groups.map((g) => {
            const on = g.items.filter((s) => rows.has(s.id)).length;
            return (
              <button
                key={g.key}
                type="button"
                className={styles.group}
                aria-pressed={!searching && g.key === group?.key}
                onClick={() => {
                  setPicked(g.key);
                  setTerm("");
                }}
              >
                {g.label}
                {on > 0 && <span className={styles.groupCount} aria-label={t("{count} on the estimate", { count: on })}>{on}</span>}
              </button>
            );
          })}
        </div>
      )}
      {view && <p className={styles.note}>{t("They go on every option, unless they're part of {label}'s package.", { label: view.label })}</p>}
      {!searching && group?.key === QUICK && <p className={styles.caption}>{t("From the package")}</p>}
      {searching && (
        <p className={styles.caption}>
          {shown.length
            ? shown.length === 60
              ? t("The first 60 for “{term}”", { term: term.trim() })
              : t("{count} for “{term}”", { count: shown.length, term: term.trim() })
            : t("Nothing in your price list matches “{term}”.", { term: term.trim() })}
        </p>
      )}

      {!services && !quickAdds.length ? (
        <div className={styles.grid} aria-hidden="true">
          {Array.from({ length: 9 }, (_, i) => <Skeleton key={i} height={150} radius={12} />)}
        </div>
      ) : (
        <div className={styles.grid}>
          {shown.map((s) => (
            <Tile key={s.id} service={s} row={rows.get(s.id) ?? null} price={quickAddPrice(s, vars)} editor={editor} hintId={hintId} onAdd={() => add(s)} onShow={onShow} />
          ))}
        </div>
      )}
    </div>
  );
}

/** How long a finger stays on a tile to take one off. */
const HOLD_MS = 550;

/** What a tile that's on says under its name: "in · 44 ft", "in · 3", "in · $250". */
function inText(row: EstimateRow, line: EstimateLine): string {
  const quantity = Number(line.quantity);
  const on = t("in", { context: "on the estimate" });
  if (row.kind === "count") return `${on} · ${quantity === 1 ? money(row.amount) : (row.quantity?.split(" ")[0] ?? quantity)}`;
  if (row.kind === "layers") return `${on} · ${row.quantity ?? money(row.amount)}`;
  return `${on} · ${quantityText(quantity, line.unit)}`;
}

function Tile({ service, row, price, editor, hintId, onAdd, onShow }: { service: EstimateService; row: EstimateRow | null; price: string; editor: EstimateEditor; hintId: string; onAdd: () => void; onShow?: (line: EstimateLine) => void }) {
  const line = row?.line ?? null;
  const adding = editor.adding.includes(service.id);
  // Still saving: it can change once it's saved.
  const saving = Boolean(line && isPendingLine(line));
  const stepper = Boolean(row && line && (row.kind === "count" || row.kind === "layers"));
  // "3" of "3 boots", "2" of "2 layers".
  const howMany = stepper ? (row!.quantity?.split(" ")[0] ?? null) : null;
  // Added or changed since the range: ringed, with how many. On already: "In".
  const state = !line ? undefined : row!.tag ? "new" : "in";
  const canLess = Boolean(line && row!.less && !saving);

  const timer = useRef<number | null>(null);
  const held = useRef(false);
  const stop = () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  };
  const takeOne = () => {
    if (line && canLess) editor.dec(line);
  };
  const onDown = (e: PointerEvent) => {
    held.current = false;
    if (!canLess || e.button > 0) return;
    stop();
    timer.current = window.setTimeout(() => {
      held.current = true;
      timer.current = null;
      navigator.vibrate?.(12);
      takeOne();
    }, HOLD_MS);
  };
  const tap = () => {
    // The tap that ends a hold already took one off.
    if (held.current) {
      held.current = false;
      return;
    }
    if (!line) return onAdd();
    if (stepper && row!.more && !saving) return editor.inc(line);
    onShow?.(line);
  };
  const tapLabel = !line ? t("Add {name}", { name: service.name }) : stepper && row!.more ? t("{action}: {name}", { action: row!.moreLabel, name: service.name }) : t("Show {name} on the estimate", { name: service.name });

  return (
    <button
      type="button"
      className={styles.tile}
      data-state={state}
      aria-label={`${tapLabel}${line ? `, ${t("{quantity} on it", { quantity: row!.quantity ?? money(row!.amount) })}` : ""}`}
      aria-describedby={canLess ? hintId : undefined}
      aria-keyshortcuts={canLess ? "Delete" : undefined}
      aria-busy={adding || undefined}
      disabled={adding}
      onClick={tap}
      onPointerDown={onDown}
      onPointerUp={stop}
      onPointerLeave={stop}
      onPointerCancel={stop}
      onContextMenu={(e) => canLess && e.preventDefault()}
      onKeyDown={(e) => {
        if (e.key !== "Delete" && e.key !== "Backspace") return;
        e.preventDefault();
        takeOne();
      }}
    >
      <span className={styles.pic}>
        <ServicePicture name={service.name} picture={service.picture} presetKey={service.preset_key} />
        {adding ? (
          <span className={styles.badge} data-state="new"><Spinner size={14} /></span>
        ) : state === "new" ? (
          <span className={styles.badge} data-state="new">{howMany ?? <Icon name="check" size={14} bold />}</span>
        ) : state === "in" ? (
          <span className={styles.badge} data-state="in">{howMany && Number(line!.quantity) !== 1 ? howMany : t("In", { context: "on the estimate" })}</span>
        ) : null}
      </span>
      <span className={styles.name}>{service.name}</span>
      <span className={styles.price}>{state === "in" ? inText(row!, line!) : price}</span>
    </button>
  );
}
