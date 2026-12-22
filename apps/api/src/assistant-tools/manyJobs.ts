/**
 * Tavo changing many jobs at once (a season's lawns paused, one crew's jobs given to another), as
 * the Jobs page does for the jobs picked there, and what photos a job, a visit or a client has.
 */
import { addDays, DISPATCH, localDate, normalizeKey, occurrenceDates, ruleDay, SALES, weekday, workdays, zonedTimeToUtc } from "@crewtavo/core";
import { translator, type Translate } from "@crewtavo/core/i18n";
import { z } from "zod";
import { settingsAs } from "../lib/companySettings";
import { all, byIds, peopleNames, visitService, workPatch } from "./jobs";
import { areaAllows, companyArg, friendly, one, requireArea, requireRole, roleAllows, rows, scopeOf, tool, type AnyTool, type ToolContext } from "./tool";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.");
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use 24-hour HH:MM.");

/** The most jobs one call changes: each has its visits made again, and a card has to be read. */
const MOST_JOBS = 200;
/** Jobs whose visits are made again at once, as the Jobs page does it (VISIT_CALLS in JobsPage.tsx). */
const VISIT_CALLS = 4;

/** The days as a card says them, Monday first, and as a job's repeat has them. */
const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;
const inRule = (day: (typeof DAYS)[number]) => day.slice(0, 2).toUpperCase();

const manyInput = z.object({
  job_ids: z.array(z.uuid()).min(1).max(MOST_JOBS).optional().describe("These jobs (list_jobs). Or pick them by what follows; more than one narrows it."),
  from_crew_id: z.uuid().optional().describe("Active jobs whose usual crew is this one."),
  with_service_id: z.uuid().optional().describe("Active jobs with this price list item."),
  client_tag: z.string().trim().min(1).max(100).optional().describe("Active jobs of clients with this tag."),
  repeating_only: z.boolean().optional().describe("Only repeating jobs."),
  from_weekday: z.enum(DAYS).optional().describe("Active jobs that repeat on this day."),
  paused: z.boolean().optional().describe("true pauses them, false resumes them."),
  resume_on: date.nullable().optional().describe("With paused true, or for jobs already paused: the day they resume by themselves; null until resumed."),
  crew_id: z.uuid().nullable().optional().describe("Their new usual crew; null for none."),
  start_time: time.nullable().optional().describe("Each visit's start time; null for any time."),
  season_months: z.array(z.number().int().min(1).max(12)).max(12).nullable().optional().describe("Only these months; null for all year."),
  weekday: z.enum(DAYS).optional().describe("The day they repeat on from now on, for jobs on one day every week or every other week."),
  upcoming_visits: z.boolean().optional().describe("Also give the visits already on the schedule the new crew and time. Ask the person."),
  jobs_changing: z.number().int().optional().describe("Leave out: Crewtavo fills it in."),
  visits_coming_off: z.number().int().optional().describe("Leave out: Crewtavo fills it in."),
  visits_moving: z.number().int().optional().describe("Leave out: Crewtavo fills it in."),
  warnings: z.array(z.string()).optional().describe("Leave out: Crewtavo fills it in."),
  left_out: z.string().optional().describe("Leave out: Crewtavo fills it in."),
  as_shown: z.array(z.object({ version: z.string() })).optional().describe("Leave out: Crewtavo fills it in."),
  ...companyArg,
});
type ManyInput = z.infer<typeof manyInput>;

const JOB_FIELDS = "id, number, title, status, kind, default_crew_id, visit_start_time, active_months, paused_at, resume_on, recurrence_rule, starts_on, ends_on, client:clients(display_name, tags)";
interface PickedJob {
  id: string;
  number: number;
  title: string;
  status: string;
  kind: string;
  default_crew_id: string | null;
  visit_start_time: string | null;
  active_months: number[] | null;
  paused_at: string | null;
  resume_on: string | null;
  recurrence_rule: string | null;
  starts_on: string | null;
  ends_on: string | null;
  client: { display_name: string; tags: string[] | null } | null;
}

const nameOf = (j: Pick<PickedJob, "number" | "title" | "client">) => `#${j.number} ${j.title}${j.client ? ` (${j.client.display_name})` : ""}`;

/** How a job repeats: the days in it ("TU"), and whether it's the one kind a new weekday can be given to, one day every week or every other week. */
function repeatOf(job: Pick<PickedJob, "recurrence_rule" | "starts_on">): { days: string[]; oneDay: boolean; counted: boolean } {
  const parts = new Map((job.recurrence_rule ?? "").toUpperCase().replace(/^RRULE:/, "").split(";").map((part) => part.split("=") as [string, string]));
  const weekly = parts.get("FREQ") === "WEEKLY";
  // Weekly with no day in it is on its first date's.
  const days = parts.get("BYDAY")?.split(",").map((day) => day.slice(-2)) ?? (weekly && job.starts_on ? [ruleDay(job.starts_on)] : []);
  return { days, oneDay: weekly && days.length === 1 && ["1", "2"].includes(parts.get("INTERVAL") ?? "1") && !parts.has("BYMONTHDAY"), counted: parts.has("COUNT") };
}

/** The same repeat on another day of the week, the rest of it (how often, its end) as it was. */
const ruleOn = (rule: string, day: string) => (/BYDAY=/i.test(rule) ? rule.replace(/BYDAY=[^;]*/i, `BYDAY=${day}`) : `${rule};BYDAY=${day}`);

/** The jobs asked for by id, or the active ones the filters pick (price_change_preview's rules for a crew, a service and a tag). */
async function pickedJobs(ctx: ToolContext, a: ManyInput): Promise<{ jobs: PickedJob[]; missing: number }> {
  if (!a.job_ids && !a.from_crew_id && !a.with_service_id && !a.client_tag && !a.repeating_only && !a.from_weekday) throw new Error("Say which jobs: job_ids, or a crew, a service, a client tag, from_weekday or repeating_only.");
  const ids = a.job_ids && [...new Set(a.job_ids)];
  const found = (ids
    ? await byIds(ids, (some) => rows(ctx.db.from("jobs").select(JOB_FIELDS).eq("company_id", ctx.companyId).in("id", some)))
    : await all((f, t) => ctx.db.from("jobs").select(JOB_FIELDS).eq("company_id", ctx.companyId).eq("status", "active").order("id").range(f, t))) as unknown as PickedJob[];
  const tag = a.client_tag?.toLowerCase();
  let jobs = found.filter(
    (j) => (!a.from_crew_id || j.default_crew_id === a.from_crew_id) && (!a.repeating_only || j.kind === "recurring") && (!a.from_weekday || (j.kind === "recurring" && repeatOf(j).days.includes(inRule(a.from_weekday)))) && (!tag || j.client?.tags?.some((own) => own.trim().toLowerCase() === tag)),
  );
  if (a.with_service_id) {
    const service = await one(ctx.db.from("services").select("id, name").eq("id", a.with_service_id).eq("company_id", ctx.companyId).maybeSingle(), "That price list item");
    const lines = await byIds(jobs.map((j) => j.id), (some) => all((f, t) => ctx.db.from("job_line_items").select("id, job_id, service_id, name").in("job_id", some).order("id").range(f, t)));
    // A line typed in by the item's name counts as it, as it does for a price change (private.line_is_for).
    const having = new Set(lines.filter((l) => l.service_id === service.id || (!l.service_id && normalizeKey(l.name) === normalizeKey(service.name))).map((l) => l.job_id));
    jobs = jobs.filter((j) => having.has(j.id));
  }
  if (jobs.length > MOST_JOBS) throw new Error(`That's ${jobs.length} jobs, and ${MOST_JOBS} is the most at a time. Narrow it down (one crew, one service), or give job_ids in groups.`);
  return { jobs: jobs.sort((x, y) => x.number - y.number), missing: ids ? ids.length - found.length : 0 };
}

/**
 * The reasons a job is left as it is, each with its line for a card or an error: how many, why and
 * which. Whole lines, since in Spanish the words change with how many there are.
 */
const LEFT_OUT = {
  "not active": (t: Translate, count: number, jobs: string) => t.plural(count, { one: "{count} not active: {jobs}", other: "{count} not active: {jobs}" }, { jobs }),
  "not a repeating job": (t: Translate, count: number, jobs: string) => t.plural(count, { one: "{count} not a repeating job: {jobs}", other: "{count} not a repeating job: {jobs}" }, { jobs }),
  "already paused (resume_on alone changes when they resume)": (t: Translate, count: number, jobs: string) =>
    t.plural(count, { one: "{count} already paused (resume_on alone changes when they resume): {jobs}", other: "{count} already paused (resume_on alone changes when they resume): {jobs}" }, { jobs }),
  "not paused": (t: Translate, count: number, jobs: string) => t.plural(count, { one: "{count} not paused: {jobs}", other: "{count} not paused: {jobs}" }, { jobs }),
  "a snow customer (Snow doesn't check a paused job; update_job pauses one if the person wants that anyway)": (t: Translate, count: number, jobs: string) =>
    t.plural(count, {
      one: "{count} a snow customer (Snow doesn't check a paused job; update_job pauses one if the person wants that anyway): {jobs}",
      other: "{count} a snow customer (Snow doesn't check a paused job; update_job pauses one if the person wants that anyway): {jobs}",
    }, { jobs }),
  "not on one day every week or every other week": (t: Translate, count: number, jobs: string) =>
    t.plural(count, { one: "{count} not on one day every week or every other week: {jobs}", other: "{count} not on one day every week or every other week: {jobs}" }, { jobs }),
  "set to end after a number of visits, which a new day would count again": (t: Translate, count: number, jobs: string) =>
    t.plural(count, {
      one: "{count} set to end after a number of visits, which a new day would count again: {jobs}",
      other: "{count} set to end after a number of visits, which a new day would count again: {jobs}",
    }, { jobs }),
  "that way already": (t: Translate, count: number, jobs: string) => t.plural(count, { one: "{count} that way already: {jobs}", other: "{count} that way already: {jobs}" }, { jobs }),
  "not found (or you can't see them)": (t: Translate, count: number, jobs: string) => t.plural(count, { one: "{count} not found (or you can't see them): {jobs}", other: "{count} not found (or you can't see them): {jobs}" }, { jobs }),
};
type WhyNot = keyof typeof LEFT_OUT;

/** A job left as it is, or with `missing`, how many of the ids given weren't found. */
interface LeftJob {
  job: string;
  why: string;
  missing?: number;
}

/** Why a job can't take the change, or has it already; null when it can. */
function whyNot(job: PickedJob, a: ManyInput, snow: ReadonlySet<string>): WhyNot | null {
  if (job.status !== "active") return "not active";
  if (job.kind !== "recurring" && [a.paused, a.resume_on, a.start_time, a.season_months, a.weekday].some((v) => v !== undefined)) return "not a repeating job";
  if (a.weekday) {
    const repeat = repeatOf(job);
    if (!repeat.oneDay) return "not on one day every week or every other week";
    if (repeat.counted) return "set to end after a number of visits, which a new day would count again";
  }
  if (a.paused && job.paused_at) return "already paused (resume_on alone changes when they resume)";
  if (!a.paused && (a.paused === false || a.resume_on !== undefined) && !job.paused_at) return "not paused";
  if (a.paused && snow.has(job.id)) return "a snow customer (Snow doesn't check a paused job; update_job pauses one if the person wants that anyway)";
  const months = (list: readonly number[] | null | undefined) => [...(list ?? [])].sort((x, y) => x - y).join();
  const same =
    a.paused === undefined &&
    (a.weekday === undefined || repeatOf(job).days[0] === inRule(a.weekday)) &&
    (a.resume_on === undefined || a.resume_on === job.resume_on) &&
    (a.crew_id === undefined || a.crew_id === job.default_crew_id) &&
    (a.start_time === undefined || a.start_time === (job.visit_start_time?.slice(0, 5) ?? null)) &&
    (a.season_months === undefined || months(a.season_months) === months(job.active_months));
  return same ? "that way already" : null;
}

/** Jobs left as they are, together under each reason. */
const byReason = (left: readonly LeftJob[]) =>
  [...new Set(left.map((l) => l.why))].map((why) => ({ why, jobs: left.filter((l) => l.why === why).map((l) => l.job) }));

/** What a change would do: the jobs it changes and the ones it leaves, each with why. Nothing is written. */
async function planned(ctx: ToolContext, a: ManyInput) {
  // As the Jobs page offers it: whoever sells.
  requireRole(ctx, SALES, "sales");
  if ([a.paused, a.resume_on, a.crew_id, a.start_time, a.season_months, a.weekday].every((v) => v === undefined)) throw new Error("Say what to change: paused, resume_on, crew_id, start_time, season_months or weekday.");
  if (a.weekday && (a.paused !== undefined || a.resume_on !== undefined)) throw new Error("A new weekday and a pause go one after the other: do one, then the other.");
  if (a.paused === false && a.resume_on) throw new Error("Resuming them starts them today. To have paused jobs start on a day, give resume_on by itself.");
  if (a.resume_on && a.resume_on <= localDate(new Date(), ctx.timezone)) throw new Error("resume_on has to be after today.");
  if (a.upcoming_visits) {
    if (a.crew_id === undefined && a.start_time === undefined) throw new Error("upcoming_visits goes with a new crew or start time.");
  }
  if (a.upcoming_visits || a.weekday) {
    // The visits already made are the schedule's: said now, not after the jobs have changed.
    requireRole(ctx, DISPATCH, "schedule");
    requireArea(ctx, "schedule");
  }
  if (a.crew_id) {
    const crew = await one(ctx.db.from("crews").select("id, name, active").eq("id", a.crew_id).eq("company_id", ctx.companyId).maybeSingle(), "That crew");
    if (!crew.active) throw new Error(`${crew.name} is turned off. Turn it on first, or choose another crew.`);
  }
  const { jobs, missing } = await pickedJobs(ctx, a);
  const snow = new Set(a.paused ? (await byIds(jobs.map((j) => j.id), (some) => rows(ctx.db.from("snow_sites").select("job_id").in("job_id", some)))).map((s) => s.job_id) : []);
  const looked = jobs.map((job) => ({ job, why: whyNot(job, a, snow) }));
  const left: LeftJob[] = looked.flatMap(({ job, why }) => (why ? [{ job: nameOf(job), why }] : []));
  if (missing) left.push({ job: `${missing} by id`, why: "not found (or you can't see them)" satisfies WhyNot, missing });
  const changing = looked.flatMap(({ job, why }) => (why ? [] : [job]));
  if (!changing.length) throw new Error(left.length ? `Nothing to change. ${reasons(left)}` : "No active job matches that. list_jobs shows what there is.");
  return { changing, left };
}

/** The first few of these jobs, and how many more. */
const someOf = (jobs: readonly string[], t: Translate) => (jobs.length > 5 ? t("{names} and {count} more", { names: jobs.slice(0, 5).join(", "), count: jobs.length - 5 }) : jobs.join(", "));

/** "3 not paused: #4 Mowing (Lee), ...", for a card (in the language of whoever reads it) or an error: the first few names of each reason, and how many more. */
const reasons = (left: readonly LeftJob[], t: Translate = translator("en")) =>
  byReason(left.map((l) => (l.missing ? { ...l, job: t.plural(l.missing, { one: "{count} by id", other: "{count} by id" }) } : l)))
    .map(({ why, jobs }) => {
      const which = someOf(jobs, t);
      // What the database said about a job it wouldn't save has no line of its own here.
      return Object.hasOwn(LEFT_OUT, why) ? LEFT_OUT[why as WhyNot](t, jobs.length, which) : `${jobs.length} ${why}: ${which}`;
    })
    .join("\n");

/** How many visits the jobs' own schedules have still to come, which a pause takes off (one with work logged on it stays). */
async function visitsToCome(ctx: ToolContext, ids: readonly string[]): Promise<number> {
  const today = localDate(new Date(), ctx.timezone);
  const counts = await byIds(ids, async (some) => {
    const { count, error } = await ctx.db.from("visits").select("id", { count: "exact", head: true }).in("job_id", some).eq("status", "scheduled").not("recurrence_key", "is", null).gte("scheduled_on", today);
    if (error) throw new Error(friendly(error.message));
    return [count ?? 0];
  });
  return counts.reduce((sum, n) => sum + n, 0);
}

/** What another day of the week does besides moving visits. */
interface WeekdayFacts {
  /** The business is off that day. */
  off: boolean;
  /** Visits set for today that come off it. */
  today: number;
  /** Done already this week, and due again on the new day. */
  twice: PickedJob[];
  /** With a visit still to come this week, and none on the new day. */
  none: PickedJob[];
  /** With a week cancelled or taken off, whose visit comes back. */
  back: PickedJob[];
}

/**
 * What to know before these jobs go to another day of the week: a day the business is off, and what
 * the change does to the week they're in and to the weeks somebody had taken off, since the visits
 * ahead are taken off and made again by the new repeat.
 */
async function weekdayFacts(ctx: ToolContext, jobs: readonly PickedJob[], day: (typeof DAYS)[number]): Promise<WeekdayFacts> {
  const today = localDate(new Date(), ctx.timezone);
  const mondayOf = (date: string) => addDays(date, -((weekday(date) + 6) % 7));
  const monday = mondayOf(today);
  // A paused job has no visits to move: they're made on its new day when it resumes.
  const going = jobs.filter((job) => !job.paused_at);
  const ids = going.map((job) => job.id);
  const fields = "id, job_id, status, scheduled_on, recurrence_key";
  const [settings, week, cancelled, skipped] = await Promise.all([
    settingsAs(ctx.db, ctx.companyId),
    byIds(ids, (some) => all((f, u) => ctx.db.from("visits").select(fields).in("job_id", some).not("recurrence_key", "is", null).gte("scheduled_on", monday).lte("scheduled_on", addDays(monday, 6)).order("id").range(f, u))),
    byIds(ids, (some) => all((f, u) => ctx.db.from("visits").select(fields).in("job_id", some).eq("status", "cancelled").gte("recurrence_key", monday).order("id").range(f, u))),
    byIds(ids, (some) => all((f, u) => ctx.db.from("recurrence_skips").select("job_id, recurrence_key").in("job_id", some).gte("recurrence_key", monday).order("job_id").order("recurrence_key").range(f, u))),
  ]);
  /** The new day of the week this date is in, when the job is due that week and the day isn't gone. */
  const due = (job: PickedJob, date: string) => {
    const on = addDays(mondayOf(date), DAYS.indexOf(day));
    const repeat = { starts_on: job.starts_on ?? on, ends_on: job.ends_on, recurrence_rule: ruleOn(job.recurrence_rule!, inRule(day)), active_months: job.active_months };
    return on >= today && occurrenceDates(repeat, on, on).length > 0;
  };
  const gone = [...cancelled, ...skipped];
  const twice: PickedJob[] = [];
  const none: PickedJob[] = [];
  const back: PickedJob[] = [];
  for (const job of going) {
    const visits = week.filter((v) => v.job_id === job.id);
    const waiting = visits.some((v) => v.status === "scheduled" && v.scheduled_on! >= today);
    if (due(job, today) && visits.some((v) => ["en_route", "in_progress", "completed"].includes(v.status))) twice.push(job);
    if (waiting && !due(job, today)) none.push(job);
    if (gone.some((v) => v.job_id === job.id && due(job, v.recurrence_key!))) back.push(job);
  }
  return { off: !workdays(settings).includes((DAYS.indexOf(day) + 1) % 7), today: week.filter((v) => v.status === "scheduled" && v.scheduled_on === today).length, twice, none, back };
}

/** Those, in words. */
function weekdayWarnings({ off, today, ...jobs }: WeekdayFacts, day: (typeof DAYS)[number], t: Translate): string[] {
  const [twice, none, back] = [jobs.twice.map(nameOf), jobs.none.map(nameOf), jobs.back.map(nameOf)];
  return [
    ...(off ? [t("{day} is a day the business is off.", { day: t(day) })] : []),
    ...(today ? [t.plural(today, { one: "{count} visit set for today comes off today's schedule.", other: "{count} visits set for today come off today's schedule." })] : []),
    ...(twice.length ? [t.plural(twice.length, { one: "{count} job was already done this week and gets a second visit: {jobs}", other: "{count} jobs were already done this week and get a second visit: {jobs}" }, { jobs: someOf(twice, t) })] : []),
    ...(none.length ? [t.plural(none.length, { one: "{count} job has no visit left this week: {jobs}", other: "{count} jobs have no visit left this week: {jobs}" }, { jobs: someOf(none, t) })] : []),
    ...(back.length
      ? [t.plural(back.length, { one: "{count} job had a week cancelled or taken off, and that visit comes back on the new day: {jobs}", other: "{count} jobs had weeks cancelled or taken off, and those visits come back on the new day: {jobs}" }, { jobs: someOf(back, t) })]
      : []),
  ];
}

const WARNED = ["twice", "none", "back"] as const;
/** What a card warned of, checked again as it runs: each job by its place among the card's `ids`. */
const warnedOf = (f: WeekdayFacts, ids: readonly string[]) => JSON.stringify([Number(f.off), f.today, ...WARNED.map((k) => f[k].map((job) => ids.indexOf(job.id)))]);
/** Whether there's something the card didn't say: another job on a list, or more of today's visits. Less than it said is fine. */
function moreThanWarned(shown: string, f: WeekdayFacts, ids: readonly string[]): boolean {
  const [off, today, ...lists] = JSON.parse(shown) as [number, number, ...number[][]];
  return Number(f.off) > off || f.today > today || WARNED.some((k, i) => f[k].some((job) => !lists[i]!.includes(ids.indexOf(job.id))));
}

/** Saves the change on the jobs, 100 a write; a group that's refused is tried a job at a time, so one job's problem is its own (as lib/bulk.ts inChunks in the web app). */
async function saveJobs(ctx: ToolContext, a: ManyInput, jobs: readonly PickedJob[]) {
  const patch = workPatch(a);
  const write = async (ids: string[], rule: string | null) => {
    let q = ctx.db.from("jobs").update(a.weekday ? { ...patch, recurrence_rule: ruleOn(rule!, inRule(a.weekday)) } : patch).in("id", ids).eq("company_id", ctx.companyId).eq("status", "active");
    if (a.weekday) q = q.eq("recurrence_rule", rule!);
    // Still as it was looked at: one paused or resumed since is left alone.
    if (a.paused) q = q.is("paused_at", null);
    else if (a.paused === false || a.resume_on !== undefined) q = q.not("paused_at", "is", null);
    return (await rows(q.select("id"))).map((j) => j.id);
  };
  const saved = new Set<string>();
  const refused = new Map<string, string>();
  // A new day keeps the rest of each job's repeat, so the jobs that repeat the same way are written together.
  const rules = a.weekday ? [...new Set(jobs.map((j) => j.recurrence_rule))] : [null];
  for (const rule of rules) {
    await byIds(jobs.filter((j) => !a.weekday || j.recurrence_rule === rule).map((j) => j.id), async (some) => {
      try {
        for (const id of await write(some, rule)) saved.add(id);
      } catch {
        for (const id of some) {
          try {
            for (const one of await write([id], rule)) saved.add(one);
          } catch (error) {
            refused.set(id, error instanceof Error ? error.message : "it didn't work");
          }
        }
      }
      return [];
    });
  }
  return { saved: jobs.filter((j) => saved.has(j.id)), failed: jobs.flatMap((j) => (saved.has(j.id) ? [] : [{ job: nameOf(j), why: refused.get(j.id) ?? "changed by someone just now (or you can't change it)" }])) };
}

/** Puts the changed jobs' visits right on the schedule. A job whose visits couldn't be is in `failed`. */
async function remakeVisits(ctx: ToolContext, jobs: readonly PickedJob[], upcoming: boolean) {
  const { generateVisits } = await visitService();
  const totals = { visits_created: 0, visits_removed: 0, visits_changed: 0 };
  const failed: Array<{ job: PickedJob; why: string }> = [];
  for (let i = 0; i < jobs.length; i += VISIT_CALLS) {
    await Promise.all(
      jobs.slice(i, i + VISIT_CALLS).map(async (job) => {
        try {
          const made = await generateVisits(scopeOf(ctx), ctx.env, job.id, upcoming);
          totals.visits_created += made.created;
          totals.visits_removed += made.removed;
          totals.visits_changed += made.updated;
        } catch (error) {
          failed.push({ job, why: error instanceof Error ? error.message : "it didn't work" });
        }
      }),
    );
  }
  return { totals, failed };
}

/**
 * A job given a new day whose visits couldn't follow goes back to how it was: the nightly run only
 * adds visits, so left alone it would have them on both days. Says how that went.
 */
async function backAsItWas(ctx: ToolContext, a: ManyInput, job: PickedJob): Promise<string> {
  const was = {
    recurrence_rule: job.recurrence_rule,
    ...(a.crew_id !== undefined && { default_crew_id: job.default_crew_id }),
    ...(a.start_time !== undefined && { visit_start_time: job.visit_start_time }),
    ...(a.season_months !== undefined && { active_months: job.active_months }),
  };
  const back = await rows(ctx.db.from("jobs").update(was).eq("id", job.id).eq("company_id", ctx.companyId).eq("recurrence_rule", ruleOn(job.recurrence_rule!, inRule(a.weekday!))).select("id")).catch(() => []);
  if (!back.length) return "its visits couldn't be put on the new day, and the job couldn't be put back as it was: open it in Crewtavo and save its repeat again";
  // The visits taken off already come back now, or with the nightly run.
  await visitService().then(({ generateVisits }) => generateVisits(scopeOf(ctx), ctx.env, job.id)).catch(() => undefined);
  return "its visits couldn't be put on the new day, so the job was left as it was";
}

/** The moments a period of days starts and ends, in the company's time zone. */
const between = (ctx: ToolContext, from: string, to: string) => ({ start: zonedTimeToUtc(from, "00:00", ctx.timezone).toISOString(), end: zonedTimeToUtc(addDays(to, 1), "00:00", ctx.timezone).toISOString() });

/** The records a client's or a job's photos are filed on. Not Tavo's own files, or a chat's. */
const PHOTO_OWNERS = ["job", "visit", "quote", "request", "property", "client"];
/** The most record_photos gives: a record's newest. */
const RECORD_PHOTOS = 500;
const CANT_SHARE: Record<string, string> = { format: "Only JPEG and PNG photos can be posted.", no_client: "It isn't on a job, a visit or a client.", client_opt_out: "This client asked that their photos not be shared." };

interface Photo {
  id: string;
  file_name: string;
  caption: string | null;
  created_at: string;
  created_by: string | null;
  shareable: boolean;
  owner_type: string;
  owner_id: string;
  cant_share?: string | null;
}
const PHOTO_FIELDS = "id, file_name, caption, created_at, created_by, shareable, owner_type, owner_id";

/** One page of the photos asked for, newest first, with how many there are. */
async function photosOf(ctx: ToolContext, a: { job_id?: string; visit_id?: string; client_id?: string; limit: number; offset: number }, days: { start: string; end: string } | null): Promise<{ photos: Photo[]; total: number; most: boolean }> {
  if (a.visit_id || (!a.job_id && !a.client_id)) {
    let q = ctx.db.from("attachments").select(PHOTO_FIELDS, { count: "exact" }).eq("company_id", ctx.companyId).like("content_type", "image/%");
    q = a.visit_id ? q.eq("owner_type", "visit").eq("owner_id", a.visit_id) : q.in("owner_type", PHOTO_OWNERS);
    if (days) q = q.gte("created_at", days.start).lt("created_at", days.end);
    const { data, error, count } = await q.order("created_at", { ascending: false }).order("id").range(a.offset, a.offset + a.limit - 1);
    if (error) throw new Error(friendly(error.message));
    return { photos: data ?? [], total: count ?? data?.length ?? 0, most: false };
  }
  // A job's photos are its own, its visits' and its quote's; a client's, everything filed under them: as the Photos card on each has them.
  const listed = await rows(ctx.db.rpc("record_photos", { p_company: ctx.companyId, ...(a.job_id ? { p_job: a.job_id } : { p_client: a.client_id }) }));
  const found = days ? listed.filter((p) => Date.parse(p.created_at) >= Date.parse(days.start) && Date.parse(p.created_at) < Date.parse(days.end)) : listed;
  const page = found.slice(a.offset, a.offset + a.limit);
  const whole = new Map((await byIds(page.map((p) => p.id), (some) => rows(ctx.db.from("attachments").select(PHOTO_FIELDS).in("id", some)))).map((p) => [p.id, p]));
  return { photos: page.flatMap((p) => (whole.has(p.id) ? [{ ...whole.get(p.id)!, cant_share: p.can_share ? null : p.cant_share }] : [])), total: found.length, most: listed.length >= RECORD_PHOTOS };
}

/** The work finished in a period with no photo: one-off jobs with none anywhere on them, and repeating jobs' visits with none. */
async function withoutPhotos(ctx: ToolContext, from: string, to: string, page: { limit: number; offset: number }) {
  const { start, end } = between(ctx, from, to);
  const visits = await all((f, t) =>
    ctx.db
      .from("visits")
      .select("id, job_id, completed_at, job:jobs!inner(id, number, title, kind, status, client:clients(display_name))")
      .eq("company_id", ctx.companyId)
      .eq("kind", "job")
      .eq("status", "completed")
      .gte("completed_at", start)
      .lt("completed_at", end)
      .order("id")
      .range(f, t),
  );
  // A one-off job with days still to go isn't finished.
  const done = visits.filter((v) => v.job && (v.job.kind === "recurring" || v.job.status !== "active"));
  const oneOff = [...new Set(done.filter((v) => v.job.kind !== "recurring").map((v) => v.job.id))];
  const theirVisits = await byIds(oneOff, (some) => all((f, t) => ctx.db.from("visits").select("id, job_id").in("job_id", some).order("id").range(f, t)));
  const photoOn = (type: string, ids: string[]) =>
    byIds(ids, (some) => all((f, t) => ctx.db.from("attachments").select("id, owner_id").eq("owner_type", type).in("owner_id", some).like("content_type", "image/%").order("id").range(f, t))).then((found) => new Set(found.map((p) => p.owner_id)));
  const [onVisits, onJobs] = await Promise.all([photoOn("visit", [...new Set([...done, ...theirVisits].map((v) => v.id))]), photoOn("job", oneOff)]);
  const pictured = new Set([...onJobs, ...theirVisits.filter((v) => onVisits.has(v.id)).map((v) => v.job_id)]);
  const jobs = new Map<string, { job_id: string; number: number | null; title: string; client: string | null; finished: string[] }>();
  for (const v of done) {
    if (v.job.kind === "recurring" ? onVisits.has(v.id) : pictured.has(v.job.id)) continue;
    const entry = jobs.get(v.job.id) ?? { job_id: v.job.id, number: v.job.number, title: v.job.title, client: v.job.client?.display_name ?? null, finished: [] };
    entry.finished = [...new Set([...entry.finished, localDate(new Date(v.completed_at!), ctx.timezone)])].sort();
    jobs.set(v.job.id, entry);
  }
  const listed = [...jobs.values()].sort((x, y) => y.finished.at(-1)!.localeCompare(x.finished.at(-1)!) || Number(x.number) - Number(y.number));
  const next = page.offset + page.limit;
  return { from, to, jobs_finished: new Set(done.map((v) => v.job.id)).size, total: listed.length, without_photos: listed.slice(page.offset, next), next_offset: next < listed.length ? next : null };
}

export const manyJobTools = {
  update_jobs: tool({
    description:
      "Change many jobs in one go: pause them (until a day) or resume them, or give them another usual crew, visit time, season or day of the week. Pick up to 200 by job_ids (list_jobs finds a town's or a street's), or active jobs by crew, service, client tag, weekday or repeating_only. Pausing takes their upcoming visits off the schedule (ones with work logged stay) and makes no visits, monthly invoices or plan charges until they resume; resuming puts visits back from today. Snow customers are left out of a pause. A new crew or time is for new visits; the ones on the schedule change only with upcoming_visits (a one-off job's with move_visits). A new weekday takes the visits ahead off and makes them again on that day, so what was changed by hand on one (its day, crew, people, notes) is lost; ones with work logged stay. move_visits moves just one week's. A job that can't take all of the change is left as it was. Clients aren't messaged; the crews are told in the app. The answer says which changed, which didn't and why.",
    input: manyInput,
    area: "jobs",
    beta: true,
    // The card holds the change to the jobs it names: a job that comes to match the filters before the OK isn't in it.
    pin: async (ctx, a) => {
      const { changing, left } = await planned(ctx, a);
      const ids = changing.map((j) => j.id);
      const t = translator(ctx.locale);
      const facts = a.weekday ? await weekdayFacts(ctx, changing, a.weekday) : null;
      const warnings = facts ? weekdayWarnings(facts, a.weekday!, t) : [];
      return {
        job_ids: ids,
        from_crew_id: undefined,
        with_service_id: undefined,
        client_tag: undefined,
        repeating_only: undefined,
        jobs_changing: ids.length,
        from_weekday: undefined,
        visits_coming_off: a.paused ? await visitsToCome(ctx, ids) : undefined,
        ...(a.weekday && {
          visits_moving: await visitsToCome(ctx, ids),
          clients_told: t("Nobody: Crewtavo doesn't write to clients about a job's new day"),
          warnings: warnings.length ? warnings : undefined,
          as_shown: [{ version: warnedOf(facts!, ids) }],
        }),
        left_out: left.length ? reasons(left, t) : undefined,
      };
    },
    run: async (ctx, a) => {
      const { changing, left } = await planned(ctx, a);
      const facts = a.weekday ? await weekdayFacts(ctx, changing, a.weekday) : null;
      const warnings = facts ? weekdayWarnings(facts, a.weekday!, translator("en")) : [];
      if (facts && a.as_shown?.[0] && a.visits_moving !== undefined && (moreThanWarned(a.as_shown[0].version, facts, a.job_ids ?? []) || (await visitsToCome(ctx, changing.map((j) => j.id))) > a.visits_moving)) {
        throw new Error("These jobs' visits have changed since the person said OK. Nothing was changed. Ask again so they see it as it is now.");
      }
      const { saved, failed } = await saveJobs(ctx, a, changing);
      if (!saved.length) throw new Error(`Nothing was changed. ${reasons([...left, ...failed])}`);
      // Pausing, resuming and a new season change which days there are visits; a new crew or time, only the visits asked for.
      const remakes = a.paused !== undefined || a.season_months !== undefined || a.upcoming_visits || a.weekday;
      const repeating = saved.filter((j) => j.kind === "recurring");
      const maySchedule = areaAllows(ctx, "schedule") && roleAllows(ctx, DISPATCH, "schedule");
      const made = remakes && maySchedule ? await remakeVisits(ctx, repeating, Boolean(a.upcoming_visits)) : null;
      const stuck = a.weekday ? made?.failed ?? [] : [];
      for (const { job } of stuck) failed.push({ job: nameOf(job), why: await backAsItWas(ctx, a, job) });
      const done = saved.filter((job) => !stuck.some((s) => s.job.id === job.id));
      const notChanged = byReason([...left, ...failed]);
      if (!done.length) throw new Error(`Nothing was changed. ${reasons([...left, ...failed])}`);
      return {
        changed: done.length,
        jobs: done.map(nameOf),
        ...(notChanged.length > 0 && { not_changed: notChanged }),
        ...made?.totals,
        ...(!a.weekday && made?.failed.length && { visits_not_updated: byReason(made.failed.map((f) => ({ job: nameOf(f.job), why: f.why }))) }),
        ...(warnings.length > 0 && { warnings }),
        ...(remakes && !maySchedule && { note: "Changing visits already on the schedule takes the Schedule area, so those stay as they were. New ones follow this overnight, and a paused job's come off then." }),
        ...(a.crew_id !== undefined && saved.some((j) => j.kind !== "recurring") && { one_off_jobs: "Their visits already on the schedule keep the crew they had. move_visits changes those." }),
        // The database only tells the office which jobs those are, so they couldn't be left out.
        ...(a.paused && !["owner", "admin", "office"].includes(ctx.role) && { snow: "Your role doesn't see which jobs are snow customers. If any of these is one, Snow won't check it while it's paused." }),
      };
    },
  }),
  list_photos: tool({
    description:
      "The photos on file for a job, a visit, a client, or added from one day to another, newest first: caption, when it was added and who by, its job and visit, before or after where a showcase says, and whether it's marked OK to share. none_only lists instead the work finished in the period with no photo (a repeating job by its visits). It can't see or show the pictures: they're on the job's or the visit's page, where they're also marked OK to share.",
    input: z.object({
      job_id: z.uuid().optional(),
      visit_id: z.uuid().optional(),
      client_id: z.uuid().optional(),
      from: date.optional(),
      to: date.optional().describe("Default today."),
      none_only: z.boolean().default(false),
      limit: z.number().int().min(1).max(100).default(50),
      offset: z.number().int().min(0).default(0),
      ...companyArg,
    }),
    beta: true,
    run: async (ctx, a) => {
      if ([a.job_id, a.visit_id, a.client_id].filter(Boolean).length > 1) throw new Error("Give a job, a visit or a client, not more than one.");
      if (a.to && !a.from) throw new Error("Give the first day too (from).");
      const to = a.to ?? localDate(new Date(), ctx.timezone);
      if (a.from && a.from > to) throw new Error("The first day is after the last.");
      if (a.none_only) {
        if (!a.from) throw new Error("Say from which day to look for finished work with no photos.");
        if (a.job_id || a.visit_id || a.client_id) throw new Error("none_only looks at all the work finished in a period. For one record, list its photos.");
        if (to > addDays(a.from, 92)) throw new Error("Look at most three months at a time.");
        return withoutPhotos(ctx, a.from, to, a);
      }
      if (!a.job_id && !a.visit_id && !a.client_id && !a.from) throw new Error("Say whose photos: a job, a visit or a client, or from which day.");
      // Not found is said, so a wrong id doesn't read as a record with no photos.
      if (a.job_id) await one(ctx.db.from("jobs").select("id").eq("id", a.job_id).eq("company_id", ctx.companyId).maybeSingle(), "That job");
      if (a.visit_id) await one(ctx.db.from("visits").select("id").eq("id", a.visit_id).eq("company_id", ctx.companyId).maybeSingle(), "That visit");
      if (a.client_id) await one(ctx.db.from("clients").select("id").eq("id", a.client_id).eq("company_id", ctx.companyId).maybeSingle(), "That client");
      const { photos, total, most } = await photosOf(ctx, a, a.from ? between(ctx, a.from, to) : null);
      const on = (type: string) => [...new Set(photos.filter((p) => p.owner_type === type).map((p) => p.owner_id))];
      const [visits, jobs, people, shown] = await Promise.all([
        byIds(on("visit"), (some) => rows(ctx.db.from("visits").select("id, scheduled_on, job:jobs(id, number, title)").in("id", some))),
        byIds(on("job"), (some) => rows(ctx.db.from("jobs").select("id, number, title").in("id", some))),
        peopleNames(ctx, photos.map((p) => p.created_by)),
        // Which is the before and which the after is only written down on a showcase, for those who see Marketing.
        byIds(photos.map((p) => p.id), (some) => rows(ctx.db.from("showcase_photos").select("attachment_id, role").in("attachment_id", some).in("role", ["before", "after"]))),
      ]);
      const visitOf = new Map(visits.map((v) => [v.id, v]));
      const jobOf = new Map(jobs.map((j) => [j.id, j]));
      const roleOf = new Map(shown.map((s) => [s.attachment_id, s.role]));
      const next = a.offset + photos.length;
      return {
        total,
        photos: photos.map((p) => {
          const visit = p.owner_type === "visit" ? visitOf.get(p.owner_id) : undefined;
          const job = visit?.job ?? (p.owner_type === "job" ? jobOf.get(p.owner_id) : undefined);
          return {
            id: p.id,
            // What a file is called is only given for the team's own: a client names theirs.
            name: p.caption ?? (p.created_by ? p.file_name : null),
            added: localDate(new Date(p.created_at), ctx.timezone),
            added_by: p.created_by ? (people.get(p.created_by) ?? "Former team member") : null,
            on: p.owner_type,
            ...(job && { job: { id: job.id, number: job.number, title: job.title } }),
            ...(visit && { visit_id: visit.id, visit_date: visit.scheduled_on }),
            ...(roleOf.has(p.id) && { before_or_after: roleOf.get(p.id) }),
            ok_to_share: p.shareable,
            ...(p.cant_share && { cant_share: CANT_SHARE[p.cant_share] ?? "It can't be shared." }),
          };
        }),
        next_offset: photos.length > 0 && next < total ? next : null,
        ...(most && { note: `Only the newest ${RECORD_PHOTOS} photos on this record are looked at.` }),
      };
    },
  }),
} satisfies Record<string, AnyTool>;
