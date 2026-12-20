/**
 * Finance → Services (Finance-Services.dc.html): what was invoiced for services in the range against
 * the same length of time before, and in words what brought in the most and kept the most of each
 * dollar; each service as a dot by its revenue and margin with the target margin across; down the
 * side service profit, items billed, the most profit and the thinnest margin (with its price a click
 * away); then every service with its revenue as a bar, a line of its weeks, its costs, profit and
 * margin, totals under them. Without job costs it's revenue alone.
 */
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { supabase, unwrap } from "@/lib/api";
import { formatMoney, formatMoneyCompact, formatNumber } from "@/lib/format";
import { everyRow } from "@/lib/paging";
import { can, hasRole, useSession } from "@/lib/session";
import { previousRange, serviceFigures } from "@crewtavo/core/reports";
import { andList } from "@crewtavo/core/andList";
import { InfoTip } from "./Charts";
import { beforeWords, monthSpan } from "./figures";
import { useGoals } from "./goals";
import { byJobs, jobRates } from "./jobCosts";
import { CellBar, Delta, FigureTable, MarginBar, Part, partStyles as p, Scatter, SideFigure, Spark, type Dot, type FigureColumn } from "./parts";
import { bucketize, bucketsFor, type Range } from "./range";
import { itemCount, invoiceCount, pct, serviceCount, sum, TabBody } from "./shared";
import { t } from "@/lib/i18n";

const SERVICE_LINES = "service_id, name, quantity, unit_price, invoice:invoices!inner(id, job_id, kind, status, issued_on, discount_amount, credit_amount)";
type Figures = ReturnType<typeof serviceFigures>;
type ServiceRow = Figures["services"][number];
const key = (s: { service_id: string | null }) => s.service_id ?? "other";
/** Each category's color, the biggest first: ink, violet, teal, orange, grey, pink; the rest and lines off the price list grey. */
const PALETTE = ["var(--ink)", "var(--quote)", "var(--job)", "var(--req)", "var(--fin-cash)", "var(--invoice)"];
const DOTS = 12;

/** The lines invoiced for services in a range, not drafts, voids or part billings (serviceFigures leaves those out too; this reads fewer rows). */
const soldIn = (cid: string, range: { from: string; to: string }) =>
  everyRow(() => supabase().from("invoice_line_items").select(SERVICE_LINES).eq("company_id", cid).gte("invoice.issued_on", range.from).lte("invoice.issued_on", range.to).not("invoice.status", "in", "(draft,void)").not("invoice.kind", "in", "(deposit,progress,retainage)"));

export function ServicesTab({ range }: { range: Range }) {
  const session = useSession();
  const { company } = session;
  const costs = can(session, "job_costs");
  const cid = company.id;
  const prev = previousRange(range);
  const query = useQuery({
    queryKey: ["finance", cid, "services", range.from, range.to],
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const db = supabase();
      const [sold, items] = await Promise.all([soldIn(cid, range), everyRow(() => db.from("services").select("id, name, category, unit_cost, labor_cost").eq("company_id", cid))]);
      const invoices = new Set(sold.map((l) => l.invoice?.id)).size;
      if (!costs) return { ...serviceFigures(sold, items), invoices };
      const ids = [...new Set(sold.flatMap((l) => (l.invoice?.job_id ? [l.invoice.job_id] : [])))];
      const [jobLines, time, expenses, rates, crewPay, costLines, materials] = await Promise.all([
        // Everything the jobs have been invoiced, whenever: their labor is split across all of it.
        byJobs(ids, (jobs) => everyRow(() => db.from("invoice_line_items").select(SERVICE_LINES).eq("company_id", cid).in("invoice.job_id", jobs).not("invoice.status", "in", "(draft,void)").not("invoice.kind", "in", "(deposit,progress,retainage)"))),
        byJobs(ids, (jobs) => everyRow(() => db.from("time_entries").select("id, job_id, started_at, ended_at").in("job_id", jobs))),
        byJobs(ids, (jobs) => everyRow(() => db.from("expenses").select("job_id, amount, in_line_costs").in("job_id", jobs))),
        jobRates(true, ids),
        byJobs(ids, (jobs) => db.rpc("job_pay_costs", { p_jobs: jobs }).then(unwrap)),
        // The jobs' own lines and what was logged on them: logged materials over or under the estimate
        // count here as they do on the job and in Profit.
        byJobs(ids, (jobs) => everyRow(() => db.from("job_line_items").select("job_id, quantity, unit_cost, unit_labor_cost, service_id, unit, parts").in("job_id", jobs))),
        byJobs(ids, (jobs) => everyRow(() => db.from("job_materials").select("job_id, service_id, name, unit, quantity").in("job_id", jobs))),
      ]);
      return { ...serviceFigures(sold, items, { jobLines, time, expenses, rateOf: (t) => Number(rates[t.id] ?? 0), crewPay, costLines, materials }), invoices };
    },
  });
  // What the period before invoiced, for the change; revenue alone, so it's quick, and the tab doesn't wait for it.
  const before = useQuery({
    queryKey: ["finance", cid, "services-revenue", prev.from, prev.to],
    queryFn: async () => serviceFigures(await soldIn(cid, prev), []).revenue,
  });
  const goals = useGoals();
  const target = goals.data?.margin || null;
  const editsPrices = hasRole(session, "admin", "office", "estimator") && can(session, "settings");
  const these = range.days === 1 ? t("this day") : t.plural(range.days, { one: "these {count} day", other: "these {count} days" }, { count: formatNumber(range.days) });
  return (
    <TabBody query={query}>
      {(d) => {
        const buckets = bucketsFor(range);
        const profit = d.profit ?? 0;
        const listed = d.services.filter((s) => s.service_id);
        // Categories by what they brought in, each its color.
        const byCategory = new Map<string, number>();
        for (const s of listed) byCategory.set(s.category ?? "", (byCategory.get(s.category ?? "") ?? 0) + s.revenue);
        const order = [...byCategory.entries()].sort((a, b) => b[1] - a[1]).map(([c]) => c);
        const colorOf = (s: ServiceRow) => (!s.service_id ? "var(--border-strong)" : PALETTE[order.indexOf(s.category ?? "")] ?? "var(--border-strong)");
        const lines = new Map<string, Figures["lines"]>();
        for (const l of d.lines) lines.set(l.key, [...(lines.get(l.key) ?? []), l]);
        const weeks = new Map(d.services.map((s) => [key(s), bucketize(lines.get(key(s)) ?? [], buckets, (l) => l.issued_on, (l) => l.revenue, company.timezone)]));
        const costed = listed.filter((s) => s.revenue > 0 && (s.cost ?? 0) > 0 && s.margin_percent !== null);
        const topRevenue = listed.filter((s) => s.revenue > 0).sort((a, b) => b.revenue - a.revenue)[0];
        const keeps = [...costed].sort((a, b) => b.margin_percent! - a.margin_percent!)[0];
        const most = [...costed].sort((a, b) => (b.profit ?? 0) - (a.profit ?? 0))[0];
        const thinnest = [...costed].sort((a, b) => a.margin_percent! - b.margin_percent!)[0];
        const said = topRevenue
          ? costs && keeps
            ? keeps === topRevenue
              ? t("{service} brought in the most and kept the most of each dollar.", { service: topRevenue.name })
              : t("{top} brought in the most and {keeps} kept the most of each dollar.", { top: topRevenue.name, keeps: keeps.name })
            : t("{service} brought in the most.", { service: topRevenue.name })
          : "";
        const itemsOnInvoices = t("{items} on {invoices}.", { items: itemCount(d.lines.length), invoices: invoiceCount(d.invoices) });
        const words = d.lines.length ? (said ? t("{items} {said}", { items: itemsOnInvoices, said }) : itemsOnInvoices) : t("Nothing was invoiced for services in {range}.", { range: these });
        // The biggest services with costs on record; one with none would sit at 100% and say nothing.
        const plotted = [...costed].sort((a, b) => b.revenue - a.revenue).slice(0, DOTS);
        const dots: Dot[] = plotted.map((s) => ({ key: key(s), name: s.name, x: s.revenue, y: s.margin_percent!, color: colorOf(s) }));
        const legend = order.filter((c) => plotted.some((s) => (s.category ?? "") === c));
        const offChart = d.services.filter((s) => s.revenue > 0 && !dots.some((x) => x.key === key(s)));
        const offWords = (() => {
          const named = offChart.filter((s) => s.service_id);
          const other = offChart.some((s) => !s.service_id);
          if (!offChart.length) return null;
          if (named.length === 1 && other) return t("{name} and other lines are in the table", { name: named[0]!.name });
          if (!named.length) return t("Lines not from the price list are in the table");
          if (named.length === 1 && !other) return t("{name} is in the table", { name: named[0]!.name });
          if (named.length === 2 && !other) return t("{names} are in the table", { names: andList(named.map((s) => s.name), t) });
          return t.plural(offChart.length, { one: "{count} more line is in the table", other: "{count} more lines are in the table" }, { count: formatNumber(offChart.length) });
        })();
        const top = Math.max(0, ...d.services.map((s) => s.revenue));
        const cost = sum(d.services, (s) => s.cost ?? 0);
        const columns: FigureColumn<ServiceRow>[] = [
          {
            key: "name", label: t("Service"), value: (r) => r.name,
            render: (r) => <span className={p.nm}><b>{r.service_id ? r.name : t("Other")}</b><span>{r.service_id ? r.category ?? t("No category") : t("Lines not from the price list")}</span></span>,
          },
          { key: "count", label: t("Billed"), num: true, value: (r) => r.count, style: { width: 64 } },
          { key: "revenue", label: t("Revenue"), num: true, value: (r) => r.revenue, render: (r) => <CellBar value={r.revenue} max={top} color={colorOf(r)}>{formatMoney(r.revenue)}</CellBar>, total: formatMoney(d.revenue) },
          { key: "weeks", label: t("By week"), head: monthSpan(range.from, range.to), picture: true, value: () => null, render: (r) => <Spark values={weeks.get(key(r)) ?? []} color={colorOf(r)} label={`${r.name}, ${buckets.length > 31 ? t("by month") : range.days <= 31 ? t("by day") : t("by week")}`} />, style: { width: 136 } },
        ];
        if (costs)
          columns.push(
            { key: "cost", label: t("Costs"), num: true, value: (r) => r.cost, render: (r) => formatMoney(r.cost ?? 0), total: formatMoney(cost) },
            { key: "profit", label: t("Profit"), num: true, value: (r) => r.profit, render: (r) => <span className={(r.profit ?? 0) < 0 ? p.loss : undefined}>{formatMoney(r.profit ?? 0)}</span>, total: formatMoney(profit) },
            { key: "margin", label: t("Margin"), num: true, value: (r) => (r.margin_percent === null ? null : Math.round(r.margin_percent)), render: (r) => <MarginBar margin={r.margin_percent} target={target} scale={100} />, total: d.revenue ? pct(profit, d.revenue) : "", style: { width: 190 } },
          );
        return (
          <div className={p.fx}>
            <div className={p.lead}>
              <section className={p.leadMain} aria-label={t("Service revenue")}>
                <div className={p.leadTop}>
                  <p className={p.cap}>{t("Invoiced for services in {range}, paid or not", { range: these })}</p>
                  <div className={p.hero}>
                    <span className={p.heroValue}>{formatMoney(d.revenue)}</span>
                    {before.data !== undefined && <Delta now={d.revenue} before={before.data} period={beforeWords(range.days)} />}
                  </div>
                  <p className={p.words}>{words}</p>
                </div>
                {costs && dots.length > 0 && (
                  <Part title={t("What each service brings in and keeps")} note={t("revenue across, margin up")}>
                    <Scatter dots={dots} target={target} format={formatMoneyCompact} label={t("Services by revenue and margin: {dots}", { dots: dots.map((x) => `${x.name} ${formatMoney(x.x)} at ${Math.round(x.y)}%`).join("; ") })} />
                    <div className={p.legend}>
                      {legend.map((c) => <span key={c || "none"}><i data-dot="" style={{ background: PALETTE[order.indexOf(c)] ?? "var(--border-strong)" }} />{c || t("No category")}</span>)}
                      {offWords && <span>{offWords}</span>}
                    </div>
                  </Part>
                )}
              </section>
              <aside className={p.side} aria-label={t("The services")}>
                {costs && <SideFigure label={t("Service profit")} value={formatMoney(profit)} tone={profit < 0 ? "danger" : undefined} note={d.revenue ? t("{percent} margin", { percent: pct(profit, d.revenue) }) : undefined} />}
                <SideFigure label={t("Items billed")} value={formatNumber(d.lines.length)} note={t("{services} on the price list", { services: serviceCount(listed.length) })} />
                {costs && most && <SideFigure label={t("Most profit")} value={formatMoney(most.profit ?? 0)} note={most.name} />}
                {costs && thinnest && (
                  <SideFigure
                    label={t("Thinnest margin")}
                    value={`${formatNumber(Math.round(thinnest.margin_percent!))}%`}
                    tone={thinnest.margin_percent! < 0 || (target !== null && thinnest.margin_percent! < target) ? "danger" : undefined}
                    note={<>{thinnest.name}{editsPrices && <> · <Link className={p.link} to={`/settings?tab=prices&q=${encodeURIComponent(thinnest.name)}`}>{t("Edit price")}</Link></>}</>}
                  />
                )}
                {!costs && topRevenue && <SideFigure label={t("Brought in the most")} value={formatMoney(topRevenue.revenue)} note={topRevenue.name} />}
              </aside>
            </div>

            <Part
              title={<>{costs ? t("Revenue and profit by service") : t("Revenue by service")} <InfoTip text={t("Invoices issued in this period, paid or not (not drafts or voided ones), before tax and after discounts and credits. Deposits and progress billing count when the final invoice lists the work. Lines not from the price list are Other.")} /></>}
              count={d.services.length || undefined}
              note={costs ? t("costs: each item's price list cost, plus its share of the job's labor and expenses") : t("from invoices issued in {range}", { range: these })}
            >
              <FigureTable
                rows={d.services}
                columns={columns}
                rowKey={key}
                filename={`services-${range.from}-to-${range.to}`}
                initialSort={{ key: "revenue", desc: true }}
                limit={12}
                empty={t("No invoices issued in {range}", { range: these })}
                totals={itemCount(d.lines.length)}
                foot={t("Most revenue first")}
                label={costs ? t("Revenue and profit by service") : t("Revenue by service")}
              />
            </Part>
          </div>
        );
      }}
    </TabBody>
  );
}
