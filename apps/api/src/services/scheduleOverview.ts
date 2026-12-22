/**
 * A look over the days ahead, for Tavo (assistant-tools/scheduleOverview.ts): how full each crew's day
 * is, what clashes, what the driving comes to as it stands and organized, and which day and crew a new
 * job fits. Worked out from the same visits, limits and rules as the schedule screen, read as the
 * person, and nothing is written: routes are planned without saving (planDay), and an address with no
 * map location is named, not looked up (Organize route does that, and saves it).
 */
import { addDays, crewFit, crewPeople, daysOff, DISPATCH, driveBetween, groupIds, localDate, localTime, scheduleSettings, visitHours, visitPeople, weekday, zonedTimeToUtc, type LatLng, type Place, type Zone, type ZoneArea } from "@crewtavo/core";
import { HttpError, must } from "../lib/http";
import { geocodeAddress } from "./external";
import { addressOf } from "./properties";
import { clockLabel, companyClock, located, minutesOf, planDay, routesTheyPlan, workingDay, type DayPlan, type DayVisit } from "./routes";
import { scheduleRange, type Scope } from "./schedule";

/** The most days one look covers, and the most crews' days it lists. */
export const MOST_OVERVIEW_DAYS = 14;
const MOST_CREW_DAYS = 200;
/** How many visits, clashes and stops are named; the rest are counted. */
const NAMED = 10;
const CLASHES = 20;
/** Time between two stops, beyond the drive, before it counts as sitting idle; and how many minutes too short a gap is before it's worth saying. */
const IDLE_MIN = 30;
const TOO_SHORT_MIN = 5;

type Visit = Awaited<ReturnType<typeof scheduleRange>>["visits"][number];
type Lane = { id: string | null; name: string; hours: number | null; visits: number | null };

export interface OverviewAsk {
  from?: string;
  to?: string;
  crew_ids?: string[];
  fit_for?: { job_id?: string; property_id?: string; address?: string; duration_min?: number };
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const tenth = (n: number) => Math.round(n * 10) / 10;
const ms = (iso: string) => Date.parse(iso);
/** A visit as the route planner takes it. */
const stopOf = (v: Visit) => v as unknown as DayVisit;
/** Only what there is something to say about: a figure of nothing is left out. */
const said = <T extends Record<string, unknown>>(fields: T) => Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined && v !== null && v !== false && !(Array.isArray(v) && !v.length))) as Partial<T>;
const open = (v: Visit) => v.status !== "completed";

// ---- Clashes --------------------------------------------------------------------------------------

/** A stretch of a crew's, a person's or a piece of equipment's day: a visit, or time their own calendar has them busy. */
interface Slot {
  start: number;
  end: number;
  at: LatLng | null;
  visit?: Visit;
}
interface Clash {
  a: Slot;
  b: Slot;
  /** Minutes missing between them for the drive; none when they're at the same time. */
  short?: number;
}

/**
 * Two at the same time, as the schedule screen marks a double booking (apps/web TimeGrid.tsx place),
 * and, with a speed, a visit that starts before the one before it can end and be driven from.
 */
function clashesIn(slots: Slot[], drive?: { speedMph: number; setupMin: number }): Clash[] {
  const sorted = [...slots].sort((a, b) => a.start - b.start || a.end - b.end);
  const out: Clash[] = [];
  let before: Slot | null = null;
  sorted.forEach((b, i) => {
    for (const a of sorted.slice(0, i)) if (b.start < a.end && (a.visit || b.visit)) out.push({ a, b });
    if (!b.visit) return;
    if (drive && before && b.start >= before.end) {
      const short = driveBetween(before.at, b.at, drive.speedMph).minutes + (before.at && b.at ? drive.setupMin : 0) - (b.start - before.end) / 60_000;
      if (short >= TOO_SHORT_MIN) out.push({ a: before, b, short: Math.round(short) });
    }
    if (!before || b.end > before.end) before = b;
  });
  return out;
}

/** A visit with a set start, as a stretch of the day. */
const slotOf = (visit: Visit): Slot => ({ visit, start: ms(visit.starts_at!), end: visit.ends_at ? ms(visit.ends_at) : ms(visit.starts_at!) + 3_600_000, at: located(stopOf(visit)) });

/** Minutes between a day's set visits that neither the drive nor busy time on a calendar takes, counting only gaps long enough to matter. */
function betweenVisits(slots: Slot[], drive: { speedMph: number; setupMin: number }): number {
  let [total, waiting] = [0, 0];
  let before: Slot | null = null;
  for (const slot of [...slots].sort((a, b) => a.start - b.start || a.end - b.end)) {
    const gap = before ? (slot.start - before.end) / 60_000 - driveBetween(before.at, slot.at, drive.speedMph).minutes - drive.setupMin : 0;
    if (gap >= IDLE_MIN) waiting += gap;
    // Time before the first visit or after the last isn't between two.
    if (slot.visit) [total, waiting] = [total + waiting, 0];
    if ((before || slot.visit) && (!before || slot.end > before.end)) before = slot;
  }
  return total;
}

// ---- One crew's day -------------------------------------------------------------------------------

/** How far out of the way each stop of a planned day is: the driving there and on, less what going straight past would take. */
function detours(plan: DayPlan, speedMph: number): Array<{ visit: DayVisit; miles: number; minutes: number }> {
  const stops = plan.stops.filter((p) => p.planned.located).map((p) => ({ visit: p.visit, at: located(p.visit) }));
  return stops.map(({ visit, at }, i) => {
    const from = stops[i - 1]?.at ?? plan.from;
    const next = stops[i + 1]?.at ?? (plan.returnToShop ? plan.shop : null);
    const [there, on, past] = [driveBetween(from, at, speedMph), driveBetween(at, next, speedMph), driveBetween(from, next, speedMph)];
    return { visit, miles: there.miles + on.miles - past.miles, minutes: there.minutes + on.minutes - past.minutes };
  });
}

interface CrewDay {
  date: string;
  lane: Lane;
  visits: Visit[];
  hours: number;
  /** Hours left: of the crew's limit (Settings → Crews), and of the working day after the visits and the driving they need at best, whichever is less. Null where nobody can say. */
  room: number | null;
  /** How much of the day is taken: 1 is full. */
  used: number;
  over: boolean;
  plan: DayPlan | null;
  /** Why the driving isn't worked out. */
  no_plan?: string;
  /** When they'd be done as the day stands, minutes after midnight. */
  done: number | null;
  idle: number;
}

export async function scheduleOverview(s: Scope, ask: OverviewAsk, now = new Date()) {
  const company = await companyClock(s);
  const { tz, settings } = company;
  const today = localDate(now, tz);
  const from = ask.from && ask.from > today ? ask.from : today;
  const to = ask.to ?? addDays(from, 6);
  if (to < today) throw new HttpError(400, "Those days are over, and this looks ahead. get_schedule has what was on then.");
  if (to < from) throw new HttpError(400, "The last day comes before the first.");
  if (addDays(from, MOST_OVERVIEW_DAYS - 1) < to) throw new HttpError(400, `Look over up to ${MOST_OVERVIEW_DAYS} days at a time.`);
  // Field crew see only the visits they're on (visits' policies), so how full a crew is can't be told from them.
  const dispatch = DISPATCH.includes(s.role);
  if (ask.fit_for && !dispatch) throw new HttpError(403, "Your role can't plan the schedule. Ask the office which day suits.");

  const [range, crewRows, routeRows, theirs] = await Promise.all([
    scheduleRange(s, from, to),
    s.db.from("crews").select("id, name, active, capacity_hours, capacity_visits").eq("company_id", s.companyId).order("name").order("id").limit(500),
    s.db.from("routes").select("crew_id, route_date, by_hand").eq("company_id", s.companyId).gte("route_date", from).lte("route_date", to).limit(1000),
    routesTheyPlan(s),
  ]);
  const crews = must(crewRows);
  const people = crewPeople(range.crew_members);
  const missing = (ask.crew_ids ?? []).filter((id) => !crews.some((c) => c.id === id));
  if (missing.length) throw new HttpError(404, "One of those crews isn't there. list_crews has their ids.");
  const all = range.visits.filter((v) => v.status !== "cancelled" && v.status !== "unscheduled");
  const byDay = new Map<string, Visit[]>();
  for (const v of all) byDay.set(`${v.scheduled_on}|${v.crew_id ?? ""}`, [...(byDay.get(`${v.scheduled_on}|${v.crew_id ?? ""}`) ?? []), v]);
  const visitsOn = (date: string, crew: string | null) => byDay.get(`${date}|${crew ?? ""}`) ?? [];

  // A business with no crews has one lane, its visits. With crews, the visits with no crew are nobody's day: counted, with no room or route.
  const hasCrews = crews.some((c) => c.active);
  const nobodys = (lane: Lane) => lane.id === null && hasCrews;
  const picked = ask.crew_ids && new Set(ask.crew_ids);
  const lanes: Lane[] = [
    ...crews
      .filter((c) => (picked ? picked.has(c.id) : (c.active && dispatch) || all.some((v) => v.crew_id === c.id)))
      .map((c) => ({ id: c.id, name: c.name, hours: c.capacity_hours == null ? null : Number(c.capacity_hours), visits: c.capacity_visits })),
    ...(!picked && (!hasCrews || all.some((v) => !v.crew_id)) ? [{ id: null, name: hasCrews ? "No crew" : "Everyone", hours: null, visits: null }] : []),
  ];
  const dates: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) dates.push(d);
  if (lanes.length * dates.length > MOST_CREW_DAYS) throw new HttpError(400, `That's ${lanes.length} crews over ${dates.length} days, more than one look holds. Ask for fewer days, or some of the crews (crew_ids).`);

  const rules = scheduleSettings(settings);
  const hours = workingDay(settings);
  const off = daysOff(settings);
  const works = (date: string) => !off.includes(weekday(date));
  const routes = new Map(must(routeRows).map((r) => [`${r.route_date}|${r.crew_id ?? ""}`, r.by_hand ? "by hand" : "organized"]));
  const drives = (lane: Lane) => !nobodys(lane) && (theirs === "all" || (lane.id !== null && theirs.has(lane.id)));
  // Busy time on other calendars. A crew's own and the whole team's take from its day; one person's doesn't, as the rest still work, but shows as a clash.
  const busy = range.events
    .filter((e) => e.busy && e.source?.blocks_time)
    .map((e) => ({ crew: e.source!.crew_id, person: e.source!.user_id, start: e.starts_at ? ms(e.starts_at) : zonedTimeToUtc(e.starts_on, "00:00", tz).getTime(), end: e.ends_at ? ms(e.ends_at) : zonedTimeToUtc(addDays(e.ends_on, 1), "00:00", tz).getTime() }));
  const blocks = (lane: Lane) => busy.filter((b) => (b.crew ? b.crew === lane.id : !b.person)).sort((a, b) => a.start - b.start);
  const at = (date: string, minutes: number) => zonedTimeToUtc(date, "00:00", tz).getTime() + minutes * 60_000;
  /** What's left of the working day, less the time calendars block, in minutes. */
  const minutesLeft = (date: string, lane: Lane) => {
    const start = date === today ? Math.min(hours.end, Math.max(hours.start, minutesOf(now.toISOString(), tz))) : hours.start;
    const [dayStart, dayEnd] = [at(date, start), at(date, hours.end)];
    let blocked = 0;
    let until = dayStart;
    for (const e of blocks(lane)) {
      const [begin, end] = [Math.max(e.start, until), Math.min(e.end, dayEnd)];
      if (end > begin) blocked += end - begin;
      until = Math.max(until, end);
    }
    return Math.max(0, hours.end - start - blocked / 60_000);
  };

  const look = (date: string, lane: Lane, visits: Visit[]): CrewDay => {
    const booked = visits.reduce((sum, v) => sum + visitHours(v), 0);
    let plan: DayPlan | null = null;
    let no_plan: string | undefined;
    if (drives(lane)) {
      try {
        plan = planDay(visits.map(stopOf), company, date, { now });
      } catch (error) {
        if (!(error instanceof HttpError)) throw error;
        no_plan = error.message;
      }
    }
    const timed = visits.filter((v) => open(v) && v.starts_at && v.ends_at).sort((a, b) => ms(a.starts_at!) - ms(b.starts_at!));
    const back = plan ? (plan.before.returnMiles / rules.speedMph) * 60 : 0;
    const lastEnd = Math.max(0, ...timed.map((v) => (localDate(new Date(v.ends_at!), tz) === date ? minutesOf(v.ends_at!, tz) : 24 * 60)));
    const gap = betweenVisits([...timed.map(slotOf), ...blocks(lane).filter((b) => b.end > at(date, 0) && b.start < at(date, 24 * 60)).map((b) => ({ ...b, at: null }))], rules);
    const anytime = visits.filter((v) => open(v) && !(v.starts_at && v.ends_at)).reduce((sum, v) => sum + visitHours(v) * 60, 0);
    // Anytime work can go in the gaps.
    const idle = gap - anytime;

    const driving = (plan?.after.driveMin ?? 0) / 60;
    const byClock = minutesLeft(date, lane) / 60 - visits.filter(open).reduce((sum, v) => sum + visitHours(v), 0) - driving;
    const fullOfVisits = lane.visits != null && visits.length >= lane.visits;
    const room = !works(date) || nobodys(lane) || !dispatch ? null : fullOfVisits ? 0 : Math.max(0, Math.min(byClock, lane.hours == null ? Infinity : lane.hours - booked));
    // Over: past the crew's own limit, as the schedule marks it, or with none set, more work than the working day has.
    const workday = (hours.end - hours.start) / 60;
    const over = !nobodys(lane) && ((lane.hours != null ? tenth(booked) > lane.hours : tenth(booked) > workday) || (lane.visits != null && visits.length > lane.visits));
    const used = Math.max((booked + driving) / Math.max(1, workday), lane.hours ? booked / lane.hours : 0, lane.visits ? visits.length / lane.visits : 0);
    return { date, lane, visits, hours: booked, room, used, over, plan, ...(no_plan && { no_plan }), done: plan && plan.stops.length ? Math.max(plan.before.finish, lastEnd ? lastEnd + back : 0) : null, idle: idle >= IDLE_MIN ? idle : 0 };
  };

  const grid: CrewDay[] = [];
  for (const date of dates) {
    for (const lane of lanes) {
      const visits = visitsOn(date, lane.id);
      if (visits.length || (works(date) && dispatch && !nobodys(lane))) grid.push(look(date, lane, visits));
    }
    // Ordering many stops is real work: let other requests in between days.
    await new Promise((done) => setImmediate(done));
  }

  // ---- What's said of it ---------------------------------------------------------------------------
  const brief = (v: Visit) => said({ visit_id: v.id, date: v.scheduled_on, client: v.job?.client?.display_name, title: v.title });
  const named = (visits: Visit[]) => ({ total: visits.length, visits: visits.slice(0, NAMED).map(brief), ...(visits.length > NAMED && { not_listed: visits.length - NAMED }) });
  const shown = grid.filter((d) => d.visits.length);
  const saves = (d: CrewDay) => (d.plan ? { minutes: d.plan.before.driveMin - d.plan.after.driveMin, miles: d.plan.milesBefore - d.plan.milesAfter } : { minutes: 0, miles: 0 });
  const row = (d: CrewDay) => ({
    crew: d.lane.name,
    visits: d.visits.length,
    hours: tenth(d.hours),
    ...said({
      room: d.room === null ? undefined : tenth(d.room),
      over: d.over,
      ...(d.plan && {
        drive_min: d.plan.before.driveMin,
        miles: tenth(d.plan.milesBefore),
        ...(saves(d).minutes >= 1 && { organized_drive_min: d.plan.after.driveMin, organized_miles: tenth(d.plan.milesAfter) }),
        route: routes.get(`${d.date}|${d.lane.id ?? ""}`),
      }),
      driving: d.no_plan,
      done: d.done === null ? undefined : clockLabel(d.done, company.country),
      after_hours: d.done !== null && d.done > hours.end,
      idle_min: d.idle ? Math.round(d.idle) : undefined,
    }),
  });

  const clashes = await clashList(s, all, busy, { tz, people, crews: new Map(crews.map((c) => [c.id, c.name])), only: picked, drive: rules });
  const waiting = shown.flatMap((d) => d.visits).filter((v) => open(v));
  const noMap = waiting.filter((v) => !located(stopOf(v)) && (v.property || v.address || v.kind === "job" || v.kind === "assessment"));
  const noLength = waiting.filter((v) => !(v.starts_at && v.ends_at) && !v.job);
  const noCrew = hasCrews ? waiting.filter((v) => !v.crew_id) : [];

  const workdays = grid.filter((d) => d.room !== null);
  const place = (d: CrewDay) => ({ date: d.date, crew: d.lane.name, hours: tenth(d.hours), room: tenth(d.room ?? 0) });
  const inOrder = (a: CrewDay, b: CrewDay) => a.date.localeCompare(b.date) || a.lane.name.localeCompare(b.lane.name);
  const farthest = shown.flatMap((d) => (d.plan ? detours(d.plan, rules.speedMph).map((x) => ({ ...x, d })) : [])).filter((x) => x.minutes >= 5).sort((a, b) => b.minutes - a.minutes || b.miles - a.miles);
  // A client seen every week is one place to think about, not two.
  const places = new Set<string>();
  const costliest = farthest.filter((x) => !places.has(x.visit.property!.id) && places.add(x.visit.property!.id)).slice(0, 5);
  const driven = shown.filter((d) => d.plan);
  const total = (of: (d: CrewDay) => number) => driven.reduce((sum, d) => sum + of(d), 0);
  const best = (d: CrewDay, was: number, will: number) => (saves(d).minutes >= 1 ? will : was);

  // A crew that's still one, and for a crew lead without "Schedule the whole team", only their own.
  const mayTake = (l: Lane) => !nobodys(l) && (l.id === null || crews.some((c) => c.id === l.id && c.active)) && (s.role !== "crew_lead" || drives(l));
  const fit = ask.fit_for ? await fitFor(s, ask.fit_for, { company, now, dates, lanes: lanes.filter(mayTake), visitsOn, works, look, hours, speedMph: rules.speedMph, members: people }) : null;

  const notes = [
    ...(ask.from && ask.from < today ? ["Days already over are left out."] : []),
    ...(!dispatch ? ["This person sees only the visits they're on, so room, driving and how full a crew is are left out."] : []),
    ...(dispatch && lanes.some((l) => !nobodys(l) && !drives(l)) ? ["Driving is left out for crews whose routes this person can't plan."] : []),
    ...(dispatch ? [`Room is the hours left of each crew's limit (Settings → Crews) or of the working day (${clockLabel(hours.start, company.country)} to ${clockLabel(hours.end, company.country)}) after visits and organized driving, whichever is less.`] : []),
    ...(driven.length ? ["Driving is an estimate from straight-line distance. organized_ figures are there only where organizing saves some; a day without route was never put in order, so what it saves is rough."] : []),
    ...(driven.some((d) => d.date === today) ? ["Today's driving is what's left of it."] : []),
    ...(driven.some((d) => !d.plan!.shop) ? ["No shop address is set (Settings → Company), so driving starts at the first stop."] : []),
    ...(noLength.length ? ["Visits with no length count as an hour, as on the schedule."] : []),
  ];

  return {
    from,
    to,
    ...(range.unscheduled_total && dispatch && { waiting_for_a_date: range.unscheduled_total }),
    crews: lanes.filter((l) => !nobodys(l)).map((l) => {
      const days = grid.filter((d) => d.lane === l);
      const sum = (of: (d: CrewDay) => number) => days.reduce((n, d) => n + of(d), 0);
      return said({ crew_id: l.id, crew: l.name, limit_hours: l.hours, limit_visits: l.visits, visits: sum((d) => d.visits.length), hours: tenth(sum((d) => d.hours)), room: dispatch ? tenth(sum((d) => d.room ?? 0)) : undefined, drive_min: drives(l) ? sum((d) => d.plan?.before.driveMin ?? 0) : undefined });
    }),
    days: dates.flatMap((date) => {
      const on = grid.filter((d) => d.date === date);
      const free = on.filter((d) => !d.visits.length && (d.room ?? 0) > 0).map((d) => d.lane.name);
      return on.length ? [{ date, day: DAYS[weekday(date)], crews: on.filter((d) => d.visits.length).map(row), ...(free.length && { nothing_on: free }) }] : [];
    }),
    ...(driven.length && {
      driving: {
        drive_min: total((d) => d.plan!.before.driveMin), miles: tenth(total((d) => d.plan!.milesBefore)),
        organized_drive_min: total((d) => best(d, d.plan!.before.driveMin, d.plan!.after.driveMin)), organized_miles: tenth(total((d) => best(d, d.plan!.milesBefore, d.plan!.milesAfter))),
        ...said({ most_to_save: driven.filter((d) => saves(d).minutes >= 5).sort((a, b) => saves(b).minutes - saves(a).minutes || inOrder(a, b)).slice(0, 5).map((d) => ({ date: d.date, crew: d.lane.name, saves_min: saves(d).minutes, saves_miles: tenth(saves(d).miles) })) }),
        ...said({ costliest_stops: costliest.map((x) => said({ date: x.d.date, crew: x.d.lane.name, client: x.visit.job?.client?.display_name, title: x.visit.title, address: [x.visit.property!.line1, x.visit.property!.city].filter(Boolean).join(", "), adds_min: Math.round(x.minutes), adds_miles: tenth(x.miles) })) }),
      },
    }),
    ...(workdays.length > 1 && {
      fullest: workdays.filter((d) => d.visits.length).sort((a, b) => b.used - a.used || inOrder(a, b)).slice(0, 3).map(place),
      emptiest: [...workdays].sort((a, b) => (b.room ?? 0) - (a.room ?? 0) || inOrder(a, b)).slice(0, 3).map(place),
    }),
    clashes: clashes.slice(0, CLASHES),
    ...(clashes.length > CLASHES && { clashes_not_listed: clashes.length - CLASHES }),
    ...(noCrew.length && { no_crew: named(noCrew) }),
    ...(noMap.length && { no_map_location: named(noMap) }),
    ...(noLength.length && { no_length: named(noLength) }),
    ...(fit && { fit }),
    note: notes.join(" "),
  };
}

// ---- Who is in two places at once -----------------------------------------------------------------

type Busy = { crew: string | null; person: string | null; start: number; end: number };

/**
 * The double bookings among these days' set times: a crew's first, then people's and equipment's that
 * their crew's doesn't already say. With nobody listed on a visit, its crew's members are on it.
 * `only` keeps to some crews' clashes, whoever else's visit is in them.
 */
async function clashList(s: Scope, visits: Visit[], busy: Busy[], w: { tz: string; people: ReadonlyMap<string, readonly string[]>; crews: ReadonlyMap<string, string>; only?: ReadonlySet<string>; drive: { speedMph: number; setupMin: number } }) {
  const found = new Map<string, { date: string; clash: Clash; crew?: string; people: string[]; equipment: string[] }>();
  const key = (c: Clash) => [c.a, c.b].map((x) => x.visit?.id ?? `busy ${x.start}`).join("|");
  const add = (date: string, clash: Clash, who: { crew?: string; person?: string; equipment?: string }) => {
    const k = key(clash);
    const entry = found.get(k) ?? { date, clash, people: [], equipment: [] };
    if (who.crew) entry.crew = who.crew;
    else if (who.person && !entry.crew) entry.people.push(who.person);
    else if (who.equipment && !entry.crew && !entry.people.length) entry.equipment.push(who.equipment);
    found.set(k, entry);
  };
  const away = (theirs: (b: Busy) => boolean): Slot[] => busy.filter(theirs).map((b) => ({ start: b.start, end: b.end, at: null }));
  const timed = visits.filter((v) => open(v) && v.starts_at);
  for (const date of new Set(timed.map((v) => v.scheduled_on!))) {
    const day = timed.filter((v) => v.scheduled_on === date).map(slotOf);
    const each = (of: (v: Visit) => readonly string[]) => {
      const out = new Map<string, Slot[]>();
      for (const x of day) for (const id of of(x.visit!)) out.set(id, [...(out.get(id) ?? []), x]);
      return out;
    };
    for (const [crew, slots] of each((v) => (v.crew_id ? [v.crew_id] : []))) for (const c of clashesIn([...slots, ...away((b) => b.crew === crew)], w.drive)) add(date, c, { crew: w.crews.get(crew) ?? "A crew" });
    for (const [person, slots] of each((v) => visitPeople(v, w.people))) for (const c of clashesIn([...slots, ...away((b) => !b.crew && b.person === person)], w.drive)) add(date, c, { person });
    for (const [equipment, slots] of each((v) => v.equipment.map((e) => e.equipment_id))) for (const c of clashesIn(slots)) add(date, c, { equipment });
  }
  const entries = [...found.values()].filter(({ clash }) => !w.only || [clash.a, clash.b].some((x) => x.visit?.crew_id && w.only!.has(x.visit.crew_id))).sort((a, b) => a.clash.a.start - b.clash.a.start || a.clash.b.start - b.clash.b.start || key(a.clash).localeCompare(key(b.clash)));
  const people = [...new Set(entries.flatMap((e) => (e.crew ? [] : e.people)))];
  const equipment = [...new Set(entries.flatMap((e) => (e.crew || e.people.length ? [] : e.equipment)))];
  const [profiles, things] = await Promise.all([
    people.length ? s.db.from("profiles").select("user_id, full_name").in("user_id", people) : null,
    equipment.length ? s.db.from("equipment").select("id, name").in("id", equipment) : null,
  ]);
  const names = new Map([...(profiles ? must(profiles).map((p) => [p.user_id, p.full_name] as const) : []), ...(things ? must(things).map((e) => [e.id, e.name] as const) : [])]);
  const time = (x: Slot) => `${localTime(new Date(x.start), w.tz)}-${localTime(new Date(x.end), w.tz)}`;
  return entries.map(({ date, clash, crew, people: who, equipment: what }) => ({
    date,
    who: crew ?? [...new Set(who.length ? who : what)].map((id) => names.get(id) ?? "Someone").join(", "),
    problem: clash.short !== undefined ? "too little time to drive between" : clash.a.visit && clash.b.visit ? "two at once" : "their calendar has them busy",
    ...(clash.short !== undefined && { short_min: clash.short }),
    visits: [clash.a, clash.b].flatMap((x) => (x.visit ? [said({ visit_id: x.visit.id, time: time(x), client: x.visit.job?.client?.display_name, title: x.visit.title, crew: crew || !x.visit.crew_id ? undefined : w.crews.get(x.visit.crew_id) })] : [])),
    ...[clash.a, clash.b].filter((x) => !x.visit).reduce((_, x) => ({ busy: time(x) }), {}),
  }));
}

// ---- Which day and crew a new job fits -------------------------------------------------------------

interface FitWorld {
  company: { tz: string; settings: Record<string, any>; country?: string | null };
  now: Date;
  dates: string[];
  lanes: Lane[];
  visitsOn: (date: string, crew: string | null) => Visit[];
  works: (date: string) => boolean;
  look: (date: string, lane: Lane, visits: Visit[]) => CrewDay;
  hours: { start: number; end: number };
  speedMph: number;
  members: ReadonlyMap<string, readonly string[]>;
}

const PLACE = "id, line1, line2, city, region, postal_code, country, lat, lng";

/**
 * The days and crews a job, a property or an address fits best: the crew suits it (its zones, skills
 * and limit, core crewFit, as the visit form warns), the day has room, and it adds the least driving to
 * the stops already there. Its own visits these days are left out, so a job can be fitted somewhere new.
 */
async function fitFor(s: Scope, ask: NonNullable<OverviewAsk["fit_for"]>, w: FitWorld) {
  const job = ask.job_id ? must(await s.db.from("jobs").select(`id, number, title, visit_duration_min, property:properties(${PLACE})`).eq("id", ask.job_id).eq("company_id", s.companyId).maybeSingle(), "That job isn't there, or this person can't see it.") : null;
  const property = ask.property_id ? must(await s.db.from("properties").select(PLACE).eq("id", ask.property_id).eq("company_id", s.companyId).maybeSingle(), "That property isn't there, or this person can't see it.") : (job?.property ?? null);
  const typed = ask.address?.trim();
  if (!typed && !property) throw new HttpError(400, job ? "That job has no address. Give one in fit_for." : "Give fit_for a job_id, a property_id or an address.");
  const { address, options } = typed ? { address: typed, options: { country: w.company.country } } : addressOf(property!);
  let spot = !typed && property!.lat != null && property!.lng != null ? { lat: property!.lat, lng: property!.lng } : null;
  let postal_code = typed ? null : property!.postal_code;
  if (!spot) {
    const hit = await geocodeAddress(address, options).catch(() => null);
    if (!hit) throw new HttpError(404, `"${address}" couldn't be found on the map. Check it, with its city and postal code.`);
    spot = { lat: hit.lat, lng: hit.lng };
    postal_code ??= /\b\d{5}(?:-\d{4})?\s*$/.exec(hit.formatted ?? "")?.[0]?.trim() ?? null;
  }
  const at = spot;
  const minutes = ask.duration_min ?? job?.visit_duration_min ?? 60;

  const own = <T,>(rows: PromiseLike<{ data: T[] | null; error: any }>) => rows.then((r) => must(r as never) as T[]);
  const [zoneRows, crewZones, skills, memberSkills, crewSkills, needs] = await Promise.all([
    own(s.db.from("zones").select("id, name, zips, area").eq("company_id", s.companyId).order("name").limit(500)),
    own(s.db.from("crew_zones").select("crew_id, zone_id").eq("company_id", s.companyId).order("crew_id").order("zone_id").limit(1000)),
    own(s.db.from("skills").select("id, name").eq("company_id", s.companyId).order("name").limit(500)),
    own(s.db.from("member_skills").select("user_id, skill_id").eq("company_id", s.companyId).order("user_id").order("skill_id").limit(1000)),
    own(s.db.from("crew_skills").select("crew_id, skill_id").eq("company_id", s.companyId).order("crew_id").order("skill_id").limit(1000)),
    job ? own(s.db.from("job_skill_needs").select("skill_id").eq("job_id", job.id)) : [],
  ]);
  const rules = {
    zones: zoneRows.map((z): Zone => ({ id: z.id, name: z.name, zips: z.zips ?? [], area: (z.area ?? null) as ZoneArea | null })),
    crewZones: groupIds(crewZones, (r) => r.crew_id, (r) => r.zone_id),
    crewSkills: groupIds(crewSkills, (r) => r.crew_id, (r) => r.skill_id),
    skillsOf: groupIds(memberSkills, (r) => r.user_id, (r) => r.skill_id),
    needs: needs.flatMap((n) => (n.skill_id ? [n.skill_id] : [])),
    place: { ...at, postal_code } satisfies Place,
  };
  const skillNames = (ids: string[]) => ids.map((id) => skills.find((x) => x.id === id)?.name ?? "a skill it needs").join(", ");
  const stop: DayVisit = { id: "new", title: "", kind: "job", status: "scheduled", starts_at: null, ends_at: null, route_order: null, time_fixed: false, property: { id: "new", line1: address, line2: null, city: null, region: null, postal_code, country: null, ...at }, job: { number: 0, visit_duration_min: minutes, client: null } };

  const already: Array<{ date: string; crew: string }> = [];
  const misfits = new Map<string, string>();
  const tried = [];
  for (const date of w.dates.filter(w.works)) {
    await new Promise((done) => setImmediate(done));
    for (const lane of w.lanes) {
      const on = w.visitsOn(date, lane.id);
      const others = on.filter((v) => !job || v.job?.id !== job.id);
      if (others.length < on.length) already.push({ date, crew: lane.name });
      const day = w.look(date, lane, others);
      const problems: string[] = [];
      const fit = crewFit({ crew: { id: lane.id ?? "", name: lane.name, capacity_hours: lane.hours, capacity_visits: lane.visits }, ...rules, people: w.members.get(lane.id ?? "") ?? [], day: others.map((v) => ({ id: v.id, hours: visitHours(v) })), hours: minutes / 60 });
      const never = [...(fit.in_zone === false ? [`outside its zones (${fit.zones.join(", ")})`] : []), ...(fit.missing.length ? [`nobody on it has ${skillNames(fit.missing)}`] : [])];
      if (never.length) misfits.set(lane.name, never.join("; "));
      problems.push(...never);
      if (fit.over_visits) problems.push(`over its ${fit.capacity_visits} visits a day`);
      else if (day.room !== null && day.room < minutes / 60 - 0.05) problems.push(day.room < 0.05 ? "no room left" : `only ${tenth(day.room)} hours left`);
      let added: { miles: number; minutes: number } | null = null;
      let done: number | null = null;
      if (day.plan) {
        try {
          // Put into the day's best order where it adds least, as a new anytime visit is (routes.ts fitIntoRoute).
          const plan = planDay([...others.map(stopOf), stop], w.company, date, { now: w.now, order: day.plan.stops.map((p) => p.visit.id) });
          const miles = Math.max(0, plan.milesAfter - day.plan.milesAfter);
          added = { miles, minutes: (miles / w.speedMph) * 60 };
          done = plan.finish;
          const late = plan.stops.filter((p) => p.planned.late && !day.plan!.after.stops.some((x) => x.id === p.visit.id && x.late));
          if (late.length) problems.push(`late for ${late.map((p) => p.visit.job?.client?.display_name ?? p.visit.title).join(", ")}`);
          if (done > w.hours.end) problems.push("done after the working day ends");
        } catch (error) {
          if (!(error instanceof HttpError)) throw error;
          problems.push(error.message);
        }
      }
      const near = added ? others.flatMap((v) => (located(stopOf(v)) ? [{ who: v.job?.client?.display_name ?? v.title, miles: driveBetween(at, located(stopOf(v)), w.speedMph).miles }] : [])).sort((a, b) => a.miles - b.miles)[0] : undefined;
      tried.push({ date, lane, problems, added, done, near, visits: others.length, room: day.room === null ? 0 : Math.max(0, day.room - minutes / 60) });
    }
  }
  // What's wrong comes first, then the driving (within five minutes is as good as the same), then the room left.
  tried.sort((a, b) => a.problems.length - b.problems.length || Math.round((a.added?.minutes ?? 0) / 5) - Math.round((b.added?.minutes ?? 0) / 5) || b.room - a.room || a.date.localeCompare(b.date) || a.lane.name.localeCompare(b.lane.name));
  const fits = tried.filter((t) => !t.problems.length);
  return {
    place: job && !typed ? `Job #${job.number}, ${address}` : address,
    minutes,
    ...(!ask.duration_min && !job && { minutes_assumed: true }),
    best: (fits.length ? fits.slice(0, 5) : tried.slice(0, 3)).map((t) =>
      said({
        date: t.date, day: DAYS[weekday(t.date)], crew: t.lane.name, crew_id: t.lane.id, visits_that_day: t.visits,
        adds_min: t.added ? Math.round(t.added.minutes) : undefined, adds_miles: t.added ? tenth(t.added.miles) : undefined,
        nearest_stop: t.near && `${t.near.who}, ${tenth(t.near.miles)} miles`, room_after: tenth(t.room), done: t.done === null ? undefined : clockLabel(t.done, w.company.country), problems: t.problems,
      }),
    ),
    ...(!fits.length && { nothing_fits: tried.length ? "No day and crew takes it without a problem. These come closest." : "There's no working day among these dates." }),
    ...(misfits.size && { crews_that_dont_fit: [...misfits].map(([crew, why]) => ({ crew, why })) }),
    ...(already.length && { already_on: already }),
  };
}
