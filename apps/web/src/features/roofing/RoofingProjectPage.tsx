/**
 * One roofing project, start to finish, on one page (Trade-Roofing-Estimate and Trade-Roofing-Visit
 * on the design canvas): the roof measured on the map (or typed in from a report), the estimate
 * priced from its package or offered as two or three options, the range the homeowner says yes to,
 * the site visit on the iPad and the signed estimate, then the job and the invoices. Six steps
 * (ROOF_STEPS; five for someone who can't see invoices); the page opens wherever the project is
 * (roofStep). A roof the map can't measure goes to a salesperson to measure on site
 * (flow/MeasureOnSite.tsx), and one measured by a report has its numbers typed in (flow/RoofReport.tsx).
 *
 * The page, top to bottom:
 * - The record's header: the crumb, the title, the client, address and number, "Open the quote" and
 *   a More menu.
 * - The steps as colored bars (StageTrack), each with when it was done and what it came to, or what
 *   it will be. A step opens in "The project" below.
 * - Where it stands in one sentence on the step's tint (NowBand), with the page's one green button
 *   and a quiet one beside it. Done, it says so, with no green.
 * - The step's work in the main column: the estimate (its options, lines, quick adds and what the
 *   homeowner will see, flow/EstimateStep.tsx), or what they said yes to and what to look at on the
 *   roof (flow/VisitMain.tsx), or measuring, scheduling and billing. Then "The project": every step
 *   on one line, a step other than this one opening in place to show its section.
 * - Beside it the roof as measured, its facts, the money, the homeowner, the visit and the files.
 *
 * The estimate is the estimate kit's (useEstimateQuote), so a tap on − or + shows at once; the rest
 * of the project (its dates, deposit and job) loads beside it (flow/data.ts). The track, band,
 * columns and step lines are the trades' shared pieces (paving/TradeParts.tsx).
 */
import { rangeSettings } from "@crewtavo/core/estimates";
import { isReportRoof } from "@crewtavo/core/roofing";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, Navigate, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Button } from "@/components/ui/Button";
import { DetailHeader } from "@/components/ui/DetailPage";
import { Icon } from "@/components/ui/Icon";
import { BackLink } from "@/components/ui/PageHeader";
import { DetailSkeleton } from "@/components/ui/Skeleton";
import { ErrorState, NoAccess } from "@/components/ui/States";
import { addressLine, formatMoney, formatNumber } from "@/lib/format";
import { can, hasRole, useSession } from "@/lib/session";
import { readApproval } from "../documents/data";
import { usePictures } from "../measure/drawings";
import { localizedMeasurementTitle } from "../measure/measurementTitle";
import type { TakeoffRow } from "../paving/data";
import { invoiceStatus, measureLinkFor, stepsFor, useJobInvoices, useScrollToHash, type FlowInvoice, type FlowTrade } from "../paving/ProjectFlow";
import { MainSection, NowBand, ProjectSteps, SideBlock, SideClient, SideFacts, SideFiles, SideMoney, SidePicture, StageTrack, toneOf, TradeBody, type ProjectStepRow } from "../paving/TradeParts";
import { isRoofingCompany, ROOF_STEPS, roofStep, toSchedule, type RoofStepId } from "./data";
import { counts, estimateFigures, firstName, money, useEstimateQuote, useQuoteNotes, type EstimateQuote } from "./estimate";
import { blankTab, useFreshEstimate, useOpenPreview, useRefreshProject, useRoofProject, useTeam, useWatchProject, type RoofProjectExtras } from "./flow/data";
import { optionCards } from "./flow/EstimateParts";
import { EstimateStep } from "./flow/EstimateStep";
import { CantMeasureButton, MeasureOnSiteCard, MeasureOnSiteDialog } from "./flow/MeasureOnSite";
import { capital, dayText, hasRange, homeownerName, isPriced, optionPrices, personName, rangeNow, rangeOutdated, rangeState, rangeStepStatus, visitStepStatus } from "./flow/model";
import { bandWords, edgeLegend, estimateLine, measuredLine, roofFacts, roofMeasure, tearOffLayers, trackNotes } from "./flow/page";
import { SaidYesButton, type SendChannel, type SendMode } from "./flow/RangeCard";
import { RangeStep } from "./flow/RangeStep";
import { RoofCard } from "./flow/RoofCard";
import { RoofReportButton, RoofReportDialog } from "./flow/RoofReport";
import { RoofInvoices, RoofSchedule, useScheduleActions } from "./flow/RoofSchedule";
import { SendEstimateDialog } from "./flow/SendEstimateDialog";
import { useVisitBooking, VisitStep } from "./flow/VisitStep";
import { VisitMain } from "./flow/VisitMain";
import { roofingQuoteTitleText } from "./quoteTitle";
import flow from "./flow/flow.module.css";
import styles from "./flow/project.module.css";
import { msg, T, t } from "@/lib/i18n";

export const ROOFING: FlowTrade<RoofStepId> = {
  id: "roofing",
  name: msg("Roofing"),
  path: "/roofing",
  steps: ROOF_STEPS,
  current: roofStep,
  notFound: msg("That roofing project wasn't found. It may have been deleted."),
  takeoff: {
    empty: msg("Nothing measured yet"),
    text: msg("Outline the roof on the aerial (or start from the building's outline), set its pitch, and mark the eaves, rakes, ridges, hips and valleys."),
    start: msg("Measure the roof"),
    after: msg("After the roof is measured"),
    first: msg("Measure the roof first; the estimate prices from it."),
  },
  sheet: {
    name: msg("roof report"),
    text: msg("The roof on the aerial with its edges, scale and measurements, so the client sees exactly what you're pricing."),
    missing: msg("Save the roof on the map first to make the report."),
  },
};

/** Roof estimates are for the people who price work. */
export function RoofingProjectPage() {
  const session = useSession();
  const { id = "" } = useParams();
  // Without Roofing installed there's no project page: its quote is still under Quotes.
  if (!isRoofingCompany(session.company)) return <Navigate to={`/quotes/${id}`} replace />;
  if (!(hasRole(session, "admin", "office", "estimator") && can(session, "sales"))) {
    return (
      <>
        <BackLink to="/roofing">{t("Roofing")}</BackLink>
        <NoAccess title={t("Roofing")} />
      </>
    );
  }
  return <RoofProject />;
}

/** The project's step line in "The project", opened at it (the track's onOpen and a row's toggle). */
function scrollToRow(id: string) {
  requestAnimationFrame(() => {
    const el = document.getElementById(id);
    if (!el) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollIntoView({ behavior: still ? "auto" : "smooth", block: "start" });
  });
}

function RoofProject() {
  const { id = "" } = useParams();
  const session = useSession();
  const estimate = useEstimateQuote(id);
  const project = useRoofProject(id);
  useFreshEstimate(id);
  const refresh = useRefreshProject(id);
  const seesInvoices = hasRole(session, "admin", "office");
  const invoices = useJobInvoices(project.data?.jobs[0] ?? null, seesInvoices);
  useScrollToHash(Boolean(estimate.data && project.data));
  // Out with the homeowner, or out on the roof: their answer shows here when it comes.
  const awaiting = estimate.data ? ["waiting", "accepted", "exact"].includes(rangeState(estimate.data.quote)) : false;
  useWatchProject(id, awaiting);

  if (estimate.isPending || project.isPending) return <DetailSkeleton />;
  if (!estimate.data || !project.data) {
    return (
      <>
        <BackLink to={ROOFING.path}>{t(ROOFING.name)}</BackLink>
        <ErrorState
          error={estimate.error ?? project.error}
          onRetry={() => {
            void estimate.refetch();
            void project.refetch();
          }}
        />
      </>
    );
  }
  return <ProjectView quote={estimate.data.quote} takeoff={estimate.data.takeoff} extras={project.data} fetching={estimate.isFetching} invoices={invoices.data} refresh={refresh} />;
}

function ProjectView({ quote, takeoff, extras, fetching, invoices, refresh }: {
  quote: EstimateQuote;
  takeoff: TakeoffRow | null;
  extras: RoofProjectExtras;
  fetching: boolean;
  invoices: FlowInvoice[] | undefined;
  refresh: () => void;
}) {
  const session = useSession();
  const { company } = session;
  const tz = company.timezone;
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const team = useTeam();
  const preview = useOpenPreview(quote.id);
  const pictures = usePictures([takeoff?.snapshot_path]);
  const notes = useQuoteNotes(quote.id);
  const booking = useVisitBooking(quote);
  const schedule = useScheduleActions(quote, extras, invoices, refresh);
  const seesInvoices = hasRole(session, "admin", "office");
  const [sending, setSending] = useState<{ mode: SendMode; startWith?: SendChannel } | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);
  const [opened, setOpened] = useState<RoofStepId | null>(null);
  const [busy, setBusy] = useState(false);
  // A new estimate can start by measuring from a report, or on site (NewTakeoffDialog's "Measure it").
  const [measuring, setMeasuring] = useState<"report" | "onsite" | null>(() => {
    const m = params.get("measure");
    return m === "report" || m === "onsite" ? m : null;
  });
  useEffect(() => {
    if (!params.has("measure")) return;
    setParams((p) => {
      p.delete("measure");
      return p;
    }, { replace: true });
  }, [params, setParams]);

  const settings = rangeSettings(company.settings);
  const { steps, step } = stepsFor(ROOF_STEPS, roofStep({ ...quote, jobs: extras.jobs }, takeoff, invoices ?? []), seesInvoices);
  const state = rangeState(quote);
  const measureLink = measureLinkFor(ROOFING, quote, takeoff);
  // Who goes out: the one booked, else whoever signed for the business.
  const approval = readApproval(quote.approval);
  const salesperson = personName(team.data, quote.salesperson_id) ?? approval?.company?.name ?? null;
  const rep = firstName(salesperson) || null;
  // The homeowner signed it themselves before it was archived: the quote keeps it as the record.
  const signedThenArchived = quote.status === "archived" && Boolean(approval && approval.method !== "manual" && (approval.signature || approval.name));
  const who = homeownerName(quote.client?.display_name);
  const Who = capital(who);
  const first = firstName(quote.client?.display_name) || null;
  const job = extras.jobs[0] ?? null;
  const picture = takeoff?.snapshot_path ? pictures.data?.[takeoff.snapshot_path] : undefined;
  const measure = takeoff ? roofMeasure(takeoff) : null;
  const send = (mode: SendMode, startWith?: SendChannel) => setSending({ mode, startWith });
  const cards = useMemo(() => optionCards(quote, settings), [quote, settings]);
  const chosen = cards.find((c) => c.shown) ?? null;
  const priced = isPriced(quote);
  const now = priced ? rangeNow(quote, settings) : null;
  const sent = hasRange(quote) ? { low: quote.range_low, high: quote.range_high } : null;
  const lineCount = quote.lines.filter((l) => counts(l, quote.option_id)).length;
  const at = (s: RoofStepId) => ROOF_STEPS.findIndex((x) => x.id === s);
  const reached = (s: RoofStepId) => step === "done" || at(step) >= at(s);
  const invoiceText = invoiceStatus(job, invoices);
  const day = (iso: string | null | undefined) => (iso ? dayText(iso, tz) : null);
  const signedOn = day(approval?.signed_at ?? quote.approved_at);
  const jobFacts = job ? { number: job.number, scheduled: !toSchedule(job) } : null;
  const outdated = state === "waiting" && rangeOutdated(quote, settings);

  // ---------- The track and the band ----------
  const notesOnTrack = trackNotes({
    step,
    who,
    measuredOn: takeoff ? day(takeoff.updated_at) : null,
    squares: measure?.withWaste ?? measure?.squares ?? null,
    onSite: Boolean(quote.measure_on_site_at),
    optionCount: quote.options.length,
    lineCount,
    sentOn: day(quote.range_sent_at),
    yesOn: day(quote.range_accepted_at),
    visitAt: booking.startsAt,
    signedOn,
    job: jobFacts,
    invoiceText,
  });
  const words = bandWords({
    step,
    state,
    who,
    rep,
    measured: Boolean(takeoff),
    squares: measure?.squares ?? null,
    onSite: quote.measure_on_site_at ? { reason: quote.measure_on_site_reason } : null,
    priced,
    pricing: step === "estimate" && fetching,
    optionCount: quote.options.length,
    rangeNow: now,
    rangeSent: sent,
    outdated,
    sentOn: day(quote.range_sent_at),
    yesOn: day(quote.range_accepted_at),
    chosen: chosen && quote.options.length > 1 ? { name: chosen.option.name, range: chosen.range } : null,
    visitAt: booking.startsAt,
    pricedOnSite: quote.priced_on_site_at ? { on: dayText(quote.priced_on_site_at, tz), total: Number(quote.total) } : null,
    exactSentOn: day(quote.exact_sent_at),
    total: Number(quote.total),
    signedOn,
    job: jobFacts,
    invoiceText,
    invoices: seesInvoices && invoices ? invoices : undefined,
  });
  const openStep = (s: RoofStepId) => {
    if (s === step) {
      scrollToRow("step-main");
      return;
    }
    setOpened(s);
    scrollToRow(`step-${s}`);
  };

  const visitPath = `/roofing/${quote.id}/visit`;
  const reportButton = (label: string) => (
    <Button icon="clipboard" onClick={() => setMeasuring("report")}>{label}</Button>
  );
  let actions: ReactNode = null;
  if (state !== "closed") {
    if (step === "takeoff") {
      actions = (
        <>
          {reportButton(t("From a report"))}
          {measureLink && <Link className="btn btn-primary" to={measureLink}><Icon name="area" size={16} />{quote.measure_on_site_at ? t("Draw the roof") : t("Measure the roof")}</Link>}
        </>
      );
    } else if (step === "range" && state === "waiting") {
      actions = (
        <>
          <SaidYesButton quote={quote} disabled={busy} />
          <Button variant="primary" icon="send" disabled={!priced || busy} onClick={() => send("range")}>{outdated ? t("Send the new range") : t("Remind {who}", { who: Who })}</Button>
        </>
      );
    } else if (step === "range") {
      actions = (
        <>
          <Button icon="eye" disabled={!priced || preview.isPending} loading={preview.isPending} onClick={() => preview.mutate(blankTab())}>{t("Preview")}</Button>
          <Button variant="primary" icon="send" disabled={!priced || busy} onClick={() => send("range")}>{t("Send the range")}</Button>
        </>
      );
    } else if (step === "visit") {
      const started = Boolean(quote.priced_on_site_at);
      actions =
        booking.when || started || state === "exact" ? (
          <>
            {booking.when && !started ? (
              <Button icon="calendar" onClick={booking.open}>{t("Move the visit")}</Button>
            ) : (
              state !== "exact" && <Button icon="send" onClick={() => send("exact")}>{t("Send it to sign online")}</Button>
            )}
            <Button variant="primary" icon="tablet" onClick={() => navigate(visitPath)}>{started ? t("Open the visit") : booking.when ? t("Open the visit") : t("Start the site visit")}</Button>
          </>
        ) : (
          <>
            <Button icon="tablet" onClick={() => navigate(visitPath)}>{t("Start the site visit")}</Button>
            <Button variant="primary" icon="calendar" onClick={booking.open}>{t("Book the visit")}</Button>
          </>
        );
    } else if (step === "schedule") {
      actions = job ? (
        <>
          {schedule.canDeposit && <Button icon="invoice" loading={schedule.bill.isPending} onClick={() => schedule.bill.mutate()}>{schedule.depositLabel}</Button>}
          <Link className="btn btn-primary" to={`/jobs/${job.id}`}><Icon name="calendar" size={16} />{t("Schedule the visits")}</Link>
        </>
      ) : (
        <>
          {schedule.canDeposit && <Button icon="invoice" loading={schedule.bill.isPending} disabled={schedule.convert.isPending} onClick={() => schedule.bill.mutate()}>{schedule.depositLabel}</Button>}
          <Button variant="primary" icon="calendar" loading={schedule.convert.isPending} disabled={schedule.bill.isPending} onClick={() => schedule.convert.mutate()}>{t("Schedule the job")}</Button>
        </>
      );
    } else if (step === "invoice" && job) {
      // A draft to send comes first; otherwise the next bill.
      const draft = invoices?.find((i) => i.status === "draft");
      const create = <Link className={draft ? "btn" : "btn btn-primary"} to={`/jobs/${job.id}?invoice=1`}><Icon name="invoice" size={16} />{invoices?.length ? t("Create another invoice") : t("Create an invoice")}</Link>;
      actions = draft ? (
        <>
          {create}
          <Link className="btn btn-primary" to={`/invoices/${draft.id}`}><Icon name="send" size={16} />{t("Open invoice #{number}", { number: draft.number })}</Link>
        </>
      ) : create;
    } else if (step === "done" && job) {
      actions = <Link className="btn" to={`/jobs/${job.id}`}><Icon name="job" size={16} />{t("Open job #{number}", { number: job.number })}</Link>;
    }
  }

  // ---------- The step's work ----------
  const estimateProps = { quote, takeoff, packageName: extras.package?.name ?? null, salesperson, canSell: true, fetching, refresh, onSend: send, viewing, onView: setViewing };
  const measureBody = (current: boolean) =>
    !takeoff && quote.measure_on_site_at ? (
      <MeasureOnSiteCard quote={quote} measureLink={measureLink} canSell primary={false} band={current} />
    ) : !takeoff ? (
      <div className={flow.stepBody}>
        <p className={flow.stepLead}>{t(ROOFING.takeoff.text)}</p>
        <div className={flow.tools}>
          {!current && measureLink && <Link className="btn" to={measureLink}><Icon name="area" size={16} />{t(ROOFING.takeoff.start)}</Link>}
          {!current && <RoofReportButton quote={quote} label={t("Enter measurements from a report")} button />}
          <CantMeasureButton quote={quote} />
        </div>
      </div>
    ) : (
      <RoofCard takeoff={takeoff} picture={picture} />
    );
  const estimateTooSoon = !takeoff && !quote.lines.length;
  const tooSoonNote = <p className={flow.note}>{quote.options.length ? t("Measure the roof first; each of the {count} options is priced from its package once it's measured.", { count: quote.options.length }) : t(ROOFING.takeoff.first)}</p>;

  let main: ReactNode;
  if (state === "closed" && step !== "done") {
    main = <EstimateStep {...estimateProps} />;
  } else if (step === "takeoff") {
    main = (
      <MainSection title={quote.measure_on_site_at ? t("Measure it on site") : t("Measure the roof")} sub={quote.measure_on_site_at ? t("it can't be measured from the air") : t("the estimate prices from its squares, pitch and edges")}>
        {measureBody(true)}
      </MainSection>
    );
  } else if (step === "estimate") {
    main = <EstimateStep {...estimateProps} onBusy={setBusy} />;
  } else if (step === "range") {
    main = <EstimateStep {...estimateProps} withRange onBusy={setBusy} />;
  } else if (step === "visit") {
    main = <VisitMain quote={quote} takeoff={takeoff} packageName={extras.package?.name ?? null} salesperson={salesperson} canSell onSend={send} />;
  } else {
    // Signed: what was signed (how, the changes on site, the document), then the job and its bills.
    const signedSection = (
      <MainSection title={t("What {who} signed", { who: first ?? t("the homeowner") })} sub={signedOn ? t("signed {date}", { date: signedOn }) : null}>
        <VisitStep quote={quote} extras={extras} salesperson={salesperson} current={false} canSell onSend={send} />
      </MainSection>
    );
    const jobSection = job && (
      <MainSection title={t("The job")} sub={toSchedule(job) ? t("nothing scheduled yet") : t("on the schedule")}>
        <RoofSchedule quote={quote} extras={extras} invoices={invoices} canSell withActions={false} refresh={refresh} />
      </MainSection>
    );
    const invoiceSection = seesInvoices && job && (
      <MainSection title={t("Invoices")} sub={invoiceText}>
        <RoofInvoices invoices={invoices} />
      </MainSection>
    );
    main = step === "schedule" ? <>{signedSection}{jobSection}</> : <>{invoiceSection}{jobSection}{signedSection}</>;
  }

  // ---------- "The project" ----------
  const prices = optionPrices(quote);
  const rows: Partial<Record<RoofStepId, ProjectStepRow>> = {
    takeoff: {
      what: measure ? measuredLine(measure) : quote.measure_on_site_at ? (rep ? t("To be measured on site by {rep}", { rep }) : t("To be measured on site")) : undefined,
      when: takeoff ? day(takeoff.updated_at) : undefined,
      action: takeoff ? (isReportRoof(takeoff) ? <RoofReportButton quote={quote} takeoff={takeoff} label={t("Change the numbers")} /> : measureLink && <Link to={measureLink}>{t("Open the roof")}</Link>) : undefined,
      body: step !== "takeoff" ? measureBody(false) : undefined,
    },
    estimate: {
      what: estimateLine(prices, quote.options.length, lineCount, Number(quote.subtotal)) ?? undefined,
      action: step === "range" || step === "estimate" ? <a href="#estimate-lines">{t("Open")}</a> : undefined,
      body: step === "range" || step === "estimate" || (state === "closed" && step !== "done") ? undefined : estimateTooSoon ? tooSoonNote : <EstimateStep {...estimateProps} withNotes={step !== "visit"} />,
    },
    range: {
      what: reached("range") ? rangeStepStatus(quote, quote.client?.display_name, tz) : quote.options.length > 1 ? t("{who} gets a range for each option and says yes to a visit", { who: Who }) : t("{who} gets a range and says yes to a visit", { who: Who }),
      when: day(quote.range_accepted_at ?? quote.range_sent_at) ?? undefined,
      body: step !== "range" && reached("range") ? <RangeStep quote={quote} salesperson={salesperson} canSell refresh={refresh} onSend={send} /> : undefined,
    },
    visit: {
      what: reached("visit") ? visitStepStatus({ ...quote, sent_at: extras.sent_at, approval }, quote.client?.display_name, tz, undefined, booking.when) : t("Check the roof and set the exact price, signed on the iPad"),
      when: step === "visit" ? undefined : signedOn ?? undefined,
      body: step === "range" && reached("visit") ? <VisitStep quote={quote} extras={extras} salesperson={salesperson} current={false} canSell onSend={send} /> : undefined,
    },
    schedule: {
      what: job ? (toSchedule(job) ? t("Job #{number}, nothing scheduled yet", { number: job.number }) : t("Job #{number}", { number: job.number })) : reached("schedule") ? t("Ready to schedule") : t("Order the materials and put it on a crew"),
      action: job ? <Link to={`/jobs/${job.id}`}>{t("Open job #{number}", { number: job.number })}</Link> : undefined,
      body: undefined,
    },
    invoice: {
      what: job ? invoiceText : t("The deposit when signed, the rest when it's done"),
      body: undefined,
    },
  };

  // ---------- The side column ----------
  const viewedId = viewing ?? quote.option_id ?? null;
  const figures = estimateFigures(quote, quote.options.length ? viewedId : null);
  const viewedCard = cards.find((c) => c.option.id === viewedId) ?? null;
  const legend = measure ? edgeLegend(measure.edges) : [];
  const facts = measure ? roofFacts(measure, tearOffLayers(quote.lines.filter((l) => counts(l, quote.option_id)))) : [];
  const photoCount = notes.data?.photos.length ?? 0;
  const yesRange = chosen?.range && quote.options.length > 1 ? chosen.range : sent;
  const atVisit = step === "visit" && state === "accepted" && yesRange;
  const signed = state === "signed";
  const estimateNow = chosen?.total ?? Number(quote.total);

  const side = (
    <>
      {measure && (
        <SideBlock>
          {picture ? (
            <SidePicture src={picture} alt={t("The roof drawn on the aerial photo, {title}", { title: localizedMeasurementTitle(takeoff!.title) })} ground="roof" tag={measure.report ? t("Roof report · {date}", { date: day(takeoff!.updated_at) }) : t("Measured · {date}", { date: day(takeoff!.updated_at) })} open={measureLink && !measure.report ? { label: t("Open the roof"), to: measureLink, icon: "map" } : null} />
          ) : (
            <p className={styles.sideNote}>{measure.report ? t("From a roof report, {date}", { date: day(takeoff!.updated_at) }) : t("No picture of the roof yet. Save it on the map to make one.")}</p>
          )}
          {legend.length > 0 && (
            <ul className={styles.legend} aria-label={t("The roof's edges")}>
              {legend.map((e) => (
                <li key={e.key}><i style={{ background: e.color }} aria-hidden="true" />{t("{label} {feet} ft", { label: e.label, feet: formatNumber(e.feet, 2, 0) })}</li>
              ))}
            </ul>
          )}
          <SideFacts rows={facts} label={t("The roof as measured")} />
        </SideBlock>
      )}

      {atVisit && yesRange ? (
        <SideBlock title={first ? t("{name}'s range", { name: first }) : t("Their range")}>
          <SideMoney amount={formatMoney(yesRange.low)} suffix={t("to {amount}", { amount: formatMoney(yesRange.high) })} />
          <SideFacts
            rows={[
              { label: t("Estimate now"), value: formatMoney(estimateNow) },
              figures ? { label: t("Cost"), value: `${formatMoney(figures.cost)}${figures.costPartial ? "+" : ""}` } : null,
              figures?.margin != null ? { label: t("Keeps"), value: `${figures.margin}%` } : null,
              { label: t("Room to the top"), value: formatMoney(Math.max(0, yesRange.high - estimateNow)) },
            ]}
          />
        </SideBlock>
      ) : figures ? (
        <SideBlock
          title={signed ? t("Signed") : viewedCard && quote.options.length > 1 ? t("Your numbers for {option}", { option: viewedCard.tier ?? viewedCard.option.name }) : t("Your numbers")}
          action={<span className={styles.private}><Icon name="lock" size={12} />{first ? t("{name} never sees these", { name: first }) : t("Only your team")}</span>}
        >
          <SideMoney
            amount={money(signed ? Number(quote.total) : figures.price)}
            suffix={signed ? (signedOn ? t("on {date}", { date: signedOn }) : undefined) : t("before tax")}
            cost={{ cost: figures.cost, keeps: figures.profit, costText: figures.costPartial ? t("{cost}+", { cost: money(figures.cost) }) : money(figures.cost), keepsText: money(figures.profit), pct: figures.margin }}
            note={figures.costPartial ? t("Some lines have no cost in your price list, so the real cost is higher.") : figures.pricedAt ? t("Materials at your ABC Supply prices, priced {date}.", { date: dayText(figures.pricedAt, tz) }) : undefined}
          />
        </SideBlock>
      ) : null}

      {quote.client && (
        <SideBlock title={t("Homeowner")}>
          <SideClient
            name={quote.client.display_name}
            to={`/clients/${quote.client.id}`}
            rows={[
              quote.property && { label: t("Address"), value: addressLine(quote.property) },
              quote.client.phone ? { label: t("Phone"), value: <a href={`tel:${quote.client.phone}`}>{quote.client.phone}</a> } : null,
              quote.client.email ? { label: t("Email"), value: <a href={`mailto:${quote.client.email}`}>{quote.client.email}</a> } : null,
            ]}
          />
        </SideBlock>
      )}

      {booking.visit && (booking.when || booking.going) && state !== "signed" && (
        <SideBlock title={t("Visit")} action={<button type="button" className={flow.linkBtn} onClick={booking.open}>{t("Change")}</button>}>
          <SideFacts rows={[{ label: t("When"), value: booking.when, text: true }, booking.going ? { label: t("Who"), value: booking.going, text: true } : null]} />
        </SideBlock>
      )}

      <SideBlock title={t("Files")}>
        <SideFiles
          files={[
            picture ? { icon: "image", name: t("Roof picture"), end: "PNG", href: picture } : null,
            priced && { icon: "eye", name: t("What {who} sees", { who: Who }), end: t("Preview"), onClick: () => preview.mutate(blankTab()), disabled: preview.isPending },
            { icon: "quote", name: quote.number ? t("Estimate #{number}", { number: quote.number }) : t("The estimate"), end: t("Quote"), to: `/quotes/${quote.id}` },
            photoCount > 0 && { icon: "camera", name: t("Photos"), end: String(photoCount), onClick: () => scrollToRow("notes") },
          ]}
        />
      </SideBlock>
    </>
  );

  return (
    <>
      <DetailHeader
        crumb={{ to: ROOFING.path, label: t(ROOFING.name) }}
        title={roofingQuoteTitleText(quote.title)}
        meta={[
          quote.client && <Link key="client" className={flow.metaLink} to={`/clients/${quote.client.id}`}>{quote.client.display_name}</Link>,
          quote.property ? addressLine(quote.property) : null,
          quote.number ? t("Estimate #{number}", { number: quote.number }) : null,
        ]}
        actions={<Link className="btn" to={`/quotes/${quote.id}`}><Icon name="quote" size={16} />{t("Open the quote")}</Link>}
        more={[
          { label: t("See what {who} sees", { who: Who }), icon: "eye", kbd: "P", disabled: !priced || preview.isPending, onSelect: () => preview.mutate(blankTab()) },
          { label: takeoff ? t("Measure again") : t("Measure the roof"), icon: "ruler", kbd: "M", hidden: !measureLink || isReportRoof(takeoff), onSelect: () => navigate(measureLink!) },
          { label: quote.priced_on_site_at ? t("Open the site visit") : t("Start the site visit"), icon: "tablet", kbd: "V", hidden: !reached("visit") || state === "signed" || state === "closed" || !quote.lines.length, onSelect: () => navigate(visitPath) },
          { separator: true },
          { label: t("Open the client"), icon: "user", hidden: !quote.client, onSelect: () => navigate(`/clients/${quote.client!.id}`) },
          { label: job?.number ? t("Open job #{number}", { number: job.number }) : t("Open the job"), icon: "job", hidden: !job, onSelect: () => navigate(`/jobs/${job!.id}`) },
        ]}
      />

      <StageTrack steps={steps} step={step} notes={notesOnTrack} onOpen={openStep} />
      {(quote.status === "lost" || quote.status === "archived") && (
        <div className={`callout callout-danger ${styles.closed}`} role="status">
          <Icon name="alert" size={16} />
          {signedThenArchived ? (
            <span className="grow"><T text="This estimate was signed, then archived. It stays as it was signed: <link>copy it as a new draft from the quote</link> to pick the work up again." link={(inner) => <Link to={`/quotes/${quote.id}`}>{inner}</Link>} /></span>
          ) : (
            <span className="grow">{quote.status === "lost" ? <T text="This estimate was marked lost. <link>Reopen it from the quote</link> to pick it up again." link={(inner) => <Link to={`/quotes/${quote.id}`}>{inner}</Link>} /> : <T text="This estimate was marked archived. <link>Reopen it from the quote</link> to pick it up again." link={(inner) => <Link to={`/quotes/${quote.id}`}>{inner}</Link>} />}</span>
          )}
        </div>
      )}
      {state !== "closed" && words.title && (
        <NowBand tone={step === "done" ? "job" : toneOf(step)} title={words.title} actions={actions} role={step === "done" ? "status" : undefined}>
          {words.sub}
        </NowBand>
      )}

      <TradeBody side={side} sideFirst={false}>
        <div id="step-main" className={styles.mainStack}>{main}</div>
        <ProjectSteps
          steps={steps}
          step={step}
          rows={rows}
          open={opened}
          onToggle={(s) => {
            setOpened(s);
            if (s) scrollToRow(`step-${s}`);
          }}
        />
      </TradeBody>

      {booking.dialog}
      {measuring === "report" && <RoofReportDialog quote={quote} takeoff={takeoff} onClose={() => setMeasuring(null)} />}
      {measuring === "onsite" && <MeasureOnSiteDialog quote={quote} onClose={() => setMeasuring(null)} />}
      {sending && (
        <SendEstimateDialog
          quote={quote}
          mode={sending.mode}
          startWith={sending.startWith}
          onClose={() => setSending(null)}
          onSent={refresh}
        />
      )}
    </>
  );
}
