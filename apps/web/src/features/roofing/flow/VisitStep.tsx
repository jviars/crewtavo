/**
 * The site visit step. Before it's signed: whoever goes out opens the estimate on the iPad, checks
 * it on the roof, sets the exact price and signs with the homeowner (or the office sends it to sign
 * online). Once it's signed, what the office needs to see: how and when it was signed and whether
 * the homeowner got a copy, what changed on site against the range they said yes to, the signed
 * price and its margin, the notes and photos, and the signed document to open or print.
 */
import { andList } from "@crewtavo/core/andList";
import { lineChanges, rangeSettings } from "@crewtavo/core/estimates";
import { translator } from "@crewtavo/core/i18n";
import { useQueryClient } from "@tanstack/react-query";
import { useId, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { StatusPill } from "@/components/ui/StatusPill";
import { companyCountry } from "@/lib/format";
import { useSession } from "@/lib/session";
import { readApproval } from "../../documents/data";
import { VisitDialog, type VisitInput } from "../../schedule/VisitDialog";
import { AbcBadge, ChangeList, estimateFigures, firstName, LOW_MARGIN, money, NotesThread, signedMoney, type EstimateQuote } from "../estimate";
import { siteVisitKey, useSendSignedCopy, useSignedCopies, useSiteVisit, useTeam, type RoofProjectExtras } from "./data";
import { copySentence, dayText, hasRange, heldRange, homeownerName, personName, rangePill, rangeState, rangeWords, signedHeadline, signedSentence, siteVisitWhen } from "./model";
import { siteVisitsKey } from "./projects";
import type { SendChannel, SendMode } from "./RangeCard";
import { SignedEstimate } from "./SignedEstimate";
import styles from "./flow.module.css";
import { clientLocale, T, t } from "@/lib/i18n";

/**
 * Booking the site visit, or moving the one booked: the visit (on the schedule like any), when it
 * is in words and who goes, and the schedule's own visit dialog. The page's band and this step share it.
 */
export function useVisitBooking(quote: EstimateQuote) {
  const { company } = useSession();
  const queryClient = useQueryClient();
  const team = useTeam();
  const visit = useSiteVisit(quote.id).data ?? null;
  const [booking, setBooking] = useState<VisitInput | null>(null);
  // On the schedule like any visit: whoever goes out sees it on their day, and it opens this estimate.
  const when = visit ? siteVisitWhen(visit, company.timezone, companyCountry()) : null;
  const people = (visit?.assignees ?? []).map((a) => firstName(personName(team.data, a.user_id))).filter(Boolean);
  const going = t.locale === "en" ? people.join(" and ") : andList(people, t);
  const place = { quote_id: quote.id, property_id: quote.property?.id ?? null, context: { label: t("Estimate #{number} · {client}", { number: quote.number ?? "", client: quote.client?.display_name ?? "" }), to: `/roofing/${quote.id}` } };
  // The homeowner is told like any visit ("Your Roof estimate visit is booked for Wednesday…", the
  // business's visit_scheduled rule), whose template inserts the saved title raw. That title is also
  // editable business data rather than a key with a generated/original pair, so this one is generated
  // in the homeowner's language and then treated like any other visit name on office screens.
  const clientT = translator(clientLocale(quote.client?.locale, company.settings?.locale));
  // i18n-ignore: the visit title is saved in the homeowner's language through clientT, not the office screen's language.
  const book = (): VisitInput => ({ ...place, title: clientT("Roof estimate"), kind: "assessment", assignee_ids: quote.salesperson_id ? [quote.salesperson_id] : [] });
  const change = (): VisitInput => ({ ...visit!, ...place, assignee_ids: visit!.assignees.map((a) => a.user_id) });
  const closeBooking = () => {
    setBooking(null);
    // Booked, moved or deleted in the dialog: this page's line and the list's note.
    void queryClient.invalidateQueries({ queryKey: siteVisitKey(quote.id) });
    void queryClient.invalidateQueries({ queryKey: siteVisitsKey(company.id) });
  };
  return {
    visit,
    when,
    /** Just its start ("Tue, Dec 15, 9:00 AM"), for a sentence. */
    startsAt: visit ? siteVisitWhen(visit, company.timezone, companyCountry(), true) : null,
    going,
    /** Open the dialog: to move the one booked (one left unscheduled is given its time), else to book one. */
    open: () => setBooking(visit ? change() : book()),
    dialog: booking && <VisitDialog visit={booking} onClose={closeBooking} />,
  };
}

export function VisitStep({ quote, extras, salesperson, current, canSell, onSend }: {
  quote: EstimateQuote;
  extras: RoofProjectExtras;
  salesperson: string | null;
  /** This is the step the project is at, and its way on is this step's own green button (the page's band has it otherwise). */
  current: boolean;
  canSell: boolean;
  onSend: (mode: SendMode, startWith?: SendChannel) => void;
}) {
  const { company } = useSession();
  const navigate = useNavigate();
  const booking = useVisitBooking(quote);
  const state = rangeState(quote);
  const who = homeownerName(quote.client?.display_name);
  const rep = firstName(salesperson);

  if (state === "signed") return <SignedView quote={quote} extras={extras} salesperson={salesperson} canSell={canSell} />;
  if (!quote.lines.length) return <p className={styles.note}>{t("Price the estimate first; the iPad shows the same list.")}</p>;
  if (state === "closed") return <p className={styles.note}>{quote.status === "lost" ? t("This estimate was marked lost. Pick it up again from the quote to visit.") : t("This estimate was marked archived. Pick it up again from the quote to visit.")}</p>;

  // Only a price set on the iPad counts as priced on site; the office sending the exact price
  // instead of the range (exact_sent_at) means nobody has been out yet.
  const priced = quote.priced_on_site_at;
  const emailed = !priced ? quote.exact_sent_at : null;
  const { when, going } = booking;
  return (
    <div className={styles.stepBody}>
      <p className={styles.stepLead}>
        {priced
          ? t("{rep} set the price on site {date}: {total}. Open the site visit to sign with {who}.", { rep: rep || t("Your salesperson"), date: dayText(priced, company.timezone), total: money(quote.total), who })
          : emailed
            ? t("You sent {who} the exact price on {date} to sign online. {rep} can still check the roof and sign with {homeowner} on the iPad.", { who, date: dayText(emailed, company.timezone), rep: rep || t("Whoever goes out"), homeowner: who })
            : t("{rep} checks the roof and signs with {who} on the iPad.", { rep: rep || t("Whoever goes out"), who })}
      </p>
      {when && (
        <p className={styles.booked}>
          <Icon name="calendar" size={14} />
          <span>
            {going
              ? <T text="On the schedule for <strong>{when}</strong> with {going}." when={when} going={going} strong={(inner) => <strong>{inner}</strong>} />
              : <T text="On the schedule for <strong>{when}</strong>." when={when} strong={(inner) => <strong>{inner}</strong>} />}
          </span>
          {canSell && <button type="button" className={styles.linkBtn} onClick={booking.open}>{t("Change")}</button>}
        </p>
      )}
      {canSell && (
        <div className={styles.actions}>
          <Button variant={current ? "primary" : undefined} icon="tablet" onClick={() => navigate(`/roofing/${quote.id}/visit`)}>
            {priced ? t("Open the site visit") : t("Start the site visit")}
          </Button>
          {/* One left unscheduled is given its time, not booked a second time. */}
          {!when && !priced && <Button icon="calendar" onClick={booking.open}>{t("Book a time")}</Button>}
          <Button icon="send" onClick={() => onSend("exact")}>{t("Send it to sign online")}</Button>
        </div>
      )}
      <p className={styles.note}>{t("On the iPad: the same list, bigger. Check it on the roof, add what's found, set the exact price, then sign together.")}</p>
      {booking.dialog}
    </div>
  );
}

function SignedView({ quote, extras, salesperson, canSell }: { quote: EstimateQuote; extras: RoofProjectExtras; salesperson: string | null; canSell: boolean }) {
  const { company } = useSession();
  const changedId = useId();
  const approval = readApproval(quote.approval);
  const signedAt = approval?.signed_at ?? quote.approved_at;
  const copies = useSignedCopies(quote.id, signedAt);
  const sendCopy = useSendSignedCopy(quote.id);
  // Against the range: the shared lines and the option they chose.
  const changes = useMemo(() => (quote.range_lines ? lineChanges(quote.range_lines, quote.lines, quote.option_id) : []), [quote.range_lines, quote.lines, quote.option_id]);
  const figures = estimateFigures(quote);
  const who = homeownerName(quote.client?.display_name);
  const copy = copies.data ? copySentence(copies.data, quote.client?.display_name) : null;
  const ranged = hasRange(quote);
  const held = heldRange(quote, rangeSettings(company.settings));
  const pill = held ? rangePill(quote.total, held) : null;
  // Whoever signed for the business on site, else whoever the visit was booked for.
  const rep = firstName(approval?.company?.name ?? salesperson);
  const onSite = approval?.method === "in_person";
  const changedTitle = !ranged ? t("The signed price") : onSite ? (rep ? t("What {rep} changed on site", { rep }) : t("What they changed on site")) : t("What changed since the range");
  const discount = Number(quote.discount_amount);
  const canCopy = canSell && approval?.method !== "manual" && !copy && copies.isSuccess && Boolean(quote.client?.email);

  return (
    <div className={styles.signed}>
      <div className="callout callout-good" role="status">
        <Icon name="check" size={16} />
        <div className="grow">
          <div>{signedHeadline(approval, quote.total)}</div>
          {signedSentence(approval, quote.approved_at, company.name, company.timezone)}
          {copy ? ` ${copy}` : ""}
        </div>
        {canCopy && <Button size="sm" icon="mail" loading={sendCopy.isPending} onClick={() => sendCopy.mutate("email")}>{t("Email {who} a copy", { who })}</Button>}
      </div>

      <div className={styles.signedGrid}>
        <div className={styles.main}>
          <section className={styles.panel} aria-labelledby={changedId}>
            <h3 id={changedId} className={styles.subhead}>{changedTitle}</h3>
            <div className={styles.compare}>
              {ranged && (
                <>
                  <div className={`${styles.compareRow} ${styles.compareMuted}`}>
                    <span>
                      {quote.range_accepted_at
                        ? t("The range you sent, {who} said yes {date}", { who, date: dayText(quote.range_accepted_at, company.timezone) })
                        : t("The range you sent")}
                    </span>
                    <span>{rangeWords({ low: quote.range_low!, high: quote.range_high! })}</span>
                  </div>
                  <div className={styles.changes}>
                    <ChangeList changes={changes} empty={<p className={styles.note}>{t("Nothing changed. It was signed just as the estimate went out.")}</p>} />
                  </div>
                </>
              )}
              {discount > 0 && (
                <div className={styles.compareRow}>
                  <span>{t("Discount")}</span>
                  <span>{signedMoney(-discount)}</span>
                </div>
              )}
              <div className={styles.compareTotal}>
                <span>
                  <strong>{t("Signed price")}</strong>
                  {pill && <StatusPill label={pill.label} tone={pill.tone} />}
                </span>
                <strong>{money(quote.total)}</strong>
              </div>
              {figures?.margin != null && (
                <p className={styles.marginLine} data-low={figures.margin < LOW_MARGIN || undefined}>
                  {figures.pricedAt && <AbcBadge />}
                  <span>
                    {figures.costPartial ? (
                      <T
                        text={figures.pricedAt ? "<strong>{margin}% margin</strong> at the ABC Supply prices it was signed with. Some lines have no cost, so it's really lower." : "<strong>{margin}% margin</strong> at your price list's costs. Some lines have no cost, so it's really lower."}
                        margin={figures.margin}
                        strong={(inner) => <strong>{inner}</strong>}
                      />
                    ) : (
                      <T
                        text={figures.pricedAt ? "<strong>{margin}% margin</strong> at the ABC Supply prices it was signed with" : "<strong>{margin}% margin</strong> at your price list's costs"}
                        margin={figures.margin}
                        strong={(inner) => <strong>{inner}</strong>}
                      />
                    )}
                  </span>
                </p>
              )}
            </div>
          </section>

          <NotesThread quoteId={quote.id} composer="office" title={t("Notes")} placeholder={t("Add a note for the crew: where the dumpster goes, the gate code…")} bare />
        </div>
        <aside className={styles.aside} aria-label={t("The signed estimate")}>
          <SignedEstimate quote={quote} extras={extras} />
        </aside>
      </div>
    </div>
  );
}
