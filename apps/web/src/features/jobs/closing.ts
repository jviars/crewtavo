/**
 * Closing or archiving a job from its page. The database takes the visits its schedule made that
 * are still to come off the schedule with it (supabase/migrations/20261113000120_closed_jobs_leave_the_schedule.sql),
 * so the page asks first when there are any, with how many (public.job_visits_to_remove).
 */
import { t } from "@/lib/i18n";

/** What the page asks before closing or archiving a job that loses `going` visits; null when it loses none, and nothing is asked. */
export function closeQuestion(status: "completed" | "archived", jobNumber: number | null, going: number): { title: string; body: string; confirmLabel: string } | null {
  if (!(going > 0)) return null;
  const archiving = status === "archived";
  const number = jobNumber ?? "";
  return {
    title: archiving ? t("Archive job #{number}?", { number }) : t("Close job #{number}?", { number }),
    body: t.plural(going, { one: "This also removes {count} upcoming visit from the schedule. Reopening the job schedules them again.", other: "This also removes {count} upcoming visits from the schedule. Reopening the job schedules them again." }),
    confirmLabel: archiving ? t("Archive job") : t("Close job"),
  };
}
