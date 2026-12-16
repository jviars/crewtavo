/**
 * Client Hub (the customer portal): what a client sees from a link. No account needed; the link
 * is signed and expires.
 *   client  - their account: what's waiting on them, the next visit, history, request work
 *   quote   - in steps: choose one of the options it offers (with its add-ons), review the
 *             agreement on the business's paper (initialing the sections that ask), then sign; or
 *             ask for changes. A roof estimate sent as a price range asks "Yes, send someone out"
 *             instead; a signed one shows the signed estimate itself
 *   invoice - view and pay (with an optional tip, only while the business has tips on); once
 *             paid, "Pay automatically next time?" and, after an automatic charge, a tip on that card
 * Quotes and invoices print as the business's estimate template. Add ?print=1 to print or save a PDF.
 */
import { greetingName } from "@crewtavo/core/automations";
import { documentColor, spanishStarterTerms } from "@crewtavo/core/documents";
import { lineTotal, regularPrice } from "@crewtavo/core/money";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { useParams, useSearchParams } from "react-router-dom";
import { Button, cx } from "@/components/ui/Button";
import { DecimalInput } from "@/components/ui/DecimalInput";
import { Field, FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { PrivacyLink } from "@/components/ui/PrivacyLink";
import { Skeleton } from "@/components/ui/Skeleton";
import { BrandMark } from "@/components/shell/BrandMark";
import {
  awaitingInitials,
  contractTemplate,
  initialSection,
  stillInitialed,
  websiteLabel,
  withInitials,
  type InitialedSections,
  type QuoteContract,
} from "@/features/documents/build";
import { smallInitials } from "@/features/documents/data";
import { DocumentSheet, PrintableDocument } from "@/features/documents/EstimateDocument";
import { openPrintablePdf, printTicketsFrom } from "@/features/documents/pdfPrint";
import { inkOn, quantityLabel } from "@/features/documents/words";
import { nextFrames, paperSettled } from "@/features/documents/paper";
import type { DocumentSection } from "@/features/documents/types";
import { ApiError } from "@/lib/api";
import { translateError, translateLine } from "@crewtavo/core/i18n/patterns";
import { LOCALE_NAMES, T, clientLocale, getLocale, languageChoice, msg, t, type Locale, useClientLocale } from "@/lib/i18n";
import { toast } from "@/lib/toast";
import { currencySymbol, dateIn, formatDate, formatMoney, formatMoneyCents, formatNumber, setCountry, setCurrency, todayIn } from "@/lib/format";
import { sanitizeContractHtml } from "@/lib/html";
import { ClientPortal, hubZone, MessageDialog, type ClientView, type Fetch, type PortalVisit } from "./ClientPortal";
import { CARD_REQUIRED } from "./HubAutopay";
import { HubReviews } from "./HubReviews";
import {
  autopayPayNote,
  choiceTotalText,
  clientChoiceLabel,
  clientCreditLabel,
  clientImageryCredit,
  clientLicenseLine,
  clientMeasuredLabel,
  clientMeasuredTitle,
  clientProjectTitle,
  clientMethodText,
  clientNotIncludedText,
  clientTaxLine,
  clientTierWord,
  contrastOnWhite,
  credentialLine,
  depositToBook,
  firstOption,
  groupTiers,
  hubAccent,
  hubChoice,
  hubContract,
  hubInvoiceContract,
  hubLetterhead,
  hubPaymentSchedule,
  hubSteps,
  hubTemplate,
  hubTip,
  hubTotals,
  invoiceAutopayLine,
  invoiceDocument,
  invoiceKickText,
  isRoofJob,
  keepPicks,
  listedLines,
  maybePrice,
  measuredLine,
  measuredRoof,
  clientMaybeName,
  optionLinesOf,
  packageLabel,
  phoneHref,
  pickedOption,
  promoShortfall,
  promoWhatText,
  propertyLine,
  quoteDocument,
  quoteKickText,
  rangeDates,
  rangeWords,
  reviewChange,
  roofTiles,
  signedThanks,
  teamMemberHere,
  TIP_MINIMUM,
  TIP_PERCENTS,
  trustBadges,
  yoursToPayNote,
  unpickedGroup,
  websiteHref,
  hubToken,
  type HubCompany,
  type HubDrawing,
  type HubLine,
  type HubOption,
  type HubPromoInfo,
  type HubStep,
  type InvoiceView,
  type MeasuredRoof,
  type QuoteView,
  type SignedFor,
  type TrustBadge,
} from "./document";
import styles from "./range.module.css";
import { SignaturePad } from "../field/SignaturePad";
import { describeSchedule, scheduleText } from "../jobs/repeatText";

type View = QuoteView | InvoiceView | ClientView;

async function hubFetch<T>(path: string, body?: unknown, method?: "DELETE"): Promise<T> {
  let res: Response;
  try {
    // Someone signed in to Crewtavo here is the office looking, which the server doesn't count as the client opening it.
    const member = teamMemberHere();
    const headers = { ...(member ? { "X-Team-Member": member } : {}), ...(languageChoice() ? { "X-Crewtavo-Locale": getLocale() } : {}), ...(body === undefined ? {} : { "Content-Type": "application/json" }) };
    res = await fetch(`/api/hub/${path}`, method ? { method, headers } : body === undefined ? { headers } : { method: "POST", headers, body: JSON.stringify(body) });
  } catch {
    throw new ApiError(t("Couldn't connect. Check your internet connection and try again."), 0);
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(translateError(getLocale(), (json as { error?: string }).error ?? t("Something went wrong. Try again.", { context: "client" }), true), res.status);
  return json as T;
}

/**
 * Printing a quote or invoice prints the business's template (PrintableDocument). It's put on the
 * page (hidden) as soon as the page's data is in, so its pages are laid out and its pictures loaded
 * before anyone prints; else when someone prints: from the print button, ?print=1, or the browser's
 * own Print (put in place before the browser lays the page out). It stays after, since some
 * browsers say printing is over before they've made the copy.
 */
/**
 * A line's quantity and unit on the Hub: "2 ea" in English as ever; in Spanish as the printed page
 * has it (documents/words quantityLabel), with no English "ea" for a unit that's just a count.
 */
function lineQuantity(quantity: number | string, unit: string): string {
  return t.locale === "es" ? quantityLabel(quantity, unit, "es") : `${formatNumber(Number(quantity), 3, 0)} ${unit}`;
}

function usePrintMode(loaded: boolean) {
  const [asked, setOn] = useState(false);
  useEffect(() => {
    // The browser lays the page out for printing right after this, so the document goes in now.
    const before = () => flushSync(() => setOn(true));
    window.addEventListener("beforeprint", before);
    return () => window.removeEventListener("beforeprint", before);
  }, []);
  const print = useCallback(() => {
    setOn(true);
    // In Safari, as a PDF of the page's document (filling the sheet, no browser header or footer); else the page itself.
    if (!openPrintablePdf("new tab", () => void printWhenReady())) void printWhenReady();
  }, []);
  // A tab opened to print (?print=1, the office's Print): in Safari it becomes the PDF, and Back comes
  // to the page without ?print=1, so it doesn't print again.
  const printHere = useCallback(() => {
    setOn(true);
    const url = new URL(window.location.href);
    url.searchParams.delete("print");
    window.history.replaceState(window.history.state, "", url);
    if (!openPrintablePdf("this tab", () => void printWhenReady())) void printWhenReady();
  }, []);
  return { on: asked || loaded, print, printHere };
}

/**
 * Print once the page is ready to: the document on it, the fonts loaded and every picture (the
 * logo, signatures, the roof drawing) loaded or given up on, so the PDF isn't missing any, and the
 * business's document laid out on its pages with them. Waits 5 seconds at most, and a couple more
 * for the pages.
 */
async function printWhenReady() {
  // Two frames: the document that printing puts on the page is drawn by then.
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const pictures = Array.from(document.images).filter((img) => !img.complete);
  await Promise.race([
    Promise.all([
      document.fonts?.ready.catch(() => undefined),
      ...pictures.map((img) => new Promise((resolve) => {
        img.addEventListener("load", resolve, { once: true });
        img.addEventListener("error", resolve, { once: true });
      })),
    ]),
    new Promise((resolve) => setTimeout(resolve, 5000)),
  ]);
  // The estimate's range page prints itself as it is; a document waits for its pages.
  if (document.querySelector("[data-printable-document]")) {
    await nextFrames(2);
    await paperSettled();
  }
  window.print();
}

/** "Acme Paving" -> "AP". */
const monogram = (name: string) => (name.split(/\s+/).filter((w) => /^[A-Za-z0-9]/.test(w)).slice(0, 2).map((w) => w[0]).join("") || name.slice(0, 2)).toUpperCase();

/** The Hub's English / Español switch: saving it with the client, so their next link opens in it too. */
function LanguageSwitch({ token, locale, hubFetch, onPicked }: { token: string; locale: Locale | null; hubFetch: Fetch; onPicked: (locale: Locale) => void }) {
  const save = useMutation({
    mutationFn: (next: Locale) => hubFetch<{ locale: Locale }>(`${token}/language`, { locale: next }),
    onSuccess: (_result, next) => onPicked(next),
    onError: (error) => toast.error(error instanceof Error ? error.message : t("Something went wrong. Try again.", { context: "client" })),
  });
  if (!languageChoice() || !locale) return null;
  const next = locale === "es" ? "en" : "es";
  return (
    <button type="button" className="hub-head-btn no-print" lang={next} aria-label={t("Language")} disabled={save.isPending} onClick={() => save.mutate(next)}>
      <Icon name="globe" size={18} />
      <span className="hub-head-text">{LOCALE_NAMES[next]}</span>
    </button>
  );
}

/** The company's logo, or its initials on its color when it has none (or the logo won't load). */
function CompanyMark({ company, logoClass = "hub-logo", tileClass = "tile" }: { company: Pick<HubCompany, "name" | "logo">; logoClass?: string; tileClass?: string }) {
  const [broken, setBroken] = useState(false);
  if (company.logo && !broken) return <img className={logoClass} src={company.logo} alt="" onError={() => setBroken(true)} />;
  return <span className={tileClass} aria-hidden="true">{monogram(company.name)}</span>;
}

export function HubPage() {
  const { token: raw = "" } = useParams();
  const token = hubToken(raw);
  const [params] = useSearchParams();
  const printing = params.get("print") === "1";
  const view = useQuery({ queryKey: ["hub", token], queryFn: () => hubFetch<View>(token), retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2 });
  const [messaging, setMessaging] = useState<{ visit?: PortalVisit } | null>(null);
  const [pickedLocale, setPickedLocale] = useState<Locale | null>(null);
  const { on: printable, print, printHere } = usePrintMode(Boolean(view.data));
  const printed = useRef(false);
  // The Hub has no sign-in: its PDF's print ticket comes with its link (pdfPrint.ts), for this quote or invoice only.
  useEffect(() => printTicketsFrom(async () => (await hubFetch<{ ticket: string }>(`${token}/print-ticket`, {})).ticket), [token]);

  useEffect(() => {
    if (view.data) document.title = `${view.data.kind === "quote" ? (view.data.quote.range ? t("{kind} #{number}", { kind: rangeWords({ roof: isRoofJob(view.data), options: 0, first: null }).kind, number: view.data.quote.number }) : t("Quote #{number}", { number: view.data.quote.number, context: "client" })) : view.data.kind === "invoice" ? t("Invoice #{number}", { number: view.data.invoice.number, context: "client" }) : t("Your account")} · ${view.data.company.name}`;
  });
  useEffect(() => {
    // Once: a refresh of the page's data (after paying, say) doesn't print it again.
    if (view.data && printing && !printed.current) {
      printed.current = true;
      printHere();
    }
  }, [view.data, printing, printHere]);

  const d = view.data;
  const pageLocale = d ? clientLocale(pickedLocale ?? d.locale, null) : undefined;
  useClientLocale(pageLocale);
  // The Hub has no session: its money shows in the business's currency, and its dates the way its
  // country writes them, from the page itself.
  if (d) {
    setCurrency((d.company as { currency?: string | null }).currency);
    setCountry(d.company);
  }
  // The business's brand color, else the navy its paper prints in without one (Settings → Document
  // style says the brand color is also the Client Hub's): never Crewtavo's own green.
  const brand = documentColor({ color: null }, { branding: d?.company.branding ?? null });
  const onBrand = inkOn(brand);
  const preview = Boolean(d && "preview" in d && d.preview);
  // A code shown on a crew's phone opens paying or saving a card, nothing else (no messages).
  const site = Boolean(d && "site" in d && d.site);
  // The client's account, for a quote or invoice reached from it: the back link over the page.
  const home = d && d.kind !== "client" ? d.home : null;
  const clientName = d ? (d.kind === "client" ? d.client.name : d.kind === "quote" ? d.quote.client?.display_name : d.invoice.client?.display_name) : null;

  // A roof estimate out as a price range is a page of its own, on the business's letterhead.
  if (d?.kind === "quote" && d.quote.range) {
    return (
      // The message dialog inside the page, so it takes the page's colors.
      <RangeHub token={token} data={d} locale={d.locale ? pageLocale ?? null : null} onLanguage={setPickedLocale} onChanged={() => view.refetch()} onAsk={() => setMessaging({})} onPrint={print}>
        {messaging && <MessageDialog token={token} company={d.company.name} hubFetch={hubFetch} onClose={() => setMessaging(null)} />}
      </RangeHub>
    );
  }

  return (
    <div
      className="public-page hub"
      // Quotes and invoices lay out wider, with their summary beside them on a computer; a signed
      // quote is as wide as its paper (features.css).
      data-kind={d?.kind === "quote" && ["approved", "converted"].includes(d.quote.status) ? "signed" : d?.kind}
      data-printing={printing || undefined}
      // --brand-text: the brand color as text on white, or ink when it doesn't read there at body size (4.5:1), as on the range page.
      style={{ ["--brand" as string]: brand, ["--on-brand" as string]: onBrand, ["--brand-text" as string]: contrastOnWhite(brand) >= 4.5 ? brand : "var(--ink)" }}
    >
      {d && (
        <header className="hub-header">
          <div className="hub-header-inner">
            {/* Who it's from and what this is (Client-Desktop); "Your account" under it is the way back. */}
            <div className="hub-company">
              <CompanyMark company={d.company} />
              <span className="hub-company-text"><strong>{d.company.name}</strong><span>{d.kind === "client" ? t("Your account") : d.kind === "quote" ? t("Quote #{number}", { number: d.quote.number, context: "client" }) : t("Invoice #{number}", { number: d.invoice.number, context: "client" })}</span></span>
            </div>
            {/* Words beside the icons on a computer; on a phone round buttons, the words still their names. */}
            {!preview && !site && <LanguageSwitch token={token} locale={d.locale ? pageLocale ?? null : null} hubFetch={hubFetch} onPicked={setPickedLocale} />}
            {d.company.phone && (
              <a className="hub-head-btn no-print" href={`tel:${d.company.phone}`}>
                <Icon name="phone" size={18} />
                <span className="hub-head-text"><span className="sr-only">{t("Call {company} at", { company: d.company.name })}{" "}</span>{d.company.phone}</span>
              </a>
            )}
            {!preview && !site && (
              <button type="button" className="hub-head-btn no-print" onClick={() => setMessaging({})}>
                <Icon name="messages" size={18} />
                <span className="hub-head-text">{t("Message us")}<span className="sr-only">: {d.company.name}</span></span>
              </button>
            )}
            {d.kind !== "client" && <button type="button" className="hub-head-btn hub-head-icon no-print" onClick={print} aria-label={t("Print or save as PDF")}><Icon name="printer" size={18} /></button>}
          </div>
        </header>
      )}
      <div className="public-wrap hub-wrap">
        {view.isPending && <HubSkeleton />}
        {view.error && (
          <div className="hub-card hub-done hub-broken" role="alert">
            <span className="hub-done-mark" data-tone="quiet"><Icon name="link" size={26} /></span>
            <h1>{t("This link isn't working")}</h1>
            <p>{(view.error as Error).message}</p>
            {!(view.error instanceof ApiError && view.error.status < 500) && <Button icon="refresh" onClick={() => view.refetch()}>{t("Try again", { context: "client" })}</Button>}
          </div>
        )}
        {d && (
          <>
            {preview && <div className="callout callout-info no-print"><Icon name="eye" size={16} /><div className="grow">{t("Preview: this is what your client sees.")}</div></div>}
            {home && <a className="hub-back no-print" href={home}><Icon name="chevronLeft" size={16} />{t("Your account")}</a>}
            {d.kind === "quote" && <QuoteHub token={token} data={d} onChanged={() => view.refetch()} printing={printable} onPrint={print} />}
            {d.kind === "invoice" && <InvoiceHub token={token} data={d} onChanged={() => view.refetch()} printing={printable} />}
            {d.kind === "client" && <ClientPortal token={token} data={d} hubFetch={hubFetch} onMessage={(visit) => setMessaging({ visit })} onChanged={() => view.refetch()} />}
            <footer className="public-foot hub-foot">
              <span><Icon name="lock" size={12} /> {clientName ? t("Private link for {client}. Keep it to yourself.", { client: clientName }) : t("Private link. Keep it to yourself.")}</span>
              {d.company.privacy_url && <span><PrivacyLink url={d.company.privacy_url} /></span>}
              <span className="hub-powered">{t("Powered by")} <BrandMark size={13} /> <strong>Crewtavo</strong></span>
            </footer>
          </>
        )}
      </div>
      {d && messaging && <MessageDialog token={token} company={d.company.name} visit={messaging.visit} hubFetch={hubFetch} onClose={() => setMessaging(null)} />}
    </div>
  );
}

/** A measured size in the drawing's units: square feet as ft² in Spanish, and a count without the English "ea". */
const sizeText = (value: number, unit: string) => {
  const measured = unit === "sq ft" && t.locale === "es" ? "ft²" : unit === "ea" && t.locale === "es" ? "" : unit;
  return `${formatNumber(Number(value), unit === "ft" ? 1 : 0, 0)}${measured ? ` ${measured}` : ""}`;
};

/** Beside "Roofing squares": the pitch, and that the number already has the waste in it. " (6/12 pitch, with 10% waste)". */
const squaresNote = (pitch: string | null | undefined, waste: number | null | undefined) => {
  const wastePct = Number(waste) > 0 ? Number(waste) : null;
  if (pitch && wastePct !== null) return ` ${t("({pitch} pitch, with {percent}% waste)", { pitch, percent: wastePct })}`;
  if (pitch) return ` ${t("({pitch} pitch)", { pitch })}`;
  if (wastePct !== null) return ` ${t("(with {percent}% waste)", { percent: wastePct })}`;
  return "";
};

/** The drawings on a quote or invoice: the picture of the map, then what was measured. */
function HubDrawings({ token, drawings }: { token: string; drawings?: HubDrawing[] }) {
  const [broken, setBroken] = useState<string[]>([]);
  if (!drawings?.length) return null;
  return (
    <>
      {drawings.map((d) => {
        const measured = d.sections.filter((s) => s.kind !== "Count" && s.kind !== "Cutout");
        // Already taken out of the areas above them; listed so the client sees what was left out.
        const cutouts = d.sections.filter((s) => s.kind === "Cutout" && Number(s.value) > 0);
        // Roof sections at different pitches each say theirs.
        const mixed = d.roofing_squares ? new Set(d.sections.filter((s) => s.kind === "Area").map((s) => s.pitch ?? d.roof_pitch)).size > 1 : false;
        // Counts read better added up: "Trees: 4" rather than four rows of one.
        const counts = new Map<string, number>();
        for (const s of d.sections.filter((s) => s.kind === "Count")) {
          const label = /^Count \d+$/.test(s.label) ? t("Items") : clientMeasuredLabel(s.label);
          counts.set(label, (counts.get(label) ?? 0) + Number(s.value));
        }
        return (
          <section key={d.id} className="hub-card hub-drawing">
            {d.has_picture && !broken.includes(d.id) && (
              <img src={`/api/hub/${token}/drawings/${d.id}.jpg`} alt={t("Map of the measured areas: {title}", { title: clientMeasuredTitle(d.title) })} onError={() => setBroken((b) => [...b, d.id])} />
            )}
            <div className="hub-drawing-body">
              <h2 className="hub-card-title">{clientMeasuredTitle(d.title)}</h2>
              <div className="hub-totals">
                {measured.map((s, i) => <div key={i} className="line"><span>{clientMeasuredLabel(s.label)}{mixed && s.kind === "Area" && s.pitch ? ` ${t("({pitch} pitch)", { pitch: s.pitch })}` : ""}</span><span className="tabular">{sizeText(s.value, s.unit)}</span></div>)}
                {[...counts].map(([label, n]) => <div key={label} className="line"><span>{label}</span><span className="tabular">{formatNumber(n)}</span></div>)}
                {cutouts.map((s, i) => <div key={`cut${i}`} className="line hub-quiet"><span>{/^Cutout \d+$/.test(s.label) ? t("Left out") : t("{label} (left out)", { label: clientMeasuredLabel(s.label) })}</span><span className="tabular">{sizeText(s.value, s.unit)}</span></div>)}
                {measured.filter((s) => s.kind === "Area").length > 1 && <div className="line grand"><span>{t("Total area")}</span><span className="tabular">{sizeText(d.total_area_sqft, "sq ft")}</span></div>}
                {d.roofing_squares && <div className="line"><span>{t("Roofing squares")}{squaresNote(mixed ? null : d.roof_pitch, d.waste_pct)}</span><span className="tabular">{formatNumber(Number(d.roofing_squares), 2, 0)}</span></div>}
              </div>
              <p className="hub-fine">{d.from_report ? t("From a roof measurement report. Sizes on site may differ slightly.") : d.imagery ? t("Measured from aerial imagery ({imagery}). Sizes on site may differ slightly.", { imagery: clientImageryCredit(d.imagery) }) : t("Measured from aerial imagery. Sizes on site may differ slightly.")}</p>
            </div>
          </section>
        );
      })}
    </>
  );
}

/** The business's own fields it shows here (portal_fields), as a details list. Nothing without any. */
function HubFieldList({ fields }: { fields?: ReadonlyArray<{ label: string; text: string }> }) {
  if (!fields?.length) return null;
  return (
    <dl className="hub-facts">
      {fields.map((f) => (
        <Fragment key={f.label}>
          <dt>{f.label}</dt>
          <dd className="pre-wrap">{f.text}</dd>
        </Fragment>
      ))}
    </dl>
  );
}

/** The page's shape while it loads: the greeting or title, then two cards. */
function HubSkeleton() {
  return (
    <div className="hub-skeleton" aria-busy="true" role="status">
      <span className="sr-only">{t("Loading…")}</span>
      <Skeleton width={180} height={28} radius={8} />
      <div className="hub-card hub-skeleton-card"><Skeleton width={140} height={10} /><Skeleton width="62%" height={20} /><Skeleton width="38%" height={12} /><Skeleton width="100%" height={40} radius={12} /></div>
      <div className="hub-card hub-skeleton-card">{[0, 1, 2].map((i) => <div key={i} className="hub-skeleton-row"><span><Skeleton width="55%" /><Skeleton width="30%" height={10} /></span><Skeleton width={64} /></div>)}</div>
    </div>
  );
}

/** Something finished (signed, sent, tipped): a check in the business's color, what happened, what's next. */
function Done({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="hub-card hub-done">
      <span className="hub-done-mark"><Icon name="check" size={30} bold /></span>
      <h2>{title}</h2>
      {children && <p>{children}</p>}
      {action && <div className="hub-done-actions no-print">{action}</div>}
    </div>
  );
}

/** A quote: signed, or waiting for the client's answer. One out as a price range is RangeHub, its own page. */
function QuoteHub({ token, data, onChanged, printing, onPrint }: { token: string; data: QuoteView; onChanged: () => void; printing: boolean; onPrint: () => void }) {
  if (data.quote.status === "approved" || data.quote.status === "converted") return <SignedQuote token={token} data={data} printing={printing} onPrint={onPrint} />;
  // A price range that was turned down (marked lost or archived) keeps its exact price off the page.
  if (data.quote.total == null) {
    return (
      <div className="hub-card hub-done">
        <span className="hub-done-mark" data-tone="quiet"><Icon name="clock" size={26} /></span>
        <h1>{t("This estimate isn't open anymore")}</h1>
        <p>{t("Still thinking about it? Send {company} a message with the button at the top, and they'll get back to you.", { company: data.company.name })}</p>
      </div>
    );
  }
  return <OpenQuote token={token} data={data} onChanged={onChanged} printing={printing} />;
}

/** The look of each package style, for an option without a picture: as on the Packages page (roofing/RoofPackagesPage PackageArt), drawn here so the Hub doesn't load the office's page. */
const ART: Record<string, { bg: string; line: string; w: number; h: number; d: string }> = {
  shingle: { bg: "#5b6770", line: "#4a555d", w: 30, h: 20, d: "M0 10h30M0 20h30M10 0v10M25 10v10" },
  designer: { bg: "#6e5a4b", line: "#5c4a3d", w: 36, h: 24, d: "M0 12h36M0 24h36M14 0l-4 12M32 12l-4 12" },
  metal: { bg: "#3f5566", line: "#5f7889", w: 12, h: 12, d: "M6 0v12" },
  other: { bg: "#66747a", line: "#5a676d", w: 14, h: 14, d: "M0 14L14 0" },
};

/** An option's picture, filling its box (4:3), or its package's look when it has none. */
function OptionPicture({ option }: { option: Pick<HubOption, "picture" | "style"> }) {
  const id = `option-art-${useId().replace(/:/g, "")}`;
  if (option.picture) return <img className={styles.optionPicture} src={option.picture.src} width={option.picture.width} height={option.picture.height} alt="" />;
  const art = ART[option.style] ?? ART.other!;
  return (
    <svg className={styles.optionPicture} aria-hidden="true" focusable="false">
      <defs>
        <pattern id={id} width={art.w} height={art.h} patternUnits="userSpaceOnUse">
          <path d={art.d} fill="none" stroke={art.line} strokeWidth="2" />
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill={art.bg} />
      <rect width="100%" height="100%" fill={`url(#${id})`} />
    </svg>
  );
}

/**
 * One option's card, to compare side by side: its picture, tier, name, highlights, warranty and
 * price. With `onPick`, tapping the card (or its button, for the keyboard) picks it; `words` are
 * the button's, before and once it's picked.
 */
function OptionCard({ option, price, picked, onPick, words, disabled = false }: { option: HubOption; price: { text: string; ask?: boolean }; picked: boolean; onPick?: () => void; words: [string, string]; disabled?: boolean }) {
  const pickable = Boolean(onPick) && !disabled;
  return (
    <article className={styles.option} data-picked={picked || undefined} data-pickable={pickable || undefined} onClick={pickable ? onPick : undefined}>
      <div className={styles.optionPictureBox}>
        <OptionPicture option={option} />
      </div>
      <div className={styles.optionHead}>
        {option.tier && <span className={styles.tierChip}>{clientTierWord(option.tier)}</span>}
        <h3 className={styles.optionName}>{translateLine(t.locale, option.name)}</h3>
      </div>
      {/* A pickable card's radio, for the eye only: the button below is what's pressed. */}
      {onPick && <span className={styles.radio} data-on={picked || undefined} aria-hidden="true" />}
      <div className={styles.optionBody}>
        {option.highlights.length > 0 && (
          <ul className={styles.highlights}>
            {option.highlights.map((h, i) => (
              <li key={i}><Icon name="check" size={16} bold /><span>{h}</span></li>
            ))}
          </ul>
        )}
        {option.warranty.trim() && <p className={styles.warranty}><Shield /><span>{option.warranty.trim()}</span></p>}
        <div className={styles.optionPrice} data-ask={price.ask || undefined}>{price.text}</div>
        {onPick && (
          <Button
            variant={picked ? "primary" : "secondary"}
            icon={picked ? "check" : undefined}
            block
            className={styles.pickBtn}
            aria-pressed={picked}
            disabled={disabled}
            onClick={(e) => {
              e.stopPropagation();
              onPick();
            }}
          >
            {picked ? words[1] : words[0]}
            <span className="sr-only"> ({translateLine(t.locale, option.name)})</span>
          </Button>
        )}
      </div>
    </article>
  );
}

/**
 * A roof estimate sent as a price range: the business's letterhead, the range, the options it offers
 * (each with its own range; the homeowner can say which they're leaning toward), the roof as
 * measured, what's in it and what could change it, and "Yes, send someone out", which tells the
 * office to book the visit. Drawn in the estimate template's color, so it matches the paper they sign
 * later. On a computer the details are on the left and the price and buttons on the right; on a phone
 * it's one column (range.module.css). The exact price never reaches this page.
 */
function RangeHub({ token, data, locale, onLanguage, onChanged, onAsk, onPrint, children }: { token: string; data: QuoteView; locale: Locale | null; onLanguage: (locale: Locale) => void; onChanged: () => void; onAsk: () => void; onPrint: () => void; children?: ReactNode }) {
  const q = data.quote;
  const range = q.range!;
  const company = data.company;
  const tz = hubZone(company);
  const today = todayIn(tz);
  const template = hubTemplate(data);
  const accent = hubAccent(data);
  const clientName = q.client?.display_name.trim() ?? "";
  const first = clientName ? greetingName(clientName) : null;
  const place = propertyLine(q.property);
  const dates = rangeDates(data, today);
  const roof = measuredRoof(data.drawings);
  const roofJob = isRoofJob(data);
  const options = (q.options ?? []).length >= 2 ? q.options! : [];
  const words = rangeWords({ roof: roofJob, options: options.length, first });
  const badges = trustBadges(template);
  const credits = credentialLine(template);
  const tagline = template.tagline.trim();
  const license = template.show_license && template.license.trim() ? clientLicenseLine(template.license) : null;
  const phone = company.phone?.trim() || null;
  const email = company.email?.trim() || null;
  const website = company.website?.trim() || null;
  const address = (company.address ?? []).join(", ");
  const roofType = options.length ? t("From the lowest option to the highest") : roofJob ? packageLabel(q.package?.name) : (q.package?.name.trim() ?? "");
  // What's included is the option shown first's (with the shared lines), and what the business says isn't.
  const shown = options.find((o) => o.id === q.option_id) ?? null;
  const notIn = clientNotIncludedText(q.left_out, q.option_id ?? null, range.included);
  const [previewNote, setPreviewNote] = useState(false);
  const [leaning, setLeaning] = useState<string | null>(null);
  const thanks = useRef<HTMLDivElement>(null);
  const accept = useMutation({
    meta: { inline: true },
    // With the range on the screen, so a yes is never taken against a newer one they haven't seen.
    mutationFn: () => hubFetch<{ accepted_at: string }>(`${token}/accept-range`, { ...(leaning ? { option_id: leaning } : {}), low: range.low, high: range.high }),
    onSuccess: onChanged,
    // Answered already (the office may have marked it after a phone call), or priced on site since
    // the page loaded, or the options changed: show where it is now.
    onError: (error) => {
      if (error instanceof ApiError && error.status === 409) onChanged();
    },
  });
  const accepted = Boolean(range.accepted_at) || accept.isSuccess;
  // Once they've said yes, the one they leaned toward stays marked (only on this visit to the page: the office has it).
  const marked = accepted ? (accept.isSuccess ? leaning : null) : leaning;
  const leanedOn = options.find((o) => o.id === marked) ?? null;
  const yes = () => (data.preview ? setPreviewNote(true) : accept.mutate());
  const ask = () => (data.preview ? setPreviewNote(true) : onAsk());
  // The button they pressed is gone, so their place on the page moves to the thanks.
  useEffect(() => {
    if (accept.isSuccess) thanks.current?.focus();
  }, [accept.isSuccess]);

  return (
    <div
      // "hub" for the Hub's shared parts (its buttons take --brand); the page itself is range.module.css.
      className={cx("hub", styles.page)}
      style={{ ["--brand" as string]: accent.color, ["--on-brand" as string]: accent.on, ["--brand-text" as string]: accent.text }}
    >
      <header className={styles.letterhead}>
        <div className={styles.letterheadInner}>
          <CompanyMark company={company} logoClass={styles.logo} tileClass={styles.tile} />
          <div className={styles.who}>
            <strong>{company.name}</strong>
            {(tagline || license) && (
              <span className={styles.tagline}>
                {tagline}
                {license && <span className={styles.wideOnly}>{tagline ? " · " : ""}{license}</span>}
              </span>
            )}
          </div>
          <div className={cx(styles.headActions, "no-print")}>
            {!data.preview && <LanguageSwitch token={token} locale={locale} hubFetch={hubFetch} onPicked={onLanguage} />}
            {phone && (
              <a className={styles.headBtn} href={phoneHref(phone)}>
                <Icon name="phone" size={16} />
                <span className={styles.btnText}><span className="sr-only">{t("Call")} </span>{phone}</span>
              </a>
            )}
            <button type="button" className={styles.headBtn} onClick={onPrint}>
              <Icon name="printer" size={16} />
              <span className={styles.btnText}>{t("Print")}<span className="sr-only"> {t("or save as PDF")}</span></span>
            </button>
          </div>
        </div>
      </header>

      <main className={styles.main}>
        {data.preview && <div className="callout callout-info no-print"><Icon name="eye" size={16} /><div className="grow">{t("Preview: this is what your client sees.")}</div></div>}
        {data.home && <a className="hub-back no-print" href={data.home}><Icon name="chevronLeft" size={16} />{t("Your account")}</a>}

        <section className={styles.intro}>
          <div className={styles.title}>
            <span className={styles.eyebrow}>{t("{kind} · No. {number}", { kind: words.kind, number: q.number })}</span>
            <h1>{words.heading}</h1>
          </div>
          {(clientName || place || dates.sent || dates.goodUntil || (q.portal_fields?.length ?? 0) > 0) && (
            <div className={styles.meta}>
              {(clientName || place) && (
                <div>
                  <span className={styles.metaLabel}>{t("Prepared for")}</span>
                  {clientName && <strong>{clientName}</strong>}
                  {place && <span>{place}</span>}
                </div>
              )}
              {(dates.sent || dates.goodUntil) && (
                <div>
                  <span className={styles.metaLabel}>{dates.sent ? t("Sent") : t("Good until")}</span>
                  <strong>{dates.sent ?? dates.goodUntil}</strong>
                  {dates.sent && dates.goodUntil && <span>{dates.expired ? t("Was good until {date}", { date: dates.goodUntil }) : t("Good until {date}", { date: dates.goodUntil })}</span>}
                </div>
              )}
              {q.portal_fields?.map((f) => (
                <div key={f.label}>
                  <span className={styles.metaLabel}>{f.label}</span>
                  <strong>{f.text}</strong>
                </div>
              ))}
            </div>
          )}
        </section>

        <div className={styles.layout}>
          <div className={styles.details}>
            {options.length > 0 && (
              <section className={cx(styles.card, styles.choices)} aria-labelledby="range-options">
                <h2 id="range-options">{t("Your options")}</h2>
                <p className={styles.sub}>
                  {accepted
                    ? leanedOn
                      ? t("You told us you're leaning toward {option}. You can still change your mind when we come out.", { option: translateLine(t.locale, leanedOn.name) })
                      : t("You'll choose one when we come out.")
                    : t("Each has its own range. Tap the one you're leaning toward, if you like: you can still change your mind when we come out.")}
                </p>
                <div className={styles.optionGrid}>
                  {options.map((o) => (
                    <OptionCard
                      key={o.id}
                      option={o}
                      price={o.range ? { text: `${formatMoney(o.range.low)} – ${formatMoney(o.range.high)}` } : { text: t("Ask us about this one"), ask: true }}
                      picked={marked === o.id}
                      onPick={accepted ? undefined : () => setLeaning((l) => (l === o.id ? null : o.id))}
                      words={[t("I'm leaning toward this one"), t("Leaning toward this one")]}
                    />
                  ))}
                </div>
              </section>
            )}
            {roof && <RoofMeasured token={token} roof={roof} included={range.included} tearOffLayers={range.tear_off_layers} timeZone={tz} today={today} />}
            {(range.included.length > 0 || range.maybe.length > 0) && (
              <div className={styles.lists}>
                {range.included.length > 0 && (
                  <section className={cx(styles.card, styles.included)}>
                    <h2>{shown ? t("What's included with {option}", { option: translateLine(t.locale, shown.name) }) : t("What's included")}</h2>
                    <ul className={styles.checks}>
                      {range.included.map((item) => (
                        <li key={item}><span className={styles.tick}><Icon name="check" size={14} bold /></span><span>{item}</span></li>
                      ))}
                    </ul>
                    {notIn && <p className={styles.sub}>{notIn}</p>}
                  </section>
                )}
                {range.maybe.length > 0 && (
                  <section className={cx(styles.card, styles.maybe)}>
                    <h2>{words.maybe}</h2>
                    <p className={styles.sub}>{t("Only if we find it, and only with your OK.")}</p>
                    <ul className={styles.rows}>
                      {range.maybe.map((m) => <li key={m.name}><span>{clientMaybeName(m.name)}</span><strong>{maybePrice(m)}</strong></li>)}
                    </ul>
                  </section>
                )}
              </div>
            )}
          </div>

          <div className={styles.side}>
            <section className={styles.priceCard} aria-label={t("Price")}>
              <div className={cx(styles.card, styles.priceTop)}>
                <div className={styles.bar} />
                <div className={styles.priceBody}>
                  <div className={styles.priceHead}>
                    <span className={styles.eyebrow}>{t("Estimated price")}</span>
                    <p className={styles.amount}>
                      {formatMoney(range.low)} <span className={styles.dash} aria-hidden="true">–</span><span className="sr-only">{t("to", { context: "range" })}</span> {formatMoney(range.high)}
                    </p>
                    {roofType && <span className={styles.package}>{roofType}</span>}
                  </div>
                  <p className={styles.why}>{words.why}</p>
                </div>
              </div>

              <div className={cx(styles.card, styles.next, !accepted && "no-print")} data-done={accepted || undefined}>
                {accepted ? (
                  <div ref={thanks} tabIndex={-1} className={styles.thanks}>
                    <span className={styles.thanksMark}><Icon name="check" size={20} bold /></span>
                    <strong>{first ? t("Thanks, {first}. We'll call you soon.", { first }) : t("Thanks. We'll call you soon.")}</strong>
                    <p>{words.thanks}</p>
                    {!data.preview && <button type="button" className={cx(styles.noteBtn, "no-print")} onClick={onAsk}>{t("Send {company} a note", { company: company.name })}</button>}
                  </div>
                ) : (
                  <>
                    <h2 className={styles.nextTitle}>{t("Ready for the next step?")}</h2>
                    <p className={styles.nextText}>{words.next}</p>
                    {dates.expired && dates.goodUntil && (
                      <div className="callout callout-warning"><Icon name="clock" size={16} /><div className="grow">{t("This range was good until {date}. You can still say yes, and we'll confirm the price.", { date: dates.goodUntil })}</div></div>
                    )}
                    {leanedOn && <p className={styles.leaning}><T text="Leaning toward <strong>{choice}</strong>" strong={(part) => <strong>{part}</strong>} choice={clientChoiceLabel(leanedOn)} /></p>}
                    <Button variant="primary" size="lg" block className={styles.yes} loading={accept.isPending} onClick={yes}>{t("Yes, send someone out")}</Button>
                    <Button size="lg" block className={styles.ask} onClick={ask}>{t("I have a question")}</Button>
                    {previewNote && <div className="callout callout-info" role="status"><Icon name="eye" size={16} /><div className="grow">{t("This is a preview, so nothing was sent. Your client's own link sends it.")}</div></div>}
                    <FormError error={accept.error} />
                    <span className={styles.fine}>{t("Saying yes doesn't commit you to anything.")}</span>
                  </>
                )}
              </div>
            </section>

            {(badges.length > 0 || phone || email) && (
              <div className={styles.trust}>
                {badges.length > 0 && (
                  <ul className={styles.badges}>
                    {badges.map((b) => (
                      <li key={b.kind} className={styles.badge}>
                        <BadgeIcon kind={b.kind} />
                        <span className={styles.badgeText}><strong>{b.title}</strong> <span className={styles.badgeDetail}>{b.detail}</span></span>
                      </li>
                    ))}
                  </ul>
                )}
                {(phone || email) && (
                  <div className={styles.contact}>
                    <p>
                      <strong>{t("Questions?")}</strong>{" "}
                      {phone && email ? (
                        <T text="Call <phone>{number}</phone> or email <email>{address}</email>." phone={(s) => <a href={phoneHref(phone)}>{s}</a>} number={phone} email={(s) => <a href={`mailto:${email}`}>{s}</a>} address={email} />
                      ) : phone ? (
                        <T text="Call <phone>{number}</phone>." phone={(s) => <a href={phoneHref(phone)}>{s}</a>} number={phone} />
                      ) : (
                        <T text="Email <email>{address}</email>." email={(s) => <a href={`mailto:${email}`}>{s}</a>} address={email} />
                      )}
                    </p>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </main>

      <footer className={styles.footer}>
        <div className={styles.footerInner}>
          <div className={styles.footerWho}>
            <strong>{company.name}</strong>
            {(address || website) && (
              <span>
                {address}
                {address && website ? " · " : ""}
                {website && <a href={websiteHref(website)} target="_blank" rel="noreferrer">{websiteLabel(website)}</a>}
              </span>
            )}
            {credits && <span>{credits}</span>}
            {company.privacy_url && <span><PrivacyLink url={company.privacy_url} /></span>}
          </div>
          <span className={styles.private}>{clientName ? t("A private link for {client}. Powered by Crewtavo.", { client: clientName }) : t("A private link. Powered by Crewtavo.")}</span>
        </div>
      </footer>
      {children}
    </div>
  );
}

/** "Your roof, measured": the picture from the drawing, the roof's size, area and pitch as tiles, and when it was measured. */
function RoofMeasured({ token, roof, included, tearOffLayers, timeZone, today }: { token: string; roof: MeasuredRoof; included: string[]; tearOffLayers?: number | null; timeZone: string; today: string }) {
  const [broken, setBroken] = useState<string[]>([]);
  const pictures = roof.drawings.filter((d) => d.has_picture && !broken.includes(d.id));
  // The imagery's credit, which the photo's provider asks for wherever it's shown.
  const credits = [...new Set(roof.drawings.map((d) => (d.imagery ? clientImageryCredit(d.imagery) : null)).filter((c): c is string => Boolean(c)))];
  return (
    <section className={cx(styles.card, styles.roof)}>
      {pictures.length > 0 && (
        <div className={styles.roofPictures}>
          {pictures.map((d) => (
            <img key={d.id} src={`/api/hub/${token}/drawings/${d.id}.jpg`} alt={t("Your roof from above, with the measured parts outlined")} onError={() => setBroken((b) => [...b, d.id])} />
          ))}
        </div>
      )}
      <div className={styles.roofBody}>
        <h2>{t("Your roof, measured")}</h2>
        <dl className={styles.stats}>
          {roofTiles(roof, included, tearOffLayers).map((t) => <div key={t.label} className={styles.stat}><dt>{t.label}</dt><dd>{t.value}</dd></div>)}
        </dl>
        <p className={styles.roofNote}>{measuredLine(roof, timeZone, today)}</p>
        {credits.length > 0 && <p className={styles.credit}>{credits.join(" · ")}</p>}
      </div>
    </section>
  );
}

/** A warranty's shield. */
function Shield() {
  return <Icon name="shieldCheck" size={14} />;
}

/** A certificate (licensed) or a shield with a check (insured). */
function BadgeIcon({ kind, size = 22 }: { kind: TrustBadge["kind"]; size?: number }) {
  return <Icon name={kind === "license" ? "certificate" : "shieldCheck"} size={size} />;
}

/**
 * Work charged by the visit, signed: "Pay automatically after each visit", which goes to the
 * client's autopay page to save a card. When the business needs a card on file, a step left to do.
 */
function AutopayOffer({ home, required }: { home: string; required: boolean }) {
  return (
    <section className="hub-card hub-todo no-print" aria-label={t("Autopay")}>
      <strong className="hub-title">{required ? t("Finish setting up: add your card") : t("Pay automatically after each visit")}</strong>
      <span className="hub-sub">{required ? t(CARD_REQUIRED) : t("Save a card once, and you won't have to pay each invoice.")}</span>
      <a className="hub-btn hub-btn-sm" href={`${home}?view=autopay`}>{required ? t("Add your card") : t("Set up autopay")}</a>
    </section>
  );
}

/**
 * A signed (or approved) quote: the signed estimate itself, on the business's template, to keep or
 * print, with the contract as it was signed (its sections, their initials and the option chosen).
 */
function SignedQuote({ token, data, printing, onPrint }: { token: string; data: QuoteView; printing: boolean; onPrint: () => void }) {
  const q = data.quote;
  const tz = hubZone(data.company);
  const contract = hubContract(data, q.option_id ?? null, q.total ?? 0);
  // An older server sends no contract: the signed copy prints the one kept with its approval.
  const doc = { template: contractTemplate(hubTemplate(data), contract), company: hubLetterhead(data.company), data: quoteDocument(data, contract ? { contract } : {}) };
  const when = q.approval?.signed_at ?? q.approved_at;
  const signed = Boolean(q.approval?.signature) && q.approval?.method !== "manual";
  // The deposit asked for as they approved, still to pay (its invoice's own page pays it).
  const owed = (data.deposit?.balance_due ?? 0) > 0;
  return (
    <div className="hub-column">
      <Done
        title={signed ? (when ? t("Signed on {date}", { date: formatDate(dateIn(when, tz)) }) : t("Signed")) : when ? t("Approved on {date}", { date: formatDate(dateIn(when, tz)) }) : t("Approved")}
        action={
          <>
            {owed && <a className="hub-btn" href={data.deposit!.link}>{t("Pay the {amount} deposit", { amount: formatMoneyCents(data.deposit!.balance_due) })}</a>}
            {/* Owed, with nothing to pay it with here: its invoice to look at, and the words below say what happens next. */}
            {data.deposit_due && <a className="hub-btn hub-btn-ghost" href={data.deposit_due.link}>{t("View the deposit invoice")}</a>}
            <button type="button" className="hub-btn hub-btn-ghost" onClick={onPrint}><Icon name="printer" size={18} />{t("Print or save PDF")}</button>
          </>
        }
      >
        {signedThanks(data)}
      </Done>
      {data.autopay_offer && data.home && <AutopayOffer home={data.home} required={data.card_required === true} />}
      <section className="hub-document" aria-label={signed ? t("Signed estimate #{number}", { number: q.number }) : t("Estimate #{number}", { number: q.number })}>
        <DocumentSheet {...doc} headingLevel={3} />
      </section>
      {contract && <TermsToRead contract={contract} />}
      {(q.portal_fields?.length ?? 0) > 0 && <section className="hub-card hub-pad"><HubFieldList fields={q.portal_fields} /></section>}
      <HubDrawings token={token} drawings={data.drawings} />
      <HubReviews reviews={data.reviews} />
      {printing && <PrintableDocument {...doc} />}
    </div>
  );
}

const STEP_LABELS: Record<HubStep, string> = { choose: msg("Choose"), review: msg("Review"), sign: msg("Sign") };

/**
 * A quote waiting for the client's answer, in steps: choose one of the options it offers (with its
 * add-ons), review the agreement on the business's paper (initialing the sections that ask), then
 * sign. Without options it starts at the agreement, and with no contract at all it's only signing.
 * They can ask for changes instead at any step. What they sign for (the option, the add-ons, the
 * total and the contract's fingerprint) goes with the signature, so a quote that changed meanwhile
 * isn't signed by mistake: it's loaded again, and they look it over again from the first step, with
 * the box they ticked unticked and their initials off any section whose words changed.
 */
function OpenQuote({ token, data, onChanged, printing }: { token: string; data: QuoteView; onChanged: () => void; printing: boolean }) {
  const q = data.quote;
  const tz = hubZone(data.company);
  // Valid through the end of that day where the company is, not in UTC.
  const expired = Boolean(q.valid_until && q.valid_until < todayIn(tz));
  const waiting = ["sent", "changes_requested"].includes(q.status);
  const open = waiting && !data.preview;
  const options = q.options ?? [];
  const [picked, setPicked] = useState<string | null>(() => firstOption(data));
  const [chosen, setChosen] = useState<string[]>(() => keepPicks(q.lines, q.lines.filter((l) => l.optional && l.selected).map((l) => l.id!), firstOption(data)));
  const [step, setStep] = useState<HubStep | null>(null);
  const [initials, setInitials] = useState<string | null>(null);
  // The sections they've added their initials to, with the words those had then.
  const [initialed, setInitialed] = useState<InitialedSections>(() => new Map());
  const [name, setName] = useState("");
  const [signature, setSignature] = useState<string | null>(null);
  // What they ticked "I approve" for (agreeKey below): another option, total or terms unticks it.
  const [agreed, setAgreed] = useState<string | null>(null);
  // The total and the terms they went on to sign with, as they reviewed them.
  const [reviewed, setReviewed] = useState<SignedFor | null>(null);
  // Why they're looking it over again: their approval was turned down because the quote had changed.
  const [notice, setNotice] = useState<string | null>(null);
  const [changes, setChanges] = useState("");
  const [mode, setMode] = useState<"approve" | "changes">("approve");
  const heading = useRef<HTMLHeadingElement>(null);
  const [stampedAt] = useState(() => new Date().toISOString());

  const optionId = pickedOption(data, picked);
  const option = options.find((o) => o.id === optionId) ?? null;
  const offers = options.length > 0;
  // The database's own math (to the cent), so the total the client approves is the one saved. A
  // percent code follows the options the client picks, as it does on the saved quote.
  const totals = useMemo(() => hubTotals(data, optionId, chosen), [data, optionId, chosen]);
  const contract = useMemo(() => hubContract(data, optionId, totals.total), [data, optionId, totals.total]);
  const steps = hubSteps(options.length, contract);
  const signedFor: SignedFor = { total: totals.total, hash: contract?.hash ?? null };
  // The quote was loaded again while they were signing, and it changed: back to the first step.
  const changed = steps.length > 1 ? reviewChange(reviewed, signedFor) : null;
  const current = changed ? steps[0]! : step && steps.includes(step) ? step : steps[0]!;
  const at = steps.indexOf(current);
  const message = notice ?? changed;
  const asking = contract?.sections.filter((s) => s.initials) ?? [];
  const initialedNow = useMemo(() => stillInitialed(contract, initialed), [contract, initialed]);
  const missing = awaitingInitials(contract, initialedNow);
  const stamped = useMemo(() => (contract ? withInitials(contract, initials ? { image: initials, date: stampedAt } : null, initialedNow) : null), [contract, initials, stampedAt, initialedNow]);
  const choice = offers ? hubChoice(data, optionId) : null;
  const badges = trustBadges(hubTemplate(data));
  const agreeKey = `${optionId ?? ""}|${totals.total}|${contract?.hash ?? ""}`;
  const agree = agreed === agreeKey;
  const approvalTotal = q.recurrence_rule
    ? t("{total} per visit, {schedule}", { total: formatMoneyCents(totals.total), schedule: describeSchedule(q.recurrence_rule, q.active_months) })
    : formatMoneyCents(totals.total);
  const approvalAmount = choice ? t("{total} ({choice})", { total: approvalTotal, choice: clientChoiceLabel(choice) }) : approvalTotal;
  const approvalWords = q.change_order_for
    ? steps.includes("review")
      ? t("I approve this change order for {total}, agree to the terms I reviewed, and authorize {company} to do this added work.", { total: approvalAmount, company: data.company.name })
      : t("I approve this change order for {total} and authorize {company} to do this added work.", { total: approvalAmount, company: data.company.name })
    : steps.includes("review")
      ? t("I approve this quote for {total}, agree to the terms I reviewed, and authorize {company} to do the work.", { total: approvalAmount, company: data.company.name })
      : t("I approve this quote for {total} and authorize {company} to do the work.", { total: approvalAmount, company: data.company.name });
  // Everything signing needs: the box ticked, their name, their signature and every initial asked for.
  const ready = agree && name.trim().length >= 2 && Boolean(signature) && missing.length === 0;
  const signing = current !== "choose";
  const doc = useMemo(
    () => ({
      template: contractTemplate(hubTemplate(data), stamped),
      company: hubLetterhead(data.company),
      // While choosing, the options side by side; from the agreement on, the copy being signed.
      data: quoteDocument(data, { optionId, picked: chosen, signing, contract: stamped }),
    }),
    [data, stamped, optionId, chosen, signing],
  );
  // Until an option with a price is picked there's no copy to sign, so the page prints as it is (the options side by side).
  const printable = !offers || Boolean(optionId);

  // Paid as they approve, when the business takes payments online: Stripe's page opens after.
  const depositDue = data.deposit_online ? depositToBook(q.deposit_amount, totals.total, q.deposit_percent) : 0;
  // Approve goes on to the deposit whenever one's due (Approve and set up autopay goes to the card instead).
  const approveLabel = depositDue > 0 ? t("Approve and pay deposit") : q.change_order_for ? t("Approve change order") : t("Approve quote");
  const depositNote = depositDue > 0 && <p className="hub-fine">{t("The {amount} deposit is paid next, by card or bank, on Stripe's secure page.", { amount: formatMoneyCents(depositDue) })}</p>;
  // `withAutopay`: "Approve and set up autopay" was pressed, so it goes on to saving a card.
  const approve = useMutation({
    meta: { inline: true },
    mutationFn: (_withAutopay: boolean) =>
      hubFetch<{ status: string; deposit?: { url: string | null; link: string } }>(`${token}/approve`, {
        name: name.trim(),
        selected_line_ids: chosen,
        signature: signature ?? undefined,
        ...(offers && optionId ? { option_id: optionId } : {}),
        expected_total: totals.total,
        ...(contract?.hash ? { sections_hash: contract.hash } : {}),
        ...(initials && asking.length ? { initials } : {}),
      }),
    // Approved either way: a deposit whose page couldn't open is paid from the signed quote.
    onSuccess: (result, withAutopay) => {
      if (withAutopay && data.home) window.location.assign(`${data.home}?view=autopay`);
      else if (result.deposit?.url) window.location.assign(result.deposit.url);
      else onChanged();
    },
    // The quote changed since the page loaded (the price, the options or the terms), or it's been
    // answered: load it as it is now, and look it over again from the first step, which says why.
    onError: (error) => {
      if (!(error instanceof ApiError && error.status === 409)) return;
      setNotice(error.message);
      setStep(null);
      setReviewed(null);
      setAgreed(null);
      onChanged();
      requestAnimationFrame(() => heading.current?.focus());
    },
  });
  const requestChanges = useMutation({ meta: { inline: true }, mutationFn: () => hubFetch(`${token}/request-changes`, { message: changes.trim() }), onSuccess: onChanged });

  /** On to another step, read from its top. What they go on to sign is what they've reviewed. */
  const goTo = (next: HubStep) => {
    setStep(next);
    setReviewed(next === "sign" ? signedFor : null);
    setNotice(null);
    approve.reset();
    requestAnimationFrame(() => heading.current?.focus());
  };
  // Another option fills in other words ({Option}, {Total}, {Warranty}): initials on those come off (stillInitialed).
  const pick = (id: string) => {
    setPicked(id);
    setChosen((c) => keepPicks(q.lines, c, id));
  };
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

  const nextStep = steps[at + 1];
  const nextLabel = nextStep === "review" ? t("Review the agreement") : t("Continue to sign");
  const shownLines = offers ? optionLinesOf(q.lines, optionId) : q.lines;
  // What still has to be done before going on, as the line under the buttons says it.
  const group = unpickedGroup(shownLines, chosen);
  const hold =
    current === "choose"
      ? !option || option.total === null
        ? t("Pick one of the options to go on.")
        : group && t("Pick one of the choices for {group} to go on.", { group })
      : current === "review"
        ? group && !offers
          ? t("Pick one of the choices for {group} to go on.", { group })
          : open && missing.length
            ? initials
              ? t.plural(missing.length, { one: "Add your initials to the last section that asks to go on.", other: "Add your initials to the {count} sections that ask to go on." })
              : t("Draw your initials above, then add them to each section that asks.")
            : null
        : null;
  // What's signed is what was reviewed: once signing, the add-ons and the promo code are changed from the steps before.
  const editable = open && (current !== "sign" || steps.length === 1);
  const lineCard = <LinesCard data={data} lines={shownLines} chosen={chosen} onChoose={setChosen} editable={editable} title={offers && option ? t("What's in {option}", { option: translateLine(t.locale, option.name) }) : t("What's included")} />;
  const closed = !waiting && !data.preview;
  // Going through the steps (not asking for changes, and not answered already).
  const flow = !requestChanges.isSuccess && !closed && mode === "approve";

  // What it comes to, beside the steps on a computer and after them on a phone: the choice, the
  // totals with the promo code, and (going through the steps) the button on to the next one, which
  // a phone keeps in a bar at the bottom of the screen.
  const summary = (
    <div className="hub-card hub-summary">
      {choice && option && (
        <div className="hub-summary-choice">
          <span className="hub-kick">{t("Your choice")}</span>
          <div className="hub-summary-pick">
            <span className="hub-choice-thumb"><OptionPicture option={option} /></span>
            <span className="hub-summary-name">
              <strong>{translateLine(t.locale, option.name)}</strong>
              {(option.tier || option.warranty.trim()) && <span>{[option.tier ? clientTierWord(option.tier) : null, option.warranty.trim()].filter(Boolean).join(" · ")}</span>}
            </span>
            {open && current !== "choose" && <button type="button" className="hub-link" onClick={() => goTo("choose")}>{t("Change")}<span className="sr-only"> {t("the option")}</span></button>}
          </div>
        </div>
      )}
      <QuoteTotals token={token} data={data} lines={shownLines} optionId={offers ? optionId : null} chosen={chosen} editable={editable} totals={totals} expired={expired} onChanged={onChanged} />
    </div>
  );
  const barBase = option ? translateLine(t.locale, option.name) : t("Total");
  const barLabel = q.recurrence_rule
    ? totals.tax > 0
      ? t("{name} per visit · with tax", { name: barBase })
      : t("{name} per visit", { name: barBase })
    : totals.tax > 0
      ? t("{name} · with tax", { name: barBase })
      : barBase;
  const bar = (
    <div className="hub-bar no-print" data-pinned={nextStep ? "" : undefined}>
      {nextStep && (
        // The total again over the button, for the eye: the summary says it.
        <div className="hub-bar-total" aria-hidden="true">
          <span>{barLabel}</span>
          <strong>{formatMoneyCents(totals.total)}</strong>
        </div>
      )}
      {nextStep && (
        <Button variant="primary" size="lg" block disabled={Boolean(hold)} onClick={() => goTo(nextStep)}>
          {nextLabel}
        </Button>
      )}
      {nextStep && hold && <p className="hub-hold" role="status">{hold}</p>}
      {(at > 0 || open) && (
        <div className="hub-bar-links">
          {at > 0 && <button type="button" className="hub-link" onClick={() => goTo(steps[at - 1]!)}><Icon name="chevronLeft" size={16} />{t("Back")}</button>}
          {open && <button type="button" className="hub-link" onClick={() => setMode("changes")}>{t("Request changes")}</button>}
        </div>
      )}
    </div>
  );

  return (
    <>
      <div className="hub-layout" data-single={requestChanges.isSuccess || undefined}>
        <div className="hub-main">
          <section className="hub-card hub-intro">
            <span className="hub-kick">{quoteKickText({ number: q.number, client: q.client?.display_name, validUntil: q.valid_until ? formatDate(q.valid_until) : null })}</span>
            <h1>{clientProjectTitle(q.title)}</h1>
            {q.property && <span className="hub-intro-place">{q.property.line1}{q.property.city ? `, ${q.property.city}` : ""}</span>}
            {q.message && <p className="hub-intro-note pre-wrap">{q.message}</p>}
            <HubFieldList fields={q.portal_fields} />
          </section>

          <HubDrawings token={token} drawings={data.drawings} />

          {/* Without options, what's on it and its add-ons, always in view: under the steps while going through them. */}
          {!offers && !flow && lineCard}

          {requestChanges.isSuccess ? (
            <Done title={t("Request sent")}>{t("{company} will review your notes and follow up with an updated quote.", { company: data.company.name })}</Done>
          ) : closed ? (
            <>
              {offers && <OptionsCompared options={options} optionId={q.option_id ?? null} />}
              {offers && lineCard}
              <p className="hub-card hub-pad hub-note">{t("This quote is no longer open. Contact {company} if you have questions.", { company: data.company.name })}</p>
            </>
          ) : mode === "changes" ? (
            <section className="hub-card hub-pad hub-changes no-print" aria-labelledby="hub-changes">
              <h2 id="hub-changes" className="hub-step-title">{t("Request changes")}</h2>
              <form className="hub-form" onSubmit={(e: FormEvent) => { e.preventDefault(); requestChanges.mutate(); }}>
                <Field label={t("What would you like changed?")} requiredMessage={t("Tell us what you'd like changed, and we'll update the quote.")}><textarea className="textarea" value={changes} onChange={(e) => setChanges(e.target.value)} required minLength={3} maxLength={2000} placeholder={t("Could you add the side walkway? Can we start after the 15th?")} /></Field>
                <FormError error={requestChanges.error} />
                <div className="hub-form-actions">
                  <Button type="submit" variant="primary" size="lg" icon="send" loading={requestChanges.isPending}>{t("Send request")}</Button>
                  <Button size="lg" variant="ghost" onClick={() => setMode("approve")}>{t("Back to the quote")}</Button>
                </div>
              </form>
            </section>
          ) : (
            <>
              {expired && <div className="callout callout-warning"><Icon name="clock" size={16} /><div className="grow">{t("This quote's valid-until date has passed. You can still approve it, and {company} will confirm the price.", { company: data.company.name })}</div></div>}
              {q.status === "changes_requested" && <div className="callout"><Icon name="messages" size={16} /><div className="grow">{t("You've asked for changes. {company} may send an updated quote, or you can approve this one as it is.", { company: data.company.name })}</div></div>}

              {steps.length > 1 && (
                <ol className="hub-steps no-print" aria-label={t("Steps")}>
                  {steps.map((s, i) => (
                    <li key={s} aria-current={s === current ? "step" : undefined} data-done={i < at || undefined}>
                      {i < at ? (
                        <button type="button" onClick={() => goTo(s)}>
                          <span className="hub-step-n"><Icon name="check" size={13} bold /></span>
                          {t(STEP_LABELS[s])}
                          <span className="sr-only"> {t("(done, go back)")}</span>
                        </button>
                      ) : (
                        <span>
                          <span className="hub-step-n">{i + 1}</span>
                          {t(STEP_LABELS[s])}
                        </span>
                      )}
                    </li>
                  ))}
                </ol>
              )}

              {message && current !== "sign" && (
                <div className="callout callout-warning no-print" role="alert">
                  <Icon name="alert" size={16} />
                  <div className="grow">{message}</div>
                </div>
              )}

              {!offers && lineCard}

              {current === "choose" && (
                <>
                  <section className="hub-step" aria-labelledby="hub-choose">
                    <div className="hub-step-head">
                      <h2 id="hub-choose" ref={heading} tabIndex={-1} className="hub-step-title">{t("Choose your option")}</h2>
                      <p>{t.plural(options.length, { one: "{count} option to compare. Pick one to see what's in it.", other: "{count} options to compare. Pick one to see what's in it." })}</p>
                    </div>
                    <div className={styles.optionGrid}>
                      {options.map((o) => (
                        <OptionCard
                          key={o.id}
                          option={o}
                          price={o.total !== null ? { text: formatMoneyCents(o.total) } : { text: t("Ask us about this one"), ask: true }}
                          picked={o.id === optionId}
                          onPick={() => pick(o.id)}
                          disabled={o.total === null}
                          words={[t("Choose this one"), t("Your choice")]}
                        />
                      ))}
                    </div>
                  </section>
                  {option && lineCard}
                </>
              )}

              {/* On a phone, the choice above the steps after choosing (a computer has it in the summary). */}
              {current !== "choose" && choice && option && (
                <div className="hub-card hub-choice-strip">
                  <span className="hub-choice-thumb"><OptionPicture option={option} /></span>
                  <span className="hub-choice-text">
                    <span>{t("Your choice")}</span>
                    <strong>{choiceTotalText(clientChoiceLabel(choice), formatMoneyCents(totals.total), Boolean(q.recurrence_rule))}</strong>
                  </span>
                  {open && <button type="button" className="hub-link" onClick={() => goTo("choose")}>{t("Change")}<span className="sr-only"> {t("the option")}</span></button>}
                </div>
              )}

              {current === "review" && (
                <>
                  <section className="hub-step-head" aria-labelledby="hub-review">
                    <h2 id="hub-review" ref={heading} tabIndex={-1} className="hub-step-title">{t("Review the agreement")}</h2>
                    <p>
                      {contract?.sections.length ? t("This is what you'll sign: the estimate and its terms, as it prints.") : t("This is what you'll sign: the estimate, as it prints.")}
                      {asking.length ? ` ${t("Add your initials where it asks, below.")}` : ""}
                    </p>
                  </section>
                  <section className="hub-document" aria-label={t("The agreement")}>
                    {/* Its headings go under the step's. */}
                    <DocumentSheet {...doc} headingLevel={3} />
                  </section>
                  {contract && <TermsToRead contract={contract} />}
                  {asking.length > 0 && <InitialsCard sections={asking} initials={initials} onInitials={drawInitials} initialed={initialedNow} onInitial={initial} />}
                </>
              )}

              {current === "sign" && (
                <section className="hub-card hub-sign no-print" aria-labelledby="hub-sign">
                  <h2 id="hub-sign" ref={heading} tabIndex={-1} className="hub-step-title">{steps.length > 1 ? t("Sign") : t("Approve")}</h2>
                  {data.preview ? (
                    <div className="callout callout-info"><Icon name="eye" size={16} /><div className="grow">{t("Preview: your client signs here.")}</div></div>
                  ) : (
                    <form
                      className="hub-form"
                      onSubmit={(e: FormEvent) => {
                        e.preventDefault();
                        // Which button sent it: Enter in a field is the first, Approve.
                        approve.mutate((e.nativeEvent as SubmitEvent).submitter?.dataset.autopay === "1");
                      }}
                    >
                      <Field label={t("Your full name")} requiredMessage={t("Enter your full name, as you'd sign it.")}><input className="input" value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={120} autoComplete="name" /></Field>
                      <div className="field hub-signature">
                        <span>{t("Your signature")}</span>
                        <SignaturePad value={signature} onChange={setSignature} label={t("Sign with your finger or mouse")} />
                      </div>
                      <label className="checkbox">
                        <input type="checkbox" checked={agree} onChange={(e) => setAgreed(e.target.checked ? agreeKey : null)} />
                        <span>{approvalWords}</span>
                      </label>
                      <FormError error={approve.error} />
                      {approve.error instanceof ApiError && approve.error.status === 400 && steps[0] !== "sign" && (
                        <Button icon="refresh" style={{ justifySelf: "start" }} onClick={() => goTo(steps[0]!)}>{t("Look it over again")}</Button>
                      )}
                      {data.card_required ? (
                        // The business needs a card on file: approving always goes on to adding one.
                        <>
                          <div className="callout callout-info"><Icon name="card" size={16} /><div className="grow">{t("A card on file is required for service. After you sign, you'll add yours on Stripe's secure page.")}</div></div>
                          <Button type="submit" variant="primary" size="lg" block icon="card" data-autopay="1" loading={approve.isPending} disabled={!ready || approve.isPending}>{t("Approve and add your card")}</Button>
                        </>
                      ) : data.autopay_offer ? (
                        // Work charged by the visit: approving can go straight on to saving a card for it.
                        <>
                          <div className="hub-form-actions">
                            <Button type="submit" variant="primary" size="lg" icon={depositDue > 0 ? "card" : "check"} loading={approve.isPending && !approve.variables} disabled={!ready || approve.isPending}>{approveLabel}</Button>
                            <Button type="submit" data-autopay="1" size="lg" icon="card" loading={approve.isPending && approve.variables === true} disabled={!ready || approve.isPending}>{t("Approve and set up autopay")}</Button>
                          </div>
                          {depositNote}
                        </>
                      ) : (
                        <>
                          <Button type="submit" variant="primary" size="lg" block icon={depositDue > 0 ? "card" : "check"} loading={approve.isPending} disabled={!ready}>{approveLabel}</Button>
                          {depositNote}
                        </>
                      )}
                    </form>
                  )}
                </section>
              )}
            </>
          )}

          <HubReviews reviews={data.reviews} />
        </div>

        {!requestChanges.isSuccess && (
          <aside className="hub-aside" aria-label={t("Summary")}>
            {summary}
            {flow && bar}
            {/* Licensed, Fully insured: under the button (Client-Desktop), when the document style shows them. */}
            {badges.length > 0 && (
              <ul className="hub-trust no-print">
                {badges.map((b) => <li key={b.kind}><BadgeIcon kind={b.kind} size={15} />{b.title}</li>)}
              </ul>
            )}
          </aside>
        )}
      </div>

      {/* What prints: the estimate on the business's template, with the option and add-ons the client has picked. */}
      {printing && printable && <PrintableDocument {...doc} />}
    </>
  );
}

/** The options a closed quote offered, side by side, the one it showed marked. */
function OptionsCompared({ options, optionId }: { options: HubOption[]; optionId: string | null }) {
  return (
    <section className="hub-step" aria-label={t("The options")}>
      <div className={styles.optionGrid}>
        {options.map((o) => (
          <OptionCard key={o.id} option={o} price={o.total !== null ? { text: formatMoneyCents(o.total) } : { text: t("Ask us about this one"), ask: true }} picked={o.id === optionId} words={["", ""]} />
        ))}
      </div>
    </section>
  );
}

/**
 * What's on the quote (the shared lines and the picked option's), with the add-ons to tick (a group
 * is one choice). They change only while `editable`. What it all comes to is QuoteTotals.
 */
function LinesCard({ data, lines, chosen, onChoose, editable, title }: {
  data: QuoteView;
  lines: HubLine[];
  chosen: string[];
  onChoose: (ids: string[]) => void;
  editable: boolean;
  title: string;
}) {
  const q = data.quote;
  const titleId = useId();
  const included = (l: HubLine) => !l.optional || chosen.includes(l.id!);
  const groupOf = (l: HubLine) => (l.optional && l.option_group ? l.option_group : null);
  const tiers = groupTiers(data);
  // Picking one choice in a group drops the others in it.
  const choose = (l: HubLine, on: boolean) => {
    const group = groupOf(l);
    if (group) onChoose([...chosen.filter((id) => groupOf(q.lines.find((x) => x.id === id) ?? l) !== group), l.id!]);
    else onChoose(on ? [...chosen, l.id!] : chosen.filter((x) => x !== l.id));
  };
  // A price set on site below the estimate is two lines, shown as one.
  const listed = listedLines(lines);
  const firstOf = (l: HubLine, i: number) => groupOf(l) !== null && !listed.slice(0, i).some((x) => groupOf(x) === groupOf(l));
  // Nothing on it (a change order before its lines are in): no empty card.
  if (!listed.length) return null;
  return (
    <section className="hub-card hub-lines" aria-labelledby={titleId}>
      <h2 id={titleId} className="hub-card-title">{title}</h2>
      {listed.map((l, i) => (
        <Fragment key={l.id}>
          {firstOf(l, i) && <div className="hub-line-group"><strong>{l.option_group}</strong><span>{editable ? t("Pick one") : t("One of these")}</span></div>}
          <div className="hub-line" data-off={included(l) ? undefined : ""}>
            {l.optional && (
              <input type={groupOf(l) ? "radio" : "checkbox"} name={groupOf(l) ? `choice-${groupOf(l)}` : undefined} aria-label={groupOf(l) ? t("Choose {name}", { name: translateLine(t.locale, l.name) }) : t("Add {name}", { name: translateLine(t.locale, l.name) })} checked={chosen.includes(l.id!)} disabled={!editable} onChange={(e) => choose(l, e.target.checked)} />
            )}
            <div className="hub-line-text">
              <strong>{translateLine(t.locale, l.name)}</strong>
              {l.optional && <span className="tag">{groupOf(l) ? tiers.get(l.id!) ?? t("Choice") : t("Optional")}</span>}
              {l.description && <span className="hub-line-desc pre-wrap">{translateLine(t.locale, l.description)}</span>}
              <span className="hub-line-qty">
                {lineQuantity(l.quantity, l.unit)} × {regularPrice(l) !== null && <><s aria-label={t("Regular price {price}", { price: formatMoneyCents(regularPrice(l)!) })}>{formatMoneyCents(regularPrice(l)!)}</s> </>}{formatMoneyCents(l.unit_price)}
              </span>
            </div>
            <span className="hub-line-total">{formatMoneyCents(lineTotal(l.quantity, l.unit_price))}</span>
          </div>
        </Fragment>
      ))}
    </section>
  );
}

/**
 * What a quote comes to: the subtotal, the promo code (changed only while `editable`), tax and the
 * total, how often for recurring work, the payment schedule or the deposit, and how long it's good.
 */
function QuoteTotals({ token, data, lines, optionId, chosen, editable, totals, expired, onChanged }: {
  token: string;
  data: QuoteView;
  lines: HubLine[];
  /** The option picked (null without options): a promo code's minimum order is checked against it and the add-ons ticked. */
  optionId: string | null;
  chosen: string[];
  editable: boolean;
  totals: { subtotal: number; discount: number; tax: number; total: number };
  expired: boolean;
  onChanged: () => void;
}) {
  const q = data.quote;
  const deposit = depositToBook(q.deposit_amount, totals.total, q.deposit_percent);
  // How it's paid, on what they're choosing; signed, as it was signed.
  const schedule = hubPaymentSchedule({ payment_schedule: q.payment_schedule, approval: q.approval, total: totals.total }, q.status === "approved" || q.status === "converted");
  // The add-ons ticked among these lines: what the code's minimum order is checked against, as it will be when they approve.
  const ticked = chosen.filter((id) => lines.some((l) => l.id === id));
  const short = promoShortfall(q.promo, lines, ticked);
  return (
    <div className="hub-totals">
      <div className="line"><span>{t("Subtotal")}</span><span>{formatMoneyCents(totals.subtotal)}</span></div>
      <HubDiscount
        token={token}
        promo={q.promo}
        discount={totals.discount}
        canChange={editable}
        // A price agreed at the visit has its discount in it already, so no code goes on top.
        canAdd={editable && !q.site_priced}
        showRule
        choice={{ ...(optionId ? { option_id: optionId } : {}), selected_line_ids: ticked }}
        onChanged={onChanged}
      />
      {short !== null && (
        <div className="callout callout-warning" role="status">
          <Icon name="alert" size={16} />
          <div className="grow">{t("{code} needs an order of at least {amount}. Remove the code, or change your choices.", { code: q.promo?.code, amount: formatMoneyCents(short) })}</div>
        </div>
      )}
      {totals.tax > 0 && <div className="line"><span>{clientTaxLine(hubLetterhead(data.company), { taxRate: q.tax_rate })}</span><span>{formatMoneyCents(totals.tax)}</span></div>}
      {q.client?.tax_exempt && totals.tax === 0 && <div className="line"><span>{q.client.tax_exempt_note ? t("Tax exempt · {note}", { note: q.client.tax_exempt_note }) : t("Tax exempt")}</span><span>{formatMoneyCents(0)}</span></div>}
      <div className="line grand"><span>{q.recurrence_rule ? t("Total per visit") : t("Total")}</span><span>{formatMoneyCents(totals.total)}</span></div>
      {q.recurrence_rule && <div className="line"><span>{t("How often")}</span><span>{scheduleText(q.recurrence_rule, q.active_months)}</span></div>}
      {schedule ? (
        <>
          <div className="line hub-totals-head"><strong>{t("Payment schedule")}</strong></div>
          {schedule.map((p, i) => <div key={i} className="line"><span>{p.name}: {p.due}</span><span>{formatMoneyCents(p.amount)}</span></div>)}
        </>
      ) : (
        deposit > 0 && <div className="line hub-deposit"><span>{t("Deposit to book")}</span><span>{formatMoneyCents(deposit)}</span></div>
      )}
      {q.valid_until && <div className="line"><span>{t("Valid until")}</span><span className={expired ? "text-danger" : undefined}>{formatDate(q.valid_until)}</span></div>}
    </div>
  );
}

/**
 * The homeowner's initials, drawn once on a small pad, then added to each section that asks for
 * them ("Add my initials"), which stamps them on that section of the agreement.
 */
function InitialsCard({ sections, initials, onInitials, initialed, onInitial }: {
  sections: DocumentSection[];
  initials: string | null;
  onInitials: (image: string | null) => void;
  initialed: ReadonlySet<string>;
  onInitial: (section: DocumentSection, on: boolean) => void;
}) {
  const id = useId();
  return (
    <section className="hub-card hub-pad hub-initials-card no-print" aria-labelledby={id}>
      <div className="hub-card-head">
        <h3 id={id} className="hub-card-title">{t("Your initials")}</h3>
        <p>
          {t.plural(sections.length, { one: "One section asks for your initials.", other: "{count} sections ask for your initials." })} {t("Draw them once, then add them to each.")}
        </p>
      </div>
      <SignaturePad value={initials} onChange={onInitials} label={t("Draw your initials")} height={90} maxWidth={240} />
      <div className="hub-initials">
        {sections.map((s) => {
          const title = s.title.trim() || t("This section");
          const on = Boolean(initials) && initialed.has(s.id);
          return (
            <div key={s.id} className="hub-initials-row" data-on={on || undefined}>
              <span className="hub-initials-text">
                <strong>{title}</strong>
                <span>{s.place === "signatures" ? t("Above the signatures") : t("On the terms pages")}</span>
              </span>
              {on ? (
                <>
                  <img className="hub-initials-mark" src={initials!} alt="" />
                  <Button size="sm" variant="ghost" onClick={() => onInitial(s, false)}>{t("Remove")}<span className="sr-only"> {t("my initials from {title}", { title })}</span></Button>
                </>
              ) : (
                <Button size="sm" icon="pen" disabled={!initials} onClick={() => onInitial(s, true)}>{t("Add my initials")}<span className="sr-only"> {t("to {title}", { title })}</span></Button>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

/**
 * A contract's terms again as text (the ones being reviewed, signed, or on an invoice): on a phone
 * the pages are too small to read, so the words are here at a size that is (features.css shows it on
 * narrow screens only), in the order they print.
 */
function TermsToRead({ contract }: { contract: QuoteContract }) {
  const id = useId();
  // As the pages above print them: starter terms still exactly as they came read in Spanish in a Spanish Hub.
  const terms = (t.locale === "es" && spanishStarterTerms(contract.terms)) || contract.terms.trim();
  const sections = [...contract.sections.filter((s) => s.place === "signatures"), ...contract.sections.filter((s) => s.place === "terms")];
  if (!terms && !sections.length) return null;
  return (
    <section className="hub-card hub-pad hub-terms-read no-print" aria-labelledby={id}>
      <div className="hub-card-head">
        <h3 id={id} className="hub-card-title">{t("Read the terms")}</h3>
        <p>{t("The words on the pages above, in a size that's easy to read.")}</p>
      </div>
      {terms && <p className="pre-wrap">{terms}</p>}
      {sections.map((s) => (
        <div key={s.id} className="hub-terms-section">
          <h4>
            {s.title.trim() || t("This section")}
            {s.initials && <span className="tag">{t("Asks for your initials")}</span>}
          </h4>
          <div className="prose" dangerouslySetInnerHTML={{ __html: sanitizeContractHtml(s.html) }} />
        </div>
      ))}
    </section>
  );
}

/**
 * The tip choices, shown only while the business has tips on: percents of what's tipped on (0 is
 * "No tip", on Pay), or "Other" with an amount.
 */
function TipChoices({ percents, base, choice, onChoice, custom, onCustom }: {
  percents: readonly number[];
  /** What a percent is of, for the amount under it. */
  base: number;
  choice: number | "custom" | null;
  onChoice: (choice: number | "custom") => void;
  custom: string;
  onCustom: (value: string) => void;
}) {
  return (
    <>
      <div className="hub-tips" role="group" aria-label={t("Tip", { context: "gratuity" })} data-count={percents.length}>
        {percents.map((pct) => (
          <button key={pct} type="button" className="hub-tip" aria-pressed={choice === pct} onClick={() => onChoice(pct)}>
            {pct ? `${pct}%` : t("No tip")}
            {pct > 0 && <small>{formatMoneyCents(hubTip({ tips: true, base, choice: pct, custom: "" }))}</small>}
          </button>
        ))}
      </div>
      <div className="hub-tip-other">
        <button type="button" className="hub-link" aria-pressed={choice === "custom"} onClick={() => onChoice("custom")}>{t("Other amount")}</button>
        {choice === "custom" && (
          <span className="input-group"><span className="addon">{currencySymbol()}</span><DecimalInput className="input" inputMode="decimal" aria-label={t("Tip amount")} value={custom} onChange={(e) => onCustom(e.target.value.replace(/[^0-9.]/g, ""))} autoFocus /></span>
        )}
      </div>
    </>
  );
}

/**
 * An invoice: what was billed and what's owed, and Pay (with a tip while the business has tips on).
 * With autopay: whether it was paid automatically or is being charged now (no Pay then), Pay with a
 * way to update the card when the charge didn't go through, and once it's paid, a tip on the card
 * the charge was made to (from the receipt's link, ?tip=1) or, near the top, "Paid. Pay
 * automatically next time?". Paying by hand ends on Stripe's own page, which doesn't come back here,
 * so the offer is there whenever the client opens the paid invoice again. Written off: the office
 * chose not to collect what's left, so it isn't asked for.
 * Every tip is the server's to allow: with tips off, `data.tips` is false and no tip choice shows.
 */
function InvoiceHub({ token, data, onChanged, printing }: { token: string; data: InvoiceView; onChanged: () => void; printing: boolean }) {
  const inv = data.invoice;
  const [params] = useSearchParams();
  const writtenOff = inv.status === "written_off";
  // What's asked for: nothing once it's written off, whatever balance it was left with.
  const balance = writtenOff ? 0 : Number(inv.balance_due);
  const autopay = data.autopay ?? null;
  const tz = hubZone(data.company);
  const promoCanChange = !data.preview && !data.site && !data.from_stripe && !data.processing && balance > 0 && inv.payments.length === 0 && autopay?.status !== "charging";
  // Pay's tip: a percent of what's owed, or an amount (hubTip: nothing while tips are off).
  const [tipChoice, setTipChoice] = useState<number | "custom">(0);
  const [customTip, setCustomTip] = useState("");
  const tip = hubTip({ tips: data.tips, base: balance, choice: tipChoice, custom: customTip });
  const pay = useMutation({
    mutationFn: () => hubFetch<{ url: string }>(`${token}/pay`, { tip }),
    onSuccess: (res) => window.location.assign(res.url),
    // Tips turned off, or the card being charged, since the page loaded: show it as it is now.
    onError: (error) => {
      if (error instanceof ApiError && error.status === 409) onChanged();
    },
  });
  // The tip after an automatic charge: a percent of the invoice's total, on the card that paid it.
  const [afterChoice, setAfterChoice] = useState<number | "custom" | null>(null);
  const [afterCustom, setAfterCustom] = useState("");
  const afterTip = hubTip({ tips: data.tips, base: Number(inv.total), choice: afterChoice ?? 0, custom: afterCustom });
  const addTip = useMutation({
    meta: { inline: true },
    mutationFn: () => hubFetch<{ status: "paid"; tip: number }>(`${token}/tip`, { tip: afterTip }),
    onSuccess: onChanged,
    onError: (error) => {
      if (error instanceof ApiError && error.status === 409) onChanged();
    },
  });
  // "Pay automatically next time?": Stripe's page to save a card, which comes back to their autopay page.
  const saveCard = useMutation({
    meta: { inline: true },
    mutationFn: () => hubFetch<{ url: string }>(`${token}/autopay/setup`, {}),
    onSuccess: (res) => window.location.assign(res.url),
  });
  // Paid by hand, with nothing saved for autopay yet (the server's save_card).
  const offerSave = balance <= 0 && !writtenOff && Boolean(data.save_card) && !data.preview;
  const tipAfter = balance <= 0 && data.tips && Boolean(data.tip_after) && !addTip.isSuccess;
  // From the receipt's "Add a tip for the crew?" link (?tip=1): straight to the tip. With tips off there's none to go to.
  const tipSection = useRef<HTMLElement>(null);
  const askedTip = params.get("tip") === "1";
  useEffect(() => {
    if (!askedTip || !tipAfter) return;
    tipSection.current?.scrollIntoView({ block: "center" });
    tipSection.current?.focus({ preventScroll: true });
  }, [askedTip, tipAfter]);
  // Late the day after it's due where the company is (the same day the invoice turns overdue).
  const late = inv.due_on && balance > 0 && inv.due_on < todayIn(tz);
  const autopayLine = invoiceAutopayLine(autopay, tz, Number(inv.balance_due));
  // Not while a bank payment is on its way: it settles the invoice or bounces, and nothing is tried again meanwhile.
  const payNote = balance > 0 && !data.processing ? autopayPayNote(autopay) : null;
  // Over the amount they agreed to have taken from their bank account: it wasn't, and Pay is how it's paid.
  const yoursNote = data.processing ? null : yoursToPayNote(data.yours_to_pay, balance);
  // The invoice as it prints, with its contract (filled in by the server).
  const contract = hubInvoiceContract(data);
  const doc = { template: contractTemplate(hubTemplate(data), contract), company: hubLetterhead(data.company), data: invoiceDocument(data) };
  // Owed, and not being charged to their card right now (Pay then could charge them twice).
  const owing = balance > 0 && !data.preview && autopay?.status !== "charging";
  return (
    <>
      <div className="hub-layout">
        <div className="hub-main">
          <section className="hub-card hub-intro hub-due">
            <span className="hub-sub">{invoiceKickText({ number: inv.number, subject: inv.subject, client: inv.client?.display_name })}</span>
            <h1>{balance > 0 ? <>{formatMoneyCents(balance)}<span className="hub-due-word"> {t("due")}</span></> : writtenOff ? t("Nothing due") : t("Paid in full")}</h1>
            {/* Past due: only the date it was due in red, the words that ask for something. */}
            <span className="hub-sub">{inv.due_on ? <T text="Issued {date} · due <when>{due}</when>" when={(s) => <span className={late ? "hub-late" : undefined}>{s}</span>} date={formatDate(inv.issued_on)} due={formatDate(inv.due_on)} /> : t("Issued {date} · due on receipt", { date: formatDate(inv.issued_on) })}</span>
            {autopayLine && <span className="hub-sub" role={autopay?.status === "paid" ? undefined : "status"}>{autopayLine}</span>}
            {yoursNote && <span className="hub-sub">{yoursNote}</span>}
            <HubFieldList fields={inv.portal_fields} />
          </section>
          {offerSave && (
            <section className="hub-card hub-todo no-print" aria-labelledby="hub-save-card">
              <strong id="hub-save-card" className="hub-title">{t("Paid. Pay automatically next time?")}</strong>
              <span className="hub-sub">{t("Save a card once, and we charge it after each visit. You'll get a receipt each time.")}</span>
              <Button variant="primary" icon="card" loading={saveCard.isPending} onClick={() => saveCard.mutate()}>{t("Save a card")}</Button>
              <FormError error={saveCard.error} />
            </section>
          )}
          <HubDrawings token={token} drawings={data.drawings} />
          <div className="hub-card hub-lines">
            {inv.lines.map((l, i) => (
              <div key={i} className="hub-line">
                <div className="hub-line-text">
                  <strong>{translateLine(t.locale, l.name)}</strong>
                  {l.description && <span className="hub-line-desc pre-wrap">{translateLine(t.locale, l.description)}</span>}
                  <span className="hub-line-qty">{lineQuantity(l.quantity, l.unit)} × {regularPrice(l) !== null && <><s aria-label={t("Regular price {price}", { price: formatMoneyCents(regularPrice(l)!) })}>{formatMoneyCents(regularPrice(l)!)}</s> </>}{formatMoneyCents(l.unit_price)}</span>
                </div>
                <span className="hub-line-total">{formatMoneyCents(lineTotal(l.quantity, l.unit_price))}</span>
              </div>
            ))}
          </div>
          {tipAfter && (
            <section ref={tipSection} tabIndex={-1} className="hub-card hub-pad hub-tip-card no-print" aria-labelledby="hub-tip-after">
              <h2 id="hub-tip-after" className="hub-card-title">{t("Add a tip for the crew?")}</h2>
              <TipChoices percents={TIP_PERCENTS} base={Number(inv.total)} choice={afterChoice} onChoice={setAfterChoice} custom={afterCustom} onCustom={setAfterCustom} />
              {afterTip > 0 && afterTip < TIP_MINIMUM && <span className="hub-fine">{t("A tip has to be at least {amount}.", { amount: formatMoneyCents(TIP_MINIMUM) })}</span>}
              {afterTip > Number(inv.total) && <span className="hub-fine">{t("A tip can be up to the invoice total.")}</span>}
              <Button variant="primary" icon="card" wrap loading={addTip.isPending} disabled={afterTip < TIP_MINIMUM || afterTip > Number(inv.total)} onClick={() => addTip.mutate()}>
                {afterTip > 0 ? t("Add a {amount} tip to your {method}", { amount: formatMoneyCents(afterTip), method: data.tip_method ? clientMethodText(data.tip_method) : t("card") }) : t("Add a tip to your {method}", { method: data.tip_method ? clientMethodText(data.tip_method) : t("card") })}
              </Button>
            </section>
          )}
          {addTip.isSuccess && <Done title={t("Thank you")}>{t("Your {amount} tip is on its way to the crew.", { amount: formatMoneyCents(addTip.data.tip) })}</Done>}
          <FormError error={addTip.error} />
        </div>

        <aside className="hub-aside" aria-label={t("Summary")}>
          <div className="hub-card hub-summary">
            <div className="hub-totals">
              <div className="line"><span>{t("Subtotal")}</span><span>{formatMoneyCents(inv.subtotal)}</span></div>
              <HubDiscount
                token={token}
                promo={inv.promo}
                discount={Math.min(Number(inv.discount_amount), Math.max(Number(inv.subtotal), 0))}
                // Not while a bank payment clears or the card is being charged: the client is paying what Stripe asked for (the server says so too).
                canChange={promoCanChange}
                // One code to an invoice: its job's code is on a line already.
                canAdd={promoCanChange && !data.promo_line}
                onChanged={onChanged}
              />
              {(doc.data.credits ?? []).map((c, i) => <div key={i} className="line"><span>{clientCreditLabel(c.label)}</span><span className="nowrap">−{formatMoneyCents(c.amount)}</span></div>)}
              {Number(inv.tax_amount) > 0 && <div className="line"><span>{clientTaxLine(doc.company, { taxRate: inv.tax_rate })}</span><span>{formatMoneyCents(inv.tax_amount)}</span></div>}
              {inv.client?.tax_exempt && Number(inv.tax_amount) === 0 && <div className="line"><span>{inv.client.tax_exempt_note ? t("Tax exempt · {note}", { note: inv.client.tax_exempt_note }) : t("Tax exempt")}</span><span>{formatMoneyCents(0)}</span></div>}
              <div className="line"><span>{t("Total")}</span><span>{formatMoneyCents(inv.total)}</span></div>
              {Number(inv.retainage_amount) > 0 && <div className="line"><span>{t("Retainage (billed later)")}</span><span>−{formatMoneyCents(inv.retainage_amount)}</span></div>}
              {inv.payments.map((p, i) =>
                Number(p.amount) > 0 ? (
                  <div key={i} className="line"><span>{t("Paid {date}", { date: formatDate(dateIn(p.received_at, tz)) })}</span><span>−{formatMoneyCents(p.amount)}</span></div>
                ) : (
                  <div key={i} className="line"><span>{t("Refunded {date}", { date: formatDate(dateIn(p.received_at, tz)) })}</span><span>+{formatMoneyCents(-Number(p.amount))}</span></div>
                ),
              )}
              <div className="line grand"><span>{t("Balance due")}</span><span>{formatMoneyCents(balance)}</span></div>
            </div>
          </div>
          {payNote && !data.preview && (
            <div className="callout callout-warning no-print">
              <Icon name="card" size={16} />
              <div className="grow">
                {payNote}
                {data.home && <> <a href={`${data.home}?view=autopay`}>{t("Update your card")}</a></>}
              </div>
            </div>
          )}
          {owing && (
            data.processing ? (
              // A bank payment from autopay says so under the heading already.
              autopay?.status === "processing" ? null : (
                <p className="hub-card hub-pad hub-note no-print" role="status">{t("Your bank payment is on its way. It usually takes a few business days to clear, and this page updates when it does.")}</p>
              )
            ) : data.can_pay ? (
              <>
                {data.tips && (
                  <section className="hub-card hub-pad hub-tip-card no-print" aria-labelledby="hub-tip">
                    <h2 id="hub-tip" className="hub-card-title">{t("Add a tip for the crew?")}</h2>
                    <TipChoices percents={[0, ...TIP_PERCENTS]} base={balance} choice={tipChoice} onChoice={setTipChoice} custom={customTip} onCustom={setCustomTip} />
                  </section>
                )}
                {/* On a phone, kept in a bar at the bottom of the screen. */}
                <div className="hub-bar no-print" data-pinned="">
                  {tip > 0 && (
                    <div className="hub-bar-total">
                      <span>{t("With a {amount} tip", { amount: formatMoneyCents(tip) })}</span>
                      <strong>{formatMoneyCents(balance + tip)}</strong>
                    </div>
                  )}
                  <Button variant="primary" size="lg" block loading={pay.isPending} onClick={() => pay.mutate()}>{t("Pay {amount} by card or bank", { amount: formatMoneyCents(balance + tip) })}</Button>
                  <span className="hub-secure"><Icon name="lock" size={13} />{t("Secure checkout on Stripe")}</span>
                </div>
              </>
            ) : (
              <p className="hub-card hub-pad hub-note">{data.company.phone ? t("To pay, contact {company} at {phone}.", { company: data.company.name, phone: data.company.phone }) : t("To pay, contact {company}.", { company: data.company.name })}</p>
            )
          )}
          <FormError error={pay.error} />
        </aside>

        {/* The paper and its notes: under the summary on a phone, so paying comes first. */}
        <div className="hub-main hub-later">
          {inv.notes && <section className="hub-card hub-pad pre-wrap">{inv.notes}</section>}
          <section className="hub-document" aria-label={t("Invoice #{number}, as it prints", { number: inv.number })}>
            <DocumentSheet {...doc} />
          </section>
          {contract && <TermsToRead contract={contract} />}
        </div>
      </div>
      {/* What prints: the invoice on the business's template. */}
      {printing && <PrintableDocument {...doc} />}
    </>
  );
}

/**
 * The discount line: an applied promo code (removable while it can change), or a box to enter one
 * (while `canAdd`, which is `canChange` unless said otherwise). On a quote, `choice` is what the client
 * is choosing (the option picked and the add-ons ticked), which the code's minimum order is checked
 * against, and `showRule` says whether the code comes off once or every visit of recurring work.
 */
function HubDiscount({ token, promo, discount, canChange, canAdd = canChange, choice, showRule = false, onChanged }: {
  token: string;
  promo: HubPromoInfo;
  discount: number;
  canChange: boolean;
  canAdd?: boolean;
  choice?: { option_id?: string; selected_line_ids: string[] };
  showRule?: boolean;
  onChanged: () => void;
}) {
  const [entering, setEntering] = useState(false);
  const [code, setCode] = useState("");
  const apply = useMutation({
    mutationFn: () => hubFetch(`${token}/promo`, { code: code.trim(), ...choice }),
    onSuccess: () => {
      setEntering(false);
      setCode("");
      onChanged();
    },
  });
  const remove = useMutation({ mutationFn: () => hubFetch(`${token}/promo`, undefined, "DELETE"), onSuccess: onChanged });

  if (promo) {
    return (
      <div className="line hub-promo">
        <span className="hub-promo-text">
          <span className="hub-promo-code">{promo.code}</span>
          <span className="hub-promo-what">{promoWhatText(promo, showRule)}</span>
          {canChange && <button type="button" className="hub-link no-print" disabled={remove.isPending} onClick={() => remove.mutate()}>{t("Remove")}<span className="sr-only"> {promo.code}</span></button>}
        </span>
        <span className="nowrap">−{formatMoneyCents(discount)}</span>
      </div>
    );
  }
  return (
    <>
      {discount > 0 && <div className="line"><span>{t("Discount")}</span><span>−{formatMoneyCents(discount)}</span></div>}
      {canAdd && (
        entering ? (
          <form className="hub-promo-entry no-print" onSubmit={(e: FormEvent) => { e.preventDefault(); if (code.trim()) apply.mutate(); }}>
            <input className="input mono" aria-label={t("Promo code")} placeholder={t("Promo code")} value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} maxLength={24} autoFocus autoCapitalize="characters" />
            <Button type="submit" loading={apply.isPending} disabled={!code.trim()}>{t("Apply")}</Button>
          </form>
        ) : (
          <div className="line no-print"><button type="button" className="hub-link" onClick={() => setEntering(true)}>{t("Have a promo code?")}</button></div>
        )
      )}
      {apply.error && <FormError error={apply.error} />}
    </>
  );
}
