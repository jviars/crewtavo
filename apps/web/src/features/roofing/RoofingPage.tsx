/**
 * Roofing: a roof estimate from one place, once Roofing is installed (Trade-Roofing-List on the
 * design canvas). Start from an address and a roof package, then each project walks through
 * measuring the roof, the estimate, the price range the homeowner is sent, the site visit, the
 * schedule and the invoice (RoofingProjectPage).
 *
 * The page: Packages (and ABC Supply's catalog once it's connected) and New estimate; the pipeline
 * as one bar and four figures: what's being priced, what's out with homeowners (from the low end of
 * each range), what's signed and in work, and what's to bill; then Open, Done, Lost and All with a
 * find box, and the projects grouped by what needs doing first (flow/projects.ts groupRoofProjects),
 * each group with its count and sum. A row is the roof's picture, the project with its homeowner
 * and street, the roof and its package (or how many options), where it is, its price (the range the
 * homeowner was sent, the cheapest option, or the total) and the one thing to do next. A business
 * with no roof packages yet is offered the standard ones.
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState, type CSSProperties } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { PageHeader } from "@/components/ui/PageHeader";
import { Loading, Skeleton } from "@/components/ui/Skeleton";
import { EmptyState, ErrorState } from "@/components/ui/States";
import { FilterTabs, SearchField, Toolbar } from "@/components/ui/Toolbar";
import { formatMoney, formatNumber } from "@/lib/format";
import { can, hasRole, useSession } from "@/lib/session";
import { CATALOG, useSupplier } from "../materials/data";
import { usePictures } from "../measure/drawings";
import { NewTakeoffDialog } from "../paving/NewTakeoffDialog";
import { isRoofingCompany, roofSummary, toSchedule } from "./data";
import { lowestOption, SIGNED } from "./flow/model";
import { localizedOnSiteReasonFragment } from "./flow/onSiteReason";
import {
  GROUP_TONE,
  groupRoofProjects,
  isOpenProject,
  matchesProject,
  projectGroup,
  projectPipeline,
  projectPrice,
  rowAmount,
  rowState,
  useRoofingProjects,
  useSiteVisits,
  type PipePart,
  type ProjectGroupKey,
  type ProjectRow,
} from "./flow/projects";
import styles from "./flow/projects.module.css";
import { canSetUpRoofing, packagesKey, setUpRoofing, setupMessage, useRoofPackages } from "./packages";
import { roofingQuoteTitleText } from "./quoteTitle";
import { T, t } from "@/lib/i18n";

type Which = "open" | "done" | "lost" | "all";

const isLost = (r: ProjectRow) => ["lost", "archived"].includes(r.quote.status);

/** Roofing's list, or how to get it for a business that hasn't installed Roofing (the page still opens by its address). */
export function RoofingPage() {
  const session = useSession();
  return isRoofingCompany(session.company) ? <RoofingList /> : <RoofingNotInstalled />;
}

/** What a Roofing page shows a business that hasn't installed Roofing. */
export function RoofingNotInstalled() {
  const session = useSession();
  const canInstall = hasRole(session, "admin") && can(session, "apps");
  return (
    <>
      <PageHeader title={t("Roofing")} />
      <EmptyState icon="roofing" title={t("Roofing isn't installed")} action={canInstall && <Link className="btn btn-primary" to="/apps/roofing">{t("Install Roofing")}</Link>}>
        {canInstall ? t("Measure a roof, price it from a package and send the homeowner a range. Install it to bring back any roof estimates you had.") : t("Ask an owner or admin to install Roofing from Apps.")}
      </EmptyState>
    </>
  );
}

const tone = (t: string | null) => (t ? ({ "--c": `var(--${t})` } as CSSProperties) : undefined);

function RoofingList() {
  const session = useSession();
  const tz = session.company.timezone;
  const [params, setParams] = useSearchParams();
  const [which, setWhich] = useState<Which>("open");
  const [search, setSearch] = useState("");
  const canSell = hasRole(session, "admin", "office", "estimator");
  const projects = useRoofingProjects();
  const visits = useSiteVisits().data;
  const supplier = useSupplier();
  const packages = useRoofPackages();

  const all = projects.data ?? [];
  const open = all.filter((r) => isOpenProject(r.quote));
  const lost = all.filter(isLost);
  const done = all.filter((r) => !isOpenProject(r.quote) && !isLost(r));
  const shown = which === "open" ? open : which === "done" ? done : which === "lost" ? lost : all;
  const rows = shown.filter((r) => matchesProject(r.quote, search));
  const groups = useMemo(() => groupRoofProjects(rows), [rows]);
  const pictures = usePictures(all.map((r) => r.takeoff?.snapshot_path));
  const pipeline = useMemo(
    () => projectPipeline(open.map((r) => ({ group: projectGroup(r.quote, Boolean(r.takeoff)), price: priceOf(r), toSchedule: Boolean(r.quote.jobs[0] && toSchedule(r.quote.jobs[0])) }))),
    [open],
  );
  const start = () => setParams({ new: "1" });
  const dialog = <NewTakeoffDialog trade="roofing" open={params.get("new") === "1"} onClose={() => setParams({}, { replace: true })} />;

  const header = (
    <>
      <PageHeader
        title={t("Roofing")}
        actions={
          <>
            {supplier.data && <Link className="btn" to={CATALOG}><Icon name="truck" size={16} />{t("Catalog")}</Link>}
            <Link className="btn" to="/roofing/packages"><Icon name="package" size={16} />{t("Packages")}{packages.data?.length ? <span className="badge">{packages.data.length}</span> : null}</Link>
            {canSell && <Button variant="primary" icon="plus" onClick={start}>{t("New estimate")}</Button>}
          </>
        }
      />
      <SetupPackages />
    </>
  );

  if (projects.isPending) {
    return (
      <>
        {header}
        <Loading label={t("Loading roofing projects")}>
          <div className="stack-lg">
            <Skeleton height={8} radius={4} />
            <div className={styles.pipe}>{[0, 1, 2, 3].map((i) => <div key={i} className={styles.pipeCell}><Skeleton width={110} height={12} /><Skeleton width={140} height={26} /><Skeleton width={160} height={12} /></div>)}</div>
            <div className="row-between"><Skeleton width={220} height={36} radius={10} /><Skeleton width={260} height={36} radius={8} className="hide-mobile" /></div>
            {[0, 1, 2, 3].map((i) => <div key={i} className={styles.rowSkel}><Skeleton width={76} height={54} radius={8} /><span className="stack-sm grow"><Skeleton width="40%" height={14} /><Skeleton width="60%" height={12} /></span></div>)}
          </div>
        </Loading>
        {dialog}
      </>
    );
  }

  return (
    <>
      {header}
      {projects.error ? (
        <ErrorState error={projects.error} onRetry={() => projects.refetch()} />
      ) : !all.length ? (
        <EmptyState icon="roofing" title={t("No roof estimates yet")} action={canSell && <Button icon="plus" onClick={start}>{t("Start a roof estimate")}</Button>}>
          {t("Pick a client, an address and a roof package, then outline the roof on the aerial. The squares, edges and tear-off price themselves from the package.")}
        </EmptyState>
      ) : (
        <>
          <Pipeline parts={pipeline} />
          <Toolbar
            filters={
              <FilterTabs<Which>
                label={t("Which projects")}
                value={which}
                onChange={setWhich}
                options={[
                  { value: "open", label: t("Open", { context: "roofing status" }), count: open.length },
                  { value: "done", label: t("Done", { context: "roofing status" }), count: done.length },
                  { value: "lost", label: t("Lost", { context: "roofing status" }), count: lost.length },
                  { value: "all", label: t("All", { context: "roofing status" }), count: all.length },
                ]}
              />
            }
            search={<SearchField value={search} onChange={setSearch} placeholder={t("Find a project or street")} label={t("Find a roofing project")} />}
          />
          {!rows.length ? (
            search.trim() ? (
              <EmptyState icon="search" title={t("No projects match")} action={<Button onClick={() => setSearch("")}>{t("Clear search")}</Button>} />
            ) : which === "open" ? (
              <EmptyState icon="roofing" title={t("No open projects")} action={<Button onClick={() => setWhich("all")}>{t("Show all {count}", { count: all.length })}</Button>}>
                {t("Every roof estimate here is signed and done, lost or archived.")}
              </EmptyState>
            ) : (
              <EmptyState icon="roofing" title={which === "done" ? t("Nothing done yet") : t("Nothing lost")}>
                {which === "done" ? t("A project lands here once its roof is on and it's paid.") : t("Estimates marked lost or archived land here.")}
              </EmptyState>
            )
          ) : (
            <div className={styles.groups} aria-label={t("Roofing projects")}>
              {groups.map((g) => {
                const sum = g.rows.reduce((total, r) => total + rowAmount(priceOf(r)), 0);
                const ranged = g.rows.some((r) => priceOf(r)?.kind === "range");
                return (
                  <section key={g.key} className={styles.group} aria-labelledby={`group-${g.key}`}>
                    <header className={styles.groupHead} style={tone(GROUP_TONE[g.key])}>
                      <h2 id={`group-${g.key}`}><i aria-hidden="true" />{t(g.label)}<span className={styles.groupCount}>{g.rows.length}</span></h2>
                      {sum > 0 && <span className={styles.groupSum}>{ranged ? t("from {amount}", { amount: formatMoney(sum) }) : formatMoney(sum)}</span>}
                    </header>
                    <ul className={styles.rows}>
                      {g.rows.map((r) => (
                        <ProjectRowView
                          key={r.quote.id}
                          row={r}
                          group={g.key}
                          visit={visits?.get(r.quote.id)}
                          picture={r.takeoff?.snapshot_path ? pictures.data?.[r.takeoff.snapshot_path] : undefined}
                          tz={tz}
                          canSell={canSell}
                        />
                      ))}
                    </ul>
                  </section>
                );
              })}
              <p className={styles.foot}>{which === "open" ? t.plural(rows.length, { one: "{count} project open", other: "{count} projects open" }, { count: rows.length }) : t.plural(rows.length, { one: "{count} project", other: "{count} projects" }, { count: rows.length })}</p>
            </div>
          )}
        </>
      )}
      {dialog}
    </>
  );
}

/** Options not chosen yet: from the cheapest. Once signed, the total is the one chosen. */
function priceOf(r: ProjectRow) {
  const q = r.quote;
  const lowest = q.options?.length && !SIGNED.includes(q.status) ? lowestOption(q) : null;
  return projectPrice(q, lowest);
}

/** The pipeline: a bar with the money in each part, then the four parts' figures. */
function Pipeline({ parts }: { parts: PipePart[] }) {
  const money = parts.filter((p) => p.amount);
  const total = money.reduce((sum, p) => sum + (p.amount ?? 0), 0);
  const figure = (p: PipePart) =>
    p.amount === null
      ? t.plural(p.count, { one: "{count} project", other: "{count} projects" }, { count: p.count })
      : p.from
        ? t("from {amount}", { amount: formatMoney(p.amount) })
        : formatMoney(p.amount);
  const words = parts.map((p) => `${p.label}: ${figure(p)}`).join("; ");
  return (
    <section className={styles.pipeWrap} aria-label={t("Where the roofs stand")}>
      {total > 0 && (
        <div className={styles.bar} role="img" aria-label={words}>
          {money.map((p) => <span key={p.key} style={{ flexGrow: p.amount ?? 0, ...tone(p.tone) }} />)}
        </div>
      )}
      <dl className={styles.pipe}>
        {parts.map((p) => (
          <div key={p.key} className={styles.pipeCell} style={tone(p.tone)}>
            <dt><i aria-hidden="true" />{p.label}</dt>
            <dd className={styles.pipeFig} data-none={p.count === 0 || undefined}>
              {p.count === 0 ? t("None") : figure(p)}
            </dd>
            <dd className={styles.pipeSub}>{p.count === 0 ? t("nothing here now") : p.sub}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** What a row's one button does, by its group. */
function rowAction(row: ProjectRow, group: ProjectGroupKey): { label: string; to: string } {
  const id = row.quote.id;
  const job = row.quote.jobs[0];
  switch (group) {
    case "visit": return { label: t("Open the visit"), to: `/roofing/${id}/visit` };
    case "onsite":
    case "measure": return { label: t("Measure"), to: `/roofing/${id}` };
    case "changes": return { label: t("Revise"), to: `/roofing/${id}` };
    case "signed": return { label: t("Schedule"), to: job ? `/jobs/${job.id}` : `/roofing/${id}` };
    case "invoice": return { label: t("Invoice"), to: job ? `/jobs/${job.id}?invoice=1` : `/roofing/${id}` };
    case "price": return { label: t("Price it"), to: `/roofing/${id}` };
    case "send": return { label: t("Send"), to: `/roofing/${id}` };
    case "range":
    case "sign": return { label: t("Remind"), to: `/roofing/${id}` };
    default: return { label: t("Open"), to: `/roofing/${id}` };
  }
}

/** One project: the roof's picture, the project and its homeowner, the roof, where it is, its price and the one thing to do. */
function ProjectRowView({ row, group, visit, picture, tz, canSell }: { row: ProjectRow; group: ProjectGroupKey; visit?: string; picture?: string; tz: string; canSell: boolean }) {
  const q = row.quote;
  const street = q.property?.line1?.trim();
  const price = priceOf(row);
  const state = rowState(row, group, visit, tz);
  const action = rowAction(row, group);
  const reason = q.measure_on_site_reason?.trim() ? localizedOnSiteReasonFragment(q.measure_on_site_reason) : null;
  return (
    <li className={styles.row}>
      <span className={styles.thumb} aria-hidden="true">
        {picture ? <img src={picture} alt="" loading="lazy" /> : <Icon name={row.takeoff ? "clipboard" : "ruler"} size={18} />}
      </span>
      <span className={styles.who}>
        <Link className={styles.title} to={`/roofing/${q.id}`}>{roofingQuoteTitleText(q.title)}</Link>
        <span className={styles.subline}>{[q.client?.display_name, street].filter(Boolean).join(" · ") || (q.number ? t("Estimate #{number}", { number: q.number }) : "")}</span>
      </span>
      <span className={styles.cell}>
        <span>{row.takeoff ? roofSummary(row.takeoff, formatNumber) : t("Not measured")}</span>
        <small>{row.takeoff ? (q.options?.length ? t.plural(q.options.length, { one: "{count} option", other: "{count} options" }, { count: q.options.length }) : (q.package?.name ?? null)) : q.measure_on_site_at ? (reason ?? t("to measure on site")) : t("nothing drawn yet")}</small>
      </span>
      <span className={styles.cell}>
        <span className={styles.state}>{state.what}</span>
        {state.sub && <small>{state.sub}</small>}
      </span>
      <span className={styles.price}>
        {price?.kind === "range" ? (
          <T text="<b>{low}</b><small>to {high}</small>" low={formatMoney(price.low)} high={formatMoney(price.high)} b={(inner) => <b>{inner}</b>} small={(inner) => <small>{inner}</small>} />
        ) : price?.kind === "from" ? (
          <T text="<b>from {amount}</b><small>cheapest option</small>" amount={formatMoney(price.amount)} b={(inner) => <b>{inner}</b>} small={(inner) => <small>{inner}</small>} />
        ) : price ? (
          <><b>{formatMoney(price.amount)}</b><small>{t("estimate")}</small></>
        ) : (
          <small>{t("Not priced")}</small>
        )}
      </span>
      <span className={styles.act}>{canSell && <Link className="btn btn-sm" to={action.to}>{action.label}<span className="sr-only">: {roofingQuoteTitleText(q.title)}</span></Link>}</span>
    </li>
  );
}

/**
 * For a business with no roof packages yet (and someone who can set them up): the standard three
 * from the price list, adding any standard roofing services it's missing on the way.
 */
function SetupPackages() {
  const session = useSession();
  const queryClient = useQueryClient();
  const canSetUp = canSetUpRoofing(session);
  const packages = useRoofPackages({ enabled: canSetUp });
  const setup = useMutation({
    meta: { success: setupMessage },
    mutationFn: setUpRoofing,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: packagesKey(session.company.id) });
      queryClient.invalidateQueries({ queryKey: ["services", session.company.id] });
    },
  });
  if (!canSetUp || !packages.data || packages.data.length > 0) return null;
  return (
    <section className="callout callout-info" aria-labelledby="roofing-setup">
      <Icon name="package" size={16} />
      <div className="grow">
        <h2 id="roofing-setup" className={styles.calloutTitle}>{t("Set up your roof packages")}</h2>
        {t("A package prices a whole roof in one tap: the shingles or metal by the square, the tear-off, edges and pipe boots, and quick adds for the extras. Start with Architectural shingle, Designer shingle and Standing-seam metal, made from your price list. You can change them any time.")}
      </div>
      <span className="row" style={{ gap: 12, flex: "none" }}>
        <Link to="/roofing/packages" className="link-btn small">{t("See packages")}</Link>
        <Button size="sm" icon="package" loading={setup.isPending} onClick={() => setup.mutate()}>{t("Set up the standard packages")}</Button>
      </span>
    </section>
  );
}
