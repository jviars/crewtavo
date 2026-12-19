/**
 * Marketing → Website: visits to the business's website (Apps → Crewtavo - Website Analytics) over
 * a date range, laid out like Finance: the figure against the period before with its trend, then
 * the pages people read, where they came from, campaigns and devices, each with the booking
 * requests it brought in. Owners and office staff with Marketing.
 *
 * Laid out as the design canvas's Marketing-Website.dc.html, in the website's pink: the figure large
 * with its change, its line against the period before (dashed), and the four totals beside it, each a
 * button that charts it; then the pages and sources as tables with a bar under each name, where visits
 * came from as a ring, devices as one bar, and the links you tagged, with a way to make one.
 */
import { CHANNEL_LABELS, DEVICE_LABELS, type Channel, type Device } from "@crewtavo/core/analytics";
import { previousRange, type ReportRange } from "@crewtavo/core/reports";
import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Button, cx } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { formatNumber } from "@/lib/format";
import { useSession } from "@/lib/session";
import { Change, ReportCard, ReportTable, TrendChart } from "../finance/Charts";
import { bucketize, bucketizeShifted, bucketsFor, shortDate } from "../finance/range";
import { pct, RangePicker, rangeWords, presetWords, TabBody, useRangeParams } from "../finance/shared";
import { copyText } from "@/lib/clipboard";
import { Ring, SplitBar } from "./Bars";
import styles from "./Presence.module.css";
import tabs from "./Tabs.module.css";
import { SourceMark, sourceMark } from "./SourceMark";
import { periodTotals, useWebStats, type Figure } from "./website";
import { getLocale, msg, t, T, english } from "@/lib/i18n";

/** `short` names it in the segmented control, where four have to fit a phone. */
const FIGURES: Record<Figure, { label: string; short: string; chart: string }> = {
  visitors: { label: msg("Visitors"), short: msg("Visitors"), chart: msg("Visitors each day") },
  pageviews: { label: msg("Page views"), short: msg("Views"), chart: msg("Page views each day") },
  visits: { label: msg("Visits"), short: msg("Visits"), chart: msg("Visits each day") },
  requests: { label: msg("Booking requests"), short: msg("Requests"), chart: msg("Booking requests from your website each day") },
};

/** Each channel's color, Marketing's own where it has one: your campaigns violet, referrals teal. */
export const CHANNEL_COLORS: Record<Channel, string> = {
  search: "var(--src-google)",
  direct: "var(--src-bid)",
  social: "var(--mk-web)",
  campaign: "var(--mk-email)",
  email: "var(--mk-email-2)",
  directory: "var(--src-phone)",
  ai: "var(--mk-review)",
  referral: "var(--mk-referral)",
  ads: "var(--src-x1)",
};
const DEVICE_COLORS: Record<Device, string> = { phone: "var(--mk-web)", computer: "var(--src-bid)", tablet: "var(--mk-web-2)" };

const count = (n: number) => formatNumber(n);

export function WebsiteSection() {
  const { company } = useSession();
  const state = useRangeParams();
  const { range, today } = state;
  const stats = useWebStats(range);
  const [figure, setFigure] = useState<Figure>("visitors");
  const buckets = bucketsFor(range);
  const prev = previousRange(range);
  const tz = company.timezone;

  return (
    <div className={cx("m-grouped", styles.tab)}>
      <div className={styles.rangeRow}>
        <span className={styles.rangeWords}>{rangeWords(range, today)}</span>
        <RangePicker state={state} />
      </div>
      <TabBody query={stats}>
        {(d) => {
          const totals = periodTotals(d.days, range);
          const now = d.days.filter((x) => x.day >= range.from);
          const before = d.days.filter((x) => x.day < range.from);
          const series = bucketize(now, buckets, (x) => x.day, (x) => x[figure], tz);
          const previous = bucketizeShifted(before, buckets, (x) => x.day, (x) => x[figure], tz, range.days);
          const channels = new Map<Channel, number>();
          for (const s of d.sources) channels.set(s.channel, (channels.get(s.channel) ?? 0) + s.visits);
          const nothingYet = !d.days.some((x) => x.pageviews > 0);
          return (
            <>
              {nothingYet && (
                <div className="callout callout-info" role="status">
                  <Icon name="info" size={16} />
                  <div className="grow">
                    {t("No visits in this period yet.")}
                    <span style={{ display: "block", fontWeight: 400 }}>
                      <T text="Visits show up here a minute after someone opens your website. If it's been longer, check the line is on it in <link>Apps</link>." link={<Link to="/apps/website_analytics" />} />
                    </span>
                  </div>
                </div>
              )}

              <div className={tabs.webTop}>
                <section className={tabs.webMain} aria-label={t("Website visits")}>
                  <div className={tabs.webBig}>
                    <b>{count(totals.now[figure])}</b>
                    <Change now={totals.now[figure]} before={totals.before[figure]} />
                    <span>{t("{figure}, {range}", { figure: lowerFirst(t(FIGURES[figure].label)), range: lowerFirst(rangeCaption(range)) })}</span>
                  </div>
                  <div className={styles.webChart}>
                    <TrendChart key={figure} buckets={buckets} values={series} previous={previous} format={count} label={t(FIGURES[figure].chart)} height={200} color="var(--mk-web)" area />
                  </div>
                  <div className={tabs.webAxis} aria-hidden><span>{buckets[0]?.title}</span><span>{buckets[buckets.length - 1]?.title}</span></div>
                  <div className={tabs.keys}>
                    <span><i style={{ background: "var(--mk-web)" }} />{rangeCaption(range)}</span>
                    <span><i data-dashed />{shortDate(prev.from)} – {shortDate(prev.to)}<b>{count(totals.before[figure])}</b></span>
                  </div>
                </section>
                {/* The four totals, each a button that charts it. */}
                <div className={tabs.webFigs} role="group" aria-label={t("Figure to chart")}>
                  {(Object.keys(FIGURES) as Figure[]).map((k) => (
                    <button key={k} type="button" className={tabs.webFig} aria-pressed={figure === k} onClick={() => setFigure(k)}>
                      <span className={tabs.figLabel}>{t(FIGURES[k].label)}</span>
                      <span className={tabs.webFigValue}>{count(totals.now[k])}<Change now={totals.now[k]} before={totals.before[k]} /></span>
                      <span className={tabs.note}>{HINTS[k](totals.now)}</span>
                    </button>
                  ))}
                </div>
              </div>

              {/* With no visits yet, the callout says so once: no empty breakdowns under it. */}
              {!nothingYet && (() => {
                const parts = [...channels].sort((a, b) => b[1] - a[1]).map(([channel, value]) => ({ key: channel, label: t(channelName(channel)), value, color: CHANNEL_COLORS[channel] ?? "var(--src-other)" }));
                // The few biggest by name, the rest as Everything else, so the ring stays readable.
                const ring = parts.length > 7 ? [...parts.slice(0, 6), { key: "rest", label: t("Everything else"), value: parts.slice(6).reduce((sum, x) => sum + x.value, 0), color: "var(--src-other)" }] : parts;
                const maxViews = Math.max(...d.pages.map((r) => r.pageviews), 1);
                const maxVisits = Math.max(...d.sources.map((r) => r.visits), 1);
                const maxCampaign = Math.max(...d.campaigns.map((r) => r.visits), 1);
                return (
                  <>
                    <div className={tabs.webGrid}>
                      <ReportCard title={t("Pages")} info={t("Landed on: visits that started on the page. Requests: booking requests whose visit started there.")} count={d.pages.length}>
                        <ReportTable
                          rows={d.pages}
                          rowKey={(r) => r.path}
                          filename={`website-pages-${range.from}-to-${range.to}`}
                          initialSort={{ key: "pageviews", desc: true }}
                          empty={t("No page views in this period.")}
                          columns={[
                            { key: "path", label: t("Page"), value: (r) => r.path, render: (r) => <BarCell label={r.path === "/" ? t("Home page") : r.path} title={r.path} share={r.pageviews / maxViews} color="var(--mk-web)" /> },
                            { key: "visitors", label: t("Visitors"), num: true, value: (r) => r.visitors },
                            { key: "pageviews", label: t("Views"), num: true, value: (r) => r.pageviews },
                            { key: "entries", label: t("Landed on"), num: true, value: (r) => r.entries },
                            { key: "requests", label: t("Requests"), num: true, value: (r) => r.requests },
                          ]}
                        />
                      </ReportCard>
                      <div className={tabs.webSide}>
                        <ReportCard title={t("Where visits came from")} subtitle={t.plural(totals.now.visits, { one: "{count} visit", other: "{count} visits" }, { count: formatNumber(totals.now.visits) })}>
                          <Ring wide total={ring.reduce((sum, x) => sum + x.value, 0)} middle={t("visits")} label={t("Visits by where they came from")} parts={ring} />
                        </ReportCard>
                        <ReportCard title={t("On what")} subtitle={t.plural(totals.now.visitors, { one: "{count} visitor", other: "{count} visitors" }, { count: formatNumber(totals.now.visitors) })}>
                          <SplitBar label={t("Visitors by device")} parts={d.devices.map((x) => ({ key: x.device, label: DEVICE_LABELS[x.device] ? t(DEVICE_LABELS[x.device]) : x.device, value: x.visitors, color: DEVICE_COLORS[x.device] ?? "var(--src-other)" }))} />
                        </ReportCard>
                      </div>
                    </div>

                    <div className={tabs.webGrid}>
                      <ReportCard title={t("Sites that sent visitors")} info={t("Search engines, social sites, directories, AI assistants, emails and other websites that sent visitors, and your own campaign links (utm_source).")}>
                        <ReportTable
                          rows={d.sources}
                          rowKey={(r) => `${r.source}|${r.channel}`}
                          filename={`website-sources-${range.from}-to-${range.to}`}
                          initialSort={{ key: "visits", desc: true }}
                          empty={t("No visits in this period.")}
                          columns={[
                            { key: "source", label: t("Source"), value: (r) => r.source, render: (r) => <BarCell label={<SourceName name={r.source} channel={r.channel} />} share={r.visits / maxVisits} color={CHANNEL_COLORS[r.channel] ?? "var(--src-other)"} /> },
                            { key: "visitors", label: t("Visitors"), num: true, value: (r) => r.visitors },
                            { key: "visits", label: t("Visits"), num: true, value: (r) => r.visits },
                            { key: "requests", label: t("Requests"), num: true, value: (r) => r.requests },
                            { key: "rate", label: t("Booked"), num: true, value: (r) => (r.visits ? Math.round((r.requests / r.visits) * 1000) / 10 : 0), render: (r) => pct(r.requests, r.visits) },
                          ]}
                        />
                      </ReportCard>
                      <div className={tabs.webSide}>
                        <ReportCard title={t("Your tagged links")} info={t("Links you tag with utm_campaign, like a flyer's QR code or a post's link.")}>
                          <ReportTable
                            rows={d.campaigns}
                            rowKey={(r) => r.campaign}
                            filename={`website-campaigns-${range.from}-to-${range.to}`}
                            initialSort={{ key: "visits", desc: true }}
                            empty={t("No tagged links were opened in this period.")}
                            columns={[
                              { key: "campaign", label: t("Campaign"), value: (r) => r.campaign, render: (r) => <BarCell label={r.campaign} share={r.visits / maxCampaign} color="var(--mk-email)" /> },
                              { key: "visits", label: t("Visits"), num: true, value: (r) => r.visits },
                              { key: "requests", label: t("Requests"), num: true, value: (r) => r.requests },
                            ]}
                          />
                        </ReportCard>
                        <TagLink website={(company as { website?: string | null }).website ?? null} />
                      </div>
                    </div>
                  </>
                );
              })()}
            </>
          );
        }}
      </TabBody>
    </div>
  );
}

/** A label's first letter lowered, for mid-sentence composition ("Visitors" → "visitors"): safe for these noun labels, which never start with a proper noun. */
const lowerFirst = (words: string) => (getLocale() === "en" ? words.toLowerCase() : words.charAt(0).toLowerCase() + words.slice(1));

/** The range named the way the picker's button names it: presets translated, custom already locale-formatted by core. */
const rangeCaption = (range: ReportRange) => (range.key === "custom" ? range.label : presetWords(range.key));

/** A channel's name; one the app doesn't know yet in sentence case rather than its raw key ("organic" → "Organic"). */
function channelName(channel: string): string {
  return CHANNEL_LABELS[channel as Channel] ?? channel.charAt(0).toUpperCase() + channel.slice(1);
}

function SourceName({ name, channel }: { name: string; channel: Channel }) {
  const named = name === "Direct" ? t("Direct", { context: "channel" }) : name;
  return (
    <span className={styles.source}>
      {/* A known site or network's logo, else its channel's color, as the chart above has it. */}
      <span className={styles.sourceSlot} aria-hidden>{sourceMark(name) ? <SourceMark name={name} size={14} /> : <i style={{ background: CHANNEL_COLORS[channel] ?? "var(--text-4)" }} />}</span>
      <span className={styles.sourceText}>
        <strong>{named}</strong>
        {name !== english(channelName(channel)) && <span>{t(channelName(channel))}</span>}
      </span>
    </span>
  );
}

/** Under each total, what it counts. */
const HINTS: Record<Figure, (now: Record<Figure, number>) => string> = {
  visitors: () => t("Each person once a day"),
  pageviews: (now) => (now.visits ? t("{count} pages a visit", { count: formatNumber(now.pageviews / now.visits, 1) }) : t("Pages people opened")),
  visits: () => t("Times people came"),
  requests: (now) => (now.visits ? t("{percent} of visits", { percent: pct(now.requests, now.visits) }) : t("From your booking form")),
};

/** A table's name cell with a bar under it, as long as its share of the biggest row. */
function BarCell({ label, title, share, color }: { label: ReactNode; title?: string; share: number; color: string }) {
  return (
    <span className={tabs.barCell} title={title}>
      <span className={tabs.barName}>{label}</span>
      <span className={tabs.barTrack} aria-hidden><i style={{ width: `${Math.max(share * 100, 2)}%`, background: color }} /></span>
    </span>
  );
}

/** Make a tagged link for a flyer's QR code or a post: where it's going and the campaign's name, added to your website's address. */
function TagLink({ website }: { website: string | null }) {
  const [source, setSource] = useState("flyer");
  const [name, setName] = useState("");
  const base = (website?.trim() || "https://yourwebsite.com").replace(/\/+$/, "");
  const clean = (v: string) => v.trim().toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-|-$/g, "");
  const link = `${/^https?:\/\//.test(base) ? base : `https://${base}`}/?utm_source=${clean(source) || "flyer"}&utm_campaign=${clean(name) || "spring"}`;
  return (
    <section className={tabs.tagBox} aria-label={t("Make a tagged link")}>
      <b>{t("Tag a flyer's QR code or a post's link")}</b>
      <div className={tabs.tagFields}>
        <label><span>{t("Where it goes")}</span><input className="input" value={source} onChange={(e) => setSource(e.target.value)} placeholder={t("flyer")} maxLength={40} /></label>
        <label><span>{t("Campaign")}</span><input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder={t("spring")} maxLength={40} /></label>
      </div>
      <code>{link}</code>
      <div className={tabs.row}>
        <span className={cx(tabs.note, tabs.grow)}>{t("Visits from it show under “{name}” above, with the requests they bring.", { name: clean(name) || t("spring") })}</span>
        <Button size="sm" icon="copy" disabled={!website || !clean(name)} title={website && !clean(name) ? t("Name the campaign first") : undefined} onClick={() => copyText(link, t("Tagged link copied"))}>{t("Copy")}</Button>
      </div>
      {!website && <span className={tabs.note}><T text="Add your website's address in <link>Settings → Company</link> to copy one." link={<Link to="/settings?tab=company" />} /></span>}
    </section>
  );
}
