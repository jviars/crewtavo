/** Tavo and the Snow app: what is coming and who gets plowed, scheduling a storm, and its record. */
import { createHash } from "node:crypto";
import { clockText, inchesText, localDate, OFFICE, seesInvoices, snowBands, snowPlan, snowTierPrice, standardTiers, WEATHER_SOURCE_LABELS, type SnowPlan } from "@crewtavo/core";
import { andList } from "@crewtavo/core/andList";
import { formatter } from "@crewtavo/core/format";
import { translator, type Translate } from "@crewtavo/core/i18n";
import { visitPrice } from "@crewtavo/core/promos";
import { z } from "zod";
import { settingsAs } from "../lib/companySettings";
import { adminClient } from "../lib/supabase";
import { scheduleStorm, snowForecast, snowSites, stormHeard, stormPlan, tiersOf, type SnowCustomer, type StormDay } from "../services/snow";
import { all, byIds, jobMatches } from "./jobs";
import { companyArg, one, requireArea, requireRole, rows, tool, type AnyTool, type ToolContext } from "./tool";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.");
/** What the AI reads is in English; only a card (a tool's pin) is in the person's language. */
const EN = translator("en");
/** Fingerprint of what a card said, checked again as it runs. A list item's `version` isn't shown on the card (services/assistantChat.ts changeDetails). */
const seenInput = z.array(z.object({ version: z.string() })).optional().describe("Leave out: Crewtavo fills it in.");
const seenOf = (facts: unknown) => [{ version: createHash("sha256").update(JSON.stringify(facts)).digest("hex").slice(0, 16) }];
const changedSince = (seen: Array<{ version: string }> | undefined, facts: unknown) => seen !== undefined && seen[0]?.version !== seenOf(facts)[0]!.version;

/** Who has the Snow page (apps/web nav.ts), with the app installed. The business's settings, since every tool here needs some. */
async function snowOn(ctx: ToolContext) {
  requireRole(ctx, OFFICE, "schedule");
  const settings = await settingsAs(ctx.db, ctx.companyId);
  if (settings.snow_app?.enabled !== true) throw new Error("The Snow app is off for this business, so there are no snow customers or storms here. An owner or admin turns it on under Apps → Crewtavo - Snow.");
  return settings;
}

// ----- Words ------------------------------------------------------------------------------------
const depth = (n: number, t: Translate) => (t.locale === "en" ? inchesText(n) : t("{amount} in", { amount: String(Math.round(n * 10) / 10), context: "snow" }));
const work = (plan: SnowPlan, t: Translate) => (plan.kind === "salt" ? t("Salt run") : plan.pushes > 1 ? t("Plow, {count} pushes", { count: plan.pushes }) : t("Plow"));
type Named = { job: { title: string; client: { display_name: string } | null; property: { line1: string; city: string | null } | null } };
const nameOf = (s: Named) => [s.job.client?.display_name ?? s.job.title, s.job.property?.line1].filter(Boolean).join(", ");
/** jobs.ts's look-up by words, for a job that has no number yet too. */
const matches = (words: string, job: Omit<Parameters<typeof jobMatches>[1], "number"> & { number: number | null }) => jobMatches(words, { ...job, number: job.number ?? -1 });
const time = (clear: string, ctx: ToolContext, t: Translate) => {
  const [hour = 0, minute = 0] = clear.split(":").map(Number);
  return t.locale === "en" ? clockText(clear, ctx.country) : formatter(t.locale, { country: ctx.country }).clock(hour, minute);
};
async function moneyWords(ctx: ToolContext) {
  const company = await one(ctx.db.from("companies").select("currency").eq("id", ctx.companyId).maybeSingle(), "Your company");
  return (amount: number, t: Translate) => formatter(t.locale, { currency: company.currency }).moneyCents(amount);
}

/** These people as the Snow page names them: a sub's with their business. The names of subs' businesses are read with the server's key, as its team list does (routes/account.ts /team). */
async function namesOf(ctx: ToolContext, ids: Iterable<string>): Promise<(id: string) => string> {
  const wanted = [...new Set(ids)];
  const [people, members] = await Promise.all([
    byIds(wanted, (some) => rows(ctx.db.from("profiles").select("user_id, full_name").in("user_id", some))),
    byIds(wanted, (some) => rows(ctx.db.from("memberships").select("user_id, subcontractor_id").eq("company_id", ctx.companyId).in("user_id", some))),
  ]);
  const subIds = [...new Set(members.map((m) => m.subcontractor_id).filter((id): id is string => Boolean(id)))];
  const businesses = new Map((await byIds(subIds, (some) => rows(adminClient(ctx.env).from("subcontractors").select("id, name").eq("company_id", ctx.companyId).in("id", some)))).map((s) => [s.id, s.name]));
  const names = new Map(people.map((p) => [p.user_id, p.full_name || "Someone"]));
  const subs = new Map(members.flatMap((m) => (m.subcontractor_id ? [[m.user_id, businesses.get(m.subcontractor_id)] as const] : [])));
  return (id) => `${names.get(id) ?? "Someone"}${subs.get(id) ? ` (${subs.get(id)})` : ""}`;
}

// ----- A storm ----------------------------------------------------------------------------------
interface Standing {
  site: SnowCustomer;
  inches: number | null;
  plan: SnowPlan | null;
  /** Visits it has for this storm already, and how many more scheduling it makes. */
  has: number;
  more: number;
  /** It has never had a visit for this storm, so a customer who's told would be now. */
  first: boolean;
  /** What it was measured at, for today's storm: it sets the price before the forecast does. */
  measured: number | null;
}

/** The order the Snow page keeps (apps/web StormBoard.tsx inOrder). */
const inOrder = (a: SnowCustomer, b: SnowCustomer) =>
  a.priority - b.priority || (a.clear_by ?? "99").localeCompare(b.clear_by ?? "99") || nameOf(a).localeCompare(nameOf(b)) || a.job_id.localeCompare(b.job_id);

/** Where each customer stands for the storm of a day: the Snow page's rule (apps/web storm.ts standingOf), with the visits counted as public.snow_schedule counts them, so what a card says is what it makes. */
async function standings(ctx: ToolContext, day: string, sites: SnowCustomer[], inches: Record<string, number | null>): Promise<Standing[]> {
  const [events, booked, visits] = await Promise.all([
    all((f, t) => ctx.db.from("snow_events").select("job_id, pushes, actual_in").eq("company_id", ctx.companyId).eq("snow_date", day).order("job_id").range(f, t)),
    all((f, t) => ctx.db.from("snow_visits").select("job_id, visit:visits!inner(status)").eq("company_id", ctx.companyId).eq("snow_date", day).order("visit_id").range(f, t)),
    all((f, t) => ctx.db.from("visits").select("job_id").eq("company_id", ctx.companyId).eq("scheduled_on", day).neq("status", "cancelled").not("job_id", "is", null).order("id").range(f, t)),
  ]);
  const logged = new Map(events.map((e) => [e.job_id, e]));
  const there = new Set(visits.map((v) => v.job_id));
  return [...sites].sort(inOrder).map((site) => {
    const depthIn = site.paused ? null : (inches[site.job_id] ?? null);
    const plan = snowPlan(site.rules, depthIn);
    const own = booked.filter((b) => b.job_id === site.job_id);
    const has = Math.max(own.filter((b) => b.visit.status !== "cancelled").length, there.has(site.job_id) ? 1 : 0);
    const event = logged.get(site.job_id);
    return { site, inches: depthIn, plan, has, more: plan && has < plan.pushes ? Math.max(event?.pushes ?? 0, plan.pushes) - has : 0, first: !own.length, measured: event?.actual_in == null ? null : Number(event.actual_in) };
  });
}

/** Why the storm leaves a customer alone, as its row on the Snow page says it. */
function whyNot(s: Standing, t: Translate): string {
  if (s.site.paused) return t("Not checked while the job is paused");
  if (!s.site.place) return t("No map location");
  if (s.inches == null) return t("No forecast right now");
  if (!s.plan) return t("{forecast} forecast against a trigger of {trigger}", { forecast: depth(s.inches, t), trigger: depth(s.site.rules.salt_trigger_in ?? s.site.rules.trigger_in, t) });
  return t("Scheduled");
}

/**
 * Who a storm at each of these customers goes to (public.snow_recipients, which only the server
 * calls: the people it tells and puts on the visits), and what the subs asked about that day said.
 * The ids are ones the person's own look-up gave.
 */
async function stormPeople(ctx: ToolContext, day: string, jobIds: string[]) {
  const admin = adminClient(ctx.env);
  const [people, asked] = await Promise.all([
    byIds(jobIds, (some) => all((f, t) => admin.rpc("snow_recipients", { p_jobs: some }).is("office", false).order("job_id").order("user_id").range(f, t))),
    all((f, t) => ctx.db.from("snow_availability").select("user_id, can").eq("company_id", ctx.companyId).eq("snow_date", day).order("user_id").range(f, t)),
  ]);
  const on = new Map<string, string[]>();
  for (const p of people) if (!p.office) on.set(p.job_id, [...(on.get(p.job_id) ?? []), p.user_id].sort());
  return { on, answers: new Map(asked.map((a) => [a.user_id, a.can])), name: await namesOf(ctx, [...people.map((p) => p.user_id), ...asked.map((a) => a.user_id)]) };
}
/** What someone who was asked said; nothing for someone who wasn't: the business's own people are told, not asked. */
const said = (answers: Map<string, boolean | null>, id: string, t: Translate) => (!answers.has(id) ? "" : ` · ${answers.get(id) == null ? t("no answer yet") : answers.get(id) ? t("can go") : t("can't go")}`);

/** The storm to schedule, worked out fresh each time: once for the card, and again as it runs, which must find the same. */
async function stormToMake(ctx: ToolContext, a: { day: StormDay; job_ids?: string[] | undefined }) {
  await snowOn(ctx);
  const everyone = await snowSites(ctx);
  const wanted = a.job_ids ? new Set(a.job_ids) : null;
  const picked = wanted ? everyone.filter((s) => wanted.has(s.job_id)) : everyone;
  if (!picked.length) throw new Error(wanted ? "None of those jobs is a snow customer (or they're no longer active). snow_overview lists the snow customers." : "There are no snow customers yet. save_snow_customer makes a client's job one.");
  const { date: day, inches, plan } = await stormPlan(ctx, a.day, picked);
  const found = await standings(ctx, day, picked, inches);
  const due = found.filter((s) => s.more > 0);
  // Everyone named that isn't due is accounted for; otherwise only those nobody could check.
  const left = found.filter((s) => !s.more && (wanted || (!s.site.paused && s.inches == null)));
  const unknown = wanted ? wanted.size - picked.length : 0;
  if (!due.length) {
    if (found.every((s) => s.inches == null) && found.some((s) => s.site.place && !s.site.paused)) throw new Error("The forecast couldn't be loaded right now, so there's nothing to schedule by. Try again in a minute.");
    const why = (wanted ? found : left).slice(0, 10).map((s) => `${nameOf(s.site)}: ${whyNot(s, EN)}`);
    throw new Error(`Nothing to schedule for ${a.day} (${day}): the forecast doesn't call for anyone, or they're all scheduled.${why.length ? ` ${why.join("; ")}.` : ""}`);
  }
  const people = await stormPeople(ctx, day, due.map((s) => s.site.job_id));
  const heard = await stormHeard(
    ctx,
    localDate(new Date(), ctx.timezone),
    day,
    due.map((s) => ({ job_id: s.site.job_id, client_id: s.site.job.client_id, job_kind: s.site.job.kind, tell_client: s.site.tell_client, visits: s.more, first: s.first })),
  );
  const price = (s: Standing) => snowTierPrice(tiersOf(s.site.tiers), s.measured ?? s.inches!);
  // The depth itself isn't here: a forecast that moves a tenth but makes the same visits, for the same people at the same price, is the storm the card showed.
  const facts = [day, due.map((s) => [s.site.job_id, s.plan!.kind, s.more, price(s), (people.on.get(s.site.job_id) ?? []).map((id) => [id, people.answers.get(id)]), heard.get(s.site.job_id)])];
  const works = new Set(due.map((s) => s.site.job_id));
  return { day, due, left, unknown, people, heard, price, facts, plan: plan.filter((p) => works.has(p.job_id)) };
}

/** What scheduling it does, for its card (in the reader's language) and its answer. */
async function stormFacts(ctx: ToolContext, storm: Awaited<ReturnType<typeof stormToMake>>, t: Translate) {
  const { due, people, heard } = storm;
  const money = seesInvoices(ctx.role, ctx.permissions) ? await moneyWords(ctx) : null;
  const line = (s: Standing) => {
    const price = money && storm.price(s);
    return `${nameOf(s.site)}: ${[depth(s.inches!, t), work(s.plan!, t), t.plural(s.more, { one: "{count} visit", other: "{count} visits" }), price != null && t("storm price {price}", { price: money!(price, t) })].filter(Boolean).join(", ")}`;
  };
  // A crew by its name with who's on it, then the people listed beside one, each with their answer.
  const crews = new Map<string, Set<string>>();
  const listed = new Set<string>();
  for (const { site } of due) {
    const extra = new Set(site.people.map((p) => p.user_id));
    for (const id of people.on.get(site.job_id) ?? []) {
      if (extra.has(id) || !site.job.crew) listed.add(id);
      else crews.set(site.job.crew.name, (crews.get(site.job.crew.name) ?? new Set()).add(id));
    }
  }
  const nobody = due.filter((s) => !people.on.get(s.site.job_id)?.length);
  const going = new Set([...people.on.values()].flat());
  const warnings = [
    nobody.length && t("Nobody is assigned to {customers}, so nobody is told to go.", { customers: andList(nobody.map((s) => nameOf(s.site)), t) }),
    ...[...going].filter((id) => people.answers.get(id) === false).map((id) => t("{name} said they can't go out.", { name: people.name(id) })),
  ].filter((w): w is string => Boolean(w));
  const told = due.flatMap((s) => {
    const how = heard.get(s.site.job_id);
    if (!how) return [];
    const ways = andList(how.ways.map((way) => (way === "email" ? t("email", { context: "channel" }) : t("text", { context: "channel" }))), t);
    return [`${nameOf(s.site)}: ${ways}${how.messages > 1 ? `, ${t.plural(how.messages, { one: "{count} message", other: "{count} messages" })}` : ""}`];
  });
  const left = [...storm.left.map((s) => `${nameOf(s.site)}: ${whyNot(s, t)}`), ...(storm.unknown ? [t.plural(storm.unknown, { one: "{count} job that isn't a snow customer", other: "{count} jobs that aren't snow customers" })] : [])];
  // A card shows the first fifty of a long list, so one too long to count at a glance starts with how many.
  const counted = (lines: string[]) => (lines.length > 10 ? [t.plural(lines.length, { one: "{count} snow customer", other: "{count} snow customers" }), ...lines] : lines);
  return {
    customers: counted(due.map(line)),
    visits: due.reduce((n, s) => n + s.more, 0),
    people_told: [...[...crews].map(([crew, ids]) => `${crew}: ${[...ids].map((id) => `${people.name(id)}${said(people.answers, id, t)}`).join(", ")}`), ...[...listed].map((id) => `${people.name(id)}${said(people.answers, id, t)}`)],
    clients_told: told.length ? counted(told) : t("Nobody: no message of the business's would reach them"),
    ...(warnings.length && { warnings }),
    ...(left.length && { left_out: left }),
  };
}

// ----- The season -------------------------------------------------------------------------------
/** A snow season runs July to June (apps/web StormLog.tsx seasonStart). */
const seasonStart = (today: string) => Number(today.slice(0, 4)) - (Number(today.slice(5, 7)) >= 7 ? 0 : 1);
const LOG =
  "job_id, snow_date, kind, forecast_in, actual_in, actual_by, pushes, job:jobs!inner(number, title, client:clients(display_name, company_name), property:properties(line1, city), financials:job_financials(contract_total)), visits:snow_visits(visit:visits(id, title, status, invoice_id, created_at))";
const readStorms = (ctx: ToolContext, from: string, to: string) =>
  all((f, t) => ctx.db.from("snow_events").select(LOG).eq("company_id", ctx.companyId).gte("snow_date", from).lt("snow_date", to).order("snow_date", { ascending: false }).order("job_id").range(f, t));
type Storm = Awaited<ReturnType<typeof readStorms>>[number];
const visitsOf = (e: Storm) => e.visits.flatMap((v) => (v.visit && v.visit.status !== "cancelled" ? [v.visit] : []));
/** The visits' own prices (public.visit_prices, which answers the office with Invoices and payments and nobody else). */
async function visitPrices(ctx: ToolContext, ids: string[]): Promise<Map<string, number | null>> {
  const prices = new Map<string, number | null>();
  for (let i = 0; i < ids.length; i += 500) for (const p of await rows(ctx.db.rpc("visit_prices", { p_visits: ids.slice(i, i + 500) }))) prices.set(p.id, p.price == null ? null : Number(p.price));
  return prices;
}
/** What a visit bills: its own price (a storm priced by depth), or the job's lines (apps/web StormLog.tsx charge). */
const charge = (e: Storm, prices: Map<string, number | null>, id: string) => prices.get(id) ?? Number(e.job.financials?.contract_total ?? 0);
const cents = (n: number) => Math.round(n * 100) / 100;

const NO_MONEY = "What storms bill is left out: this person's role doesn't see invoices.";

/** The storms of a season by customer, and storm by storm once it's down to a few customers. The sums are the Snow page's Season tab's (apps/web StormLog.tsx). */
async function seasonSoFar(ctx: ToolContext, a: { season?: "this" | "last" | undefined; customer?: string | undefined; limit: number; offset: number }) {
  const year = seasonStart(localDate(new Date(), ctx.timezone)) - (a.season === "last" ? 1 : 0);
  const storms = (await readStorms(ctx, `${year}-07-01`, `${year + 1}-07-01`)).filter((e) => !a.customer || matches(a.customer, e.job));
  const money = seesInvoices(ctx.role, ctx.permissions);
  const prices = money ? await visitPrices(ctx, storms.flatMap((e) => visitsOf(e).map((v) => v.id))) : new Map<string, number | null>();
  const figures = (mine: Storm[]) => {
    const done = mine.flatMap((e) => visitsOf(e).filter((v) => v.status === "completed").map((v) => ({ bills: charge(e, prices, v.id), open: !v.invoice_id, salt: e.kind === "salt" })));
    const salted = done.filter((v) => v.salt).length;
    const sum = (list: typeof done) => cents(list.reduce((n, v) => n + v.bills, 0));
    return { plowed: done.length - salted, salted, ...(money && { comes_to: sum(done), not_invoiced_yet: sum(done.filter((v) => v.open)) }) };
  };
  const byJob = new Map<string, Storm[]>();
  for (const e of storms) byJob.set(e.job_id, [...(byJob.get(e.job_id) ?? []), e]);
  const customers = [...byJob].map(([job_id, mine]) => ({ customer: nameOf(mine[0]!), job_id, storms: mine.length, snow_in: cents(mine.reduce((n, e) => n + Number(e.actual_in ?? e.forecast_in ?? 0), 0)), ...figures(mine) })).sort((x, y) => x.customer.localeCompare(y.customer) || x.job_id.localeCompare(y.job_id));
  const shown = customers.slice(a.offset, a.offset + a.limit);
  const next = a.offset + shown.length;
  return {
    from: `${year}-07-01`,
    storm_days: new Set(storms.map((e) => e.snow_date)).size,
    ...figures(storms),
    customers: shown,
    total: customers.length,
    next_offset: shown.length && next < customers.length ? next : null,
    ...(customers.length && customers.length <= 3
      ? {
          storms: storms.map((e) => {
            const [visits, done] = [visitsOf(e), visitsOf(e).filter((v) => v.status === "completed")];
            return {
              date: e.snow_date,
              ...(customers.length > 1 && { customer: nameOf(e) }),
              work: e.kind,
              forecast_in: e.forecast_in,
              fell_in: e.actual_in,
              ...(e.actual_in != null && { fell_is: e.actual_by ? "measured by the office" : "the forecast's estimate" }),
              visits: visits.length ? `${done.length} of ${visits.length} done` : "none scheduled",
              ...(money && done.length && { comes_to: cents(done.reduce((n, v) => n + charge(e, prices, v.id), 0)), invoiced: done.every((v) => v.invoice_id) }),
              ...(money && e.actual_by == null && done.some((v) => prices.get(v.id) != null && !v.invoice_id) && { priced_on: "an estimate: record what was measured (save_snowfall) before it's invoiced" }),
            };
          }),
        }
      : customers.length ? { note: "customer narrows it down to one customer's storms, one by one." } : {}),
    ...(money ? { money: "Before tax, for the visits done." } : { money: NO_MONEY }),
  };
}

// ----- What fell --------------------------------------------------------------------------------
/** The storm a depth is for, and what saving it does to what its visits bill, as private.snow_price works it out. */
async function snowfall(ctx: ToolContext, a: { job_id: string; date: string; inches: number | null }) {
  await snowOn(ctx);
  if (a.date > localDate(new Date(), ctx.timezone)) throw new Error(`The storm of ${a.date} isn't over, so there's nothing measured to record yet. A storm is dated by the day it ends: snow from 6pm counts for the next day.`);
  const event: Storm | undefined = (await rows(ctx.db.from("snow_events").select(LOG).eq("company_id", ctx.companyId).eq("job_id", a.job_id).eq("snow_date", a.date)))[0];
  if (!event) {
    const latest = await rows(ctx.db.from("snow_events").select("snow_date").eq("company_id", ctx.companyId).eq("job_id", a.job_id).order("snow_date", { ascending: false }).limit(5));
    throw new Error(`There's no storm in the log for that job on ${a.date}. ${latest.length ? `Its latest: ${latest.map((e) => e.snow_date).join(", ")}.` : "It has none at all: a storm goes in the log when its people are told about it, or when it's scheduled."} A storm is dated by the day it ends: snow from 6pm counts for the next day.`);
  }
  const inches = a.inches == null ? null : cents(a.inches);
  const was = event.actual_in == null ? null : Number(event.actual_in);
  if (was === inches) throw new Error(inches == null ? "Nothing is down as measured for that storm already." : `That storm is already down as ${inchesText(inches)}${event.actual_by ? "" : ", from the forecast's estimate"}, so nothing changes.`);
  const site = (await rows(ctx.db.from("snow_sites").select("tiers").eq("company_id", ctx.companyId).eq("job_id", a.job_id)))[0];
  const tiers = tiersOf(site?.tiers);
  const goesBy = inches ?? (event.forecast_in == null ? null : Number(event.forecast_in));
  // The storm's price goes on its first visit, and the rest are included in it.
  const visits = visitsOf(event).sort((x, y) => x.created_at.localeCompare(y.created_at) || x.title.localeCompare(y.title) || x.id.localeCompare(y.id));
  const open = visits.filter((v) => !v.invoice_id);
  const reprices = tiers.length > 0 && goesBy != null && open.length > 0;
  const money = seesInvoices(ctx.role, ctx.permissions);
  const prices = money ? await visitPrices(ctx, visits.map((v) => v.id)) : null;
  const bills = open.map((v) => {
    const before = prices ? charge(event, prices, v.id) : 0;
    return { id: v.id, done: v.status === "completed", before, after: reprices ? (v.id === visits[0]!.id ? snowTierPrice(tiers, goesBy)! : 0) : before };
  });
  const moved = bills.filter((b) => b.before !== b.after);
  const total = (key: "before" | "after") => cents(bills.reduce((n, b) => n + b[key], 0));
  // Autopay bills a job's finished visits at the price they have when the charge is made (public.autopay_bill).
  // Someone who doesn't see invoices is told there's a charge too, and not what it's for: only the server can look it up for them.
  const bearsOn = money ? moved.some((b) => b.done) : reprices && open.some((v) => v.status === "completed");
  const charges = bearsOn ? await rows(adminClient(ctx.env).from("autopay_charges").select("status").eq("company_id", ctx.companyId).eq("job_id", a.job_id).in("status", ["waiting", "charging"]).is("invoice_id", null).limit(10)) : [];
  if (charges.some((c) => c.status === "charging")) throw new Error("This job is being charged automatically right now, so what its storm bills can't change. Try again in a few minutes.");
  if (reprices) requireArea(ctx, "prices");
  return { event, inches, was, reprices, open, billed: visits.length - open.length, moved, before: total("before"), after: total("after"), money, waiting: charges.length > 0, facts: [was, event.forecast_in, reprices, visits.length, open.map((v) => v.id), total("before"), total("after"), charges.length > 0] };
}
const chargeWaits = (f: Awaited<ReturnType<typeof snowfall>>, t: Translate) =>
  f.money ? t("A card charge is waiting on this job, and it will be for the new amount.") : t("A card charge is waiting on this job, and it will be for what the storm comes to at this depth.");
/** What was down before, and whose figure it is, as the Season tab says it. */
const depthBefore = (f: Awaited<ReturnType<typeof snowfall>>, t: Translate) => (f.was == null ? t("Not known yet") : `${depth(f.was, t)}, ${f.event.actual_by ? t("As the office wrote it") : t("The forecast's estimate")}`);

// ----- A snow customer --------------------------------------------------------------------------
const PRIORITIES = ["first", "normal", "after_the_others"] as const;
const depthInput = z.number().positive().max(48);
const customerInput = z.object({
  job_id: z.uuid().describe("The client's job that's plowed. An active one; create_job makes one."),
  plow_at: depthInput.optional().describe("Inches forecast that send the plow. Needed for a new one."),
  salt_at: depthInput.nullable().optional().describe("Inches that send only the salt: less than plow_at. null: no salting."),
  again_every: depthInput.nullable().optional().describe("Another push for every this many inches past plow_at. null: one push a storm."),
  clear_by: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use 24-hour HH:MM.").nullable().optional(),
  priority: z.enum(PRIORITIES).optional(),
  tell_client: z.boolean().optional().describe("The client gets a message when a storm is scheduled and when each snow visit is done."),
  user_ids: z.array(z.uuid()).max(100).optional().describe("Everyone who should be on it besides the job's crew (subs too, who are asked if they can go out): anyone left out comes off."),
  storm_prices: z.array(z.object({ up_to_inches: z.number().positive().max(100).nullable().optional().describe("Leave out on one, for anything deeper."), price: z.number().min(0).max(1_000_000) })).max(8).optional().describe("What a whole storm bills by how much fell, all its pushes included. []: each push bills the job's own lines."),
  standard_prices: z.literal(true).optional().describe("Fill storm_prices from the business's standard."),
  stop: z.literal(true).optional().describe("No longer a snow customer."),
  seen: seenInput,
  ...companyArg,
});
type CustomerArgs = z.infer<typeof customerInput>;
/** The part of a snow_sites row a change saves: only what's different. */
type SiteRow = { trigger_in?: number; salt_trigger_in?: number | null; repeat_in?: number | null; clear_by?: string | null; priority?: number; tell_client?: boolean; tiers?: Array<{ up_to_in: number | null; price: number }> };
const SITE = "trigger_in, salt_trigger_in, repeat_in, clear_by, priority, tell_client, tiers, people:snow_site_people(user_id)";
const readSite = (ctx: ToolContext, jobId: string) => rows(ctx.db.from("snow_sites").select(SITE).eq("company_id", ctx.companyId).eq("job_id", jobId));

/** What a customer change comes to: the row it saves, who goes on and comes off, and what it says now. The checks are the Snow page's (apps/web SnowSiteDialog.tsx). */
async function customerChange(ctx: ToolContext, a: CustomerArgs) {
  const settings = await snowOn(ctx);
  const job = await one(
    ctx.db.from("jobs").select("number, title, status, kind, client_id, paused_at, default_crew_id, client:clients(display_name), property:properties(line1, city, lat, lng), financials:job_financials(contract_total), lines:job_line_items(quantity, unit_price, discount_billing)").eq("company_id", ctx.companyId).eq("id", a.job_id).maybeSingle(),
    "That job",
  );
  const site: Awaited<ReturnType<typeof readSite>>[number] | undefined = (await readSite(ctx, a.job_id))[0];
  const has = site?.people.map((p) => p.user_id).sort() ?? [];
  const facts = [site ? { ...site, people: has } : null];
  const given = Object.entries(a).filter(([key, value]) => value !== undefined && !["job_id", "company_id", "seen", "stop"].includes(key));
  if (a.stop) {
    if (!site) throw new Error("That job isn't a snow customer, so there's nothing to stop.");
    if (given.length) throw new Error("Give stop on its own, or the changes without it.");
    requireArea(ctx, "jobs", true);
    return { id: a.job_id, job, site, settings, facts, row: {} as SiteRow, added: [] as string[], removed: has, people: has };
  }
  if (job.status !== "active") throw new Error("Only an active job can be a snow customer. Make the job active first (update_job), or pick another.");
  if (!site && a.plow_at === undefined) throw new Error("Ask how many inches send the plow there (2 is usual): a new snow customer needs plow_at.");
  for (const n of [a.plow_at, a.salt_at, a.again_every]) if (n != null && Math.abs(n * 10 - Math.round(n * 10)) > 1e-6) throw new Error("Those depths are kept to a tenth of an inch: 0.2 or 0.3, not 0.25. Ask which.");
  if (a.storm_prices && a.standard_prices) throw new Error("Give storm_prices or standard_prices, not both.");

  let tiers: SiteRow["tiers"];
  if (a.storm_prices || a.standard_prices) {
    requireArea(ctx, "prices");
    if (a.standard_prices) {
      const bands = snowBands(settings.snow_storm_prices);
      const push = visitPrice(job.financials?.contract_total, job.lines);
      if (!bands.length) throw new Error("The business has no standard storm prices. They're set on the Snow page (Standard storm prices), or give storm_prices.");
      if (!push) throw new Error("The standard prices are multiples of what one push bills, and this job has no price on its lines yet. Price the job first, or give storm_prices.");
      tiers = standardTiers(bands, push);
    } else {
      tiers = a.storm_prices!.map((p) => ({ up_to_in: p.up_to_inches ?? null, price: cents(p.price) })).sort((x, y) => (x.up_to_in ?? Infinity) - (y.up_to_in ?? Infinity));
      if (tiers.filter((p) => p.up_to_in == null).length > 1) throw new Error("Only one storm price can be left without a depth: the one for anything deeper.");
    }
  }
  // As the row keeps them, so what's the same already is left out of the change.
  const wants: SiteRow = {
    trigger_in: a.plow_at,
    salt_trigger_in: a.salt_at,
    repeat_in: a.again_every,
    clear_by: a.clear_by == null ? a.clear_by : `${a.clear_by}:00`,
    priority: a.priority ? PRIORITIES.indexOf(a.priority) + 1 : undefined,
    tell_client: a.tell_client,
    tiers,
  };
  const now = site && { ...site, trigger_in: Number(site.trigger_in), salt_trigger_in: site.salt_trigger_in == null ? null : Number(site.salt_trigger_in), repeat_in: site.repeat_in == null ? null : Number(site.repeat_in), tiers: tiersOf(site.tiers) };
  const row = Object.fromEntries(Object.entries(wants).filter(([key, value]) => value !== undefined && (!now || JSON.stringify(now[key as keyof SiteRow]) !== JSON.stringify(value)))) as SiteRow;
  const [plow, salt] = [a.plow_at ?? now!.trigger_in, a.salt_at === undefined ? (now?.salt_trigger_in ?? null) : a.salt_at];
  if (salt != null && salt >= plow) throw new Error(`Salting starts at less snow than the plow: it would salt at ${inchesText(salt)} and plow at ${inchesText(plow)}. Ask what both should be.`);

  const people = a.user_ids ? [...new Set(a.user_ids)].sort() : has;
  const added = people.filter((id) => !has.includes(id));
  const removed = has.filter((id) => !people.includes(id));
  if (added.length) {
    const members = new Set((await rows(ctx.db.from("memberships").select("user_id").eq("company_id", ctx.companyId).eq("active", true).in("user_id", added))).map((m) => m.user_id));
    if (added.some((id) => !members.has(id))) throw new Error(`Not on the team, or no longer active: ${added.filter((id) => !members.has(id)).join(", ")}. Use user_ids from list_team; a sub needs a sign-in to be told.`);
  }
  if (site && !Object.keys(row).length && !added.length && !removed.length) throw new Error(given.length ? "It's set that way already, so there's nothing to change." : "Say what to change.");
  return { id: a.job_id, job, site, settings, facts, row, added, removed, people };
}
type CustomerChange = Awaited<ReturnType<typeof customerChange>>;

/** How a snow customer is served now, field by field as the row keeps them, in the Snow page's words. */
async function servedNow(ctx: ToolContext, c: CustomerChange, name: (id: string) => string, t: Translate): Promise<Record<string, string>> {
  const s = c.site!;
  const money = await moneyWords(ctx);
  const tiers = tiersOf(s.tiers);
  return {
    trigger_in: t("Plow at {depth}", { depth: depth(Number(s.trigger_in), t) }),
    salt_trigger_in: s.salt_trigger_in == null ? t("no salting") : t("salt at {depth}", { depth: depth(Number(s.salt_trigger_in), t) }),
    repeat_in: s.repeat_in == null ? t("One push") : t("again every {depth}", { depth: depth(Number(s.repeat_in), t) }),
    clear_by: s.clear_by ? t("Clear by {time}", { time: time(s.clear_by, ctx, t) }) : t("No time it has to be clear by"),
    priority: s.priority === 1 ? t("First priority") : s.priority === 3 ? t("After the others") : t("Normal priority"),
    tell_client: s.tell_client ? t("Customer is told") : t("Customer isn't told"),
    tiers: tiers.length ? tiers.map((p) => `${p.up_to_in == null ? t("Anything deeper") : `${t("Up to")} ${depth(p.up_to_in, t)}`}: ${money(p.price, t)}`).join(", ") : t("The job's price, each push"),
    people: s.people.map((p) => name(p.user_id)).join(", "),
  };
}

/** What to watch out for once it's saved, for the card and the answer. */
async function customerWarnings(ctx: ToolContext, c: CustomerChange, t: Translate): Promise<string[]> {
  const tells = c.row.tell_client === true;
  // The "visit is booked" message goes to any client, once for each visit, and storms that schedule themselves book them with nobody looking.
  const untold = c.settings.snow_auto_schedule === true && (c.site ? c.row.tell_client === false : !tells);
  const today = localDate(new Date(), ctx.timezone);
  const booked = untold && (await stormHeard(ctx, today, today, [{ job_id: c.id, client_id: c.job.client_id, job_kind: c.job.kind, tell_client: false, visits: 1, first: true }])).has(c.id);
  const messages = tells ? await rows(adminClient(ctx.env).from("automation_rules").select("id").eq("company_id", ctx.companyId).in("trigger", ["snow.scheduled", "snow.completed"]).eq("enabled", true).limit(1)) : [];
  return [
    (c.job.property?.lat == null || c.job.property.lng == null) && `${t("{customer} has no map location, so its forecast is never checked.", { customer: nameOf(c) })} ${t("Fix the address on the property.")}`,
    c.job.paused_at && t("Not checked while the job is paused"),
    !c.job.default_crew_id && !c.people.length && t("Nobody is assigned to {customers}, so nobody is told to go.", { customers: nameOf(c) }),
    !c.site && c.settings.snow_auto_schedule === true && t("Storms schedule themselves at this business, so its visits will be made without anyone asking."),
    booked && t("The client still gets the business's message that a visit is booked, for each storm visit."),
    tells && !messages.length && t("The client hears nothing until a snow message is turned on in Automations."),
  ].filter((w): w is string => Boolean(w));
}

export const snowTools = {
  snow_overview: tool({
    description:
      "The Snow app: how much snow is coming at each snow customer (6pm today through tomorrow), who gets plowed or salted at that depth and how many times, what's scheduled for it, who goes and which subs said they can; and today's own storm with day today. With season or customer, also the storms of the season: what fell, visits done and what they come to. For a storm further off, get_weather has the days ahead: give its depth as if_inches for the plow list.",
    input: z.object({
      day: z.enum(["today", "tomorrow"]).default("tomorrow"),
      if_inches: z.number().positive().max(100).optional().describe("Who'd go out at this depth, instead of the forecast."),
      season: z.enum(["this", "last"]).optional().describe("Only the storms of the season (July to June), by customer."),
      customer: z.string().trim().min(1).max(100).optional().describe("Words from a customer's name, street or job: only theirs, however little snow, with how they're set up and each storm this season."),
      limit: z.number().int().min(1).max(100).default(40),
      offset: z.number().int().min(0).default(0),
      ...companyArg,
    }),
    beta: true,
    run: async (ctx, a) => {
      const settings = await snowOn(ctx);
      const season = a.season || a.customer ? await seasonSoFar(ctx, a) : null;
      if (a.season) return { season };
      const everyone = await snowSites(ctx);
      const sites = everyone.filter((s) => !a.customer || matches(a.customer, s.job));
      if (!sites.length) return { total: 0, customers: [], next_offset: null, note: everyone.length ? "No snow customer matches those words." : "There are no snow customers yet. save_snow_customer makes a client's job one.", ...(season?.total && { season }) };

      const forecast = a.if_inches === undefined ? await snowForecast(ctx, sites) : null;
      const today = forecast?.today.date ?? localDate(new Date(), ctx.timezone);
      const day = forecast && a.day === "tomorrow" ? forecast.date : today;
      const depths = !forecast ? Object.fromEntries(sites.map((s) => [s.job_id, a.if_inches!])) : a.day === "today" ? forecast.today.inches : forecast.inches;
      const found = forecast
        ? await standings(ctx, day, sites, depths)
        : [...sites].sort(inOrder).map((site): Standing => ({ site, inches: a.if_inches!, plan: site.paused ? null : snowPlan(site.rules, a.if_inches!), has: 0, more: 0, first: true, measured: null }));
      const called = found.filter((s) => s.plan);
      // Told or scheduled for a storm that's since shrunk, or never checked: the office's to look at, so they're listed too.
      const dropped = (s: Standing) => forecast !== null && !s.plan && s.inches != null && (s.has > 0 || s.site.alerted_on === day);
      const check = found.filter((s) => forecast !== null && !s.plan && (dropped(s) || (!s.site.paused && s.inches == null)));
      const list = a.customer ? found : [...called.filter((s) => s.more), ...check, ...called.filter((s) => !s.more)];
      const shown = list.slice(a.offset, a.offset + a.limit);
      const next = a.offset + shown.length;
      const { on, answers, name } = await stormPeople(ctx, day, [...new Set([...called, ...shown].map((s) => s.site.job_id))]);
      const listed = await namesOf(ctx, shown.flatMap((s) => s.site.people.map((p) => p.user_id)));
      const goes = new Map<string, number>();
      for (const s of called) for (const id of on.get(s.site.job_id) ?? []) goes.set(id, (goes.get(id) ?? 0) + 1);
      const other = forecast && found.filter((s) => !s.site.paused && snowPlan(s.site.rules, (a.day === "today" ? forecast.inches : forecast.today.inches)[s.site.job_id])).length;
      return {
        ...(forecast ? { date: day, counts: a.day === "today" ? "6pm last night to 6pm tonight" : "6pm today through tomorrow", forecast_from: WEATHER_SOURCE_LABELS[forecast.source] } : { if_inches: a.if_inches }),
        ...(forecast?.alerts.length ? { alerts: forecast.alerts.slice(0, 5).map((x) => ({ event: x.event, severity: x.severity, area: x.area.slice(0, 120), ends: x.ends })) } : {}),
        plow: called.filter((s) => s.plan!.kind === "plow").length,
        salt: called.filter((s) => s.plan!.kind === "salt").length,
        ...(forecast && { visits_scheduled: called.reduce((n, s) => n + s.has, 0), visits_to_schedule: called.reduce((n, s) => n + s.more, 0) }),
        not_called: found.filter((s) => !s.plan && !s.site.paused && s.inches != null).length,
        ...(found.some((s) => s.site.paused) && { paused: found.filter((s) => s.site.paused).length }),
        ...(other ? { [a.day === "today" ? "called_for_tomorrow" : "called_for_today"]: other } : {}),
        customers: shown.map((s) => {
          const crew = s.site.job.crew?.name;
          const extra = s.site.people.map((p) => listed(p.user_id));
          return {
            customer: nameOf(s.site),
            job_id: s.site.job_id,
            ...(forecast && { forecast_in: s.inches }),
            ...(s.plan ? { needs: work(s.plan, EN), ...(forecast && { status: s.more ? (s.has ? `${s.has} scheduled, ${s.more} more to schedule` : "to schedule") : "scheduled" }) } : { needs: dropped(s) ? `Nothing now: the forecast dropped after its people were told${s.has ? ` and ${s.has === 1 ? "a visit was" : `${s.has} visits were`} scheduled` : ""}` : forecast || s.site.paused ? whyNot(s, EN) : "Nothing at that depth" }),
            ...(s.site.priority !== 2 && { priority: PRIORITIES[s.site.priority - 1] }),
            ...(s.site.clear_by && { clear_by: s.site.clear_by.slice(0, 5) }),
            ...(crew && { crew }),
            ...(extra.length && { also_on_it: extra }),
            ...(s.plan && !on.get(s.site.job_id)?.length && { nobody_assigned: true }),
            ...(a.customer && { plow_at: s.site.rules.trigger_in, salt_at: s.site.rules.salt_trigger_in, again_every: s.site.rules.repeat_in, client_is_told: s.site.tell_client, storm_prices: tiersOf(s.site.tiers).map((p) => ({ up_to_inches: p.up_to_in, price: p.price })), ...(extra.length && { also_on_it_ids: s.site.people.map((p) => p.user_id) }) }),
          };
        }),
        total: list.length,
        next_offset: shown.length && next < list.length ? next : null,
        ...(called.length && { who_goes: [...goes].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0])).map(([id, n]) => `${name(id)}, ${n} ${n === 1 ? "customer" : "customers"}${forecast ? said(answers, id, EN) : ""}`) }),
        ...(settings.snow_auto_schedule === true && { schedules_itself: "On: visits are made by themselves as people are told." }),
        ...(season && (season.total ? { season } : { season: "No storms logged for them this season." })),
      };
    },
  }),

  schedule_storm: tool({
    description:
      "Schedule the Snow app's storm for tomorrow (or today, for one that's here): makes the plow and salt visits the forecast calls for now at the snow customers due, or only at job_ids, never doubling one that's there. Their crews and subs are told right away, and clients whose messages are on hear it's scheduled. Only today and tomorrow. One job's visit whatever the forecast is create_visit; look first with snow_overview.",
    input: z.object({
      day: z.enum(["today", "tomorrow"]).default("tomorrow"),
      job_ids: z.array(z.uuid()).min(1).max(1000).optional().describe("Only these snow customers."),
      date: date.optional().describe("Leave out: Crewtavo fills it in."),
      seen: seenInput,
      ...companyArg,
    }),
    area: "schedule",
    beta: true,
    // The customers are pinned by id only where they were given: the names are what a person reads.
    pin: async (ctx, a) => {
      const storm = await stormToMake(ctx, a);
      return { date: storm.day, ...(await stormFacts(ctx, storm, translator(ctx.locale))), seen: seenOf(storm.facts) };
    },
    run: async (ctx, a) => {
      const storm = await stormToMake(ctx, a);
      if (a.date && a.date !== storm.day) throw new Error(`That was for ${a.date}, and ${a.day} is ${storm.day} now, so nothing was scheduled. Ask again if they still want it.`);
      if (changedSince(a.seen, storm.facts)) throw new Error("The storm isn't what the card said any more: the forecast, who's on it or who is told has changed. Nothing was scheduled. Ask again, so they see it as it is now.");
      const { visits, ...facts } = await stormFacts(ctx, storm, EN);
      const made = await scheduleStorm(ctx, storm.day, storm.plan);
      return { date: storm.day, visits_made: made, ...facts, ...(made !== visits && { note: `${visits} were due, so some changed in the meantime: look again with snow_overview.` }) };
    },
  }),

  save_snowfall: tool({
    description:
      "Record how many inches were measured at a snow customer for one storm in the log (snow_overview with customer lists them). It takes the place of the forecast's estimate, and where the customer has storm prices it reprices that storm's visits that aren't invoiced yet; ones already on an invoice don't change. null goes back to the forecast's figure.",
    input: z.object({
      job_id: z.uuid(),
      date: date.describe("The storm's day in the log. Snow from 6pm on counts for the next day."),
      inches: z.number().min(0).max(100).nullable(),
      seen: seenInput,
      ...companyArg,
    }),
    area: "schedule",
    beta: true,
    pin: async (ctx, a) => {
      const f = await snowfall(ctx, a);
      const t = translator(ctx.locale);
      const money = f.money ? await moneyWords(ctx) : null;
      return {
        customer: nameOf(f.event),
        inches: f.inches,
        inches_before: depthBefore(f, t),
        storm_bills: !f.reprices
          ? t("Nothing changes")
          : money
            ? f.moved.length ? `${money(f.before, t)} → ${money(f.after, t)}, ${t.plural(f.moved.length, { one: "{count} visit changes price", other: "{count} visits change price" })}` : t("Nothing changes")
            : t.plural(f.open.length, { one: "{count} visit not invoiced yet is priced by this depth", other: "{count} visits not invoiced yet are priced by this depth" }),
        ...(f.billed && { left_alone: t.plural(f.billed, { one: "{count} visit already on an invoice", other: "{count} visits already on an invoice" }) }),
        ...(f.waiting && { warnings: [chargeWaits(f, t)] }),
        seen: seenOf(f.facts),
      };
    },
    run: async (ctx, a) => {
      const f = await snowfall(ctx, a);
      const moved = "That storm isn't what the card said any more: its depth, visits or prices have changed. Nothing was saved. Ask again, so they see it as it is now.";
      if (changedSince(a.seen, f.facts)) throw new Error(moved);
      const save = ctx.db.from("snow_events").update({ actual_in: f.inches }).eq("company_id", ctx.companyId).eq("job_id", a.job_id).eq("snow_date", a.date);
      // Only over the depth that was read: somebody may be typing one in the log right now.
      if (!(await rows((f.was == null ? save.is("actual_in", null) : save.eq("actual_in", f.was)).select("job_id"))).length) throw new Error(moved);
      // What it bills now is read back: the database prices the visits itself as the depth is saved.
      const prices = f.money && f.moved.length ? await visitPrices(ctx, f.open.map((v) => v.id)) : null;
      const bills = prices && cents(f.open.reduce((n, v) => n + charge(f.event, prices, v.id), 0));
      return {
        customer: nameOf(f.event),
        date: a.date,
        inches: f.inches,
        inches_before: depthBefore(f, EN),
        ...(bills != null && { storm_bills_before: f.before, storm_bills_now: bills, visits_repriced: f.moved.length, ...(bills !== f.after && { check: `It was expected to come to ${f.after}: tell the person, so they can look at the storm's visits.` }) }),
        ...(f.billed && { already_invoiced_unchanged: f.billed }),
        ...(f.waiting && { warning: chargeWaits(f, EN) }),
        ...(!f.money && { note: NO_MONEY }),
      };
    },
  }),

  save_snow_customer: tool({
    description:
      "Make a client's job a snow customer of the Snow app, or change how it's served: when the plow and salt go out, clear by when, priority, who's on it besides its crew, what a storm bills by depth, whether the client is told; or stop. From then on its people are told by themselves the day before a storm that reaches its depths. Give only what changes. The job's crew and instructions are update_job. Whether storms schedule themselves isn't changed here: it sends crews out with nobody looking, so the person switches it themselves at the foot of the Snow page's Storm tab.",
    input: customerInput,
    area: "jobs",
    beta: true,
    pin: async (ctx, a) => {
      const c = await customerChange(ctx, a);
      const t = translator(ctx.locale);
      const name = await namesOf(ctx, [...c.people, ...c.removed]);
      const now = c.site ? await servedNow(ctx, c, name, t) : null;
      const base = { customer: nameOf(c), seen: seenOf(c.facts) };
      if (a.stop) return { ...base, it_says_now: Object.values(now!).filter(Boolean), note: t("Nobody is told about snow for it any more. The job, its crew, its visits and its storm log stay as they are.") };
      const warnings = await customerWarnings(ctx, c, t);
      const says = now ? [...Object.keys(c.row), ...(c.added.length || c.removed.length ? ["people"] : [])].map((key) => now[key]).filter(Boolean) : [];
      return {
        ...base,
        // A new one shows what it starts with too, as the Snow page's form does.
        ...(c.site ? {} : { new_snow_customer: true, priority: a.priority ?? "normal", tell_client: a.tell_client ?? false }),
        ...(c.row.tiers && { storm_prices: c.row.tiers.map((p) => ({ up_to_inches: p.up_to_in, price: p.price })), standard_prices: undefined }),
        ...(says.length && { it_says_now: says }),
        ...(c.removed.length && { people_coming_off: c.removed.map(name) }),
        ...(warnings.length && { warnings }),
      };
    },
    run: async (ctx, a) => {
      const c = await customerChange(ctx, a);
      if (changedSince(a.seen, c.facts)) throw new Error("That snow customer has been changed since the card was made. Nothing was saved. Ask again, so they see it as it is now.");
      const mine = () => ctx.db.from("snow_sites").update(c.row).eq("company_id", ctx.companyId).eq("job_id", a.job_id).select("job_id");
      const remove = () => ctx.db.from("snow_sites").delete().eq("company_id", ctx.companyId).eq("job_id", a.job_id).select("job_id");
      const off = (ids: string[]) => ctx.db.from("snow_site_people").delete().eq("company_id", ctx.companyId).eq("job_id", a.job_id).in("user_id", ids).select("user_id");
      if (a.stop) {
        if (!(await rows(remove())).length) throw new Error("It couldn't be taken off the snow customers. Look again with snow_overview.");
        return { customer: nameOf(c), stopped: true, note: "Nobody is told about snow there any more. The job, its visits and its storm log stay: visits already scheduled for a storm are still on the schedule." };
      }
      // Saved in up to three steps, so what's done is put back if a later one fails.
      const back: Array<() => PromiseLike<{ error: unknown }>> = [];
      try {
        if (!c.site) {
          await rows(ctx.db.from("snow_sites").insert({ trigger_in: a.plow_at!, ...c.row, company_id: ctx.companyId, job_id: a.job_id }).select("job_id"));
          back.push(remove);
        } else if (Object.keys(c.row).length) {
          if (!(await rows(mine())).length) throw new Error("That snow customer couldn't be changed. Look again with snow_overview.");
          const { people: _, ...before } = c.site;
          back.push(() => ctx.db.from("snow_sites").update(before).eq("company_id", ctx.companyId).eq("job_id", a.job_id));
        }
        if (c.added.length) {
          await rows(ctx.db.from("snow_site_people").insert(c.added.map((user_id) => ({ company_id: ctx.companyId, job_id: a.job_id, user_id }))).select("user_id"));
          back.push(() => off(c.added));
        }
        if (c.removed.length) await rows(off(c.removed));
      } catch (error) {
        let stuck = false;
        for (const undo of back.reverse()) stuck = Boolean((await undo()).error) || stuck;
        if (stuck) throw new Error("Only part of that was saved, and it couldn't be put back. Look at the customer with snow_overview before trying again, and tell the person.");
        throw error;
      }
      const [name, warnings] = [await namesOf(ctx, [...c.people, ...c.removed]), await customerWarnings(ctx, c, EN)];
      return {
        customer: nameOf(c),
        saved: c.site ? "changed" : "added as a snow customer",
        ...(c.added.length && { put_on: c.added.map(name) }),
        ...(c.removed.length && { taken_off: c.removed.map(name) }),
        ...(c.site && c.row.tiers && { note: "Storms already in the log keep what they bill, unless their depth is recorded again." }),
        ...(warnings.length && { warnings }),
      };
    },
  }),
} satisfies Record<string, AnyTool>;
