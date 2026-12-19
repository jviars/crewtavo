/**
 * Beside Marketing → Campaigns: where new clients came from in the past 90 days, counted as Metrics
 * counts them (leadSource), since that's the question marketing answers (Jobber's Marketing opens
 * with its top sources). Metrics → Sales has the rest: quotes sent and won by source. A ring of
 * them, each in its own color (Marketing-Results.dc.html), with the colors keyed beside the names.
 */
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Section } from "@/components/ui/Section";
import { SectionSkeleton } from "@/components/ui/Skeleton";
import { EmptyState, ErrorState } from "@/components/ui/States";
import { supabase } from "@/lib/api";
import { everyRow } from "@/lib/paging";
import { can, useSession } from "@/lib/session";
import styles from "./Marketing.module.css";
import { SourceMark } from "./SourceMark";
import { leadSource } from "./website";
import { t } from "@/lib/i18n";

const DAYS = 90;
const SHOWN = 6;

// First match wins, as SourceMark's do: the networks in their brand's color, the usual ways in their
// own, anything else one of three more, and what's not recorded or lumped together gray.
const COLORS: Array<[RegExp, string]> = [
  [/^(everything else|not recorded)$/i, "var(--src-other)"],
  [/google/i, "var(--src-google)"],
  [/facebook|\bfb\b/i, "var(--src-facebook)"],
  [/instagram/i, "var(--src-instagram)"],
  [/referr|word of mouth/i, "var(--mk-referral)"],
  [/postcard|mailer|flyer|direct mail/i, "var(--src-mail)"],
  [/\b(yard )?signs?\b/i, "var(--src-sign)"],
  [/\bbids?\b/i, "var(--src-bid)"],
  [/phone|\bcall/i, "var(--src-phone)"],
  [/e-?mail|newsletter/i, "var(--mk-email)"],
  [/website|web form|\bform\b/i, "var(--src-web)"],
];
const SPARE = ["var(--src-x1)", "var(--src-x2)", "var(--src-x3)"];

/** Each source's color, in the order they're listed: its own if it has one, the spares in turn if not, gray once they run out. */
export function sourceColors(names: string[]): string[] {
  let spare = 0;
  return names.map((name) => COLORS.find(([pattern]) => pattern.test(name))?.[1] ?? SPARE[spare++] ?? "var(--src-other)");
}

/** Sources by how many new clients each brought, most first; past the first few they're "Everything else". */
export function sourceCounts(clients: Array<{ lead_source: string | null; requests?: Array<{ web_visit: unknown }> | null }>, shown = SHOWN) {
  const counts = new Map<string, number>();
  for (const c of clients) {
    const key = leadSource(c.lead_source, c.requests);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const sorted = [...counts].map(([source, count]) => ({ source, count })).sort((a, b) => b.count - a.count || a.source.localeCompare(b.source));
  if (sorted.length <= shown) return sorted;
  const rest = sorted.slice(shown - 1).reduce((sum, s) => sum + s.count, 0);
  return [...sorted.slice(0, shown - 1), { source: t("Everything else"), count: rest }];
}

export function LeadSources() {
  const session = useSession();
  const sources = useQuery({
    queryKey: ["lead-sources", session.company.id],
    queryFn: async () => {
      const since = new Date(Date.now() - DAYS * 86_400_000).toISOString();
      // A page at a time (lib/paging.ts): a busy season can bring more than one request's 1,000.
      const rows = await everyRow(() => supabase().from("clients").select("id, lead_source, requests(web_visit)").eq("company_id", session.company.id).gte("created_at", since));
      return { total: rows.length, sources: sourceCounts(rows) };
    },
  });
  return (
    <Section
      title={t("Where new clients came from")}
      action={can(session, "reports") && <Link to="/metrics?tab=sales">{t("Metrics")}</Link>}
    >
      <p className={styles.fine}>{t("Past {days} days", { days: DAYS })}</p>
      {sources.isPending && <SectionSkeleton rows={4} />}
      {sources.error && <ErrorState compact error={sources.error} onRetry={() => sources.refetch()} />}
      {sources.data?.total === 0 && <EmptyState inline title={t("No new clients in the past 90 days")} />}
      {Boolean(sources.data?.total) && (
        <SourceRing total={sources.data!.total} sources={sources.data!.sources} />
      )}
    </Section>
  );
}

/** The ring, the count of new clients in its middle, and beside it each source's color, name, count and share. */
function SourceRing({ total, sources }: { total: number; sources: Array<{ source: string; count: number }> }) {
  const colors = sourceColors(sources.map((s) => s.source));
  // Each source an arc of a circle 100 around, with a hairline gap between them when there's more than one.
  const gap = sources.length > 1 ? 1.2 : 0;
  let at = 0;
  const arcs = sources.map((s, i) => {
    const length = (s.count / total) * 100;
    const arc = { key: s.source, color: colors[i]!, dash: `${Math.max(0, length - gap).toFixed(3)} ${(100 - Math.max(0, length - gap)).toFixed(3)}`, offset: (25 - at).toFixed(3) };
    at += length;
    return arc;
  });
  return (
    <div className={styles.ring}>
      <div className={styles.ringChart}>
        <svg viewBox="0 0 42 42" aria-hidden="true">
          {arcs.map((a) => <circle key={a.key} cx="21" cy="21" r="15.915" fill="none" stroke={a.color} strokeWidth="5.4" strokeDasharray={a.dash} strokeDashoffset={a.offset} />)}
        </svg>
        <span className={styles.ringMiddle}><b>{total.toLocaleString()}</b><span>{t.plural(total, { one: "new client", other: "new clients" }, { context: "lead-sources" })}</span></span>
      </div>
      <ul className={styles.ringKey} aria-label={t("New clients by where they came from")}>
        {sources.map((s, i) => (
          <li key={s.source}>
            <i aria-hidden="true" style={{ background: colors[i] }} />
            <span className={styles.sourceLabel}>{s.source}</span>
            <SourceMark name={s.source} size={13} />
            <b>{s.count.toLocaleString()}</b>
            <span className={styles.ringShare}>{Math.round((s.count / total) * 100)}%</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
