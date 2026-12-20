/**
 * The company's yearly revenue goal and target job margin (company_private_settings): the goal at
 * the foot of the Overview's side figures, a bar with a tick where an even pace would be by today,
 * and the dialog an owner sets both in (opened from there and from Profit's target).
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { DecimalInput } from "@/components/ui/DecimalInput";
import { Dialog } from "@/components/ui/Dialog";
import { Field, FormChecks, FormError } from "@/components/ui/Field";
import { Skeleton } from "@/components/ui/Skeleton";
import { ErrorState } from "@/components/ui/States";
import { supabase, unwrap } from "@/lib/api";
import { mergeSettings } from "@/lib/companySettings";
import { decimalPoint } from "@/lib/decimal";
import { currencySymbol, dateLocale, formatMoney, todayIn } from "@/lib/format";
import { everyRow } from "@/lib/paging";
import { hasRole, useSession } from "@/lib/session";
import styles from "./Parts.module.css";
import { resolveRange } from "./range";
import { sum } from "./shared";
import { t, T } from "@/lib/i18n";

/** The goals as saved, and what's been collected this year so far. */
export function useGoals() {
  const { company } = useSession();
  const tz = company.timezone;
  const today = todayIn(tz);
  const year = today.slice(0, 4);
  return useQuery({
    queryKey: ["finance", company.id, "goal", year],
    queryFn: async () => {
      const db = supabase();
      const yearRange = resolveRange("year", today, tz);
      const [settings, payments] = await Promise.all([
        // The goals are kept apart from the settings crews read (company_private_settings); saving them below still goes through the company.
        db.from("company_private_settings").select("settings").eq("company_id", company.id).maybeSingle(),
        everyRow(() => db.from("payments").select("amount").eq("company_id", company.id).gte("received_at", yearRange.start)),
      ]);
      const s = (unwrap(settings)?.settings ?? {}) as Record<string, unknown>;
      return { settings: s, goal: Number(s.revenue_goal ?? 0), margin: Number(s.margin_target ?? 0), ytd: sum(payments, (p) => Number(p.amount)) };
    },
  });
}

/** This year's revenue goal: what's collected of it, a bar with a tick at an even pace, and whether that's ahead. */
export function RevenueGoal() {
  const session = useSession();
  const today = todayIn(session.company.timezone);
  const year = today.slice(0, 4);
  const [editing, setEditing] = useState(false);
  const query = useGoals();
  const isAdmin = hasRole(session, "admin");
  const head = (action?: ReactNode) => (
    <div className={styles.goalHead}>
      <h2 className={styles.goalTitle} id="fin-goal">{t("{year} revenue goal", { year })}</h2>
      {action}
    </div>
  );
  if (!query.data)
    return (
      <section className={styles.goal} aria-labelledby="fin-goal">
        {head()}
        {query.error ? <ErrorState compact error={query.error} onRetry={() => query.refetch()} /> : <div style={{ display: "grid", gap: 10 }} aria-hidden="true"><Skeleton width="70%" height={18} /><Skeleton height={10} radius={999} /></div>}
      </section>
    );
  const { goal, ytd } = query.data;
  const dayOfYear = Math.floor((Date.parse(today) - Date.parse(`${year}-01-01`)) / 86_400_000) + 1;
  const daysInYear = Number(year) % 4 === 0 ? 366 : 365;
  const pace = dayOfYear / daysInYear;
  const progress = goal > 0 ? ytd / goal : 0;
  const projected = ytd / pace;
  const ahead = progress >= pace;
  return (
    <section className={styles.goal} aria-labelledby="fin-goal">
      {head(isAdmin && goal > 0 && <button type="button" className={styles.link} onClick={() => setEditing(true)}>{t("Edit goal")}</button>)}
      {goal > 0 ? (
        <>
          <div className={styles.goalValue}><T text="{collected} <small>of {goal}</small>" collected={formatMoney(ytd)} goal={formatMoney(goal)} small={(part) => <small>{part}</small>} /></div>
          <div className={styles.track} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, Math.round(progress * 100))} aria-label={t("Progress to revenue goal")}>
            <span className={styles.trackFill} style={{ width: `${Math.min(100, progress * 100)}%` }} />
            <span className={styles.trackPace} style={{ left: `${pace * 100}%` }} title={t("Where an even pace would be by today")} />
          </div>
          <p className={styles.goalState} data-tone={ahead ? "good" : "warning"}>
            {progress >= 1 ? t("Goal reached") : ahead ? t("Ahead of even pace by {amount}", { amount: formatMoney(ytd - goal * pace) }) : t("Behind even pace by {amount}", { amount: formatMoney(goal * pace - ytd) })}
          </p>
          <p className={styles.goalNote}>{t("{percent}% there · on track for {amount}", { percent: Math.round(progress * 100), amount: formatMoney(projected) })}</p>
        </>
      ) : (
        <p className={styles.goalNote}>
          {t("No goal set. {amount} collected so far this year.", { amount: formatMoney(ytd) })}
          {isAdmin && <> <button type="button" className={styles.link} onClick={() => setEditing(true)}>{t("Set a revenue goal")}</button></>}
        </p>
      )}
      {editing && <GoalDialog settings={query.data.settings} onClose={() => setEditing(false)} />}
    </section>
  );
}

/** The revenue goal and target job margin, saved together; only these two, so nothing else is overwritten. */
export function GoalDialog({ settings, onClose }: { settings: Record<string, unknown>; onClose: () => void }) {
  const { company } = useSession();
  const queryClient = useQueryClient();
  const [goal, setGoal] = useState(settings.revenue_goal ? String(settings.revenue_goal) : "");
  const [margin, setMargin] = useState(settings.margin_target ? String(settings.margin_target) : "");
  const save = useMutation({
    meta: { inline: true, success: t("Goals saved") },
    mutationFn: async () => {
      const m = margin.trim() ? Number(margin) : null;
      const g = goal.trim() ? Number(decimalPoint(goal)) : null;
      if (g !== null && !(g >= 0 && g < 1e10)) throw new Error(t("Enter a revenue goal of {currency}0 or more.", { currency: currencySymbol() }));
      if (m !== null && !(m >= 0 && m < 100)) throw new Error(t("Target margin must be between 0 and 99%."));
      // Only these two, so a change made elsewhere meanwhile isn't overwritten.
      await mergeSettings(company.id, { revenue_goal: g || null, margin_target: m });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["finance", company.id] });
      onClose();
    },
  });
  return (
    <Dialog open onClose={onClose} title={t("Goals")} size="sm">
      <form className="stack" onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
        <Field label={t("Yearly revenue goal")} hint={t("Collected from {date}, against an even pace through the year.", { date: new Date("2026-01-01T12:00:00Z").toLocaleDateString(dateLocale(), { month: "long", day: "numeric", timeZone: "UTC" }) })}>
          <div className="input-group"><span className="addon">{currencySymbol()}</span><input className="input" inputMode="decimal" value={goal} onChange={(e) => setGoal(e.target.value.replace(/[^0-9.,]/g, ""))} placeholder="500,000" autoFocus /></div>
        </Field>
        <Field label={t("Target job margin")} optional hint={t("Jobs under it are counted on Profit.")}>
          <div className="input-group"><DecimalInput className="input" inputMode="decimal" value={margin} onChange={(e) => setMargin(e.target.value.replace(/[^0-9.]/g, ""))} placeholder="30" style={{ paddingLeft: 12, paddingRight: 32 }} /><span className="addon addon-right">%</span></div>
        </Field>
        <FormError error={save.error} />
        <div className="form-actions"><FormChecks /><Button onClick={onClose}>{t("Cancel")}</Button><Button type="submit" variant="primary" loading={save.isPending}>{t("Save goals")}</Button></div>
      </form>
    </Dialog>
  );
}
