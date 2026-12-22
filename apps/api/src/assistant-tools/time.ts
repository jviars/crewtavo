/**
 * Clocks and timesheets: time as the Timesheets screen and the crew app record it
 * (apps/web/src/features/timesheets, field/fieldData.ts), checked the same way
 * (packages/core/src/pay.ts). The database decides whose time the person can see and change (their
 * own; the office everyone's; a crew lead their crew's) and who may approve it ("Approve
 * timesheets", never your own as a crew lead). Time in a period marked paid is locked.
 */
import { addDays, breakPay, entrySpan, localDate, localTime, mondayOf, teamHours, timeEntryProblem, zonedTimeToUtc } from "@crewtavo/core";
import { z } from "zod";
import { settingsAs } from "../lib/companySettings";
import { changed, companyArg, friendly, one, roleAllows, rows, tool, type ToolContext } from "./tool";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.");
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use 24-hour HH:MM.");
const CATEGORIES = ["visit", "assessment", "drive", "shop", "break", "other"] as const;

/** When something happened: now, or a date and time in the company's zone. */
function momentOf(ctx: ToolContext, at?: { date?: string; time?: string }) {
  if (!at?.time) return new Date();
  return zonedTimeToUtc(at.date ?? localDate(new Date(), ctx.timezone), at.time, ctx.timezone);
}

/** Stop the person's running clocks at `at` (one started after it is left running). */
async function stopClocks(ctx: ToolContext, userId: string, at: Date) {
  const open = await rows(ctx.db.from("time_entries").select("id, started_at").eq("user_id", userId).eq("company_id", ctx.companyId).is("ended_at", null));
  let stopped = 0;
  for (const entry of open) {
    if (Date.parse(entry.started_at) >= at.getTime()) continue;
    const { error } = await ctx.db.from("time_entries").update({ ended_at: at.toISOString() }).eq("id", entry.id);
    if (error) throw new Error(friendly(error.message));
    stopped++;
  }
  return stopped;
}

const together = {
  crew_id: z.uuid().optional().describe("Everyone on this crew at once, its lead too."),
  user_ids: z.array(z.uuid()).min(1).max(50).optional().describe("These people at once."),
};

/**
 * Who a clock for several people is for, once it's sure the person may clock every one of them: the
 * office anyone, a crew lead their own crew, as on the phone's crew clock (apps/web
 * features/field/CrewClockCard.tsx) and in the database's policies. Someone turned off is left out.
 */
async function peopleToClock(ctx: ToolContext, a: { user_id?: string; crew_id?: string; user_ids?: string[] }): Promise<Array<{ id: string; name: string }>> {
  if (a.user_id) throw new Error("Give user_id for one person, or crew_id or user_ids for several, not both.");
  const office = roleAllows(ctx, ["owner", "admin", "office"]);
  if (!office && ctx.role !== "crew_lead") throw new Error("Your role clocks only yourself in and out. A crew lead or the office can do the whole crew.");
  const [members, crews, team] = await Promise.all([
    rows(ctx.db.from("crew_members").select("crew_id, user_id").eq("company_id", ctx.companyId).limit(1000)),
    rows(ctx.db.from("crews").select("id, lead_user_id").eq("company_id", ctx.companyId)),
    rows(ctx.db.from("memberships").select("user_id").eq("company_id", ctx.companyId).eq("active", true)),
  ]);
  // The crews they lead or are on, as the database counts a crew lead's own (private.my_crews).
  const mine = crews.filter((c) => c.lead_user_id === ctx.userId || members.some((m) => m.crew_id === c.id && m.user_id === ctx.userId)).map((c) => c.id);
  const onCrews = (ids: readonly string[]) => [...members.filter((m) => ids.includes(m.crew_id)).map((m) => m.user_id), ...crews.filter((c) => ids.includes(c.id)).map((c) => c.lead_user_id)];
  const wanted = new Set([...(a.user_ids ?? []), ...(a.crew_id ? onCrews([a.crew_id]) : [])]);
  const ids = team.map((m) => m.user_id).filter((id) => wanted.has(id));
  if (!ids.length) throw new Error(a.crew_id ? "Nobody's on that crew. list_crews has who's on each." : "Those people aren't on the team.");
  if (!office && !ids.every((id) => id === ctx.userId || onCrews(mine).includes(id))) throw new Error("A crew lead can clock their own crew in and out. Ask the office for anyone else.");
  const names = new Map((await rows(ctx.db.from("profiles").select("user_id, full_name").in("user_id", ids))).map((p) => [p.user_id, p.full_name]));
  return ids.map((id) => ({ id, name: names.get(id) || "Someone" }));
}

/** The people pinned on the card, by name, so who's clocked is who it said. */
const pinPeople = async (ctx: ToolContext, a: { user_id?: string; crew_id?: string; user_ids?: string[] }) =>
  a.crew_id || a.user_ids ? { crew_id: undefined, user_ids: (await peopleToClock(ctx, a)).map((p) => p.id) } : {};

/** The most entries one look adds up. Past it, it's refused: hours from only some of them would look as right as the whole. */
const ENTRIES_MOST = 25_000;

export const timeTools = {
  list_time: tool({
    description:
      "Time from one date to another (default this week, Monday on), for everyone you can see or one person. totals (on the first page) is all of it: hours by person, breaks counted as the company pays them. entries is a page of it (offset by next_offset until it's null): who, when, how long, what it was (visit, drive, shop, break...), the visit or job, whether it's approved, and clocks still running. For hours alone or labor cost, use team_hours_report if your role has it.",
    input: z.object({
      from: date.optional(),
      to: date.optional(),
      user_id: z.uuid().optional(),
      // An entry is about 600 characters and the chat cuts an answer at 60,000: from a page that's cut, next_offset would step over entries nobody saw.
      limit: z.number().int().min(1).max(80).default(50).describe("Entries a page."),
      offset: z.number().int().min(0).default(0),
      ...companyArg,
    }),
    run: async (ctx, a) => {
      const today = localDate(new Date(), ctx.timezone);
      const from = a.from ?? mondayOf(today);
      const to = a.to ?? addDays(from, 6);
      // id breaks ties, so pages don't overlap or skip any.
      const range = (at: number, last: number) => {
        let q = ctx.db
          .from("time_entries")
          .select("id, user_id, job_id, category, started_at, ended_at, approved_at", { count: "exact" })
          .eq("company_id", ctx.companyId)
          .gte("started_at", zonedTimeToUtc(from, "00:00", ctx.timezone).toISOString())
          .lt("started_at", zonedTimeToUtc(addDays(to, 1), "00:00", ctx.timezone).toISOString());
        if (a.user_id) q = q.eq("user_id", a.user_id);
        return q.order("started_at").order("id").range(at, last);
      };
      // The first page adds up the whole period here, not the AI from a part of it; the database gives
      // at most 1,000 rows a request. The pages after it read only their own entries, so a spreadsheet
      // of a year of them doesn't read the year again for each.
      const adds = a.offset === 0;
      const asked = await range(a.offset, adds ? 999 : a.offset + a.limit - 1);
      const all = await rows(Promise.resolve(asked));
      const total = asked.count ?? all.length;
      if (adds && total > ENTRIES_MOST) throw new Error("That's too much time to add up at once. Ask for fewer days, or one person.");
      while (adds && all.length < total) {
        const more = await rows(range(all.length, all.length + 999));
        if (!more.length) break;
        all.push(...more);
      }
      const shown = all.slice(0, a.limit);
      const ids = [...new Set(all.map((e) => e.user_id))];
      const [profiles, details, settings] = await Promise.all([
        ids.length ? rows(ctx.db.from("profiles").select("user_id, full_name").in("user_id", ids)) : [],
        shown.length ? rows(ctx.db.from("time_entries").select("id, notes, auto_stopped_at, visit:visits(id, title), job:jobs(id, number, title)").in("id", shown.map((e) => e.id))) : [],
        adds ? settingsAs(ctx.db, ctx.companyId) : null,
      ]);
      const names = new Map(profiles.map((p) => [p.user_id, p.full_name]));
      const more = new Map(details.map((d) => [d.id, d]));
      const now = new Date().toISOString();
      const sums = settings && teamHours(all.map((e) => ({ ...e, running: !e.ended_at, ended_at: e.ended_at ?? now })), (id) => names.get(id) ?? "Former team member", () => 0, breakPay(settings));
      const next = a.offset + shown.length;
      return {
        from,
        to,
        timezone: ctx.timezone,
        ...(sums && { totals: {
          hours: sums.hours,
          awaiting_approval_hours: sums.awaiting_approval_hours,
          unpaid_break_hours: sums.unpaid_break_hours,
          // No cost: what people are paid isn't for everyone who sees their hours.
          by_person: sums.by_person.map(({ cost: _, ...p }) => p),
        } }),
        total,
        next_offset: shown.length && next < total ? next : null,
        entries: shown.map(({ job_id: _, ...e }) => ({
          ...e,
          notes: more.get(e.id)?.notes ?? null,
          auto_stopped_at: more.get(e.id)?.auto_stopped_at ?? null,
          visit: more.get(e.id)?.visit ?? null,
          job: more.get(e.id)?.job ?? null,
          name: names.get(e.user_id) ?? null,
          date: localDate(new Date(e.started_at), ctx.timezone),
          start_time: localTime(new Date(e.started_at), ctx.timezone),
          end_time: e.ended_at ? localTime(new Date(e.ended_at), ctx.timezone) : null,
          hours: e.ended_at ? Math.round(((Date.parse(e.ended_at) - Date.parse(e.started_at)) / 3_600_000) * 100) / 100 : null,
          running: !e.ended_at,
        })),
      };
    },
  }),
  clock_in: tool({
    description: "Start someone's clock (default yours) for a visit, an estimate visit, driving, shop time, a break or other work, now or at a time today. Whatever clock they had running stops then: only one runs at a time. A whole crew goes in one call (crew_id or user_ids), by the office or the crew's lead.",
    input: z.object({
      user_id: z.uuid().optional(),
      ...together,
      category: z.enum(CATEGORIES).default("visit"),
      visit_id: z.uuid().optional(),
      job_id: z.uuid().optional(),
      at: time.optional().describe("When they started, today (default now)."),
      notes: z.string().trim().max(500).optional(),
      ...companyArg,
    }),
    area: "time",
    pin: pinPeople,
    run: async (ctx, a) => {
      const userId = a.user_id ?? ctx.userId;
      const at = momentOf(ctx, { time: a.at });
      if (at.getTime() > Date.now() + 60_000) throw new Error("You can't clock in for later. Add the time once it's worked.");
      const visit = a.visit_id ? await one(ctx.db.from("visits").select("id, job_id").eq("id", a.visit_id).eq("company_id", ctx.companyId).maybeSingle(), "That visit") : null;
      if (a.crew_id || a.user_ids) {
        const people = await peopleToClock(ctx, a);
        const running = await rows(ctx.db.from("time_entries").select("user_id, visit_id, category, started_at").eq("company_id", ctx.companyId).in("user_id", people.map((p) => p.id)).is("ended_at", null));
        // As the phone's crew clock does it (field/fieldActions.ts setClock): someone already on it is left alone, and a newer clock wins.
        const already = (id: string) => running.some((e) => e.user_id === id && (visit ? e.visit_id === visit.id : !e.visit_id && e.category === a.category));
        const newer = (id: string) => running.some((e) => e.user_id === id && Date.parse(e.started_at) >= at.getTime());
        const left = people.filter((p) => already(p.id) || newer(p.id));
        const starting = people.filter((p) => !left.includes(p));
        // One insert: with it, the database stops whatever clock each of them had running (private.one_running_clock).
        if (starting.length) {
          await rows(ctx.db.from("time_entries").insert(starting.map((p) => ({ company_id: ctx.companyId, user_id: p.id, category: a.category, visit_id: visit?.id ?? null, job_id: visit?.job_id ?? a.job_id ?? null, started_at: at.toISOString(), notes: a.notes ?? null }))).select("id"));
        }
        return {
          clocked_in: starting.map((p) => p.name),
          started_at: localTime(at, ctx.timezone),
          ...(left.length && { left_as_they_were: left.map((p) => `${p.name}: ${already(p.id) ? "already on that clock" : "a clock that started after then is running"}`) }),
        };
      }
      const stopped = await stopClocks(ctx, userId, at);
      const made = await one(
        ctx.db
          .from("time_entries")
          .insert({ company_id: ctx.companyId, user_id: userId, category: a.category, visit_id: visit?.id ?? null, job_id: visit?.job_id ?? a.job_id ?? null, started_at: at.toISOString(), notes: a.notes ?? null })
          .select("id")
          .single(),
        "The time entry",
      );
      return { entry_id: made.id, started_at: at.toISOString(), stopped_clocks: stopped };
    },
  }),
  clock_out: tool({
    description: "Stop someone's running clock (default yours), or a whole crew's (crew_id or user_ids), now or at a time today.",
    input: z.object({ user_id: z.uuid().optional(), ...together, at: time.optional().describe("When they stopped, today (default now)."), ...companyArg }),
    area: "time",
    pin: pinPeople,
    run: async (ctx, a) => {
      if (a.crew_id || a.user_ids) {
        const people = await peopleToClock(ctx, a);
        const at = momentOf(ctx, { time: a.at });
        if (at.getTime() > Date.now() + 60_000) throw new Error("You can't clock out for later. Do it once they've stopped.");
        const stopped = await rows(ctx.db.from("time_entries").update({ ended_at: at.toISOString() }).eq("company_id", ctx.companyId).in("user_id", people.map((p) => p.id)).is("ended_at", null).lt("started_at", at.toISOString()).select("user_id"));
        const out = people.filter((p) => stopped.some((e) => e.user_id === p.id));
        const none = people.filter((p) => !out.includes(p)).map((p) => p.name);
        return { clocked_out: out.map((p) => p.name), stopped_at: localTime(at, ctx.timezone), ...(none.length && { had_no_clock_running_then: none }) };
      }
      const stopped = await stopClocks(ctx, a.user_id ?? ctx.userId, momentOf(ctx, { time: a.at }));
      return stopped ? { stopped_clocks: stopped } : { stopped_clocks: 0, note: "No clock was running." };
    },
  }),
  save_time_entry: tool({
    description: "Add time someone worked (no entry_id), or fix an entry (entry_id): the date, start and end times (an end before the start means past midnight), what it was, and the visit or job. Between a minute and 16 hours, not in the future, not over another of their entries. Time that's been approved or paid can only be changed by those allowed to.",
    input: z.object({
      entry_id: z.uuid().optional(),
      user_id: z.uuid().optional().describe("Default you (for a new entry)."),
      date,
      start_time: time,
      end_time: time,
      category: z.enum(CATEGORIES).default("other"),
      visit_id: z.uuid().nullable().optional(),
      job_id: z.uuid().nullable().optional(),
      notes: z.string().trim().max(500).nullable().optional(),
      ...companyArg,
    }),
    area: "time",
    run: async (ctx, a) => {
      const span = entrySpan(a.date, a.start_time, a.end_time, ctx.timezone);
      if (!span) throw new Error("Give the date and the start and end times.");
      const current = a.entry_id ? await one(ctx.db.from("time_entries").select("user_id").eq("id", a.entry_id).eq("company_id", ctx.companyId).maybeSingle(), "That time entry") : null;
      const userId = current?.user_id ?? a.user_id ?? ctx.userId;
      const nearby = await rows(
        ctx.db
          .from("time_entries")
          .select("id, started_at, ended_at")
          .eq("company_id", ctx.companyId)
          .eq("user_id", userId)
          .gte("started_at", new Date(span.startAt.getTime() - 24 * 3_600_000).toISOString())
          .lt("started_at", span.endAt.toISOString()),
      );
      const problem = timeEntryProblem(span, nearby.filter((e) => e.id !== a.entry_id));
      if (problem) throw new Error(problem);
      const visit = a.visit_id ? await one(ctx.db.from("visits").select("id, job_id").eq("id", a.visit_id).eq("company_id", ctx.companyId).maybeSingle(), "That visit") : null;
      const row = {
        started_at: span.startAt.toISOString(),
        ended_at: span.endAt.toISOString(),
        category: a.category,
        ...(a.visit_id !== undefined && { visit_id: visit?.id ?? null, job_id: visit?.job_id ?? a.job_id ?? null }),
        ...(a.visit_id === undefined && a.job_id !== undefined && { job_id: a.job_id }),
        ...(a.notes !== undefined && { notes: a.notes || null }),
      };
      if (a.entry_id) {
        // A fixed entry is no longer a guess.
        await changed(ctx.db.from("time_entries").update({ ...row, auto_stopped_at: null }).eq("id", a.entry_id).select("id"), "That time entry");
        return { entry_id: a.entry_id, saved: true };
      }
      const made = await one(ctx.db.from("time_entries").insert({ ...row, company_id: ctx.companyId, user_id: userId }).select("id").single(), "The time entry");
      return { entry_id: made.id, saved: true };
    },
  }),
  delete_time_entry: tool({
    description: "Delete a time entry. Approved time can only be deleted by the office; paid time not at all until its paid mark is taken back.",
    input: z.object({ entry_id: z.uuid(), ...companyArg }),
    area: "time",
    destructive: true,
    run: async (ctx, a) => {
      await changed(ctx.db.from("time_entries").delete().eq("id", a.entry_id).eq("company_id", ctx.companyId).select("id"), "That time entry");
      return { deleted: true };
    },
  }),
  approve_time: tool({
    description: "Approve finished time: these entries, or everyone's (or these people's) from one date to another. Running clocks are left. Needs \"Approve timesheets\"; only an owner approves their own time, so anyone else's own is left (a crew lead's for the office, the office's for an owner). Approved time is costed at the person's pay rate then.",
    input: z.object({ entry_ids: z.array(z.uuid()).max(2000).optional(), user_ids: z.array(z.uuid()).max(200).optional(), from: date.optional(), to: date.optional(), ...companyArg }),
    area: "time",
    run: async (ctx, a) => {
      let q = ctx.db.from("time_entries").update({ approved_at: new Date().toISOString(), approved_by: ctx.userId }).eq("company_id", ctx.companyId).is("approved_at", null).not("ended_at", "is", null);
      // Their own time is an owner's to approve (the database refuses the rest), so it's left out.
      if (ctx.role !== "owner") q = q.neq("user_id", ctx.userId);
      if (a.entry_ids) q = q.in("id", a.entry_ids);
      else {
        if (!a.from || !a.to) throw new Error("Give entry_ids, or from and to dates.");
        q = q.gte("started_at", zonedTimeToUtc(a.from, "00:00", ctx.timezone).toISOString()).lt("started_at", zonedTimeToUtc(addDays(a.to, 1), "00:00", ctx.timezone).toISOString());
        if (a.user_ids) q = q.in("user_id", a.user_ids);
      }
      const { data, error } = await q.select("id");
      if (error) throw new Error(friendly(error.message));
      return { approved: data?.length ?? 0 };
    },
  }),
  unapprove_time: tool({
    description: "Take back the approval on these entries, so they can be changed. Not for time in a period marked paid.",
    input: z.object({ entry_ids: z.array(z.uuid()).min(1).max(2000), ...companyArg }),
    area: "time",
    run: async (ctx, a) => {
      const { data, error } = await ctx.db.from("time_entries").update({ approved_at: null, approved_by: null }).in("id", a.entry_ids).eq("company_id", ctx.companyId).select("id");
      if (error) throw new Error(friendly(error.message));
      return { unapproved: data?.length ?? 0 };
    },
  }),
};
