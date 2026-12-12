/**
 * The arithmetic behind Timesheets → Hours (Timesheets-Hours.dc.html): each person's day drawn as a
 * bar across the working day, the window those bars share (6 AM to 6 PM, wider when someone's time
 * falls outside it), each person's week against 40 hours, and which of their days are all approved
 * and fold away. Kept apart from the screen so it's tested on its own (test/timesheetGrid.test.ts).
 */
import { OVERTIME_AFTER_HOURS } from "@crewtavo/core/pay";

/** The part of the day every bar shows unless someone's time falls outside it. */
export const WORKDAY = { from: 6, to: 18 } as const;

/** What the grid needs of a time entry. */
export interface GridEntry {
  id: string;
  user_id: string;
  category: string;
  started_at: string;
  ended_at: string | null;
  approved_at: string | null;
  auto_stopped_at: string | null;
}

/** Hours from the start of a day (its local midnight, in ms) to a moment: 7.5 is 7:30 AM, 25 is 1 AM the next day. */
export const hoursInto = (at: string | number, dayStart: number) => ((typeof at === "number" ? at : Date.parse(at)) - dayStart) / 3_600_000;

/** Where an entry starts and ends on its day, in hours from that day's midnight (a running one ends now). */
export function entryHours(entry: Pick<GridEntry, "started_at" | "ended_at">, dayStart: number, now: number) {
  const start = hoursInto(entry.started_at, dayStart);
  return { start, end: Math.max(start, hoursInto(entry.ended_at ?? now, dayStart)) };
}

/**
 * The hours every day's bar covers: the working day, widened to the whole hour before the earliest
 * start and after the latest end, never past midnight either side.
 */
export function dayWindow(spans: ReadonlyArray<{ start: number; end: number }>): { from: number; to: number } {
  let from: number = WORKDAY.from;
  let to: number = WORKDAY.to;
  for (const s of spans) {
    from = Math.min(from, Math.floor(s.start));
    to = Math.max(to, Math.ceil(Math.min(s.end, 24)));
  }
  return { from: Math.max(0, from), to: Math.min(24, to) };
}

export interface Segment {
  id: string;
  category: string;
  /** Where it starts and how wide it is, as shares (0 to 1) of the window. */
  left: number;
  width: number;
  /** A break (drawn striped). */
  rest: boolean;
  running: boolean;
  /** Left running and stopped by Crewtavo, not yet approved: its end is a guess. */
  stopped: boolean;
}

/** A day's entries as parts of its bar, in the order they started. */
export function daySegments(entries: readonly GridEntry[], dayStart: number, window: { from: number; to: number }, now: number): Segment[] {
  const span = window.to - window.from || 1;
  return [...entries]
    .sort((a, b) => a.started_at.localeCompare(b.started_at))
    .map((e) => {
      const { start, end } = entryHours(e, dayStart, now);
      const a = Math.min(Math.max(start, window.from), window.to);
      const b = Math.min(Math.max(end, window.from), window.to);
      return { id: e.id, category: e.category, left: (a - window.from) / span, width: Math.max(0, b - a) / span, rest: e.category === "break", running: !e.ended_at, stopped: Boolean(e.auto_stopped_at && !e.approved_at) };
    });
}

/** One person's week as the grid's row says it. */
export interface PersonWeek {
  /** Paid hours each day, Monday first. */
  days: number[];
  total: number;
  approved: number;
  /** Break time the company doesn't pay for. */
  unpaid: number;
  /** Finished entries not yet approved. */
  pending: number;
  /** Clocks left running that Crewtavo stopped, not yet approved: their end time needs a look. */
  check: number;
  running: boolean;
}

/**
 * Someone's week from their entries: `dayIndex` says which day (0 Monday to 6 Sunday) an entry is
 * on, `paid` how many of its hours are paid and `length` how long it is (both up to now while running).
 */
export function personWeek<E extends GridEntry>(entries: readonly E[], dayIndex: (e: E) => number, paid: (e: E) => number, length: (e: E) => number): PersonWeek {
  const days = [0, 0, 0, 0, 0, 0, 0];
  let approved = 0;
  let unpaid = 0;
  for (const e of entries) {
    const i = dayIndex(e);
    const h = paid(e);
    if (i >= 0 && i < 7) days[i]! += h;
    if (e.approved_at) approved += h;
    if (h === 0 && e.category === "break") unpaid += length(e);
  }
  return {
    days,
    total: days.reduce((s, h) => s + h, 0),
    approved,
    unpaid,
    pending: entries.filter((e) => e.ended_at && !e.approved_at).length,
    check: entries.filter((e) => e.auto_stopped_at && !e.approved_at).length,
    running: entries.some((e) => !e.ended_at),
  };
}

/** The line under someone's week: what most needs seeing to first. */
export type WeekNote = { tone: "check"; count: number } | { tone: "over"; hours: number } | { tone: "wait"; count: number } | { tone: "ok" } | { tone: "none" };
export function weekNote(w: PersonWeek): WeekNote {
  if (w.check > 0) return { tone: "check", count: w.check };
  if (w.total > OVERTIME_AFTER_HOURS) return { tone: "over", hours: w.total - OVERTIME_AFTER_HOURS };
  if (w.pending > 0) return { tone: "wait", count: w.pending };
  if (w.total > 0 && !w.running) return { tone: "ok" };
  return { tone: "none" };
}

/** How full the week bar is (40 hours sits at 40/48 of it, more stretches the scale). */
export const weekScale = (total: number) => Math.max(48, Math.ceil(total / 4) * 4);

/**
 * The days that fold away under a person: every one whose entries are all approved, with nothing
 * running and nothing deleted on it. The rest stay open.
 */
export function foldedDays<D extends { entries: ReadonlyArray<{ approved_at: string | null; ended_at: string | null }>; deleted: number }>(days: readonly D[]): D[] {
  return days.filter((d) => d.entries.length > 0 && d.deleted === 0 && d.entries.every((e) => e.approved_at && e.ended_at));
}

/** "Mon – Wed" for days in a row, "Mon, Wed" otherwise, "Thu" for one. `index` is each day's place in the week. */
export function daysLabel(days: ReadonlyArray<{ index: number; name: string }>): string {
  if (days.length === 0) return "";
  if (days.length === 1) return days[0]!.name;
  const inARow = days.every((d, i) => i === 0 || d.index === days[i - 1]!.index + 1);
  return inARow ? `${days[0]!.name} – ${days.at(-1)!.name}` : days.map((d) => d.name).join(", ");
}

/** Whom to open under the grid first: someone with time to see to, else the first person. */
export function firstToOpen(people: readonly string[], weeks: ReadonlyMap<string, PersonWeek>): string | null {
  return people.find((id) => { const w = weeks.get(id); return Boolean(w && (w.check || w.pending)); }) ?? people[0] ?? null;
}
