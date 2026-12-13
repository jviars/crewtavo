/**
 * "What Dana will see" (Trade-Roofing-Estimate on the design canvas): the homeowner's range page in
 * short on paper, and beside it what the office needs to know about it: there's no exact price yet
 * (the low end is the estimate rounded down, the top leaves the room on top), how it goes out (to the
 * client's email and phone), and what happens when they say yes. Then who goes out on the visit, a
 * yes they gave on the phone, and sending the exact price instead. Once it's out: when it went, the
 * estimate changing since, copying their link.
 *
 * The send itself is the band's green button (RoofingProjectPage), not here.
 */
import { rangeSettings } from "@crewtavo/core/estimates";
import { useMutation } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { api } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import { formatMoney } from "@/lib/format";
import { useSession } from "@/lib/session";
import { MainSection } from "../../paving/TradeParts";
import { firstName, type EstimateQuote } from "../estimate";
import { HomeownerPaper, type OptionCard } from "./EstimateParts";
import { capital, dayText, hasRange, homeownerName, isPriced, rangeNow, rangeOutdated, rangeState, rangeWordsFor } from "./model";
import { SaidYesButton, SalespersonSelect, type SendChannel, type SendMode } from "./RangeCard";
import styles from "./project.module.css";

/** How the range goes out, in the words beside it: to their email and phone, or how to get it to them. */
export function sentBy(client: { email: string | null; phone: string | null } | null): { title: string; text: string } {
  const email = client?.email?.trim() || null;
  const phone = client?.phone?.trim() || null;
  if (email && phone) return { title: "Sent by email and text", text: `to ${email} and ${phone}` };
  if (email) return { title: "Sent by email", text: `to ${email}` };
  if (phone) return { title: "Sent by text", text: `to ${phone}` };
  return { title: "No email or phone yet", text: "add one to the client, or copy the link and send it yourself" };
}

export function RangeSection({ quote, cards, salesperson, canSell, busy, refresh, onSend }: {
  quote: EstimateQuote;
  cards: OptionCard[];
  salesperson: string | null;
  canSell: boolean;
  /** Edits still saving: the range would go out at the old total. */
  busy: boolean;
  refresh: () => void;
  onSend: (mode: SendMode, startWith?: SendChannel) => void;
}) {
  const { company } = useSession();
  const settings = rangeSettings(company.settings);
  const state = rangeState(quote);
  const who = homeownerName(quote.client?.display_name);
  const Who = capital(who);
  const first = firstName(quote.client?.display_name) || null;
  const rep = firstName(salesperson);
  const priced = isPriced(quote);
  const now = rangeNow(quote, settings);
  const sentRange = hasRange(quote) ? { low: quote.range_low, high: quote.range_high } : null;
  const shown = state === "waiting" && sentRange ? sentRange : now;
  const outdated = state === "waiting" && rangeOutdated(quote, settings);
  const how = sentBy(quote.client);
  const tz = company.timezone;
  // The same range, a fresh link to paste anywhere (making one doesn't change what they see).
  const copyLink = useMutation({
    mutationFn: () => api.post<{ link: string }>(`/roofing/${quote.id}/send-range`, { channel: "link", keep_range: true }),
    onSuccess: (r) => {
      void copyText(r.link, `Link copied. Paste it into a message to ${who}.`);
      refresh();
    },
  });
  const settingsWords = `Range settings: ${settings.pct}% on top, to the nearest ${formatMoney(settings.round)}`;

  return (
    <MainSection
      id="range-section"
      title={`What ${first ?? "the homeowner"} ${state === "waiting" ? "sees" : "will see"}`}
      action={<Link to="/roofing/packages">{settingsWords}</Link>}
    >
      {!priced ? (
        <p className={styles.quiet}>Put the roof on the estimate to see its range.</p>
      ) : (
        <div className={styles.seeGrid}>
          <HomeownerPaper quote={quote} range={shown} cards={cards} first={first} />
          <div className={styles.seeSide}>
            <dl className={styles.facts}>
              {state === "waiting" && sentRange ? (
                <>
                  <dt>{quote.range_sent_at ? `Sent ${dayText(quote.range_sent_at, tz)}` : "Sent"}</dt>
                  <dd>{rangeWordsFor(sentRange, quote)}; waiting for {Who}'s answer</dd>
                </>
              ) : (
                <>
                  <dt>No exact price yet</dt>
                  <dd>the low end is the estimate rounded down; the top leaves {settings.pct}% for what the roof shows up close</dd>
                </>
              )}
              <dt>{how.title}</dt>
              <dd>{how.text}</dd>
              <dt>When {Who} says yes</dt>
              <dd>the project moves to Wants a visit, and you book {rep ? `${rep}'s visit` : "the visit"} on the schedule</dd>
            </dl>
            {outdated && (
              <div className="callout callout-warning" role="note">
                <Icon name="alert" size={16} />
                <div className="grow">
                  <div>The estimate changed since it went out.</div>
                  Send it again and {who} sees {rangeWordsFor(now, quote)}.
                </div>
              </div>
            )}
            <SalespersonSelect quoteId={quote.id} value={quote.salesperson_id} disabled={!canSell} />
            {canSell && (
              <div className={styles.seeLinks}>
                {state === "waiting" && (
                  <>
                    <Button size="sm" icon="send" disabled={busy} onClick={() => onSend("range")}>{outdated ? "Send the new range" : "Send it again"}</Button>
                    {/* A new link would carry the new range: that goes through the dialog, where it's shown. */}
                    <Button size="sm" icon="copy" loading={copyLink.isPending} onClick={() => (outdated ? onSend("range", "link") : copyLink.mutate())}>Copy link</Button>
                  </>
                )}
                <SaidYesButton quote={quote} disabled={busy} quiet />
                <button type="button" className={styles.linkBtn} disabled={!priced || busy} onClick={() => onSend("exact")}>
                  <Icon name="arrowRight" size={14} />
                  Send the exact price instead
                </button>
              </div>
            )}
            {busy && <p className={styles.quiet}>Saving your changes first…</p>}
          </div>
        </div>
      )}
    </MainSection>
  );
}
