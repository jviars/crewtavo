/**
 * One paving project, start to finish, on one page (ProjectFlow): the takeoff from the map, the
 * estimate, the proposal the client signs online, the job and its schedule, and the invoices.
 *
 * The estimate is laid out as Trade-Paving-Estimate draws it: what the asphalt is getting, the lines
 * in one table (each from the takeoff says so), then "The takeoff can price these too", the price
 * list's services not on it yet as dashed chips to add with a tap, and a line to the calculator for
 * the paving itself. While the estimate is the step the project is at, its way forward (add them
 * all, or the calculator) is the band's green button above it (EstimateProps.onForward).
 *
 * The estimate prices the paving on the calculator first (PavingCalculatorPage, with the takeoff's
 * asphalt filled in), and the extras from the price list: services whose formulas read the takeoff's
 * items, like sealcoat, striping, crack seal and patching. Price-list services that price the
 * asphalt itself (data.ts pavesAsphalt) aren't offered beside the calculator, so the same asphalt is
 * never priced in two places; one already on an estimate shows, to be taken off, and says so.
 *
 * What's on the estimate is listed once, in its table, and a line from the price list is taken off
 * there; above it are only the services not on it yet, each added with a tap. Those are the ones
 * with a formula the takeoff has a value for, and the ones priced once a job (data.ts pricedOnce:
 * mobilization). A stall row is in the striping by the foot and in the striping by the stall (data.ts
 * stallPricing), so Add all prices it one way, and both on one estimate says so.
 *
 * The estimate can offer two or three options from packages (the options bar, quotes/
 * QuoteOptions.tsx). The lines listed are then the ones of the option being looked at and the shared
 * ones. A service added goes on that option alone, or on every option when that's chosen (rows.ts
 * lineDestination: the option's own services, and ones another option has its own line for, always
 * go on it alone). Taking a line off takes it off that option, or off every option when it's on
 * every option, as its row says.
 *
 * A job priced on the calculator with no takeoff has nothing to price extras from: its estimate is
 * its worksheet and its lines.
 */
import { andList } from "@crewtavo/core/andList";
import { PAVING_ITEMS } from "@crewtavo/core/paving";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Button, cx, useJustDone } from "@/components/ui/Button";
import { DecimalInput } from "@/components/ui/DecimalInput";
import { Icon } from "@/components/ui/Icon";
import { EmptyState } from "@/components/ui/States";
import { api, supabase, unwrap } from "@/lib/api";
import { formatMoney, formatNumber } from "@/lib/format";
import { useSession } from "@/lib/session";
import { formatItemTotal, ItemSwatch } from "../measure/PavingItems";
import { optionTabs, quoteOptionsKey, viewedOption } from "../quotes/options";
import { QuoteOptions } from "../quotes/QuoteOptions";
import { destinationText, lineDestination, packageServices, type LinePlace } from "../roofing/estimate/rows";
import { useRoofPackages } from "../roofing/packages";
import { formulaValue, pavesAsphalt, pricedOnce, sectionsOf, serviceKind, stallPricing, STEPS, takeoffVariables, usesDepth, viewedLines } from "./data";
import { EstimateLines, formatAmount, ProjectFlow, SERVICE_FIELDS, type EstimateProps, type FlowTrade, type Line, type Service, type TakeoffProps } from "./ProjectFlow";
import styles from "./paving.module.css";
import look from "./project.module.css";
import { useWorksheets, WorksheetsCard } from "./WorksheetsCard";
import { calcText } from "./calculator";
import { msg, T, t } from "@/lib/i18n";
import { quantityUnit } from "@/lib/units";
import { documentTierWord } from "../documents/build";
import { localizedMeasurementTitle } from "../measure/measurementTitle";

const PAVING: FlowTrade = {
  id: "paving",
  name: msg("Paving"),
  path: "/paving",
  steps: STEPS,
  notFound: msg("That paving project wasn't found. It may have been deleted."),
  takeoff: {
    empty: msg("Measure the lot"),
    text: msg("Outline the asphalt, mark the striping, stalls and cracks on the aerial, or let Find paving outline it for you."),
    start: msg("Start the takeoff"),
    after: msg("After the takeoff"),
    first: msg("Measure the lot first; the estimate prices from the takeoff."),
  },
  sheet: {
    name: msg("takeoff sheet"),
    text: msg("The site plan with its scale, legend and quantities, so the client sees exactly what you're bidding."),
    missing: msg("Save the takeoff on the map first to make the sheet."),
  },
};

const ASPHALT_WORK = [
  { id: "seal", label: msg("Sealcoat it") },
  { id: "pave", label: msg("Pave it") },
  { id: "none", label: msg("Neither") },
] as const;
type AsphaltWork = (typeof ASPHALT_WORK)[number]["id"];

/** Service names as a sentence reads them; English keeps the existing simple "and" joining. */
const serviceList = (names: readonly string[]) => (t.locale === "en" ? names.join(" and ") : andList(names, t));

export function PavingProjectPage() {
  return <ProjectFlow trade={PAVING} takeoffView={(props) => <TakeoffSummary {...props} />} estimateView={(props) => <Estimate {...props} />} />;
}

function TakeoffSummary({ takeoff, picture }: TakeoffProps) {
  const sections = sectionsOf(takeoff);
  const items = PAVING_ITEMS.filter((item) => sections.some((s) => s.item === item.id));
  return (
    <div className={cx(styles.takeoff, !picture && styles.takeoffOne)}>
      {/* The lot itself is beside the page (the side column); its saved sheet opens here at full size. */}
      {picture && (
        <a href={picture} target="_blank" rel="noreferrer" className={styles.takeoffPicture}><img src={picture} alt={t("Takeoff sheet for {title}", { title: localizedMeasurementTitle(takeoff.title) })} /></a>
      )}
      {items.length ? (
        <dl className={styles.quantities} aria-label={t("Measured")}>
          {items.map((item) => (
            <div key={item.id}>
              <dt><ItemSwatch item={item} />{t(item.name)}</dt>
              <dd>{formatItemTotal(sections, item)}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="paving-step-note">{t("{amount} sq ft measured, with no paving items marked. Mark the shapes as asphalt, striping and so on to price each on its own line.", { amount: formatNumber(takeoff.total_area_sqft) })}</p>
      )}
      {!picture && <p className="paving-step-note">{t("No sheet saved yet. Save the takeoff on the map to make the sheet the proposal can show.")}</p>}
    </div>
  );
}

function Estimate({ quote, takeoff, editable, onChanged, current, onForward }: EstimateProps) {
  const { company } = useSession();
  const queryClient = useQueryClient();
  const panelId = useId();
  // The option looked at (looking changes nothing), with its tier word and its package's own services.
  const [viewing, setViewing] = useState<string | null>(null);
  const viewed = viewedOption(quote.options, viewing, quote.option_id);
  const tab = viewed ? (optionTabs(quote.options, quote.lines, quote).find((t) => t.option.id === viewed) ?? null) : null;
  const packages = useRoofPackages({ enabled: quote.options.length > 0 });
  const own = packageServices(tab?.option.package_id ? packages.data?.find((p) => p.id === tab.option.package_id) : null);
  const label = tab ? (tab.tier ? documentTierWord(tab.tier, t) : calcText(tab.option.name)) : "";
  // The lines the option looked at is made of: its own and the shared ones (all of them without options).
  const visible = viewedLines(quote.lines, viewed);
  // Where a service added goes: in the office, the option looked at, unless they say every option.
  const [place, setPlace] = useState<LinePlace>("only");
  const destination = (s: Service) => lineDestination(s, viewed, { own, lines: quote.lines, place });
  // The services a lot's estimate can take: priced from the takeoff by a formula, or once a job.
  const servicesQuery = useQuery({
    queryKey: ["services", company.id, "for-a-lot"],
    enabled: Boolean(takeoff),
    queryFn: async () => (unwrap(await supabase().from("services").select(SERVICE_FIELDS).eq("company_id", company.id).eq("active", true).order("sort").order("name")) as Service[]).filter((s) => s.formula || pricedOnce(s)),
  });
  const services = servicesQuery.data ?? [];
  const loadingServices = Boolean(takeoff) && servicesQuery.isPending;
  // The depth typed on the map, when the takeoff has one.
  const [depth, setDepth] = useState(() => String(sectionsOf(takeoff).find((s) => s.depth_in)?.depth_in ?? 2));
  const onEstimate = new Set(visible.map((l) => l.service_id).filter(Boolean));
  const kinds = useMemo(() => new Map(services.map((s) => [s.id, serviceKind(s.formula, s.name, s.category, s.preset_key)])), [services]);
  // Priced on the calculator: its worksheets, at the top of the estimate.
  const worksheets = useWorksheets(quote.id);
  const priced = (worksheets.data?.rows.length ?? 0) > 0;
  // What the asphalt gets decides what's offered; until someone picks, it follows what's on the estimate.
  const [picked, setWork] = useState<AsphaltWork | null>(null);
  const work: AsphaltWork = picked ?? (priced || visible.some((l) => l.service_id && kinds.get(l.service_id) === "pave") ? "pave" : "seal");
  const depthIn = Number(depth) > 0 ? Number(depth) : null;
  const vars = useMemo(() => (takeoff ? takeoffVariables(takeoff, depthIn) : null), [takeoff, depthIn]);
  // An item with a depth of its own in the price list (6 inches of stone base) is worked out at
  // that; the rest at the depth typed here. The server does the same (item_depths). One priced once a job is 1.
  const valueOf = (s: Service) => (!s.formula ? 1 : vars ? formulaValue(s.formula, s.default_depth_in != null ? { ...vars, depth_in: Number(s.default_depth_in) } : vars) : null);
  // The calculator prices the asphalt itself, so the price list's paving is only shown to take it off.
  const covered = useMemo(() => new Set(services.filter((s) => pavesAsphalt(s.formula, s.name, s.category, s.preset_key)).map((s) => s.id)), [services]);
  const rows = services
    .map((s) => ({ service: s, kind: kinds.get(s.id) ?? "other", qty: valueOf(s) }))
    .filter((r) => onEstimate.has(r.service.id) || ((r.qty ?? 0) > 0 && !covered.has(r.service.id) && (r.kind === "other" || r.kind === work)));
  const twice = priced ? rows.filter((r) => onEstimate.has(r.service.id) && covered.has(r.service.id)).map((r) => r.service.name) : [];
  const calculatorLink = `/paving/calculator?quote=${quote.id}`;
  const needsDepth = rows.some((r) => usesDepth(r.service.formula) && r.service.default_depth_in == null && (r.kind !== "pave" || work === "pave"));
  // A stall row's painted lines are in the striping by the foot, and its stalls in the striping by the stall.
  const stallRows = sectionsOf(takeoff).some((s) => s.item === "stall_row");
  const stallWay = (s: Service) => (stallRows ? stallPricing(s.formula) : null);
  const onByWay = (way: "foot" | "stall") => rows.filter((r) => onEstimate.has(r.service.id) && stallWay(r.service) === way).map((r) => r.service.name);
  const byFoot = onByWay("foot");
  const byStall = onByWay("stall");
  // Add all prices the rows one way: by the stall when that's what the estimate has, else by the foot.
  const rowsWay = byStall.length && !byFoot.length ? "stall" : "foot";
  const sameRows = rows.filter((r) => stallWay(r.service) === rowsWay).map((r) => r.service.name);
  /** Prices the stall rows the other way from the one this estimate goes by. */
  const pricesRowsAgain = (s: Service) => sameRows.length > 0 && ![null, rowsWay].includes(stallWay(s));

  const add = useMutation({
    mutationFn: async (list: Service[]) => {
      const sort = quote.lines.reduce((m, l) => Math.max(m, l.sort), 0);
      const lines = list.map((s, i) => {
        const value = valueOf(s) ?? 0;
        const byPrice = s.formula_target === "unit_price";
        return {
          company_id: company.id,
          quote_id: quote.id,
          option_id: destination(s),
          service_id: s.id,
          name: s.name,
          unit: s.unit,
          unit_price: byPrice ? Math.round(value * 100) / 100 : s.unit_price,
          unit_cost: s.unit_cost,
          taxable: s.taxable,
          formula: s.formula,
          quantity: byPrice ? 1 : value,
          sort: sort + i + 1,
        };
      });
      unwrap(await supabase().from("quote_line_items").insert(lines));
      // The server works the quantities out the same way, and links the takeoff to the quote.
      await api.post(`/quotes/${quote.id}/apply-measurement`, { measurement_id: takeoff!.id, item_depths: true, ...(depthIn ? { depth_in: depthIn } : {}) });
      // Priced for the first time: the proposal shows the takeoff sheet, unless someone turns it off.
      if (!quote.lines.length && takeoff!.snapshot_path && !takeoff!.show_on_quote) {
        unwrap(await supabase().from("measurements").update({ show_on_quote: true }).eq("id", takeoff!.id));
      }
    },
    onSuccess: onChanged,
  });
  // The one line: a shared one is on every option, so it comes off them all; another option keeps its own.
  const remove = useMutation({
    mutationFn: async (line: Line) => unwrap(await supabase().from("quote_line_items").delete().eq("id", line.id)),
    onSuccess: onChanged,
  });
  const reprice = useMutation({
    mutationFn: () => api.post(`/quotes/${quote.id}/apply-measurement`, { measurement_id: takeoff!.id, item_depths: true, ...(depthIn ? { depth_in: depthIn } : {}) }),
    onSuccess: onChanged,
  });
  const repriced = useJustDone(reprice);
  const notYet = rows.filter((r) => !onEstimate.has(r.service.id));
  const addable = notYet.filter((r) => r.qty !== null && !pricesRowsAgain(r.service));
  const busy = add.isPending || remove.isPending || reprice.isPending;

  const optionsChanged = () => {
    void queryClient.invalidateQueries({ queryKey: quoteOptionsKey(quote.id) });
    onChanged();
  };

  // The step the project is at: its way forward is the band's green button. Adding what the takeoff
  // prices, else the calculator for the paving.
  const forward = !current || !editable || !takeoff ? null : addable.length ? { key: "add", label: addable.length === 1 ? t("Add {service}", { service: addable[0]!.service.name }) : t("Add all {count}", { count: addable.length }) } : work === "pave" && !priced ? { key: "calc", label: t("Use the calculator") } : null;
  const addAll = useRef(() => {});
  addAll.current = () => add.mutate(addable.map((r) => r.service));
  const forwardKey = forward?.key ?? null;
  const forwardLabel = forward?.label ?? "";
  useEffect(() => {
    if (!onForward) return;
    onForward(
      !forwardKey
        ? null
        : forwardKey === "calc"
          ? { label: forwardLabel, icon: "calculator", to: calculatorLink }
          : { label: forwardLabel, icon: "plus", onClick: () => addAll.current(), loading: add.isPending, disabled: busy && !add.isPending },
    );
  }, [onForward, forwardKey, forwardLabel, calculatorLink, add.isPending, busy]);
  useEffect(() => () => onForward?.(null), [onForward]);

  const chips = editable && takeoff && (loadingServices || !rows.length || notYet.length > 0);
  return (
    <div className="paving-step-body">
      {(editable || quote.options.length > 0) && quote.lines.length > 0 && (
        <QuoteOptions quote={quote} options={quote.options} lines={quote.lines} viewing={viewing} onView={setViewing} mode="office" onChanged={optionsChanged} panelId={panelId} />
      )}
      {editable && takeoff && (
        <div className={look.tools}>
          <span className={look.toolField}>
            <span className={look.toolLabel} id={`${panelId}-work`}>{t("What's the asphalt getting?")}</span>
            <span className="segmented" role="group" aria-labelledby={`${panelId}-work`}>
              {ASPHALT_WORK.map((w) => <button key={w.id} type="button" aria-pressed={work === w.id} onClick={() => setWork(w.id)}>{t(w.label)}</button>)}
            </span>
          </span>
          {needsDepth && (
            <label className={look.toolField}>
              <span className={look.toolLabel}>{t("Depth (in)")}</span>
              <DecimalInput className="input input-sm" inputMode="decimal" value={depth} onChange={(e) => setDepth(e.target.value.replace(/[^0-9.]/g, ""))} style={{ width: 80 }} />
            </label>
          )}
        </div>
      )}

      {/* The paving priced on the calculator, above the lines it made. */}
      {priced && <WorksheetsCard quoteId={quote.id} editable={editable} level={3} flush />}
      {twice.length > 0 && (
        <div className="callout callout-warning" role="status">
          <Icon name="alert" size={16} />
          <span className="grow">{twice.length === 1
            ? t("The asphalt is priced twice: on the calculator, and by {service} from your price list. Take it off below unless that's on purpose.", { service: twice[0]! })
            : t("The asphalt is priced twice: on the calculator, and by {services} from your price list. Take them off below unless that's on purpose.", { services: serviceList(twice) })}</span>
        </div>
      )}
      {byFoot.length > 0 && byStall.length > 0 && (
        <div className="callout callout-warning" role="status">
          <Icon name="alert" size={16} />
          <span className="grow">{t("The stall rows are priced twice: their lines by the foot in {byFoot}, and each stall in {byStall}. Take one off below unless that's on purpose.", { byFoot: serviceList(byFoot), byStall: serviceList(byStall) })}</span>
        </div>
      )}

      {quote.lines.length > 0 && (
        <div id={panelId} role={tab ? "tabpanel" : undefined} aria-label={tab ? t("{option}'s lines and the ones on every option", { option: label }) : undefined}>
          <EstimateLines quote={quote} optionId={viewed} optionLabel={tab ? label : null} onRemove={editable ? (line) => remove.mutate(line) : undefined} busy={busy} />
        </div>
      )}

      {/* Only what isn't on the estimate yet: what's on it is listed once, in the table above. */}
      {chips && (
        <section className={look.adds} aria-labelledby={`${panelId}-adds`}>
          <header className={look.addsHead}>
            <h3 id={`${panelId}-adds`}>{quote.lines.length ? t("The takeoff can price these too") : t("Add from your price list")}</h3>
            <span>{work === "pave" ? t("Sealcoat, striping, crack seal, patching and the rest; the asphalt itself is priced on the calculator.") : t("Each is worked out from what the takeoff measured.")}</span>
            {addable.length > 1 && forward?.key !== "add" && (
              <button type="button" className={look.linkButton} disabled={busy} onClick={() => add.mutate(addable.map((r) => r.service))}>
                {add.isPending ? t("Adding…") : t("Add all {count}", { count: addable.length })}
              </button>
            )}
          </header>
          {tab && notYet.length > 0 && (
            <div className={styles.place}>
              <span id={`${panelId}-place`}>{t("For {option}. What you add goes", { option: label })}</span>
              <div className="segmented" role="group" aria-labelledby={`${panelId}-place`}>
                <button type="button" aria-pressed={place === "only"} onClick={() => setPlace("only")}>{t("Only on {option}", { option: label })}</button>
                <button type="button" aria-pressed={place === "every"} onClick={() => setPlace("every")}>{t("On every option")}</button>
              </div>
            </div>
          )}
          {loadingServices ? (
            <p className={look.addNote} role="status">{t("Loading your price list…")}</p>
          ) : !rows.length ? (
            <EmptyState inline title={work === "pave" ? t("No extras from your price list for this takeoff") : t("None of your services price from this takeoff")}>
              <T text="Add the standard paving services on the <paving>Paving</paving> page, or give your own a formula in <settings>Settings → Price list</settings>." paving={(inner) => <Link to="/paving">{inner}</Link>} settings={(inner) => <Link to="/settings?tab=prices">{inner}</Link>} />
            </EmptyState>
          ) : (
            <ul className={look.chips} role="list">
              {notYet.map(({ service, qty }) => {
                const byPrice = service.formula_target === "unit_price";
                const goesTo = tab ? destination(service) : null;
                // Where it goes, when that isn't where the control says.
                const where = goesTo && place === "every" ? destinationText(goesTo, label) : null;
                const what = !tab ? t("the estimate") : goesTo ? label : t("every option");
                const again = pricesRowsAgain(service);
                return (
                  <li key={service.id}>
                    <button type="button" className={look.add} disabled={busy || qty === null} onClick={() => add.mutate([service])} aria-label={t("Put {service} on {scope}", { service: service.name, scope: what })}>
                      <Icon name="plus" size={15} />
                      <span className={look.addText}>
                        <span>{service.name}</span>
                        <small>
                          {qty === null
                            ? t("Needs a value the takeoff doesn't have")
                            : byPrice
                              ? t("Works out to {amount}", { amount: formatMoney(qty) })
                              : t("{amount} {unit} · {total}", { amount: formatAmount(qty), unit: quantityUnit(service.unit, qty), total: formatMoney(qty * service.unit_price) })}
                          {where ? ` · ${where}` : ""}
                          {again ? ` · ${sameRows.length === 1 ? t("{service} prices the same stall rows", { service: sameRows[0]! }) : t("{services} price the same stall rows", { services: serviceList(sameRows) })}` : ""}
                        </small>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}

      {editable && takeoff && !priced && (
        <p className={look.calcLine}>
          <Icon name="calculator" size={16} />
          {work === "pave" ? (
            <span>{t("Price the paving on the calculator: the takeoff's {amount} sq ft of asphalt fills in, and its tons, crew days, trucking and profit come back here as one line.", { amount: formatNumber(vars?.asphalt_sqft ?? 0) })}</span>
          ) : (
            <span>{t("Paving the lot too? Price the asphalt on the calculator, and it comes back here as a line.")}</span>
          )}
          {forward?.key !== "calc" && <Link className="btn btn-sm" to={calculatorLink}><Icon name="calculator" size={14} />{t("Use the calculator")}</Link>}
        </p>
      )}
      {editable && takeoff && quote.lines.some((l) => l.formula) && (
        <div className={look.foot}>
          <Button size="sm" icon="refresh" loading={reprice.isPending} done={repriced} doneLabel={t("Updated")} disabled={busy} onClick={() => reprice.mutate()} title={t("Work the quantities out again from the takeoff")}>
            {t("Update quantities")}
          </Button>
          <span className={look.quiet}>{t("Changed the takeoff? This works each amount out from it again.")}</span>
        </div>
      )}
    </div>
  );
}
