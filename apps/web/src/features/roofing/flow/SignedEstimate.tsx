/**
 * The estimate as its document: the business's template with the exact price and both signatures,
 * the same pages the homeowner's link shows once it's signed. Its first page, small, to look at; Open
 * for all of them; and Print or save PDF from right here.
 */
import { shownCustomFields } from "@crewtavo/core/customFields";
import { useId, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { companyCountry } from "@/lib/format";
import { useSession } from "@/lib/session";
import { useCustomFields } from "../../customFields/CustomFields";
import { DocumentSheet } from "../../documents/EstimateDocument";
import { documentCompany, quoteDate, quoteDocument, readApproval, useLetterhead, useQuoteTemplate } from "../../documents/data";
import { firstName, type EstimateQuote } from "../estimate";
import type { RoofProjectExtras } from "./data";
import { QuotePrint, useQuotePrint } from "./QuotePrint";
import styles from "./flow.module.css";
import { T, t } from "@/lib/i18n";

/**
 * The quote as its template document, with what the project page knows about it. Once signed, it's
 * on the template it was signed with, whatever changed in Settings since.
 */
export function useEstimateDocument(quote: EstimateQuote, extras: RoofProjectExtras) {
  const { company } = useSession();
  const { template } = useQuoteTemplate(quote);
  const letterhead = useLetterhead();
  const fields = useCustomFields("quote");
  const tz = company.timezone;
  const data = useMemo(
    () =>
      quoteDocument(
        // The business's fields marked to print, as the quote's own PDF prints them.
        { ...quote, sent_at: extras.sent_at, valid_until: extras.valid_until, deposit_amount: extras.deposit_amount, message: extras.message, created_at: extras.created_at, promo: extras.promo, pdf_fields: shownCustomFields(fields, extras.custom_fields, "pdf", companyCountry()) },
        quote.lines,
        // Dated the day it went out where the business is, like the homeowner's copy; one signed on
        // the iPad without being sent, the day it was made (quoteDate), not whatever day this is opened.
        { date: quoteDate({ sent_at: extras.sent_at, created_at: extras.created_at }, tz) },
      ),
    [quote, extras, fields, tz],
  );
  return { template, company: letterhead.data ?? documentCompany(company), data };
}

/** "with Dana's and Mike's signatures" */
function signedBy(approval: ReturnType<typeof readApproval>): string {
  const customer = approval?.method !== "manual" && approval?.signature ? firstName(approval.name) : "";
  const rep = approval?.company ? firstName(approval.company.name) : "";
  if (customer && rep) return t("On your letterhead, with {customer}'s and {rep}'s signatures", { customer, rep });
  if (customer) return t("On your letterhead, with {customer}'s signature", { customer });
  if (rep) return t("On your letterhead, with {rep}'s signature", { rep });
  return approval?.method === "manual" ? t("Marked approved in the office, so the signature lines are blank") : t("On your letterhead");
}

export function SignedEstimate({ quote, extras }: { quote: EstimateQuote; extras: RoofProjectExtras }) {
  const { company } = useSession();
  const id = useId();
  const doc = useEstimateDocument(quote, extras);
  const printer = useQuotePrint();
  const [open, setOpen] = useState(false);
  const approval = readApproval(quote.approval);
  const companyLineBlank = doc.template.company_signs && !approval?.company && approval?.method !== "manual";

  return (
    <section className={styles.panel} aria-labelledby={id}>
      <h3 id={id} className={styles.subhead}>{t("The signed estimate")}</h3>
      <div className={styles.doc}>
        {/* The little first page opens the whole document with a click; Open beside it does the same for keyboards and screen readers. */}
        <div className={styles.thumb} onClick={() => setOpen(true)} aria-hidden="true">
          <DocumentSheet template={doc.template} company={doc.company} data={doc.data} firstPageOnly />
        </div>
        <div className={styles.docText}>
          <div>
            <p>{signedBy(approval)}</p>
            {companyLineBlank && (
              <p>
                <T text="The line for {company} is still blank. <link>Sign it on the quote</link>." company={company.name} link={(inner) => <Link to={`/quotes/${quote.id}`}>{inner}</Link>} />
              </p>
            )}
          </div>
          <div className={styles.actions}>
            <Button icon="eye" onClick={() => setOpen(true)}>{t("Open")}</Button>
            <Button icon="printer" onClick={printer.print}>{t("Print or save PDF")}</Button>
          </div>
        </div>
      </div>
      {open && (
        <Dialog open onClose={() => setOpen(false)} title={quote.number ? t("Estimate #{number}", { number: quote.number }) : t("The signed estimate")} description={signedBy(approval)} size="xl">
          <div className="dialog-body">
            <DocumentSheet className={styles.docSheet} template={doc.template} company={doc.company} data={doc.data} />
            <div className="form-actions">
              <Button icon="printer" onClick={printer.print}>{t("Print or save PDF")}</Button>
              <Button variant="primary" onClick={() => setOpen(false)}>{t("Done")}</Button>
            </div>
          </div>
        </Dialog>
      )}
      <QuotePrint request={printer.request} template={doc.template} company={doc.company} data={doc.data} />
    </section>
  );
}
