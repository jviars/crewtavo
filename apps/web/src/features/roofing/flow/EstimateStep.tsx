/**
 * The estimate in the office (Trade-Roofing-Estimate on the design canvas), as sections of the
 * project page's main column:
 *
 * - Options: with two or three, each as a card with its own range, over one rail with the whole
 *   range and each option's estimate marked (EstimateParts). A card is a tab: looking at one shows
 *   its lines below; showing one first, editing, starting over and taking one off are under them.
 * - The option's lines (or the estimate's), headed by its name: a table with where each amount comes
 *   from, its amount, price and total, and a quiet × (EstimateTable). "Update from the roof" works
 *   the measured lines out again.
 * - Quick adds for the package, and anything from the price list (the same tiles the iPad shows).
 * - What the homeowner will see, while the range is the step (RangeSection).
 * - The materials from ABC Supply, the contract it prints with, and the notes for whoever goes out.
 *
 * A new roof estimate starts from its package, or from two or three offered as options: once the
 * roof is measured, their lines go on by themselves (once; POST /quotes/:id/options/fill, which keeps
 * the lines an estimate already has). Without any, the office picks one, or two or three, and prices
 * it. An option left with nothing of its own says so, with a way to price it from its package (or
 * to measure the roof first). "Change" starts a single estimate over from other packages, and
 * "Offer options" makes it the first of two or three.
 *
 * The option looked at is the page's (`viewing`), so the side column's numbers follow it.
 */
import { andList } from "@crewtavo/core/andList";
import { lineChanges, rangeSettings } from "@crewtavo/core/estimates";
import { translateError } from "@crewtavo/core/i18n/patterns";
import { isReportRoof } from "@crewtavo/core/roofing";
import { useIsMutating, useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Button, Spinner, useJustDone } from "@/components/ui/Button";
import { confirm } from "@/components/ui/Confirm";
import { Dialog } from "@/components/ui/Dialog";
import { FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { Skeleton } from "@/components/ui/Skeleton";
import { EmptyState, ErrorState } from "@/components/ui/States";
import { api, ApiError } from "@/lib/api";
import { useSession } from "@/lib/session";
import { toast } from "@/lib/toast";
import type { TakeoffRow } from "../../paving/data";
import { measureLinkFor } from "../../paving/ProjectFlow";
import { MainSection } from "../../paving/TradeParts";
import { addedMessage, addOptions, depositNote, fillOptions, optionsOpen, quoteLineCount, quoteOptionsKey, skippedText, viewedOption, type SkippedLine } from "../../quotes/options";
import { AddOptionsDialog } from "../../quotes/QuoteOptions";
import { QuoteSections } from "../../quotes/QuoteSections";
import {
  counts,
  EstimateList,
  EstimateListSkeleton,
  firstName,
  isEditableQuote,
  NotesThread,
  packageServices,
  useActiveServices,
  useEstimateEditor,
  usePackageQuickAdds,
  type EstimateQuote,
  type EstimateView,
} from "../estimate";
import { EstimateTable, QuickAdds } from "../estimate/EstimateTable";
import { PackagePicker } from "../PackageCards";
import { canSetUpRoofing, packagesKey, setUpRoofing, setupMessage, useRoofPackages, type RoofPackage } from "../packages";
import { RoofMaterials } from "../RoofMaterials";
import { OptionCards, optionCards, RangeLine } from "./EstimateParts";
import { autoFillKey, dayText, emptyOptions, emptyOptionsText, hasFilledLines, homeownerName, notesTitle, rangeNow, rangeState } from "./model";
import type { SendChannel, SendMode } from "./RangeCard";
import { RangeSection } from "./RangeSection";
import styles from "./flow.module.css";
import own from "./project.module.css";
import { getLocale, T, t } from "@/lib/i18n";

interface AddVars {
  /** One package, or two or three to offer as options. */
  ids: string[];
  /** Start the estimate over from them: every line and option on it now goes. */
  startOver: boolean;
}

export function EstimateStep({ quote, takeoff, packageName, salesperson, canSell, fetching, refresh, onSend, viewing, onView, withRange = false, withNotes = true, onBusy }: {
  quote: EstimateQuote;
  /** The roof's newest measurement (an estimate made before measuring has none). */
  takeoff: TakeoffRow | null;
  /** The package's name as the quote has it, until the packages load. */
  packageName: string | null;
  salesperson: string | null;
  canSell: boolean;
  /** The estimate is loading again: wait before putting the package on. */
  fetching: boolean;
  refresh: () => void;
  onSend: (mode: SendMode, startWith?: SendChannel) => void;
  /** The option looked at (the page keeps it, so its side column follows); null for the one shown first. */
  viewing: string | null;
  onView: (id: string | null) => void;
  /** The range is the step: show what the homeowner will see after the estimate. */
  withRange?: boolean;
  /** The notes for whoever goes out (left off where the page shows them already). */
  withNotes?: boolean;
  /** Edits saving, or the estimate being priced: the band's Send waits for them. */
  onBusy?: (busy: boolean) => void;
}) {
  const { company } = useSession();
  const queryClient = useQueryClient();
  const panelId = useId();
  const editable = canSell && isEditableQuote(quote);
  const options = quote.options;
  const packages = useRoofPackages({ enabled: canSell });
  const pkg = packages.data?.find((p) => p.id === quote.roof_package_id) ?? null;
  const pkgName = pkg?.name ?? (quote.roof_package_id ? packageName : null);
  const settings = rangeSettings(company.settings);

  // The option looked at, with its tier word and its package's own services.
  const viewed = viewedOption(options, viewing, quote.option_id);
  const cards = useMemo(() => optionCards(quote, settings), [quote, settings]);
  const card = cards.find((c) => c.option.id === viewed) ?? null;
  const viewedPkg = card?.option.package_id ? (packages.data?.find((p) => p.id === card.option.package_id) ?? null) : null;
  // In the office a pick from the price list goes on the option looked at, unless they say every option.
  const view = useMemo<EstimateView | null>(() => (card ? { optionId: card.option.id, label: card.tier ?? card.option.name, own: packageServices(viewedPkg), picks: "only" } : null), [card, viewedPkg]);
  // "Package" against "Added" in the table: the option's package, else the estimate's.
  const ownServices = useMemo(() => packageServices(card ? viewedPkg : pkg), [card, viewedPkg, pkg]);

  const editor = useEstimateEditor({ quote, measurementId: takeoff?.id ?? null, optionId: viewed, own: view?.own });
  const services = useActiveServices();
  const quickAdds = usePackageQuickAdds(card ? card.option.package_id : quote.roof_package_id);
  const changes = useMemo(() => (quote.range_lines ? lineChanges(quote.range_lines, quote.lines, viewed) : null), [quote.range_lines, quote.lines, viewed]);
  const state = rangeState(quote);
  const signed = state === "signed";
  const [changing, setChanging] = useState(false);
  const [offering, setOffering] = useState(false);
  const [skipped, setSkipped] = useState<SkippedLine[]>([]);

  const changed = () => {
    void queryClient.invalidateQueries({ queryKey: quoteOptionsKey(quote.id) });
    refresh();
  };
  // Once the roof is measured: the options (or the one package) picked before get their lines. It
  // often starts as this screen first draws (the effect below), and React's StrictMode subscribing
  // the screen again then leaves useMutation's own copy at pending after it's done, so whether it's
  // running comes from the mutation cache, and how it went from its callbacks.
  const fillKey = useMemo(() => ["fill-options", quote.id], [quote.id]);
  const [fillOutcome, setFillOutcome] = useState<{ done: boolean; error: Error | null }>({ done: false, error: null });
  const fill = useMutation({
    mutationKey: fillKey,
    meta: { inline: true },
    mutationFn: () => fillOptions(quote.id),
    onMutate: () => setFillOutcome({ done: false, error: null }),
    onError: (error) => setFillOutcome({ done: false, error }),
    onSuccess: (result) => {
      setFillOutcome({ done: true, error: null });
      setSkipped(result.skipped);
      // A cheaper option, now priced, can lower the deposit: say so.
      const deposit = depositNote(result);
      if (deposit) toast.success(t("Deposit lowered"), { description: deposit });
      changed();
    },
  });
  // Pricing it from packages: one on its own, or two or three as options; or starting it over.
  const add = useMutation({
    meta: { inline: true },
    mutationFn: async ({ ids, startOver }: AddVars) => {
      const result = await addOptions(quote.id, ids, startOver ? "replace" : "add");
      return { result, lines: await quoteLineCount(quote.id).catch(() => null) };
    },
    onSuccess: ({ result, lines }, { ids, startOver }) => {
      setSkipped(result.skipped);
      const name = packages.data?.find((p) => p.id === ids[0])?.name ?? t("The package");
      const message = addedMessage(result, { name, startOver, lines, roofing: true });
      // What was left off stays in a note on the estimate; the toast only says when the lines wait for the roof.
      toast.success(message.title, { description: lines === 0 ? (message.description ?? undefined) : undefined });
      setChanging(false);
      onView(null);
      changed();
    },
  });

  // The packages' lines go on by themselves once: for options none of which has lines yet, or an
  // estimate that's had none, on this screen (what's taken off by hand stays off).
  const filled = hasFilledLines(quote);
  const hadLines = useRef(filled);
  useEffect(() => {
    if (filled) hadLines.current = true;
  }, [filled]);
  const filling = useIsMutating({ mutationKey: fillKey }) > 0;
  const fillError = fillOutcome.error;
  const due = autoFillKey(quote, takeoff, { editable, busy: false, hadLines: hadLines.current });
  const autoKey = editor.busy || filling || add.isPending || fetching ? null : due;
  const tried = useRef<string | null>(null);
  useEffect(() => {
    if (!autoKey || tried.current === autoKey) return;
    tried.current = autoKey;
    fill.mutate();
    // fill.mutate is stable; the key says when to try.
  }, [autoKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // The band's Send waits while anything here is still saving.
  const busy = editor.busy || add.isPending || filling;
  useEffect(() => {
    onBusy?.(busy);
  }, [busy, onBusy]);

  // The lines change in place, and the button says Updated: unless a line couldn't be worked out,
  // which is said instead. Lines the package left off for want of roof edges go on once they're marked.
  const remeasure = useMutation({
    mutationFn: async () => {
      const result = await api.post<{ lines: Array<{ name: string; error?: string }>; added: string[] }>(`/roofing/${quote.id}/update-from-roof`);
      const failed = result.lines.filter((l) => l.error);
      if (failed.length) {
        refresh();
        const problems = failed.map((l) => t("{name}: {problem}", { name: l.name, problem: translateError(getLocale(), l.error ?? "") })).join(". ");
        throw new ApiError(t("{problems}. The other lines are up to date.", { problems }), 409);
      }
      return result;
    },
    onSuccess: (result) => {
      if (result.added.length) {
        const names = t.locale === "en" ? result.added.join(", ") : andList(result.added, t);
        toast.success(
          result.added.length === 1 ? t("{name} added", { name: result.added[0] }) : t("{count} lines added", { count: result.added.length }),
          {
            description: result.added.length === 1
              ? t("{names}: on the estimate now that the roof has it marked.", { names })
              : t("{names}: on the estimate now that the roof has them marked.", { names }),
          },
        );
      }
      refresh();
    },
  });
  const remeasured = useJustDone(remeasure);

  const choose = async (ids: string[]) => {
    const startOver = quote.lines.length > 0 || options.length > 0;
    if (startOver) {
      const one = ids.length === 1 ? packages.data?.find((p) => p.id === ids[0]) : null;
      const ok = await confirm({
        title: one ? t("Replace the lines on this estimate with the {name} package?", { name: one.name }) : t("Start this estimate over with {count} options?", { count: ids.length }),
        body: t("Anything added or changed on this estimate goes. Notes and photos stay."),
        confirmLabel: one ? t("Replace the lines") : t("Start over"),
      });
      if (!ok) return;
    }
    add.mutate({ ids, startOver });
  };

  const rep = firstName(salesperson) || null;
  // About to fill it in (waiting for the estimate to load, or edits to save), filling it in, or
  // loading the lines it put on: show that, not the picker.
  const pricing = (due !== null && !filling && !fillOutcome.done && !fillError && tried.current !== due) || filling || (fillOutcome.done && !quote.lines.length && fetching);
  const pricingText = options.length ? t("Pricing each option from its package…") : pkgName ? t("Pricing the roof from the {name} package…", { name: pkgName }) : t("Pricing the roof…");
  const notes = withNotes && !signed && (
    <div id="notes" className={own.notesWrap}>
      <NotesThread
        quoteId={quote.id}
        composer="office"
        title={notesTitle(salesperson)}
        placeholder={rep ? t("Anything {rep} should know: the gate code, the dog, what {who} mentioned…", { rep, who: homeownerName(quote.client?.display_name) }) : t("Anything they should know: the gate code, the dog, what {who} mentioned…", { who: homeownerName(quote.client?.display_name) })}
        bare
      />
    </div>
  );

  if (!quote.lines.length && pricing) {
    return (
      <>
        <MainSection title={pkgName ?? t("The estimate")} sub={t("every amount comes from the roof as measured")}>
          <div className={styles.pricing} role="status" aria-live="polite">
            <p className={styles.pricingStatus}><Spinner size={16} /> {pricingText}</p>
            <EstimateListSkeleton rows={6} />
          </div>
        </MainSection>
        {notes}
      </>
    );
  }
  if (!quote.lines.length && editable && !options.length) {
    return (
      <>
        <MainSection title={t("What kind of roof?")} sub={t("one package, or two or three side by side as options")}>
          <PickPackage
            quote={quote}
            packages={packages}
            error={add.error ?? fillError}
            pending={add.isPending}
            onPrice={(ids) => add.mutate({ ids, startOver: false })}
            byHand={<EstimateList quote={quote} editable editor={editor} quickAdds={quickAdds.data ?? []} services={services.data} takeoff={takeoff} />}
          />
        </MainSection>
        {notes}
      </>
    );
  }

  const note = skippedText(skipped);
  const measured = quote.lines.some((l) => l.formula);
  // Options with nothing of their own: priced once the roof is measured, or from their packages now
  // (after a fill that failed, its error has the way to try again).
  const empty = editable && !pricing && !fillError ? emptyOptions(options, quote.lines) : [];
  const emptyNote = emptyOptionsText(
    empty.map((o) => cards.find((c) => c.option.id === o.id)?.tier ?? o.name),
    options.length,
    { measured: Boolean(takeoff), fromPackages: empty.some((o) => o.package_id !== null) },
  );
  const lead = signed
    ? quote.approved_at
      ? t("Signed {date}, so the lines are locked. Anything more goes on a change order.", { date: dayText(quote.approved_at, company.timezone) })
      : t("Signed, so the lines are locked. Anything more goes on a change order.")
    : state === "closed"
      ? quote.status === "lost"
        ? t("This estimate was marked lost. Pick it up again from the quote to change it.")
        : t("This estimate was marked archived. Pick it up again from the quote to change it.")
      : null;
  // What sets this option apart from the others: the lines that are its own.
  const ownNames = card ? [...new Set(quote.lines.filter((l) => l.option_id === card.option.id).map((l) => l.name.replace(/ \(\d+ layers\)$/, "")))] : [];
  const others = options.length - 1;
  const measuredWords = isReportRoof(takeoff) ? t("every amount comes from the roof as the report measured it") : t("every amount comes from the roof as measured");
  // English keeps the old lowercase sentence fragment; Spanish leaves the service names as typed.
  const ownList = t.locale === "en" ? ownNames.join(" and ").toLowerCase() : andList(ownNames, t);
  const ownWords = ownNames.length > 2 ? t("its {count} own lines", { count: ownNames.length }) : ownList;
  const sharedWords =
    card && others > 0 && ownNames.length
      ? others === 1
        ? t("the other option shares all but {own}", { own: ownWords })
        : t("the other {count} share all but {own}", { count: others, own: ownWords })
      : null;
  const tableSub = [measuredWords, sharedWords].filter(Boolean).join("; ");
  const now = rangeNow(quote, settings);
  const marks = cards.flatMap((c) => (c.total !== null ? [{ id: c.option.id, label: c.tier ?? c.option.name, value: c.total }] : []));
  const lineCount = quote.lines.filter((l) => counts(l, viewed)).length;

  return (
    <>
      {options.length > 0 && (
        <MainSection title={t("Options")} sub={t("one package or up to three; each has its own range")} action={<Link to="/roofing/packages">{t("Packages")}</Link>}>
          <OptionCards quote={quote} cards={cards} viewed={viewed} onView={onView} canSell={canSell} onChanged={changed} panelId={panelId} />
          {marks.length > 0 && now.high > now.low && <RangeLine low={now.low} high={now.high} marks={marks} />}
        </MainSection>
      )}

      <MainSection
        id="estimate-lines"
        title={card ? card.option.name : (pkgName ?? t("The estimate"))}
        sub={tableSub}
        action={
          editable && (
            <span className={own.headActs}>
              {!options.length && (
                <button type="button" className={styles.linkBtn} disabled={editor.busy || add.isPending} onClick={() => setChanging(true)}>
                  {pkgName ? t("Change the package") : t("Pick a package")}
                </button>
              )}
              {!options.length && optionsOpen(quote.status) && lineCount > 0 && (
                <button type="button" className={styles.linkBtn} onClick={() => setOffering(true)}>{t("Offer options")}</button>
              )}
            </span>
          )
        }
      >
        {lead && <p className={styles.lead}>{lead}</p>}
        {pricing && <p className={styles.pricingStatus} role="status"><Spinner size={16} /> {pricingText}</p>}
        {note && <p className={styles.note} role="status">{note}</p>}
        {emptyNote && (
          <div className={styles.emptyOptions}>
            <span className={styles.note}>{emptyNote.text}</span>
            {emptyNote.action && !takeoff && <Link className="btn btn-sm" to={measureLinkFor({ id: "roofing" }, quote, null)}><Icon name="ruler" size={14} />{emptyNote.action}</Link>}
            {emptyNote.action && takeoff && (
              <Button size="sm" icon="package" loading={filling} disabled={editor.busy || add.isPending} onClick={() => fill.mutate()}>{emptyNote.action}</Button>
            )}
          </div>
        )}
        {(add.error || fillError) && !changing && (
          <div className="stack-sm">
            <FormError error={add.error ?? fillError} />
            {fillError && takeoff && (
              <Button size="sm" icon="refresh" style={{ justifySelf: "start" }} loading={filling} onClick={() => fill.mutate()}>{t("Try again")}</Button>
            )}
          </div>
        )}
        <div id={panelId} role={view ? "tabpanel" : undefined} aria-label={view ? t("{label}'s lines and the ones on every option", { label: view.label }) : undefined}>
          <EstimateTable quote={quote} changes={changes} editable={editable} editor={editable ? editor : null} takeoff={takeoff} view={view} own={ownServices} />
        </div>
        {editable && measured && takeoff && (
          <div className={styles.tools}>
            <Button size="sm" variant="ghost" icon="refresh" loading={remeasure.isPending} done={remeasured} doneLabel={t("Updated")} disabled={editor.busy} onClick={() => remeasure.mutate()}>
              {t("Update from the roof")}
            </Button>
            <span className={styles.note}>{options.length ? t("Measured the roof again? This works the measured lines out from it, on every option.") : t("Measured the roof again? This works the measured lines out from it.")}</span>
          </div>
        )}
        {remeasure.error && <FormError error={remeasure.error} />}
      </MainSection>

      {editable && (
        <MainSection title={view || pkgName ? t("Quick adds for this package") : t("Add to the estimate")} sub={t("the same tiles the iPad shows on the visit")}>
          <QuickAdds quote={quote} editor={editor} quickAdds={quickAdds.data ?? []} services={services.data} takeoff={takeoff} view={view} />
        </MainSection>
      )}

      {withRange && <RangeSection quote={quote} cards={cards} salesperson={salesperson} canSell={canSell} busy={busy} refresh={refresh} onSend={onSend} />}

      {quote.lines.length > 0 && (
        <MainSection title={t("Materials and contract")} sub={t("what ABC Supply sends, and the terms it prints with")}>
          {/* Folded away until it's wanted; it still prices the materials again as the lines change. */}
          <details className={styles.materials}>
            <summary>
              <Icon name="truck" size={16} />
              {view ? t("Materials for this roof, {label}", { label: view.label }) : t("Materials for this roof")}
              <small>{t("ABC Supply")}</small>
              <Icon name="chevronDown" size={16} />
            </summary>
            <div className={styles.materialsBody}>
              <RoofMaterials quote={quote} editable={editable} live={editable && state !== "exact"} onChanged={refresh} optionId={viewed} />
            </div>
          </details>
          <QuoteSections quote={quote} optionSectionIds={card ? card.option.section_ids : null} approval={quote.approval} onChanged={refresh} level={3} />
        </MainSection>
      )}

      {notes}

      {changing && (
        <ChangePackage
          packages={packages}
          current={quote.roof_package_id}
          hasLines={quote.lines.length > 0}
          pending={add.isPending}
          error={add.error}
          onClose={() => {
            setChanging(false);
            add.reset();
          }}
          onChoose={choose}
        />
      )}
      {offering && (
        <AddOptionsDialog
          quote={quote}
          options={quote.options}
          lines={quote.lines}
          startOver={false}
          mode="office"
          onClose={() => setOffering(false)}
          onDone={() => {
            setOffering(false);
            onView(null);
            changed();
          }}
        />
      )}
    </>
  );
}

/** Setting a business up with the standard packages (and the roofing services they're made of). */
function useSetUp() {
  const { company } = useSession();
  const queryClient = useQueryClient();
  return useMutation({
    meta: { success: setupMessage },
    mutationFn: setUpRoofing,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: packagesKey(company.id) });
      queryClient.invalidateQueries({ queryKey: ["services", company.id] });
    },
  });
}

type PackagesQuery = ReturnType<typeof useRoofPackages>;

/** The picks a package picker starts with: the estimate's package, else the default one, else the first. */
function firstPick(list: readonly RoofPackage[], current: string | null): string[] {
  const id = list.find((p) => p.id === current)?.id ?? list.find((p) => p.is_default)?.id ?? list[0]?.id;
  return id ? [id] : [];
}

/** The button that prices it: from one package, or with two or three as options. */
const priceLabel = (picked: readonly RoofPackage[], one: (name: string) => string) => (picked.length > 1 ? t.plural(picked.length, { one: "Offer {count} option", other: "Offer {count} options" }, { count: picked.length }) : picked[0] ? one(picked[0].name) : t("Pick a package"));

/** A new estimate with no package: pick the kind of roof (or two or three to offer) and price it, or add lines by hand. */
function PickPackage({ quote, packages, error, pending, onPrice, byHand }: {
  quote: EstimateQuote;
  packages: PackagesQuery;
  error: unknown;
  pending: boolean;
  onPrice: (ids: string[]) => void;
  byHand: ReactNode;
}) {
  const session = useSession();
  const setup = useSetUp();
  const list = packages.data ?? [];
  const [picked, setPicked] = useState<string[] | null>(null);
  const chosen = (picked ?? firstPick(list, quote.roof_package_id)).flatMap((id) => list.filter((p) => p.id === id));
  const [manual, setManual] = useState(false);

  if (packages.isPending) {
    return (
      <div className={styles.pick} aria-hidden="true">
        <Skeleton width={260} height={14} />
        <div className="row" style={{ gap: 12 }}>
          <Skeleton height={150} radius={12} style={{ flex: 1 }} />
          <Skeleton height={150} radius={12} style={{ flex: 1 }} />
          <Skeleton height={150} radius={12} style={{ flex: 1 }} />
        </div>
      </div>
    );
  }
  if (packages.error) return <ErrorState compact error={packages.error} onRetry={() => packages.refetch()} />;
  if (!list.length) {
    return (
      <div className={styles.pick}>
        {canSetUpRoofing(session) ? (
          <div className="callout callout-info">
            <Icon name="package" size={16} />
            <div className="grow">
              <div>{t("No roof packages yet")}</div>
              {t("Packages price a roof in one tap: Architectural shingle, Designer shingle and Standing-seam metal, from your price list.")}
            </div>
            <Button size="sm" variant="primary" icon="package" loading={setup.isPending} onClick={() => setup.mutate()}>
              {t("Set up the standard packages")}
            </Button>
          </div>
        ) : (
          <p className={styles.note}>{t("No roof packages yet, so add this roof's lines from your price list. The office can set packages up in Roofing → Packages.")}</p>
        )}
        {byHand}
      </div>
    );
  }
  return (
    <div className={styles.pick}>
      <div>
        <h3 className={styles.subhead}>{t("What kind of roof?")}</h3>
        <p className={styles.lead}>{t("Pick one, or offer two or three side by side. Their lines go on from the measurements, and you can change any of them after.")}</p>
      </div>
      <PackagePicker packages={list} value={chosen.map((p) => p.id)} onChange={setPicked} flagExamples />
      <FormError error={error} />
      <div className={styles.pickActions}>
        <Button variant="primary" icon="dollar" loading={pending} disabled={!chosen.length} onClick={() => onPrice(chosen.map((p) => p.id))}>
          {priceLabel(chosen, (name) => t("Price it as {name}", { name }))}
        </Button>
        <Link to="/roofing/packages" className={styles.linkBtn}>{t("Edit packages")}</Link>
        {!manual && (
          <button type="button" className={styles.linkBtn} onClick={() => setManual(true)}>
            {t("Add lines by hand")}
          </button>
        )}
      </div>
      {manual && byHand}
    </div>
  );
}

/** Starting a single estimate over from another package, or from two or three offered as options. */
function ChangePackage({ packages, current, hasLines, pending, error, onClose, onChoose }: {
  packages: PackagesQuery;
  current: string | null;
  hasLines: boolean;
  pending: boolean;
  error: unknown;
  onClose: () => void;
  onChoose: (ids: string[]) => void;
}) {
  const list = packages.data ?? [];
  const [picked, setPicked] = useState<string[] | null>(null);
  const chosen = (picked ?? firstPick(list, current)).flatMap((id) => list.filter((p) => p.id === id));
  return (
    <Dialog open onClose={onClose} title={t("Change the package")} description={t("Pick the kind of roof, or two or three to offer as options. The estimate starts over from them, measured from this roof.")} size="lg">
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); if (chosen.length) onChoose(chosen.map((p) => p.id)); }}>
        {packages.isPending ? (
          <Skeleton height={150} radius={12} />
        ) : packages.error ? (
          <ErrorState compact error={packages.error} onRetry={() => packages.refetch()} />
        ) : list.length ? (
          <PackagePicker packages={list} value={chosen.map((p) => p.id)} onChange={setPicked} flagExamples />
        ) : (
          <EmptyState inline title={t("No roof packages yet")}><T text="Set them up in <link>Roofing → Packages</link>." link={(inner) => <Link to="/roofing/packages">{inner}</Link>} /></EmptyState>
        )}
        {hasLines && <p className={styles.note}>{t("The lines on the estimate now are replaced. Notes and photos stay.")}</p>}
        <FormError error={error} />
        <div className="form-actions">
          <Link to="/roofing/packages" className={styles.linkBtn} style={{ marginRight: "auto" }}>{t("Edit packages")}</Link>
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" variant="primary" icon="package" loading={pending} disabled={!chosen.length}>
            {priceLabel(chosen, () => t("Use this package"))}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
