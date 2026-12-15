/**
 * Roofing's project list (RoofingPage) and the count on its tab (RoofingTabs): each roof estimate
 * with its newest roof measurement, and the ones with none yet: the roofs waiting to be measured on
 * site, and the estimates started and not measured (a map left before saving, a roof whose numbers
 * are still to come from a report). The list groups them by what needs doing first (groupRoofProjects): a homeowner who said yes
 * and wants a visit, a roof to measure on site, changes asked for, a signed estimate to schedule, a
 * job to bill; then the rest in the order a project moves along; then, under All, what's closed.
 * Above them, the pipeline (projectPipeline): what's being priced, what's out with homeowners (the
 * low end of each range), what's signed and in work, and what's to bill.
 */
import { inRangeMode } from "@crewtavo/core/estimates";
import type { TotalsPromo } from "@crewtavo/core/money";
import { useQuery } from "@tanstack/react-query";
import type { IconName } from "@/components/ui/Icon";
import { supabase, unwrap } from "@/lib/api";
import { companyCountry } from "@/lib/format";
import { useSession } from "@/lib/session";
import { jobClosed, owed, TAKEOFF_FIELDS, type TakeoffRow } from "../../paving/data";
import { isRoof, roofStage, toSchedule, type StageTone } from "../data";
import { dayText, siteVisitWhen } from "./model";
import { roofingQuoteTitleText } from "../quoteTitle";
import { msg, t } from "@/lib/i18n";

export interface ProjectQuote {
  id: string;
  number: number | null;
  title: string;
  status: string;
  total: number;
  tax_rate: number;
  discount_amount: number;
  promo: TotalsPromo | null;
  range_low: number | null;
  range_high: number | null;
  range_sent_at: string | null;
  range_accepted_at: string | null;
  priced_on_site_at: string | null;
  exact_sent_at: string | null;
  client: { display_name: string } | null;
  property: { line1: string | null; city: string | null; region: string | null; postal_code: string | null } | null;
  package: { name: string } | null;
  /** Its options, when it offers two or three. */
  options: Array<{ id: string }>;
  /** What each option's price is worked out from. */
  lines: Array<{ id: string; option_id: string | null; quantity: number; unit_price: number; taxable: boolean; optional: boolean; selected: boolean }>;
  /** Its job, with its invoices' statuses (none for someone who can't see invoices). */
  jobs: Array<{ id: string; status: string; job_state?: string | null; invoices?: Array<{ status: string }> | null }>;
  /** Couldn't be measured from the air: a salesperson measures it on site, and why. */
  measure_on_site_at: string | null;
  measure_on_site_reason?: string | null;
  /** When it was signed. */
  approved_at?: string | null;
}

/** A project: its quote, and its newest roof measurement (none yet while it waits to be measured on site). */
export interface ProjectRow {
  quote: ProjectQuote;
  takeoff: TakeoffRow | null;
}

const QUOTE_FIELDS =
  "id, number, title, status, total, tax_rate, discount_amount, promo:promo_codes(kind, value), range_low, range_high, range_sent_at, range_accepted_at, priced_on_site_at, exact_sent_at, client:clients(display_name), property:properties(line1, city, region, postal_code), package:roof_packages!quotes_roof_package_fkey(name), options:quote_options!quote_options_quote_fkey(id), lines:quote_line_items(id, option_id, quantity, unit_price, taxable, optional, selected), jobs!jobs_company_id_quote_id_fkey(id, status, job_state, invoices!invoices_company_id_job_id_fkey(status)), measure_on_site_at, measure_on_site_reason, approved_at";

export const projectsKey = (companyId: string) => ["roofing-projects", companyId];

/** Every roofing project, newest first, the ones waiting to be measured on site at the top. */
export function useRoofingProjects({ enabled = true }: { enabled?: boolean } = {}) {
  const { company } = useSession();
  return useQuery({
    queryKey: projectsKey(company.id),
    enabled,
    queryFn: async () => {
      const [measured, onSite, begun] = await Promise.all([
        supabase()
          .from("measurements")
          .select(`${TAKEOFF_FIELDS}, quote:quotes(${QUOTE_FIELDS})`)
          .not("quote_id", "is", null)
          .order("updated_at", { ascending: false })
          .limit(200),
        supabase().from("quotes").select(QUOTE_FIELDS).not("measure_on_site_at", "is", null).order("measure_on_site_at", { ascending: false }).limit(100),
        supabase().from("quotes").select(QUOTE_FIELDS).eq("work_kind", "roofing").eq("is_template", false).order("updated_at", { ascending: false }).limit(200),
      ]);
      // One row per project: its newest measurement, and only measurements of roofs.
      const seen = new Set<string>();
      const rows = (unwrap(measured) as unknown as Array<TakeoffRow & { quote: ProjectQuote | null }>)
        .filter((r) => r.quote && isRoof(r) && !seen.has(r.quote.id) && seen.add(r.quote.id))
        .map(({ quote, ...takeoff }): ProjectRow => ({ quote: quote!, takeoff }));
      // Then the roofs waiting to be measured on site, first: nothing's drawn for them yet.
      const waiting = (unwrap(onSite) as unknown as ProjectQuote[]).filter((q) => !seen.has(q.id) && seen.add(q.id)).map((quote): ProjectRow => ({ quote, takeoff: null }));
      // And the estimates started in Roofing with no roof saved yet, so one left before measuring isn't lost.
      const started = (unwrap(begun) as unknown as ProjectQuote[]).filter((q) => !seen.has(q.id)).map((quote): ProjectRow => ({ quote, takeoff: null }));
      return [...waiting, ...started, ...rows];
    },
  });
}

/**
 * When each estimate's site visit is ("Tue, Dec 9, 10:00 AM"), by estimate, for the list's "Wants a
 * visit" rows: which of them are booked, and for when. Quiet when it fails: the list never waits on it.
 */
export const siteVisitsKey = (companyId: string) => [...projectsKey(companyId), "site-visits"];
export function useSiteVisits() {
  const { company } = useSession();
  return useQuery({
    queryKey: siteVisitsKey(company.id),
    meta: { silent: true },
    queryFn: async () => {
      const rows = unwrap(
        await supabase().from("visits").select("quote_id, scheduled_on, starts_at, ends_at").not("quote_id", "is", null).neq("status", "cancelled").order("created_at", { ascending: false }).limit(200),
      ) as unknown as Array<{ quote_id: string; scheduled_on: string | null; starts_at: string | null; ends_at: string | null }>;
      const when = new Map<string, string>();
      // Newest first: an estimate's first row is the visit its page shows.
      for (const v of rows) {
        const words = siteVisitWhen(v, company.timezone, companyCountry(), true);
        if (words && !when.has(v.quote_id)) when.set(v.quote_id, words);
      }
      return when;
    },
  });
}

/** Still being worked: not lost or archived, and its job (if any) not finished (or put away) with nothing left to bill or collect. */
export const isOpenProject = (q: Pick<ProjectQuote, "status" | "jobs">) => !["lost", "archived"].includes(q.status) && !(jobClosed(q.jobs[0]) && !owed(q.jobs[0]));

export type ProjectGroupKey =
  | "visit"
  | "onsite"
  | "changes"
  | "signed"
  | "invoice"
  | "measure"
  | "price"
  | "send"
  | "range"
  | "sign"
  | "scheduled"
  | "unpaid"
  | "done"
  | "lost"
  | "archived";

export interface ProjectGroupInfo {
  label: string;
  tone?: "warning" | "danger" | "good";
  icon?: IconName;
}

/** The groups, in the order they're shown: what someone must act on first, then the rest of the way along, then what's closed. */
export const PROJECT_GROUPS: ReadonlyArray<[ProjectGroupKey, ProjectGroupInfo]> = [
  ["visit", { label: msg("Wants a visit"), tone: "good", icon: "calendar" }],
  ["onsite", { label: msg("Measure on site"), tone: "warning", icon: "ruler" }],
  ["changes", { label: msg("Changes requested"), tone: "warning", icon: "alert" }],
  ["signed", { label: msg("Signed"), tone: "good", icon: "signature" }],
  ["invoice", { label: msg("To invoice"), tone: "good", icon: "invoice" }],
  ["measure", { label: msg("To measure") }],
  ["price", { label: msg("To price") }],
  ["send", { label: msg("Ready to send") }],
  ["range", { label: msg("Range sent") }],
  ["sign", { label: msg("Waiting to sign") }],
  ["scheduled", { label: msg("Scheduled") }],
  ["unpaid", { label: msg("Awaiting payment") }],
  ["done", { label: msg("Done") }],
  ["lost", { label: msg("Lost") }],
  ["archived", { label: msg("Archived") }],
];

/** What a project's group is worked out from: the list's quote, or the project page's (with its jobs). */
export type GroupQuote = Pick<ProjectQuote, "status" | "range_low" | "range_accepted_at" | "priced_on_site_at" | "exact_sent_at" | "measure_on_site_at"> & {
  lines: unknown[];
  jobs: Array<{ status: string; job_state?: string | null; invoices?: ReadonlyArray<{ status: string }> | null }>;
};

/** Which group a project goes in (roofStage's stages, a few of them together). */
export function projectGroup(q: GroupQuote, hasTakeoff: boolean): ProjectGroupKey {
  if (q.status === "lost") return "lost";
  if (q.status === "archived") return "archived";
  if (q.status === "converted") {
    const job = q.jobs[0];
    // A finished job isn't done while an invoice is still to make, to send or to be paid (paving's owed).
    const due = owed(job);
    if (due) return due === "unpaid" ? "unpaid" : "invoice";
    if (jobClosed(job)) return "done";
    // A job with nothing on the schedule sits with the signed estimates: both wait to be scheduled.
    return toSchedule(job) ? "signed" : "scheduled";
  }
  if (q.status === "approved") return "signed";
  if (!hasTakeoff) return q.measure_on_site_at ? "onsite" : "measure";
  if (!q.lines.length) return "price";
  if (q.status === "changes_requested") return "changes";
  const ranged = q.range_low !== null && q.range_low !== undefined;
  // A draft isn't out with anyone: one reopened after a yes goes back to be sent, not to a visit.
  if (ranged && q.status !== "draft" && !q.priced_on_site_at && !q.exact_sent_at && q.range_accepted_at) return "visit";
  if (q.priced_on_site_at || q.exact_sent_at) return "sign";
  if (q.status === "sent") return ranged ? "range" : "sign";
  return "send";
}

/** The projects in their groups, in PROJECT_GROUPS order, each keeping the list's order; empty groups left out. */
export function groupRoofProjects(rows: readonly ProjectRow[]): Array<ProjectGroupInfo & { key: ProjectGroupKey; rows: ProjectRow[] }> {
  const by = new Map<ProjectGroupKey, ProjectRow[]>();
  for (const row of rows) {
    const key = projectGroup(row.quote, Boolean(row.takeoff));
    by.set(key, [...(by.get(key) ?? []), row]);
  }
  return PROJECT_GROUPS.flatMap(([key, info]) => (by.get(key)?.length ? [{ key, ...info, rows: by.get(key)! }] : []));
}

/**
 * A project's stage on its own page, as a dot and words: its group's words, so the page says what
 * the list does ("Ready to send", not "Pricing"), with roofStage's tone; where the group holds
 * several stages ("Waiting to sign"), or it's lost or archived, roofStage's own words.
 */
export function projectStage(q: GroupQuote, hasTakeoff: boolean): { label: string; tone: StageTone } {
  const stage = roofStage(q, hasTakeoff);
  const key = projectGroup(q, hasTakeoff);
  if (key === "sign" || key === "lost" || key === "archived" || (key === "signed" && q.status === "converted")) return stage;
  const group = PROJECT_GROUPS.find(([k]) => k === key);
  return { label: group ? group[1].label : stage.label, tone: stage.tone };
}

/** Where a project in a group of several stages is ("Priced on site", "Exact price sent", a job "To schedule" among the signed), for its quiet line; null where the group says it. */
export function stageNote(row: ProjectRow): string | null {
  const key = projectGroup(row.quote, Boolean(row.takeoff));
  return key === "sign" || (key === "signed" && row.quote.status === "converted") ? roofStage(row.quote, Boolean(row.takeoff)).label : null;
}

/** What the project's row says about its price: the range the homeowner was sent, the cheapest option, the total, or nothing yet. */
export function projectPrice(q: ProjectQuote, lowest: number | null): { kind: "range"; low: number; high: number } | { kind: "from"; amount: number } | { kind: "total"; amount: number } | null {
  if (inRangeMode(q) && q.range_low !== null && q.range_high !== null) return { kind: "range", low: Number(q.range_low), high: Number(q.range_high) };
  if (lowest !== null) return { kind: "from", amount: lowest };
  return q.lines.length ? { kind: "total", amount: Number(q.total) } : null;
}

/** Whether a project matches what's typed: its title, client, street, town or number. */
export function matchesProject(q: ProjectQuote, term: string): boolean {
  const t = term.trim().toLowerCase().replace(/^#/, "");
  if (!t) return true;
  return [q.title, roofingQuoteTitleText(q.title), q.client?.display_name, q.property?.line1, q.property?.city, q.package?.name, q.number !== null ? String(q.number) : null].some((v) => v?.toLowerCase().includes(t));
}

// ---------------------------------------------------------------------------------------------
// The pipeline over the list, and each group's and row's figures (Trade-Roofing-List)
// ---------------------------------------------------------------------------------------------

export type PipeKey = "priced" | "out" | "work" | "bill";

/** Which part of the pipeline each group is in; closed ones are in none. */
export const PIPE_OF: Record<ProjectGroupKey, PipeKey | null> = {
  measure: "priced",
  onsite: "priced",
  price: "priced",
  send: "priced",
  changes: "out",
  visit: "out",
  range: "out",
  sign: "out",
  signed: "work",
  scheduled: "work",
  invoice: "bill",
  unpaid: "bill",
  done: null,
  lost: null,
  archived: null,
};

/** A group's stage color, for its dot: measuring orange, selling violet, the job teal, billing pink. */
export const GROUP_TONE: Record<ProjectGroupKey, "req" | "quote" | "job" | "invoice" | null> = {
  measure: "req",
  onsite: "req",
  price: "req",
  send: "quote",
  changes: "quote",
  visit: "job",
  range: "quote",
  sign: "quote",
  signed: "job",
  scheduled: "job",
  invoice: "invoice",
  unpaid: "invoice",
  done: null,
  lost: null,
  archived: null,
};

/** What a row's price counts for in the sums: the low end of the range it was sent, the cheapest option, else its total; nothing before it's priced. */
export function rowAmount(price: ReturnType<typeof projectPrice>): number {
  if (!price) return 0;
  return price.kind === "range" ? price.low : price.amount;
}

export interface PipePart {
  key: PipeKey;
  label: string;
  count: number;
  /** The money in it (none for what's being priced: there's no price yet). */
  amount: number | null;
  /** Some of it is the low end of a range, so it reads "from". */
  from: boolean;
  /** The quiet line under the figure. */
  sub: string;
  tone: "req" | "quote" | "job" | "invoice";
}

const projectsWord = (n: number) => t.plural(n, { one: "{count} project", other: "{count} projects" }, { count: n });

/**
 * The four parts of the pipeline, from the open projects: what's being priced (a count), what's out
 * with homeowners, what's signed and in work, and what's to bill (each a sum). `price` is each row's
 * price as the list shows it.
 */
export function projectPipeline(rows: ReadonlyArray<{ group: ProjectGroupKey; price: ReturnType<typeof projectPrice>; toSchedule?: boolean }>): PipePart[] {
  const parts = (key: PipeKey) => rows.filter((r) => PIPE_OF[r.group] === key);
  const sum = (list: typeof rows) => list.reduce((total, r) => total + rowAmount(r.price), 0);
  const priced = parts("priced");
  const out = parts("out");
  const work = parts("work");
  const bill = parts("bill");
  const sending = priced.some((r) => r.group === "send");
  const ranged = out.some((r) => r.price?.kind === "range");
  const unscheduled = work.filter((r) => r.toSchedule || r.group === "signed").length;
  const unpaid = bill.filter((r) => r.group === "unpaid").length;
  return [
    { key: "priced", label: t("Being priced"), count: priced.length, amount: null, from: false, sub: sending ? t("to measure, price or send") : t("to measure or price"), tone: "req" },
    {
      key: "out",
      label: t("With homeowners"),
      count: out.length,
      amount: sum(out),
      from: ranged,
      sub: ranged ? t("{projects} · low end of each range", { projects: projectsWord(out.length) }) : projectsWord(out.length),
      tone: "quote",
    },
    {
      key: "work",
      label: t("Signed and in work"),
      count: work.length,
      amount: sum(work),
      from: false,
      sub: unscheduled ? t("{projects} · {count} to schedule", { projects: projectsWord(work.length), count: unscheduled }) : projectsWord(work.length),
      tone: "job",
    },
    {
      key: "bill",
      label: t("To invoice"),
      count: bill.length,
      amount: sum(bill),
      from: false,
      sub: unpaid ? t("{projects} · {count} waiting on payment", { projects: projectsWord(bill.length), count: unpaid }) : projectsWord(bill.length),
      tone: "invoice",
    },
  ];
}

/**
 * A row's state, in two lines: what's happening and the detail under it ("Visit Tue, Dec 15, 9:00 AM"
 * over "said yes Dec 5"). `visit` is when its visit is, if one is booked.
 */
export function rowState(row: ProjectRow, group: ProjectGroupKey, visit: string | undefined, timeZone: string): { what: string; sub: string | null } {
  const q = row.quote;
  const day = (iso: string | null | undefined) => (iso ? dayText(iso, timeZone) : null);
  const job = q.jobs[0];
  switch (group) {
    case "visit":
      return { what: visit ? t("Visit {when}", { when: visit }) : t("No visit booked yet"), sub: q.range_accepted_at ? t("said yes {date}", { date: day(q.range_accepted_at) }) : null };
    case "onsite":
      return { what: visit ? visit : t("No visit booked yet"), sub: visit ? t("measure while there") : null };
    case "changes":
      return { what: t("Wants changes"), sub: null };
    case "signed":
      return { what: q.approved_at ? t("Signed {date}", { date: day(q.approved_at) }) : t("Signed"), sub: job ? t("nothing on the schedule yet") : t("the job's not made yet") };
    case "invoice":
      return { what: job?.status === "completed" ? t("Job done") : t("To invoice"), sub: owed(job) === "unsent" ? t("an invoice to send") : t("nothing billed yet") };
    case "unpaid":
      return { what: t("Invoice sent"), sub: t("waiting on payment") };
    case "measure":
      return { what: t("To measure"), sub: null };
    case "price":
      return { what: t("To price"), sub: q.package ? null : t("no package yet") };
    case "send":
      return { what: t("Not sent yet"), sub: q.options.length ? t.plural(q.options.length, { one: "{count} option to send", other: "{count} options to send" }, { count: q.options.length }) : null };
    case "range":
      return { what: q.range_sent_at ? t("Sent {date}", { date: day(q.range_sent_at) }) : t("Range sent"), sub: t("waiting on a yes") };
    case "sign":
      return { what: stageNote(row) ?? t("Waiting to sign"), sub: day(q.priced_on_site_at ?? q.exact_sent_at) };
    case "scheduled":
      return { what: t("On the schedule"), sub: null };
    case "done":
      return { what: t("Done"), sub: day(q.approved_at) ? t("signed {date}", { date: day(q.approved_at) }) : null };
    case "lost":
      return { what: t("Lost"), sub: null };
    case "archived":
      return { what: t("Archived"), sub: null };
  }
}
