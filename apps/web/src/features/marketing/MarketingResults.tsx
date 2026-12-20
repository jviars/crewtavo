/**
 * The top of Marketing → Campaigns (Marketing-Results.dc.html): what marketing brought in over the
 * last 13 weeks, a bar a week with campaign emails and referrals in their own colors, and beside it
 * the figures, each with its weeks as a line: emails sent, texts if any went, review requests,
 * referrals, and referral credits earned. Someone without the Invoices area has no money to see:
 * for them the figures sit in a row on their own.
 */
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { cx } from "@/components/ui/Button";
import { StatsSkeleton } from "@/components/ui/Skeleton";
import { ErrorState } from "@/components/ui/States";
import { supabase, unwrap } from "@/lib/api";
import { formatMoney, formatMoneyCents, formatMoneyCompact, todayIn } from "@/lib/format";
import { t } from "@/lib/i18n";
import { useSession } from "@/lib/session";
import { shortDate } from "../finance/range";
import styles from "./Marketing.module.css";
import { emailsSentHint } from "./automatedForm";
import { EARNED_HINT } from "./Referrals";
import { marketingHistory, marketingSince, moneyTicks, share, type MarketingDay, type MarketingHistory, type MarketingWeek } from "./marketingWeeks";

/** What marketing_summary gives the page: money is null for someone without the Invoices area. */
export interface MarketingSummary {
  credits_owed: number;
  campaign_revenue: number | null;
  opted_out: number;
}

type Open = "reviews" | "referrals";

function useMarketingHistory() {
  const { company } = useSession();
  const today = todayIn(company.timezone);
  return useQuery({
    queryKey: ["marketing-by-day", company.id, today],
    meta: { silent: true },
    // Each day comes added up from the database: a busy quarter has more sends than one request hands over.
    queryFn: async () =>
      marketingHistory(unwrap(await supabase().rpc("marketing_by_day", { p_company: company.id, p_from: marketingSince(today), p_to: today })) as MarketingDay[], today),
  });
}

export function MarketingResults({ summary, onOpen }: { summary: MarketingSummary; onOpen: (tab: Open) => void }) {
  const history = useMarketingHistory();
  const money = summary.campaign_revenue !== null;
  if (history.isPending) return <StatsSkeleton count={5} />;
  if (history.error) return <ErrorState compact error={history.error} onRetry={() => history.refetch()} />;
  const h = history.data;
  const figures = <Figures history={h} summary={summary} onOpen={onOpen} row={!money} />;
  if (!money) {
    return (
      <section className={styles.results} aria-label={t("What marketing did")}>
        <p className={styles.since}>{t("Since {when}", { when: shortDate(h.since) })}</p>
        {figures}
      </section>
    );
  }
  const total = h.totals.campaign + h.totals.referral;
  return (
    <section className={cx(styles.results, styles.resultsHero)} aria-label={t("What marketing brought in")}>
      <div className={styles.hero}>
        <p className={styles.since}>{t("Since {when} · paid work, before tax", { when: shortDate(h.since) })}</p>
        <p className={styles.heroValue}>{formatMoneyCents(total)}</p>
        <p className={styles.heroLead}>{heroWords(h.totals)}</p>
        <div className={styles.keys}>
          <span><i style={{ background: "var(--mk-email)" }} />{t("Campaign emails")} <b>{formatMoneyCents(h.totals.campaign)}</b></span>
          <span><i style={{ background: "var(--mk-referral)" }} />{t("Referrals")} <b>{formatMoneyCents(h.totals.referral)}</b></span>
        </div>
        <MoneyWeeks weeks={h.weeks} />
      </div>
      {figures}
    </section>
  );
}

/** Under the total: where most of it came from, or what will show here once something's paid. */
export function heroWords(totals: Pick<MarketingHistory["totals"], "campaign" | "referral">): string {
  if (totals.campaign <= 0 && totals.referral <= 0) return t("Nothing yet. Work booked after a click in a campaign email, or by a client someone referred, shows here once it's paid.");
  if (totals.referral <= 0) return t("came in from work booked after a click in a campaign email.");
  if (totals.campaign <= 0) return t("came in from clients your clients referred.");
  return totals.referral >= totals.campaign
    ? t("came in from people your marketing reached, most of it from referrals.")
    : t("came in from people your marketing reached, most of it from campaign emails.");
}

/**
 * A bar a week, campaigns on referrals, on a money axis of round steps. Each week says its amounts
 * on hover, and the figure says them all to a screen reader.
 */
function MoneyWeeks({ weeks }: { weeks: MarketingWeek[] }) {
  const { step, top } = moneyTicks(Math.max(0, ...weeks.map((w) => w.campaign + w.referral)));
  const ticks = Array.from({ length: Math.round(top / step) }, (_, i) => (i + 1) * step);
  const said = weeks.map((w) => t("week of {label} {campaign} from campaign emails and {referral} from referrals", { label: w.label, campaign: formatMoney(w.campaign), referral: formatMoney(w.referral) })).join(", ");
  return (
    <figure className={styles.weeks} role="img" aria-label={t("Paid each week: {weeks}", { weeks: said })}>
      <div className={styles.plot} aria-hidden="true" style={{ ["--lines" as string]: ticks.length }}>
        {ticks.map((t) => (
          <span key={t} className={styles.tick} style={{ ["--at" as string]: t / top }}><b>{formatMoneyCompact(t)}</b></span>
        ))}
        {weeks.map((w) => (
          <span key={w.from} className={styles.week} title={t("Week of {label}: {campaign} from campaign emails, {referral} from referrals", { label: w.label, campaign: formatMoney(w.campaign), referral: formatMoney(w.referral) })}>
            {/* One bar, its two parts in proportion: rounded once at the top, whichever part is on top. */}
            <span className={styles.weekBar} style={{ ["--h" as string]: Math.max(0, w.campaign + w.referral) / top }}>
              <i className={styles.weekReferral} style={{ flexGrow: Math.max(0, w.referral) }} />
              <i className={styles.weekCampaign} style={{ flexGrow: Math.max(0, w.campaign) }} />
            </span>
          </span>
        ))}
      </div>
      <div className={styles.weekLabels} aria-hidden="true">
        {weeks.map((w, i) => <span key={w.from}>{i % 2 === 0 ? w.label : ""}</span>)}
      </div>
    </figure>
  );
}

/** The figures, a line of their weeks beside each; Review requests and Referrals open their tabs. */
function Figures({ history, summary, onOpen, row }: { history: MarketingHistory; summary: MarketingSummary; onOpen: (tab: Open) => void; row: boolean }) {
  const { totals, lines } = history;
  const fmt = (n: number) => n.toLocaleString("en-US");
  return (
    <ul className={cx(styles.figs, row && styles.figsRow)} aria-label={t("Marketing figures")}>
      <Figure label={t("Emails sent")} value={fmt(totals.emails)} line={lines.emails} color="email"
        note={emailsSentHint({ emails_sent_30d: totals.emails, automated_sent_30d: totals.automated, opted_out: summary.opted_out })} />
      {totals.texts > 0 && <Figure label={t("Texts sent")} value={fmt(totals.texts)} line={lines.texts} color="texts" note={t("Campaign texts")} />}
      <Figure label={t("Review requests")} value={fmt(totals.asks)} line={lines.asks} color="review"
        note={totals.asks ? t("{percent}% opened the link", { percent: share(totals.askOpens, totals.asks) }) : t("None sent yet")} onClick={() => onOpen("reviews")} />
      <Figure label={t("Referrals")} value={fmt(totals.referrals)} line={lines.referrals} color="referral"
        note={t.plural(totals.won, { one: "{count} became a job", other: "{count} became jobs" }, { count: fmt(totals.won) })} onClick={() => onOpen("referrals")} />
      <Figure label={t("Referral credits earned")} value={formatMoneyCents(summary.credits_owed)} note={t(EARNED_HINT)} />
    </ul>
  );
}

function Figure({ label, value, note, line, color, onClick }: { label: string; value: ReactNode; note: ReactNode; line?: number[]; color?: "email" | "texts" | "review" | "referral"; onClick?: () => void }) {
  const body = (
    <>
      <span className={styles.figLabel}>{label}</span>
      <span className={styles.figValue}>{value}</span>
      <span className={styles.figNote}>{note}</span>
      {line && color && <WeekLine weeks={line} color={color} label={t("{noun} each week, the last {count} weeks: {values}", { noun: label, count: line.length, values: line.join(", ") })} />}
    </>
  );
  return <li className={styles.fig}>{onClick ? <button type="button" className={styles.figButton} onClick={onClick}>{body}</button> : <div className={styles.figBody}>{body}</div>}</li>;
}

/** A figure's weeks as a line over its tint, the busiest week at the top; flat along the bottom when there were none. */
function WeekLine({ weeks, color, label }: { weeks: number[]; color: string; label: string }) {
  const max = Math.max(0, ...weeks);
  const points = weeks.map((n, i) => `${((i / Math.max(1, weeks.length - 1)) * 100).toFixed(2)} ${(max > 0 ? 38 - (Math.max(0, n) / max) * 34 : 38).toFixed(2)}`);
  const line = `M${points.join("L")}`;
  return (
    <svg className={styles.figLine} data-color={color} viewBox="0 0 100 40" preserveAspectRatio="none" role="img" aria-label={label}>
      <path className={styles.figArea} d={`${line}L100 40L0 40Z`} />
      <path className={styles.figStroke} d={line} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
