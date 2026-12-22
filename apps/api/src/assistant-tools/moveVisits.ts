/** Tavo moving visits that are picked rather than a whole day, and a crew marking its own. */
import { crewPeople, localDate, onVisit } from "@crewtavo/core";
import { andList } from "@crewtavo/core/andList";
import { formatter } from "@crewtavo/core/format";
import { msg, translator } from "@crewtavo/core/i18n";
import { MOST_MOVED, type RainDayMiss, type RainDayWay } from "@crewtavo/core/rainDay";
import { z } from "zod";
import { clientNameOf, moveVisits, planMove, updateVisit, type LookedVisit, type MovePlan } from "../services/schedule";
import { withNote } from "./schedule";
import { companyArg, friendly, one, rows, scopeOf, tool, type AnyTool, type ToolContext } from "./tool";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.");
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use 24-hour HH:MM.");

/** Why a client won't hear, as the Rain day list says it (apps/web SchedulePage.tsx RAIN_DAY_WHY). */
const WHY_CALL: Record<RainDayMiss, string> = {
  notices_off: msg("clients aren't told when a visit moves"),
  cant_send: msg("the “Visit moved” message is on, but there's no way to send it yet"),
  past: msg("clients aren't told about a day that's gone"),
  not_client_visit: msg("not a client visit"),
  started: msg("already on the way or under way"),
  no_client: msg("no client on this visit"),
  archived: msg("the client is archived"),
  conditions: msg("the “Visit moved” message leaves them out"),
  no_email: msg("no email on file"),
  no_phone: msg("no mobile number on file"),
  texts_off: msg("their number texted STOP"),
  no_contact: msg("no email or phone on file"),
};
const WAYS: Record<RainDayWay, string> = { email: msg("email", "channel"), text: msg("text", "channel") };
/** The reasons that are the whole business's, said once, and the visits with nobody to tell. */
const EVERYONE: readonly RainDayMiss[] = ["notices_off", "cant_send", "past"];
const NOBODY: readonly RainDayMiss[] = ["not_client_visit", "no_client"];

const nameOf = (v: LookedVisit) => [clientNameOf(v), v.title].filter(Boolean).join(": ");

/** What a move does, for its card (in the language of whoever reads it) and its answer: how many, who hears, whom to call, what stays put and what to watch out for. */
function moveFacts(ctx: ToolContext, plan: MovePlan) {
  const t = translator(ctx.locale);
  const words = formatter(t.locale, { country: ctx.country });
  const everyone = plan.stops.find((s) => s.miss && EVERYONE.includes(s.miss))?.miss;
  const told = plan.stops.filter((s) => s.heard);
  const call = plan.stops.filter((s) => s.miss && !NOBODY.includes(s.miss));
  const staying = plan.staying.map(({ visit, why }) => `${nameOf(visit)}: ${t(why)}`);
  if (plan.unmatched) staying.push(t.plural(plan.unmatched, { one: "{count} more that weren't found, or no longer match", other: "{count} more that weren't found, or no longer match" }));
  return {
    visits_moving: plan.moves.length,
    ...(!plan.stops.length && { clients_told: plan.moves.some((m) => m.fields.starts_at) ? t("Nobody: Crewtavo doesn't write to them over less than an hour, or a later start within their arrival window") : t("Nobody: their day and time stay as they were") }),
    ...(told.length && { clients_told: told.map((s) => `${s.client}: ${andList(s.heard!.map((way) => t(WAYS[way])), t)}`) }),
    ...(call.length && {
      clients_to_call: [
        ...(everyone ? [t("Crewtavo tells none of these: {why}.", { why: t(WHY_CALL[everyone]) })] : []),
        ...call.map((s) => [
          `${s.client ?? s.title}, ${s.phone ?? t("no phone on file")}`,
          `${s.title}, ${s.starts_at ? words.time(s.starts_at, ctx.timezone) : t("anytime")}${s.address ? `, ${s.address}` : ""}`,
          !everyone && t(WHY_CALL[s.miss!]),
          s.note && t("getting in: {note}", { note: s.note }),
        ].filter(Boolean).join(" · ")),
      ],
    }),
    ...(staying.length && { staying_put: staying }),
    ...(plan.warnings.length && { warnings: plan.warnings }),
  };
}

/** A visit the person is on: listed on it, on its crew, or that crew's lead. */
async function myVisit(ctx: ToolContext, id: string) {
  const [visit, members, leads] = await Promise.all([
    one(ctx.db.from("visits").select("title, status, notes, scheduled_on, crew_id, job_id, job:jobs(client:clients(display_name)), assignees:visit_assignees(user_id)").eq("id", id).eq("company_id", ctx.companyId).maybeSingle(), "That visit"),
    rows(ctx.db.from("crew_members").select("crew_id, user_id").eq("company_id", ctx.companyId).limit(1000)),
    rows(ctx.db.from("crews").select("id").eq("company_id", ctx.companyId).eq("lead_user_id", ctx.userId)),
  ]);
  if (!onVisit(visit, ctx.userId, crewPeople(members)) && !leads.some((c) => c.id === visit.crew_id)) throw new Error("They aren't on that visit, so it isn't theirs to mark. Whoever runs the schedule can change it (update_visit).");
  return visit;
}

/** Why a visit couldn't be done, as the phone's "Couldn't do it" has it (visit_misses.reason, the web app's visitMiss.ts). */
const NOT_DONE = ["no_access", "animal", "nobody_there", "client_said_no", "weather", "equipment", "other"] as const;
/** What report_visit_miss answers when there was nothing to report: the visit had moved on, and stays as it is. */
const NOT_REPORTED: Record<string, string> = {
  moved: "The office has moved this visit to another day since, so there was nothing to report.",
  under_way: "Somebody has set off for this visit or started it since, so it was left as it is and nobody was told. If it still can't be done, report it again.",
  completed: "This visit is already done, so nothing was reported. The office can reopen it.",
  cancelled: "This visit was cancelled already, so there was nothing to report.",
};

/** What stops a report before there's a card for it, as well as when it runs. */
function checkReport(a: { not_done_because?: string; status?: string; note?: string }) {
  if (!a.not_done_because) return;
  if (a.status) throw new Error("Give not_done_because or a status, not both: a visit they couldn't do goes back to scheduled.");
  if (a.not_done_because === "other" && !a.note) throw new Error("Say what happened in a note, so the office knows.");
  if (a.note && a.note.length > 1000) throw new Error("Keep the note to the office under 1,000 characters.");
}

type MyVisit = Awaited<ReturnType<typeof myVisit>>;
const underWay = (status: string) => status === "en_route" || status === "in_progress";

/** The phone offers "Couldn't do it" on a visit under way, or on its day or after: one still to come is the office's to move. */
function checkDay(ctx: ToolContext, visit: MyVisit) {
  if (underWay(visit.status)) return;
  if (!visit.scheduled_on) throw new Error("That visit has no date yet, so there's nothing to report. Whoever runs the schedule books it.");
  if (visit.scheduled_on > localDate(new Date(), ctx.timezone)) throw new Error(`That visit is on ${visit.scheduled_on}, which hasn't come yet. Check which one they meant (get_schedule). One they won't be able to do is for whoever runs the schedule to move.`);
}

/** What a report's card was made from: the visit's day and status then, and when. */
const cardOf = (visit: MyVisit) => [visit.scheduled_on ?? "", visit.status, new Date().toISOString()].join("|");
function readCard(version: string | undefined) {
  const [day, status, at] = version?.split("|") ?? [];
  return status && at && !Number.isNaN(Date.parse(at)) ? { day: day || null, status, at } : null;
}

/**
 * "Couldn't do it", as the phone sends it (report_visit_miss): the people who schedule are told, the
 * clocks on the visit end, and it goes back to scheduled, so nothing bills. One OK'd on a card goes by
 * the day and the time it was asked, so a visit moved or started since is left alone. The same report
 * still open is only said again: the office isn't told twice.
 */
async function reportNotDone(ctx: ToolContext, visit: MyVisit, id: string, reason: (typeof NOT_DONE)[number], note: string | null, version: string | undefined) {
  const card = readCard(version);
  if (!card) checkDay(ctx, visit);
  const day = card ? card.day : visit.scheduled_on;
  // The database looks for a start by someone else since `p_at`, for three days: a card can wait longer, and the start may be their own.
  const startedSince = card && underWay(visit.status) && visit.status !== card.status;
  const open = await rows(ctx.db.from("visit_misses").select("reason, note, reported_by").eq("company_id", ctx.companyId).eq("visit_id", id).is("handled_at", null).limit(1));
  const said = open.some((m) => m.reported_by === ctx.userId && m.reason === reason && (m.note ?? null) === note);
  const { data: became, error } = startedSince
    ? { data: "under_way", error: null }
    : said
      ? { data: "told", error: null }
      : await ctx.db.rpc("report_visit_miss", { p_visit: id, p_id: crypto.randomUUID(), p_reason: reason, ...(note && { p_note: note }), ...(day && { p_day: day }), ...(card && { p_at: card.at }) });
  if (error) throw new Error(friendly(error.message));
  const name = [visit.job?.client?.display_name, visit.title].filter(Boolean).join(": ");
  if (became !== "told") {
    // Only a report ends the clocks on a visit, so theirs may still count on one that was moved or called off.
    const clock = await rows(ctx.db.from("time_entries").select("id").eq("company_id", ctx.companyId).eq("user_id", ctx.userId).eq("visit_id", id).is("ended_at", null).limit(1));
    const why = NOT_REPORTED[became ?? ""] ?? "It wasn't reported. Look at the visit again.";
    return { visit: name, reported: false, note: clock.length ? `${why} Their own clock is still running on it: offer to stop it (clock_out) or put them on driving or other work (clock_in).` : why };
  }
  return { visit: name, on: day, reported: true, status: "scheduled", note: `${said ? "The office had this report already. " : ""}The people who schedule know. The visit is back to scheduled and nothing is billed. The client hasn't been told.` };
}

/** The visit's checklists with something required that nobody has finished: the phone stops a crew over these before it completes a visit. */
async function checklistsLeft(ctx: ToolContext, visitId: string, jobId: string): Promise<string[]> {
  const { data: ids } = await ctx.db.rpc("job_checklists", { p_job: jobId });
  if (!ids?.length) return [];
  const [lists, filled] = await Promise.all([
    rows(ctx.db.from("checklist_templates").select("id, name, items").eq("company_id", ctx.companyId).in("id", ids)),
    rows(ctx.db.from("checklist_responses").select("template_id, completed_at").eq("visit_id", visitId)),
  ]);
  return lists
    .filter((l) => (l.items as Array<{ required?: boolean }>).some((i) => i.required) && !filled.some((f) => f.template_id === l.id && f.completed_at))
    .map((l) => l.name);
}

const STATUS_WORDS: Record<string, string> = { unscheduled: "waiting for a date", scheduled: "scheduled", en_route: "on the way", in_progress: "started", completed: "done", cancelled: "cancelled" };

export const visitTools = {
  move_visits: tool({
    description:
      `Move the visits picked (up to ${MOST_MOVED}) to another day, crew or person, or to start later or earlier. Pick them by visit_ids (get_schedule), or by from_date narrowed by crew, person, client or start time: a visit has to match all that's given. When someone's out, user_id with to_crew_id or to_user_id hands over their visits and takes them off. Only visits still to be done move, and one day of multi-day work moves alone. The answer names those that stayed, the clients Crewtavo tells ten minutes later that their visit moved (if the business has that message on), the clients to call because they won't hear, and warnings (double bookings, a day off, a full day). With save false it only shows all that, so it also answers who'd need a call if a day is rained out. Use it for a rain day when some stay or the person wants that list; rain_day moves everything and doesn't say. A recurring job's usual day or crew from now on is update_jobs.`,
    input: z.object({
      visit_ids: z.array(z.uuid()).min(1).max(MOST_MOVED).optional(),
      from_date: date.optional().describe("The day they're on."),
      crew_id: z.uuid().optional().describe("Only this crew's."),
      user_id: z.uuid().optional().describe("Only the ones this person is on."),
      client_id: z.uuid().optional(),
      starts_from: time.optional().describe("Only those with a start time from this on."),
      starts_before: time.optional(),
      except_visit_ids: z.array(z.uuid()).max(500).optional().describe("Leave these where they are."),
      to_date: date.optional(),
      to_crew_id: z.uuid().optional(),
      to_user_id: z.uuid().optional().describe("This person instead of user_id, or of everyone on them."),
      minutes_later: z.number().int().min(-1439).max(1439).optional().describe("Negative for earlier. Set times only."),
      save: z.boolean().default(true),
      ...companyArg,
    }),
    area: "schedule",
    beta: true,
    // The visits themselves are pinned, so what moves is what the card named, not whatever matches later.
    pin: async (ctx, a) => {
      const plan = await planMove(scopeOf(ctx), ctx.env, a, ctx.locale);
      return { visit_ids: plan.moves.map((m) => m.visit.id), except_visit_ids: undefined, ...moveFacts(ctx, plan) };
    },
    run: async (ctx, a) => {
      const scope = scopeOf(ctx);
      const plan = await planMove(scope, ctx.env, a);
      const { visits_moving, ...facts } = moveFacts(ctx, plan);
      const words = formatter("en", { country: ctx.country });
      const when = (v: LookedVisit) => `${words.day(v.scheduled_on!)}, ${v.starts_at ? words.time(v.starts_at, ctx.timezone) : "anytime"}`;
      const named = (moves: MovePlan["moves"]) => moves.map((m) => `${nameOf(m.visit)} (${when(m.after)})`);
      if (!a.save) return { saved: false, visits_moving, would_move: named(plan.moves), ...facts };
      const { moved, failed } = await moveVisits(scope, plan);
      return {
        saved: true,
        visits_moved: moved.length,
        moved: named(moved),
        ...(failed.length && { not_moved: failed.map(({ visit, why }) => `${nameOf(visit)}: ${why}`), note: "Some weren't moved: say which. Who's told and who to call counts them as moved." }),
        ...facts,
      };
    },
  }),
  mark_my_visit: tool({
    description:
      "Mark a visit the person is on themselves (get_schedule): on the way, started or done, forward only, and add a note to it. en_route tells the client right away that the crew is coming, if the business has that message on; completed ends the clocks on it and can set off billing and the business's other rules. It doesn't start a clock: clock_in does. For work they couldn't do (a locked gate, a dog, nobody there), on its day or after, give not_done_because and no status: it tells the people who schedule, ends the clocks on it and puts it back to scheduled, so nothing is billed. The client isn't told; the office decides what's next. Anyone else's visit is update_visit.",
    input: z.object({
      visit_id: z.uuid(),
      status: z.enum(["en_route", "in_progress", "completed"]).optional(),
      not_done_because: z.enum(NOT_DONE).optional().describe("Why they couldn't do it. other needs a note."),
      note: z.string().trim().min(1).max(2000).optional().describe("Added under the notes already there. With not_done_because, what the office should know (1,000 characters)."),
      as_shown: z.array(z.object({ version: z.string() })).optional().describe("Leave out: Crewtavo fills it in."),
      ...companyArg,
    }),
    area: "schedule",
    // Field crew schedule nothing, but move their own visits along (private.visit_field_crew_guard).
    offeredTo: ["field_crew"],
    beta: true,
    pin: async (ctx, a) => {
      checkReport(a);
      if (!a.not_done_because) return {};
      const visit = await myVisit(ctx, a.visit_id);
      checkDay(ctx, visit);
      return { as_shown: [{ version: cardOf(visit) }] };
    },
    run: async (ctx, a) => {
      checkReport(a);
      if (!a.status && !a.note && !a.not_done_because) throw new Error("Give a status, a note, or both, or not_done_because.");
      const visit = await myVisit(ctx, a.visit_id);
      if (a.not_done_because) return reportNotDone(ctx, visit, a.visit_id, a.not_done_because, a.note ?? null, a.as_shown?.[0]?.version);
      const notes = a.note ? withNote(visit.notes, a.note) : undefined;
      const after = await updateVisit(scopeOf(ctx), a.visit_id, { ...(a.status && { status: a.status, forward_only: true }), ...(notes && { notes }) });
      // A visit that's past that step already is left at its own, but the note still goes on.
      const behind = "skipped" in after;
      if (behind && notes) await updateVisit(scopeOf(ctx), a.visit_id, { notes });
      const left = a.status === "completed" && !behind && visit.job_id ? await checklistsLeft(ctx, a.visit_id, visit.job_id) : [];
      const says = [
        behind && `It was already ${STATUS_WORDS[after.status] ?? after.status}, so its status wasn't changed.`,
        !behind && a.status && visit.scheduled_on && visit.scheduled_on !== localDate(new Date(), ctx.timezone) && `It's on the schedule for ${visit.scheduled_on}, not today: check it was the one they meant.`,
        left.length && `Not filled in: ${left.join(", ")}. The office will see it's unfinished; they can fill it in on the visit's page.`,
      ].filter(Boolean);
      return {
        visit: [visit.job?.client?.display_name, visit.title].filter(Boolean).join(": "),
        status: after.status,
        ...(notes && { note_added: true }),
        ...(says.length && { note: says.join(" ") }),
      };
    },
  }),
} satisfies Record<string, AnyTool>;
