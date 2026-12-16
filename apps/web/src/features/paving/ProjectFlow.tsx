/**
 * A trade project's page, start to finish: the takeoff from the map, the estimate priced from the
 * price list, the proposal the client signs online, the job and its schedule, and the invoices.
 * Paving (PavingProjectPage) passes its takeoff and estimate in. Each step uses the records the rest
 * of Crewtavo uses (quote, job, invoices), so nothing is typed twice.
 *
 * Paving's page is built from the trade pieces (TradeParts.tsx; Trade-Paving-Estimate and
 * Trade-Paving-Signed on the design canvas): the header, the steps as colored bars with a note under
 * each (StageTrack), one band saying where it stands with the page's one green button (NowBand),
 * then the step it's at in the main column and "The project" under it, every step on a line that
 * opens in place (ProjectSteps). Beside them: the lot as drawn (its saved picture, else drawn from
 * its shapes, LotSketch), what it measured, the money, the client and the files. On a phone the
 * band's buttons sit in the action bar at the foot.
 *
 * Its own sections are ProjectParts.tsx: what the client will see, the days the crew can do it
 * (with the forecast near the lot) and the job it becomes.
 *
 * Each trade has its own steps and works out its own current step (FlowTrade). Roofing has six
 * (measure, estimate, range, site visit, schedule, invoice) and builds its page from the pieces
 * exported here (the step strip, the step sections, the invoices), with the roof estimate's own
 * data (features/roofing/RoofingProjectPage.tsx).
 *
 * A quote can offer two or three options (quotes/options.ts): the estimate shows one at a time with
 * the shared lines, its cost and margin counted the way the database counts it (core countsOn and
 * optionTotals), and it becomes a job once it's approved for the option chosen.
 *
 * A paving job priced on the calculator has no takeoff (data.ts currentStep): its first step says so
 * and offers the map, and its estimate is its worksheet and lines.
 */
import type { LineMaterials } from "@crewtavo/core/materials";
import { countsOn, optionLabels, type TotalsPromo } from "@crewtavo/core/money";
import { pavingQuantities } from "@crewtavo/core/paving";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { AnimatedNumber, MONEY_CENTS } from "@/components/ui/AnimatedNumber";
import { Button, cx } from "@/components/ui/Button";
import { ActionBar, DetailHeader } from "@/components/ui/DetailPage";
import { Icon, type IconName } from "@/components/ui/Icon";
import { BackLink } from "@/components/ui/PageHeader";
import { RelatedList, RelatedRow, Section } from "@/components/ui/Section";
import { DetailSkeleton } from "@/components/ui/Skeleton";
import { EmptyState, ErrorState } from "@/components/ui/States";
import { EntityStatus, statusText } from "@/components/ui/StatusPill";
import { api, supabase, unwrap } from "@/lib/api";
import { addressLine, formatDate, formatMoney, formatMoneyCents, formatNumber, formatTime } from "@/lib/format";
import { useListAnimation } from "@/lib/motion";
import { can, hasRole, useSession } from "@/lib/session";
import { quantityUnit } from "@/lib/units";
import { usePictures } from "../measure/drawings";
import { QUOTE_OPTIONS_EMBED, sortOptions, type QuoteOptionRow } from "../quotes/options";
import { SendDialog } from "../quotes/SendDialog";
import { lowestOption, SIGNED } from "../roofing/flow/model";
import { VisitDialog, type VisitInput } from "../schedule/VisitDialog";
import { currentStep, estimateSums, sectionsOf, TAKEOFF_FIELDS, viewedLines, type FlowStep, type StepId, type TakeoffRow } from "./data";
import { weatherRuleText } from "./weatherText";
import { pavingQuoteTitleText } from "./quoteTitle";
import { LotSketch } from "./LotSketch";
import { CrewPicker, dayWords, depositOf, historyWords, JobLines, ProposalPreview, useClientHistory, useWhenItGoes, WhenItGoes } from "./ProjectParts";
import { MainSection, NowBand, ProjectSteps, SideBlock, SideClient, SideFacts, SideFiles, SideMoney, SidePicture, StageTrack, toneOf, TradeBody, type ProjectStepRow, type StageTone } from "./TradeParts";
import { shortDate, siteFacts, takeoffWords } from "./words";
import styles from "./paving.module.css";
import { msg, T, t } from "@/lib/i18n";
import { translateLine } from "@crewtavo/core/i18n/patterns";
import look from "./project.module.css";

export interface Line { id: string; option_id: string | null; kind: string | null; name: string; quantity: number; unit: string; unit_price: number; unit_cost: number | null; taxable: boolean; formula: string | null; service_id: string | null; optional: boolean; selected: boolean; option_group: string | null; sort: number; materials: LineMaterials | null; material_cost: number | null; parts?: unknown }
export interface Quote {
  id: string;
  number: number | null;
  title: string;
  status: string;
  subtotal: number;
  discount_amount: number;
  tax_rate: number;
  tax_amount: number;
  total: number;
  promo: TotalsPromo | null;
  /** The option shown first (once signed, the one chosen); null without options. */
  option_id: string | null;
  /** The package of the option shown, or of the estimate. */
  roof_package_id: string | null;
  priced_on_site_at: string | null;
  sent_at: string | null;
  approved_at: string | null;
  /** `method`: "manual" (marked approved in the office) or "in_person"; signed online has none. */
  approval: { name?: string; signature?: string | null; method?: string | null } | null;
  created_at?: string;
  valid_until?: string | null;
  /** The deposit asked for when it's signed: an amount, or a percent of the total (core depositFor). */
  deposit_amount?: number;
  deposit_percent?: number | null;
  /** The deposit's invoice, made as they signed when the business takes payments online. */
  deposit_invoice_id?: string | null;
  client: { id: string; display_name: string; email: string | null; phone: string | null } | null;
  property: { id: string; line1: string | null; city: string | null; region: string | null; postal_code: string | null; lat?: number | null; lng?: number | null } | null;
  lines: Line[];
  /** The options it offers, in order; none for a single estimate. */
  options: QuoteOptionRow[];
  jobs: Array<{ id: string; number: number | null; status: string; invoices?: Array<{ status: string }> }>;
}
export interface Service { id: string; name: string; preset_key: string | null; unit: string; unit_price: number; unit_cost: number | null; taxable: boolean; formula: string | null; formula_target: string; category: string | null; default_depth_in: number | null }
export const SERVICE_FIELDS = "id, name, preset_key, unit, unit_price, unit_cost, taxable, formula, formula_target, category, default_depth_in";

/** Quotes whose lines can still change. */
export const EDITABLE = ["draft", "sent", "changes_requested"];

/** A project's quote as far as its step goes. */
export interface FlowQuote {
  status: string;
  lines: readonly unknown[];
  jobs: ReadonlyArray<{ id: string; status: string }>;
}

/** What a trade's project page says and where it links. */
export interface FlowTrade<Id extends string = StepId> {
  /** Query keys and the Measure link's flag (`/measure?paving=1`). */
  id: "paving" | "roofing";
  name: string;
  path: string;
  steps: Array<FlowStep<Id>>;
  /** Where a project is: the first step not done yet. Paving's is currentStep. */
  current?: (q: FlowQuote, takeoff: TakeoffRow | null, invoices: Array<{ status: string }>) => Id | "done";
  notFound: string;
  takeoff: { empty: string; text: string; start: string; after: string; first: string };
  /** The picture of the takeoff on the proposal: "takeoff sheet", "roof report". */
  sheet: { name: string; text: string; missing: string };
}

/** The way forward a step's own section works out, for the band's green button (and a phone's action bar). */
export interface StepForward { label: string; icon: IconName; to?: string; onClick?: () => void; loading?: boolean; disabled?: boolean }

export interface TakeoffProps { takeoff: TakeoffRow; picture?: string; editLink: string | null }
/**
 * `current`: the estimate is the step the project is at, so its way forward is the page's green
 * button: it says which through `onForward` (null for none), and the band shows it.
 * `takeoff`: null for a job priced on the calculator, which has lines and nothing measured.
 */
export interface EstimateProps { quote: Quote; takeoff: TakeoffRow | null; editable: boolean; onChanged: () => void; current?: boolean; onForward?: (forward: StepForward | null) => void }

/** An amount on an estimate: whole when it is one (49 stalls, 26,380 sq ft), else to the hundredth (1.5 tons). */
export const formatAmount = (n: number) => formatNumber(n, Number.isInteger(n) || n >= 100 ? 0 : 2);

/** Glides to a step's section, or jumps there for someone who prefers less motion. */
export const scrollToStep = (id: string) => {
  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  document.getElementById(id)?.scrollIntoView({ behavior: still ? "auto" : "smooth", block: "start" });
};

/** Where the map opens for a project: its roof or lot, else a new drawing at the property. */
export function measureLinkFor(trade: Pick<FlowTrade<string>, "id">, quote: { id: string; property: { id: string } | null }, takeoff: { id: string } | null): string {
  return takeoff
    ? `/measure?measurement=${takeoff.id}&${trade.id}=1`
    : `/measure?${new URLSearchParams({ quote: quote.id, [trade.id]: "1", ...(quote.property ? { property: quote.property.id } : {}) })}`;
}

/** Opened at a step (#estimate from the map): scroll to it once the page is there, not again on every refresh. */
export function useScrollToHash(ready: boolean) {
  const location = useLocation();
  const scrolledTo = useRef<string | null>(null);
  useEffect(() => {
    if (!ready || !location.hash || scrolledTo.current === location.hash) return;
    scrolledTo.current = location.hash;
    scrollToStep(location.hash.slice(1));
  }, [ready, location.hash]);
}

export interface FlowInvoice { id: string; number: number | null; kind: string; status: string; total: number; balance_due: number }

/** A project's job's invoices (for the people who see invoices). */
export function useJobInvoices(job: { id: string } | null, enabled: boolean) {
  return useQuery({
    queryKey: ["job", job?.id, "invoices"],
    enabled: Boolean(job && enabled),
    queryFn: async () => unwrap(await supabase().from("invoices").select("id, number, kind, status, total, balance_due").eq("job_id", job!.id).order("number")) as FlowInvoice[],
  });
}

/** A phone's width, where the page's buttons go to the action bar at the foot (base.css .hide-mobile). */
const PHONE = "(max-width: 900px)";
function usePhone() {
  return useSyncExternalStore(
    (on) => {
      const list = window.matchMedia(PHONE);
      list.addEventListener("change", on);
      return () => list.removeEventListener("change", on);
    },
    () => window.matchMedia(PHONE).matches,
  );
}

const SETTLED = ["paid", "void", "written_off"];
type ProjectTakeoff = TakeoffRow & { geojson?: unknown };

export function ProjectFlow({ trade, takeoffView, estimateView }: { trade: FlowTrade; takeoffView: (props: TakeoffProps) => ReactNode; estimateView: (props: EstimateProps) => ReactNode }) {
  const { id = "" } = useParams();
  const session = useSession();
  const { company } = session;
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const phone = usePhone();
  const canSell = hasRole(session, "admin", "office", "estimator");
  const seesInvoices = hasRole(session, "admin", "office");
  // Billing is the office's (POST /jobs/:id/invoice), and booking a crew's day needs the schedule.
  const canBill = seesInvoices && can(session, "invoices");
  const canSchedule = canSell && can(session, "schedule");

  const project = useQuery({
    queryKey: [`${trade.id}-project`, id],
    queryFn: async () => {
      const db = supabase();
      const [quote, takeoff] = await Promise.all([
        db
          .from("quotes")
          .select(
            `id, number, title, status, subtotal, discount_amount, tax_rate, tax_amount, total, promo:promo_codes(kind, value), option_id, roof_package_id, priced_on_site_at, sent_at, approved_at, approval, created_at, valid_until, deposit_amount, deposit_percent, deposit_invoice_id, client:clients(id, display_name, email, phone), property:properties(id, line1, city, region, postal_code, lat, lng), lines:quote_line_items(id, option_id, kind, name, quantity, unit, unit_price, unit_cost, taxable, formula, service_id, optional, selected, option_group, sort, materials, material_cost, parts), ${QUOTE_OPTIONS_EMBED}, jobs!jobs_company_id_quote_id_fkey(id, number, status, invoices!invoices_company_id_job_id_fkey(status))`,
          )
          .eq("id", id)
          .maybeSingle(),
        db.from("measurements").select(`${TAKEOFF_FIELDS}, geojson`).eq("quote_id", id).order("updated_at", { ascending: false }).limit(1).maybeSingle(),
      ]);
      const q = unwrap(quote) as unknown as Quote | null;
      if (!q) throw new Error(t(trade.notFound));
      q.lines.sort((a, b) => a.sort - b.sort);
      return { quote: { ...q, options: sortOptions(q.options ?? []) }, takeoff: (unwrap(takeoff) ?? null) as ProjectTakeoff | null };
    },
  });
  const job = project.data?.quote.jobs[0] ?? null;
  const invoices = useJobInvoices(job, seesInvoices);
  const pictures = usePictures([project.data?.takeoff?.snapshot_path]);
  const preview = useMutation({
    mutationFn: () => api.get<{ link: string }>(`/quotes/${id}/link`),
    onSuccess: ({ link }) => window.open(link, "_blank", "noopener"),
  });
  const client = useClientHistory(project.data?.quote.client?.id ?? null, seesInvoices);
  const [sending, setSending] = useState(false);
  const [opened, setOpened] = useState<StepId | null>(null);
  const [forward, setForward] = useState<StepForward | null>(null);
  const [visit, setVisit] = useState<VisitInput | null>(null);

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: [`${trade.id}-project`, id] });
    queryClient.invalidateQueries({ queryKey: [`${trade.id}-projects`, company.id] });
    queryClient.invalidateQueries({ queryKey: ["quote", id] });
  };
  const convert = useMutation({
    meta: { success: t("Job created"), tone: "job" },
    mutationFn: () => api.post<{ job_id: string }>(`/quotes/${id}/convert`),
  });
  const bill = useMutation({
    meta: { success: t("Deposit invoice created"), tone: "invoice" },
    mutationFn: async (amount: number) => {
      const jobId = job?.id ?? (await api.post<{ job_id: string }>(`/quotes/${id}/convert`)).job_id;
      return (await api.post<{ invoice_id: string }>(`/jobs/${jobId}/invoice`, { kind: "deposit", amount })).invoice_id;
    },
    onSuccess: (invoiceId) => {
      refresh();
      navigate(`/invoices/${invoiceId}`);
    },
    // The job may have been made before the invoice failed.
    onError: refresh,
  });

  const q = project.data?.quote ?? null;
  const takeoff = project.data?.takeoff ?? null;
  const flow = q ? stepsFor(trade.steps, (trade.current ?? currentStep)(q, takeoff, invoices.data ?? []), seesInvoices) : null;
  const step = flow?.step ?? "done";
  const when = useWhenItGoes(q ?? EMPTY_QUOTE, Boolean(q) && step === "schedule" && q!.status === "approved", canSchedule);
  // Where the main column has each step's own section; the rest open in "The project".
  const inMain = new Set<StepId>(step === "proposal" ? ["estimate", "proposal"] : step === "done" ? [] : [step]);

  // Opened at a step (#estimate from the map): scroll to its section, or open its line in "The project".
  const hashed = useRef<string | null>(null);
  const hashStep = location.hash.slice(1) as StepId;
  // A step that's a line in "The project" rather than a section of the main column.
  const hashInRows = !inMain.has(hashStep) && trade.steps.some((s) => s.id === hashStep);
  const loaded = Boolean(q);
  useEffect(() => {
    if (!loaded || !hashStep || hashed.current === hashStep) return;
    hashed.current = hashStep;
    if (!hashInRows) return scrollToStep(hashStep);
    setOpened(hashStep);
    requestAnimationFrame(() => scrollToStep(`step-${hashStep}`));
  }, [loaded, hashStep, hashInRows]);

  if (project.isPending) return <DetailSkeleton />;
  if (project.error || !q || !flow) {
    return (
      <>
        <BackLink to={trade.path}>{t(trade.name)}</BackLink>
        <ErrorState error={project.error} onRetry={() => project.refetch()} />
      </>
    );
  }
  const { steps } = flow;
  const measureLink = measureLinkFor(trade, q, takeoff);
  const editable = canSell && EDITABLE.includes(q.status);
  const signed = SIGNED.includes(q.status);
  // Not chosen yet: from its cheapest option. Once signed, the total is the one chosen.
  const from = q.options.length && !signed ? lowestOption(q) : null;
  const sections = sectionsOf(takeoff);
  const asphalt = takeoff ? pavingQuantities(sections).asphalt_sqft ?? 0 : 0;
  const area = asphalt || Number(takeoff?.total_area_sqft ?? 0);
  // Priced on the calculator: there are lines, and no takeoff was needed for them.
  const unmeasured = !takeoff && q.lines.length > 0;
  const picture = takeoff?.snapshot_path ? pictures.data?.[takeoff.snapshot_path] : undefined;
  const sums = estimateSums(q, q.option_id);
  const keeps = sums.costKnown && sums.price > 0 && sums.margin !== null ? Math.round(sums.margin) : null;
  const who = q.client?.display_name ?? t("The client");
  const deposit = depositOf(q);
  const depositBilled = Boolean(q.deposit_invoice_id) || (invoices.data ?? []).some((i) => (i.kind === "deposit" || i.kind === "standard") && i.status !== "void");
  const owed = (invoices.data ?? []).filter((i) => !SETTLED.includes(i.status));
  const priceWords = from !== null ? t("From {amount}", { amount: formatMoney(from) }) : formatMoney(sums.price);
  const linesWords = q.options.length
    ? t.plural(q.options.length, { one: "{count} option, from {amount}", other: "{count} options, from {amount}" }, { amount: formatMoney(from ?? sums.price) })
    : t.plural(q.lines.length, { one: "{count} line · {amount}", other: "{count} lines · {amount}" }, { amount: formatMoney(sums.price) });
  const openStep = (s: StepId) => {
    if (inMain.has(s)) return scrollToStep(s);
    setOpened(s);
    requestAnimationFrame(() => scrollToStep(`step-${s}`));
  };

  // Makes the job, then puts it on the day and crew picked (the visit dialog books it); the job's page after.
  const schedule = async () => {
    let jobId = job?.id;
    try {
      jobId ??= (await convert.mutateAsync()).job_id;
    } catch {
      return; // The mutation says what went wrong.
    }
    refresh();
    setVisit({ job_id: jobId, property_id: q.property?.id ?? null, title: q.title, kind: "job", scheduled_on: when.day, crew_id: when.crew?.id ?? null });
  };
  const makeJob = () =>
    convert.mutate(undefined, {
      onSuccess: (res) => {
        refresh();
        navigate(`/jobs/${res.job_id}`);
      },
    });

  /* The steps' notes under the track: what each came to, or what it will be. */
  const notes: Partial<Record<StepId, ReactNode>> = {
    takeoff: takeoff ? (area > 0 ? t("{date} · {area} sq ft", { date: shortDate(takeoff.updated_at), area: formatNumber(area) }) : shortDate(takeoff.updated_at)) : unmeasured ? t("Priced without one") : t("Measure the lot"),
    estimate: q.lines.length ? (step === "estimate" ? t("{price} so far", { price: priceWords }) : priceWords) : step === "estimate" ? t("Not priced yet") : t("From the takeoff"),
    proposal: signed
      ? (q.approved_at ? t("{word} {date}", { word: yesWord(q), date: shortDate(q.approved_at) }) : yesWord(q))
      : q.status === "sent"
        ? (q.sent_at ? t("Sent {date}", { date: shortDate(q.sent_at), context: "proposal" }) : t("Sent", { context: "proposal" }))
        : q.status === "changes_requested"
          ? t("Changes asked for")
          : q.status === "lost"
            ? t("Marked lost")
            : step === "proposal"
              ? t("Ready to send", { context: "proposal" })
              : t("Not sent yet"),
    schedule: job ? jobNumber(job.number) : step === "schedule" ? (when.day ? dayWords(when.day) : t("Pick a day")) : t("A crew and a day"),
    invoice: owed.length
      ? t("{amount} owed", { amount: formatMoney(owed.reduce((total, i) => total + Number(i.balance_due), 0)) })
      : step === "done"
        ? statusText("invoice", "paid")
        : deposit.amount > 0 && !depositBilled
          ? t("Deposit {amount} not billed", { amount: formatMoney(deposit.amount) })
          : deposit.amount > 0
            ? t("The rest when done")
            : t("When it's done"),
  };

  /* Where it stands: one sentence, a quieter line, and the way forward (the green button last). */
  const send = canSell && q.lines.length > 0 && !signed && q.status !== "lost" && q.status !== "archived";
  const previewButton = canSell && q.lines.length > 0 && (
    <Button key="preview" icon="eye" loading={preview.isPending} onClick={() => preview.mutate()}>{t("Preview")}</Button>
  );
  const sendButton = send && (
    <Button key="send" variant="primary" icon="send" onClick={() => setSending(true)}>{q.status === "draft" ? t("Send the proposal") : t("Send it again")}</Button>
  );
  const band = ((): { tone: StageTone; title: ReactNode; text?: ReactNode; actions: ReactNode[] } | null => {
    if (step === "takeoff") {
      return {
        tone: toneOf("takeoff"),
        title: t("Measure the lot on the aerial to price it."),
        text: t(trade.takeoff.text),
        actions: [canSell && <Link key="map" className="btn btn-primary" to={measureLink}><Icon name="area" size={16} />{t(trade.takeoff.start)}</Link>],
      };
    }
    if (step === "estimate") {
      const measured = takeoff ? takeoffWords(sections, Number(takeoff.total_area_sqft)) : "";
      return {
        tone: toneOf("estimate"),
        title: measured ? t("The takeoff has {measured}. Price it next.", { measured }) : t("Price it next."),
        text: editable ? t("Add what your price list prices from the takeoff, or price the asphalt on the calculator; each comes onto the estimate as a line.") : t("The office prices it from the takeoff."),
        actions: [
          forward &&
            (forward.to ? (
              <Link key="fwd" className="btn btn-primary" to={forward.to}><Icon name={forward.icon} size={16} />{forward.label}</Link>
            ) : (
              <Button key="fwd" variant="primary" icon={forward.icon} loading={forward.loading} disabled={forward.disabled} onClick={forward.onClick}>{forward.label}</Button>
            )),
        ],
      };
    }
    if (step === "proposal") {
      if (q.status === "lost") return null; // The callout says it.
      if (q.status === "archived") return { tone: toneOf("proposal"), title: t("This proposal is archived."), text: t("Nothing here needs doing."), actions: [] };
      if (q.status === "sent") {
        return {
          tone: toneOf("proposal"),
          title: q.sent_at ? t("Sent to {who} on {date}. Waiting on them to sign.", { who, date: shortDate(q.sent_at) }) : t("Sent to {who}. Waiting on them to sign.", { who }),
          text: t("They read it and sign online from the link. Send it again if they can't find it."),
          actions: [previewButton, sendButton],
        };
      }
      if (q.status === "changes_requested") {
        return { tone: toneOf("proposal"), title: t("{who} asked for changes.", { who }), text: t("What they asked is on the quote. Change the estimate below, then send it again."), actions: [previewButton, sendButton] };
      }
      const title = from !== null
        ? t("Priced from {amount}, with {count} options. Look it over, then send the proposal.", { amount: formatMoney(from), count: q.options.length })
        : takeoff
          ? t("Priced at {amount} from the takeoff. Look it over, then send the proposal.", { amount: formatMoney(sums.price) })
          : t("Priced at {amount}. Look it over, then send the proposal.", { amount: formatMoney(sums.price) });
      return {
        tone: toneOf("proposal"),
        title,
        text: keeps !== null ? t("{who} gets a link to read it and sign online. It keeps {keeps}% after costs.", { who, keeps }) : t("{who} gets a link to read it and sign online.", { who }),
        actions: [previewButton, sendButton],
      };
    }
    if (step === "schedule") {
      const manual = q.approval?.method === "manual";
      const depositText = depositSentence(deposit, depositBilled, canBill);
      const billButton = deposit.amount > 0 && canBill && !depositBilled && (job ? invoices.data !== undefined : true) && (
        <Button key="bill" icon="invoice" loading={bill.isPending} disabled={convert.isPending} onClick={() => bill.mutate(deposit.amount)}>{t("Bill the deposit")}</Button>
      );
      const go =
        q.status === "approved" && canSchedule && when.day ? (
          <Button key="go" variant="primary" icon="calendar" loading={convert.isPending} disabled={bill.isPending} onClick={() => void schedule()}>{t("Schedule {day}", { day: dayWords(when.day) })}</Button>
        ) : (
          canSell && <Button key="go" variant="primary" icon="job" loading={convert.isPending} disabled={bill.isPending || !q.lines.length} onClick={makeJob}>{t("Create the job")}</Button>
        );
      return {
        tone: toneOf("schedule"),
        title:
          q.status === "approved"
            ? manual
              ? t("{who} said yes to {amount}. Put it on a crew's day.", { who, amount: formatMoneyCents(q.total) })
              : t("{who} signed for {amount}. Put it on a crew's day.", { who, amount: formatMoneyCents(q.total) })
            : manual
              ? t("It's approved. Make the job next.")
              : t("It's signed. Make the job next."),
        text: [approvalSentence(q, company.timezone), depositText].filter(Boolean).join(" ") || t("The estimate's lines become the job's scope."),
        actions: [billButton, go],
      };
    }
    if (step === "invoice" && job) {
      const total = owed.reduce((t, i) => t + Number(i.balance_due), 0);
      const create = (
        <Link key="inv" className={cx("btn", !owed.length && "btn-primary")} to={`/jobs/${job.id}?invoice=1`}><Icon name="invoice" size={16} />{invoices.data?.length ? t("Create another invoice") : t("Create an invoice")}</Link>
      );
      return {
        tone: toneOf("invoice"),
        title: owed.length
          ? t.plural(owed.length, { one: "{amount} is still owed on {count} invoice.", other: "{amount} is still owed on {count} invoices." }, { amount: formatMoneyCents(total) })
          : job.status === "requires_invoicing"
            ? t("Job #{number} is finished. Bill {client} for it.", { number: job.number, client: q.client?.display_name ?? t("the client") })
            : t("Job #{number} is made. Bill it as the work gets done.", { number: job.number }),
        text: !owed.length && deposit.amount > 0 && !depositBilled ? t("The {amount} deposit isn't billed yet. Deposit, progress or final: clients pay online from their link.", { amount: formatMoneyCents(deposit.amount) }) : t("Deposit, progress or final: clients pay online from their link."),
        actions: [<Link key="job" className="btn" to={`/jobs/${job.id}`}><Icon name="job" size={16} />{t("Open the job")}</Link>, create],
      };
    }
    return {
      tone: seesInvoices ? toneOf("invoice") : toneOf("schedule"),
      title: seesInvoices ? t("Billed and paid. Nothing is left to do on this project.") : job ? t("Job #{number} is made. Nothing is left to do here.", { number: job.number }) : t("It's signed. Nothing is left to do here."),
      actions: job ? [<Link key="job" className="btn" to={`/jobs/${job.id}`}><Icon name="job" size={16} />{t("Open the job")}</Link>] : [],
    };
  })();
  const bandActions = (band?.actions ?? []).filter(Boolean);

  /* The main column: the step it's at. */
  const estimateBody = (current: boolean) =>
    !takeoff && !unmeasured ? <p className="paving-step-note">{t(trade.takeoff.first)}</p> : estimateView({ quote: q, takeoff, editable, onChanged: refresh, current, onForward: current ? setForward : undefined });
  const main: ReactNode[] = [];
  if (step === "takeoff") {
    main.push(
      <MainSection key="takeoff" id="takeoff" title={t("Takeoff", { context: "paving" })} sub={t("The lot on the aerial: its asphalt, striping, stalls and cracks.")}>
        <TakeoffEmpty trade={trade} measureLink={null} />
      </MainSection>,
    );
  }
  if (step === "estimate" || step === "proposal") {
    main.push(
      <MainSection key="estimate" id="estimate" title={t("Estimate")} sub={takeoff ? t("Each amount comes from the takeoff; change one and the takeoff stays as drawn.") : t("Priced on the calculator.")}>
        {estimateBody(step === "estimate")}
      </MainSection>,
    );
  }
  if (step === "proposal" && q.lines.length > 0) {
    main.push(
      <MainSection key="proposal" id="proposal" title={t("What {who} will see", { who })} action={<Link to={`/quotes/${q.id}`}>{t("Adjust on the quote")}</Link>}>
        <ProposalPreview quote={q} takeoff={takeoff} sheet={trade.sheet} canSell={canSell} picture={picture} onChanged={refresh} />
      </MainSection>,
    );
  }
  if (step === "schedule") {
    const rules = when.forecast && when.rules.length ? when.rules.map(weatherRuleText).join("; ") : null;
    main.push(
      <MainSection key="schedule" id="schedule" title={t("When it can go down")} sub={rules ?? t("{crew}'s next days", { crew: when.crew?.name ?? t("The crew") })} action={<CrewPicker when={when} />}>
        {q.status === "approved" ? (
          <WhenItGoes when={when} footer={canSell && <button type="button" className={look.linkButton} disabled={convert.isPending} onClick={makeJob}>{t("Make the job without a day")}</button>} />
        ) : (
          <Schedule quote={q} job={job} canSell={canSell} onChanged={refresh} />
        )}
      </MainSection>,
      <MainSection key="job" title={t("The job it becomes")} sub={q.options.length ? t("The shared lines and the option they chose become the crew's scope.") : t("Every line on the estimate becomes the crew's scope.")}>
        <JobLines quote={q} />
      </MainSection>,
    );
  }
  if (step === "invoice") {
    main.push(
      <MainSection key="invoice" id="invoice" title={t("Invoice")}>
        <InvoiceStepBody job={job} invoices={invoices.data} primary={false} />
      </MainSection>,
    );
  }

  /* "The project": every step on a line; the others open in place. */
  const rows: Partial<Record<StepId, ProjectStepRow>> = {
    takeoff: {
      what: takeoff ? takeoffWords(sections, Number(takeoff.total_area_sqft)) || t("{amount} sq ft measured", { amount: formatNumber(takeoff.total_area_sqft) }) : unmeasured ? t("Priced on the calculator, so it didn't need one") : t("Not measured yet"),
      when: takeoff ? shortDate(takeoff.updated_at) : undefined,
      action: canSell && (takeoff ? <Link to={measureLink}>{t("Edit the takeoff")}</Link> : unmeasured ? <Link to={measureLink}>{t(trade.takeoff.start)}</Link> : null),
      body: takeoff ? takeoffView({ takeoff, picture, editLink: canSell ? measureLink : null }) : undefined,
    },
    estimate: {
      what: q.lines.length ? linesWords : t("Not priced yet"),
      action: q.lines.length > 0 && <Link to={`/quotes/${q.id}`}>{t("Adjust on the quote")}</Link>,
      body: inMain.has("estimate") ? undefined : estimateBody(false),
    },
    proposal: {
      what: proposalStatus(q),
      when: signed ? shortDate(q.approved_at) : q.sent_at ? shortDate(q.sent_at) : undefined,
      action: canSell && q.lines.length > 0 && <button type="button" className={look.linkButton} disabled={preview.isPending} onClick={() => preview.mutate()}>{t("Preview")}</button>,
      body: inMain.has("proposal") ? undefined : q.lines.length ? <Proposal quote={q} takeoff={takeoff} sheet={trade.sheet} canSell={canSell} onChanged={refresh} preview={() => preview.mutate()} previewing={preview.isPending} /> : <p className="paving-step-note">{t("Price the estimate first; the proposal shows its lines.")}</p>,
    },
    schedule: {
      what: job ? <>{jobNumber(job.number)} · {statusText("job", job.status)}</> : signed ? t("{word}, ready for a crew's day", { word: yesWord(q) }) : t("After it's signed"),
      action: job && <Link to={`/jobs/${job.id}`}>{t("Open the job")}</Link>,
      body: inMain.has("schedule") ? undefined : <Schedule quote={q} job={job} canSell={canSell} onChanged={refresh} />,
    },
    invoice: {
      what: invoiceStatus(job, invoices.data),
      body: <InvoiceStepBody job={job} invoices={invoices.data} primary={step === "invoice"} />,
    },
  };

  /* The side: the lot, what it measured, the money, the client and the files. */
  const cuts = new Set(sections.filter((s) => s.kind === "Cutout" && s.feature_id).map((s) => String(s.feature_id)));
  const facts = siteFacts(sections);
  // "Open the map" is laid over the picture here: SidePicture's own sizes every svg in it to the picture's width, its icon too.
  const lotPicture = takeoff && (
    <div className={look.picWrap}>
      <SidePicture src={picture} alt={t("The lot as drawn for {title}", { title: pavingQuoteTitleText(q.title) })} tag={t("Takeoff · {date}", { date: shortDate(takeoff.updated_at) })}>
        {takeoff.geojson ? <LotSketch geojson={takeoff.geojson} cuts={cuts} label={t("The lot as drawn: {measured}", { measured: takeoffWords(sections, Number(takeoff.total_area_sqft)) })} caption={area > 0 ? t("{amount} sq ft", { amount: formatNumber(area) }) : null} /> : undefined}
      </SidePicture>
      {canSell && <Link className={look.openMap} to={measureLink}><Icon name="map" size={14} />{t("Open the map")}</Link>}
    </div>
  );
  // On a phone the project leads with the band, the lot and the step's work; the rest of the side follows them.
  const side = (
    <>
      {takeoff && (
        <SideBlock>
          {!phone && lotPicture}
          <SideFacts rows={facts.length ? facts : [{ label: t("Measured"), value: t("{amount} sq ft", { amount: formatNumber(takeoff.total_area_sqft) }) }]} label={t("What the takeoff measured")} />
        </SideBlock>
      )}
      {q.lines.length > 0 && (
        <SideBlock title={signed ? yesWord(q) : t("Estimate")}>
          <SideMoney
            amount={signed ? formatMoneyCents(q.total) : from !== null ? formatMoney(from) : formatMoneyCents(sums.price)}
            suffix={signed ? t("with tax") : from !== null ? t("the lowest option, before tax") : t("before tax")}
            cost={sums.costKnown && sums.price > 0 ? { cost: sums.cost, keeps: sums.profit, costText: formatMoney(sums.cost), keepsText: formatMoney(sums.profit), pct: keeps } : null}
            note={!sums.costKnown ? t("Add costs to your services in the price list to see what it keeps.") : undefined}
          />
          {signed && deposit.amount > 0 && (
            // What's billed when: the deposit, then the rest when the job's done.
            <div className={look.split}>
              <div className={look.splitBar} role="img" aria-label={depositAria(deposit.amount, depositBilled, Math.max(Number(q.total) - deposit.amount, 0))}>
                <i style={{ flexGrow: deposit.amount, background: "var(--invoice)" }} />
                <i style={{ flexGrow: Math.max(Number(q.total) - deposit.amount, 0), background: "var(--fill-3)" }} />
              </div>
              <p className={look.splitKeys}>
                <span><i style={{ background: "var(--invoice)" }} />{deposit.percent ? t("Deposit ({percent}%)", { percent: formatNumber(deposit.percent) }) : t("Deposit")} <b>{formatMoneyCents(deposit.amount)}</b> {depositBilled ? t("billed") : t("to bill")}</span>
                <span><i style={{ background: "var(--fill-3)" }} />{t("When done")} <b>{formatMoneyCents(Math.max(Number(q.total) - deposit.amount, 0))}</b></span>
              </p>
            </div>
          )}
        </SideBlock>
      )}
      {q.client && (
        <SideBlock title={t("Client")}>
          <SideClient
            name={q.client.display_name}
            to={`/clients/${q.client.id}`}
            sub={historyWords(client.data) ?? undefined}
            rows={[
              q.property && { label: t("Property"), value: addressLine(q.property) },
              q.client.phone ? { label: t("Phone"), value: <a href={`tel:${q.client.phone}`}>{q.client.phone}</a> } : null,
              q.client.email ? { label: t("Email"), value: <a href={`mailto:${q.client.email}`}>{q.client.email}</a> } : null,
            ]}
          />
        </SideBlock>
      )}
      {(picture || (canSell && q.lines.length > 0) || job) && (
        <SideBlock title={t("Files")}>
          <SideFiles
            files={[
              picture ? { icon: "image", name: t("Takeoff sheet"), end: t("Picture"), href: picture } : null,
              canSell && q.lines.length > 0 && { icon: "fileText", name: signed ? (q.approval?.method === "manual" ? t("Approved proposal") : t("Signed proposal")) : q.status === "draft" ? t("Proposal draft") : t("Proposal"), end: signed && q.approved_at ? shortDate(q.approved_at) : t("Preview"), onClick: () => preview.mutate(), disabled: preview.isPending },
              job && { icon: "job", name: jobNumber(job.number), end: statusText("job", job.status), to: `/jobs/${job.id}` },
            ]}
          />
        </SideBlock>
      )}
    </>
  );

  return (
    <>
      <DetailHeader
        crumb={{ to: trade.path, label: t(trade.name) }}
        title={pavingQuoteTitleText(q.title)}
        documentTitle={pavingQuoteTitleText(q.title)}
        meta={[
          q.client && <span key="c" className={look.meta}><Icon name="user" size={14} />{q.client.display_name}</span>,
          q.property && <span key="p" className={look.meta}><Icon name="pin" size={14} />{addressLine(q.property)}</span>,
          <span key="n" className={look.meta}><Icon name="hash" size={14} />{q.number ? t("Quote {number}", { number: q.number }) : t("Draft quote")}</span>,
        ]}
        actions={<Link className="btn" to={`/quotes/${q.id}`}><Icon name="quote" size={16} />{t("Open the quote")}</Link>}
        more={
          canSell
            ? [
                { label: t("Preview the proposal"), icon: "eye", kbd: "P", disabled: !q.lines.length || preview.isPending, onSelect: () => preview.mutate() },
                { label: takeoff ? t("Edit the takeoff") : t(trade.takeoff.start), icon: "area", kbd: "M", onSelect: () => navigate(measureLink) },
                { label: t("Price on the calculator"), icon: "calculator", kbd: "C", hidden: !editable || !takeoff, onSelect: () => navigate(`/paving/calculator?quote=${q.id}`) },
                { separator: true },
                { label: t("Open the client"), icon: "user", hidden: !q.client, onSelect: () => navigate(`/clients/${q.client!.id}`) },
              ]
            : undefined
        }
      />

      <StageTrack steps={steps} step={step} notes={notes} onOpen={openStep} />
      {/* Quiet, like a lost quote everywhere else: nothing here needs doing. */}
      {q.status === "lost" && <div className={cx("callout", look.lost)} role="status"><Icon name="info" size={16} /><span className="grow">{t("This proposal was marked lost.")}</span></div>}
      {band && (
        <NowBand tone={band.tone} title={band.title} actions={!phone && bandActions.length ? bandActions : undefined}>
          {band.text}
        </NowBand>
      )}

      <TradeBody side={side} sideFirst={!phone}>
        {phone && lotPicture}
        {main}
        <ProjectSteps steps={steps} step={step} rows={rows} open={opened} onToggle={setOpened} />
      </TradeBody>

      {phone && bandActions.length > 0 && <ActionBar label={t("Next step")}>{bandActions}</ActionBar>}
      {sending && <SendDialog kind="quote" id={q.id} number={q.number} email={q.client?.email ?? null} phone={q.client?.phone ?? null} onClose={() => setSending(false)} onSent={() => { setSending(false); refresh(); }} />}
      {visit && (
        <VisitDialog
          visit={visit}
          onClose={() => {
            const jobId = visit.job_id;
            setVisit(null);
            refresh();
            if (jobId) navigate(`/jobs/${jobId}`);
          }}
          onSaved={refresh}
        />
      )}
    </>
  );
}

/** For the hooks a page calls before its project has loaded. */
const EMPTY_QUOTE: Quote = {
  id: "",
  number: null,
  title: "",
  status: "draft",
  subtotal: 0,
  discount_amount: 0,
  tax_rate: 0,
  tax_amount: 0,
  total: 0,
  promo: null,
  option_id: null,
  roof_package_id: null,
  priced_on_site_at: null,
  sent_at: null,
  approved_at: null,
  approval: null,
  client: null,
  property: null,
  lines: [],
  options: [],
  jobs: [],
};

/**
 * The steps someone is shown, and the one they're at. Billing is the office's: someone who can't see
 * invoices has no invoice step, so their last one is the job and a project past it reads done.
 */
export function stepsFor<Id extends string>(steps: ReadonlyArray<FlowStep<Id>>, step: Id | "done", seesInvoices: boolean): { steps: ReadonlyArray<FlowStep<Id>>; step: Id | "done" } {
  if (seesInvoices) return { steps, step };
  return { steps: steps.filter((s) => s.id !== "invoice"), step: step === "invoice" ? "done" : step };
}

/**
 * The steps under the title, on a hairline above and below (App-Paving.dc.html): a check for each one
 * done, the one it's at numbered in ink, the rest quiet. Each goes to its section. A phone scrolls them.
 */
export function FlowProgress<Id extends string>({ steps, step }: { steps: ReadonlyArray<FlowStep<Id>>; step: Id | "done" }) {
  const list = useRef<HTMLOListElement>(null);
  // Scrolled along, its left edge fades, so a step cut off there doesn't read as a stray mark.
  const edge = () => list.current?.toggleAttribute("data-scrolled", list.current.scrollLeft > 2);
  // A phone scrolls the strip sideways: bring the step it's at into view, the one done before it
  // first, without moving the page.
  useEffect(() => {
    const ol = list.current;
    const current = ol?.querySelector<HTMLElement>('[data-state="current"]');
    if (!ol || !current || ol.scrollWidth <= ol.clientWidth) return;
    const lead = (current.previousElementSibling as HTMLElement | null) ?? current;
    const from = ol.getBoundingClientRect().left + parseFloat(getComputedStyle(ol).paddingLeft || "0");
    // The step before it starts just past the faded edge (features.css), so it reads whole.
    ol.scrollLeft += lead.getBoundingClientRect().left - from - 28;
    ol.toggleAttribute("data-scrolled", ol.scrollLeft > 2);
  }, [step]);
  return (
    <ol ref={list} className="paving-progress" aria-label={t("Where this project is")} onScroll={edge}>
      {steps.map((s, i) => {
        const done = step === "done" || steps.findIndex((x) => x.id === step) > i;
        return (
          <li key={s.id} data-state={done ? "done" : s.id === step ? "current" : "todo"}>
            <a href={`#${s.id}`} aria-current={s.id === step ? "step" : undefined} onClick={(e) => { e.preventDefault(); scrollToStep(s.id); }}>
              <span className="paving-progress-dot" data-done={done || undefined}>{done ? <Icon name="check" size={12} bold /> : i + 1}</span>
              <span className="paving-progress-label">{t(s.label)}{done && <span className="sr-only"> {t("(done)")}</span>}</span>
            </a>
            {i < steps.length - 1 && <span className="paving-progress-chevron" aria-hidden="true"><Icon name="chevronRight" size={14} /></span>}
          </li>
        );
      })}
    </ol>
  );
}

/** The first step before anything's measured: one line saying what to do, and the way to the map. */
export function TakeoffEmpty({ trade, measureLink, primary }: { trade: Pick<FlowTrade<string>, "takeoff">; measureLink: string | null; primary?: boolean }) {
  return (
    <EmptyState inline icon="area" title={t(trade.takeoff.empty)} action={measureLink && <Link className={cx("btn", primary && "btn-primary")} to={measureLink}><Icon name="area" size={16} />{t(trade.takeoff.start)}</Link>}>
      {t(trade.takeoff.text)}
    </EmptyState>
  );
}

/** "2 invoices", "Not billed yet", "After the job". */
export const invoiceStatus = (job: unknown, invoices: readonly unknown[] | undefined) =>
  invoices?.length ? t.plural(invoices.length, { one: "{count} invoice", other: "{count} invoices" }, { count: invoices.length }) : job ? t("Not billed yet") : t("After the job");

/** The invoice step: the job's invoices, then one way to make the next. `primary`: the step the project is at, so it's the green button. Shown to those who see invoices. */
export function InvoiceStepBody({ job, invoices, primary }: { job: { id: string } | null; invoices: FlowInvoice[] | undefined; primary?: boolean }) {
  if (!job) return <p className="paving-step-note">{t("Bill the deposit and the rest once there's a job.")}</p>;
  return (
    <div className="paving-step-body">
      {invoices && invoices.length > 0 && (
        <RelatedList label={t("Invoices")}>
          {invoices.map((inv) => (
            <RelatedRow
              key={inv.id}
              to={`/invoices/${inv.id}`}
              lead={<span className="rel-icon"><Icon name="invoice" size={15} /></span>}
              title={t("Invoice #{number}", { number: inv.number })}
              detail={inv.kind !== "standard" ? flowInvoiceKindText(inv.kind) : undefined}
              end={<><EntityStatus kind="invoice" status={inv.status} /><b>{formatMoneyCents(inv.total)}</b></>}
            />
          ))}
        </RelatedList>
      )}
      <div className="paving-step-foot">
        <Link className={cx("btn btn-sm", primary && "btn-primary")} to={`/jobs/${job.id}?invoice=1`}><Icon name="invoice" size={14} />{invoices?.length ? t("Create another invoice") : t("Create an invoice")}</Link>
        <span className="paving-step-note">{t("Deposit, progress or final: clients pay online from their link.")}</span>
      </div>
    </div>
  );
}

/** An invoice kind in this list, keeping the enum's lowercase English while translating it. */
const FLOW_INVOICE_KINDS: Record<string, string> = { deposit: msg("deposit"), progress: msg("progress"), retainage: msg("retainage"), visits: msg("visits") };
const flowInvoiceKindText = (kind: string) => (FLOW_INVOICE_KINDS[kind] ? t(FLOW_INVOICE_KINDS[kind]) : kind);

/** A job's number as it reads everywhere: "Job #12". */
const jobNumber = (number: number | null) => t("Job #{number}", { number: number ?? "" });

/** The deposit/rest split's accessible label. */
function depositAria(depositAmount: number, billed: boolean, rest: number): string {
  const amount = formatMoneyCents(depositAmount);
  const restText = formatMoneyCents(rest);
  return billed
    ? t("Deposit {amount} billed, {rest} when it's done", { amount, rest: restText })
    : t("Deposit {amount} to bill, {rest} when it's done", { amount, rest: restText });
}

/** The deposit's sentence on the schedule band. */
function depositSentence(deposit: { amount: number; percent: number | null }, billed: boolean, canBill: boolean): string {
  if (!(deposit.amount > 0)) return "";
  const amount = formatMoneyCents(deposit.amount);
  if (billed) return t("The deposit, {amount}, is billed.", { amount });
  if (deposit.percent) {
    const percent = formatNumber(deposit.percent);
    return canBill ? t("The {percent}% deposit, {amount}, is billed when you say.", { percent, amount }) : t("The {percent}% deposit, {amount}, isn't billed yet.", { percent, amount });
  }
  return canBill ? t("The deposit, {amount}, is billed when you say.", { amount }) : t("The deposit, {amount}, isn't billed yet.", { amount });
}

/** How and when it was signed or approved, in one sentence; empty when nothing is known. */
function approvalSentence(q: Quote, timeZone: string): string {
  const manual = q.approval?.method === "manual";
  const signer = manual ? null : q.approval?.name;
  const at = q.approved_at ? { date: shortDate(q.approved_at), time: formatTime(q.approved_at, timeZone) } : null;
  if (manual) return at ? t("Marked approved on {date} at {time}.", { date: at.date, time: at.time }) : "";
  const online = q.approval && !q.approval.method && q.approval.signature;
  const inPerson = q.approval?.method === "in_person";
  if (signer) {
    if (inPerson) return at ? t("{signer} signed in person on {date} at {time}.", { signer, ...at }) : t("{signer} signed in person.", { signer });
    if (online) return at ? t("{signer} signed online on {date} at {time}.", { signer, ...at }) : t("{signer} signed online.", { signer });
    return at ? t("{signer} signed on {date} at {time}.", { signer, ...at }) : t("{signer} signed.", { signer });
  }
  return at ? t("Signed on {date} at {time}.", { date: at.date, time: at.time }) : "";
}

/** A yes the office marked (by phone, say) wasn't signed: it reads "Approved". */
const yesWord = (q: Pick<Quote, "approval">) => (q.approval?.method === "manual" ? t("Approved", { context: "proposal" }) : t("Signed", { context: "proposal" }));

/** The proposal's signed line in the step opened in place. */
function signedLine(quote: Quote): string {
  const date = quote.approved_at ? formatDate(quote.approved_at) : null;
  const signer = quote.approval?.name ?? null;
  if (signer && date) return t("Signed {date} by {signer}.", { date, signer });
  if (signer) return t("Signed by {signer}.", { signer });
  if (date) return t("Signed {date}.", { date });
  return t("Signed.");
}

function proposalStatus(q: Quote): string {
  if (q.status === "approved" || q.status === "converted") {
    const date = q.approved_at ? formatDate(q.approved_at) : null;
    const signer = q.approval?.name && q.approval.method !== "manual" ? q.approval.name : null;
    if (signer && date) return t("{word} {date} by {signer}", { word: yesWord(q), date, signer });
    if (signer) return t("{word} by {signer}", { word: yesWord(q), signer });
    if (date) return t("{word} {date}", { word: yesWord(q), date });
    return yesWord(q);
  }
  if (q.status === "changes_requested") return statusText("quote", q.status);
  if (q.status === "sent") return q.sent_at ? t("Sent {date}, waiting on the client", { date: formatDate(q.sent_at) }) : t("Sent, waiting on the client");
  if (q.status === "lost") return statusText("quote", q.status);
  return q.lines.length ? t("Ready to send", { context: "proposal" }) : t("After the estimate");
}

/**
 * One step's section: a 15px heading on a hairline with its number (a check once done; the step the
 * project is at, numbered in ink), where it stands in quiet words, and one quiet action on the right.
 */
export function StepCard({ id, n, title, status, done, current, action, children }: { id: string; n: number; title: string; status: string; done: boolean; current?: boolean; action?: ReactNode; children: ReactNode }) {
  return (
    <Section
      id={id}
      className={cx("paving-step-card", current && !done && "is-current")}
      title={
        <span className="paving-step-title">
          <span className="paving-progress-dot" data-done={done || undefined} data-current={(current && !done) || undefined} aria-hidden="true">{done ? <Icon name="check" size={12} bold /> : n}</span>
          {title}
        </span>
      }
      count={status}
      action={action || undefined}
    >
      {children}
    </Section>
  );
}

/**
 * The estimate's lines (Trade-Paving-Estimate): each service with where its amount came from ("From
 * the takeoff"), its amount, price and total, then before tax, tax and the total. With options, the
 * option looked at (`optionId`, called `optionLabel`) and the shared lines, priced as that option
 * (data.ts estimateSums). `onRemove` puts a quiet × on each line from the price list, so what's on the
 * estimate is listed once and taken off where it's listed; a shared line says it's on every option,
 * since taking it off takes it off them all. What it costs and keeps is beside it, in the side column.
 */
export function EstimateLines({ quote, optionId = null, optionLabel = null, onRemove, busy }: { quote: Quote; optionId?: string | null; optionLabel?: string | null; onRemove?: (line: Line) => void; busy?: boolean }) {
  const lines = viewedLines(quote.lines, optionId);
  const counted = (l: Line) => countsOn(l, optionId);
  // Materials priced at the supplier (Roofing → Materials), for the lines that count.
  const { price, total, materials, materialsPartial } = estimateSums(quote, optionId);
  // With options, the tiers are the options' own: a group of lines is just one to pick.
  const groups = optionLabels(lines, t);
  const choices = quote.options.length ? new Map([...groups.keys()].map((id) => [id, t("Pick one")])) : groups;
  const signed = quote.status === "approved" || quote.status === "converted";
  const choiceNote = (selected: boolean) => (signed ? (selected ? t("the client's pick") : t("not picked")) : selected ? t("shown first") : t("the client can pick it"));
  // Lines slide in and out as services are added above.
  const linesRef = useListAnimation<HTMLTableSectionElement>();
  const adjusted = Number(quote.discount_amount) > 0 || Boolean(quote.promo);
  return (
    <div className={styles.lines}>
      <table className={cx("table", look.estimate)}>
        <thead>
          <tr>
            <th>{t("Service")}</th>
            <th className={cx("num", look.wide)}>{t("Amount")}</th>
            <th className={cx("num", look.wide)}>{t("Price")}</th>
            <th className="num">{t("Total")}</th>
            {onRemove && <th className={look.off}><span className="sr-only">{t("Take off")}</span></th>}
          </tr>
        </thead>
        <tbody ref={linesRef}>
          {lines.map((l) => {
            const lineTotal = Number(l.quantity) * Number(l.unit_price);
            const choice = choices.get(l.id);
            const notes = [l.optional && (choice ? choiceNote(l.selected) : t("Optional")), onRemove && optionLabel && l.option_id === null && t("On every option")].filter(Boolean);
            const name = translateLine(t.locale, l.name);
            return (
              <tr key={l.id} data-optional={!counted(l) || undefined}>
                <td>
                  <span className={look.name}>{name}</span>
                  <span className={look.under}>
                    {/* A phone has no Amount column: it's here. */}
                    <span className={look.narrow}>{formatAmount(Number(l.quantity))} {quantityUnit(l.unit, Number(l.quantity))}</span>
                    {l.formula && <span className={look.src}>{t("From the takeoff")}</span>}
                    {choice && <span className="tag">{choice}</span>}
                    {notes.length > 0 && <span>{notes.join(" · ")}</span>}
                  </span>
                </td>
                <td className={cx("num nowrap", look.wide)}>{formatAmount(Number(l.quantity))} {quantityUnit(l.unit, Number(l.quantity))}</td>
                <td className={cx("num nowrap", look.wide)}>{formatMoneyCents(l.unit_price)}</td>
                <td className="num strong">{formatMoneyCents(lineTotal)}</td>
                {onRemove && (
                  <td className={look.off}>
                    {l.service_id && (
                      <button type="button" className={look.x} disabled={busy} onClick={() => onRemove(l)} aria-label={t("Take {name} off {scope}", { name, scope: !optionLabel ? t("the estimate") : l.option_id === null ? t("every option") : optionLabel })} title={t("Take it off")}>
                        <Icon name="x" size={14} />
                      </button>
                    )}
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
      <dl className={cx(look.totals, onRemove && look.totalsOff)} aria-label={t("The estimate's totals")}>
        <div><dt>{t("Before tax")}</dt><dd><AnimatedNumber value={price} format={MONEY_CENTS} /></dd></div>
        <div><dt>{adjusted ? t("Tax and discount") : t("Tax")}</dt><dd>{formatMoneyCents(total - price)}</dd></div>
        <div className={look.grand}><dt>{t("Total")}</dt><dd><AnimatedNumber value={total} format={MONEY_CENTS} /></dd></div>
      </dl>
      {materials !== null && <p className="paving-step-note">{materialsPartial ? t("Materials at the supplier's prices: {amount} and more.", { amount: formatMoney(materials) }) : t("Materials at the supplier's prices: {amount}.", { amount: formatMoney(materials) })}</p>}
      {!signed && quote.options.length > 0 && optionLabel ? (
        <p className="paving-step-note">
          {choices.size > 0
            ? t("The totals are for {option}, with the choices shown first. The client chooses one of the options on the proposal, and the total follows.", { option: optionLabel })
            : t("The totals are for {option}. The client chooses one of the options on the proposal, and the total follows.", { option: optionLabel })}
        </p>
      ) : (
        choices.size > 0 && !signed && <p className="paving-step-note">{t("The totals are for the choice shown first. The client picks one on the proposal, and the total follows.")}</p>
      )}
    </div>
  );
}

function Proposal({ quote, takeoff, sheet, canSell, onChanged, preview, previewing }: { quote: Quote; takeoff: TakeoffRow | null; sheet: FlowTrade["sheet"]; canSell: boolean; onChanged: () => void; preview: () => void; previewing: boolean }) {
  const [sending, setSending] = useState(false);
  const showSheet = useMutation({
    mutationFn: async (on: boolean) => unwrap(await supabase().from("measurements").update({ show_on_quote: on, quote_id: quote.id }).eq("id", takeoff!.id)),
    onSuccess: onChanged,
  });
  const signed = quote.status === "approved" || quote.status === "converted";
  return (
    <div className="paving-step-body">
      {takeoff && (
        <label className={styles.switchRow}>
          <input type="checkbox" className="switch" checked={takeoff.show_on_quote} disabled={!canSell || showSheet.isPending || !takeoff.snapshot_path} onChange={(e) => showSheet.mutate(e.target.checked)} />
          <span className={styles.switchText}>
            <span className={styles.switchLabel}>{t("Show the {sheet} on the proposal", { sheet: t(sheet.name) })}</span>
            <span className={styles.switchHint}>{takeoff.snapshot_path ? t(sheet.text) : t(sheet.missing)}</span>
          </span>
        </label>
      )}
      {signed && quote.approval?.signature && <img src={quote.approval.signature} alt={t("Signature of {name}", { name: quote.approval.name ?? t("the client") })} className="paving-signature" />}
      {/* Opened here, it isn't the step the project is at: the band above has the green button. */}
      <div className="paving-step-foot">
        {canSell && !signed && quote.status !== "lost" && <Button size="sm" icon="send" onClick={() => setSending(true)}>{quote.status === "draft" ? t("Send the proposal") : t("Send it again")}</Button>}
        <Button size="sm" icon="eye" loading={previewing} onClick={preview}>{t("Preview")}</Button>
      </div>
      <p className="paving-step-note">
        {signed
          ? signedLine(quote)
          : quote.options.length
            ? t("The client opens it on any phone or computer, chooses one of the {count} options, picks any optional items and signs. No account needed.", { count: quote.options.length })
            : t("The client opens it on any phone or computer, picks any optional items and signs. No account needed.")}
      </p>
      {sending && <SendDialog kind="quote" id={quote.id} number={quote.number} email={quote.client?.email ?? null} phone={quote.client?.phone ?? null} onClose={() => setSending(false)} onSent={() => { setSending(false); onChanged(); }} />}
    </div>
  );
}

/** The schedule step opened in "The project": the job once there is one, else the way to make it. */
function Schedule({ quote, job, canSell, onChanged }: { quote: Quote; job: Quote["jobs"][number] | null; canSell: boolean; onChanged: () => void }) {
  const navigate = useNavigate();
  const convert = useMutation({
    meta: { success: t("Job created"), tone: "job" },
    mutationFn: () => api.post<{ job_id: string }>(`/quotes/${quote.id}/convert`),
    onSuccess: (res) => {
      onChanged();
      navigate(`/jobs/${res.job_id}`);
    },
  });
  if (job) {
    return (
      <div className="paving-step-body">
        <RelatedList label={t("Job")}>
          <RelatedRow to={`/jobs/${job.id}`} lead={<span className="rel-icon"><Icon name="job" size={15} /></span>} title={jobNumber(job.number)} end={<EntityStatus kind="job" status={job.status} />} />
        </RelatedList>
        <div className="paving-step-foot">
          <Link className="btn btn-sm" to={`/jobs/${job.id}`}><Icon name="calendar" size={14} />{t("Schedule the visits")}</Link>
          <span className="paving-step-note">{t("Put it on a crew's day; the crew app shows them the scope, checklist and photos.")}</span>
        </div>
      </div>
    );
  }
  if (!canSell) return <p className="paving-step-note">{t("The office turns it into a job once it's signed.")}</p>;
  const signed = quote.status === "approved";
  // An estimate with options becomes the job of the one they chose, so that's marked first (the quote's Mark approved asks which).
  if (!signed && quote.options.length) {
    return (
      <p className="paving-step-note">
        <T text="Usually once the client signs for the option they chose. If they said yes another way, <link>mark it approved on the quote</link> with their option, then create the job here." link={(inner) => <Link to={`/quotes/${quote.id}`}>{inner}</Link>} />
      </p>
    );
  }
  return (
    <div className="paving-step-body">
      <div className="paving-step-foot">
        <Button size="sm" icon="job" loading={convert.isPending} disabled={!quote.lines.length || quote.status === "lost"} onClick={() => convert.mutate()}>
          {t("Create the job")}
        </Button>
        <span className="paving-step-note">{signed ? t("The estimate's lines become the job's scope.") : t("Usually once the client signs. You can start it now if they said yes another way.")}</span>
      </div>
    </div>
  );
}
