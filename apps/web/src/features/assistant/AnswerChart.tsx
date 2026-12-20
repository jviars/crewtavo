/**
 * A chart block in an answer, drawn with Crewtavo's own Recharts kit. The block is data read by
 * parseAnswerChart, never code: its keys, rows and formats are fixed before it reaches here.
 */
import type { AnswerChartSpec } from "@crewtavo/core/answerChart";
import { useMemo } from "react";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Line, LineChart, Pie, PieChart, XAxis, YAxis } from "recharts";
import { CHART_MOTION, ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/Chart";
import { intlLocale, t } from "@/lib/i18n";
import { formatNumber, moneyCurrency } from "@/lib/format";
import styles from "./assistant.module.css";

const COLORS = ["var(--green)", "var(--info)", "var(--quote)", "var(--warning)", "var(--job)", "var(--invoice)"];

function moneyDigits(maximumFractionDigits = 2, compact = false) {
  return new Intl.NumberFormat(intlLocale(), {
    style: "currency",
    currency: moneyCurrency(),
    currencyDisplay: "narrowSymbol",
    maximumFractionDigits,
    ...(compact ? { notation: "compact" as const } : {}),
  });
}

function formats(spec: AnswerChartSpec): { exact: (n: number) => string; axis: (n: number) => string } {
  if (spec.format === "money") {
    const exact = moneyDigits();
    const axis = moneyDigits(1, true);
    return { exact: (n) => exact.format(n), axis: (n) => axis.format(n) };
  }
  if (spec.format === "percent") return { exact: (n) => `${formatNumber(n, 2, 0)}%`, axis: (n) => `${formatNumber(n, 0)}%` };
  const axis = new Intl.NumberFormat(intlLocale(), { notation: "compact", maximumFractionDigits: 1 });
  return { exact: (n) => formatNumber(n, 2, 0), axis: (n) => axis.format(n) };
}

function axes(spec: AnswerChartSpec, axis: (n: number) => string) {
  return (
    <>
      <CartesianGrid vertical={false} />
      <XAxis dataKey={spec.x} tickLine={false} axisLine={false} minTickGap={18} interval="preserveStartEnd" />
      <YAxis tickLine={false} axisLine={false} width={48} tickFormatter={axis} />
    </>
  );
}

export default function AnswerChart({ spec }: { spec: AnswerChartSpec }) {
  const { exact, axis } = formats(spec);
  const config = useMemo<ChartConfig>(
    () => Object.fromEntries(spec.series.map(({ key, label }, i) => [key, { label, color: COLORS[i % COLORS.length]! }])),
    [spec],
  );
  const title = spec.title ?? t("Chart");
  const grid = axes(spec, axis);
  const tooltip = <ChartTooltip cursor={{ stroke: "var(--border-strong)", strokeDasharray: "3 3" }} isAnimationActive={false} content={<ChartTooltipContent format={exact} labelKey={spec.x} indicator={spec.type === "bar" ? "dot" : "line"} />} />;
  const margin = { top: 8, right: 4, bottom: 0, left: 0 };

  const chart =
    spec.type === "pie" ? (
      <PieChart margin={margin}>
        <ChartTooltip isAnimationActive={false} content={<ChartTooltipContent format={exact} labelKey={spec.x} hideLabel />} />
        <Pie data={spec.data} dataKey={spec.series[0]!.key} nameKey={spec.x} innerRadius={48} outerRadius={82} paddingAngle={2} stroke="var(--page)" strokeWidth={2} {...CHART_MOTION}>
          {spec.data.map((row, i) => <Cell key={`${row[spec.x]}-${i}`} fill={COLORS[i % COLORS.length]} />)}
        </Pie>
      </PieChart>
    ) : spec.type === "bar" ? (
      <BarChart data={spec.data} margin={margin}>
        {grid}
        {tooltip}
        {spec.series.map(({ key }) => (
          <Bar key={key} dataKey={key} fill={`var(--color-${key})`} stackId={spec.stacked ? "stack" : undefined} maxBarSize={36} radius={spec.stacked ? 0 : [4, 4, 0, 0]} {...CHART_MOTION} />
        ))}
      </BarChart>
    ) : spec.type === "line" ? (
      <LineChart data={spec.data} margin={margin}>
        {grid}
        {tooltip}
        {spec.series.map(({ key }) => (
          <Line key={key} type="monotone" dataKey={key} stroke={`var(--color-${key})`} strokeWidth={2.25} dot={false} activeDot={{ r: 4, strokeWidth: 0, fill: `var(--color-${key})` }} connectNulls={false} {...CHART_MOTION} />
        ))}
      </LineChart>
    ) : (
      <AreaChart data={spec.data} margin={margin}>
        {grid}
        {tooltip}
        {spec.series.map(({ key }) => (
          <Area key={key} type="monotone" dataKey={key} stroke={`var(--color-${key})`} strokeWidth={2.25} fill={`var(--color-${key})`} fillOpacity={0.1} dot={false} activeDot={{ r: 4, strokeWidth: 0, fill: `var(--color-${key})` }} connectNulls={false} {...CHART_MOTION} />
        ))}
      </AreaChart>
    );

  const legend = spec.type === "pie"
    ? spec.data.map((row, i) => ({ key: i, label: String(row[spec.x]), color: COLORS[i % COLORS.length]! }))
    : spec.series.map(({ key, label }, i) => ({ key, label, color: COLORS[i % COLORS.length]! }));

  return (
    <section className={styles.chartBlock} aria-label={title}>
      <header className={styles.visualHead}><span>{title}</span></header>
      <div className={styles.chartDraw}>
        <ChartContainer config={config} label={title} height={230}>
          {chart}
        </ChartContainer>
      </div>
      {(legend.length > 1 || spec.type === "pie") && (
        <ul className={styles.chartLegend}>
          {legend.map((item) => (
            <li key={item.key}>
              <i style={{ background: item.color }} aria-hidden="true" />
              <span>{item.label}</span>
            </li>
          ))}
        </ul>
      )}
      <table className="sr-only">
        <thead><tr><th>{spec.x}</th>{spec.series.map(({ key, label }) => <th key={key}>{label}</th>)}</tr></thead>
        <tbody>
          {spec.data.map((row, i) => (
            <tr key={i}>
              <td>{String(row[spec.x])}</td>
              {spec.series.map(({ key }) => <td key={key}>{typeof row[key] === "number" ? exact(row[key] as number) : ""}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
