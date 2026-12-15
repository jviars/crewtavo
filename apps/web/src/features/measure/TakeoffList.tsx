/**
 * What's drawn, as one list beside the map. With takeoff items it's grouped the way the items are
 * (Pavement, Striping, Lawn items...), each item with its total and, when it has several shapes, those shapes
 * under it to open; the rest by kind: areas (a roof's sections), cut outs, a roof's edges, lines and
 * counts, each group with its total. The page draws each shape's own row (`row`).
 */
import { ROOF_EDGES, type RoofEdge, type Section } from "@crewtavo/core/geo";
import { itemFits, type PavingItem } from "@crewtavo/core/paving";
import { useState, type ReactNode } from "react";
import { Icon } from "@/components/ui/Icon";
import { formatNumber } from "@/lib/format";
import { formatItemTotal, ItemSwatch, LAWN_MENU, PAVING_MENU, type AreaUnit } from "./PavingItems";
import { msg, t } from "@/lib/i18n";

export interface ListRow { id: string; kind: Section["kind"]; value: number }

const EDGE_PLURALS: Record<RoofEdge, string> = { eave: msg("Eaves", "measure"), rake: msg("Rakes", "measure"), ridge: msg("Ridges", "measure"), hip: msg("Hips", "measure"), valley: msg("Valleys", "measure") };
const GROUP_WORDS = { lawn: msg("Lawn", "measure"), areas: msg("Areas", "measure"), lines: msg("Lines", "measure"), counts: msg("Counts", "measure") };

type Entry = { item: PavingItem; rows: ListRow[] } | { row: ListRow };
interface Group { title: string; total?: string; entries: Entry[] }

const area = (sqft: number, unit: AreaUnit) => (unit === "sqyd" ? t("{amount} sq yd", { amount: formatNumber(sqft / 9, 1) }) : t("{amount} sq ft", { amount: formatNumber(sqft) }));

/**
 * The groups, in the list's order: the items' groups first, then whatever isn't an item, by kind. On a
 * lawn (`lawn`) the areas are the lawn.
 */
export function groupRows(rows: ListRow[], items: Record<string, string>, edges: Record<string, RoofEdge>, roofing: boolean, unit: AreaUnit, lawn = false): Group[] {
  const groups: Group[] = [];
  const asItem = (r: ListRow) => (itemFits(items[r.id], r.kind) ? items[r.id] : null);
  for (const { name, items: catalog } of [...LAWN_MENU, ...PAVING_MENU]) {
    const entries = catalog.flatMap((item) => {
      const mine = rows.filter((r) => asItem(r) === item.id);
      return mine.length ? [{ item, rows: mine }] : [];
    });
    if (entries.length) groups.push({ title: t(name), entries });
  }
  const rest = rows.filter((r) => !asItem(r));
  const sum = (list: ListRow[]) => list.reduce((t, r) => t + r.value, 0);
  const byKind = (title: string, list: ListRow[], total: (list: ListRow[]) => string) => {
    if (list.length) groups.push({ title, total: total(list), entries: list.map((row) => ({ row })) });
  };
  byKind(roofing ? t("Roof sections") : lawn ? t(GROUP_WORDS.lawn) : t(GROUP_WORDS.areas), rest.filter((r) => r.kind === "Area"), (l) => area(sum(l), unit));
  byKind(t("Cut out"), rest.filter((r) => r.kind === "Cutout"), (l) => t("−{amount} sq ft", { amount: formatNumber(sum(l)) }));
  const lines = rest.filter((r) => r.kind === "Length");
  for (const edge of ROOF_EDGES) byKind(t(EDGE_PLURALS[edge]), lines.filter((r) => edges[r.id] === edge), (l) => t("{amount} ft", { amount: formatNumber(sum(l)) }));
  byKind(t(GROUP_WORDS.lines), lines.filter((r) => !edges[r.id]), (l) => t("{amount} ft", { amount: formatNumber(sum(l)) }));
  byKind(t(GROUP_WORDS.counts), rest.filter((r) => r.kind === "Count"), (l) => formatNumber(l.length));
  return groups;
}

/** Several shapes under one item, in words (each plural written out for the catalog). */
const shapeCount = (count: number, item: PavingItem) =>
  item.geometry === "area" || item.geometry === "cutout"
    ? t.plural(count, { one: "{count} area", other: "{count} areas" }, { count })
    : item.id === "stall_row"
      ? t.plural(count, { one: "{count} row", other: "{count} rows" }, { count })
      : item.geometry === "line"
        ? t.plural(count, { one: "{count} line", other: "{count} lines" }, { count })
        : t.plural(count, { one: "{count} spot", other: "{count} spots" }, { count });

export function TakeoffList({
  rows, sections, items, edges, roofing, lawn = false, unit, selected, row,
}: {
  rows: ListRow[];
  sections: readonly Section[];
  items: Record<string, string>;
  edges: Record<string, RoofEdge>;
  roofing: boolean;
  lawn?: boolean;
  unit: AreaUnit;
  selected: string | null;
  /** A shape's own row; `nested` when it sits under its item. */
  row: (row: ListRow, nested: boolean) => ReactNode;
}) {
  // Items someone opened or closed; the rest start open for areas, or when their shape is picked.
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  return (
    <div className="measure-list">
      {groupRows(rows, items, edges, roofing, unit, lawn).map((group) => (
        <div key={group.title} className="measure-group" role="group" aria-label={group.title}>
          <div className="measure-group-head">
            <span>{group.title}</span>
            {group.total && <span className="num">{group.total}</span>}
          </div>
          {group.entries.map((entry) => {
            if ("row" in entry) return row(entry.row, false);
            const { item, rows: mine } = entry;
            // One shape: its own row says what it is.
            if (mine.length === 1) return row(mine[0], false);
            const open = toggled[item.id] ?? (item.geometry === "area" || item.geometry === "cutout" || mine.some((r) => r.id === selected));
            return (
              <div key={item.id} className="measure-item-group">
                <div className="measure-item">
                  <button type="button" className="measure-item-btn" aria-expanded={open} onClick={() => setToggled((t) => ({ ...t, [item.id]: !open }))}>
                    <Icon name={open ? "chevronDown" : "chevronRight"} size={14} />
                    <ItemSwatch item={item} />
                    <span className="measure-item-name">{t(item.name)}</span>
                    <span className="measure-item-meta">{shapeCount(mine.length, item)}</span>
                  </button>
                  <span className="measure-item-total num">{formatItemTotal(sections, item, unit)}</span>
                </div>
                {open && mine.map((r) => row(r, true))}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}
