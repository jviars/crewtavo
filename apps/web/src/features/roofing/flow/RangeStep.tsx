/**
 * The range step: whether the homeowner has their price range yet, and what's next. Not sent: send
 * it, or mark the yes they gave when the office told them on the phone. Out: when, for how much, send it again or copy their link, or
 * mark a yes they gave on the phone or in person. A yes: book the visit (the site visit step under it starts it on the iPad). After that, what happened, in a line.
 */
import { rangeSettings } from "@crewtavo/core/estimates";
import { useMutation } from "@tanstack/react-query";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { api } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import { useSession } from "@/lib/session";
import { firstName, type EstimateQuote } from "../estimate";
import { ACROSS_OPTIONS, capital, dayText, hasRange, homeownerName, rangeAcrossOptions, rangeNow, rangeOutdated, rangeSentText, rangeState, rangeWords, rangeWordsFor } from "./model";
import { useSiteVisitWhen } from "./data";
import { SaidYesButton, type SendChannel, type SendMode } from "./RangeCard";
import styles from "./flow.module.css";
import { T, t } from "@/lib/i18n";

export function RangeStep({ quote, salesperson, canSell, refresh, onSend }: {
  quote: EstimateQuote;
  salesperson: string | null;
  canSell: boolean;
  refresh: () => void;
  onSend: (mode: SendMode, startWith?: SendChannel) => void;
}) {
  const { company } = useSession();
  const tz = company.timezone;
  const settings = rangeSettings(company.settings);
  const who = homeownerName(quote.client?.display_name);
  const Who = capital(who);
  const rep = firstName(salesperson);
  const visitWhen = useSiteVisitWhen(quote.id);
  const state = rangeState(quote);
  // The same range, a fresh link to paste anywhere (making one doesn't change what they see).
  const copyLink = useMutation({
    mutationFn: () => api.post<{ link: string }>(`/roofing/${quote.id}/send-range`, { channel: "link", keep_range: true }),
    onSuccess: (r) => {
      void copyText(r.link, t("Link copied. Paste it into a message to {who}.", { who }));
      refresh();
    },
  });

  if (!quote.lines.length) return <p className={styles.note}>{t("Price the estimate first; the range comes from it.")}</p>;
  // With options, the range runs from the lowest option to the highest, and says so.
  const across = rangeAcrossOptions(quote);
  const sent = rangeSentText(quote, tz);
  const yes = quote.range_accepted_at ? t("{who} said yes {date}.", { who: Who, date: dayText(quote.range_accepted_at, tz) }) : null;

  if (state === "unsent") {
    return (
      <div className={styles.stepBody}>
        <p className={styles.stepLead}>{t("Send {who} a price range before anyone goes out, so nobody drives out to a roof that's out of their budget. When they say yes, you book the visit.", { who })}</p>
        {canSell && (
          <div className={styles.actions}>
            <Button icon="send" onClick={() => onSend("range")}>{t("Send the range")}</Button>
            <SaidYesButton quote={quote} />
          </div>
        )}
      </div>
    );
  }

  if (state === "waiting" && hasRange(quote)) {
    const outdated = rangeOutdated(quote, settings);
    return (
      <div className={styles.stepBody}>
        <p className={styles.stepLead}>
          {quote.range_sent_at ? (
            across ? (
              <T text="Sent to {who} on {date}: <strong>{range}</strong>, {across}. Waiting for their answer." who={Who} date={dayText(quote.range_sent_at, tz)} range={rangeWords({ low: quote.range_low, high: quote.range_high })} across={t(ACROSS_OPTIONS)} strong={(inner) => <strong>{inner}</strong>} />
            ) : (
              <T text="Sent to {who} on {date}: <strong>{range}</strong>. Waiting for their answer." who={Who} date={dayText(quote.range_sent_at, tz)} range={rangeWords({ low: quote.range_low, high: quote.range_high })} strong={(inner) => <strong>{inner}</strong>} />
            )
          ) : across ? (
            <T text="Sent to {who}: <strong>{range}</strong>, {across}. Waiting for their answer." who={Who} range={rangeWords({ low: quote.range_low, high: quote.range_high })} across={t(ACROSS_OPTIONS)} strong={(inner) => <strong>{inner}</strong>} />
          ) : (
            <T text="Sent to {who}: <strong>{range}</strong>. Waiting for their answer." who={Who} range={rangeWords({ low: quote.range_low, high: quote.range_high })} strong={(inner) => <strong>{inner}</strong>} />
          )}
        </p>
        {outdated && (
          <div className="callout callout-warning" role="note">
            <Icon name="alert" size={16} />
            <div className="grow">
              <div>{t("The estimate changed since you sent it.")}</div>
              {t("Send it again and {who} sees {range}.", { who, range: rangeWordsFor(rangeNow(quote, settings), quote) })}
            </div>
          </div>
        )}
        {canSell && (
          <div className={styles.actions}>
            <Button icon="send" onClick={() => onSend("range")}>{outdated ? t("Send the new range") : t("Resend")}</Button>
            {/* A new link would carry the new range: that goes through the dialog, where it's shown. */}
            <Button icon="copy" loading={copyLink.isPending} onClick={() => (outdated ? onSend("range", "link") : copyLink.mutate())}>{t("Copy link")}</Button>
            <SaidYesButton quote={quote} />
          </div>
        )}
        <p className={styles.note}>{(rep ? t("When {who} says yes, you get a note to book {rep}.", { who, rep }) : t("When {who} says yes, you get a note to book the visit.", { who }))}</p>
      </div>
    );
  }

  // Their yes; starting the visit (or sending the exact price instead) is the site visit step's, just under it.
  if (state === "accepted") {
    return (
      <div className="callout callout-good" role="status">
        <Icon name="check" size={16} />
        <div className="grow">
          <div>{quote.range_accepted_at ? t("{who} said yes on {date}.", { who: Who, date: dayText(quote.range_accepted_at, tz) }) : t("{who} said yes.", { who: Who })}</div>
          {visitWhen
            ? rep
              ? t("{rep}'s visit is {when}.", { rep, when: visitWhen })
              : t("The site visit is {when}.", { when: visitWhen })
            : rep
              ? t("Book {rep}'s visit.", { rep })
              : t("Book the site visit.")}
        </div>
      </div>
    );
  }

  if (state === "closed") return <p className={styles.note}>{sent ? [sent, yes].filter(Boolean).join(" ") : quote.status === "lost" ? t("This estimate was marked lost.") : t("This estimate was marked archived.")}</p>;

  // The exact price is out, or it's signed: what happened with the range, if there was one.
  if (!hasRange(quote)) {
    return (
      <p className={styles.note}>
        {quote.priced_on_site_at ? t("Priced on site, so no range went out.") : state === "exact" ? t("You sent {who} the exact price instead, so no range went out.", { who }) : t("No range went out for this one.")}
      </p>
    );
  }
  return (
    <p className={styles.stepLead}>
      {sent}{" "}
      {quote.priced_on_site_at
        ? yes
          ? t("{yes} Priced on site {date}.", { yes, date: dayText(quote.priced_on_site_at, tz) })
          : t("Priced on site {date}.", { date: dayText(quote.priced_on_site_at, tz) })
        : quote.exact_sent_at
          ? yes
            ? t("{yes} On {date}, you sent {who} the exact price instead.", { yes, date: dayText(quote.exact_sent_at, tz), who })
            : t("On {date}, you sent {who} the exact price instead.", { date: dayText(quote.exact_sent_at, tz), who })
          : (yes ?? "")}
    </p>
  );
}
