/**
 * What a campaign brought in, one-off or automated (public.campaign_results): emails sent, how many
 * were opened and clicked; texts sent, delivered and replied to, and who texted STOP; the work booked
 * after a click or a reply and what it has been paid (CampaignStats); and who it went to, with what
 * each did (campaign_recipient_results), a page at a time, narrowed to those who opened, clicked,
 * replied or booked (CampaignRecipients). Opens are approximate, and the page says so.
 */
import { bookingWords, campaignRates, nextRecipientPage, RECIPIENT_PAGE, resultsLine, textResultsLine, type CampaignChannel, type CampaignResults as Results } from "@crewtavo/core/campaigns";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";
import { ListFoot } from "@/components/ui/InboxList";
import { InfoTip } from "@/components/ui/InfoTip";
import { Section } from "@/components/ui/Section";
import { SectionSkeleton, StatsSkeleton } from "@/components/ui/Skeleton";
import { Stat, StatStrip } from "@/components/ui/StatStrip";
import { EmptyState, ErrorState } from "@/components/ui/States";
import { FilterTabs } from "@/components/ui/Toolbar";
import { EntityStatus } from "@/components/ui/StatusPill";
import { supabase, unwrap } from "@/lib/api";
import { formatDateTime, formatMoneyCents, formatMoneyCompact } from "@/lib/format";
import { useSession } from "@/lib/session";
import styles from "./Marketing.module.css";

/** Every campaign's numbers, drafts left out: the one-off list and the automated cards read them. */
const OPENS_TIP = "Approximate: Apple Mail and some others load images to protect privacy, so some emails show as opened when they weren't.";
const BOOKINGS_TIP = "Requests and approved quotes from people who clicked a link, within 30 days. A request and the quote made from it count once.";
const TEXT_BOOKINGS_TIP = "Requests and approved quotes from people who tapped the link or replied to the text, within 30 days. A request and the quote made from it count once.";
const DELIVERED_TIP = "As the phone company reports back to Twilio or Quo. A landline or a number that's out of service shows as not delivered.";
const REPLIES_TIP = "Clients who texted back within 30 days. Their replies are in Messages, as any text is.";
const REVENUE_TIP = "What that work has been paid so far, before tax. Work booked another way counts when it was set up after the click and paid within 30 days of it, so invoices for work they already had, like recurring visits, don't.";

export function useCampaignResults() {
  const session = useSession();
  return useQuery({
    queryKey: ["campaign-results", session.company.id],
    meta: { silent: true },
    queryFn: async () => unwrap(await supabase().rpc("campaign_results", { p_company: session.company.id })) as unknown as Results[],
  });
}

/**
 * An email campaign's steps as tiles (Marketing-Results.dc.html): sent, opened, clicked and booked,
 * each with a bar of its share of those sent, and what the bookings have been paid when someone with
 * Invoices is looking.
 */
export function CampaignSteps({ r }: { r: Results }) {
  const rates = campaignRates(r);
  const paid = r.revenue != null && r.revenue > 0;
  const steps = [
    { n: r.sent.toLocaleString(), label: "Sent", of: r.sent },
    { n: r.opened.toLocaleString(), label: `Opened · ${rates.opened}%`, of: r.opened },
    { n: r.clicked.toLocaleString(), label: `Clicked · ${rates.clicked}%`, of: r.clicked },
    { n: paid ? formatMoneyCompact(r.revenue) : r.bookings.toLocaleString(), label: paid ? `${r.bookings.toLocaleString()} booked` : "Booked", of: r.bookings },
  ];
  return (
    <ol className={styles.steps} aria-label="What it brought in">
      {steps.map((step) => (
        <li key={step.label} className={styles.step}>
          <b>{step.n}</b>
          <span>{step.label}</span>
          <i aria-hidden="true" style={{ ["--w" as string]: r.sent ? Math.min(1, step.of / r.sent) : 0 }} />
        </li>
      ))}
    </ol>
  );
}

/**
 * A sent campaign's row in the one-off list (Marketing-Results.dc.html): a bar of those who opened it,
 * the darker part those who clicked, with the rates beside it.
 */
export function OpenBar({ r }: { r: Results }) {
  const rates = campaignRates(r);
  const texted = textResultsLine(r);
  return (
    <span className={styles.openBar}>
      <span className={styles.openTrack} aria-hidden="true">
        <i style={{ width: `${rates.opened}%` }} />
        <i style={{ width: `${rates.clicked}%` }} />
      </span>
      <span>{rates.opened}% opened · {rates.clicked}% clicked{texted ? ` · ${texted}` : ""}</span>
    </span>
  );
}

/** Beside it, what the bookings it brought have been paid (for someone with Invoices), and how many. */
export function CampaignBooked({ r }: { r: Results }) {
  return (
    <span className={styles.booked}>
      {r.revenue != null && r.revenue > 0 && <b>{formatMoneyCents(r.revenue)}</b>}
      <span>{r.bookings ? `${r.bookings.toLocaleString()} booked` : "Nothing booked yet"}</span>
    </span>
  );
}

/** "120 sent · 46% opened · 9% clicked · 40 texted · 38 delivered · 3 bookings · $4,200.00", the money only for someone with Invoices. */
export function resultsSummary(r: Results | undefined): string {
  const texted = textResultsLine(r);
  if (!r?.sent && !texted) return resultsLine(r);
  return [r?.sent ? resultsLine(r) : null, texted || null, r?.bookings ? bookingWords(r.bookings) : null, r?.revenue ? formatMoneyCents(r.revenue) : null].filter(Boolean).join(" · ");
}

interface Recipient {
  id: number;
  client_id: string | null;
  name: string | null;
  email: string | null;
  channel?: CampaignChannel;
  phone?: string | null;
  /** A text's delivery, as the texting service reported it. */
  delivery?: "delivered" | "failed" | null;
  delivery_error?: string | null;
  replied_at?: string | null;
  opted_out_at?: string | null;
  status: string;
  error: string | null;
  sent_at: string | null;
  opened_at: string | null;
  clicked_at: string | null;
  open_count: number;
  click_count: number;
  quote_number: number | null;
  bookings: number;
  revenue: number | null;
}

interface RecipientPage {
  total: number;
  recipients: Recipient[];
}

/** Who to list: everyone, or those who opened, clicked, replied or booked (public.campaign_recipient_results' p_filter). */
export const RECIPIENT_FILTERS = [
  { value: "all", label: "Everyone", empty: "No one yet" },
  { value: "opened", label: "Opened", empty: "No one has opened it yet" },
  { value: "clicked", label: "Clicked", empty: "No one has clicked a link yet" },
  { value: "replied", label: "Replied", empty: "No one has replied yet" },
  { value: "booked", label: "Booked", empty: "No bookings yet" },
] as const;
type RecipientFilter = (typeof RECIPIENT_FILTERS)[number]["value"];
/** The filters a campaign that went these ways has: Opened for email, Replied for texts. */
const filtersFor = (channels: CampaignChannel[]) =>
  RECIPIENT_FILTERS.filter((f) => (f.value === "opened" ? channels.includes("email") : f.value === "replied" ? channels.includes("sms") : true));

/** A recipient's status as its row shows it: what they did, or for a text whether it arrived. */
function recipientStatus(p: Recipient): string {
  if (p.status !== "sent") return p.status;
  if (p.channel === "sms") return p.opted_out_at ? "opted_out" : p.replied_at ? "replied" : p.clicked_at ? "clicked" : p.delivery === "failed" ? "undelivered" : p.delivery === "delivered" ? "delivered" : "sent";
  return p.clicked_at ? "clicked" : p.opened_at ? "opened" : "sent";
}

/** The numbers, across the page, and what they count. */
export function CampaignStats({ campaignId, live = false }: { campaignId: string; live?: boolean }) {
  const session = useSession();
  const results = useQuery({
    queryKey: ["campaign-results", session.company.id, campaignId],
    refetchInterval: live ? 3000 : false,
    queryFn: async () => ((unwrap(await supabase().rpc("campaign_results", { p_company: session.company.id, p_campaign: campaignId })) as unknown as Results[])[0] ?? null),
  });
  const r = results.data;
  const rates = r ? campaignRates(r) : null;
  const emails = (n: number | undefined) => `${(n ?? 0).toLocaleString()} ${n === 1 ? "email" : "emails"}`;
  const channels = (r?.channels ?? ["email"]) as CampaignChannel[];
  const texted = r?.texted ?? 0;
  const percent = (n: number | undefined) => (texted ? Math.round(((n ?? 0) / texted) * 100) : 0);
  return (
    <>
      {results.isPending ? <StatsSkeleton count={5} /> : results.error ? (
        <ErrorState compact error={results.error} onRetry={() => results.refetch()} />
      ) : !channels.includes("email") ? (
        // Text only: what it brought in reads from the texts.
        <StatStrip label="What it brought in">
          <Stat label="Texted" value={texted.toLocaleString()} note={r?.text_failed ? `${r.text_failed.toLocaleString()} not delivered` : "One to each number"} />
          <Stat label={<>Delivered<InfoTip text={DELIVERED_TIP} /></>} value={`${percent(r?.delivered)}%`} note={`${(r?.delivered ?? 0).toLocaleString()} ${r?.delivered === 1 ? "text" : "texts"}`} />
          <Stat label={<>Replies<InfoTip text={REPLIES_TIP} /></>} value={(r?.replies ?? 0).toLocaleString()} note={`${(r?.text_clicked ?? 0).toLocaleString()} tapped the link · ${(r?.opt_outs ?? 0).toLocaleString()} opted out`} />
          <Stat label={<>Bookings<InfoTip text={TEXT_BOOKINGS_TIP} /></>} value={(r?.bookings ?? 0).toLocaleString()} note="Requests and approved quotes" />
          {r?.revenue != null && <Stat label={<>Revenue<InfoTip text={REVENUE_TIP} /></>} value={formatMoneyCents(r.revenue)} note="Paid so far, before tax" />}
        </StatStrip>
      ) : (
        <StatStrip label="What it brought in">
          <Stat label="Sent" value={(r?.sent ?? 0).toLocaleString()} />
          {/* How each figure is counted is an (i) on its label, so the page isn't paragraphs under the numbers. */}
          <Stat label={<>Opened<InfoTip text={OPENS_TIP} /></>} value={`${rates?.opened ?? 0}%`} note={emails(r?.opened)} />
          <Stat label="Clicked" value={`${rates?.clicked ?? 0}%`} note={emails(r?.clicked)} />
          <Stat label={<>Bookings<InfoTip text={BOOKINGS_TIP} /></>} value={(r?.bookings ?? 0).toLocaleString()} note="Requests and approved quotes" />
          {/* Someone without the Invoices area has no revenue to see. */}
          {r?.revenue != null && <Stat label={<>Revenue<InfoTip text={REVENUE_TIP} /></>} value={formatMoneyCents(r.revenue)} note="Paid so far, before tax" />}
        </StatStrip>
      )}
      {/* Email and text: the texts' own figures in a second row, the bookings counted once above. */}
      {r && channels.includes("email") && channels.includes("sms") && (
        <StatStrip label="The texts">
          <Stat label="Texted" value={texted.toLocaleString()} note={r.text_failed ? `${r.text_failed.toLocaleString()} not delivered` : "One to each number"} />
          <Stat label={<>Delivered<InfoTip text={DELIVERED_TIP} /></>} value={`${percent(r.delivered)}%`} note={`${(r.delivered ?? 0).toLocaleString()} ${r.delivered === 1 ? "text" : "texts"}`} />
          <Stat label={<>Replies<InfoTip text={REPLIES_TIP} /></>} value={(r.replies ?? 0).toLocaleString()} note="Within 30 days" />
          <Stat label="Tapped the link" value={(r.text_clicked ?? 0).toLocaleString()} note={`${percent(r.text_clicked)}% of texts`} />
          <Stat label="Opted out" value={(r.opt_outs ?? 0).toLocaleString()} note="Texted STOP" />
        </StatStrip>
      )}
    </>
  );
}

/** Who it went to and what each did, newest first, narrowed to those who opened, clicked or booked. */
export function CampaignRecipients({ campaignId, live = false, channels = ["email"] }: { campaignId: string; live?: boolean; channels?: CampaignChannel[] }) {
  const [filter, setFilter] = useState<RecipientFilter>("all");
  // A page at a time, each from where the last left off, so a campaign of thousands can be read to the end.
  const people = useInfiniteQuery({
    queryKey: ["campaign-recipients", campaignId, filter],
    refetchInterval: live ? 3000 : false,
    initialPageParam: 0,
    queryFn: async ({ pageParam }) =>
      unwrap(await supabase().rpc("campaign_recipient_results", { p_campaign: campaignId, p_limit: RECIPIENT_PAGE, p_offset: pageParam, p_filter: filter })) as unknown as RecipientPage,
    getNextPageParam: (last, pages) => (last.recipients.length ? nextRecipientPage(pages.reduce((n, p) => n + p.recipients.length, 0), last.total)?.p_offset : undefined),
  });
  const total = people.data?.pages.at(-1)?.total ?? 0;
  // A send in between pages moves the rest down one: each person is listed once.
  const recipients = [...new Map((people.data?.pages ?? []).flatMap((p) => p.recipients).map((p) => [p.id, p])).values()];

  return (
    <Section title="Recipients" count={people.data ? total.toLocaleString() : undefined} flush>
      <div className={styles.filters}>
        <FilterTabs label="Show" value={filter} onChange={setFilter} options={filtersFor(channels).map((f) => ({ value: f.value, label: f.label }))} />
      </div>
      {people.isPending && <SectionSkeleton rows={3} />}
      {people.error && <ErrorState compact error={people.error} onRetry={() => people.refetch()} />}
      {people.data && recipients.length === 0 && <EmptyState inline title={RECIPIENT_FILTERS.find((f) => f.value === filter)!.empty} />}
      {recipients.length > 0 && (
        <ul className="rel" aria-label="Recipients">
          {recipients.map((p) => {
            const text = p.channel === "sms";
            const notes = text
              ? [
                  channels.includes("email") ? `Text to ${p.phone}` : p.phone,
                  p.quote_number != null ? `Quote #${p.quote_number}` : null,
                  p.sent_at ? `Sent ${formatDateTime(p.sent_at)}` : null,
                  p.delivery === "failed" ? `Not delivered${p.delivery_error ? `: ${p.delivery_error}` : ""}` : null,
                  p.replied_at ? `Replied ${formatDateTime(p.replied_at)}` : null,
                  p.clicked_at ? `Tapped the link ${formatDateTime(p.clicked_at)}` : null,
                  p.opted_out_at ? `Texted STOP ${formatDateTime(p.opted_out_at)}` : null,
                  p.error,
                ]
              : [
                  p.email,
                  p.quote_number != null ? `Quote #${p.quote_number}` : null,
                  p.sent_at ? `Sent ${formatDateTime(p.sent_at)}` : null,
                  p.clicked_at ? `Clicked ${formatDateTime(p.clicked_at)}${p.click_count > 1 ? ` (${p.click_count} times)` : ""}` : p.opened_at ? `Opened ${formatDateTime(p.opened_at)}` : null,
                  p.error,
                ];
            const booked = [p.bookings ? bookingWords(p.bookings) : null, p.revenue ? formatMoneyCents(p.revenue) : null].filter(Boolean).join(" · ");
            const who = p.name ?? p.email ?? p.phone ?? "";
            return (
              <li key={p.id} className={styles.recipient}>
                <div className={styles.recipientBody}>
                  {p.client_id ? <Link to={`/clients/${p.client_id}`} className={styles.recipientName}>{who}</Link> : <span className={styles.recipientName}>{who}</span>}
                  <div className={styles.recipientMeta}>{notes.filter(Boolean).join(" · ")}</div>
                  {booked && <div className={styles.recipientBooked}>{booked}</div>}
                </div>
                <EntityStatus kind="recipient" status={recipientStatus(p)} />
              </li>
            );
          })}
        </ul>
      )}
      {people.hasNextPage && (
        <ListFoot more={{ onClick: () => void people.fetchNextPage(), loading: people.isFetchingNextPage, label: "Show more" }}>
          {recipients.length.toLocaleString()} of {total.toLocaleString()}
        </ListFoot>
      )}
    </Section>
  );
}
