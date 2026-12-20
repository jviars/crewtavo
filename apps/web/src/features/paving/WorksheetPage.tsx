/**
 * A paving worksheet to print (Paving → a quote's Worksheet → Print): the calculator's working on
 * one sheet, laid out the way a paver's own sheet is, for the estimator to keep with the quote. The
 * area and how it was measured, each item's amount, price and total, the totals and profit, and the
 * notes. It's the office's copy and says so; nothing here goes to the client.
 */
import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import { Button, cx } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { BackLink, Crumb, useDocumentTitle } from "@/components/ui/PageHeader";
import { DetailSkeleton } from "@/components/ui/Skeleton";
import { ErrorState } from "@/components/ui/States";
import { supabase, unwrap } from "@/lib/api";
import { addressLine, formatDate, formatMoney, formatMoneyCents, formatNumber } from "@/lib/format";
import { useSession } from "@/lib/session";
import { quantityUnit } from "@/lib/units";
import { BASES, calculate, calcText, parseWorksheet, sectionsOf, type CalcLine } from "./calculator";
import { pavingQuoteTitleText } from "./quoteTitle";
import styles from "./paving.module.css";
import { t } from "@/lib/i18n";

interface Row {
  id: string;
  name: string;
  notes: string | null;
  data: unknown;
  updated_at: string;
  quote: {
    id: string;
    number: number | null;
    title: string;
    client: { display_name: string } | null;
    property: { line1: string | null; city: string | null; region: string | null; postal_code: string | null } | null;
  } | null;
}

const amountText = (n: number) => formatNumber(n, Number.isInteger(n) ? 0 : 2);
// English keeps the printout's old short units (tons even for one, nothing for "ea"); Spanish writes them its own way.
const ENGLISH_UNITS: Record<string, string> = { ton: "tons", gal: "gal", "sq yd": "sq yd", "sq ft": "sq ft", ft: "ft", day: "days", ea: "" };
export const unitWords = (unit: string, quantity: number) => (t.locale === "en" ? ENGLISH_UNITS[unit] ?? unit : quantityUnit(unit, quantity));

/** What a line's amount came from: "2\" deep", "0.4 gal per sq yd", "Tack coat", "Whole area". */
function figuredFrom(line: CalcLine): string {
  const { item, value } = line;
  if (value <= 0) return "";
  const choice = item.choices?.find((c) => c.value === value);
  if (item.basis === "area_sqyd" || item.basis === "area_sqft") return choice ? calcText(choice.label) : t("Whole area");
  if (item.basis === "haul") return t("Every ton on the job");
  const per = BASES[item.basis].per;
  if (!per) return "";
  const shownChoice = choice ? calcText(choice.label) : null;
  const amount = amountText(value);
  if (item.basis === "depth") return shownChoice ? t("{choice} · {value}\" deep", { choice: shownChoice, value: amount }) : t("{value}\" deep", { value: amount });
  return shownChoice ? t("{choice} · {value} {per}", { choice: shownChoice, value: amount, per: t(per) }) : t("{value} {per}", { value: amount, per: t(per) });
}

export function WorksheetPage() {
  const { id = "" } = useParams();
  const { company } = useSession();
  const worksheet = useQuery({
    queryKey: ["paving-worksheet-print", id],
    queryFn: async () => {
      const row = unwrap(
        await supabase()
          .from("paving_worksheets")
          .select("id, name, notes, data, updated_at, quote:quotes(id, number, title, client:clients(display_name), property:properties(line1, city, region, postal_code))")
          .eq("id", id)
          .maybeSingle(),
      ) as Row | null;
      if (!row) throw new Error(t("That worksheet wasn't found. Its quote may have been deleted."));
      return row;
    },
  });
  useDocumentTitle(worksheet.data ? t("Worksheet · {title}", { title: worksheet.data.quote?.title != null ? pavingQuoteTitleText(worksheet.data.quote.title) : calcText(worksheet.data.name) }) : t("Worksheet"));

  if (worksheet.isPending) return <DetailSkeleton />;
  if (worksheet.error || !worksheet.data) return <><BackLink to="/paving">{t("Paving")}</BackLink><ErrorState error={worksheet.error} onRetry={() => worksheet.refetch()} /></>;
  const row = worksheet.data;
  const saved = parseWorksheet(row.data);
  if (!saved) return <><BackLink to="/paving">{t("Paving")}</BackLink><ErrorState error={new Error(t("This worksheet can't be read."))} /></>;
  const { setup, input } = saved;
  const calc = calculate(setup, input, saved.overrides);
  const q = row.quote;
  const profitHow = input.profit.by === "day" ? t.plural(calc.profitDays, { one: "{count} days × {amount}", other: "{count} days × {amount}" }, { count: amountText(calc.profitDays), amount: formatMoney(input.profit.amount) }) : input.profit.by === "percent" ? t("{percent}% of cost", { percent: amountText(input.profit.amount) }) : t("In the prices");

  return (
    <>
      <div className={cx("no-print", styles.sheetBar)}>
        <Crumb to={q ? `/quotes/${q.id}` : "/paving"}>{q?.title != null ? pavingQuoteTitleText(q.title) : t("Paving")}</Crumb>
        <div className={styles.sheetTools}>
          <span className={styles.sheetNote}><Icon name="lock" size={14} />{t("Your office's copy. It never goes to the client.")}</span>
          <Link className="btn" to={`/paving/calculator?worksheet=${row.id}`}><Icon name="calculator" size={16} />{t("Open in calculator")}</Link>
          <Button variant="primary" icon="printer" onClick={() => window.print()}>{t("Print")}</Button>
        </div>
      </div>

      <article className="worksheet">
        <header className="worksheet-head">
          <div>
            <div className="worksheet-company">{company.name}</div>
            <h1>{t("Paving worksheet")}</h1>
            <div className="worksheet-flag">{t("Office copy, not for the client")}</div>
          </div>
          <dl className="worksheet-meta">
            {q && <div><dt>{t("Quote")}</dt><dd>{q.number ? `#${q.number} · ` : ""}{pavingQuoteTitleText(q.title)}</dd></div>}
            {q?.client && <div><dt>{t("Client")}</dt><dd>{q.client.display_name}</dd></div>}
            {q?.property && <div><dt>{t("Address")}</dt><dd>{addressLine(q.property)}</dd></div>}
            <div><dt>{t("Job")}</dt><dd>{calcText(row.name)}</dd></div>
            <div><dt>{t("Updated")}</dt><dd>{formatDate(row.updated_at)}</dd></div>
          </dl>
        </header>

        {row.notes && <p className="worksheet-notes">{row.notes}</p>}

        <h2>{t("Area")}</h2>
        <table className="worksheet-table">
          <tbody>
            {input.sides?.map((s, i) => (
              <tr key={i}>
                <td>{t("{length} ft × {width} ft", { length: amountText(s.length), width: amountText(s.width) })}</td>
                <td className="num">{t("{area} sq ft", { area: amountText(s.length * s.width) })}</td>
              </tr>
            ))}
            <tr className="worksheet-sum"><td>{t("Total square feet")}</td><td className="num">{amountText(calc.sqft)}</td></tr>
            <tr className="worksheet-sum"><td>{t("Total square yards")}</td><td className="num">{amountText(calc.sqyd)}</td></tr>
          </tbody>
        </table>

        {sectionsOf(setup).map((section) => {
          const lines = calc.lines.filter((l) => l.item.section === section && (l.quantity > 0 || l.total > 0));
          if (!lines.length) return null;
          return (
            <section key={section}>
              <h2>{calcText(section)}</h2>
              {/* The same columns in every section, so the amounts and totals line up down the sheet. */}
              <table className={cx("worksheet-table", styles.sheetItems)}>
                <thead><tr><th>{t("Item", { context: "worksheet" })}</th><th>{t("Figured from")}</th><th className="num">{t("Amount")}</th><th className="num">{t("Price")}</th><th className="num">{t("Total")}</th></tr></thead>
                <tbody>
                  {lines.map((l) => {
                    const figured = <>{figuredFrom(l)}{l.quantity !== l.worked && <span className="worksheet-aside"> {t("(worked out {amount})", { amount: amountText(l.worked) })}</span>}</>;
                    return (
                      <tr key={l.item.id}>
                        {/* A narrow phone has no room for its own column: what it's figured from goes under the name. */}
                        <td>{calcText(l.item.name)}<span className={styles.sheetFigured}>{figured}</span></td>
                        <td>{figured}</td>
                        <td className="num">{amountText(l.quantity)} {unitWords(l.unit, l.quantity)}</td>
                        <td className="num">{formatMoneyCents(l.price)}</td>
                        <td className="num">{formatMoneyCents(l.total)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </section>
          );
        })}

        <table className="worksheet-table worksheet-totals">
          <tbody>
            <tr><td>{t("Total materials")}</td><td className="num">{formatMoneyCents(calc.materials)}</td></tr>
            <tr><td>{t("Labor, milling and trucks")}</td><td className="num">{formatMoneyCents(calc.work)}</td></tr>
            <tr><td>{t("Cost before profit")}</td><td className="num">{formatMoneyCents(calc.cost)}</td></tr>
            <tr>
              <td>{t("Profit")} <span className="worksheet-aside">{profitHow}{calc.total > 0 ? ` · ${t("{percent}% of the price", { percent: Math.round((calc.profit / calc.total) * 100) })}` : ""}</span></td>
              <td className="num">{formatMoneyCents(calc.profit)}</td>
            </tr>
            {calc.toMinimum > 0 && (
              <tr><td>{t("Up to the minimum charge")} <span className="worksheet-aside">{formatMoney(input.minimum)}</span></td><td className="num">{formatMoneyCents(calc.toMinimum)}</td></tr>
            )}
            <tr className="worksheet-grand"><td>{t("Total estimate")}</td><td className="num">{formatMoneyCents(calc.total)}</td></tr>
            {calc.sqft > 0 && <tr><td className="worksheet-aside">{t("Per sq ft · per sq yd")}</td><td className="num worksheet-aside">{formatMoneyCents(calc.perSqft)} · {formatMoneyCents(calc.total / calc.sqyd)}</td></tr>}
          </tbody>
        </table>
        {setup.waste > 0 && <p className="worksheet-aside">{t("Tons and gallons include {percent}% extra for waste.", { percent: amountText(setup.waste) })}</p>}
      </article>
    </>
  );
}
