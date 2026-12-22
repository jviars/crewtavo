/** Tavo looking over the schedule: how full the days are, what clashes, what the driving costs, and what a new address would fit. */
import { z } from "zod";
import { MOST_OVERVIEW_DAYS, scheduleOverview } from "../services/scheduleOverview";
import { companyArg, scopeOf, tool, type AnyTool } from "./tool";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.");

export const overviewTools = {
  schedule_overview: tool({
    description:
      "Look over the schedule ahead: for each day and crew the booked hours, room left (hours), drive time as it stands and if organized, and idle time; double bookings and visits with too little time to drive between; the fullest and emptiest days; the stops that cost the most driving; and visits with no crew, map location or length. Use it instead of adding up get_schedule. With fit_for, also which days and crews suit a job or address best, by room, zones, skills and added driving (find_time only finds gaps between set times). It changes nothing: organize_route and update_visit do.",
    input: z.object({
      from: date.optional().describe("Default today."),
      to: date.optional().describe(`Default six days after from; up to ${MOST_OVERVIEW_DAYS} days in all.`),
      crew_ids: z.array(z.uuid()).min(1).max(50).optional(),
      fit_for: z
        .object({ job_id: z.uuid().optional(), property_id: z.uuid().optional(), address: z.string().trim().min(5).max(300).optional().describe("With its city."), duration_min: z.number().int().min(1).max(1440).optional().describe("Default the job's, else an hour.") })
        .optional(),
      ...companyArg,
    }),
    beta: true,
    run: (ctx, { company_id: _, ...ask }) => scheduleOverview(scopeOf(ctx), ask),
  }),
} satisfies Record<string, AnyTool>;
