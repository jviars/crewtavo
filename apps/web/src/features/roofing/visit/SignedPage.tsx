/**
 * Signed (/roofing/:id/signed): the estimate is signed and saved on the project with both
 * signatures. From here the salesperson prints the homeowner a copy (AirPrint, from the iPad), sees
 * that the copy was emailed (or emails it), or texts them a link: email and texting only when this
 * Crewtavo can send them (config features), never as a button that can't. It reads everything from the
 * estimate itself, so it works after a reload too. The copy prints the option they chose and the
 * contract as they signed it (with their initials), kept with the signature.
 * Laid out as the Trade-Roofing-iPad-Sign board's second screen: a check, "Signed for $24,703.00",
 * who signed and when, the copy three ways as cards in a row (stacked on a phone), what the office
 * does next, and the way back to the project.
 */
import { shownCustomFields } from "@crewtavo/core/customFields";
import { documentColor } from "@crewtavo/core/documents";
import { useState, type ReactNode } from "react";
import { Link, Navigate, useLocation, useParams } from "react-router-dom";
import { Spinner } from "@/components/ui/Button";
import { Icon, type IconName } from "@/components/ui/Icon";
import { errorMessage } from "@/lib/errors";
import { translateError } from "@crewtavo/core/i18n/patterns";
import { companyCountry } from "@/lib/format";
import { useSession } from "@/lib/session";
import { useCustomFields } from "../../customFields/CustomFields";
import { documentCompany, quoteDate, quoteDocument, readApproval, useLetterhead, useQuoteTemplate } from "../../documents/data";
import { PrintableDocument, printDocument } from "../../documents/EstimateDocument";
import { useEstimateQuote } from "../estimate/data";
import { firstName } from "../estimate/rows";
import { roofingQuoteTitleText } from "../quoteTitle";
import { isEditableQuote, type EstimateQuote } from "../estimate/types";
import { isSignedQuote, linesWithOptions, signingOutcome, useCanSell, useSendCopy, useSignedCopies, useVisitDetails, visitPath } from "./data";
import { signedSentence } from "./price";
import { VisitError, VisitFrame, VisitLoading, VisitNoAccess, whoAndWhere } from "./VisitFrame";
import styles from "./visit.module.css";
import { t, useVisitLocale, type Locale } from "@/lib/i18n";

export function RoofSignedPage() {
  const { id = "" } = useParams();
  const canSell = useCanSell();
  const estimate = useEstimateQuote(canSell ? id : null);
  const location = useLocation();
  // The homeowner's language, not whoever holds the iPad: these screens are handed back and forth.
  const session = useSession();
  const visitLang = useVisitLocale(id, estimate.data?.quote.client?.locale, session.company.settings?.locale);

  if (!canSell) return <VisitNoAccess />;
  // A refresh that fails while the estimate is showing keeps it on screen (with a toast): nothing
  // drawn or typed here is lost to a moment without signal.
  if (!estimate.data) return estimate.error ? <VisitError error={estimate.error} onRetry={() => void estimate.refetch()} /> : <VisitLoading kind="signed" />;
  const { quote } = estimate.data;
  if (!isSignedQuote(quote)) {
    // Just signed: the estimate may still be on its way.
    if (estimate.isFetching) return <VisitLoading kind="signed" />;
    // Signed on this iPad a moment ago (the tab remembers), but the estimate didn't load again to say
    // so: try again here, not back on a visit screen that looks unsigned.
    if (estimate.error && signingOutcome(quote.id, location.state)) return <VisitError error={new Error(t("It's signed and saved, but this screen couldn't load it again. Check the connection and try again."))} onRetry={() => void estimate.refetch()} />;
    return <Navigate to={isEditableQuote(quote) ? visitPath(quote.id, "visit") : `/roofing/${quote.id}`} replace />;
  }
  return <SignedScreen quote={quote} visitLang={visitLang} />;
}

function SignedScreen({ quote, visitLang }: { quote: EstimateQuote; visitLang: { language: Locale; setLanguage: (next: Locale) => void } }) {
  const session = useSession();
  const location = useLocation();
  const tz = session.company.timezone;
  const features = session.config.features;
  const outcome = signingOutcome(quote.id, location.state);
  const details = useVisitDetails(quote.id);
  const fields = useCustomFields("quote");
  const copies = useSignedCopies(quote.id, quote.approved_at);
  // The template it was signed on, saved with the signatures.
  const { template, isPending: templatePending } = useQuoteTemplate(quote);
  const letterhead = useLetterhead();
  const emailCopy = useSendCopy(quote.id, "email");
  const textCopy = useSendCopy(quote.id, "sms");
  const [printing, setPrinting] = useState(false);

  const letter = letterhead.data ?? documentCompany(session.company);
  const approval = readApproval(quote.approval);
  const amount = typeof quote.approval?.total === "number" ? quote.approval.total : quote.total;
  const first = firstName(quote.client?.display_name);
  const them = first || t("them", { context: "copy" });
  const email = quote.client?.email?.trim() || null;
  const phone = quote.client?.phone?.trim() || null;
  const bothSigned = Boolean(approval?.signature && approval.company);

  const sentence = signedSentence({
    client: quote.client?.display_name ?? "",
    amount,
    signedAt: approval?.signed_at ?? quote.approved_at,
    timeZone: tz,
    method: approval?.method ?? null,
    companySigner: approval?.company?.name || null,
    byMe: approval?.company?.user_id === session.userId,
  });

  // The signed estimate, as it prints: hidden on screen, and what the iPad prints. It prints the
  // option it was signed for and the contract kept with it (build.ts quoteDocument and signedTemplate),
  // so it waits for the details that say which option each line is on.
  const docReady = !templatePending && Boolean(details.data);
  // A moment without signal: tapping Print loads them again.
  const copyFailed = !details.data && Boolean(details.error);
  const data = quoteDocument(
    {
      ...quote,
      option_id: details.data?.optionId ?? null,
      message: details.data?.message ?? null,
      valid_until: details.data?.valid_until ?? null,
      deposit_amount: details.data?.deposit_amount ?? 0,
      sent_at: details.data?.sent_at ?? null,
      created_at: details.data?.created_at ?? null,
      // The business's fields marked to print, as the quote's own PDF prints them.
      pdf_fields: shownCustomFields(fields, details.data?.customFields, "pdf", companyCountry()),
    },
    linesWithOptions(quote.lines, details.data?.lineOptions),
    {
      // The day it was sent, else the day it was made, as its {Date} says it.
      date: quoteDate({ sent_at: details.data?.sent_at, created_at: details.data?.created_at }, tz),
      // An approval kept from before the option was kept with it: the option shown.
      choice: details.data?.options.find((o) => o.id === details.data?.optionId) ?? null,
      locale: visitLang.language,
    },
  );
  const print = async () => {
    setPrinting(true);
    try {
      await printDocument();
    } finally {
      setPrinting(false);
    }
  };

  const reasonText = (reason: string) => translateError(t.locale, reason);
  const emailed = Boolean(emailCopy.data?.sent || copies.data?.email || outcome?.emailed);
  const emailProblem = emailCopy.error
    ? errorMessage(emailCopy.error)
    : emailCopy.data && !emailCopy.data.sent
      ? (emailCopy.data.reason ? reasonText(emailCopy.data.reason) : t("It didn't go out. Try again."))
      : !emailCopy.data && outcome?.email_reason
        ? t("It didn't go out when you signed. {reason}", { reason: reasonText(outcome.email_reason) })
        : null;
  const texted = Boolean(textCopy.data?.sent || copies.data?.sms);
  const textProblem = textCopy.error ? errorMessage(textCopy.error) : textCopy.data && !textCopy.data.sent ? (textCopy.data.reason ? reasonText(textCopy.data.reason) : t("It didn't go out. Try again.")) : null;

  return (
    <VisitFrame title={roofingQuoteTitleText(quote.title)} subtitle={whoAndWhere(quote)} pageTitle={`${t("Signed", { context: "estimate" })} · ${roofingQuoteTitleText(quote.title)}`} brand={documentColor(template, session.company.settings)} step={3} language={visitLang} bare>
      <main className={styles.done}>
        <div className={styles.doneHead}>
          <span className={styles.bigCheck} aria-hidden="true"><Icon name="check" size={30} bold /></span>
          <h1>{sentence.heading}</h1>
          <p>{sentence.text}</p>
        </div>

        <div className={styles.actions}>
          <ActionCard
            icon="printer"
            label={t("Print a copy for {them}", { them })}
            busy={printing || (copyFailed && details.isFetching)}
            disabled={!docReady && !copyFailed}
            title={printing ? t("Getting it ready…") : t("Print")}
            text={t("to a printer nearby")}
            problem={copyFailed ? t("The copy didn't load. Check the connection, then tap to try again.") : null}
            onClick={() => (copyFailed ? void details.refetch() : void print())}
          />
          {features.email &&
            (emailed ? (
              <DoneCard
                icon="mail"
                title={t("Emailed")}
                text={email ?? t("to {them}", { them })}
                label={bothSigned ? t("Emailed to {them}, with both signatures", { them }) : t("Emailed to {them}, with the signature", { them })}
              />
            ) : (
              <ActionCard
                icon="mail"
                label={email ? t("Email {them} a copy at {email}", { them, email }) : t("Email {them} a copy", { them })}
                busy={emailCopy.isPending}
                disabled={!email}
                title={emailCopy.isPending ? t("Sending…") : t("Email", { context: "verb" })}
                text={email ?? t("No email address for {them}: add one on their client page", { them })}
                problem={emailProblem}
                onClick={() => emailCopy.mutate()}
              />
            ))}
          {features.sms &&
            (texted ? (
              <DoneCard icon="phone" title={t("Texted a link")} text={phone ?? t("to {them}", { them })} label={t("Texted {them} a link", { them })} />
            ) : (
              <ActionCard
                icon="phone"
                label={phone ? t("Text {them} a link at {phone}", { them, phone }) : t("Text {them} a link", { them })}
                busy={textCopy.isPending}
                disabled={!phone}
                title={textCopy.isPending ? t("Sending…") : t("Text", { context: "verb" })}
                text={phone ?? t("No phone number for {them}: add one on their client page", { them })}
                problem={textProblem}
                onClick={() => textCopy.mutate()}
              />
            ))}
        </div>

        <p className={styles.officeLine}>{t("The office got a note, and the project moved to Schedule.")}</p>

        <div className={styles.doneLinks}>
          <Link className={`btn ${styles.touch} ${styles.ghostButton}`} to={`/roofing/${quote.id}`}>{t("Back to the project")}</Link>
          <Link className={styles.textButton} to="/roofing">{t("Back to Roofing")}</Link>
        </div>
      </main>
      {docReady && <PrintableDocument template={template} company={letter} data={data} />}
    </VisitFrame>
  );
}

function ActionCard({ icon, label, title, text, problem, busy, disabled, onClick }: { icon: IconName; label: string; title: string; text: ReactNode; problem?: string | null; busy?: boolean; disabled?: boolean; onClick: () => void }) {
  return (
    <div className={styles.actCell}>
      <button type="button" className={styles.act} aria-label={busy ? title : label} disabled={disabled || busy} aria-busy={busy || undefined} onClick={onClick}>
        <span className={styles.actIcon}>{busy ? <Spinner size={20} /> : <Icon name={icon} size={20} />}</span>
        <span className={styles.actBody}>
          <strong className={styles.actTitle}>{title}</strong>
          <span className={styles.actText}>{text}</span>
        </span>
        <span className={styles.actEnd} aria-hidden="true"><Icon name="chevronRight" size={18} /></span>
      </button>
      {problem && <p className={styles.actProblem} role="alert">{problem}</p>}
    </div>
  );
}

function DoneCard({ icon, title, text, label }: { icon: IconName; title: string; text: string; label: string }) {
  return (
    <div className={styles.actCell}>
      <div className={styles.act} data-done="" role="status" aria-label={`${label}: ${text}`}>
        <span className={styles.actIcon}><Icon name={icon} size={20} /></span>
        <span className={styles.actBody}>
          <strong className={styles.actTitle}>{title}</strong>
          <span className={styles.actText}>{text}</span>
        </span>
        <span className={styles.actEnd} aria-hidden="true"><Icon name="check" size={20} bold /></span>
      </div>
    </div>
  );
}
