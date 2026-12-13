/**
 * The site visit, while it's the step (Trade-Roofing-Visit on the design canvas):
 *
 * - What the homeowner said yes to: the options as cards with their ranges, the one the visit opens
 *   at marked (quotes.option_id: their lean when they said yes, else the one shown first), or the
 *   estimate's one range. When they said yes. Once the exact price is out, what they have instead.
 * - On the roof: what to look at, from the package's quick adds (the same tiles the iPad shows), with
 *   what each adds if it's needed and whether it's on the estimate already.
 * - The notes for whoever goes out.
 *
 * The visit's own way on (open it, book it, move it) is the band's (RoofingProjectPage).
 */
import { rangeSettings } from "@crewtavo/core/estimates";
import { useMemo, useState } from "react";
import { formatMoney, formatTime } from "@/lib/format";
import { useSession } from "@/lib/session";
import { takeoffVariables, type TakeoffRow } from "../../paving/data";
import { MainSection } from "../../paving/TradeParts";
import { counts, firstName, NotesThread, quickAddPrice, usePackageQuickAdds, type EstimateQuote } from "../estimate";
import { ChosenCards, optionCards, type OptionCard } from "./EstimateParts";
import { capital, dayText, hasRange, homeownerName, notesTitle, rangeState } from "./model";
import type { SendChannel, SendMode } from "./RangeCard";
import flow from "./flow.module.css";
import styles from "./project.module.css";

export function VisitMain({ quote, takeoff, packageName, salesperson, canSell, onSend }: {
  quote: EstimateQuote;
  takeoff: TakeoffRow | null;
  packageName: string | null;
  salesperson: string | null;
  canSell: boolean;
  onSend: (mode: SendMode, startWith?: SendChannel) => void;
}) {
  const { company } = useSession();
  const tz = company.timezone;
  const settings = rangeSettings(company.settings);
  const state = rangeState(quote);
  const first = firstName(quote.client?.display_name) || null;
  const who = homeownerName(quote.client?.display_name);
  const cards = useMemo(() => optionCards(quote, settings), [quote, settings]);
  // Without options, the estimate is the one card: its package and the range they said yes to.
  const single: OptionCard[] = !cards.length && hasRange(quote)
    ? [{ option: { id: "estimate", quote_id: quote.id, package_id: quote.roof_package_id, name: packageName ?? "The estimate", tier: null, picture: null, picture_width: null, picture_height: null, style: "other", highlights: [], warranty: "", section_ids: [], sort: 0 }, tier: null, range: { low: quote.range_low, high: quote.range_high }, total: Number(quote.total), keeps: null, shown: true }]
    : [];
  const shown = cards.length ? cards : single;
  const yesAt = quote.range_accepted_at;
  const exact = state === "exact";
  const title = exact ? `What ${first ?? "the homeowner"} has` : `What ${first ?? "the homeowner"} said yes to`;
  const sub = exact
    ? quote.priced_on_site_at
      ? `priced on site ${dayText(quote.priced_on_site_at, tz)}: ${formatMoney(quote.total)}`
      : `the exact price, sent ${quote.exact_sent_at ? dayText(quote.exact_sent_at, tz) : ""} to sign online`
    : yesAt
      ? `${dayText(yesAt, tz)} at ${formatTime(yesAt, tz)}`
      : null;

  return (
    <>
      {shown.length > 0 && (
        <MainSection
          title={title}
          sub={sub}
          action={canSell && !exact && <button type="button" className={flow.linkBtn} onClick={() => onSend("exact")}>Send it to sign online</button>}
        >
          <ChosenCards cards={shown} pill={cards.length > 1 ? "The visit opens here" : ""} />
        </MainSection>
      )}
      <OnTheRoof quote={quote} takeoff={takeoff} />
      <div id="notes" className={styles.notesWrap}>
        <NotesThread
          quoteId={quote.id}
          composer="office"
          title={notesTitle(salesperson)}
          placeholder={`Anything ${firstName(salesperson) || "they"} should know: the gate code, the dog, what ${who} mentioned…`}
          bare
        />
      </div>
    </>
  );
}

/**
 * What to look at on the roof: the package's quick adds, each with what it adds if it's needed
 * (worked out from this roof where it's measured), and the ones already on the estimate. The iPad
 * has the same list as tiles. Left out when the package has none.
 */
const FIRST_CHECKS = 6;

function OnTheRoof({ quote, takeoff }: { quote: EstimateQuote; takeoff: TakeoffRow | null }) {
  const option = quote.options.find((o) => o.id === quote.option_id) ?? null;
  const quickAdds = usePackageQuickAdds(option ? option.package_id : quote.roof_package_id);
  const vars = useMemo(() => (takeoff ? takeoffVariables(takeoff, null) : null), [takeoff]);
  const onIt = useMemo(() => new Set(quote.lines.filter((l) => counts(l, quote.option_id)).flatMap((l) => (l.service_id ? [l.service_id] : []))), [quote.lines, quote.option_id]);
  const [all, setAll] = useState(false);
  const list = quickAdds.data ?? [];
  if (!list.length) return null;
  // The package's first few, in its own order, then the rest a tap away.
  const shown = all ? list : list.slice(0, FIRST_CHECKS);
  return (
    <MainSection title="On the roof" sub="what to look at, and what each adds if it's needed; it's the same list on the iPad">
      <table className={styles.checks}>
        <thead>
          <tr>
            <th scope="col">Check</th>
            <th scope="col">If it's needed</th>
            <th scope="col"><span className="sr-only">On the estimate</span></th>
          </tr>
        </thead>
        <tbody>
          {shown.map((s) => (
            <tr key={s.id}>
              <th scope="row">{s.name}</th>
              <td>{capital(quickAddPrice(s, vars))}</td>
              <td className={styles.checkOn}>{onIt.has(s.id) && <span className={styles.inPill}>On the estimate</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {list.length > FIRST_CHECKS && (
        <button type="button" className={flow.linkBtn} aria-expanded={all} onClick={() => setAll((v) => !v)}>
          {all ? "Show fewer" : `Show the other ${list.length - FIRST_CHECKS}`}
        </button>
      )}
    </MainSection>
  );
}
