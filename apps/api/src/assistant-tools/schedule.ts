/**
 * The schedule: what's on when, and scheduling, moving and changing visits, a rain day, a crew's
 * route, open time, and on-demand visits for many jobs. All through services/schedule.ts, as the
 * schedule screen does, with times in the company's own time zone.
 */
import { addDays, crewPeople, daysOff, localDate, localTime, onVisit, peopleAfterCrewChange, zonedTimeToUtc } from "@crewtavo/core";
import { translator } from "@crewtavo/core/i18n";
import { createHash } from "node:crypto";
import { z } from "zod";
import { settingsAs } from "../lib/companySettings";
import { HttpError } from "../lib/http";
import { bulkVisits, clientNameOf, clientOf, createVisits, findTime, lookAtVisits, placeOf, scheduleRange, shiftDay, updateVisit, visitWarnings, workDates, type LookedVisit, type PlannedVisit } from "../services/schedule";
import { answerVisitChange, pendingVisitChanges } from "../services/visitChanges";
import { changed, companyArg, one, rows, scopeOf, tool, type ToolContext } from "./tool";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.");
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use 24-hour HH:MM.");

/** Past this many days or visits, get_schedule gives each visit's basics, this many of them at a time: what's asked for has to fit in one answer (assistantChat.ts MOST_RESULT_CHARS). */
const DAYS_IN_FULL = 3;
const VISITS_IN_FULL = 50;
const BASICS_A_PAGE = 150;
/** Not finished: a visit in one of these on a day gone by was missed, or never marked done. */
const OPEN = ["scheduled", "en_route", "in_progress"];

interface ScheduleLook {
  from: string;
  to: string;
  crew_id?: string;
  user_id?: string;
  client_id?: string;
  job_id?: string;
  status?: string;
  offset?: number;
}

/** Why a crew couldn't do a visit, as their phone offers it (the web app's visitMiss.ts). */
const MISSED_FOR: Record<string, string> = {
  no_access: "locked gate or no access", animal: "a dog or other animal", nobody_there: "nobody there", client_said_no: "the client said not today",
  weather: "bad weather", equipment: "an equipment problem",
};

/** The visits a crew has reported as ones they couldn't do that nobody has seen to yet, with why: such a visit is back to scheduled, so its status doesn't say. */
async function couldntDo(ctx: ToolContext): Promise<(id: string) => { couldnt_do?: string }> {
  const found = await rows(ctx.db.from("visit_misses").select("visit_id, reason, note, reported_at").eq("company_id", ctx.companyId).is("handled_at", null).order("reported_at", { ascending: false }).limit(1000));
  const why = new Map(found.map((m) => [m.visit_id, `${[MISSED_FOR[m.reason], m.note].filter(Boolean).join(": ")} (reported ${localDate(new Date(m.reported_at), ctx.timezone)} ${localTime(new Date(m.reported_at), ctx.timezone)})`]));
  return (id) => (why.has(id) ? { couldnt_do: why.get(id)! } : {});
}

/** Many visits, or some picked by client, job or status: when, what, who and where of each, with each day's count, and the rest left out. */
async function scheduleBasics(ctx: ToolContext, a: ScheduleLook) {
  const scope = scopeOf(ctx);
  if (a.to < a.from || addDays(a.from, 62) < a.to) throw new Error("Ask for at most two months at a time.");
  const waiting = a.status === "unscheduled";
  const offset = a.offset ?? 0;
  // The waiting list's own count, where nothing but a crew narrows the look.
  const queued = () => {
    const q = ctx.db.from("visits").select("id", { count: "exact" }).eq("company_id", ctx.companyId).eq("status", "unscheduled");
    return (a.crew_id ? q.eq("crew_id", a.crew_id) : q).limit(1);
  };
  const [found, missed, crewRows, members, queue] = await Promise.all([
    lookAtVisits(scope, (query) => {
      let q = waiting ? query.eq("status", "unscheduled") : query.gte("scheduled_on", a.from).lte("scheduled_on", a.to);
      if (a.status === "missed") q = q.in("status", OPEN);
      else if (a.status) q = q.eq("status", a.status as "scheduled");
      if (a.crew_id) q = q.eq("crew_id", a.crew_id);
      return a.job_id ? q.eq("job_id", a.job_id) : q;
    }),
    couldntDo(ctx),
    rows(ctx.db.from("crews").select("id, name").eq("company_id", ctx.companyId)),
    rows(ctx.db.from("crew_members").select("crew_id, user_id").eq("company_id", ctx.companyId).order("crew_id").order("user_id").limit(1000)),
    a.status || a.client_id || a.job_id || a.user_id ? null : queued(),
  ]);
  const crews = crewPeople(members);
  const visits = found.filter((v) => (!a.user_id || onVisit(v, a.user_id, crews)) && (!a.client_id || clientOf(v) === a.client_id));
  const page = visits.slice(offset, offset + BASICS_A_PAGE);
  const next = offset + page.length;
  const inCrews = [...new Set(page.map((v) => v.crew_id))].filter((id): id is string => Boolean(id));
  const people = [...new Set([...page.flatMap((v) => v.assignees.map((x) => x.user_id)), ...inCrews.flatMap((id) => crews.get(id) ?? [])])];
  const names = new Map((people.length ? await rows(ctx.db.from("profiles").select("user_id, full_name").in("user_id", people)) : []).map((p) => [p.user_id, p.full_name]));
  const nameOf = (id: string) => names.get(id) ?? "Former team member";
  const crewName = (id: string | null) => (id ? crewRows.find((c) => c.id === id)?.name ?? "Former crew" : "No crew");
  const at = (iso: string) => localTime(new Date(iso), ctx.timezone);
  const byDay = new Map<string, Map<string, number>>();
  for (const v of offset || waiting ? [] : visits) {
    const day = byDay.get(v.scheduled_on!) ?? new Map<string, number>();
    byDay.set(v.scheduled_on!, day.set(crewName(v.crew_id), (day.get(crewName(v.crew_id)) ?? 0) + 1));
  }
  return {
    timezone: ctx.timezone,
    ...(!waiting && { from: a.from, to: a.to }),
    note: "Each visit's basics only. Its notes, equipment and map spot, other calendars' events and the list of visits waiting for a date come with a look at a day or two alone (one crew's, when it's a full one).",
    total: visits.length,
    next_offset: next < visits.length ? next : null,
    ...(queue && { unscheduled_total: queue.count ?? 0 }),
    // As words, a day a line: a list of objects here would be taken for the visits by a spreadsheet of this look (files.ts rowsIn).
    ...(byDay.size && { days: Object.fromEntries([...byDay].map(([day, count]) => [day, [...count].map(([crew, n]) => `${crew}: ${n}`).join(", ")])) }),
    ...(inCrews.length && { crew_people: Object.fromEntries(inCrews.map((id) => [crewName(id), (crews.get(id) ?? []).map(nameOf).join(", ")])) }),
    visits: page.map((v) => ({
      visit_id: v.id,
      date: v.scheduled_on,
      time: v.starts_at ? `${at(v.starts_at)}${v.ends_at ? `-${at(v.ends_at)}` : ""}` : "anytime",
      title: v.title,
      client: clientNameOf(v),
      address: placeOf(v) ?? v.address,
      crew: crewName(v.crew_id),
      // Only when they're picked by name: with nobody listed, it's the crew's people (crew_people).
      ...(v.assignees.length && { people: v.assignees.map((x) => nameOf(x.user_id)).join(", ") }),
      status: v.status,
      ...(v.hold_reason && { hold: v.hold_reason }),
      ...missed(v.id),
    })),
  };
}

/** What a visit's card warns of before it's OKed, in the language of whoever reads it (visitWarnings). Changing nothing, it never stops the card. */
const warned = async (planned: Promise<string[]>): Promise<{ warnings?: string[] }> => {
  const warnings = await planned.catch(() => []);
  return warnings.length ? { warnings } : {};
};

/** Where a new visit is and how long its job's usually take: what its job, or the request it's for, says. */
async function newVisitFrom(ctx: ToolContext, a: { job_id?: string; request_id?: string; property_id?: string }) {
  const job = a.job_id ? await one(ctx.db.from("jobs").select("property_id, visit_duration_min").eq("id", a.job_id).eq("company_id", ctx.companyId).maybeSingle(), "That job") : null;
  // An estimate visit is at the request's property, as when it's booked from the request's page.
  const request = a.request_id && !a.property_id && !job?.property_id
    ? await one(ctx.db.from("requests").select("property_id").eq("id", a.request_id).eq("company_id", ctx.companyId).maybeSingle(), "That request")
    : null;
  return { job, property_id: a.property_id ?? job?.property_id ?? request?.property_id ?? null };
}

interface NewVisit {
  title: string;
  date?: string;
  start_time?: string;
  duration_min: number;
  days: number;
  skip_weekends: boolean;
  status: string;
  crew_id?: string;
  job_id?: string;
  assignee_ids: string[];
  equipment_ids: string[];
}

/** What to watch out for with a new visit, on each of its days. `ids` are the visits made for it, once they are. */
async function newVisitWarnings(ctx: ToolContext, a: NewVisit, from: Awaited<ReturnType<typeof newVisitFrom>>, ids: readonly string[] = []): Promise<string[]> {
  if (!a.date || a.status === "unscheduled") return [];
  const dates = workDates(a.date, a.days, a.skip_weekends && a.days > 1 ? daysOff(await settingsAs(ctx.db, ctx.companyId)) : []);
  return visitWarnings(scopeOf(ctx), dates.map((day, i): PlannedVisit => {
    const start = a.start_time ? zonedTimeToUtc(day, a.start_time, ctx.timezone) : null;
    return {
      id: ids[i] ?? `new-${i}`, title: a.title, client: null, status: "scheduled", scheduled_on: day,
      starts_at: start?.toISOString() ?? null, ends_at: start ? new Date(start.getTime() + a.duration_min * 60_000).toISOString() : null,
      crew_id: a.crew_id ?? null, job_id: a.job_id ?? null, property_id: from.property_id, job: from.job,
      assignees: a.assignee_ids.map((user_id) => ({ user_id })), equipment: a.equipment_ids.map((equipment_id) => ({ equipment_id })),
    };
  }), [], ctx.locale);
}

interface VisitChange {
  visit_id: string;
  date?: string | null;
  start_time?: string | null;
  duration_min?: number;
  crew_id?: string | null;
  property_id?: string | null;
  assignee_ids?: string[];
  equipment_ids?: string[];
  status?: string;
}

/** The new times of a visit whose date, start or length changes; empty when none of them does. */
function newTimes(ctx: ToolContext, visit: Pick<LookedVisit, "scheduled_on" | "starts_at" | "ends_at">, a: VisitChange): { status?: string; scheduled_on?: string | null; starts_at?: string | null; ends_at?: string | null } {
  if (a.date === undefined && a.start_time === undefined && a.duration_min === undefined) return {};
  if (a.date === null) return { status: "unscheduled", scheduled_on: null, starts_at: null, ends_at: null };
  const day = a.date ?? visit.scheduled_on;
  if (!day) throw new Error("This visit has no date yet: give one.");
  const booked = visit.scheduled_on === null && { status: "scheduled" };
  const startTime = a.start_time === undefined ? (visit.starts_at ? localTime(new Date(visit.starts_at), ctx.timezone) : null) : a.start_time;
  if (!startTime) return { scheduled_on: day, starts_at: null, ends_at: null, ...booked };
  const length = a.duration_min ?? (visit.starts_at && visit.ends_at ? (Date.parse(visit.ends_at) - Date.parse(visit.starts_at)) / 60_000 : 60);
  const start = zonedTimeToUtc(day, startTime, ctx.timezone);
  return { starts_at: start.toISOString(), ends_at: new Date(start.getTime() + length * 60_000).toISOString(), ...booked };
}

/** What to watch out for with a visit whose time, crew, people, place or equipment changes. Nothing for one that's done, or coming off the schedule. */
async function changeWarnings(ctx: ToolContext, visit: LookedVisit, a: VisitChange): Promise<string[]> {
  if (!["date", "start_time", "duration_min", "crew_id", "property_id", "assignee_ids", "equipment_ids"].some((k) => a[k as keyof VisitChange] !== undefined)) return [];
  const times = newTimes(ctx, visit, a);
  const status = a.status ?? times.status ?? visit.status;
  const day = times.starts_at ? a.date ?? visit.scheduled_on : times.scheduled_on === undefined ? visit.scheduled_on : times.scheduled_on;
  if (!day || !OPEN.includes(status)) return [];
  const listed = visit.assignees.map((x) => x.user_id);
  const crew_id = a.crew_id === undefined ? visit.crew_id : a.crew_id;
  let people = a.assignee_ids ?? listed;
  // As the database does it when a crew changes and nobody's picked: the old crew's people off, the new one's on.
  if (!a.assignee_ids && listed.length && crew_id !== visit.crew_id) {
    const members = await rows(ctx.db.from("crew_members").select("crew_id, user_id").eq("company_id", ctx.companyId).limit(1000));
    people = peopleAfterCrewChange(listed, visit.crew_id, crew_id, crewPeople(members));
  }
  return visitWarnings(scopeOf(ctx), [{
    ...visit, ...times, client: clientNameOf(visit), scheduled_on: day, status, crew_id,
    property_id: a.property_id === undefined ? visit.property_id : a.property_id,
    assignees: people.map((user_id) => ({ user_id })), equipment: a.equipment_ids?.map((equipment_id) => ({ equipment_id })) ?? visit.equipment,
  }], [], ctx.locale);
}

/** A visit's notes with one more under them, as a tool adds it: what's there stays. */
export function withNote(there: string | null, added: string): string {
  const notes = [there?.trim(), added].filter(Boolean).join("\n");
  if (notes.length > 5000) throw new Error("That visit's notes are full. Put this in a note on the job or the client instead.");
  return notes;
}

const oneOrOther = (a: { notes?: string | null; add_to_notes?: string }) => {
  if (a.notes !== undefined && a.add_to_notes) throw new Error("Give add_to_notes (only what's added) or notes (the whole text), not both.");
};

/** The notes on a visit now, read only for a change to them. */
const notesOn = async (ctx: ToolContext, id: string): Promise<string | null> =>
  (await one(ctx.db.from("visits").select("notes").eq("id", id).eq("company_id", ctx.companyId).maybeSingle(), "That visit")).notes?.trim() || null;

/** The notes on a visit that new ones for it leave out: a gate code, say, that the person should see go. */
const notesLost = (there: string | null, notes: string | null | undefined): string | null => (notes !== undefined && there && !notes?.includes(there) ? there : null);
/** The notes a card was made from, so ones added while it waits aren't written over unseen. */
const notesVersion = (there: string | null) => createHash("sha256").update(there ?? "").digest("hex").slice(0, 24);

const visitToChange = async (ctx: ToolContext, id: string): Promise<LookedVisit> => {
  const [visit] = await lookAtVisits(scopeOf(ctx), (q) => q.eq("id", id));
  if (!visit) throw new Error("That visit not found (or you can't see it).");
  return visit;
};

export const scheduleTools = {
  get_schedule: tool({
    description:
      `What's on the schedule from one date to another (default just today; at most two months), in the company's time zone: visits with client, address, crew, people and status, plus the visits waiting for a date (unscheduled: the longest waiting first, up to 200 of unscheduled_total), the crews with who's on them (crew_members), and other calendars' events. The people on a visit are its assignees, or with none its crew's members. couldnt_do on a visit is why its crew reported they couldn't do it, not seen to yet. Filter by crew, or by person (user_id from list_team) for the visits they're on. Over ${DAYS_IN_FULL} days, or by client, job or status, each visit comes as its basics, a page at a time (offset by next_offset).`,
    input: z.object({
      from: date.optional(), to: date.optional(), crew_id: z.uuid().optional(), user_id: z.uuid().optional().describe("Only the visits this person is on."),
      client_id: z.uuid().optional(), job_id: z.uuid().optional(),
      status: z.enum(["unscheduled", "scheduled", "en_route", "in_progress", "completed", "cancelled", "missed"]).optional().describe("missed: from a day gone by and never finished."),
      offset: z.number().int().min(0).optional(),
      ...companyArg,
    }),
    run: async (ctx, a) => {
      const today = localDate(new Date(), ctx.timezone);
      // What was missed is behind them: the last two months, unless they say when, and never today or later.
      const missed = a.status === "missed";
      const from = a.from ?? (missed ? addDays(a.to ?? today, -62) : today);
      const to = missed && (!a.to || a.to >= today) ? addDays(today, -1) : a.to ?? from;
      if (missed && from > to) throw new Error("Nothing can be missed yet: give a day gone by.");
      if (a.client_id || a.job_id || a.status || a.offset || addDays(from, DAYS_IN_FULL - 1) < to) return scheduleBasics(ctx, { ...a, from, to });
      const [{ unscheduled_total: waiting, ...result }, missedFor] = await Promise.all([scheduleRange(scopeOf(ctx), from, to, a.crew_id, a.crew_id), couldntDo(ctx)]);
      if (result.visits.length > VISITS_IN_FULL) return scheduleBasics(ctx, { ...a, from, to });
      const local = (iso: string | null) => (iso ? localTime(new Date(iso), ctx.timezone) : null);
      // Who's on a visit is the people listed on it, or with nobody listed its crew's members, as on the schedule's People view.
      const crews = crewPeople(result.crew_members);
      const theirs = (visits: Array<Record<string, any>>) => (a.user_id ? visits.filter((v) => onVisit(v, a.user_id!, crews)) : visits);
      const looked = result.unscheduled.length;
      const unscheduled = theirs(result.unscheduled);
      return {
        timezone: ctx.timezone,
        // One person's can only be counted when all of them were looked at.
        ...(a.user_id ? waiting === looked && { unscheduled_total: unscheduled.length } : { unscheduled_total: waiting }),
        ...(waiting > looked && { unscheduled_note: `Only the ${looked} visits waiting longest are looked at here, of ${waiting}${a.user_id ? ", so this person may be on others" : ""}: say there are more. Ask for one crew to narrow it down.` }),
        ...result,
        visits: theirs(result.visits).map((v) => ({ ...v, start_time: local(v.starts_at), end_time: local(v.ends_at), ...missedFor(v.id) })),
        unscheduled,
      };
    },
  }),
  create_visit: tool({
    description:
      "Schedule a visit for a job (job_id), an estimate visit for a request (kind assessment, request_id; the request is then Assessment booked), a task or an event. It's at the job's or the request's property unless you give another (property_id, from get_client); a task or event somewhere else gets an address instead. Give a date, and a start_time and duration for a set time (any number of minutes, like 20 or 50; otherwise it's an anytime visit that day). time_fixed keeps the start time when the crew's route is organized (the customer expects it). days > 1 makes multi-day work, one visit per work day. People (list_team) and equipment can go on it. The client of a job visit or an assessment is told it's booked ten minutes later, if the business has that message on (Settings → Client notifications).",
    input: z.object({
      title: z.string().trim().min(1).max(200),
      kind: z.enum(["job", "assessment", "task", "event"]).default("job"),
      job_id: z.uuid().optional(),
      request_id: z.uuid().optional(),
      property_id: z.uuid().optional().describe("The client's property it's at. Default: the job's property, else the request's."),
      address: z.string().trim().max(300).optional().describe("Where it is when it isn't at a client's property (a task at the supply yard), as one line."),
      date: date.optional().describe("Leave out (with status unscheduled) to put it on the waiting list."),
      start_time: time.optional(),
      duration_min: z.number().int().min(1).max(1440).default(60).describe("Any whole number of minutes."),
      time_fixed: z.boolean().default(false).describe("Keep this start time when the route is organized."),
      days: z.number().int().min(1).max(30).default(1),
      skip_weekends: z.boolean().default(true).describe("Skip the days the business doesn't work (Saturday and Sunday until it picks its workdays)."),
      crew_id: z.uuid().optional(),
      assignee_ids: z.array(z.uuid()).max(20).default([]),
      equipment_ids: z.array(z.uuid()).max(30).default([]),
      status: z.enum(["unscheduled", "scheduled"]).default("scheduled"),
      notes: z.string().trim().max(5000).optional(),
      ...companyArg,
    }),
    area: "schedule",
    pin: (ctx, a) => warned(newVisitFrom(ctx, a).then((from) => newVisitWarnings(ctx, a, from))),
    run: async (ctx, a) => {
      const from = await newVisitFrom(ctx, a);
      const start = a.date && a.start_time ? zonedTimeToUtc(a.date, a.start_time, ctx.timezone) : null;
      const { request_still_new, ...made } = await createVisits(scopeOf(ctx), {
        title: a.title, kind: a.kind, job_id: a.job_id ?? null, request_id: a.request_id ?? null, property_id: from.property_id, address: a.address || null,
        crew_id: a.crew_id ?? null, status: a.date ? a.status : "unscheduled", notes: a.notes ?? null,
        scheduled_on: a.date ?? null, starts_at: start?.toISOString() ?? null, ends_at: start ? new Date(start.getTime() + a.duration_min * 60_000).toISOString() : null,
        time_fixed: Boolean(start) && a.time_fixed,
        days: a.days, skip_weekends: a.skip_weekends, assignee_ids: a.assignee_ids, equipment_ids: a.equipment_ids,
      });
      return {
        ...made,
        ...(request_still_new && { note: "The visit was made, but the request still says New: someone in the office can change that." }),
        ...(await warned(newVisitWarnings(ctx, a, from, made.ids))),
      };
    },
  }),
  update_visit: tool({
    description:
      "Move or change a visit: its date, start time (or anytime: start_time null), length (any number of minutes), whether its time is fixed, crew, people (the whole list), equipment, status, title, notes, or where it is: the client's property (property_id, from get_client), or for a task or event not at a client's, an address. Moving a visit to another day, crew or property takes it out of its organized route. Moving one day of multi-day work moves the days after it too (shift_series, default true). A deleted recurring visit stays deleted; to skip one, use delete_visit. A visit you mark completed on a job charged automatically (autopay) waits for the office to approve its charge. Giving a client's visit a date, moving it to another day or by an hour or more, cancelling it or taking it off the schedule tells the client ten minutes later, once, and setting it en_route tells them right away that the crew is on the way, if the business has those messages on (Settings → Client notifications).",
    input: z.object({
      visit_id: z.uuid(),
      date: date.nullable().optional().describe("null puts it back on the waiting list."),
      start_time: time.nullable().optional(),
      duration_min: z.number().int().min(1).max(1440).optional(),
      time_fixed: z.boolean().optional().describe("Keep this start time when the route is organized."),
      crew_id: z.uuid().nullable().optional(),
      assignee_ids: z.array(z.uuid()).max(20).optional(),
      equipment_ids: z.array(z.uuid()).max(30).optional(),
      status: z.enum(["unscheduled", "scheduled", "en_route", "in_progress", "completed", "cancelled"]).optional().describe("en_route can message the client that the crew is on the way: only when it is."),
      title: z.string().trim().min(1).max(200).optional(),
      add_to_notes: z.string().trim().min(1).max(5000).optional().describe("A note to add under the ones already there, which stay."),
      notes: z.string().trim().max(5000).nullable().optional().describe("Replaces every note on it: only to rewrite or clear them. To add one, add_to_notes. When the answer has notes_taken_off, tell them what went."),
      property_id: z.uuid().nullable().optional().describe("The client's property it's at. Its map location, route and weather come from it."),
      address: z.string().trim().max(300).nullable().optional().describe("Where it is when it isn't at a client's property, as one line. A property, when it has one, comes first."),
      shift_series: z.boolean().default(true),
      as_shown: z.array(z.object({ version: z.string() })).optional().describe("Leave out: Crewtavo fills it in."),
      ...companyArg,
    }),
    area: "schedule",
    pin: async (ctx, a) => {
      oneOrOther(a);
      const visit = await visitToChange(ctx, a.visit_id).catch(() => null);
      if (!visit) return {};
      const there = a.notes === undefined ? null : await notesOn(ctx, a.visit_id);
      const lost = notesLost(there, a.notes);
      const { warnings = [] } = await warned(changeWarnings(ctx, visit, a));
      const t = translator(ctx.locale);
      if (lost) warnings.unshift(t("This takes off the notes on the visit now: “{notes}”", { notes: lost }));
      return { ...(warnings.length && { warnings }), ...(a.notes !== undefined && { as_shown: [{ version: notesVersion(there) }] }) };
    },
    run: async (ctx, a) => {
      oneOrOther(a);
      const visit = await visitToChange(ctx, a.visit_id);
      const fields: Record<string, unknown> = { ...newTimes(ctx, visit, a) };
      for (const k of ["crew_id", "assignee_ids", "equipment_ids", "status", "title", "notes", "time_fixed", "property_id"] as const) if (a[k] !== undefined) fields[k] = a[k];
      const there = a.notes === undefined && !a.add_to_notes ? null : await notesOn(ctx, a.visit_id);
      const lost = notesLost(there, a.notes);
      if (lost && a.as_shown?.[0] && a.as_shown[0].version !== notesVersion(there)) throw new Error("Somebody has changed this visit's notes since the card was made, so nothing was saved. Look at them again (get_schedule) and make the change with what's there now.");
      if (a.add_to_notes) fields.notes = withNote(there, a.add_to_notes);
      if (a.address !== undefined) fields.address = a.address || null;
      // Only with a new date, the one change that moves the days after it: the crew, who may change just
      // a visit's status and notes, are refused anything sent beside them.
      const saved = await updateVisit(scopeOf(ctx), a.visit_id, { ...fields, ...(a.date && { shift_series: a.shift_series }) }).catch(async (error: unknown) => {
        // The people or the later days can be refused once the visit itself is saved: what its notes became is said with that.
        const now = fields.notes === undefined ? null : await notesOn(ctx, a.visit_id).catch(() => null);
        if (!(error instanceof Error) || fields.notes === undefined || now === there || now !== (fields.notes || null)) throw error;
        const words = `${error.message} ${lost ? `The notes were changed already, which took these off: “${lost}”` : "The visit's notes were saved, so don't add them again."}`;
        throw error instanceof HttpError ? new HttpError(error.status, words) : new Error(words);
      });
      return { ...saved, ...(lost && { notes_taken_off: lost }), ...(await warned(changeWarnings(ctx, visit, a))) };
    },
  }),
  delete_visit: tool({
    description: "Delete a visit, task or event. A recurring job's visit deleted this way stays deleted (that date is skipped). To move it instead, use update_visit. The client of a visit still to come is told it's cancelled, if the business has that message on.",
    input: z.object({ visit_id: z.uuid(), ...companyArg }),
    area: "schedule",
    destructive: true,
    run: async (ctx, a) => {
      await changed(ctx.db.from("visits").delete().eq("id", a.visit_id).eq("company_id", ctx.companyId).select("id"), "That visit");
      return { deleted: true };
    },
  }),
  rain_day: tool({
    description: "Move every open visit on one date to another, keeping their times, for the whole team or one crew. They leave their organized route, and weather holds are cleared. Any that couldn't move are in not_moved, with why: name them. Each client is told ten minutes later that their visit moved, if the business has that message on (Settings → Client notifications).",
    input: z.object({ from_date: date, to_date: date, crew_id: z.uuid().optional(), ...companyArg }),
    area: "schedule",
    run: (ctx, a) => shiftDay(scopeOf(ctx), a),
  }),
  find_time: tool({
    description: "Gaps of a given length between visits with a set time, in working hours over the next days (up to 14), for the whole team or one crew, around busy calendar events: the first start in each gap, up to 10. Anytime visits, driving and a crew's daily limit aren't counted, and with no crew_id every crew's visits block the time.",
    input: z.object({ date_from: date.optional(), days: z.number().int().min(1).max(14).default(7), duration_min: z.number().int().min(1).max(720), crew_id: z.uuid().optional(), ...companyArg }),
    run: async (ctx, a) => {
      const found = await findTime(scopeOf(ctx), { ...a, date_from: a.date_from ?? localDate(new Date(), ctx.timezone) });
      return { ...found, slots: found.slots.map((s) => ({ ...s, date: localDate(new Date(s.starts_at), ctx.timezone), start_time: localTime(new Date(s.starts_at), ctx.timezone) })) };
    },
  }),
  bulk_visits: tool({
    description:
      "On-demand work (storm cleanup, snow): one visit for each of these jobs on a date, with their usual crew or the one given. A job that already has a visit that day is left out and listed in skipped (create_visit adds a second one). Each client is told ten minutes later that it's booked, if the business has that message on (Settings → Client notifications). With the Snow app on, a storm is scheduled with schedule_storm instead, or from the Snow page if you don't have that tool, by each customer's trigger, pushes and people.",
    input: z.object({ job_ids: z.array(z.uuid()).min(1).max(500), date, crew_id: z.uuid().optional(), ...companyArg }),
    area: "schedule",
    run: async (ctx, a) => {
      const settings = await settingsAs(ctx.db, ctx.companyId);
      const snow = settings.snow_app?.enabled === true ? await rows(ctx.db.from("snow_sites").select("job_id").eq("company_id", ctx.companyId).in("job_id", a.job_ids)) : [];
      const made = await bulkVisits(scopeOf(ctx), { ...a, skip_booked: true });
      // Snow's own record of a storm (its pushes, prices and who goes) is only for what its page schedules.
      return snow.length ? { ...made, note: `${snow.length} of these jobs are the Snow app's customers, and visits made here aren't in its storm log. If this is for snow, schedule the storm too (schedule_storm, or the Snow page): it counts a visit already there that day.` } : made;
    },
  }),
  list_change_requests: tool({
    description:
      "Clients' requests from the Client Hub to move or cancel a visit, waiting for an answer: the visit, what they asked (reschedule to a time or a whole day, or in their own words; or cancel, with a reason), in the company's time zone. Answer with answer_change_request.",
    input: z.object({ ...companyArg }),
    run: async (ctx) => {
      const local = (iso: string | null) => (iso ? { date: localDate(new Date(iso), ctx.timezone), time: localTime(new Date(iso), ctx.timezone) } : null);
      return {
        timezone: ctx.timezone,
        requests: (await pendingVisitChanges(scopeOf(ctx))).map((r) => {
          const visit = r.visit as unknown as { id: string; title: string; scheduled_on: string | null; starts_at: string | null } | null;
          return {
            request_id: r.id, kind: r.kind, client: (r.client as unknown as { display_name: string } | null)?.display_name ?? null,
            visit: visit && { visit_id: visit.id, title: visit.title, date: visit.scheduled_on, start_time: local(visit.starts_at)?.time ?? null },
            asked_for: r.scheduled_on ? { date: r.scheduled_on, start_time: local(r.starts_at)?.time ?? null } : null,
            message: r.message, reason: r.reason, asked_at: r.created_at,
          };
        }),
      };
    },
  }),
  answer_change_request: tool({
    description:
      "Approve or decline a client's request to move or cancel a visit (list_change_requests). Approving moves the visit to the time they asked for, or cancels it; for a recurring job, only that visit. A request in their own words, with no time, is approved after moving the visit with update_visit. Declining leaves the visit as it is. The client is emailed either way, when email is set up, in Crewtavo's own words: an assistant adds none of its own to what a client is sent, so anything more is said from Crewtavo.",
    // No note of the AI's own: a request is the client's words, and what an AI read there mustn't be what's emailed back.
    input: z.object({ request_id: z.uuid(), approve: z.boolean(), ...companyArg }),
    area: "schedule",
    run: (ctx, a) => answerVisitChange(scopeOf(ctx), ctx.env, a.request_id, { approve: a.approve }, ctx.origin || null),
  }),
};
