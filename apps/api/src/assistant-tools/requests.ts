/**
 * Tavo changing a request: who has it, where it stands, and what it says; and who is on a plan. A
 * request is changed the way its page changes it (apps/web/src/features/requests/RequestPage.tsx),
 * for the same people, and plans read as a client's page reads them (MembershipCard.tsx).
 */
import { addDays, isIsoDate, SALES, seesInvoices } from "@crewtavo/core";
import { z } from "zod";
import { all, byIds, peopleNames } from "./jobs";
import { companyArg, one, requireRole, rows, tool, type AnyTool, type ToolContext } from "./tool";

/** A day that's real: 2026-02-30 is refused here, in words, rather than failing in the sums. */
export const realDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isIsoDate, "Give a real date, as YYYY-MM-DD.");
const STATUSES = ["new", "assessment_scheduled", "assessment_complete", "quoted", "converted", "archived"] as const;
const inWords = (status: string) => status.replaceAll("_", " ");

/** The property a request is for has to be its own client's: the database checks only that it's the company's. */
export async function requireClientsProperty(ctx: ToolContext, clientId: string, propertyId: string) {
  const property = await one(ctx.db.from("properties").select("client_id").eq("id", propertyId).eq("company_id", ctx.companyId).maybeSingle(), "That property");
  if (property.client_id !== clientId) throw new Error("That property is another client's. get_client lists the ones this client has.");
}

/** Who a request can be given to: the people its page offers, on the team now and able to sell. */
export async function requireSalesperson(ctx: ToolContext, userId: string) {
  const member = await one(ctx.db.from("memberships").select("role").eq("company_id", ctx.companyId).eq("user_id", userId).eq("active", true).maybeSingle(), "That person");
  if (!SALES.includes(member.role)) throw new Error("A request can only go to an owner, admin, office person or estimator. list_team says who is which.");
}

/** Who has a request now, by name, and whether Crewtavo has just told them so (the database's request_handed: never yourself). */
export async function handedTo(ctx: ToolContext, now: string | null, before: string | null = null) {
  const name = now ? ((await peopleNames(ctx, [now])).get(now) ?? "Former team member") : null;
  return { assigned_to: name, ...(now && now !== before && now !== ctx.userId && { note: `${name} is told in Crewtavo that it's theirs.` }) };
}

const requestInput = z.object({
  request_id: z.uuid(),
  status: z.enum(["new", "assessment_complete", "archived"]).optional().describe("archived: off the list (spam, a no). new: reopens an archived one. assessment_complete: its booked estimate visit is done."),
  status_was: z.enum(STATUSES).optional().describe("Needed with status: its status as you read it. If it has moved since, nothing is changed."),
  assignee_id: z.uuid().optional().describe("Who has it (user_id from list_team)."),
  unassign: z.boolean().optional().describe("true: nobody has it."),
  title: z.string().trim().min(1).max(200).optional(),
  details: z.string().trim().max(4000).optional().describe("Replaces what's there, which can be the client's own words: keep them."),
  property_id: z.uuid().optional().describe("Which of the client's properties it's for."),
  ...companyArg,
});

/** What a change to a request would save, once everything in it has been checked; throws, in words for the person, when it can't be made. */
async function requestChange(ctx: ToolContext, a: z.infer<typeof requestInput>) {
  requireRole(ctx, SALES, "sales");
  const request = await one(ctx.db.from("requests").select("id, status, client_id, assigned_to").eq("id", a.request_id).eq("company_id", ctx.companyId).maybeSingle(), "That request");
  if (a.assignee_id && a.unassign) throw new Error("Give it to someone, or to nobody: not both.");
  if (a.status) {
    if (!a.status_was) throw new Error("Read the request first (get_request), and send its status as status_was.");
    if (a.status_was !== request.status) throw new Error(`This request is ${inWords(request.status)} now, not ${inWords(a.status_was)}. Read it again before changing it.`);
    // The steps its page offers, and no others: quoted and converted come from its quote.
    if (a.status === request.status) throw new Error(`This request is ${inWords(request.status)} already.`);
    if (a.status === "new" && request.status !== "archived") throw new Error("Only an archived request can be reopened.");
    if (a.status === "assessment_complete" && request.status !== "assessment_scheduled") throw new Error(`Only a request with an estimate visit booked can be marked that way. This one is ${inWords(request.status)}.`);
  }
  if (a.assignee_id && a.assignee_id !== request.assigned_to) await requireSalesperson(ctx, a.assignee_id);
  if (a.property_id) await requireClientsProperty(ctx, request.client_id, a.property_id);
  const patch = {
    ...(a.status && { status: a.status }),
    ...(a.assignee_id && { assigned_to: a.assignee_id }),
    ...(a.unassign && { assigned_to: null }),
    ...(a.title !== undefined && { title: a.title }),
    ...(a.details !== undefined && { details: a.details || null }),
    ...(a.property_id && { property_id: a.property_id }),
  };
  if (!Object.keys(patch).length) throw new Error("Nothing to change: send at least one field.");
  return { before: request, patch };
}

/** The day after a term's last: when the next one starts, as a client's page says it. */
const renewalDay = (termEnds: string) => addDays(termEnds, 1);

/**
 * Plans clients are on, soonest term end first, each with its visits this term, as MembershipCard.tsx
 * shows them: the price only for the office with invoices. Every one that matches, so what's asked of
 * the visits (used up) and the counts are true of all of them.
 */
export async function plansOn(ctx: ToolContext, of: { status: "active" | "ended" | "all"; client_id?: string; from?: string; to?: string; renewing?: boolean }) {
  const found = await all((f, t) => {
    let q = ctx.db
      .from("client_memberships")
      .select("id, status, term_starts_on, term_ends_on, renews, price, billing, client_cancelled_at, ended_on, job_id, plan:membership_plans(name), client:clients(id, display_name, phone), property:properties(line1)")
      .eq("company_id", ctx.companyId);
    if (of.status !== "all") q = of.status === "active" ? q.eq("status", "active") : q.neq("status", "active");
    if (of.client_id) q = q.eq("client_id", of.client_id);
    if (of.from) q = q.gte("term_ends_on", addDays(of.from, -1));
    if (of.to) q = q.lte("term_ends_on", addDays(of.to, -1));
    if (of.renewing !== undefined) q = q.eq("renews", of.renewing);
    return q.order("term_ends_on").order("id").range(f, t);
  });
  const active = found.filter((m) => m.status === "active").map((m) => m.id);
  const usage = new Map((await byIds(active, (some) => rows(ctx.db.from("client_membership_usage").select("membership_id, included, used, scheduled, next_visit").in("membership_id", some)))).map((u) => [u.membership_id, u]));
  const money = seesInvoices(ctx.role, ctx.permissions);
  return found.map((m) => {
    const u = usage.get(m.id);
    const included = Number(u?.included ?? 0);
    const done = Number(u?.used ?? 0);
    return {
      id: m.id,
      client: m.client && { id: m.client.id, name: m.client.display_name, phone: m.client.phone },
      plan: m.plan?.name ?? "Plan",
      property: m.property?.line1 ?? null,
      job_id: m.job_id,
      term_started: m.term_starts_on,
      ...(m.status !== "active"
        ? { ended: m.ended_on ?? m.term_ends_on }
        : m.renews
          ? { renews: renewalDay(m.term_ends_on) }
          : { ends: m.term_ends_on, not_renewing: m.client_cancelled_at ? "The client chose not to renew" : true }),
      ...(u && {
        // A plan with no visits of its own (a discount only) has none to run out of.
        visits: { ...(included > 0 && { included, done, left: Math.max(0, included - done) }), scheduled: Number(u.scheduled ?? 0), next: u.next_visit },
      }),
      ...(money && { price: Number(m.price), billed: m.billing === "monthly" ? "each month" : "each term" }),
    };
  });
}

export const requestTools = {
  update_request: tool({
    description:
      "Change a request: archive or reopen it, mark its estimate visit done, give it to someone (they're told in Crewtavo) or nobody, or fix its title, details or property. Read it first with get_request. The client isn't told. Booking its visit is create_visit; quoting it, create_quote.",
    input: requestInput,
    area: "records",
    beta: true,
    // Checked before the card too, so nobody's asked to OK a change that would be refused.
    pin: async (ctx, a) => {
      await requestChange(ctx, a);
      return {};
    },
    run: async (ctx, a) => {
      const { before, patch } = await requestChange(ctx, a);
      let q = ctx.db.from("requests").update(patch).eq("id", a.request_id).eq("company_id", ctx.companyId);
      // Only while it's still where it was read: a quote sent in between isn't archived with it.
      if (a.status) q = q.eq("status", a.status_was!);
      const [saved] = await rows(q.select("id, number, title, status, assigned_to"));
      if (!saved) throw new Error(a.status ? "This request changed just now, so it was left alone. Read it again." : "That request can't be changed by you.");
      const { assigned_to, ...request } = saved;
      // Read back: a new property can hand a request nobody has to its area's salesperson.
      return { saved: true, ...request, ...(await handedTo(ctx, assigned_to, before.assigned_to)) };
    },
  }),
  list_memberships: tool({
    description:
      "Clients on the business's plans (memberships), soonest to end first: plan, renewal day or last day, and this term's visits (included, done, left, scheduled, next). Looks only: change_membership puts a client on a plan, stops its renewal or ends it.",
    input: z.object({
      status: z.enum(["active", "ended", "all"]).default("active"),
      client_id: z.uuid().optional(),
      renews_from: realDay.optional().describe("With renews_to, the renewal days to look between. One not renewing counts by the day after its last."),
      renews_to: realDay.optional(),
      renewing: z.boolean().optional().describe("true: only those that renew. false: only those that won't."),
      visits_used_up: z.boolean().optional().describe("true: only those with no visits left this term."),
      limit: z.number().int().min(1).max(200).default(50),
      offset: z.number().int().min(0).default(0),
      ...companyArg,
    }),
    beta: true,
    run: async (ctx, a) => {
      requireRole(ctx, SALES, "sales");
      const found = await plansOn(ctx, { status: a.status, client_id: a.client_id, from: a.renews_from, to: a.renews_to, renewing: a.renewing });
      const members = a.visits_used_up ? found.filter((m) => m.visits?.left === 0) : found;
      const by_plan: Record<string, number> = {};
      for (const m of members) by_plan[m.plan] = (by_plan[m.plan] ?? 0) + 1;
      const next = a.offset + a.limit;
      return {
        total: members.length,
        by_plan,
        members: members.slice(a.offset, next),
        next_offset: next < members.length ? next : null,
        ...(members.length > 0 && !seesInvoices(ctx.role, ctx.permissions) && { note: "Prices are left out: they're for the office with invoices." }),
      };
    },
  }),
} satisfies Record<string, AnyTool>;
