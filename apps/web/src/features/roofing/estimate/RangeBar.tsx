/**
 * Where a price sits on the range the homeowner said yes to: a bar from the low end to the high end
 * with a marker for the price, amber once it's above the range.
 */
import { formatMoney } from "@/lib/format";
import { rangePosition } from "./rows";
import styles from "./estimate.module.css";
import { t } from "@/lib/i18n";

export function RangeBar({ low, high, value }: { low: number; high: number; value: number | null }) {
  const position = value === null ? null : rangePosition(low, high, value);
  const range = t("{low} to {high}", { low: formatMoney(low), high: formatMoney(high) });
  const label = !position
    ? t("The range: {range}", { range })
    : position.where === "above"
      ? t("{price}, {over} above the range of {range}", { price: formatMoney(value), over: formatMoney(position.over), range })
      : position.where === "below"
        ? t("{price}, below the range of {range}", { price: formatMoney(value), range })
        : t("{price}, inside the range of {range}", { price: formatMoney(value), range });
  return (
    <div className={styles.rangeBar} role="img" aria-label={label}>
      <div className={styles.track}>
        {position && <span className={styles.marker} data-where={position.where} style={{ left: `${(position.at * 100).toFixed(1)}%` }} />}
      </div>
      <div className={styles.ends} aria-hidden="true">
        <span>{formatMoney(low)}</span>
        <span>{formatMoney(high)}</span>
      </div>
    </div>
  );
}
