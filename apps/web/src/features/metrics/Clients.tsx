/**
 * Metrics → Clients (Metrics-Clients.dc.html): the new clients in the range against the same length
 * of time before it, how often they come, the new clients each day, week or month, and how they
 * found you, each source with its real logo. Beside it the active clients, the leads (to Clients),
 * referrals when Marketing is on (to Marketing → Referrals) and everyone on the list in one bar.
 * Then the past clients with no work in a year: how many can get marketing email, a win-back
 * campaign started for them in Marketing (clients with no visit in 12 months), and the list, with a
 * download.
 */
import { marketingOn } from "@crewtavo/core/marketing";
import { previousRange } from "@crewtavo/core/reports";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/Button";
import { StatusPill } from "@/components/ui/StatusPill";
import { supabase, unwrap } from "@/lib/api";
import { englishDateLocale, formatDate, formatMoney, formatNumber, todayIn } from "@/lib/format";
import { everyRow } from "@/lib/paging";
import { can, hasRole, useSession } from "@/lib/session";
import { bucketize, bucketsFor, type Range } from "../finance/range";
import { TabBody } from "../finance/shared";
import { leadSource } from "../marketing/website";
import { Bars, Columns, Fig, Head, Keys, Lead, Split, Table, type Part } from "./Parts";
import { eachUnit, percentChange, rateWords } from "./metricsData";
import { leadSourceText, SourceName, sourceColorList } from "./people";
import s from "./Metrics.module.css";
import { t } from "@/lib/i18n";
import { beforeWords } from "../finance/figures";

const counted = (r: { count: number | null; error: unknown }) => {
  if (r.error) throw r.error;
  return r.count ?? 0;
};

export function Clients({ range }: { range: Range }) {
  const session = useSession();
  const { company } = session;
  const cid = company.id;
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  // Referrals made in the range, as Marketing → Referrals counts them: only with Marketing, and installed.
  const referrals = hasRole(session, "admin", "office") && can(session, "marketing") && marketingOn(company.settings);
  const query = useQuery({
    queryKey: ["metrics", cid, "clients", range.from, range.to, referrals],
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const db = supabase();
      const [created, active, leads, jobs, referred] = await Promise.all([
        everyRow(() => db.from("clients").select("id, created_at, lead_source, requests(web_visit)").eq("company_id", cid).gte("created_at", range.start).lt("created_at", range.end)),
        db.from("clients").select("id", { count: "exact", head: true }).eq("company_id", cid).eq("status", "active"),
        db.from("clients").select("id", { count: "exact", head: true }).eq("company_id", cid).eq("status", "lead"),
        everyRow(() => db.from("jobs").select("id, title, status, updated_at, client:clients(id, display_name, status, email, marketing_opt_out)").eq("company_id", cid).neq("status", "archived")),
        referrals ? db.rpc("referral_stats", { p_company: cid, p_from: range.start, p_to: range.end }) : Promise.resolve({ data: null, error: null }),
      ]);
      if (referred.error) throw referred.error;
      // Lapsed: past work, nothing active, nothing touched in a year.
      const yearAgo = new Date(Date.now() - 365 * 86_400_000).toISOString();
      const byClient = new Map<string, { id: string; name: string; email: string | null; optOut: boolean; status: string; last: string; work: string; active: boolean }>();
      for (const j of jobs) {
        if (!j.client || j.client.status === "archived") continue;
        const row = byClient.get(j.client.id) ?? { id: j.client.id, name: j.client.display_name, email: j.client.email, optOut: Boolean(j.client.marketing_opt_out), status: j.client.status, last: j.updated_at, work: j.title, active: false };
        if (j.updated_at >= row.last) { row.last = j.updated_at; row.work = j.title; }
        if (j.status === "active") row.active = true;
        byClient.set(j.client.id, row);
      }
      const lapsed = [...byClient.values()].filter((c) => !c.active && c.last < yearAgo);
      const stats = referred.data as { leads: number; won: number; revenue: number | null } | null;
      return { created, active: counted(active), leads: counted(leads), lapsed, referred: stats };
    },
  });
  // The same length of time just before: how many new clients then, counted only.
  const prev = previousRange(range);
  const before = useQuery({
    queryKey: ["metrics", cid, "clients-before", prev.from, prev.to],
    placeholderData: keepPreviousData,
    queryFn: async () => counted(await supabase().from("clients").select("id", { count: "exact", head: true }).eq("company_id", cid).gte("created_at", prev.start).lt("created_at", prev.end)),
  });
  // A one-off campaign in Marketing for clients with no visit in 12 months, opened to write and send.
  const winBack = can(session, "marketing") && marketingOn(company.settings);
  const start = useMutation({
    mutationFn: async () => {
      const name = `Win-back ${new Date().toLocaleDateString(englishDateLocale(), { month: "short", day: "numeric" })}`; // i18n-ignore: canonical generated English campaign name, saved as business data
      return unwrap(await supabase().from("campaigns").insert({ company_id: cid, name, audience: { statuses: ["active"], no_visit_days: 365 } }).select("id").single());
    },
    onSuccess: (c) => {
      void queryClient.invalidateQueries({ queryKey: ["campaigns", cid] });
      navigate(`/marketing/campaigns/${c.id}`);
    },
  });
  const buckets = bucketsFor(range);
  return (
    <TabBody query={query}>
      {(d) => {
        const b = before.data !== undefined && !before.isPlaceholderData ? before.data : null;
        const sources = new Map<string, number>();
        for (const c of d.created) {
          const key = leadSource(c.lead_source, c.requests);
          sources.set(key, (sources.get(key) ?? 0) + 1);
        }
        const sourceRows = [...sources].sort((x, y) => Number(x[0] === "Not recorded") - Number(y[0] === "Not recorded") || y[1] - x[1]);
        const colors = sourceColorList(sourceRows.map(([name]) => name));
        const named = sourceRows.filter(([name]) => name !== "Not recorded");
        const top = named[0];
        const rate = rateWords(d.created.length, range.days);
        const words = d.created.length
          ? [rate ? t("{rate}.", { rate }) : null, top && top[1] > (named[1]?.[1] ?? 0) ? t("{source} brought the most: {count} of them.", { source: leadSourceText(top[0]), count: formatNumber(top[1]) }) : null].filter(Boolean).join(" ")
          : t("No new clients in these dates.");

        const lapsedActive = d.lapsed.filter((c) => c.status === "active").length;
        const lapsedLeads = d.lapsed.length - lapsedActive;
        const everyone: Part[] = [
          { key: "active", label: t("Active"), value: Math.max(0, d.active - lapsedActive), color: "var(--job)" },
          { key: "leads", label: t("Leads"), value: Math.max(0, d.leads - lapsedLeads), color: "var(--req)" },
          { key: "lapsed", label: t("No work in a year"), value: d.lapsed.length, color: "var(--border-strong)" },
        ];
        const optOut = d.lapsed.filter((c) => c.optOut).length;
        const mailable = d.lapsed.filter((c) => c.email && !c.optOut).length;
        const noEmail = d.lapsed.length - optOut - mailable;
        return (
          <div className={s.body}>
            <div className={s.top}>
              <div className={s.main}>
                <Lead caption={t("New clients")} value={formatNumber(d.created.length)} delta={b !== null ? percentChange(d.created.length, b) : null} after={b ? t("on {period}, {count}", { period: beforeWords(range.days), count: formatNumber(b) }) : undefined}>
                  {words && <p className={s.text}>{words}</p>}
                  <Columns short whole buckets={buckets} series={[{ key: "new", label: t("New clients"), color: "var(--solid)" }]} values={bucketize(d.created, buckets, (c) => c.created_at, () => 1, company.timezone).map((v) => [v])} format={(v) => formatNumber(v)} label={t("New clients {unit}", { unit: eachUnit(buckets) })} />
                </Lead>
                <section aria-labelledby="clients-found">
                  <Head id="clients-found" title={t("How they found you")} count={sourceRows.length ? t.plural(sourceRows.length, { one: "{count} way", other: "{count} ways" }, { count: formatNumber(sourceRows.length) }) : undefined} />
                  <Bars
                    label={t("How new clients found you")}
                    empty={t("No new clients in these dates.")}
                    rows={sourceRows.map(([name, n], i) => ({ key: name, label: <SourceName name={name} />, value: n, shown: formatNumber(n), share: `${Math.round((n / d.created.length) * 100)}%`, color: colors[i] }))}
                  />
                </section>
              </div>
              <aside className={s.side} aria-label={t("Client figures")}>
                <Fig label={t("Active clients")} value={formatNumber(d.active)} note={lapsedActive ? t.plural(lapsedActive, { one: "{count} of them with no work in a year", other: "{count} of them with no work in a year" }, { count: formatNumber(lapsedActive) }) : t("Clients marked active")} />
                <Fig label={t("Leads")} value={formatNumber(d.leads)} note={<Link to="/clients?status=lead">{t("View leads")}</Link>} />
                {d.referred && (
                  <Fig
                    label={t("Referrals")}
                    value={formatNumber(d.referred.leads)}
                    note={<>{[t.plural(d.referred.won, { one: "{count} won", other: "{count} won" }, { count: formatNumber(d.referred.won) }), d.referred.revenue === null ? null : formatMoney(d.referred.revenue)].filter(Boolean).join(" · ")} · <Link to="/marketing?tab=referrals">{t("View referrals")}</Link></>}
                  />
                )}
                {d.active + d.leads > 0 && (
                  <Fig wide label={t("Everyone on your list")} value={null}>
                    <div className={s.everyone}>
                      <Split label={t("Everyone on your list")} parts={everyone} height={26} />
                      <Keys parts={everyone} />
                    </div>
                  </Fig>
                )}
              </aside>
            </div>

            <section aria-labelledby="clients-lapsed">
              <Head id="clients-lapsed" title={t("No work in 12 months or more")} count={d.lapsed.length ? formatNumber(d.lapsed.length) : undefined} />
              {d.lapsed.length > 0 && (
                <div className={s.band}>
                  <p>
                    {d.lapsed.length === 1 ? (
                      <><b>{t("{count} past client", { count: formatNumber(d.lapsed.length) })}</b> {t("hasn't had work in over a year.")}{" "}</>
                    ) : (
                      <><b>{t("{count} past clients", { count: formatNumber(d.lapsed.length) })}</b> {t("haven't had work in over a year.")}{" "}</>
                    )}
                    {[
                      t.plural(mailable, { one: "{count} of them can get marketing email", other: "{count} of them can get marketing email" }, { count: formatNumber(mailable) }),
                      optOut ? t.plural(optOut, { one: "{count} unsubscribed", other: "{count} unsubscribed" }, { count: formatNumber(optOut) }) : null,
                      noEmail ? t.plural(noEmail, { one: "{count} has no email", other: "{count} have no email" }, { count: formatNumber(noEmail) }) : null,
                    ].filter(Boolean).join("; ")}.
                  </p>
                  {winBack && <Button variant="dark" icon="megaphone" loading={start.isPending} onClick={() => start.mutate()}>{t("Start a win-back campaign")}</Button>}
                </div>
              )}
              <div className={d.lapsed.length ? s.bandTable : undefined}>
                <Table
                  label={t("Clients with no work in 12 months or more")}
                  rows={d.lapsed}
                  rowKey={(r) => r.id}
                  filename={`win-back-${todayIn(company.timezone)}`}
                  initialSort={{ key: "last", desc: true }}
                  empty={t("No clients to win back: everyone with past work has had some in the last year.")}
                  cols={[
                    { key: "name", label: t("Client"), width: "28%", value: (r) => r.name, render: (r) => <Link className={s.whoLink} to={`/clients/${r.id}`}><b>{r.name}</b></Link> },
                    { key: "email", label: t("Email"), width: "34%", phone: false, value: (r) => r.email ?? "", render: (r) => (r.email ? <span className={s.who} style={{ fontWeight: 400 }}>{r.email}{r.optOut && <StatusPill label={t("Unsubscribed")} tone="muted" />}</span> : <span className={s.quietWords}>{t("No email")}</span>) },
                    { key: "work", label: t("Last work"), width: "22%", phone: false, value: (r) => r.work, render: (r) => <span className={s.quietWords}>{r.work}</span> },
                    { key: "last", label: t("Last activity"), num: true, width: "16%", value: (r) => r.last.slice(0, 10), render: (r) => formatDate(r.last) },
                  ]}
                />
              </div>
            </section>
          </div>
        );
      }}
    </TabBody>
  );
}
