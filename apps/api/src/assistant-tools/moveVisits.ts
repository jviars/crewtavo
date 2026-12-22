/** Tavo moving visits that are picked rather than a whole day, and a crew marking its own. */
import { crewPeople, localDate, onVisit } from "@crewtavo/core";
import { andList } from "@crewtavo/core/andList";
import { formatter } from "@crewtavo/core/format";
import { msg, translator } from "@crewtavo/core/i18n";
import { MOST_MOVED, type RainDayMiss, type RainDayWay } from "@crewtavo/core/rainDay";
import { z } from "zod";
import { clientNameOf, moveVisits, planMove, updateVisit, type LookedVisit, type MovePlan } from "../services/schedule";
import { companyArg, one, rows, scopeOf, tool, type AnyTool, type ToolContext } from "./tool";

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
      "Mark a visit the person is on themselves (get_schedule): on the way, started or done, forward only, and add a note to it. en_route tells the client right away that the crew is coming, if the business has that message on; completed ends the clocks on it and can set off billing and the business's other rules. It doesn't start a clock: clock_in does. There's no status for work they couldn't do: put why in the note, leave the status, and say the office has to move it. Anyone else's visit is update_visit.",
    input: z.object({
      visit_id: z.uuid(),
      status: z.enum(["en_route", "in_progress", "completed"]).optional(),
      note: z.string().trim().min(1).max(2000).optional().describe("Added under the notes already there."),
      ...companyArg,
    }),
    area: "schedule",
    // Field crew schedule nothing, but move their own visits along (private.visit_field_crew_guard).
    offeredTo: ["field_crew"],
    beta: true,
    run: async (ctx, a) => {
      if (!a.status && !a.note) throw new Error("Give a status, a note, or both.");
      const [visit, members, leads] = await Promise.all([
        one(ctx.db.from("visits").select("title, status, notes, scheduled_on, crew_id, job_id, job:jobs(client:clients(display_name)), assignees:visit_assignees(user_id)").eq("id", a.visit_id).eq("company_id", ctx.companyId).maybeSingle(), "That visit"),
        rows(ctx.db.from("crew_members").select("crew_id, user_id").eq("company_id", ctx.companyId).limit(1000)),
        rows(ctx.db.from("crews").select("id").eq("company_id", ctx.companyId).eq("lead_user_id", ctx.userId)),
      ]);
      if (!onVisit(visit, ctx.userId, crewPeople(members)) && !leads.some((c) => c.id === visit.crew_id)) throw new Error("They aren't on that visit, so it isn't theirs to mark. Whoever runs the schedule can change it (update_visit).");
      const notes = a.note ? [visit.notes?.trim(), a.note].filter(Boolean).join("\n") : undefined;
      if (notes && notes.length > 5000) throw new Error("That visit's notes are full. Put this in a note on the job or the client instead.");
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
