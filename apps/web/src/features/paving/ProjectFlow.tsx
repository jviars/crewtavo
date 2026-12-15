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
import { weatherRuleSummary } from "@crewtavo/core/weather";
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
import { usePictures } from "../measure/drawings";
import { QUOTE_OPTIONS_EMBED, sortOptions, type QuoteOptionRow } from "../quotes/options";
import { SendDialog } from "../quotes/SendDialog";
import { lowestOption, SIGNED } from "../roofing/flow/model";
import { VisitDialog, type VisitInput } from "../schedule/VisitDialog";
import { currentStep, estimateSums, sectionsOf, TAKEOFF_FIELDS, viewedLines, type FlowStep, type StepId, type TakeoffRow } from "./data";
import { LotSketch } from "./LotSketch";
import { CrewPicker, dayWords, depositOf, historyWords, JobLines, ProposalPreview, useClientHistory, useWhenItGoes, WhenItGoes } from "./ProjectParts";
import { MainSection, NowBand, ProjectSteps, SideBlock, SideClient, SideFacts, SideFiles, SideMoney, SidePicture, StageTrack, toneOf, TradeBody, type ProjectStepRow, type StageTone } from "./TradeParts";
import { shortDate, siteFacts, takeoffWords } from "./words";
import styles from "./paving.module.css";
import { t } from "@/lib/i18n";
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
export interface Service { id: string; name: string; unit: string; unit_price: number; unit_cost: number | null; taxable: boolean; formula: string | null; formula_target: string; category: string | null; default_depth_in: number | null }
export const SERVICE_FIELDS = "id, name, unit, unit_price, unit_cost, taxable, formula, formula_target, category, default_depth_in";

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
      if (!q) throw new Error(trade.notFound);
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
    meta: { success: "Job created", tone: "job" },
    mutationFn: () => api.post<{ job_id: string }>(`/quotes/${id}/convert`),
  });
  const bill = useMutation({
    meta: { success: "Deposit invoice created", tone: "invoice" },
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
        <BackLink to={trade.path}>{trade.name}</BackLink>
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
  const who = q.client?.display_name ?? "The client";
  const deposit = depositOf(q);
  const depositBilled = Boolean(q.deposit_invoice_id) || (invoices.data ?? []).some((i) => (i.kind === "deposit" || i.kind === "standard") && i.status !== "void");
  const owed = (invoices.data ?? []).filter((i) => !SETTLED.includes(i.status));
  const priceWords = from !== null ? `From ${formatMoney(from)}` : formatMoney(sums.price);
  const linesWords = q.options.length ? `${q.options.length} options, from ${formatMoney(from ?? sums.price)}` : `${q.lines.length} ${q.lines.length === 1 ? "line" : "lines"} · ${formatMoney(sums.price)}`;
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
    takeoff: takeoff ? `${shortDate(takeoff.updated_at)}${area > 0 ? ` · ${formatNumber(area)} sq ft` : ""}` : unmeasured ? "Priced without one" : "Measure the lot",
    estimate: q.lines.length ? `${priceWords}${step === "estimate" ? " so far" : ""}` : step === "estimate" ? "Not priced yet" : "From the takeoff",
    proposal: signed
      ? `${yesWord(q)}${q.approved_at ? ` ${shortDate(q.approved_at)}` : ""}`
      : q.status === "sent"
        ? `Sent${q.sent_at ? ` ${shortDate(q.sent_at)}` : ""}`
        : q.status === "changes_requested"
          ? "Changes asked for"
          : q.status === "lost"
            ? "Marked lost"
            : step === "proposal"
              ? "Ready to send"
              : "Not sent yet",
    schedule: job ? `Job #${job.number}` : step === "schedule" ? (when.day ? dayWords(when.day) : "Pick a day") : "A crew and a day",
    invoice: owed.length
      ? `${formatMoney(owed.reduce((t, i) => t + Number(i.balance_due), 0))} owed`
      : step === "done"
        ? "Paid"
        : deposit.amount > 0 && !depositBilled
          ? `Deposit ${formatMoney(deposit.amount)} not billed`
          : deposit.amount > 0
            ? "The rest when done"
            : "When it's done",
  };

  /* Where it stands: one sentence, a quieter line, and the way forward (the green button last). */
  const send = canSell && q.lines.length > 0 && !signed && q.status !== "lost" && q.status !== "archived";
  const previewButton = canSell && q.lines.length > 0 && (
    <Button key="preview" icon="eye" loading={preview.isPending} onClick={() => preview.mutate()}>Preview</Button>
  );
  const sendButton = send && (
    <Button key="send" variant="primary" icon="send" onClick={() => setSending(true)}>{q.status === "draft" ? "Send the proposal" : "Send it again"}</Button>
  );
  const band = ((): { tone: StageTone; title: ReactNode; text?: ReactNode; actions: ReactNode[] } | null => {
    if (step === "takeoff") {
      return {
        tone: toneOf("takeoff"),
        title: "Measure the lot on the aerial to price it.",
        text: trade.takeoff.text,
        actions: [canSell && <Link key="map" className="btn btn-primary" to={measureLink}><Icon name="area" size={16} />{trade.takeoff.start}</Link>],
      };
    }
    if (step === "estimate") {
      const measured = takeoff ? takeoffWords(sections, Number(takeoff.total_area_sqft)) : "";
      return {
        tone: toneOf("estimate"),
        title: measured ? `The takeoff has ${measured}. Price it next.` : "Price it next.",
        text: editable ? "Add what your price list prices from the takeoff, or price the asphalt on the calculator; each comes onto the estimate as a line." : "The office prices it from the takeoff.",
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
      if (q.status === "archived") return { tone: toneOf("proposal"), title: "This proposal is archived.", text: "Nothing here needs doing.", actions: [] };
      const sent = q.sent_at ? ` on ${shortDate(q.sent_at)}` : "";
      if (q.status === "sent") {
        return { tone: toneOf("proposal"), title: `Sent to ${who}${sent}. Waiting on them to sign.`, text: "They read it and sign online from the link. Send it again if they can't find it.", actions: [previewButton, sendButton] };
      }
      if (q.status === "changes_requested") {
        return { tone: toneOf("proposal"), title: `${who} asked for changes.`, text: "What they asked is on the quote. Change the estimate below, then send it again.", actions: [previewButton, sendButton] };
      }
      const priced = from !== null ? `Priced from ${formatMoney(from)}, with ${q.options.length} options` : `Priced at ${formatMoney(sums.price)}${takeoff ? " from the takeoff" : ""}`;
      return {
        tone: toneOf("proposal"),
        title: `${priced}. Look it over, then send the proposal.`,
        text: `${who} gets a link to read it and sign online.${keeps !== null ? ` It keeps ${keeps}% after costs.` : ""}`,
        actions: [previewButton, sendButton],
      };
    }
    if (step === "schedule") {
      const manual = q.approval?.method === "manual";
      const signer = manual ? null : q.approval?.name;
      const how = q.approval?.method === "in_person" ? " in person" : q.approval && !q.approval.method && q.approval.signature ? " online" : "";
      const at = q.approved_at ? ` on ${shortDate(q.approved_at)} at ${formatTime(q.approved_at, company.timezone)}` : "";
      const depositText =
        deposit.amount > 0
          ? depositBilled
            ? ` The deposit, ${formatMoneyCents(deposit.amount)}, is billed.`
            : ` The ${deposit.percent ? `${formatNumber(deposit.percent)}% ` : ""}deposit, ${formatMoneyCents(deposit.amount)}, ${canBill ? "is billed when you say" : "isn't billed yet"}.`
          : "";
      const billButton = deposit.amount > 0 && canBill && !depositBilled && (job ? invoices.data !== undefined : true) && (
        <Button key="bill" icon="invoice" loading={bill.isPending} disabled={convert.isPending} onClick={() => bill.mutate(deposit.amount)}>Bill the deposit</Button>
      );
      const go =
        q.status === "approved" && canSchedule && when.day ? (
          <Button key="go" variant="primary" icon="calendar" loading={convert.isPending} disabled={bill.isPending} onClick={() => void schedule()}>Schedule {dayWords(when.day)}</Button>
        ) : (
          canSell && <Button key="go" variant="primary" icon="job" loading={convert.isPending} disabled={bill.isPending || !q.lines.length} onClick={makeJob}>Create the job</Button>
        );
      return {
        tone: toneOf("schedule"),
        title:
          q.status === "approved"
            ? `${who} ${manual ? "said yes to" : "signed for"} ${formatMoneyCents(q.total)}. Put it on a crew's day.`
            : `It's ${manual ? "approved" : "signed"}. Make the job next.`,
        text: `${manual ? (q.approved_at ? `Marked approved${at}.` : "") : signer ? `${signer} signed${how}${at}.` : q.approved_at ? `Signed${at}.` : ""}${depositText}`.trim() || "The estimate's lines become the job's scope.",
        actions: [billButton, go],
      };
    }
    if (step === "invoice" && job) {
      const total = owed.reduce((t, i) => t + Number(i.balance_due), 0);
      const create = (
        <Link key="inv" className={cx("btn", !owed.length && "btn-primary")} to={`/jobs/${job.id}?invoice=1`}><Icon name="invoice" size={16} />{invoices.data?.length ? "Create another invoice" : "Create an invoice"}</Link>
      );
      return {
        tone: toneOf("invoice"),
        title: owed.length
          ? `${formatMoneyCents(total)} is still owed on ${owed.length} ${owed.length === 1 ? "invoice" : "invoices"}.`
          : job.status === "requires_invoicing"
            ? `Job #${job.number} is finished. Bill ${q.client?.display_name ?? "the client"} for it.`
            : `Job #${job.number} is made. Bill it as the work gets done.`,
        text: !owed.length && deposit.amount > 0 && !depositBilled ? `The ${formatMoneyCents(deposit.amount)} deposit isn't billed yet. Deposit, progress or final: clients pay online from their link.` : "Deposit, progress or final: clients pay online from their link.",
        actions: [<Link key="job" className="btn" to={`/jobs/${job.id}`}><Icon name="job" size={16} />Open the job</Link>, create],
      };
    }
    return {
      tone: seesInvoices ? toneOf("invoice") : toneOf("schedule"),
      title: seesInvoices ? "Billed and paid. Nothing is left to do on this project." : `${job ? `Job #${job.number} is made` : "It's signed"}. Nothing is left to do here.`,
      actions: job ? [<Link key="job" className="btn" to={`/jobs/${job.id}`}><Icon name="job" size={16} />Open the job</Link>] : [],
    };
  })();
  const bandActions = (band?.actions ?? []).filter(Boolean);

  /* The main column: the step it's at. */
  const estimateBody = (current: boolean) =>
    !takeoff && !unmeasured ? <p className="paving-step-note">{trade.takeoff.first}</p> : estimateView({ quote: q, takeoff, editable, onChanged: refresh, current, onForward: current ? setForward : undefined });
  const main: ReactNode[] = [];
  if (step === "takeoff") {
    main.push(
      <MainSection key="takeoff" id="takeoff" title="Takeoff" sub="The lot on the aerial: its asphalt, striping, stalls and cracks.">
        <TakeoffEmpty trade={trade} measureLink={null} />
      </MainSection>,
    );
  }
  if (step === "estimate" || step === "proposal") {
    main.push(
      <MainSection key="estimate" id="estimate" title="Estimate" sub={takeoff ? "Each amount comes from the takeoff; change one and the takeoff stays as drawn." : "Priced on the calculator."}>
        {estimateBody(step === "estimate")}
      </MainSection>,
    );
  }
  if (step === "proposal" && q.lines.length > 0) {
    main.push(
      <MainSection key="proposal" id="proposal" title={`What ${who} will see`} action={<Link to={`/quotes/${q.id}`}>Adjust on the quote</Link>}>
        <ProposalPreview quote={q} takeoff={takeoff} sheet={trade.sheet} canSell={canSell} picture={picture} onChanged={refresh} />
      </MainSection>,
    );
  }
  if (step === "schedule") {
    const rules = when.forecast && when.rules.length ? when.rules.map(weatherRuleSummary).join("; ") : null;
    main.push(
      <MainSection key="schedule" id="schedule" title="When it can go down" sub={rules ?? `${when.crew?.name ?? "The crew"}'s next days`} action={<CrewPicker when={when} />}>
        {q.status === "approved" ? (
          <WhenItGoes when={when} footer={canSell && <button type="button" className={look.linkButton} disabled={convert.isPending} onClick={makeJob}>Make the job without a day</button>} />
        ) : (
          <Schedule quote={q} job={job} canSell={canSell} onChanged={refresh} />
        )}
      </MainSection>,
      <MainSection key="job" title="The job it becomes" sub={q.options.length ? "The shared lines and the option they chose become the crew's scope." : "Every line on the estimate becomes the crew's scope."}>
        <JobLines quote={q} />
      </MainSection>,
    );
  }
  if (step === "invoice") {
    main.push(
      <MainSection key="invoice" id="invoice" title="Invoice">
        <InvoiceStepBody job={job} invoices={invoices.data} primary={false} />
      </MainSection>,
    );
  }

  /* "The project": every step on a line; the others open in place. */
  const rows: Partial<Record<StepId, ProjectStepRow>> = {
    takeoff: {
      what: takeoff ? takeoffWords(sections, Number(takeoff.total_area_sqft)) || `${formatNumber(takeoff.total_area_sqft)} sq ft measured` : unmeasured ? "Priced on the calculator, so it didn't need one" : "Not measured yet",
      when: takeoff ? shortDate(takeoff.updated_at) : undefined,
      action: canSell && (takeoff ? <Link to={measureLink}>Edit the takeoff</Link> : unmeasured ? <Link to={measureLink}>{trade.takeoff.start}</Link> : null),
      body: takeoff ? takeoffView({ takeoff, picture, editLink: canSell ? measureLink : null }) : undefined,
    },
    estimate: {
      what: q.lines.length ? linesWords : "Not priced yet",
      action: q.lines.length > 0 && <Link to={`/quotes/${q.id}`}>Adjust on the quote</Link>,
      body: inMain.has("estimate") ? undefined : estimateBody(false),
    },
    proposal: {
      what: proposalStatus(q),
      when: signed ? shortDate(q.approved_at) : q.sent_at ? shortDate(q.sent_at) : undefined,
      action: canSell && q.lines.length > 0 && <button type="button" className={look.linkButton} disabled={preview.isPending} onClick={() => preview.mutate()}>Preview</button>,
      body: inMain.has("proposal") ? undefined : q.lines.length ? <Proposal quote={q} takeoff={takeoff} sheet={trade.sheet} canSell={canSell} onChanged={refresh} preview={() => preview.mutate()} previewing={preview.isPending} /> : <p className="paving-step-note">Price the estimate first; the proposal shows its lines.</p>,
    },
    schedule: {
      what: job ? <>Job #{job.number} · {statusText("job", job.status)}</> : signed ? `${yesWord(q)}, ready for a crew's day` : "After it's signed",
      action: job && <Link to={`/jobs/${job.id}`}>Open the job</Link>,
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
      <SidePicture src={picture} alt={`The lot as drawn for ${q.title}`} tag={`Takeoff · ${shortDate(takeoff.updated_at)}`}>
        {takeoff.geojson ? <LotSketch geojson={takeoff.geojson} cuts={cuts} label={`The lot as drawn: ${takeoffWords(sections, Number(takeoff.total_area_sqft))}`} caption={area > 0 ? `${formatNumber(area)} sq ft` : null} /> : undefined}
      </SidePicture>
      {canSell && <Link className={look.openMap} to={measureLink}><Icon name="map" size={14} />Open the map</Link>}
    </div>
  );
  // On a phone the project leads with the band, the lot and the step's work; the rest of the side follows them.
  const side = (
    <>
      {takeoff && (
        <SideBlock>
          {!phone && lotPicture}
          <SideFacts rows={facts.length ? facts : [{ label: "Measured", value: `${formatNumber(takeoff.total_area_sqft)} sq ft` }]} label="What the takeoff measured" />
        </SideBlock>
      )}
      {q.lines.length > 0 && (
        <SideBlock title={signed ? yesWord(q) : "Estimate"}>
          <SideMoney
            amount={signed ? formatMoneyCents(q.total) : from !== null ? formatMoney(from) : formatMoneyCents(sums.price)}
            suffix={signed ? "with tax" : from !== null ? "the lowest option, before tax" : "before tax"}
            cost={sums.costKnown && sums.price > 0 ? { cost: sums.cost, keeps: sums.profit, costText: formatMoney(sums.cost), keepsText: formatMoney(sums.profit), pct: keeps } : null}
            note={!sums.costKnown ? "Add costs to your services in the price list to see what it keeps." : undefined}
          />
          {signed && deposit.amount > 0 && (
            // What's billed when: the deposit, then the rest when the job's done.
            <div className={look.split}>
              <div className={look.splitBar} role="img" aria-label={`Deposit ${formatMoneyCents(deposit.amount)} ${depositBilled ? "billed" : "to bill"}, ${formatMoneyCents(Math.max(Number(q.total) - deposit.amount, 0))} when it's done`}>
                <i style={{ flexGrow: deposit.amount, background: "var(--invoice)" }} />
                <i style={{ flexGrow: Math.max(Number(q.total) - deposit.amount, 0), background: "var(--fill-3)" }} />
              </div>
              <p className={look.splitKeys}>
                <span><i style={{ background: "var(--invoice)" }} />Deposit{deposit.percent ? ` (${formatNumber(deposit.percent)}%)` : ""} <b>{formatMoneyCents(deposit.amount)}</b> {depositBilled ? "billed" : "to bill"}</span>
                <span><i style={{ background: "var(--fill-3)" }} />When done <b>{formatMoneyCents(Math.max(Number(q.total) - deposit.amount, 0))}</b></span>
              </p>
            </div>
          )}
        </SideBlock>
      )}
      {q.client && (
        <SideBlock title="Client">
          <SideClient
            name={q.client.display_name}
            to={`/clients/${q.client.id}`}
            sub={historyWords(client.data) ?? undefined}
            rows={[
              q.property && { label: "Property", value: addressLine(q.property) },
              q.client.phone ? { label: "Phone", value: <a href={`tel:${q.client.phone}`}>{q.client.phone}</a> } : null,
              q.client.email ? { label: "Email", value: <a href={`mailto:${q.client.email}`}>{q.client.email}</a> } : null,
            ]}
          />
        </SideBlock>
      )}
      {(picture || (canSell && q.lines.length > 0) || job) && (
        <SideBlock title="Files">
          <SideFiles
            files={[
              picture ? { icon: "image", name: "Takeoff sheet", end: "Picture", href: picture } : null,
              canSell && q.lines.length > 0 && { icon: "fileText", name: signed ? (q.approval?.method === "manual" ? "Approved proposal" : "Signed proposal") : q.status === "draft" ? "Proposal draft" : "Proposal", end: signed && q.approved_at ? shortDate(q.approved_at) : "Preview", onClick: () => preview.mutate(), disabled: preview.isPending },
              job && { icon: "job", name: `Job #${job.number}`, end: statusText("job", job.status), to: `/jobs/${job.id}` },
            ]}
          />
        </SideBlock>
      )}
    </>
  );

  return (
    <>
      <DetailHeader
        crumb={{ to: trade.path, label: trade.name }}
        title={q.title}
        documentTitle={q.title}
        meta={[
          q.client && <span key="c" className={look.meta}><Icon name="user" size={14} />{q.client.display_name}</span>,
          q.property && <span key="p" className={look.meta}><Icon name="pin" size={14} />{addressLine(q.property)}</span>,
          <span key="n" className={look.meta}><Icon name="hash" size={14} />{q.number ? `Quote ${q.number}` : "Draft quote"}</span>,
        ]}
        actions={<Link className="btn" to={`/quotes/${q.id}`}><Icon name="quote" size={16} />Open the quote</Link>}
        more={
          canSell
            ? [
                { label: "Preview the proposal", icon: "eye", kbd: "P", disabled: !q.lines.length || preview.isPending, onSelect: () => preview.mutate() },
                { label: takeoff ? "Edit the takeoff" : trade.takeoff.start, icon: "area", kbd: "M", onSelect: () => navigate(measureLink) },
                { label: "Price on the calculator", icon: "calculator", kbd: "C", hidden: !editable || !takeoff, onSelect: () => navigate(`/paving/calculator?quote=${q.id}`) },
                { separator: true },
                { label: "Open the client", icon: "user", hidden: !q.client, onSelect: () => navigate(`/clients/${q.client!.id}`) },
              ]
            : undefined
        }
      />

      <StageTrack steps={steps} step={step} notes={notes} onOpen={openStep} />
      {/* Quiet, like a lost quote everywhere else: nothing here needs doing. */}
      {q.status === "lost" && <div className={cx("callout", look.lost)} role="status"><Icon name="info" size={16} /><span className="grow">This proposal was marked lost.</span></div>}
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

      {phone && bandActions.length > 0 && <ActionBar label="Next step">{bandActions}</ActionBar>}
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
    <ol ref={list} className="paving-progress" aria-label="Where this project is" onScroll={edge}>
      {steps.map((s, i) => {
        const done = step === "done" || steps.findIndex((x) => x.id === step) > i;
        return (
          <li key={s.id} data-state={done ? "done" : s.id === step ? "current" : "todo"}>
            <a href={`#${s.id}`} aria-current={s.id === step ? "step" : undefined} onClick={(e) => { e.preventDefault(); scrollToStep(s.id); }}>
              <span className="paving-progress-dot" data-done={done || undefined}>{done ? <Icon name="check" size={12} bold /> : i + 1}</span>
              <span className="paving-progress-label">{s.label}{done && <span className="sr-only"> (done)</span>}</span>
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
    <EmptyState inline icon="area" title={trade.takeoff.empty} action={measureLink && <Link className={cx("btn", primary && "btn-primary")} to={measureLink}><Icon name="area" size={16} />{trade.takeoff.start}</Link>}>
      {trade.takeoff.text}
    </EmptyState>
  );
}

/** "2 invoices", "Not billed yet", "After the job". */
export const invoiceStatus = (job: unknown, invoices: readonly unknown[] | undefined) =>
  invoices?.length ? t.plural(invoices.length, { one: "{count} invoice", other: "{count} invoices" }, { count: invoices.length }) : job ? t("Not billed yet") : t("After the job");

/** The invoice step: the job's invoices, then one way to make the next. `primary`: the step the project is at, so it's the green button. Shown to those who see invoices. */
export function InvoiceStepBody({ job, invoices, primary }: { job: { id: string } | null; invoices: FlowInvoice[] | undefined; primary?: boolean }) {
  if (!job) return <p className="paving-step-note">Bill the deposit and the rest once there's a job.</p>;
  return (
    <div className="paving-step-body">
      {invoices && invoices.length > 0 && (
        <RelatedList label="Invoices">
          {invoices.map((inv) => (
            <RelatedRow
              key={inv.id}
              to={`/invoices/${inv.id}`}
              lead={<span className="rel-icon"><Icon name="invoice" size={15} /></span>}
              title={`Invoice #${inv.number}`}
              detail={inv.kind !== "standard" ? inv.kind : undefined}
              end={<><EntityStatus kind="invoice" status={inv.status} /><b>{formatMoneyCents(inv.total)}</b></>}
            />
          ))}
        </RelatedList>
      )}
      <div className="paving-step-foot">
        <Link className={cx("btn btn-sm", primary && "btn-primary")} to={`/jobs/${job.id}?invoice=1`}><Icon name="invoice" size={14} />{invoices?.length ? "Create another invoice" : "Create an invoice"}</Link>
        <span className="paving-step-note">Deposit, progress or final: clients pay online from their link.</span>
      </div>
    </div>
  );
}

/** A yes the office marked (by phone, say) wasn't signed: it reads "Approved". */
const yesWord = (q: Pick<Quote, "approval">) => (q.approval?.method === "manual" ? "Approved" : "Signed");

function proposalStatus(q: Quote): string {
  if (q.status === "approved" || q.status === "converted") return `${yesWord(q)}${q.approved_at ? ` ${formatDate(q.approved_at)}` : ""}${q.approval?.name && q.approval.method !== "manual" ? ` by ${q.approval.name}` : ""}`;
  if (q.status === "changes_requested") return statusText("quote", q.status);
  if (q.status === "sent") return `Sent${q.sent_at ? ` ${formatDate(q.sent_at)}` : ""}, waiting on the client`;
  if (q.status === "lost") return statusText("quote", q.status);
  return q.lines.length ? "Ready to send" : "After the estimate";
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
  const choices = quote.options.length ? new Map([...groups.keys()].map((id) => [id, "Pick one"])) : groups;
  const signed = quote.status === "approved" || quote.status === "converted";
  const choiceNote = (selected: boolean) => (signed ? (selected ? "the client's pick" : "not picked") : selected ? "shown first" : "the client can pick it");
  // Lines slide in and out as services are added above.
  const linesRef = useListAnimation<HTMLTableSectionElement>();
  const adjusted = Number(quote.discount_amount) > 0 || Boolean(quote.promo);
  return (
    <div className={styles.lines}>
      <table className={cx("table", look.estimate)}>
        <thead>
          <tr>
            <th>Service</th>
            <th className={cx("num", look.wide)}>Amount</th>
            <th className={cx("num", look.wide)}>Price</th>
            <th className="num">Total</th>
            {onRemove && <th className={look.off}><span className="sr-only">Take off</span></th>}
          </tr>
        </thead>
        <tbody ref={linesRef}>
          {lines.map((l) => {
            const lineTotal = Number(l.quantity) * Number(l.unit_price);
            const choice = choices.get(l.id);
            const notes = [l.optional && (choice ? choiceNote(l.selected) : "Optional"), onRemove && optionLabel && l.option_id === null && "On every option"].filter(Boolean);
            return (
              <tr key={l.id} data-optional={!counted(l) || undefined}>
                <td>
                  <span className={look.name}>{l.name}</span>
                  <span className={look.under}>
                    {/* A phone has no Amount column: it's here. */}
                    <span className={look.narrow}>{formatAmount(Number(l.quantity))} {l.unit}</span>
                    {l.formula && <span className={look.src}>From the takeoff</span>}
                    {choice && <span className="tag">{choice}</span>}
                    {notes.length > 0 && <span>{notes.join(" · ")}</span>}
                  </span>
                </td>
                <td className={cx("num nowrap", look.wide)}>{formatAmount(Number(l.quantity))} {l.unit}</td>
                <td className={cx("num nowrap", look.wide)}>{formatMoneyCents(l.unit_price)}</td>
                <td className="num strong">{formatMoneyCents(lineTotal)}</td>
                {onRemove && (
                  <td className={look.off}>
                    {l.service_id && (
                      <button type="button" className={look.x} disabled={busy} onClick={() => onRemove(l)} aria-label={`Take ${l.name} off ${!optionLabel ? "the estimate" : l.option_id === null ? "every option" : optionLabel}`} title="Take it off">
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
      <dl className={cx(look.totals, onRemove && look.totalsOff)} aria-label="The estimate's totals">
        <div><dt>Before tax</dt><dd><AnimatedNumber value={price} format={MONEY_CENTS} /></dd></div>
        <div><dt>{adjusted ? "Tax and discount" : "Tax"}</dt><dd>{formatMoneyCents(total - price)}</dd></div>
        <div className={look.grand}><dt>Total</dt><dd><AnimatedNumber value={total} format={MONEY_CENTS} /></dd></div>
      </dl>
      {materials !== null && <p className="paving-step-note">Materials at the supplier's prices: {formatMoney(materials)}{materialsPartial ? " and more" : ""}.</p>}
      {!signed && quote.options.length > 0 && optionLabel ? (
        <p className="paving-step-note">
          The totals are for {optionLabel}{choices.size > 0 ? ", with the choices shown first" : ""}. The client chooses one of the options on the proposal, and the total follows.
        </p>
      ) : (
        choices.size > 0 && !signed && <p className="paving-step-note">The totals are for the choice shown first. The client picks one on the proposal, and the total follows.</p>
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
            <span className={styles.switchLabel}>Show the {sheet.name} on the proposal</span>
            <span className={styles.switchHint}>{takeoff.snapshot_path ? sheet.text : sheet.missing}</span>
          </span>
        </label>
      )}
      {signed && quote.approval?.signature && <img src={quote.approval.signature} alt={`Signature of ${quote.approval.name ?? "the client"}`} className="paving-signature" />}
      {/* Opened here, it isn't the step the project is at: the band above has the green button. */}
      <div className="paving-step-foot">
        {canSell && !signed && quote.status !== "lost" && <Button size="sm" icon="send" onClick={() => setSending(true)}>{quote.status === "draft" ? "Send the proposal" : "Send it again"}</Button>}
        <Button size="sm" icon="eye" loading={previewing} onClick={preview}>Preview</Button>
      </div>
      <p className="paving-step-note">
        {signed
          ? `Signed${quote.approved_at ? ` ${formatDate(quote.approved_at)}` : ""}${quote.approval?.name ? ` by ${quote.approval.name}` : ""}.`
          : `The client opens it on any phone or computer, ${quote.options.length ? `chooses one of the ${quote.options.length} options, ` : ""}picks any optional items and signs. No account needed.`}
      </p>
      {sending && <SendDialog kind="quote" id={quote.id} number={quote.number} email={quote.client?.email ?? null} phone={quote.client?.phone ?? null} onClose={() => setSending(false)} onSent={() => { setSending(false); onChanged(); }} />}
    </div>
  );
}

/** The schedule step opened in "The project": the job once there is one, else the way to make it. */
function Schedule({ quote, job, canSell, onChanged }: { quote: Quote; job: Quote["jobs"][number] | null; canSell: boolean; onChanged: () => void }) {
  const navigate = useNavigate();
  const convert = useMutation({
    meta: { success: "Job created", tone: "job" },
    mutationFn: () => api.post<{ job_id: string }>(`/quotes/${quote.id}/convert`),
    onSuccess: (res) => {
      onChanged();
      navigate(`/jobs/${res.job_id}`);
    },
  });
  if (job) {
    return (
      <div className="paving-step-body">
        <RelatedList label="Job">
          <RelatedRow to={`/jobs/${job.id}`} lead={<span className="rel-icon"><Icon name="job" size={15} /></span>} title={`Job #${job.number}`} end={<EntityStatus kind="job" status={job.status} />} />
        </RelatedList>
        <div className="paving-step-foot">
          <Link className="btn btn-sm" to={`/jobs/${job.id}`}><Icon name="calendar" size={14} />Schedule the visits</Link>
          <span className="paving-step-note">Put it on a crew's day; the crew app shows them the scope, checklist and photos.</span>
        </div>
      </div>
    );
  }
  if (!canSell) return <p className="paving-step-note">The office turns it into a job once it's signed.</p>;
  const signed = quote.status === "approved";
  // An estimate with options becomes the job of the one they chose, so that's marked first (the quote's Mark approved asks which).
  if (!signed && quote.options.length) {
    return (
      <p className="paving-step-note">
        Usually once the client signs for the option they chose. If they said yes another way, <Link to={`/quotes/${quote.id}`}>mark it approved on the quote</Link> with their option, then create the job here.
      </p>
    );
  }
  return (
    <div className="paving-step-body">
      <div className="paving-step-foot">
        <Button size="sm" icon="job" loading={convert.isPending} disabled={!quote.lines.length || quote.status === "lost"} onClick={() => convert.mutate()}>
          Create the job
        </Button>
        <span className="paving-step-note">{signed ? "The estimate's lines become the job's scope." : "Usually once the client signs. You can start it now if they said yes another way."}</span>
      </div>
    </div>
  );
}
