/**
 * The pieces a trade project's page is built from (Trade-Paving-Estimate.dc.html,
 * Trade-Roofing-Visit.dc.html on the design canvas), shared by paving (ProjectFlow) and roofing
 * (features/roofing/RoofingProjectPage):
 *
 * - StageTrack: the steps under the title as colored bars, one per step in its stage's color (measure
 *   orange, selling violet, the job teal, billing pink): a step done is a full bar with a check, the one
 *   it's at half filled with "Now", the rest grey. Under each, its date or what it will be. A phone
 *   shows the bars alone and "Step 2 of 5 · Estimate".
 * - NowBand: where the project stands in one sentence on its stage's tint, with the page's one green
 *   button and a quiet one or two beside it.
 * - TradeBody: the step's work in the main column, and beside it the site, the facts, the money, the
 *   client and the files (SideBlock, SideFacts, SideMoney, SideClient, SideFiles, SidePicture).
 * - ProjectSteps: "The project", every step on one line with what it came to or what it will be. A
 *   step other than the one it's at opens in place to show its section, so nothing is a page away.
 *
 * Flat, like the rest of the app: hairlines and tints, no cards.
 */
import { useId, useState, type CSSProperties, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { cx } from "@/components/ui/Button";
import { Icon, type IconName } from "@/components/ui/Icon";
import { initials } from "@/components/ui/Avatar";
import type { FlowStep } from "./data";
import styles from "./trade.module.css";
import { t } from "@/lib/i18n";

/** A stage's color: measuring is the request's orange, selling the quote's violet, the job teal, billing pink. */
export type StageTone = "req" | "quote" | "job" | "invoice";

const TONE_OF: Record<string, StageTone> = {
  takeoff: "req",
  measure: "req",
  estimate: "quote",
  proposal: "quote",
  range: "quote",
  visit: "quote",
  schedule: "job",
  invoice: "invoice",
};
/** The stage color of a step, by its id. */
export const toneOf = (id: string): StageTone => TONE_OF[id] ?? "quote";

/** The custom properties a tone sets: --c the color, --c-text its text, --c-tint its ground. */
export const toneStyle = (tone: StageTone) =>
  ({ "--c": `var(--${tone})`, "--c-text": `var(--${tone}-text)`, "--c-tint": `var(--${tone}-tint)` }) as CSSProperties;

type StepState = "done" | "now" | "later";
const stateOf = <Id extends string>(steps: ReadonlyArray<FlowStep<Id>>, step: Id | "done", i: number): StepState => {
  if (step === "done") return "done";
  const at = steps.findIndex((s) => s.id === step);
  return i < at ? "done" : i === at ? "now" : "later";
};

/**
 * The steps under the title. `notes` is the line under each: its date and what it came to once done,
 * else what it will be. Each step goes to its line in "The project" (`#step-<id>`), which opens it.
 */
export function StageTrack<Id extends string>({ steps, step, notes, onOpen }: { steps: ReadonlyArray<FlowStep<Id>>; step: Id | "done"; notes: Partial<Record<Id, ReactNode>>; onOpen?: (id: Id) => void }) {
  const at = steps.findIndex((s) => s.id === step);
  const current = at >= 0 ? steps[at] : null;
  return (
    <nav className={styles.trackWrap} aria-label={t("Where this project is")}>
      <ol className={styles.track}>
        {steps.map((s, i) => {
          const state = stateOf(steps, step, i);
          return (
            <li key={s.id} className={styles.stp} data-state={state} style={toneStyle(toneOf(s.id))}>
              <a
                href={`#step-${s.id}`}
                aria-current={state === "now" ? "step" : undefined}
                onClick={(e) => {
                  if (!onOpen) return;
                  e.preventDefault();
                  onOpen(s.id);
                }}
              >
                <i className={styles.seg} aria-hidden="true" />
                <b>
                  {state === "done" && <Icon name="check" size={14} bold />}
                  {t(s.label)}
                  {state === "done" && <span className="sr-only"> {t("(done)")}</span>}
                  {state === "now" && <em>{t("Now")}</em>}
                </b>
                {notes[s.id] != null && <span className={styles.note}>{notes[s.id]}</span>}
              </a>
            </li>
          );
        })}
      </ol>
      {/* A phone: the bars alone, then which step it is in words. */}
      <p className={styles.trackPhone}>
        {step === "done" ? <b>{t("Done")}</b> : current && <>{t("Step {at} of {total}", { at: at + 1, total: steps.length })} · <b>{t(current.label)}</b></>}
      </p>
    </nav>
  );
}

/**
 * Where the project stands: one sentence on its stage's tint, a quieter line under it, the page's one
 * green button and a quiet one or two (`actions`, the primary last). `tone` is the step's stage.
 */
export function NowBand({ tone, title, children, actions, role }: { tone: StageTone; title: ReactNode; children?: ReactNode; actions?: ReactNode; role?: "status" }) {
  return (
    <section className={styles.now} style={toneStyle(tone)} aria-label={t("Where it stands")} role={role}>
      <div className={styles.say}>
        <p>{title}</p>
        {children && <small>{children}</small>}
      </div>
      {actions && <div className={styles.acts}>{actions}</div>}
    </section>
  );
}

/** The main column and the side column beside it; on a tablet or phone the side comes first, then the work. */
export function TradeBody({ children, side, sideFirst = true }: { children: ReactNode; side?: ReactNode; sideFirst?: boolean }) {
  return (
    <div className={cx(styles.body, !side && styles.bodyOne, sideFirst && styles.sideFirst)}>
      <div className={styles.main}>{children}</div>
      {side && <aside className={styles.side}>{side}</aside>}
    </div>
  );
}

/**
 * A section of the main column: a 17px heading with a quiet line after it and a quiet action at the
 * right (`action`), then the work. `id` is where the track and links scroll to.
 */
export function MainSection({ id, title, sub, action, children, className }: { id?: string; title: ReactNode; sub?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  const headId = useId();
  return (
    <section id={id} className={cx(styles.mainSec, className)} aria-labelledby={headId}>
      <header className={styles.mainHead}>
        <h2 id={headId}>{title}</h2>
        {sub && <span className={styles.mainSub}>{sub}</span>}
        {action && <span className={styles.mainAct}>{action}</span>}
      </header>
      {children}
    </section>
  );
}

/** One block of the side column under a small heading, on a hairline from the one before. */
export function SideBlock({ title, action, children }: { title?: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <section className={styles.bk}>
      {(title || action) && (
        <header className={styles.bkHead}>
          {title && <h3>{title}</h3>}
          {action}
        </header>
      )}
      {children}
    </section>
  );
}

/** Label and value rows: the label quiet, the value right-aligned and bold (a `text` value reads left, plain). */
export function SideFacts({ rows, label }: { rows: Array<{ label: ReactNode; value: ReactNode; text?: boolean } | null | false | undefined>; label?: string }) {
  const shown = rows.filter((r): r is { label: ReactNode; value: ReactNode; text?: boolean } => Boolean(r) && (r as { value: ReactNode }).value != null && (r as { value: ReactNode }).value !== "");
  if (!shown.length) return null;
  return (
    <dl className={styles.kv} aria-label={label}>
      {shown.map((r, i) => (
        <div key={i} className={styles.kvRow}>
          <dt>{r.label}</dt>
          <dd className={r.text ? styles.kvText : undefined}>{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * The money: an amount large with a quiet word after it ("before tax", "from"), then what it costs
 * and what it keeps as a bar and a key. `cost` null: costs aren't known, so only the amount shows.
 */
export function SideMoney({ amount, suffix, cost, note }: { amount: ReactNode; suffix?: ReactNode; cost?: { cost: number; keeps: number; costText: ReactNode; keepsText: ReactNode; pct?: number | null } | null; note?: ReactNode }) {
  const total = cost ? Math.max(cost.cost, 0) + Math.max(cost.keeps, 0) : 0;
  return (
    <div className={styles.money}>
      <p className={styles.amt}>
        {amount}
        {suffix && <small>{suffix}</small>}
      </p>
      {cost && total > 0 && (
        <>
          <div className={styles.bar} aria-hidden="true">
            <i style={{ flexGrow: Math.max(cost.cost, 0), background: "var(--fill-3)" }} />
            <i style={{ flexGrow: Math.max(cost.keeps, 0), background: "var(--job)" }} />
          </div>
          <p className={styles.keys}>
            <span><i style={{ background: "var(--fill-3)" }} />{t("Cost")} <b>{cost.costText}</b></span>
            <span><i style={{ background: "var(--job)" }} />{t("Keeps")} <b>{cost.keepsText}</b>{cost.pct != null && <> · {cost.pct}%</>}</span>
          </p>
        </>
      )}
      {note && <p className={styles.moneyNote}>{note}</p>}
    </div>
  );
}

/** The client: their initials, name (a link to them) and a quiet line, then their facts. */
export function SideClient({ name, to, sub, rows }: { name: string; to?: string; sub?: ReactNode; rows?: Array<{ label: ReactNode; value: ReactNode; text?: boolean } | null | false | undefined> }) {
  return (
    <>
      <div className={styles.who}>
        <span className={styles.avx} aria-hidden="true">{initials(name)}</span>
        {to ? <Link to={to} className={styles.whoName}>{name}</Link> : <b className={styles.whoName}>{name}</b>}
        {sub && <span className={styles.whoSub}>{sub}</span>}
      </div>
      {rows && <SideFacts rows={rows.map((r) => (r ? { ...r, text: true } : r))} />}
    </>
  );
}

/** Files: a row each with its icon, name and a quiet word at the right ("PDF", "Preview"). A row links or acts. */
export function SideFiles({ files }: { files: Array<{ icon: IconName; name: ReactNode; end?: ReactNode; to?: string; href?: string; onClick?: () => void; disabled?: boolean } | null | false | undefined> }) {
  const shown = files.filter(Boolean) as Array<{ icon: IconName; name: ReactNode; end?: ReactNode; to?: string; href?: string; onClick?: () => void; disabled?: boolean }>;
  if (!shown.length) return null;
  return (
    <ul className={styles.docs}>
      {shown.map((f, i) => {
        const inner = (
          <>
            <Icon name={f.icon} size={17} />
            <span className={styles.docName}>{f.name}</span>
            {f.end && <small>{f.end}</small>}
          </>
        );
        return (
          <li key={i}>
            {f.to ? (
              <Link to={f.to}>{inner}</Link>
            ) : f.href ? (
              <a href={f.href} target="_blank" rel="noopener noreferrer">{inner}</a>
            ) : (
              <button type="button" onClick={f.onClick} disabled={f.disabled}>{inner}</button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The site as drawn: a picture of the takeoff (or `children`, a drawing), a dark tag at the foot
 * ("Takeoff · Dec 8") and a quiet button over it at the top right ("Open the map").
 */
export function SidePicture({ src, alt, tag, open, children, ground }: { src?: string | null; alt: string; tag?: ReactNode; open?: { label: string; to: string; icon?: IconName } | null; children?: ReactNode; ground?: "grass" | "roof" }) {
  return (
    <figure className={cx(styles.pic, ground === "roof" && styles.picRoof)}>
      {src ? <img src={src} alt={alt} /> : children ?? <div className={styles.picEmpty} role="img" aria-label={alt} />}
      {tag && <figcaption className={styles.tag}>{tag}</figcaption>}
      {open && (
        <Link className={styles.open} to={open.to}>
          <Icon name={open.icon ?? "map"} size={14} />
          {open.label}
        </Link>
      )}
    </figure>
  );
}

export interface ProjectStepRow {
  /** What it came to, once done ("26,380 sq ft lot, 2 stall rows"), or what it will be. */
  what?: ReactNode;
  /** When and who, quiet ("Dec 8, Jordan"); the step it's at shows "Now". */
  when?: ReactNode;
  /** One quiet link at the right ("Edit the takeoff"). */
  action?: ReactNode;
  /** The step's own section, opened in place; leave it out for a step with nothing more to show. */
  body?: ReactNode;
}

/**
 * "The project": every step on one line, done ones with a check in their stage's color, the one it's
 * at ringed, the rest dashed. A step with a `body` opens in place (the one it's at is shown above, so
 * it doesn't open here). `open` and `onToggle` let the track open a step; else it keeps its own.
 */
export function ProjectSteps<Id extends string>({ steps, step, rows, title = t("The project"), open, onToggle }: { steps: ReadonlyArray<FlowStep<Id>>; step: Id | "done"; rows: Partial<Record<Id, ProjectStepRow>>; title?: ReactNode; open?: Id | null; onToggle?: (id: Id | null) => void }) {
  const [own, setOwn] = useState<Id | null>(null);
  const opened = open !== undefined ? open : own;
  const toggle = (id: Id) => {
    const next = opened === id ? null : id;
    if (onToggle) onToggle(next);
    else setOwn(next);
  };
  return (
    <MainSection title={title}>
      <ol className={styles.steps}>
        {steps.map((s, i) => {
          const state = stateOf(steps, step, i);
          const row = rows[s.id] ?? {};
          const opens = Boolean(row.body) && state !== "now";
          const isOpen = opens && opened === s.id;
          const bodyId = `step-body-${s.id}`;
          return (
            <li key={s.id} id={`step-${s.id}`} className={styles.stepItem} data-state={state} style={toneStyle(toneOf(s.id))}>
              <div className={styles.row}>
                <span className={styles.ok} aria-hidden="true">{state === "done" && <Icon name="check" size={13} bold />}</span>
                {opens ? (
                  <button type="button" className={styles.nm} aria-expanded={isOpen} aria-controls={bodyId} onClick={() => toggle(s.id)}>
                    {t(s.label)}
                    <Icon name={isOpen ? "chevronUp" : "chevronDown"} size={14} />
                  </button>
                ) : (
                  <span className={styles.nm}>{t(s.label)}</span>
                )}
                <span className={styles.what}>{row.what ?? t(s.text)}</span>
                <span className={styles.when}>{state === "now" ? row.when ?? t("Now") : row.when}</span>
                <span className={styles.rowAct}>{row.action}</span>
                <span className="sr-only">{state === "done" ? t("(done)") : state === "now" ? t("(the step it's at)") : ""}</span>
              </div>
              {isOpen && (
                <div id={bodyId} className={styles.stepBody}>
                  {row.body}
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </MainSection>
  );
}
