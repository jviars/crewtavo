/**
 * Paving: the whole job from one place, once Paving is installed (Trade-Paving-List on the design
 * canvas). Start a takeoff from an address, then each project walks through takeoff, estimate,
 * proposal, schedule and invoice (PavingProjectPage). A project is a quote made in Paving
 * (quotes.work_kind), so one started and not measured yet lists here, as does a job priced on the
 * paving calculator without a takeoff; a takeoff from before quotes said where they were made lists
 * by its paving items.
 *
 * Over the list, the money: the open projects in four equal columns over one bar sized by what each
 * is worth (strip.ts): being priced (counted, not summed: there's no price yet), out for signing,
 * signed and in work, and to invoice, with waiting to be paid only when something is. Under it the
 * Open | All filter and the find box, then the projects grouped by what needs doing (data.ts
 * groupProjects): changes asked for first, then signed and ready to schedule, jobs to invoice (or with
 * an invoice made and never sent), ready to send, sent, jobs waiting to be paid, and the ones still
 * being measured or priced. Each row is the lot as drawn (LotSketch, or a quiet tile), its name and
 * client, what was measured, where it stands, its price and one quiet button for its next step. A
 * project is done once its job is finished and every invoice is settled; one that offers options is
 * priced from its cheapest until it's signed. The five steps show until there's a first project. The
 * quiet line at the foot adds the standard paving services to a price list that's missing some.
 */
import { andList } from "@crewtavo/core/andList";
import { missingPresetServices } from "@crewtavo/core/presets";
import type { TotalsPromo } from "@crewtavo/core/money";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useDeferredValue, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Button, cx } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { PageHeader } from "@/components/ui/PageHeader";
import { InboxPageSkeleton } from "@/components/ui/Skeleton";
import { EmptyState, ErrorState } from "@/components/ui/States";
import { FilterTabs, SearchField, Toolbar } from "@/components/ui/Toolbar";
import { api, supabase, unwrap } from "@/lib/api";
import { formatMoney, formatMoneyCents, formatNumber, timeAgo } from "@/lib/format";
import { hasRole, useSession } from "@/lib/session";
import { lowestOption, SIGNED } from "../roofing/flow/model";
import { useStarterPreset } from "../roofing/packages";
import { groupProjects, isOpenProject, isPaving, owed, projectGroup, sectionsOf, stageLabel, STEPS, TAKEOFF_FIELDS, type ProjectGroupKey, type TakeoffRow } from "./data";
import { LotSketch } from "./LotSketch";
import { NewTakeoffDialog } from "./NewTakeoffDialog";
import { measureLinkFor } from "./ProjectFlow";
import { moneyStrip, type StripRow } from "./strip";
import { measuredLine, shortDate } from "./words";
import { pavingQuoteTitleText } from "./quoteTitle";
import styles from "./paving.module.css";
import list from "./list.module.css";
import sketch from "./sketch.module.css";
import { t } from "@/lib/i18n";
import { translateLine } from "@crewtavo/core/i18n/patterns";

const QUOTE_FIELDS = "id, number, title, status, work_kind, updated_at, sent_at, approved_at, valid_until, deposit_percent, deposit_amount, deposit_invoice_id, total, tax_rate, discount_amount, promo:promo_codes(kind, value), client:clients(display_name), property:properties(id, line1, city, region, postal_code), lines:quote_line_items(id, name, option_id, quantity, unit_price, taxable, optional, selected), options:quote_options!quote_options_quote_fkey(id), jobs!jobs_company_id_quote_id_fkey(id, status, updated_at, invoices!invoices_company_id_job_id_fkey(status, total, balance_due))";

interface ProjectRow extends TakeoffRow {
  /** The shapes as drawn, for the row's picture. */
  geojson?: unknown;
  quote: {
    id: string;
    number: number | null;
    title: string;
    status: string;
    /** "paving" for one made in Paving; null from before quotes said. */
    work_kind: string | null;
    updated_at: string;
    sent_at: string | null;
    approved_at: string | null;
    valid_until: string | null;
    deposit_percent: number | null;
    deposit_amount: number | null;
    deposit_invoice_id: string | null;
    total: number;
    tax_rate: number;
    discount_amount: number;
    promo: TotalsPromo | null;
    client: { display_name: string } | null;
    property: { id: string; line1: string | null; city: string | null; region: string | null; postal_code: string | null } | null;
    /** What each option's price is worked out from, and the work named on it. */
    lines: Array<{ id: string; name: string; option_id: string | null; quantity: number; unit_price: number; taxable: boolean; optional: boolean; selected: boolean }>;
    /** Its options, when it offers two or three. */
    options: Array<{ id: string }>;
    jobs: Array<{ id: string; status: string; updated_at: string; invoices: Array<{ status: string; total: number; balance_due: number }> }>;
  } | null;
}

/** A project in the list: measured on the map (its newest takeoff), priced on the calculator (its area), or only started. */
interface ListRow extends StripRow {
  quote: NonNullable<ProjectRow["quote"]>;
  updated_at: string;
  takeoff: ProjectRow | null;
  sqft: number | null;
  /** Priced on the calculator, without a takeoff. */
  priced?: boolean;
}

type Filter = "open" | "done" | "closed" | "all";

/** Still being worked on: not lost or archived, and its job (if any) not finished. */
const isOpen = (r: ListRow) => isOpenProject(r.quote);

/** Service or work names in a compact list; English keeps the list page's comma joining. */
const nameList = (names: readonly string[]) => (t.locale === "en" ? names.join(", ") : andList(names, t));

const nameListWithMore = (names: readonly string[], shown: number) => {
  if (names.length <= shown) return nameList(names);
  const extra = names.length - shown;
  if (t.locale === "en") return t("{names} and {count} more", { names: names.slice(0, shown).join(", "), count: extra });
  return andList([...names.slice(0, shown), t("{count} more", { count: extra })], t);
};

/** Whether a project has the words typed: its name, client, street or quote number. */
const matches = (r: ListRow, term: string) => {
  const q = r.quote;
  const number = term.replace(/^#/, "");
  return (
    [q.title, pavingQuoteTitleText(q.title), q.client?.display_name, q.property?.line1, q.property?.city].some((v) => v?.toLowerCase().includes(term)) ||
    (/^\d+$/.test(number) && String(q.number ?? "") === number)
  );
};

/** A group's dot, in its stage's color. */
const GROUP_TONE: Record<ProjectGroupKey, string> = {
  changes: "var(--warning)",
  won: "var(--job)",
  invoice: "var(--invoice)",
  ready: "var(--quote)",
  sent: "var(--quote)",
  unpaid: "var(--invoice)",
  working: "var(--req)",
  job: "var(--job)",
  done: "var(--text-4)",
  closed: "var(--text-4)",
};

export function PavingPage() {
  const session = useSession();
  const { company } = session;
  const [params, setParams] = useSearchParams();
  const [filter, setFilter] = useState<Filter>("open");
  const [search, setSearch] = useState("");
  const term = useDeferredValue(search.trim().toLowerCase());
  const canSell = hasRole(session, "admin", "office", "estimator");

  const projects = useQuery({
    queryKey: ["paving-projects", company.id],
    queryFn: async () => {
      const db = supabase();
      const [takeoffs, worksheets, quotes] = await Promise.all([
        // Not the roofs made in Roofing: a business with both would lose its older lots to the 200.
        db.from("measurements").select(`${TAKEOFF_FIELDS}, geojson, quote:quotes!inner(${QUOTE_FIELDS})`).or("work_kind.eq.paving,work_kind.is.null", { referencedTable: "quote" }).order("updated_at", { ascending: false }).limit(200),
        db.from("paving_worksheets").select(`updated_at, sqft:data->input->sqft, quote:quotes(${QUOTE_FIELDS})`).order("updated_at", { ascending: false }).limit(200),
        db.from("quotes").select(QUOTE_FIELDS).eq("work_kind", "paving").order("updated_at", { ascending: false }).limit(200),
      ]);
      // One row per project: its newest takeoff. A lot drawn as plain shapes is still a lot when its quote was made here.
      const seen = new Set<string>();
      const measured = (unwrap(takeoffs) as unknown as ProjectRow[]).filter((r) => r.quote && (isPaving(r) || r.quote.work_kind === "paving") && !seen.has(r.quote.id) && seen.add(r.quote.id));
      // The ones priced on the calculator without a takeoff.
      const priced = (unwrap(worksheets) as unknown as Array<{ updated_at: string; sqft: unknown; quote: ProjectRow["quote"] }>).filter((w) => w.quote && !seen.has(w.quote.id) && seen.add(w.quote.id));
      // And the ones started and not measured or priced yet, so a takeoff left before saving isn't lost.
      const started = (unwrap(quotes) as unknown as Array<NonNullable<ProjectRow["quote"]>>).filter((q) => !seen.has(q.id));
      const rows: ListRow[] = [
        ...measured.map((r) => ({ quote: r.quote!, updated_at: r.updated_at, takeoff: r, sqft: null })),
        ...priced.map((w) => ({ quote: w.quote!, updated_at: w.updated_at, takeoff: null, sqft: typeof w.sqft === "number" ? w.sqft : null, priced: true })),
        ...started.map((q) => ({ quote: q, updated_at: q.updated_at, takeoff: null, sqft: null })),
      ];
      return rows.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    },
  });
  const newTakeoff = () => setParams({ new: "1" });

  if (projects.isPending) return <InboxPageSkeleton tabs={2} groups={2} rows={4} />;
  const all = projects.data ?? [];
  const open = all.filter(isOpen);
  const done = all.filter((r) => projectGroup(r.quote) === "done");
  const closed = all.filter((r) => projectGroup(r.quote) === "closed");
  const shown = ({ open, done, closed, all } satisfies Record<Filter, ListRow[]>)[filter].filter((r) => !term || matches(r, term));

  return (
    <>
      <PageHeader
        title={t("Paving")}
        // The steps under the header say how a job moves until there's a project; after that the money
        // says where things stand, so there's no lead line.
        actions={
          canSell && (
            <>
              <Link className="btn" to="/paving/calculator"><Icon name="calculator" size={16} />{t("Calculator")}</Link>
              <Button variant="primary" icon="plus" onClick={newTakeoff}>{t("New takeoff")}</Button>
            </>
          )
        }
      />

      {!all.length && (
        <ol className={styles.steps} aria-label={t("How a paving job moves")}>
          {STEPS.map((step, i) => (
            <li key={step.id} className={styles.step}>
              <b className={styles.stepNumber} aria-hidden="true">{i + 1}</b>
              <span className={styles.stepText}>
                <span className={styles.stepLabel}>{t(step.label)}</span>
                {t(step.text)}
              </span>
              {i < STEPS.length - 1 && <span className={styles.stepChevron}><Icon name="chevronRight" size={14} /></span>}
            </li>
          ))}
        </ol>
      )}

      {projects.error ? (
        <ErrorState error={projects.error} onRetry={() => projects.refetch()} />
      ) : !all.length ? (
        <EmptyState icon="area" title={t("No paving takeoffs yet")} action={canSell && <Button icon="plus" onClick={newTakeoff}>{t("Start a takeoff")}</Button>}>
          {t("Pick a client and an address, outline the asphalt and mark the striping on the aerial, and the quantities price themselves into a proposal.")}
        </EmptyState>
      ) : (
        <>
          {open.length > 0 && <MoneyStrip rows={open} />}
          <Toolbar
            filters={
              <FilterTabs
                label={t("Filter projects")}
                value={filter}
                onChange={setFilter}
                options={[
                  { value: "open", label: t("Open", { context: "projects" }), count: open.length },
                  { value: "done", label: t("Done", { context: "projects" }), count: done.length, hidden: !done.length },
                  { value: "closed", label: t("Lost or archived", { context: "projects" }), count: closed.length, hidden: !closed.length },
                  { value: "all", label: t("All", { context: "projects" }), count: all.length },
                ]}
              />
            }
            search={<SearchField value={search} onChange={setSearch} placeholder={t("Find a project, client or street")} label={t("Search projects")} />}
          />
          {!shown.length ? (
            term ? (
              <EmptyState icon="search" title={t("No projects match")} action={<Button onClick={() => setSearch("")}>{t("Clear search")}</Button>} />
            ) : (
              <EmptyState icon="check" title={filter === "open" ? t("Nothing open") : t("None here")} action={<Button onClick={() => setFilter("all")}>{t("Show all projects")}</Button>}>
                {filter === "open" ? t("Every project is done, lost or archived.") : t("No projects are in this list yet.")}
              </EmptyState>
            )
          ) : (
            <div className={list.groups} aria-label={t("Paving projects")} role="region">
              {groupProjects(shown).map((g) => {
                const sum = g.key === "working" || g.key === "closed" ? null : g.rows.reduce((t, r) => t + priceOf(r.quote).amount, 0);
                return (
                  <section key={g.key} className={list.group} aria-labelledby={`grp-${g.key}`}>
                    <header className={list.groupHead}>
                      <i style={{ background: GROUP_TONE[g.key] }} aria-hidden="true" />
                      <h2 id={`grp-${g.key}`}>{t(g.label)}</h2>
                      <span className={list.count}>{g.rows.length}</span>
                      {sum !== null && sum > 0 && <span className={list.sum}>{formatMoney(sum)}</span>}
                    </header>
                    <ul className={list.rows}>
                      {g.rows.map((r) => <ProjectRowView key={r.quote.id} row={r} canSell={canSell} />)}
                    </ul>
                  </section>
                );
              })}
              <p className={list.foot}>{footText(filter, shown.length)}</p>
            </div>
          )}
        </>
      )}

      {hasRole(session, "admin") && <PriceBook />}

      <NewTakeoffDialog open={params.get("new") === "1"} onClose={() => setParams({}, { replace: true })} />
    </>
  );
}

/** What a project is worth in the list: from its cheapest option until it's signed, else its total. */
function priceOf(q: ListRow["quote"]): { amount: number; from: boolean } {
  const from = q.options?.length && !SIGNED.includes(q.status) ? lowestOption(q) : null;
  return from !== null ? { amount: from, from: true } : { amount: q.lines.length ? Number(q.total) : 0, from: false };
}

/** The count under the groups, with the filter's word where there is one. */
function footText(filter: Filter, count: number): string {
  if (filter === "open") return t.plural(count, { one: "{count} open project", other: "{count} open projects" });
  if (filter === "done") return t.plural(count, { one: "{count} done project", other: "{count} done projects" });
  if (filter === "closed") return t.plural(count, { one: "{count} lost or archived project", other: "{count} lost or archived projects" });
  return t.plural(count, { one: "{count} project", other: "{count} projects" });
}

/**
 * The open projects' money: four equal columns (and waiting to be paid when something is) over one
 * bar sized by what each is worth. Being priced has no price yet, so it's counted and left off the bar.
 */
function MoneyStrip({ rows }: { rows: ListRow[] }) {
  const cols = moneyStrip(rows, (r) => priceOf(r.quote as ListRow["quote"]).amount);
  const money = cols.filter((c) => c.amount !== null && c.amount > 0);
  const summary = money.map((c) => t("{label} {amount}", { label: c.label, amount: formatMoney(c.amount!) })).join(", ");
  return (
    <section className={list.strip} aria-label={t("Where the open projects stand")}>
      <div className={list.cols} style={{ gridTemplateColumns: `repeat(${cols.length}, minmax(0, 1fr))` }}>
        {cols.map((c) => (
          <div key={c.key} className={list.col}>
            <span className={list.k}><i style={{ background: c.color }} aria-hidden="true" />{c.label}</span>
            <b className={list.v}>{c.amount === null ? t.plural(c.count, { one: "{count} project", other: "{count} projects" }) : c.count ? formatMoney(c.amount) : t("None")}</b>
            <span className={list.n}>{c.note}</span>
          </div>
        ))}
      </div>
      {money.length > 0 && (
        <div className={list.bar} role="img" aria-label={t("The open projects' money: {summary}", { summary })}>
          {money.map((c) => <i key={c.key} style={{ flexGrow: c.amount!, background: c.color }} title={t("{label}: {amount}", { label: c.label, amount: formatMoney(c.amount!) })} />)}
        </div>
      )}
    </section>
  );
}

/** Its next step, as one quiet button: where the work is for the group it's in. */
function nextStep(r: ListRow, canSell: boolean): { label: string; to: string } | null {
  const q = r.quote;
  const page = `/paving/${q.id}`;
  const job = q.jobs?.[0];
  switch (projectGroup(q)) {
    case "changes":
      return { label: t("Revise"), to: `${page}#estimate` };
    case "won":
      return { label: t("Schedule"), to: `${page}#schedule` };
    case "invoice":
      return job ? { label: t("Invoice"), to: `/jobs/${job.id}?invoice=1` } : { label: t("Open"), to: page };
    case "ready":
      return { label: t("Send"), to: page };
    case "working":
      if (!canSell) return { label: t("Open"), to: page };
      return r.takeoff || r.priced ? { label: t("Price it"), to: `${page}#estimate` } : { label: t("Take off"), to: measureLinkFor({ id: "paving" }, { id: q.id, property: q.property }, null) };
    case "job":
    case "unpaid":
      return job ? { label: t("Open the job"), to: `/jobs/${job.id}` } : { label: t("Open"), to: page };
    default:
      return { label: t("Open"), to: page };
  }
}

/** Where it stands and since when, and what's next to know: "Signed Dec 11" and "deposit not billed". */
function stateLine(r: ListRow): { lead: string; sub: string } {
  const q = r.quote;
  const job = q.jobs?.[0];
  const updated = t("updated {when}", { when: timeAgo(r.updated_at) });
  switch (projectGroup(q)) {
    case "changes":
      return { lead: t("Changes asked for"), sub: updated };
    case "won": {
      const deposit = q.deposit_invoice_id ? t("deposit billed") : Number(q.deposit_percent) > 0 || Number(q.deposit_amount) > 0 ? t("deposit not billed") : t("no deposit asked");
      return { lead: q.approved_at ? t("Signed {date}", { date: shortDate(q.approved_at) }) : t("Signed", { context: "proposal" }), sub: deposit };
    }
    case "invoice":
      return owed(job) === "unsent" ? { lead: t("Invoice not sent"), sub: t("job updated {when}", { when: timeAgo(job!.updated_at) }) } : { lead: t("Job finished"), sub: t("updated {when}", { when: timeAgo(job!.updated_at) }) };
    case "ready":
      return { lead: t("Not sent yet"), sub: updated };
    case "sent":
      return { lead: q.sent_at ? t("Sent {when}", { when: timeAgo(q.sent_at) }) : t("Sent", { context: "proposal" }), sub: q.valid_until ? t("good until {date}", { date: shortDate(q.valid_until) }) : t("waiting for a yes") };
    case "working":
      if (r.takeoff) return { lead: t("To price"), sub: t("takeoff {date}", { date: shortDate(r.takeoff.updated_at) }) };
      if (r.priced) return { lead: t("To price"), sub: t("on the calculator") };
      return { lead: t("To take off"), sub: t("started {when}", { when: timeAgo(q.updated_at) }) };
    case "unpaid":
      return { lead: t("Waiting to be paid"), sub: t("invoice sent, {updated}", { updated }) };
    case "job":
      return { lead: t("In progress"), sub: job ? t("job updated {when}", { when: timeAgo(job.updated_at) }) : updated };
    default:
      return { lead: stageLabel(q, Boolean(r.takeoff)).label, sub: updated };
  }
}

/** One project: the lot, its name and client, what was measured, where it stands, its price and its next step. */
function ProjectRowView({ row: r, canSell }: { row: ListRow; canSell: boolean }) {
  const q = r.quote;
  const state = stateLine(r);
  const price = priceOf(q);
  const sections = r.takeoff ? sectionsOf(r.takeoff) : [];
  const measured = r.takeoff ? measuredLine(sections, Number(r.takeoff.total_area_sqft)) : r.priced ? { lead: r.sqft ? t("{amount} sq ft", { amount: formatNumber(r.sqft) }) : t("Priced on the calculator"), sub: t("No takeoff") } : { lead: t("Not measured yet"), sub: "" };
  // The work named on it, lower-cased to read as a phrase: "sealcoat, hot-pour crack seal and 2 more".
  const work = [...new Set(q.lines.map((l) => {
    const name = translateLine(t.locale, l.name);
    return name.charAt(0).toLowerCase() + name.slice(1);
  }))];
  const workWords = nameListWithMore(work, 2);
  const place = q.property?.line1 ?? q.property?.city ?? null;
  const next = nextStep(r, canSell);
  const geojson = r.takeoff?.geojson;
  return (
    <li className={list.row}>
      <span className={list.thumb} aria-hidden="true">
        {geojson ? <LotSketch geojson={geojson} w={76} h={54} detail={false} className={sketch.thumb} /> : <span className={list.blank}><Icon name={r.priced ? "calculator" : "area"} size={16} /></span>}
      </span>
      <span className={list.who}>
        <Link to={`/paving/${q.id}`} className={list.name}>{pavingQuoteTitleText(q.title)}</Link>
        <span className={list.sub}>{[q.client?.display_name, place].filter(Boolean).join(" · ") || (q.number ? t("Quote {number}", { number: q.number }) : t("No client yet"))}</span>
      </span>
      <span className={cx(list.what, list.wide)}>
        <span>{measured.lead}</span>
        <span className={list.sub}>{workWords || measured.sub || (q.options?.length ? t.plural(q.options.length, { one: "{count} option", other: "{count} options" }) : "")}</span>
      </span>
      <span className={list.state}>
        <span className={list.stage}>{state.lead}</span>
        <span className={cx(list.sub, list.wide)}>{state.sub}</span>
      </span>
      <span className={list.price}>
        {price.amount > 0 ? <b>{price.from ? t("From {amount}", { amount: formatMoneyCents(price.amount) }) : formatMoneyCents(price.amount)}</b> : <span className={list.sub}>{t("Not priced")}</span>}
        {price.amount > 0 && <span className={cx(list.sub, list.wide)}>{price.from ? t.plural(q.options.length, { one: "{count} option", other: "{count} options" }) : q.jobs?.length ? t("job total") : t("with tax")}</span>}
      </span>
      <span className={cx(list.go, list.wide)}>{next && <Link className="btn btn-sm" to={next.to}>{next.label}</Link>}</span>
    </li>
  );
}

/**
 * The paving services a price list is missing, as one quiet line under the projects: each takeoff
 * item prices from a service with a formula (sealcoat from sealcoat_sqft, striping from stripe_ft),
 * and this adds the standard ones. Nothing shows once the price list has them all.
 */
function PriceBook() {
  const { company } = useSession();
  const queryClient = useQueryClient();
  const preset = useStarterPreset("paving");
  const standard = preset?.services ?? [];
  const services = useQuery({
    queryKey: ["services", company.id, "preset-keys"],
    queryFn: async () => unwrap(await supabase().from("services").select("preset_key").eq("company_id", company.id)),
  });
  const missing = services.data ? missingPresetServices(services.data, standard) : [];
  const add = useMutation({
    meta: { success: (r: { added: string[] }) => (r.added.length ? t.plural(r.added.length, { one: "Added {count} paving service to your price list", other: "Added {count} paving services to your price list" }) : t("Your price list already has them")) },
    mutationFn: () => api.post<{ added: string[] }>("/paving/services"),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["services"] }),
  });
  if (!preset || !services.data || !missing.length) return null;
  const names = nameListWithMore(missing.map((m) => m.name), 3);
  return (
    <div className={styles.nudge} role="group" aria-label={t("Price book")}>
      <Icon name="book" size={15} />
      <span className={styles.nudgeText} title={t("Each takeoff item prices from a service in your price list with a formula, like sealcoat from sealcoat_sqft or striping from stripe_ft.")}>
        {t.plural(missing.length, { one: "Your price list is missing {count} standard paving service: {names}.", other: "Your price list is missing {count} standard paving services: {names}." }, { names })}
      </span>
      <button type="button" className={styles.nudgeAction} disabled={add.isPending} aria-busy={add.isPending || undefined} onClick={() => add.mutate()}>
        {add.isPending && <span className="spinner" style={{ width: 12, height: 12 }} aria-hidden="true" />}
        {missing.length === 1 ? t("Add it") : t("Add them")}
      </button>
      <Link className={styles.nudgeLink} to="/settings?tab=prices">{t("Price list")}</Link>
    </div>
  );
}
