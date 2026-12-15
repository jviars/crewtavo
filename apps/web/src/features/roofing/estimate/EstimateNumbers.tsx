/**
 * "Your numbers": what the estimate costs the business (ABC Supply materials, labor and the rest),
 * the profit and the margin, with where the material prices came from, for the option being looked
 * at when it offers options. Only the team sees it; the homeowner never does. Hidden when nothing is
 * known about the cost.
 */
import { useId } from "react";
import { AnimatedNumber, MONEY } from "@/components/ui/AnimatedNumber";
import { Icon } from "@/components/ui/Icon";
import { useSession } from "@/lib/session";
import { useSupplier, type Supplier } from "../../materials/data";
import { estimateFigures, firstName, LOW_MARGIN, whenText, type FiguresQuote } from "./rows";
import styles from "./estimate.module.css";
import { t } from "@/lib/i18n";

/** The branch, as ABC names it ("ABC Supply - Lexington, KY"), with a note for sandbox test prices. */
export function branchLabel(supplier: Supplier | null | undefined): string | null {
  if (!supplier) return null;
  const branch = /abc/i.test(supplier.branch_name) ? supplier.branch_name : t("ABC Supply, {branch}", { branch: supplier.branch_name });
  return supplier.environment === "sandbox" ? t("{branch} (ABC's sandbox test prices)", { branch }) : branch;
}

/** The little "ABC" mark beside prices that came from ABC Supply. */
export function AbcBadge() {
  return <span className={styles.abcBadge} aria-hidden="true">{t("ABC")}</span>;
}

export function EstimateNumbers({ quote, clientName, optionId, optionLabel }: {
  quote: FiguresQuote;
  clientName?: string | null;
  /** The option looked at (rows.ts estimateFigures); the one shown when left out. */
  optionId?: string | null;
  /** Its name in the heading ("Better"), when the estimate offers options. */
  optionLabel?: string | null;
}) {
  const { company } = useSession();
  const supplier = useSupplier();
  const id = useId();
  const figures = estimateFigures(quote, optionId === undefined ? (quote.option_id ?? null) : optionId);
  if (!figures) return null;
  const first = firstName(clientName);
  const branch = branchLabel(supplier.data);
  const low = figures.margin !== null && figures.margin < LOW_MARGIN;
  return (
    <section className={styles.numbers} aria-labelledby={id}>
      <div className={styles.numbersTitle}>
        <h3 id={id} className={styles.numbersHeading}>{optionLabel ? t("Your numbers for {option}", { option: optionLabel }) : t("Your numbers")}</h3>
        <span className={styles.private}><Icon name="lock" size={12} />{first ? t("{name} never sees these", { name: first }) : t("Only your team sees these")}</span>
      </div>
      <dl className={styles.figures}>
        {figures.materials !== null && (
          <>
            <dt>{t("ABC materials")}</dt>
            <dd><AnimatedNumber value={figures.materials} format={MONEY} />{figures.materialsPartial ? "+" : ""}</dd>
          </>
        )}
        <dt>{t("Materials and labor")}</dt>
        <dd><AnimatedNumber value={figures.cost} format={MONEY} />{figures.costPartial ? "+" : ""}</dd>
        <dt>{t("Profit")}</dt>
        <dd><AnimatedNumber value={figures.profit} format={MONEY} /></dd>
        <dt className={styles.strong}>{t("Margin")}</dt>
        <dd className={styles.strong} data-low={low || undefined}>{figures.margin === null ? "" : <><AnimatedNumber value={figures.margin} />%</>}</dd>
      </dl>
      {figures.pricedAt && (
        <p className={styles.abc}>
          <AbcBadge />
          <span>{branch ? t("Materials at your ABC Supply prices, {branch}, priced {when}.", { branch, when: whenText(figures.pricedAt, company.timezone) }) : t("Materials at your ABC Supply prices, priced {when}.", { when: whenText(figures.pricedAt, company.timezone) })}</span>
        </p>
      )}
      {figures.costPartial && <p className={styles.note}>{t("Some lines have no cost in your price list, so the real cost is higher and the margin lower.")}</p>}
      {figures.materialsPartial && <p className={styles.note}>{t("The branch hasn't priced every material yet, so materials cost at least this.")}</p>}
    </section>
  );
}
