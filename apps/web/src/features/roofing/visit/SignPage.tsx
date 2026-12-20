/**
 * Signing together on the iPad (/roofing/:id/sign): the estimate on the business's own template (the
 * same page that prints and that the homeowner's link shows) for the option they chose on the visit
 * page, with its contract; their name, their initials (drawn once, then added to each section that
 * asks) and signature, and the salesperson's signature for the business, saved from before or drawn
 * now and kept for next time. Each signature and initial lands on the page as it's drawn. Signing
 * approves the estimate, only while it's still the option and the price on the paper.
 * Landscape follows the Trade-Roofing-iPad-Sign board: the paper on the grey ground, and a white column
 * headed "Sign for $24,703.00" with the way back, the name, the signatures, the copy by email, what
 * signing agrees to in small print, and "Sign the estimate" in the app's green along its foot.
 */
import { shownCustomFields } from "@crewtavo/core/customFields";
import { documentColor } from "@crewtavo/core/documents";
import { useIsMutating, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Link, Navigate, useBlocker, useNavigate, useParams } from "react-router-dom";
import { Spinner } from "@/components/ui/Button";
import { confirm } from "@/components/ui/Confirm";
import { FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { Skeleton } from "@/components/ui/Skeleton";
import { ErrorState } from "@/components/ui/States";
import { ApiError } from "@/lib/api";
import { companyCountry, formatMoneyCents } from "@/lib/format";
import { useSession } from "@/lib/session";
import { useCustomFields } from "../../customFields/CustomFields";
import {
  awaitingInitials,
  choiceLabel,
  contractTemplate,
  documentTierWord,
  documentCompany,
  hasContract,
  initialSection,
  optionTiers,
  quoteDate,
  quoteDocument,
  smallInitials,
  stillInitialed,
  useLetterhead,
  useMySignature,
  useQuoteContract,
  useQuoteTemplate,
  withInitials,
  type InitialedSections,
} from "../../documents/data";
import { DocumentSheet } from "../../documents/EstimateDocument";
import type { DocumentSection } from "../../documents/types";
import type { TakeoffRow } from "../../paving/data";
import { useEstimateQuote } from "../estimate/data";
import { firstName } from "../estimate/rows";
import { roofingQuoteTitleText } from "../quoteTitle";
import { isEditableQuote, type EstimateQuote } from "../estimate/types";
import {
  checkSigningAgain,
  isSignedQuote,
  linesWithOptions,
  paperContract,
  signContractInput,
  signingKey,
  signingTotals,
  useCanSell,
  useSignEstimate,
  useVisitDetails,
  visitPath,
} from "./data";
import { signBlocker } from "./price";
import { Pad, VisitClosed, VisitError, VisitFrame, VisitLoading, VisitNoAccess } from "./VisitFrame";
import styles from "./visit.module.css";
import { T, t, useVisitLocale, type Locale } from "@/lib/i18n";

export function RoofSignPage() {
  const { id = "" } = useParams();
  const canSell = useCanSell();
  const estimate = useEstimateQuote(canSell ? id : null);
  // While it's being signed here, the estimate turns signed before this screen moves on.
  const signing = useIsMutating({ mutationKey: signingKey(id) }) > 0;
  // The homeowner's language, not whoever holds the iPad: these screens are handed back and forth.
  const session = useSession();
  const visitLang = useVisitLocale(id, estimate.data?.quote.client?.locale, session.company.settings?.locale);

  if (!canSell) return <VisitNoAccess />;
  // A refresh that fails while the estimate is showing keeps it on screen (with a toast): nothing
  // drawn or typed here is lost to a moment without signal.
  if (!estimate.data) return estimate.error ? <VisitError error={estimate.error} onRetry={() => void estimate.refetch()} /> : <VisitLoading kind="sign" />;
  const { quote, takeoff } = estimate.data;
  if (isSignedQuote(quote) && !signing) return <Navigate to={visitPath(quote.id, "signed")} replace />;
  if (!isSignedQuote(quote) && !isEditableQuote(quote)) return <VisitClosed quote={quote} />;
  if (!quote.lines.length) return <Navigate to={visitPath(quote.id, "visit")} replace />;
  return <SignScreen quote={quote} takeoff={takeoff} visitLang={visitLang} />;
}

function SignScreen({ quote, takeoff, visitLang }: { quote: EstimateQuote; takeoff: TakeoffRow | null; visitLang: { language: Locale; setLanguage: (next: Locale) => void } }) {
  const session = useSession();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const tz = session.company.timezone;
  const details = useVisitDetails(quote.id);
  const fields = useCustomFields("quote");
  // The template it's signed on; once signed (before this screen moves on), the one saved with it.
  const { template, isPending: templatePending } = useQuoteTemplate(quote);
  const letterhead = useLetterhead();
  const mine = useMySignature();
  const sign = useSignEstimate(quote.id);
  const panel = useRef<HTMLElement>(null);
  const id = useId();

  const letter = letterhead.data ?? documentCompany(session.company);
  const company = letter.name;
  const first = firstName(quote.client?.display_name);
  const myName = session.profile.full_name?.trim() || session.profile.email || "";
  const myFirst = firstName(myName);
  const email = quote.client?.email?.trim() || null;
  const canEmail = Boolean(email) && session.config.features.email;

  const [name, setName] = useState(quote.client?.display_name ?? "");
  const [signature, setSignature] = useState<string | null>(null);
  // Their initials, drawn once, and the sections they've added them to (with the words those had then).
  const [initials, setInitials] = useState<string | null>(null);
  const [initialed, setInitialed] = useState<InitialedSections>(() => new Map());
  // The salesperson's signature for the business: their saved one, unless they sign again here.
  const [redraw, setRedraw] = useState(false);
  const [drawn, setDrawn] = useState<string | null>(null);
  const [saveMine, setSaveMine] = useState(true);
  const [emailCopy, setEmailCopy] = useState(canEmail);
  const [signedAt] = useState(() => new Date().toISOString());
  // Loading the paper again after the server said it changed: signing waits until it's in.
  const [checking, setChecking] = useState(false);

  // The option they chose on the visit page (the one shown) is the one they sign for.
  const options = details.data?.options ?? [];
  const offers = options.length > 0;
  const lines = useMemo(() => linesWithOptions(quote.lines, details.data?.lineOptions), [quote.lines, details.data?.lineOptions]);
  const option = options.find((o) => o.id === details.data?.optionId) ?? null;
  const promo = details.data?.promo ?? null;
  const totals = signingTotals(quote, lines, option?.id ?? null, promo);
  // A signature is for the option and the price on the paper when it was drawn. When either changes
  // under it (a line edited in the office, the paper loaded again), it comes off and they sign again.
  const paperKey = `${option?.id ?? ""}:${Math.round(totals.total * 100)}`;
  const signedFor = useRef<string | null>(null);
  const [signAgain, setSignAgain] = useState(false);
  const draw = (image: string | null) => {
    signedFor.current = image ? paperKey : null;
    if (image) setSignAgain(false);
    setSignature(image);
  };
  useEffect(() => {
    if (signedFor.current === null || signedFor.current === paperKey) return;
    signedFor.current = null;
    setSignature(null);
    setSignAgain(true);
  }, [paperKey]);
  // The tier word as the Client Hub and the signed copy say it ("Better").
  const choice = option ? { name: option.name, tier: optionTiers(options, lines, { taxRate: quote.tax_rate, discountAmount: quote.discount_amount, promo }).get(option.id) ?? option.tier ?? null } : null;
  const tier = choice?.tier ?? null;

  // The contract on the paper, filled in from the same facts the server keeps with the signature, and
  // fingerprinted with the option's card as the server keeps it (its tier word as the card says it).
  const contractFor = useMemo(() => signContractInput(quote, details.data, template, option, totals.total, tier), [quote, details.data, template, option, totals.total, tier]);
  const terms = useQuoteContract(contractFor);
  const contract = terms.contract;
  const asking = contract?.sections.filter((s) => s.initials) ?? [];
  // Initials on a section whose words changed since (the terms were loaded again) come off it.
  const initialedNow = useMemo(() => stillInitialed(contract, initialed), [contract, initialed]);
  const waiting = awaitingInitials(contract, initialedNow);
  const stamped = useMemo(() => (contract ? withInitials(contract, initials ? { image: initials, date: signedAt } : null, initialedNow) : null), [contract, initials, signedAt, initialedNow]);
  // When the terms didn't load, the paper prints none rather than the template's with their fill-ins unfilled.
  const paper = useMemo(() => paperContract(stamped, Boolean(terms.error)), [stamped, terms.error]);
  // A moment without signal: the rest of the estimate didn't load, so there's no paper to sign yet.
  const detailsFailed = !details.data && Boolean(details.error);

  // What signing agrees to: the choice's own words (its tier as the document says it), the amount, and the terms clause when there's a contract.
  const work = choice ? choiceLabel({ name: choice.name, tier: choice.tier ? documentTierWord(choice.tier, t) : null }) : t("the work");
  const termsClause = hasContract(contract) ? t(", and {company}'s terms", { company }) : "";

  const saved = mine.data ?? null;
  const drawing = !saved || redraw;
  // Drawn now, else the saved one (the server uses it when nothing new is drawn).
  const companyImage = (drawing ? drawn : null) ?? saved;
  const companyRow = template.company_signs || Boolean(saved);
  // What's still missing before signing, as the button says it: the estimate, the option, the terms, the initials, then the signatures.
  const missing = checking
    ? t("Checking it again…")
    : mine.isPending
      ? t("Getting your signature…")
      : detailsFailed
        ? t("The estimate didn't load")
        : templatePending || !details.data
          ? t("Getting the estimate…")
          : offers && !option
            ? t("Choose their option first")
            : terms.error
              ? t("The terms didn't load")
              : !contract
                ? t("Getting the terms…")
                : waiting.length
                  ? initials
                    ? t.plural(waiting.length, { one: "Add initials to {count} more section", other: "Add initials to {count} more sections" })
                    : t("Draw your initials to finish")
                  : signBlocker({ name, signature, companyNeeded: template.company_signs, companySignature: companyImage, company });

  const data = useMemo(
    () =>
      quoteDocument(
        {
          ...quote,
          subtotal: totals.subtotal,
          discount_amount: totals.discount,
          tax_amount: totals.tax,
          total: totals.total,
          option_id: option?.id ?? null,
          message: details.data?.message ?? null,
          valid_until: details.data?.valid_until ?? null,
          deposit_amount: details.data?.deposit_amount ?? 0,
          sent_at: details.data?.sent_at ?? null,
          created_at: details.data?.created_at ?? null,
          approval: null,
          // The business's fields marked to print, as the quote's own PDF prints them.
          pdf_fields: shownCustomFields(fields, details.data?.customFields, "pdf", companyCountry()),
        },
        lines,
        {
          // Dated as the homeowner's link dates it, and as its {Date} says it: the day it was sent, else
          // the day it was made, where the business is.
          date: quoteDate({ sent_at: details.data?.sent_at, created_at: details.data?.created_at }, tz),
          signatures: {
            customer: signature ? { name: name.trim(), image: signature, date: signedAt } : null,
            company: companyImage ? { name: myName, image: companyImage, date: signedAt } : null,
          },
          optionId: option?.id ?? null,
          choice,
          contract: paper,
          locale: visitLang.language,
        },
      ),
    [quote, totals, option, details.data, fields, lines, tz, offers, takeoff, signature, name, signedAt, companyImage, myName, choice, paper, visitLang.language],
  );
  const docReady = !templatePending && Boolean(details.data) && paper !== null;

  const alreadySigned = sign.error instanceof ApiError && sign.error.status === 409 && /already signed/i.test(sign.error.message);
  // The option, the price or the terms changed since the paper loaded: load it again to look over.
  const changed = sign.error instanceof ApiError && sign.error.status === 409 && !alreadySigned;
  // A signature drawn and not sent yet isn't lost by going back (the link, the browser's back, a
  // swipe) or reloading by mistake. Signing itself moves on without asking.
  const dirty = Boolean(signature || drawn || initials) && !sign.isPending && !sign.isSuccess && !alreadySigned;
  const leaving = useBlocker(({ currentLocation, nextLocation }) => dirty && currentLocation.pathname !== nextLocation.pathname);
  const leaveText = t("What's drawn here will be cleared, and {name} will sign again after.", { name: first || t("the homeowner") });
  const leaveTextNow = useRef(leaveText);
  leaveTextNow.current = leaveText;
  useEffect(() => {
    if (leaving.state !== "blocked") return;
    void confirm({ title: t("Leave without signing?"), body: leaveTextNow.current, confirmLabel: t("Leave"), cancelLabel: t("Stay here") }).then((ok) => (ok ? leaving.proceed() : leaving.reset()));
  }, [leaving]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const initialsSeq = useRef(0);
  const drawInitials = (image: string | null) => {
    const seq = ++initialsSeq.current;
    if (!image) {
      setInitials(null);
      setInitialed(new Map());
      return;
    }
    void smallInitials(image)
      .catch(() => image)
      .then((small) => seq === initialsSeq.current && setInitials(small));
  };
  const initial = (section: DocumentSection, on: boolean) => setInitialed((was) => initialSection(was, section, on));
  // The option, the price or the terms changed since the paper loaded: the estimate, its details, the
  // template and the terms again, and signing waits until they're in.
  const checkAgain = () => {
    sign.reset();
    // What they signed under changed: they sign again, under what the paper says now.
    if (signature) setSignAgain(true);
    signedFor.current = null;
    setSignature(null);
    setChecking(true);
    void checkSigningAgain(queryClient, quote.id, session.company.id).finally(() => setChecking(false));
  };

  const submit = () => {
    if (missing || sign.isPending || !signature || !contract) return;
    const fresh = drawing && drawn ? drawn : undefined;
    sign.mutate(
      {
        name: name.trim(),
        signature,
        company_signature: fresh,
        save_signature: Boolean(fresh && saveMine),
        email_copy: canEmail && emailCopy,
        ...(option ? { option_id: option.id } : {}),
        expected_total: totals.total,
        ...(contract.hash ? { sections_hash: contract.hash } : {}),
        ...(initials && asking.length ? { initials } : {}),
      },
      { onSuccess: (result) => navigate(visitPath(quote.id, "signed"), { replace: true, state: { emailed: result.emailed, email_reason: result.email_reason ?? null } }) },
    );
  };

  return (
    <VisitFrame
      title={t("Sign together")}
      subtitle={t("Hand the iPad to {name}", { name: first || t("the homeowner") })}
      back={{ to: visitPath(quote.id, "visit"), label: t("Back to the price") }}
      me={false}
      pageTitle={`${t("Sign together")} · ${roofingQuoteTitleText(quote.title)}`}
      brand={documentColor(template, session.company.settings)}
      step={2}
      language={visitLang}
      bare
    >
      <div className={styles.sign}>
        <div className={styles.docArea}>
          <div className={styles.docHint}>
            <span>{first ? t("{first}, look it over, then sign below.", { first }) : t("Look it over, then sign below.")}</span>
            <button type="button" className={`btn ${styles.touch}`} onClick={() => panel.current?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" })}>
              <Icon name="pen" size={18} />
              {t("Sign now")}
            </button>
          </div>
          {docReady ? (
            <DocumentSheet template={contractTemplate(template, paper)} company={letter} data={data} />
          ) : detailsFailed ? (
            <div className={styles.centeredCard}>
              <ErrorState error={details.error} title={t("The estimate didn't load")} onRetry={() => void details.refetch()} />
            </div>
          ) : (
            <div className={styles.docSkeleton} role="status" aria-label={t("Loading the estimate")} />
          )}
        </div>

        <aside ref={panel} className={styles.signPanel} aria-label={t("Signatures")}>
          <div className={styles.signScroll}>
            <div className={styles.signIntro}>
              <Link to={visitPath(quote.id, "visit")} className={`${styles.back} ${styles.wideOnlyFlex}`} aria-label={t("Back to the price")}>
                <span className={styles.backIcon}><Icon name="chevronLeft" size={20} /></span>
              </Link>
              <span className={styles.signTitle}>
                <h1>{t("Sign for {amount}", { amount: formatMoneyCents(totals.total) })}</h1>
                {choice && <span>{work}</span>}
              </span>
            </div>

            {offers && !option && (
              <div className="callout callout-warning">
                <Icon name="alert" size={20} />
                <div className="grow">
                  {first ? t("Choose the option {name} picked on the visit page first.", { name: first }) : t("Choose the option they picked on the visit page first.")}{" "}
                  <Link to={visitPath(quote.id, "visit")}>{t("Back to the price")}</Link>
                </div>
              </div>
            )}
            {terms.error && (
              <div className="callout callout-danger" role="alert">
                <Icon name="alert" size={20} />
                <div className="grow">{t("The terms didn't load. Check the connection and try again.")}</div>
                <button type="button" className={styles.textButton} onClick={terms.refetch}>{t("Try again")}</button>
              </div>
            )}

            <div className={styles.field}>
              <label htmlFor={`${id}-name`}>{t("Name")}</label>
              <input
                id={`${id}-name`}
                className={`input ${styles.bigInput}`}
                value={name}
                maxLength={120}
                autoComplete="off"
                autoCapitalize="words"
                enterKeyHint="done"
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
              />
            </div>

            {asking.length > 0 && (
              <div className={styles.padBlock}>
                <span className={styles.padLabel}>{t("Your initials")}</span>
                <p className={styles.smallNote}>
                  {t.plural(asking.length, { one: "One section asks for them.", other: "{count} sections ask for them." })} {t("Draw them once, then add them to each.")}
                </p>
                <div className={styles.initialsPad}>
                  <Pad value={initials} onChange={drawInitials} label={t("Draw your initials")} height={100} />
                </div>
                <ul className={styles.initialsList}>
                  {asking.map((s) => {
                    const title = s.title.trim() || t("This section");
                    const on = Boolean(initials) && initialedNow.has(s.id);
                    return (
                      <li key={s.id} className={styles.initialsRow} data-on={on || undefined}>
                        <span className={styles.initialsText}>
                          <strong>{title}</strong>
                          <span>{s.place === "signatures" ? t("Above the signatures") : t("On the terms pages")}</span>
                        </span>
                        {on ? (
                          <>
                            <img className={styles.initialsMark} src={initials!} alt="" />
                            <button type="button" className={styles.textButton} aria-label={t("Remove the initials from {title}", { title })} onClick={() => initial(s, false)}>
                              {t("Remove")}
                            </button>
                          </>
                        ) : (
                          <button type="button" className={`btn ${styles.touch}`} aria-label={t("Add my initials to {title}", { title })} disabled={!initials} onClick={() => initial(s, true)}>
                            <Icon name="pen" size={18} />
                            {t("Add my initials")}
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}

            <div className={styles.padBlock}>
              <span className={styles.padLabel}>{t("Signature")} <span className={styles.padHint}>{t("· with a finger")}</span></span>
              <Pad value={signature} onChange={draw} label={t("Sign here with your finger")} height={170} />
              {signAgain && !signature && <p className={styles.smallNote} role="status">{t("The price or the option changed, so please sign again.")}</p>}
            </div>

            {companyRow &&
              (mine.isPending ? (
                <Skeleton height={68} radius={12} />
              ) : drawing ? (
                <div className={styles.padBlock}>
                  <span className={styles.padLabel}>{myFirst ? t("{first}, sign for {company}", { first: myFirst, company }) : t("Sign for {company}", { company })}</span>
                  <Pad value={drawn} onChange={setDrawn} label={t("Sign for {company}", { company })} height={120} />
                  <label className={styles.check}>
                    <input type="checkbox" checked={saveMine} onChange={(e) => setSaveMine(e.target.checked)} />
                    {t("Save my signature for next time")}
                  </label>
                  {saved && (
                    <button
                      type="button"
                      className={styles.textButton}
                      onClick={() => {
                        setRedraw(false);
                        setDrawn(null);
                      }}
                    >
                      {t("Use my saved signature")}
                    </button>
                  )}
                </div>
              ) : (
                <div className={styles.padBlock}>
                  <span className={styles.padLabel}>{t("For {company}", { company })}</span>
                  <div className={styles.companyRow}>
                    <img src={saved!} alt={myName ? t("{name}'s signature", { name: myName }) : t("Your signature")} className={styles.companyImage} />
                    <span className={styles.companyText}>
                      <strong>{myName}</strong>
                      <span>{t("saved signature")}</span>
                    </span>
                    <button type="button" className={styles.textButton} onClick={() => setRedraw(true)}>{t("Sign again")}</button>
                  </div>
                </div>
              ))}

            {/* Nothing about email when this Crewtavo can't send it. */}
            {canEmail ? (
              <label className={styles.check}>
                <input type="checkbox" checked={emailCopy} onChange={(e) => setEmailCopy(e.target.checked)} />
                <span>
                  <T text="Email {them} a copy at <strong>{email}</strong>" them={first || t("them", { context: "copy" })} email={email ?? ""} strong={(s) => <strong className={styles.breakable}>{s}</strong>} />
                </span>
              </label>
            ) : (
              session.config.features.email && (
                <p className={styles.smallNote}>
                  {session.config.features.sms
                    ? t("There's no email address for {name}, so print or text a copy after signing.", { name: first || t("this client") })
                    : t("There's no email address for {name}, so print a copy after signing.", { name: first || t("this client") })}
                </p>
              )
            )}
          </div>

          <div className={styles.signFoot}>
            <p className={styles.agrees}>
              <span className={styles.wideOnly}>{t("Signing agrees to {work} and the price on the left, {amount}{terms}.", { work, amount: formatMoneyCents(totals.total), terms: termsClause })}</span>
              <span className={styles.narrowOnly}>{t("Signing agrees to {work} and the price above, {amount}{terms}.", { work, amount: formatMoneyCents(totals.total), terms: termsClause })}</span>
            </p>
            <FormError error={sign.error} />
            {alreadySigned && (
              <Link className={`btn ${styles.touch}`} to={visitPath(quote.id, "signed")} replace>
                {t("See the signed estimate")}
              </Link>
            )}
            {changed && (
              <button type="button" className={`btn ${styles.touch}`} onClick={checkAgain}>
                <Icon name="refresh" size={16} />
                {t("Check it again")}
              </button>
            )}
            <button type="button" className={`btn btn-primary ${styles.bigButton}`} disabled={Boolean(missing) || sign.isPending} aria-busy={sign.isPending || undefined} onClick={submit}>
              {sign.isPending ? <Spinner size={20} /> : !missing && <Icon name="signature" size={20} />}
              {sign.isPending ? t("Signing…") : (missing ?? t("Sign the estimate"))}
            </button>
          </div>
        </aside>
      </div>
    </VisitFrame>
  );
}
