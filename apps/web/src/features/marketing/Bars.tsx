/**
 * The small charts Marketing's tabs share: a bar split into parts by amount with its key (Referrals'
 * stages and credits, Website's devices), and a ring of parts with the total in its middle (Website's
 * visits by where they came from), each part in its own color.
 */
import type { ReactNode } from "react";
import { cx } from "@/components/ui/Button";
import styles from "./Marketing.module.css";
import t from "./Tabs.module.css";

export interface BarPart {
  key: string;
  label: ReactNode;
  value: number;
  color: string;
  /** The figure the key shows, when it isn't the value as a count (money). */
  shown?: string;
  /** Striped: still to come, not yet a figure of its own. */
  hatched?: boolean;
}

const words = (p: BarPart) => (typeof p.label === "string" ? p.label : p.key);

export function SplitBar({ label, parts }: { label: string; parts: BarPart[] }) {
  const total = parts.reduce((sum, p) => sum + p.value, 0);
  return (
    <div className={t.split}>
      <div className={t.splitBar} role="img" aria-label={`${label}: ${parts.filter((p) => p.value || p.hatched).map((p) => `${words(p)} ${p.shown ?? p.value}`).join(", ")}`}>
        {parts.filter((p) => p.value > 0 || p.hatched).map((p) => <i key={p.key} data-hatched={p.hatched || undefined} style={{ flexGrow: p.value / (total || 1) || 0.08, background: p.hatched ? undefined : p.color }} />)}
      </div>
      <div className={t.keys}>
        {parts.map((p) => <span key={p.key}><i data-hatched={p.hatched || undefined} style={{ background: p.hatched ? undefined : p.color }} />{p.label}<b>{p.shown ?? p.value.toLocaleString()}</b></span>)}
      </div>
    </div>
  );
}

/** Each part an arc of a circle 100 around, a hairline gap between them; the key beside it on a wide screen. */
export function Ring({ total, middle, label, parts, wide }: { total: number; middle: string; label: string; parts: BarPart[]; wide?: boolean }) {
  const drawn = parts.filter((p) => p.value > 0);
  const gap = drawn.length > 1 ? 1.2 : 0;
  let at = 0;
  const arcs = drawn.map((p) => {
    const length = (p.value / (total || 1)) * 100;
    const arc = { key: p.key, color: p.color, dash: `${Math.max(0, length - gap).toFixed(3)} ${(100 - Math.max(0, length - gap)).toFixed(3)}`, offset: (25 - at).toFixed(3) };
    at += length;
    return arc;
  });
  return (
    <div className={cx(styles.ring, wide && t.ringWide)}>
      <div className={styles.ringChart}>
        <svg viewBox="0 0 42 42" aria-hidden="true">
          {arcs.map((a) => <circle key={a.key} cx="21" cy="21" r="15.915" fill="none" stroke={a.color} strokeWidth="5.4" strokeDasharray={a.dash} strokeDashoffset={a.offset} />)}
        </svg>
        <span className={styles.ringMiddle}><b>{total.toLocaleString()}</b><span>{middle}</span></span>
      </div>
      <ul className={styles.ringKey} aria-label={label}>
        {drawn.map((p) => (
          <li key={p.key}>
            <i aria-hidden="true" style={{ background: p.color }} />
            <span className={styles.sourceLabel}>{p.label}</span>
            <b>{p.shown ?? p.value.toLocaleString()}</b>
            <span className={styles.ringShare}>{Math.round((p.value / (total || 1)) * 100)}%</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
