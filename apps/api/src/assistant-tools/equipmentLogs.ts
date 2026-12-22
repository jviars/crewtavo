/**
 * Tavo and the business's machines: what there is and when it's free, what was done to one, adding
 * or changing one with its paperwork, and booking one on a visit.
 *
 * As the Equipment pages have it (apps/web/src/features/equipment): everyone on the team sees the
 * machines and logs work on them; owners, admins, the office, estimators and crew leads with
 * Equipment add and change them (private.manages_equipment); what one cost to buy and keep going is
 * for the office with Job costs and profit. Nothing here tells a client anything.
 */
import { DISPATCH, isIsoDate, localDate, localTime, OFFICE, zonedTimeToUtc } from "@crewtavo/core";
import { defaultMeter, describeInterval, DOCUMENT_KINDS, documentLabel, dueProgress, dueSummary, EQUIPMENT_KINDS, expirySummary, formatMeter, presetInterval, presetsFor, type DocumentKind, type EquipmentKind, type Meter } from "@crewtavo/core/equipment";
import { formatter } from "@crewtavo/core/format";
import { translator, type Translate } from "@crewtavo/core/i18n";
import { z } from "zod";
import { asPlanned, lookAtVisits, updateVisit, visitWarnings } from "../services/schedule";
import { callsOwnId, expenseTools } from "./expenses";
import { pick } from "./inventory";
import { peopleNames } from "./jobs";
import { all, cents } from "./reports";
import { areaAllows, changed, companyArg, friendly, one, requireRole, roleAllows, rows, scopeOf, tool, type AnyTool, type ToolContext } from "./tool";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.").refine(isIsoDate, "Give a real date, as YYYY-MM-DD.");
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use 24-hour HH:MM.");
const KINDS = EQUIPMENT_KINDS.map((k) => k.key) as [EquipmentKind, ...EquipmentKind[]];
const PAPERS = DOCUMENT_KINDS.map((k) => k.key) as [DocumentKind, ...DocumentKind[]];
const STATUS = { active: "in service", in_shop: "in the shop", retired: "retired" } as const;
/** A visit that still needs its machines: not done, called off or waiting for a date. */
const OPEN = ["scheduled", "en_route", "in_progress"] as const;

/** Who adds and changes machines, as the Equipment page's managesEquipment. */
const MANAGERS = DISPATCH;
/** Whether they see what machines cost, as the Equipment page's seesEquipmentCosts. */
const seesCosts = (ctx: ToolContext) => roleAllows(ctx, OFFICE, "job_costs");
/** Whether they see every booking: field crew only see the visits they're on (visit_equipment_read). */
const seesBookings = (ctx: ToolContext) => roleAllows(ctx, DISPATCH);
const NO_COSTS = "What machines cost is left out: that's for the office with Job costs and profit.";

const MACHINE = "id, name, kind, status, crew_id, make, model, year, serial, plate, meter, meter_reading, meter_read_on, purchased_on, notes";
const machineOf = (ctx: ToolContext, id: string) => one(ctx.db.from("equipment").select(MACHINE).eq("company_id", ctx.companyId).eq("id", id).maybeSingle(), "That machine");
const crewNames = async (ctx: ToolContext) => new Map((await rows(ctx.db.from("crews").select("id, name").eq("company_id", ctx.companyId))).map((c) => [c.id, c.name]));
/** "84,210 miles", in the card's language. */
const meterWords = (value: number, meter: string, t: Translate) => {
  const count = { count: formatter(t.locale).number(value, 1, 0) };
  return meter === "miles" ? t.plural(value, { one: "{count} mile", other: "{count} miles" }, count) : t.plural(value, { one: "{count} hour", other: "{count} hours" }, count);
};

/** The crews someone leads or is on, and the people on them, as the database counts a crew lead's own (private.my_crew_pairs, my_crew_people). */
export async function myCrews(ctx: ToolContext): Promise<{ ids: Set<string>; people: Set<string> }> {
  const [members, crews] = await Promise.all([
    rows(ctx.db.from("crew_members").select("crew_id, user_id").eq("company_id", ctx.companyId).order("crew_id").order("user_id").limit(1000)),
    rows(ctx.db.from("crews").select("id, lead_user_id").eq("company_id", ctx.companyId)),
  ]);
  const ids = new Set([...crews.filter((c) => c.lead_user_id === ctx.userId).map((c) => c.id), ...members.filter((m) => m.user_id === ctx.userId).map((m) => m.crew_id)]);
  const leads = crews.flatMap((c) => (ids.has(c.id) && c.lead_user_id ? [c.lead_user_id] : []));
  return { ids, people: new Set([ctx.userId, ...members.filter((m) => ids.has(m.crew_id)).map((m) => m.user_id), ...leads]) };
}

interface Meters {
  id: string;
  name: string;
  meter: string;
  meter_reading: number | null;
  meter_read_on: string | null;
}

/**
 * Why a reading taken on a day may be a slip: it's below the last one before it, or above one taken
 * since. Null when it fits. `except` is a log this change itself wrote before (a trip's), left out.
 */
export async function readingDoubt(ctx: ToolContext, machine: Meters, value: number, on: string, except: string | null = null): Promise<string | null> {
  const said = (r: { value: number; on: string | null }) => `${formatMeter(r.value, machine.meter)}${r.on ? ` on ${r.on}` : ""}`;
  const now = machine.meter_reading === null ? null : { value: Number(machine.meter_reading), on: machine.meter_read_on };
  const later = now?.on && now.on > on ? now : null;
  let last = later || except ? null : now;
  if (!last) {
    let q = ctx.db.from("equipment_logs").select("id, meter_reading, done_on").eq("company_id", ctx.companyId).eq("equipment_id", machine.id).not("meter_reading", "is", null).lte("done_on", on);
    if (except) q = q.neq("id", except);
    const [log] = await rows(q.order("done_on", { ascending: false }).order("created_at", { ascending: false }).limit(1));
    last = log ? { value: Number(log.meter_reading), on: log.done_on } : null;
  }
  if (last && value < last.value) return `${formatMeter(value, machine.meter)} is below ${machine.name}'s last reading, ${said(last)}.`;
  return later && !except && value > later.value ? `${formatMeter(value, machine.meter)} on ${on} is above ${machine.name}'s reading since, ${said(later)}.` : null;
}

// ---------------------------------------------------------------------------------------------
// Looking
// ---------------------------------------------------------------------------------------------

interface Due {
  plan_id: string;
  equipment_id: string;
  name: string;
  state: string;
  days_left: number | null;
  meter_left: number | null;
  meter: string;
  every_count: number | null;
  every_unit: string | null;
  every_meter: number | null;
  last_done_on: string | null;
  last_done_meter: number | null;
  next_due_on: string | null;
  next_due_meter: number | null;
  notes: string | null;
}
interface Paper {
  id: string;
  equipment_id: string;
  kind: string;
  name: string | null;
  expires_on: string | null;
  days_left: number | null;
  state: string;
  notes: string | null;
}
const DUE = "plan_id, equipment_id, name, state, days_left, meter_left, meter, every_count, every_unit, every_meter, last_done_on, last_done_meter, next_due_on, next_due_meter, notes";
const PAPER = "id, equipment_id, kind, name, expires_on, days_left, state, notes";

const STATE_ORDER: Record<string, number> = { overdue: 0, due_soon: 1, ok: 2 };
/** Most urgent first, as the Equipment page sorts schedules (equipmentData.ts byUrgency). */
const byUrgency = (a: Due, b: Due) => STATE_ORDER[a.state]! - STATE_ORDER[b.state]! || (dueProgress(a) ?? 9) - (dueProgress(b) ?? 9) || a.name.localeCompare(b.name);

/** Maintenance schedules and paperwork of the machines in use, or of one. */
async function dueOn(ctx: ToolContext, id?: string): Promise<{ plans: Due[]; papers: Paper[] }> {
  const [plans, papers] = await Promise.all([
    all((f, t) => {
      const q = ctx.db.from("equipment_due").select(DUE).eq("company_id", ctx.companyId);
      return (id ? q.eq("equipment_id", id) : q).order("plan_id").range(f, t);
    }),
    all((f, t) => {
      const q = ctx.db.from("equipment_paperwork").select(PAPER).eq("company_id", ctx.companyId);
      return (id ? q.eq("equipment_id", id) : q).order("id").range(f, t);
    }),
  ]);
  return { plans: (plans as Due[]).sort(byUrgency), papers: (papers as Paper[]).sort((a, b) => (a.expires_on ?? "9").localeCompare(b.expires_on ?? "9")) };
}

/** What a machine needs next, maintenance or paperwork: the Equipment page's rule, copied from equipmentData.ts nextUp. */
function nextUp(plans: readonly Due[], papers: readonly Paper[]) {
  const plan = plans[0];
  const paper = papers.filter((p) => p.expires_on).sort((a, b) => (a.days_left ?? 0) - (b.days_left ?? 0))[0];
  const usePaper =
    paper &&
    (!plan ||
      STATE_ORDER[paper.state]! < STATE_ORDER[plan.state]! ||
      (paper.state === plan.state && paper.state !== "ok" && (plan.days_left == null || (paper.days_left ?? 0) <= plan.days_left)));
  if (usePaper) return { what: documentLabel(paper.kind, paper.name), when: paper.state === "ok" ? `Good through ${paper.expires_on}` : expirySummary(paper.days_left, paper.expires_on), state: paper.state };
  return plan ? { what: plan.name, when: dueSummary(plan), state: plan.state } : null;
}

/** What's been spent keeping machines going, by machine: a cost logged with a repair is a repair, any other a service (equipmentData.ts useUpkeepCosts). */
async function upkeep(ctx: ToolContext, a: { since?: string; id?: string }) {
  const spent = await all((f, t) => {
    let q = ctx.db.from("expenses").select("id, equipment_id, amount, logs:equipment_logs(kind)").eq("company_id", ctx.companyId).not("equipment_id", "is", null);
    if (a.since) q = q.gte("incurred_on", a.since);
    if (a.id) q = q.eq("equipment_id", a.id);
    return q.order("id").range(f, t);
  });
  const by = new Map<string, { repairs: number; service: number }>();
  for (const e of spent) {
    const was = by.get(e.equipment_id!) ?? { repairs: 0, service: 0 };
    const kind = (e.logs ?? []).some((l) => l.kind === "repair") ? "repairs" : "service";
    by.set(e.equipment_id!, { ...was, [kind]: cents(was[kind] + Number(e.amount)) });
  }
  return (id: string) => by.get(id) ?? { repairs: 0, service: 0 };
}

const BOOKED_MOST = 10;
/** The visits from today on a machine is booked for, soonest first, among those the person can see. */
async function bookedOn(ctx: ToolContext, id: string) {
  const { data, error, count } = await ctx.db
    .from("visits")
    .select("id, title, scheduled_on, starts_at, ends_at, visit_equipment!inner(equipment_id)", { count: "exact" })
    .eq("company_id", ctx.companyId)
    .eq("visit_equipment.equipment_id", id)
    .gte("scheduled_on", localDate(new Date(), ctx.timezone))
    .in("status", OPEN)
    .order("scheduled_on")
    .order("starts_at", { nullsFirst: true })
    .order("id")
    .limit(BOOKED_MOST);
  if (error) throw new Error(friendly(error.message));
  return { visits: data, total: count ?? data.length };
}
const at = (ctx: ToolContext, v: { starts_at: string | null; ends_at: string | null }) =>
  v.starts_at ? [v.starts_at, v.ends_at].flatMap((iso) => (iso ? [localTime(new Date(iso), ctx.timezone)] : [])).join("-") : "anytime";

/** One machine: everything on its page, with its log a page at a time. */
async function machineInFull(ctx: ToolContext, a: { equipment_id: string; limit: number; offset: number }) {
  const costs = seesCosts(ctx);
  const m = await machineOf(ctx, a.equipment_id);
  const today = localDate(new Date(), ctx.timezone);
  const [due, crews, booked, logs, price, thisYear, inAll] = await Promise.all([
    dueOn(ctx, m.id),
    crewNames(ctx),
    m.status === "retired" ? { visits: [], total: 0 } : bookedOn(ctx, m.id),
    ctx.db
      .from("equipment_logs")
      .select("id, kind, title, done_on, meter_reading, notes, user_id, expense:expenses(amount, vendor)", { count: "exact" })
      .eq("company_id", ctx.companyId)
      .eq("equipment_id", m.id)
      .order("done_on", { ascending: false })
      .order("created_at", { ascending: false })
      .order("id")
      .range(a.offset, a.offset + a.limit - 1),
    costs ? rows(ctx.db.from("equipment_financials").select("purchase_price").eq("company_id", ctx.companyId).eq("equipment_id", m.id)) : [],
    costs ? upkeep(ctx, { id: m.id, since: `${today.slice(0, 4)}-01-01` }) : null,
    costs ? upkeep(ctx, { id: m.id }) : null,
  ]);
  const log = await rows(Promise.resolve(logs));
  const names = await peopleNames(ctx, log.map((l) => l.user_id));
  const next = a.offset + log.length;
  return {
    equipment_id: m.id, name: m.name, kind: m.kind, status: STATUS[m.status as keyof typeof STATUS], crew: m.crew_id ? crews.get(m.crew_id) ?? null : null,
    make: m.make, model: m.model, year: m.year, serial: m.serial, plate: m.plate, purchased_on: m.purchased_on, notes: m.notes,
    tracks: m.meter, reading: formatMeter(m.meter_reading, m.meter) || null, read_on: m.meter_read_on,
    ...(costs ? { cost: { bought_for: price[0]?.purchase_price ?? null, upkeep_this_year: thisYear!(m.id), upkeep_in_all: inAll!(m.id) } } : { note: NO_COSTS }),
    schedules: due.plans.map((p) => ({
      schedule: p.name, every: describeInterval(p, m.meter), state: p.state, when: dueSummary(p), next_due_on: p.next_due_on, next_due_at: formatMeter(p.next_due_meter, m.meter) || null,
      last_done_on: p.last_done_on, last_done_at: formatMeter(p.last_done_meter, m.meter) || null, ...(p.notes && { notes: p.notes }),
    })),
    paperwork: due.papers.map((p) => ({ paper: documentLabel(p.kind, p.name), kind: p.kind, good_through: p.expires_on, state: p.state, when: expirySummary(p.days_left, p.expires_on), ...(p.notes && { notes: p.notes }) })),
    booked: booked.visits.map((v) => ({ visit_id: v.id, title: v.title, date: v.scheduled_on, time: at(ctx, v) })),
    ...(booked.total > booked.visits.length && { booked_in_all: booked.total }),
    ...(!seesBookings(ctx) && { booked_note: "Only the visits you're on." }),
    log_total: logs.count ?? log.length,
    next_offset: log.length && next < (logs.count ?? 0) ? next : null,
    log: log.map((l) => ({
      date: l.done_on, kind: l.kind, title: l.title, reading: formatMeter(l.meter_reading, m.meter) || null, by: l.user_id ? names.get(l.user_id) ?? "Former team member" : null, notes: l.notes,
      ...(costs && l.expense && { cost: Number(l.expense.amount), vendor: l.expense.vendor }),
    })),
  };
}

// ---------------------------------------------------------------------------------------------
// Logging work
// ---------------------------------------------------------------------------------------------

const logInput = z.object({
  equipment_id: z.uuid().describe("From list_equipment."),
  kind: z.enum(["service", "repair", "reading", "note"]).describe("service: maintenance or an inspection done. repair: something fixed. reading: only the hours or miles. note: anything else."),
  title: z.string().trim().min(1).max(120).optional().describe("What was done. A service on a schedule takes the schedule's name."),
  schedule: z.string().trim().min(1).max(120).nullable().optional().describe("For a service: the maintenance schedule it settles, by name, or null when it's none of the machine's."),
  date: day.optional().describe("The day it was done. Default today."),
  reading: z.number().min(0).max(9_999_999).optional().describe("The hours or miles it was at."),
  reading_is_right: z.boolean().optional().describe("Only after this tool questioned the reading, and the person says it's right."),
  notes: z.string().trim().max(4000).optional(),
  cost: z.number().min(0.01).max(1e7).optional().describe("For a service or repair: what it cost in all, added as an Equipment upkeep expense of the person asking."),
  vendor: z.string().trim().max(200).optional().describe("Who was paid."),
  to_pay_back: z.boolean().optional().describe("They paid it with their own money."),
  add_anyway: z.boolean().optional().describe("Only after this tool said the cost looks to be in already, and the person says it's another one."),
  ...companyArg,
});

/** What a log will save, with everything that can turn it down checked. `saved` is the log this same call already made. */
async function plannedLog(ctx: ToolContext, a: z.infer<typeof logInput>) {
  const m = await machineOf(ctx, a.equipment_id);
  const today = localDate(new Date(), ctx.timezone);
  const done = a.date ?? today;
  if (done > today) throw new Error("That day hasn't come yet. Give the day it was done: today or earlier.");
  if (a.schedule && a.kind !== "service") throw new Error("Only a service settles a maintenance schedule. Leave schedule out, or make it a service.");
  const plans = a.kind === "service" ? await rows(ctx.db.from("equipment_plans").select("id, name").eq("company_id", ctx.companyId).eq("equipment_id", m.id).eq("active", true).order("name").order("id")) : [];
  const has = `${m.name}'s schedules: ${plans.map((p) => p.name).join(", ") || "none"}.`;
  const named = a.schedule === undefined ? plans.find((p) => p.name.toLowerCase() === a.title?.toLowerCase())?.name : a.schedule;
  if (named === undefined && plans.length) throw new Error(`Nothing was saved. Say which maintenance schedule this settles (schedule), or null when it's none of them. ${has}`);
  const plan = named ? pick(plans, named, "schedule", has) : null;
  // As the form has it (LogDialog): a service on a schedule goes by the schedule's name, so what else was said of it goes in the notes.
  // A reading keeps no title either, and a note with only a title is that note.
  const intoNotes = plan ? a.title?.toLowerCase() !== plan.name.toLowerCase() : a.kind === "reading" || (a.kind === "note" && !a.notes);
  const title = plan?.name ?? (intoNotes ? null : a.title ?? null);
  const notes = [intoNotes && a.title, a.notes].filter(Boolean).join(". ") || null;
  if ((a.kind === "service" || a.kind === "repair") && !title) throw new Error("Say what was done (title).");
  if (a.kind === "note" && !notes) throw new Error("Say what to note (notes).");
  if (a.reading !== undefined && m.meter === "none") throw new Error(`${m.name} doesn't keep hours or miles, so there's no reading to save. Put it in the notes.`);
  if (a.kind === "reading" && a.reading === undefined) throw new Error("Give the reading.");
  if (a.cost !== undefined && a.kind !== "service" && a.kind !== "repair") throw new Error("A cost goes with a service or a repair. Add any other with save_expense.");
  // An expense is money like any other, whatever the assistant may change of the machines.
  if (a.cost !== undefined && !areaAllows(ctx, "pay")) throw new Error("Nothing was saved: a cost needs the person's OK. Log the work without it, then add it with save_expense (category Equipment upkeep).");

  const row = { company_id: ctx.companyId, equipment_id: m.id, kind: a.kind, plan_id: plan?.id ?? null, title, done_on: done, meter_reading: a.reading ?? null, notes };
  const id = callsOwnId(ctx, ["equipment log", row]);
  const saved = id ? (await rows(ctx.db.from("equipment_logs").select("id, expense_id").eq("company_id", ctx.companyId).eq("id", id)))[0] ?? null : null;
  if (!saved && a.reading !== undefined && !a.reading_is_right) {
    const doubt = await readingDoubt(ctx, m, a.reading, done);
    if (doubt) throw new Error(`Nothing was saved. ${doubt} Check it with the person: if it's right (a new meter, or the other one was wrong), log it with reading_is_right.`);
  }
  if (!saved && a.cost !== undefined) {
    // The same questions save_expense asks: a cost already in isn't added twice.
    await expenseTools.save_expense.pin!(ctx, { amount: a.cost, vendor: a.vendor, category: "Equipment upkeep", date: done, to_pay_back: a.to_pay_back, add_anyway: a.add_anyway }).catch((error: Error) => {
      throw new Error(`${error.message} If it's the same one, log the work without the cost.`);
    });
  }
  return { m, plan, row, id, saved };
}

/** Adds what the work cost, as the form does (EquipmentDialogs.tsx saveCost): an upkeep expense of the person asking, on the machine. */
async function addCost(ctx: ToolContext, a: z.infer<typeof logInput>, log: { id: string; title: string | null; done_on: string }, m: { id: string; name: string }): Promise<string> {
  const id = callsOwnId(ctx, ["equipment cost", log.id]);
  const [there] = id ? await rows(ctx.db.from("expenses").select("id").eq("company_id", ctx.companyId).eq("id", id)) : [];
  if (there) return there.id;
  const made = ctx.db
    .from("expenses")
    .insert({
      ...(id && { id }), company_id: ctx.companyId, user_id: ctx.userId, equipment_id: m.id, category: "Equipment upkeep", description: `${log.title || "Upkeep"}: ${m.name}`.slice(0, 300),
      vendor: a.vendor || null, amount: cents(a.cost!), incurred_on: log.done_on, reimbursable: a.to_pay_back ?? false,
    })
    .select("id")
    .single();
  return (await one(made, "The expense")).id;
}

// ---------------------------------------------------------------------------------------------
// Adding and changing machines
// ---------------------------------------------------------------------------------------------

const words = (max: number) => z.string().trim().max(max).nullable().optional();
const machineInput = z.object({
  equipment_id: z.uuid().optional().describe("The machine to change (list_equipment), with only what changes. Left out, one is added."),
  name: z.string().trim().min(1).max(120).optional(),
  kind: z.enum(KINDS).optional(),
  tracks: z.enum(["hours", "miles", "none"]).optional().describe("Default by kind: miles for a truck, hours for a mower or machine."),
  reading: z.number().min(0).max(9_999_999).optional().describe("A new machine's hours or miles today. Later ones go in with log_equipment."),
  status: z.enum(["active", "in_shop", "retired"]).optional().describe("active is in service."),
  crew_id: z.uuid().nullable().optional().describe("The crew it's with; null for none."),
  make: words(80), model: words(80), year: z.number().int().min(1900).max(2100).nullable().optional(), serial: words(80), plate: words(20),
  purchased_on: day.nullable().optional(),
  notes: words(4000),
  paperwork: z
    .object({
      kind: z.enum(PAPERS).describe("registration is the tags."),
      name: z.string().trim().min(1).max(80).optional().describe("Only for other: what it's called."),
      good_through: day.nullable().describe("The last day it's good; a month alone means its last day. null: doesn't expire (registration or other)."),
      notes: z.string().trim().max(2000).optional(),
    })
    .optional()
    .describe("Tags, an inspection sticker or other paper, new or renewed. For a machine that's there, a change of its own."),
  add_anyway: z.boolean().optional().describe("Only after this tool said there's one by that name, and the person says it's another."),
  ...companyArg,
});
type MachineArgs = z.infer<typeof machineInput>;

/** The person's own words for what Crewtavo writes for them: a starter schedule's name is kept in the language of whoever adds the machine, as the form does it. */
async function theirWords(ctx: ToolContext): Promise<Translate> {
  const [me] = await rows(ctx.db.from("profiles").select("locale").eq("user_id", ctx.userId));
  return translator(me?.locale);
}

function checkPaper(p: NonNullable<MachineArgs["paperwork"]>) {
  if (p.kind === "other" && !p.name) throw new Error("Say what the paper is called (paperwork name).");
  if (p.good_through === null && p.kind !== "registration" && p.kind !== "other") throw new Error(`Give the date the ${documentLabel(p.kind).toLowerCase()} is good through. Only a registration or another paper can be kept as one that doesn't expire.`);
}

async function plannedMachine(ctx: ToolContext, a: MachineArgs) {
  requireRole(ctx, MANAGERS, "equipment");
  if (a.paperwork) checkPaper(a.paperwork);
  if (a.crew_id) await one(ctx.db.from("crews").select("id").eq("company_id", ctx.companyId).eq("id", a.crew_id).maybeSingle(), "That crew");
  const fields = {
    ...(a.name !== undefined && { name: a.name }), ...(a.kind !== undefined && { kind: a.kind }), ...(a.tracks !== undefined && { meter: a.tracks }), ...(a.status !== undefined && { status: a.status }),
    ...(a.crew_id !== undefined && { crew_id: a.crew_id }), ...(a.year !== undefined && { year: a.year }), ...(a.purchased_on !== undefined && { purchased_on: a.purchased_on }),
    ...(a.make !== undefined && { make: a.make || null }), ...(a.model !== undefined && { model: a.model || null }), ...(a.serial !== undefined && { serial: a.serial || null }),
    ...(a.plate !== undefined && { plate: a.plate || null }), ...(a.notes !== undefined && { notes: a.notes || null }),
  };

  if (a.equipment_id) {
    const now = await machineOf(ctx, a.equipment_id);
    if (a.reading !== undefined) throw new Error("A new reading goes in with log_equipment (kind reading).");
    if (a.paperwork && Object.keys(fields).length) throw new Error("Paperwork is a change of its own: give it without the other changes, then make those.");
    if (!a.paperwork) {
      if (!Object.keys(fields).length) throw new Error("Say what to change about it.");
      return { now, fields };
    }
    const papers = await rows(ctx.db.from("equipment_documents").select("id, kind, name, expires_on").eq("company_id", ctx.companyId).eq("equipment_id", now.id).order("id"));
    // One of each kind a machine, and any number of others by their name (equipment_documents_one_each).
    const paper = papers.find((p) => p.kind === a.paperwork!.kind && (p.kind !== "other" || p.name?.toLowerCase() === a.paperwork!.name?.toLowerCase())) ?? null;
    if (paper && paper.expires_on === a.paperwork.good_through) throw new Error(`Nothing to change: ${now.name}'s ${documentLabel(paper.kind, paper.name).toLowerCase()} is already down as ${paper.expires_on ? `good through ${paper.expires_on}` : "one that doesn't expire"}.`);
    return { now, fields, paper };
  }

  if (!a.name) throw new Error("Say what to call it (name). To change one that's there, give its equipment_id (list_equipment).");
  if (!a.kind) throw new Error(`Say what kind it is: ${KINDS.join(", ")}.`);
  const meter: Meter = a.tracks ?? defaultMeter(a.kind);
  if (a.reading !== undefined && meter === "none") throw new Error("It keeps no hours or miles, so leave the reading out, or say which it tracks.");
  const row = { ...fields, company_id: ctx.companyId, name: a.name, kind: a.kind, meter, status: a.status ?? "active", meter_reading: a.reading ?? null };
  const id = callsOwnId(ctx, ["machine", row]);
  const saved = id ? (await rows(ctx.db.from("equipment").select("id").eq("company_id", ctx.companyId).eq("id", id))).length > 0 : false;
  if (!saved && !a.add_anyway) {
    const same = (await rows(ctx.db.from("equipment").select("id, name, status").eq("company_id", ctx.companyId))).find((e) => e.name.trim().toLowerCase() === a.name!.toLowerCase());
    if (same) throw new Error(`Nothing was added: there's already one called ${same.name} (${STATUS[same.status as keyof typeof STATUS]}, equipment_id ${same.id}). Change that one, or if it's another, add it with add_anyway.`);
  }
  const t = await theirWords(ctx);
  // The schedules the form ticks for its type (EquipmentDialog), written as its planRow does.
  const plans = presetsFor(a.kind, meter).map((p) => ({ name: t(p.name), ...presetInterval(p, meter) }));
  return { now: null, row, id, saved, plans };
}

export const equipmentTools = {
  list_equipment: tool({
    description:
      "The business's machines (trucks, trailers, mowers, tools), each with its id, status, crew, hours or miles and what's due next. free_on says which are free on a day, or part of one, and what the others are on. equipment_id gives one in full: schedules, paperwork, visits it's booked on and its log. For everything overdue at once use equipment_maintenance and equipment_paperwork.",
    input: z.object({
      equipment_id: z.uuid().optional(),
      search: z.string().trim().min(1).max(100).optional().describe("Words in its name, make, model or plate."),
      kind: z.enum(KINDS).optional(),
      status: z.enum(["active", "in_shop", "retired"]).optional().describe("Default all but retired."),
      crew_id: z.uuid().optional(),
      free_on: day.optional(),
      start_time: time.optional().describe("With free_on, only from this time."),
      end_time: time.optional().describe("With start_time. Default an hour later."),
      limit: z.number().int().min(1).max(100).optional().describe("Machines a page (default 50), or entries of one's log (default 10)."),
      offset: z.number().int().min(0).default(0),
      ...companyArg,
    }),
    beta: true,
    run: async (ctx, a) => {
      if (a.start_time && !a.free_on) throw new Error("Give the day too (free_on).");
      if (a.end_time && (!a.start_time || a.end_time <= a.start_time)) throw new Error("Give a start_time before the end_time.");
      if (a.equipment_id && !a.free_on) return machineInFull(ctx, { equipment_id: a.equipment_id, limit: a.limit ?? 10, offset: a.offset });
      const costs = seesCosts(ctx);
      const [machines, crews, due, spent] = await Promise.all([
        all((f, t) => ctx.db.from("equipment").select(MACHINE).eq("company_id", ctx.companyId).order("name").order("id").range(f, t)),
        crewNames(ctx),
        dueOn(ctx),
        costs ? upkeep(ctx, { since: `${localDate(new Date(), ctx.timezone).slice(0, 4)}-01-01` }) : null,
      ]);
      const look = a.search?.toLowerCase();
      const found = machines.filter(
        (m) =>
          (a.equipment_id ? m.id === a.equipment_id : a.status ? m.status === a.status : m.status !== "retired") &&
          (!a.kind || m.kind === a.kind) &&
          (!a.crew_id || m.crew_id === a.crew_id) &&
          (!look || [m.name, m.make, m.model, m.plate].some((w) => w?.toLowerCase().includes(look))),
      );
      if (a.equipment_id && !found.length) throw new Error("That machine not found. Look without equipment_id for the ones there are.");
      const page = found.slice(a.offset, a.offset + (a.limit ?? 50));
      const next = a.offset + page.length;
      const start = a.free_on && a.start_time ? zonedTimeToUtc(a.free_on, a.start_time, ctx.timezone).toISOString() : null;
      const end = a.free_on && a.end_time ? zonedTimeToUtc(a.free_on, a.end_time, ctx.timezone).toISOString() : null;
      // The visit form's own check (VisitDialog.tsx). No times means any time that day.
      const taken =
        a.free_on && page.length
          ? await rows(ctx.db.rpc("equipment_conflicts", { p_company: ctx.companyId, p_equipment: page.map((m) => m.id), p_day: a.free_on, p_starts: start as string, p_ends: end as string }))
          : [];
      const everyBooking = seesBookings(ctx);
      const notes = [...(costs ? [] : [NO_COSTS]), ...(a.free_on && !everyBooking ? ["You see only what's booked on the visits you're on, so the office has to say whether the rest are free."] : [])];
      return {
        ...(notes.length && { note: notes.join(" ") }),
        total: found.length,
        next_offset: page.length && next < found.length ? next : null,
        ...(a.free_on && { free_on: a.free_on }),
        equipment: page.map((m) => {
          const booked = taken.filter((c) => c.equipment_id === m.id);
          const busy = booked.length > 0 || m.status !== "active";
          return {
            equipment_id: m.id, name: m.name, kind: m.kind, status: STATUS[m.status as keyof typeof STATUS], crew: m.crew_id ? crews.get(m.crew_id) ?? null : null,
            reading: formatMeter(m.meter_reading, m.meter) || null, read_on: m.meter_read_on,
            next: nextUp(due.plans.filter((p) => p.equipment_id === m.id), due.papers.filter((p) => p.equipment_id === m.id)),
            ...(spent && { upkeep_this_year: spent(m.id) }),
            // Someone who can't see every booking isn't told a machine is free, only that it isn't.
            ...(a.free_on && { ...((busy || everyBooking) && { free: !busy }), ...(booked.length && { booked_on: booked.map((c) => ({ visit_id: c.visit_id, title: c.title, time: at(ctx, c) })) }) }),
          };
        }),
      };
    },
  }),

  log_equipment: tool({
    description:
      "Log work on one of the business's own machines: a service (settling its maintenance schedule), a repair, a reading of its hours or miles, or a note, with what it cost. Anyone on the team can. It says so instead of saving when the reading is below the last one or the cost looks to be in already. Fuel is save_expense; renewed tags or inspection stickers are save_equipment; a trip's odometer is save_trip; a client's equipment is save_property_equipment.",
    input: logInput,
    area: "stock",
    beta: true,
    pin: async (ctx, a) => {
      const { m, plan, row } = await plannedLog(ctx, a);
      const t = translator(ctx.locale);
      const last = m.meter_reading === null || m.meter === "none" ? null : [meterWords(Number(m.meter_reading), m.meter, t), m.meter_read_on && formatter(t.locale, { country: ctx.country }).date(m.meter_read_on)].filter(Boolean).join(" · ");
      return {
        // OK'd tomorrow, it's still for the day it was asked, and in the words it will be kept in.
        date: row.done_on,
        title: row.title ?? undefined,
        notes: row.notes ?? undefined,
        ...(a.kind === "service" && { schedule: plan?.name ?? null }),
        ...(a.reading !== undefined && last && { last_reading: last }),
        ...(a.cost !== undefined && { expense_category: t("Equipment upkeep") }),
      };
    },
    run: async (ctx, a) => {
      const { m, plan, row, id, saved } = await plannedLog(ctx, a);
      const log = saved ?? { ...(await one(ctx.db.from("equipment_logs").insert({ ...(id && { id }), ...row }).select("id").single(), "The log")), expense_id: null };
      let expense = log.expense_id;
      if (a.cost !== undefined && !expense) {
        expense = await addCost(ctx, a, { ...row, id: log.id }, m).catch(async (error: Error) => {
          // Both or neither: the work isn't kept without the cost it was said with.
          const { data: undone } = await ctx.db.from("equipment_logs").delete().eq("company_id", ctx.companyId).eq("id", log.id).select("id");
          throw new Error(`${undone?.length ? "Nothing was saved." : "The work was saved, but its cost wasn't. Don't log the work again."} ${error.message}`);
        });
        const { error } = await ctx.db.from("equipment_logs").update({ expense_id: expense }).eq("company_id", ctx.companyId).eq("id", log.id);
        if (error) throw new Error("The work and its cost were both saved, but the cost doesn't show on the work. Don't log either again.");
      }
      const [due] = plan ? ((await rows(ctx.db.from("equipment_due").select(DUE).eq("company_id", ctx.companyId).eq("plan_id", plan.id))) as Due[]) : [];
      return {
        saved: true, equipment: m.name, kind: a.kind, title: row.title, date: row.done_on, reading: formatMeter(row.meter_reading, m.meter) || null,
        ...(due && { next: { schedule: due.name, when: dueSummary(due), next_due_on: due.next_due_on, next_due_at: formatMeter(due.next_due_meter, m.meter) || null } }),
        ...(expense && { cost: { expense_id: expense, amount: cents(a.cost ?? 0), category: "Equipment upkeep", to_pay_back: a.to_pay_back ?? false } }),
      };
    },
  }),

  save_equipment: tool({
    description:
      "Add one of the business's machines, or change one: its details, the crew it's with, its status (in the shop, retired), or its tags, inspection sticker or other paperwork when renewed. A new one gets the usual maintenance schedules for its kind. Its purchase price, photos and schedules are changed on its page. For work done or a reading use log_equipment.",
    input: machineInput,
    area: "stock",
    beta: true,
    pin: async (ctx, a) => {
      const plan = await plannedMachine(ctx, a);
      const dates = formatter(translator(ctx.locale).locale, { country: ctx.country });
      if (!plan.now) return { tracks: plan.row.meter, status: plan.row.status, ...(plan.plans.length && { maintenance_schedules: plan.plans.map((p) => p.name) }) };
      if (a.paperwork) return plan.paper?.expires_on ? { good_through_now: dates.date(plan.paper.expires_on) } : {};
      const leaving = a.status !== undefined && a.status !== "active" && plan.now.status === "active" ? await bookedOn(ctx, plan.now.id) : null;
      return leaving?.total ? { still_booked_on: [...leaving.visits.map((v) => `${v.title} · ${dates.day(v.scheduled_on!)}`), ...(leaving.total > leaving.visits.length ? [`+${leaving.total - leaving.visits.length}`] : [])] } : {};
    },
    run: async (ctx, a) => {
      const plan = await plannedMachine(ctx, a);
      if (!plan.now) {
        const made = { saved: true, name: plan.row.name, status: STATUS[plan.row.status], maintenance_schedules: plan.plans.map((p) => `${p.name}: ${describeInterval(p, plan.row.meter).toLowerCase()}`) };
        if (plan.saved) return { equipment_id: plan.id, ...made };
        const { id } = await one(ctx.db.from("equipment").insert({ ...(plan.id && { id: plan.id }), ...plan.row }).select("id").single(), "The machine");
        try {
          if (plan.plans.length) await rows(ctx.db.from("equipment_plans").insert(plan.plans.map((p) => ({ company_id: ctx.companyId, equipment_id: id, ...p }))).select("id"));
          if (a.paperwork) await rows(ctx.db.from("equipment_documents").insert({ ...paperRow(ctx, a.paperwork), equipment_id: id }).select("id"));
        } catch (error) {
          // All of it or none: its schedules and paperwork go with it.
          const { data: undone } = await ctx.db.from("equipment").delete().eq("company_id", ctx.companyId).eq("id", id).select("id");
          throw new Error(`${undone?.length ? "Nothing was added." : "The machine was added, but not all of its schedules or paperwork. Don't add it again."} ${error instanceof Error ? error.message : ""}`.trim());
        }
        return { equipment_id: id, ...made, ...(a.paperwork && { paperwork: documentLabel(a.paperwork.kind, a.paperwork.name), good_through: a.paperwork.good_through }) };
      }
      const { now, fields } = plan;
      if (a.paperwork) {
        const { good_through, notes } = a.paperwork;
        if (plan.paper) {
          // The Renew button's own function: the new date, and a line in the machine's log.
          const { error } = await ctx.db.rpc("renew_equipment_document", { p_document: plan.paper.id, p_expires_on: good_through as string, ...(notes && { p_notes: notes }) });
          if (error) throw new Error(friendly(error.message));
        } else await rows(ctx.db.from("equipment_documents").insert({ ...paperRow(ctx, a.paperwork), equipment_id: now.id }).select("id"));
        return { saved: true, equipment_id: now.id, name: now.name, paperwork: documentLabel(a.paperwork.kind, a.paperwork.name), good_through, ...(plan.paper && { was_good_through: plan.paper.expires_on }) };
      }
      await changed(ctx.db.from("equipment").update(fields).eq("company_id", ctx.companyId).eq("id", now.id).select("id"), "That machine");
      const booked = a.status !== undefined && a.status !== "active" ? await bookedOn(ctx, now.id) : null;
      return {
        saved: true, equipment_id: now.id, name: a.name ?? now.name, changed: Object.keys(fields),
        // Taking it off them is a change of its own.
        ...(booked?.total && { still_booked_on: booked.visits.map((v) => ({ visit_id: v.id, title: v.title, date: v.scheduled_on })), still_booked_in_all: booked.total }),
      };
    },
  }),

  book_equipment: tool({
    description:
      "Put machines on a visit, or take them off (take_off), leaving the rest of the visit alone. It warns when one is on another visit then, is in the shop or has paperwork run out. Look for a free one with list_equipment free_on.",
    input: z.object({
      visit_id: z.uuid().describe("From get_schedule."),
      equipment_ids: z.array(z.uuid()).min(1).max(20).describe("From list_equipment."),
      take_off: z.boolean().optional(),
      ...companyArg,
    }),
    area: "schedule",
    beta: true,
    pin: async (ctx, a) => {
      const { warnings } = await plannedBooking(ctx, a);
      return warnings.length ? { warnings } : {};
    },
    run: async (ctx, a) => {
      const { visit, wanted, warnings } = await plannedBooking(ctx, a);
      await updateVisit(scopeOf(ctx), visit.id, { equipment_ids: wanted });
      const names = wanted.length ? await rows(ctx.db.from("equipment").select("id, name").eq("company_id", ctx.companyId).in("id", wanted).order("name").order("id")) : [];
      return { saved: true, visit: visit.title, date: visit.scheduled_on, time: at(ctx, visit), equipment_on_it: names.map((e) => e.name), ...(warnings.length && { warnings }) };
    },
  }),
} satisfies Record<string, AnyTool>;

const paperRow = (ctx: ToolContext, p: NonNullable<MachineArgs["paperwork"]>) => ({ company_id: ctx.companyId, kind: p.kind, name: p.kind === "other" ? p.name! : null, expires_on: p.good_through, notes: p.notes || null });

/** The machines a visit will have, and what to watch out for with the ones going on. */
async function plannedBooking(ctx: ToolContext, a: { visit_id: string; equipment_ids: string[]; take_off?: boolean }) {
  // As the database has it: anyone who schedules, and a crew lead without Schedule their own crew's visits.
  if (ctx.role !== "crew_lead") requireRole(ctx, DISPATCH, "schedule");
  const [visit] = await lookAtVisits(scopeOf(ctx), (q) => q.eq("id", a.visit_id));
  if (!visit) throw new Error("That visit not found (or you can't see it).");
  if (!roleAllows(ctx, DISPATCH, "schedule") && !(visit.crew_id && (await myCrews(ctx)).ids.has(visit.crew_id))) throw new Error("You can change your own crew's visits. Ask the office for this one.");
  if (visit.status === "cancelled") throw new Error("That visit was cancelled.");
  const machines = await rows(ctx.db.from("equipment").select("id, name, status").eq("company_id", ctx.companyId).in("id", a.equipment_ids).order("name").order("id"));
  if (machines.length < new Set(a.equipment_ids).size) throw new Error("One of those machines isn't there. list_equipment has the ones there are.");
  const on = visit.equipment.map((e) => e.equipment_id);
  const named = (list: typeof machines) => list.map((m) => m.name).join(", ");
  if (a.take_off) {
    const off = machines.filter((m) => on.includes(m.id));
    if (!off.length) throw new Error(`${named(machines)}: not on that visit, so there's nothing to take off.`);
    return { visit, wanted: on.filter((id) => !off.some((m) => m.id === id)), warnings: [] };
  }
  const retired = machines.filter((m) => m.status === "retired");
  if (retired.length) throw new Error(`${named(retired)}: retired, so it can't be booked. Put it back in service first with save_equipment, or pick another.`);
  const adding = machines.filter((m) => !on.includes(m.id));
  if (!adding.length) throw new Error(`${named(machines)}: already on that visit.`);
  const t = translator(ctx.locale);
  // Only what the machines bring: who's on the visit and where it is stay as they are.
  const busy =
    visit.scheduled_on && (OPEN as readonly string[]).includes(visit.status)
      ? await visitWarnings(scopeOf(ctx), [{ ...asPlanned(visit), crew_id: null, job_id: null, property_id: null, assignees: [], equipment: adding.map((m) => ({ equipment_id: m.id })) }], [], ctx.locale)
      : [];
  return { visit, wanted: [...on, ...adding.map((m) => m.id)], warnings: [...adding.filter((m) => m.status === "in_shop").map((m) => t("{equipment} is in the shop.", { equipment: m.name })), ...busy] };
}
