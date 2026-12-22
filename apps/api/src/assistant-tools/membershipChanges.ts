/**
 * Tavo putting clients on a plan, stopping its renewal or ending it, and the plans themselves
 * (docs/memberships.md): what the client's page (web: MembershipCard.tsx) and Settings → Memberships
 * (PlanSettings.tsx) do, by the same people, through the same service (services/memberships.ts).
 * list_memberships (requests.ts) is who's on what.
 *
 * A plan bills by the month or the term by itself, so its card says what it costs, how often, and
 * whether a card is charged. Nothing here turns autopay on, charges a card or approves a charge: a
 * month is only ever charged by itself to a client whose own autopay was already on, and then the
 * card says that.
 */
import { addDays, autopaySettings, localDate, methodLabel, OFFICE } from "@crewtavo/core";
import { autopayCoversMonthly, isBankAccount } from "@crewtavo/core/autopay";
import { occurrenceDates, VISIT_HORIZON_DAYS } from "@crewtavo/core/recurrence";
import { z } from "zod";
import { settingsAs } from "../lib/companySettings";
import { noteFailedWrite } from "../lib/dbWrite";
import { cardInput, cardOf, stillTheCard, words, type Words } from "./deletes";
import { repeatInput, repeatRule } from "./jobs";
import { realDay, requireClientsProperty } from "./requests";
import { changed, companyArg, friendly, one, requireArea, requireRole, rows, tool, type AnyTool, type ToolContext } from "./tool";

/** Loaded when it's used: it loads tasks.ts, which loads these tools for the bots, so importing it up top makes a cycle. */
const service = () => import("../services/memberships");
const cents = (n: number) => Math.round(n * 100) / 100;
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

// ---------------------------------------------------------------------------------------------
// The plans
// ---------------------------------------------------------------------------------------------

const PLAN =
  "id, name, description, price, billing, term_months, renewal, remind_days, discount_percent, client_can_cancel, taxable, archived_at, updated_at, items:membership_plan_services(service_id, included, member_price, sort, service:services(name))";

/** Every plan the business has, archived ones too, in the order Settings has them. */
const allPlans = async (ctx: ToolContext) =>
  (await rows(ctx.db.from("membership_plans").select(PLAN).eq("company_id", ctx.companyId).order("sort").order("id"))).map((p) => ({ ...p, items: [...p.items].sort((a, b) => a.sort - b.sort) }));
type Plan = Awaited<ReturnType<typeof allPlans>>[number];
type PlanItem = Pick<Plan["items"][number], "service_id" | "included" | "member_price" | "service">;

/** "$45.00 a month", "$540.00 a year" (web: memberships/plans.ts planPriceWords). */
function priceWords({ t, money }: Words, price: number, billing: string, months: number): string {
  if (billing === "monthly" || months === 1) return t("{price} a month", { price: money(price) });
  if (months === 12) return t("{price} a year", { price: money(price) });
  return months % 12 === 0
    ? t.plural(months / 12, { one: "{price} {count} year", other: "{price} {count} years" }, { price: money(price), count: months / 12 })
    : t.plural(months, { one: "{price} {count} month", other: "{price} {count} months" }, { price: money(price), count: months });
}

/** What's on a plan: "Lawn visit × 6", "Mulch at $30.00" (web: PlanSettings.tsx perks). */
const itemWords = ({ t, money }: Words, items: readonly PlanItem[]) =>
  items.flatMap((i) => {
    const service = i.service?.name ?? t("An item");
    return [...(i.included > 0 ? [t("{service} × {count}", { service, count: i.included })] : []), ...(i.member_price !== null ? [t("{service} at {price}", { service, price: money(i.member_price) })] : [])];
  });

/** A plan in one line, as Settings lists it: its price, term, what's included and members' prices. */
function planWords(w: Words, p: Pick<Plan, "price" | "billing" | "term_months" | "renewal" | "discount_percent"> & { items: readonly PlanItem[] }): string {
  const { t } = w;
  const term = t.plural(p.term_months, { one: "{count}-month term", other: "{count}-month term" });
  return [
    priceWords(w, Number(p.price), p.billing, p.term_months),
    p.renewal === "auto" ? t("{term}, renews", { term }) : t("{term}, then ends", { term }),
    ...itemWords(w, p.items),
    ...(p.discount_percent ? [t("{percent}% off other work", { percent: Number(p.discount_percent) })] : []),
  ].join(" · ");
}

/** The plan meant, by its name or id. One that isn't there is answered with the ones that are. */
async function findPlan(ctx: ToolContext, plans: readonly Plan[], wanted: string): Promise<Plan> {
  const found = plans.filter((p) => p.id === wanted || sameName(p.name, wanted));
  // An archived plan can have the name of one that's offered now, which is the one meant.
  const [plan, another] = found.length > 1 ? found.filter((p) => !p.archived_at) : found;
  if (another) throw new Error(`There are two plans called "${wanted}". Rename one of them in Settings → Memberships first.`);
  if (plan) return plan;
  if (!plans.length) throw new Error("There are no plans yet. Make one first (save_membership_plan, or Settings → Memberships).");
  const w = await words(ctx);
  throw new Error(`There's no plan called "${wanted}". The plans: ${plans.map((p) => `${p.name} (${planWords(w, p)}${p.archived_at ? " · archived" : ""})`).join("; ")}.`);
}

// ---------------------------------------------------------------------------------------------
// Dates and money
// ---------------------------------------------------------------------------------------------

/** The last day of a term that starts on `start` and runs `months` months (private.term_end; web: MembershipCard.tsx termEnd). */
function termEnd(start: string, months: number): string {
  const [y, m, d] = start.split("-").map(Number) as [number, number, number];
  const last = new Date(Date.UTC(y, m + months, 0)).getUTCDate();
  return addDays(new Date(Date.UTC(y, m - 1 + months, Math.min(d, last))).toISOString().slice(0, 10), -1);
}

/** The day the month a monthly job is in on `day` is billed: its invoice day, or the month's last day when it has none (private.invoice_period). */
function monthBilledOn(invoiceDay: number | null, day: string): string {
  if (!invoiceDay) return termEnd(`${day.slice(0, 7)}-01`, 1);
  const inMonth = `${day.slice(0, 7)}-${String(invoiceDay).padStart(2, "0")}`;
  return day <= inMonth ? inMonth : addDays(termEnd(inMonth, 1), 1);
}

/**
 * How a plan's months would be charged to this client with nobody doing anything: only when the
 * business's autopay, the client's own agreement and their saved method are all on (private.autopay_ready).
 * Null when they aren't. Only read here.
 */
async function autopayOf(ctx: ToolContext, clientId: string) {
  const [settings, [agreement]] = await Promise.all([
    settingsAs(ctx.db, ctx.companyId),
    rows(ctx.db.from("autopay_authorizations").select("payment_method_id, terms, paused_at").eq("company_id", ctx.companyId).eq("client_id", clientId).is("revoked_at", null).order("accepted_at", { ascending: false }).limit(1)),
  ]);
  const { enabled, max_amount } = autopaySettings(settings);
  if (!enabled || !agreement?.payment_method_id || agreement.paused_at) return null;
  const [method] = await rows(
    ctx.db.from("client_payment_methods").select("type, brand, last4, bank_name, wallet").eq("company_id", ctx.companyId).eq("client_id", clientId).eq("id", agreement.payment_method_id).eq("status", "active"),
  );
  return method ? { method, covers: autopayCoversMonthly(agreement.terms), max: max_amount } : null;
}
type Autopay = Awaited<ReturnType<typeof autopayOf>>;

/** Why a month's charge wouldn't go by itself though autopay is on, as autopay_bill decides it; null when it would. */
function heldWords({ t, money }: Words, autopay: NonNullable<Autopay>, amount: number): string | null {
  const over = autopay.max !== null && amount > autopay.max;
  if (over && isBankAccount(autopay.method.type)) return t("It's over the {amount} limit for a bank account, so the client is sent each invoice to pay instead.", { amount: money(autopay.max!) });
  if (!autopay.covers) return t("Each charge waits for the office's OK: their autopay terms don't mention a monthly plan.");
  return over ? t("Each charge waits for the office's OK: it's over the {amount} limit in Settings.", { amount: money(autopay.max!) }) : null;
}

/** A price with the word that tax goes on top, when it does. */
const withTax = ({ t }: Words, price: string, rate: number) => (rate > 0 ? t("{price} plus sales tax", { price }) : price);

// ---------------------------------------------------------------------------------------------
// A client on a plan
// ---------------------------------------------------------------------------------------------

const membershipInput = z.object({
  change: z.enum(["add to plan", "stop renewing", "renew again", "end today"]).describe("stop renewing: it runs to the end of its term, then ends. end today: over now, visits after today taken off."),
  client_id: z.uuid(),
  plan: z.string().trim().min(1).max(80).optional().describe("The plan's name. Needed to add; otherwise only when the client is on more than one."),
  job_id: z.uuid().optional().describe("The plan's job (list_memberships), to tell two plans of one name apart. Not with add to plan."),
  property_id: z.uuid().nullable().optional().describe("Add: where it is. Left out, the client's only property; null for none."),
  starts_on: realDay.optional().describe("Add: default today, up to 31 days back. A plan billed monthly starts on the 1st to the 28th."),
  repeat: repeatInput.optional().describe("Add: how often its visits happen, through the term. Ask when the plan includes visits; left out, none are scheduled."),
  season_months: z.array(z.number().int().min(1).max(12)).min(1).max(12).optional().describe("Add: visits only in these months, e.g. [4,5,6,7,8,9,10]. It's billed all year either way."),
  start_time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use 24-hour HH:MM.").optional().describe("Add: each visit's start time."),
  duration_min: z.number().int().min(5).max(1440).optional().describe("Add: how long each visit takes (default 60)."),
  crew_id: z.uuid().optional().describe("Add: the crew for its visits."),
  quote_id: z.uuid().optional().describe("Add: the approved quote it was sold on, which becomes the plan's job."),
  card: cardInput,
  ...companyArg,
});
type MembershipArgs = z.infer<typeof membershipInput>;
const ONLY_TO_ADD = ["property_id", "starts_on", "repeat", "season_months", "start_time", "duration_min", "crew_id", "quote_id"] as const;

/** What a change would do: what the card and the answer say of it, and doing it. */
interface Change {
  /** What's filled in for the person, part of the call itself. */
  resolved: Partial<MembershipArgs>;
  /** Told apart from another by more than its words. */
  key: unknown;
  /** Whether the client's card would be charged for it from then on with nobody pressing anything: only ever after a card that said so. */
  charges: boolean;
  facts: (w: Words) => Record<string, unknown>;
  save: () => Promise<Record<string, unknown>>;
}

/** Where a plan's months are billed from, said when it starts: who's charged, how much and when first. */
function monthlyWords(w: Words, of: { price: string; amount: number; start: string; today: string; autopay: Autopay }): string[] {
  const { t, day } = w;
  const month = termEnd(of.start, 1);
  // A month over before the plan was put in isn't billed by itself (emit_invoice_reminders: the job was monthly only from now).
  const missed = month < of.today;
  const first = missed ? termEnd(of.start, 2) : month;
  const gone = missed ? [t("The month to {date} is over already, so it isn't billed by itself: invoice it from the plan's job.", { date: day(month) })] : [];
  if (!of.autopay) {
    return [t("No card is charged by itself as things are: the office is told to invoice {price}, first on {date}. If the client's autopay is turned on later, it charges this plan too.", { price: of.price, date: day(first) }), ...gone];
  }
  const held = heldWords(w, of.autopay, of.amount);
  return [
    t("Autopay was already on for this client, so {price} is charged to their {method} by itself, first on {date}.", { price: of.price, method: methodLabel(of.autopay.method, t), date: day(first) }),
    // autopay_bill: a month that began before the job's autopay did is asked about.
    ...(held ? [held] : of.start <= of.today ? [t("The first charge waits for the office's OK, since that month has already begun.")] : []),
    ...gone,
  ];
}

/** The client joins a plan: the rules of the page's dialog and of enroll_membership, checked before there's a card. */
async function joining(ctx: ToolContext, a: MembershipArgs): Promise<Change> {
  if (!a.plan) throw new Error("Say which plan (its name).");
  if (a.job_id) throw new Error("job_id is for a plan the client is on already. The plan's own job is made for them.");
  const today = localDate(new Date(), ctx.timezone);
  const [plans, client] = await Promise.all([allPlans(ctx), one(ctx.db.from("clients").select("id, display_name, tax_exempt, properties(id, line1, city)").eq("id", a.client_id).eq("company_id", ctx.companyId).maybeSingle(), "That client")]);
  const plan = await findPlan(ctx, plans, a.plan);
  if (plan.archived_at) throw new Error(`"${plan.name}" is archived, so nobody new can join it. Bring it back first (save_membership_plan with archived false).`);
  if ((await rows(ctx.db.from("client_memberships").select("id").eq("company_id", ctx.companyId).eq("client_id", client.id).eq("plan_id", plan.id).eq("status", "active"))).length) throw new Error(`${client.display_name} is already on ${plan.name}.`);

  let property_id = a.property_id;
  if (property_id) await requireClientsProperty(ctx, client.id, property_id);
  else if (property_id === undefined) {
    if (client.properties.length > 1) throw new Error(`Ask which property it's for (property_id): ${client.properties.map((p) => `${[p.line1, p.city].filter(Boolean).join(", ")} (${p.id})`).join("; ")}.`);
    property_id = client.properties[0]?.id ?? null;
  }

  const monthly = plan.billing === "monthly";
  // Each month needs its billing day, so from the 29th the page starts one on the next 1st (firstStart).
  const starts_on = a.starts_on ?? (monthly && Number(today.slice(8, 10)) > 28 ? addDays(termEnd(`${today.slice(0, 7)}-01`, 1), 1) : today);
  if (starts_on < addDays(today, -31)) throw new Error("A plan can start up to 31 days back.");
  if (monthly && Number(starts_on.slice(8, 10)) > 28) throw new Error("A plan billed monthly starts on the 1st to the 28th, so each month has its billing day.");
  const ends = termEnd(starts_on, plan.term_months);

  if (!a.repeat && (a.season_months || a.start_time || a.duration_min || a.crew_id)) throw new Error("season_months, start_time, duration_min and crew_id are for its visits: give repeat too.");
  // An empty one would come out weekly (repeatRule), on a plan that says how many it includes.
  if (a.repeat && !a.repeat.rule && !a.repeat.every_days && !a.repeat.every_weeks && !a.repeat.every_months) throw new Error("Say how often its visits happen: every_days, every_weeks, every_months or a rule.");
  const rule = a.repeat ? repeatRule(a.repeat, starts_on) : null;
  if (rule && /(^|;)(COUNT|UNTIL)=/.test(rule)) throw new Error("A plan's visits end with its term, so leave out times and an end in the rule.");
  // Its visits are the schedule's, and the quote it was sold on is quotes'.
  if (rule) requireArea(ctx, "schedule");
  if (a.quote_id) requireArea(ctx, "quotes");
  if (a.crew_id) await one(ctx.db.from("crews").select("id").eq("id", a.crew_id).eq("company_id", ctx.companyId).maybeSingle(), "That crew");
  const quote = a.quote_id ? await one(ctx.db.from("quotes").select("number, client_id, status, total, tax_rate").eq("id", a.quote_id).eq("company_id", ctx.companyId).maybeSingle(), "That quote") : null;
  if (quote && quote.client_id !== client.id) throw new Error("That quote is another client's.");
  if (quote && quote.status !== "approved") throw new Error(`Only an approved quote can be sold as a plan, and quote #${quote.number} is ${quote.status.replaceAll("_", " ")}.`);

  // The visits made now (tasks.ts materializeJob): from today, for the term or the year ahead, whichever ends first.
  const from = starts_on > today ? starts_on : today;
  const reach = addDays(today, VISIT_HORIZON_DAYS);
  const dates = rule ? occurrenceDates({ starts_on, ends_on: ends, recurrence_rule: rule, active_months: a.season_months ?? null }, from, reach < ends ? reach : ends) : [];
  if (rule && !dates.length) throw new Error(`None of those visits falls in the plan's term, ${starts_on} to ${ends}. Check how often, and the months.`);
  const included = plan.items.reduce((n, i) => n + i.included, 0);

  const [settings, autopay] = await Promise.all([settingsAs(ctx.db, ctx.companyId), monthly ? autopayOf(ctx, client.id) : null]);
  const rate = plan.taxable && !client.tax_exempt ? Number(quote ? quote.tax_rate : (settings.default_tax_rate ?? 0)) : 0;
  const facts = (w: Words) => {
    const { t, money, day } = w;
    const price = withTax(w, priceWords(w, Number(plan.price), plan.billing, plan.term_months), rate);
    return {
      price,
      what_happens: [
        plan.renewal === "auto" ? t("The term runs to {date}, then renews.", { date: day(ends) }) : t("The term runs to {date}, then ends.", { date: day(ends) }),
        ...(monthly
          ? monthlyWords(w, { price, amount: Number(plan.price) * (1 + rate), start: starts_on, today, autopay })
          : [t("An invoice for {price} is made now, ready to send.", { price }), t("No card is charged for it by itself.")]),
        ...(quote ? [t("Quote #{number} ({total}) becomes this plan's job. What's billed is the plan's price, not the quote's.", { number: quote.number ?? "", total: money(quote.total) })] : []),
        dates.length
          ? t.plural(dates.length, { one: "{count} visit goes on the schedule, on {date}.", other: "{count} visits go on the schedule, the first on {date}." }, { date: day(dates[0]!) })
          : t("No visits scheduled: add them on the plan's job."),
        ...(dates.length && reach < ends ? [t("The later ones are added as the year goes by.")] : []),
        ...(included > 0 && (reach >= ends || !dates.length) && included !== dates.length ? [t("The plan includes {count} a term.", { count: included })] : []),
        ...(plan.discount_percent ? [t("Members get {percent}% off other work.", { percent: Number(plan.discount_percent) })] : []),
      ],
    };
  };
  return {
    resolved: { plan: plan.name, property_id, starts_on },
    charges: autopay !== null,
    key: [plan.id, plan.updated_at, property_id, rule, a.season_months, a.start_time, a.duration_min, a.crew_id, a.quote_id],
    facts,
    save: async () => {
      const made = await (await service()).enrollMembership({ db: ctx.db, companyId: ctx.companyId }, ctx.env, {
        plan_id: plan.id,
        client_id: client.id,
        property_id,
        starts_on,
        rule,
        active_months: a.season_months,
        visit_start_time: a.start_time,
        visit_duration_min: a.duration_min,
        crew_id: a.crew_id,
        quote_id: a.quote_id,
      });
      const [invoice] = made.invoice_id ? await rows(ctx.db.from("invoices").select("id, number, total").eq("id", made.invoice_id)) : [];
      return {
        client: client.display_name,
        plan: plan.name,
        job_id: made.job_id,
        starts_on,
        term_ends: ends,
        visits_scheduled: made.visits,
        ...(made.visits_failed && { note: "Its visits couldn't be made just now. They're made overnight." }),
        ...(invoice && { draft_invoice: { id: invoice.id, number: invoice.number, total: Number(invoice.total) } }),
      };
    },
  };
}

const MEMBERSHIP =
  "id, status, starts_on, term_ends_on, renews, price, billing, job_id, client_cancelled_at, client:clients(display_name, tax_exempt), plan:membership_plans(id, name, term_months), job:jobs(id, status, autopay, pricing, invoice_schedule, invoice_day, lines:job_line_items(quantity, unit_price, taxable))";

/** The plan of the client's that's meant, still running. */
async function theirPlan(ctx: ToolContext, a: MembershipArgs) {
  if (ONLY_TO_ADD.some((k) => a[k] !== undefined)) throw new Error(`Only add to plan takes ${ONLY_TO_ADD.filter((k) => a[k] !== undefined).join(", ")}.`);
  const active = await rows(ctx.db.from("client_memberships").select(MEMBERSHIP).eq("company_id", ctx.companyId).eq("client_id", a.client_id).eq("status", "active").order("created_at").order("id"));
  if (!active.length) throw new Error("That client isn't on a plan now (or you can't see them).");
  const found = active.filter((m) => (!a.plan || m.plan?.id === a.plan || sameName(m.plan?.name ?? "", a.plan)) && (!a.job_id || m.job_id === a.job_id));
  if (found.length !== 1) throw new Error(`${found.length ? "Say which plan" : "They're not on that plan"}. They're on: ${active.map((m) => `${m.plan?.name ?? "a plan"} (job_id ${m.job_id}, term ends ${m.term_ends_on})`).join("; ")}.`);
  return found[0]!;
}

/** Something about a plan the client is on: its renewal, or its end. */
async function changing(ctx: ToolContext, a: MembershipArgs): Promise<Change> {
  const m = await theirPlan(ctx, a);
  const today = localDate(new Date(), ctx.timezone);
  const name = m.plan?.name ?? "The plan";
  const monthly = m.billing === "monthly" && m.job?.pricing === "fixed" && m.job.invoice_schedule === "monthly";
  const [settings, autopay] = await Promise.all([settingsAs(ctx.db, ctx.companyId), monthly && m.job?.autopay ? autopayOf(ctx, a.client_id) : null]);
  // A month and a new term both bill what's on its job now (create_invoice_for_job), which the office may have changed since they joined; the price they joined at when its lines can't be read.
  const lines = m.job?.lines ?? [];
  const amount = lines.length ? cents(lines.reduce((sum, l) => sum + Number(l.quantity) * Number(l.unit_price), 0)) : Number(m.price);
  const rate = lines.some((l) => l.taxable) && !m.client?.tax_exempt ? Number(settings.default_tax_rate ?? 0) : 0;
  const priceOf = (w: Words) => withTax(w, priceWords(w, amount, m.billing, m.plan?.term_months ?? 12), rate);
  /** Said wherever a month is still to be billed: whether a card is charged for it with nobody pressing anything. */
  const charged = (w: Words) => {
    if (!autopay) return [];
    const { t } = w;
    const held = heldWords(w, autopay, amount * (1 + rate));
    return [t("Autopay was already on for this client, so it's charged to their {method} by itself.", { method: methodLabel(autopay.method, t) }), ...(held ? [held] : [])];
  };
  const resolved = { plan: m.plan?.name, job_id: m.job_id ?? undefined };
  const said = { client: m.client?.display_name, plan: name };

  if (a.change !== "end today") {
    const renews = a.change === "renew again";
    if (m.renews === renews) throw new Error(renews ? `${name} renews already, on ${addDays(m.term_ends_on, 1)}.` : `${name} already won't renew: it ends ${m.term_ends_on}.`);
    return {
      resolved,
      key: [m.id, m.term_ends_on],
      charges: renews && autopay !== null,
      facts: (w) => {
        const { t, day } = w;
        return {
          ...(renews ? { renews_on: addDays(m.term_ends_on, 1) } : { ends_on: m.term_ends_on }),
          price: priceOf(w),
          what_happens: [
            ...(renews && m.client_cancelled_at ? [t("The client chose on {date} not to renew it. This turns that around.", { date: day(localDate(new Date(m.client_cancelled_at), ctx.timezone)) })] : []),
            // membership_upkeep: a job someone closed can't carry another term.
            ...(renews && m.job?.status !== "active" ? [t("The plan's job is closed, so it can't renew until that's active again.")] : []),
            ...(monthly
              ? [renews ? t("It goes on being billed each month.") : t("It's still billed each month until then."), ...charged(w)]
              : renews ? [t("A draft invoice for the new term is made that day. No card is charged for it by itself.")] : []),
          ],
        };
      },
      save: async () => {
        await (await service()).setMembershipRenews(ctx.db, m.id, renews);
        return said;
      },
    };
  }

  // Its visits come off the schedule.
  requireArea(ctx, "schedule");
  const started = m.starts_on <= today;
  // Its waiting visits after today, as materializeJob finds them; one with work logged on it stays, and today's does.
  const { count, error } = m.job_id
    ? await ctx.db.from("visits").select("id", { count: "exact", head: true }).eq("job_id", m.job_id).eq("status", "scheduled").not("recurrence_key", "is", null).neq("recurrence_key", today).gte("scheduled_on", today)
    : { count: 0, error: null };
  if (error) throw new Error(friendly(error.message));
  const [invoices, due] = m.job_id
    ? await Promise.all([
        rows(ctx.db.from("invoices").select("number, status, balance_due, billing_month").eq("company_id", ctx.companyId).eq("job_id", m.job_id).neq("status", "void").order("number")),
        monthly ? rows(ctx.db.from("due_invoices").select("month").eq("company_id", ctx.companyId).eq("job_id", m.job_id)) : [],
      ])
    : [[], []];
  const billedOn = monthBilledOn(m.job?.invoice_day ?? null, today);
  const month = `${billedOn.slice(0, 7)}-01`;
  // The month it's in is billed on its day though the plan is over (end_membership: the job ends today, after the month began).
  const still = monthly && started && m.job?.status === "active" && !invoices.some((i) => i.billing_month === month);
  const waiting = due.filter((d) => d.month !== month).length;
  const open = invoices.filter((i) => Number(i.balance_due) > 0 && i.status !== "written_off");
  return {
    resolved,
    key: [m.id],
    charges: false,
    facts: (w) => {
      const { t, day, money } = w;
      return {
        ends_on: today,
        visits_coming_off: count ?? 0,
        what_happens: [
          ...(still ? [t("The month to {date} is still billed that day: {price}.", { date: day(billedOn), price: withTax(w, money(amount), rate) }), ...charged(w)] : [t("Nothing more is billed for it.")]),
          ...(waiting ? [t.plural(waiting, { one: "{count} earlier month still waits to be invoiced.", other: "{count} earlier months still wait to be invoiced." })] : []),
          ...(open.length ? [t("Still owed or in draft, and stays as it is: {invoices}.", { invoices: open.map((i) => `#${i.number} (${money(i.balance_due ?? 0)})`).join(", ") })] : []),
        ],
      };
    },
    save: async () => {
      const { visits_removed } = await (await service()).endMembership(ctx.db, ctx.env, m.id);
      return { ...said, visits_removed, ...(visits_removed === null && { note: "The plan ended, but its visits couldn't be taken off the schedule just now. Tell the person: they can be taken off on the plan's job." }) };
    },
  };
}

/** What's asked, worked out and allowed; the office with invoices only, before anything is read or written with the server's own key. */
async function membershipChange(ctx: ToolContext, a: MembershipArgs): Promise<Change> {
  requireRole(ctx, OFFICE, "invoices");
  return a.change === "add to plan" ? joining(ctx, a) : changing(ctx, a);
}

// ---------------------------------------------------------------------------------------------
// Saving a plan
// ---------------------------------------------------------------------------------------------

const planInput = z.object({
  plan: z.string().trim().min(1).max(80).optional().describe("The plan to change, by its name, with only what changes. Left out, a new one is added (name and price needed)."),
  name: z.string().trim().min(1).max(80).optional(),
  description: z.string().trim().max(2000).nullable().optional().describe("What the client reads under it on their Client Hub."),
  price: z.number().positive().max(10_000_000).optional().describe("A month, or a term when billing is term."),
  billing: z.enum(["monthly", "term"]).optional().describe("Default monthly. term: one invoice at the start of each term."),
  term_months: z.number().int().min(1).max(36).optional().describe("Default 12."),
  renews: z.boolean().optional().describe("Whether another term starts by itself when one ends. Default true."),
  remind_days: z.number().int().min(0).max(90).optional().describe("Days before a term ends that the office is reminded. Default 30, 0 for never."),
  discount_percent: z.number().gt(0).lt(100).nullable().optional().describe("Off members' other work; null for none."),
  client_can_cancel: z.boolean().optional().describe("Clients can stop its renewal themselves on their Client Hub. Default true."),
  taxable: z.boolean().optional().describe("Sales tax on the plan's price. Default false."),
  services: z
    .array(
      z.object({
        service_id: z.uuid().describe("From list_services."),
        times: z.number().int().min(0).max(365).default(0).describe("How many are included each term (4 for four visits a year)."),
        member_price: z.number().min(0).max(10_000_000).nullable().optional().describe("What members pay for one, when it's less than others do."),
      }),
    )
    .max(100)
    .optional()
    .describe("All that's on the plan: what's left out comes off."),
  archived: z.boolean().optional().describe("true: not offered to anyone new, and its members keep it. false brings it back. Plans aren't deleted."),
  card: cardInput,
  ...companyArg,
});
type PlanArgs = z.infer<typeof planInput>;

/** The plan as it would be saved, held to what the page's form checks (PlanSettings.tsx PlanDialog). */
async function planChange(ctx: ToolContext, a: PlanArgs) {
  // The area is Prices, and the page is Settings': the office who manage Settings.
  requireRole(ctx, OFFICE, "settings");
  const plans = await allPlans(ctx);
  const now = a.plan ? await findPlan(ctx, plans, a.plan) : null;
  if (!now && (!a.name || a.price === undefined)) throw new Error("A new plan needs a name and a price. To change one, say which (plan).");
  if (!now && a.archived !== undefined) throw new Error("archived is for a plan that's there already: say which (plan).");
  if (now?.archived_at && a.archived !== false) throw new Error(`"${now.name}" is archived. Bring it back first (archived false).`);
  if (a.archived !== undefined && a.archived === Boolean(now?.archived_at)) throw new Error(`"${now!.name}" is ${a.archived ? "archived already" : "offered already"}.`);

  const row = {
    ...(a.name !== undefined && { name: a.name }),
    ...(a.description !== undefined && { description: a.description || null }),
    ...(a.price !== undefined && { price: cents(a.price) }),
    ...(a.billing !== undefined && { billing: a.billing }),
    ...(a.term_months !== undefined && { term_months: a.term_months }),
    ...(a.renews !== undefined && { renewal: a.renews ? "auto" : "lapse" }),
    ...(a.remind_days !== undefined && { remind_days: a.remind_days }),
    ...(a.discount_percent !== undefined && { discount_percent: a.discount_percent }),
    ...(a.client_can_cancel !== undefined && { client_can_cancel: a.client_can_cancel }),
    ...(a.taxable !== undefined && { taxable: a.taxable }),
  };
  if (row.price === 0) throw new Error("Put in what the plan costs.");
  const NEW = { description: null, billing: "monthly", term_months: 12, renewal: "auto", remind_days: 30, discount_percent: null, client_can_cancel: true, taxable: false };
  const next = { ...NEW, ...now, ...row } as typeof NEW & Pick<Plan, "name" | "price" | "discount_percent" | "description">;
  if (!a.archived && plans.some((p) => p.id !== now?.id && !p.archived_at && sameName(p.name, next.name))) throw new Error(`There's already a plan called "${next.name}". Give this one another name, or change that one (plan).`);

  const ids = a.services?.map((s) => s.service_id) ?? [];
  if (new Set(ids).size !== ids.length) throw new Error("Each item goes on the plan once.");
  const services = ids.length ? await rows(ctx.db.from("services").select("id, name, active").eq("company_id", ctx.companyId).in("id", ids)) : [];
  const items: PlanItem[] = a.services
    ? a.services.map((s) => {
        const service = services.find((x) => x.id === s.service_id);
        if (!service) throw new Error(`There's no price list item ${s.service_id}. list_services has them; add_services adds one.`);
        if (!service.active && !now?.items.some((i) => i.service_id === service.id)) throw new Error(`${service.name} is turned off on the price list, so it can't go on a plan. Turn it on first (update_service).`);
        if (!s.times && (s.member_price ?? null) === null) throw new Error(`Say how many times ${service.name} is included (times), or a member's price for it.`);
        return { service_id: service.id, included: s.times, member_price: s.member_price ?? null, service: { name: service.name } };
      })
    : (now?.items ?? []);

  const differs = (Object.keys(row) as Array<keyof typeof row>).filter((k) => !now || String(row[k] ?? "") !== String(now[k as keyof Plan] ?? ""));
  const bare = (list: readonly PlanItem[]) => JSON.stringify(list.map((i) => [i.service_id, i.included, i.member_price === null ? null : Number(i.member_price)]));
  const itemsDiffer = a.services !== undefined && bare(items) !== bare(now?.items ?? []);
  if (now && !differs.length && !itemsDiffer && a.archived === undefined) throw new Error(`Nothing would change: "${now.name}" is like that already.`);

  const members = now ? (await rows(ctx.db.from("client_memberships").select("id").eq("company_id", ctx.companyId).eq("plan_id", now.id).eq("status", "active").limit(1000))).length : 0;
  const off = now && a.services ? now.items.filter((i) => !items.some((x) => x.service_id === i.service_id)) : [];
  const touched = (...keys: string[]) => members > 0 && differs.some((k) => keys.includes(k));
  const facts = (w: Words) => {
    const { t } = w;
    return {
      ...(now && { it_says_now: planWords(w, now) }),
      ...((differs.length > 0 || itemsDiffer) && { it_will_say: planWords(w, { ...next, items }) }),
      what_happens: [
        ...(a.archived ? [t("Not offered to new members. Members already on one keep it until it ends.")] : []),
        ...(off.length ? [t("Comes off the plan: {services}.", { services: itemWords(w, off).join(", ") })] : []),
        // What a member has of their own from when they joined, and what's read from the plan (enroll_membership, membership_upkeep, client_membership_usage).
        ...(touched("price") ? [t.plural(members, { one: "The member on it now keeps the price they joined at.", other: "The {count} members on it now keep the price they joined at." })] : []),
        ...(touched("billing", "renewal", "taxable") ? [t("How it's billed, renewed and taxed changes only for who joins from now on.")] : []),
        ...(touched("term_months") ? [t.plural(members, { one: "The {count} member on it now gets the new term length from their next term.", other: "The {count} members on it now get the new term length from their next term." })] : []),
        // A longer notice reaches members it didn't before, at the next hourly run from 8 AM (membership_upkeep).
        ...(touched("remind_days") && next.remind_days > now!.remind_days
          ? [t.plural(next.remind_days, { one: "Within the hour (from 8 AM), the office is reminded of members whose term ends within {count} day, and the business's automations for a plan that renews or ends soon run for them.", other: "Within the hour (from 8 AM), the office is reminded of members whose term ends within {count} days, and the business's automations for a plan that renews or ends soon run for them." })]
          : []),
        ...(members > 0 && (itemsDiffer || touched("discount_percent", "client_can_cancel"))
          ? [t.plural(members, { one: "What's included, members' prices and whether they can cancel online change for the {count} member on it now too. Their visits on the schedule stay as they are.", other: "What's included, members' prices and whether they can cancel online change for the {count} members on it now too. Their visits on the schedule stay as they are." })]
          : []),
      ],
    };
  };
  return { plans, now, row, next, items, itemsDiffer, members, facts, key: now && [now.id, now.updated_at, bare(now.items)] };
}

/** Puts a plan's items as they should be: the ones it keeps or gains in one write, then the ones that come off. */
async function putItems(ctx: ToolContext, planId: string, items: readonly PlanItem[]) {
  if (items.length) {
    const { error } = await ctx.db
      .from("membership_plan_services")
      .upsert(items.map((i, sort) => ({ company_id: ctx.companyId, plan_id: planId, service_id: i.service_id, included: i.included, member_price: i.member_price, sort })), { onConflict: "plan_id,service_id" });
    if (error) throw new Error(friendly(error.message));
  }
  let off = ctx.db.from("membership_plan_services").delete().eq("company_id", ctx.companyId).eq("plan_id", planId);
  if (items.length) off = off.not("service_id", "in", `(${items.map((i) => i.service_id).join(",")})`);
  const { error } = await off;
  if (error) throw new Error(friendly(error.message));
}

async function savePlan(ctx: ToolContext, a: PlanArgs) {
  const { plans, now, row, next, items, itemsDiffer, members, facts, key } = await planChange(ctx, a);
  const w = await words(ctx);
  stillTheCard(a.card, [key, facts(w)], now ? `"${now.name}"` : "The plan");
  const patch = { ...row, ...(a.archived !== undefined && { archived_at: a.archived ? new Date().toISOString() : null }) };
  let id = now?.id;
  if (id && Object.keys(patch).length) {
    // Only as it was read, so another person's change isn't written over.
    await changed(ctx.db.from("membership_plans").update(patch).eq("id", id).eq("company_id", ctx.companyId).eq("updated_at", now!.updated_at).select("id"), "That plan, as it was a moment ago,");
  } else if (!id) {
    id = (await one(ctx.db.from("membership_plans").insert({ ...next, company_id: ctx.companyId, sort: plans.length + 1 }).select("id").single(), "The plan")).id;
  }
  if (now ? itemsDiffer : items.length) {
    try {
      await putItems(ctx, id, items);
    } catch (error) {
      // Not half a plan: a new one goes again, and a changed one is put back as it was.
      const undo = { company_id: ctx.companyId, plan_id: id };
      if (!now) await noteFailedWrite(ctx.db.from("membership_plans").delete().eq("id", id).eq("company_id", ctx.companyId), "take back a plan whose items weren't saved", undo);
      else {
        const before = Object.fromEntries(Object.keys(patch).map((k) => [k, now[k as keyof Plan]])) as typeof patch;
        if (Object.keys(before).length) await noteFailedWrite(ctx.db.from("membership_plans").update(before).eq("id", id).eq("company_id", ctx.companyId), "put a plan back as it was", undo);
        await putItems(ctx, id, now.items).catch(() => undefined);
      }
      throw new Error(`Nothing was saved: ${error instanceof Error ? error.message : "that didn't work. Try again."}`);
    }
  }
  return { saved: true, plan: next.name, ...facts(w), members_on_it: members, ...(a.archived !== undefined && { archived: a.archived }) };
}

export const membershipTools = {
  change_membership: tool({
    description:
      "Put a client on a membership plan, stop or restart its renewal, or end it today (list_memberships: who's on what). Joining makes the plan's job and its visits, and bills by itself: a plan paid by the term gets a draft invoice now; a monthly one is invoiced by the office each month, or charged to the client's card if their own autopay was already on, which this never turns on. Ending takes the visits after today off the schedule; a month already begun is still billed. Nothing is sent from here, but a plan starting (with its new job), renewing or ending sets off the business's own automations for that, which may message the client. For the office with Invoices.",
    input: membershipInput,
    area: "invoices",
    offeredTo: OFFICE,
    beta: true,
    pin: async (ctx, a) => {
      const { resolved, key, facts } = await membershipChange(ctx, a);
      return { ...resolved, ...facts(await words(ctx, true)), card: cardOf([key, facts(await words(ctx))]) };
    },
    run: async (ctx, a) => {
      const { key, charges, facts, save } = await membershipChange(ctx, a);
      // With Full access a change can run with no card, and this one has to have said what it charges.
      if (charges && !a.card) throw new Error("Nothing was done: this client's autopay is on, so this plan would be charged to them by itself each month, and the person has to OK that first. They can do it on the client's page, or have the chat ask before it makes changes.");
      const said = facts(await words(ctx));
      stillTheCard(a.card, [key, said], "What this would do");
      return { saved: true, ...said, ...(await save()) };
    },
  }),

  save_membership_plan: tool({
    description:
      "Add a membership plan the business sells, change one, or archive it: its price, monthly or by the term, how long, what's included and how many times, members' prices and discount. Changing the price doesn't touch who's on it already; what's included and the discount do change for them. Naming a plan that isn't there answers with the ones that are. For the office who manage Settings.",
    input: planInput,
    area: "prices",
    offeredTo: OFFICE,
    beta: true,
    pin: async (ctx, a) => {
      const { now, next, facts, key } = await planChange(ctx, a);
      return {
        // A new one's usual choices are on the card too, and are what's saved.
        ...(now
          ? { plan: now.name }
          : { billing: next.billing, term_months: next.term_months, renews: next.renewal === "auto", remind_days: next.remind_days, client_can_cancel: next.client_can_cancel, taxable: next.taxable }),
        ...facts(await words(ctx, true)),
        card: cardOf([key, facts(await words(ctx))]),
      };
    },
    run: savePlan,
  }),
} satisfies Record<string, AnyTool>;
