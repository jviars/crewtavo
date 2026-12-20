/**
 * Snow → Weather: the weather in detail at the business's own shop, or at a snow customer picked
 * there, in a popup over the Snow page, laid out the
 * way phone weather apps are: a sky the color of the weather with the temperature large on it, then
 * cards for the hours, the snow piling up, the days ahead, and the wind and cold, each arriving a
 * beat after the last. What a plow run is planned by comes first: the snow from 6pm today through
 * tomorrow, which the alerts go by, against the customer's trigger (the shop has none). On a phone it's a sheet from the
 * bottom of the screen, a column of the same cards.
 *
 * The forecast comes through the API (GET /api/snow/weather, PlaceWeather), from whichever source
 * the business chose, and the popup credits it. The weather pictures are Meteocons
 * (assets/weather/README.md).
 */
import { type PlaceWeather, type Sky } from "@crewtavo/core/weather";
import { useQuery } from "@tanstack/react-query";
import { useState, type CSSProperties, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Area, AreaChart, CartesianGrid, ReferenceLine, XAxis, YAxis } from "recharts";
import { CHART_MOTION, ChartContainer, ChartTooltip, ChartTooltipContent } from "@/components/ui/Chart";
import { Icon, type IconName } from "@/components/ui/Icon";
import { Dialog } from "@/components/ui/Dialog";
import { Menu, type MenuEntry } from "@/components/ui/Menu";
import { Skeleton } from "@/components/ui/Skeleton";
import { ErrorState } from "@/components/ui/States";
import { api } from "@/lib/api";
import { addDaysIso, addressLine, clockText, dateLocale, formatDay } from "@/lib/format";
import { shopPlace } from "@/lib/maps";
import { useSession } from "@/lib/session";
import { customer, inches, located, type Site } from "./snowData";
import styles from "./SnowWeather.module.css";
import { msg, T, t } from "@/lib/i18n";

export type Weather = PlaceWeather & { tomorrow: string; snow_by_tomorrow_in: number | null };
type Hour = PlaceWeather["hours"][number];

const MOVING = import.meta.glob<string>("../../assets/weather/animated/*.svg", { eager: true, query: "?url", import: "default" });
const STILL = import.meta.glob<string>("../../assets/weather/static/*.svg", { eager: true, query: "?url", import: "default" });

/** Each sky in words, its picture by day and (where the night has its own) by night, and which backdrop it gets. */
export const SKY: Record<Sky, { label: string; art: string; night?: string; backdrop: keyof typeof BACKDROPS }> = {
  clear: { label: msg("Clear", "sky"), art: "clear-day", night: "clear-night", backdrop: "clear" },
  partly_cloudy: { label: msg("Partly cloudy"), art: "partly-cloudy-day", night: "partly-cloudy-night", backdrop: "clear" },
  cloudy: { label: msg("Cloudy"), art: "overcast", backdrop: "cloudy" },
  fog: { label: msg("Fog"), art: "fog", backdrop: "fog" },
  drizzle: { label: msg("Drizzle"), art: "drizzle", backdrop: "rain" },
  rain: { label: msg("Rain"), art: "rain", backdrop: "rain" },
  freezing_rain: { label: msg("Freezing rain"), art: "sleet", backdrop: "snow" },
  snow: { label: msg("Snow"), art: "snow", backdrop: "snow" },
  storm: { label: msg("Thunderstorms"), art: "thunderstorms", backdrop: "storm" },
};
/**
 * The sky's colors by day and by night: top, bottom, and a glow in one corner that gives it some
 * depth. White type reads on all of them (4.5:1 or better, the glow included).
 */
export const BACKDROPS = {
  clear: { day: ["#1c5aa6", "#3378c4", "rgba(255, 255, 255, 0.1)"], night: ["#0b1440", "#2a3a80", "rgba(120, 150, 255, 0.22)"] },
  cloudy: { day: ["#44586f", "#5f758c", "rgba(255, 255, 255, 0.08)"], night: ["#1a2542", "#3a4c70", "rgba(130, 160, 235, 0.2)"] },
  snow: { day: ["#40587a", "#5d7898", "rgba(255, 255, 255, 0.08)"], night: ["#16264a", "#42598a", "rgba(150, 180, 255, 0.2)"] },
  rain: { day: ["#324a63", "#4f6a84", "rgba(255, 255, 255, 0.08)"], night: ["#141f33", "#31466a", "rgba(120, 150, 220, 0.18)"] },
  fog: { day: ["#4d5964", "#6a7682", "rgba(255, 255, 255, 0.06)"], night: ["#1c2229", "#3d4853", "rgba(180, 190, 200, 0.14)"] },
  storm: { day: ["#23263b", "#4a4f6c", "rgba(150, 140, 220, 0.18)"], night: ["#23263b", "#4a4f6c", "rgba(150, 140, 220, 0.18)"] },
} as const;
// A day's temperatures run cold to warm through freezing, the one that matters for snow and ice.
const COLD = "#6db6ff";
const FREEZING = "#eaf2fa";
const WARM = "#ffb54a";
const COMPASS = [msg("north", "wind"), msg("northeast", "wind"), msg("east", "wind"), msg("southeast", "wind"), msg("south", "wind"), msg("southwest", "wind"), msg("west", "wind"), msg("northwest", "wind")];
const windDirection = (degrees: number) => t(COMPASS[Math.round(degrees / 45) % 8]);

const skyLabel = (sky: Sky, night = false) => (sky === "clear" && !night ? t("Sunny") : t(SKY[sky].label));
const deg = (n: number | null) => (n == null ? "—" : `${Math.round(n)}°`);
const mph = (n: number | null) => (n == null ? "—" : `${Math.round(n)} mph`);
const hourOf = (time: string) => Number(time.slice(11, 13));
export const hourLabel = (time: string) => clockText(hourOf(time));
const dayLabel = (date: string) => new Date(`${date.slice(0, 10)}T12:00:00`).toLocaleDateString(dateLocale(), { weekday: "short" });
export const when = (h: Hour) => `${dayLabel(h.time)} ${hourLabel(h.time)}`;
/** The same time as words a sentence can place its own article and preposition around: Spanish reads "martes a las 7 p.m." after "del" or "el", so its weekday is written out. */
export const whenInSentence = (h: Hour) => {
  const day = t.locale === "en" ? dayLabel(h.time) : new Date(`${h.time.slice(0, 10)}T12:00:00`).toLocaleDateString("es-US", { weekday: "long" });
  return t("{day} {time}", { day, time: hourLabel(h.time), context: "snow" });
};
const sum = (numbers: number[]) => numbers.reduce((total, n) => total + n, 0);
/** The one with the most of something, or undefined for none. */
const most = <T,>(rows: T[], of: (row: T) => number | null) => rows.reduce<T | undefined>((best, row) => ((of(row) ?? -Infinity) > (best ? of(best) ?? -Infinity : -Infinity) ? row : best), undefined);

/** The sky as a picture. `moving` for the one large one; the many small ones stay still, as does it for someone who asked for less motion. */
export function SkyArt({ sky, night, size, moving, label }: { sky: Sky; night?: boolean; size: number; moving?: boolean; label?: string }) {
  const name = (night && SKY[sky].night) || SKY[sky].art;
  const still = STILL[`../../assets/weather/static/${name}.svg`];
  if (!moving) return <img src={still} width={size} height={size} alt={label ?? ""} loading="lazy" />;
  return (
    <picture>
      <source srcSet={still} media="(prefers-reduced-motion: reduce)" />
      <img src={MOVING[`../../assets/weather/animated/${name}.svg`]} width={size} height={size} alt={label ?? ""} />
    </picture>
  );
}

function Card({ icon, title, children, className }: { icon: IconName; title: string; children: ReactNode; className?: string }) {
  return (
    <section className={`${styles.glass}${className ? ` ${className}` : ""}`}>
      <h2 className={styles.head}><Icon name={icon} size={14} />{title}</h2>
      {children}
    </section>
  );
}

/** Where the forecasts come from, by source, for the credit under the sky. */
export const SOURCE_LINKS = { open_meteo: "https://open-meteo.com/", open_meteo_commercial: "https://open-meteo.com/", nws: "https://www.weather.gov/" } as const;
/** A forecast source's name in the reader's language; English keeps the shared label exactly. */
export const weatherSourceLabel = (source: keyof typeof SOURCE_LINKS) => (source === "nws" ? t("US National Weather Service") : source === "open_meteo" ? t("Open-Meteo (non-commercial)") : t("Open-Meteo (commercial)"));

/** In place of a job: the business's own shop (Settings → Company). */
export const SHOP = "shop";
/** Whether the shop is on the map, so its weather can be had. */
export const hasShop = (company: Parameters<typeof shopPlace>[0]) => shopPlace(company)?.lat != null;
/** The weather at `place`, a job's or the shop's (GET /api/snow/weather), kept under one key wherever it's shown. */
export const weatherQuery = (companyId: string, place: string | null) => ({
  enabled: Boolean(place),
  queryKey: ["snow", companyId, "weather", place],
  staleTime: 15 * 60_000,
  queryFn: () => api.get<Weather>(place === SHOP ? "/snow/weather" : `/snow/weather?job=${place}`),
});

/**
 * The weather at the shop, or at one of the snow customers (`place`: its job, or SHOP), with the
 * others a pick away. With no shop on the map it's a customer's.
 */
export function WeatherDialog({ sites, place, onPick, onClose }: { sites: Site[]; place: string; onPick: (place: string) => void; onClose: () => void }) {
  const { company } = useSession();
  const shop = hasShop(company) ? shopPlace(company) : null;
  const places = sites.filter(located).sort((a, b) => customer(a).localeCompare(customer(b)));
  const site = places.find((s) => s.job_id === place) ?? (shop ? undefined : places[0]);
  const at = site ? site.job_id : shop ? SHOP : null;
  const weather = useQuery(weatherQuery(company.id, at));
  const w = weather.data;
  const backdrop = w ? BACKDROPS[SKY[w.now.sky].backdrop][w.now.night ? "night" : "day"] : null;
  return (
    <Dialog open onClose={onClose} title={t("Weather")} size="xl" focusField={false} className={styles.dialog}>
      <div className={styles.body}>
        {places.length + (shop ? 1 : 0) > 1 && <PlacePicker shop={Boolean(shop)} places={places} at={at} onPick={onPick} />}
        {!at ? (
          <p className="muted">{t("The weather is shown at your shop, once its address is in Settings → Company, and at a snow customer's property, once its address is on the map.")}</p>
        ) : weather.error && !w ? (
          <ErrorState error={weather.error} onRetry={() => weather.refetch()} />
        ) : !w || !backdrop ? (
          <div className={styles.loading}><Skeleton width="40%" /><Skeleton width="70%" /><Skeleton width="55%" /></div>
        ) : (
          <>
            {/* Keyed by the place, so picking another plays the arrival again. */}
            <div key={at} className={styles.sky} style={{ "--sky-top": backdrop[0], "--sky-bottom": backdrop[1], "--sky-glow": backdrop[2] } as CSSProperties}>
              <Now w={w} name={site ? customer(site) : t("Your shop")} address={addressLine(site ? site.job.property : { line1: shop?.line1, city: shop?.city })} />
              <SnowComing w={w} trigger={site ? Number(site.trigger_in) : null} jobId={site?.job_id} />
              <div className={styles.columns}>
                <div className={styles.stack}>
                  <Hours w={w} />
                  <PilingUp w={w} trigger={site ? Number(site.trigger_in) : null} />
                </div>
                <Days w={w} />
              </div>
              <Tiles w={w} />
            </div>
            <p className="muted small" style={{ textAlign: "center", margin: 0 }}>
              <T text="Forecast by <source>{name}</source>, checked again every 15 minutes while this is open. Weather pictures by <icons>Meteocons</icons>." source={(inner) => <a href={SOURCE_LINKS[w.source]} target="_blank" rel="noreferrer">{inner}</a>} name={weatherSourceLabel(w.source)} icons={(inner) => <a href="https://meteocons.com/" target="_blank" rel="noreferrer">{inner}</a>} />
            </p>
          </>
        )}
      </div>
    </Dialog>
  );
}

/**
 * Whose weather: a quiet button with the place's name, opening a menu of the shop and each snow
 * customer with a check by the one shown (a sheet on a phone), and a search once there are many.
 */
function PlacePicker({ shop, places, at, onPick }: { shop: boolean; places: Site[]; at: string | null; onPick: (place: string) => void }) {
  const [query, setQuery] = useState("");
  const site = places.find((s) => s.job_id === at);
  const shopName = t("Your shop");
  const current = site ? customer(site) : shopName;
  const q = query.trim().toLowerCase();
  const found = places.filter((s) => !q || `${customer(s)} ${s.job.property?.city ?? ""}`.toLowerCase().includes(q));
  const many = places.length > 8;
  const items: MenuEntry[] = [
    ...(shop && (!q || shopName.toLowerCase().includes(q)) ? [{ label: shopName, icon: "home" as const, checked: at === SHOP, onSelect: () => onPick(SHOP) }, ...(found.length ? [{ separator: true as const }] : [])] : []),
    ...found.map((s) => ({ label: customer(s), description: s.job.property?.city ?? undefined, icon: "pin" as const, checked: s.job_id === at, onSelect: () => onPick(s.job_id) })),
  ];
  return (
    <Menu
      items={items}
      label={t("Whose weather: {place}", { place: current })}
      title={t("Whose weather")}
      align="start"
      triggerClassName={`btn btn-ghost ${styles.picker}`}
      trigger={<><Icon name={site ? "pin" : "home"} size={16} /><span>{current}</span><Icon name="chevronDown" size={14} /></>}
      search={many ? { value: query, onChange: setQuery, placeholder: t("Find a customer") } : undefined}
    />
  );
}

/** What it's doing now, large. */
function Now({ w, name, address }: { w: Weather; name: string; address: string }) {
  const today = w.days[0];
  const highLow = today
    ? t("H:{high}  L:{low}  ·  Feels like {feels}", { high: deg(today.temp_max_f), low: deg(today.temp_min_f), feels: deg(w.now.feels_f) })
    : t("Feels like {feels}", { feels: deg(w.now.feels_f) });
  return (
    <div className={styles.hero}>
      <div className={styles.place}>{name}</div>
      {address && <div className={styles.address}>{address}</div>}
      <div className={styles.reading}>
        <SkyArt sky={w.now.sky} night={w.now.night} size={104} moving />
        <span className={styles.temp}>{deg(w.now.temp_f)}</span>
      </div>
      <div className={styles.condition}>{skyLabel(w.now.sky, w.now.night)}</div>
      <div className={styles.highLow}>{highLow}</div>
    </div>
  );
}

/** The number the alerts go by, as a bar that reaches the customer's trigger or doesn't. The shop has no trigger (null), so no bar. */
function SnowComing({ w, trigger, jobId }: { w: Weather; trigger: number | null; jobId?: string }) {
  const coming = w.snow_by_tomorrow_in;
  // Today's snow, counted the same way (from 6pm last night): a storm that's here now was
  // yesterday's "by tomorrow night". Today is the business's, as tomorrow is.
  const today = w.snow_by_day[addDaysIso(w.tomorrow, -1)] ?? 0;
  const reached = trigger != null && coming != null && coming >= trigger;
  // Room past the trigger, so a bar that reaches it visibly passes the line.
  const full = Math.max((trigger ?? 0) * 1.6, (coming ?? 0) * 1.15, 0.5);
  return (
    <section className={`${styles.glass} ${styles.snow}`}>
      <div>
        <div className={styles.kicker}><Icon name="snow" size={14} />{t("Snow by tomorrow night")}</div>
        <div className={styles.amount}>{coming == null ? "—" : inches(coming)}</div>
        <div className={styles.note}>{t("6pm today through {day}", { day: formatDay(`${w.tomorrow}T12:00:00`) })}</div>
        {(today >= 0.05 || Boolean(w.now.snow_depth_in)) && (
          <div className={styles.note}>{[today >= 0.05 && t("Today's snow: {depth}", { depth: inches(today) }), w.now.snow_depth_in ? t("about {depth} on the ground now", { depth: inches(w.now.snow_depth_in) }) : null].filter(Boolean).join(" · ")}</div>
        )}
      </div>
      {trigger != null && (
      <div>
        <div className={styles.gauge} role="img" aria-label={coming == null ? t("No forecast") : t("{forecast} forecast against a trigger of {trigger}", { forecast: inches(coming), trigger: inches(trigger) })}>
          {coming != null && coming > 0 && <span className={styles.gaugeFill} data-reached={reached || undefined} style={{ width: `${Math.min(100, (coming / full) * 100)}%` }} />}
          <span className={styles.gaugeMark} style={{ left: `${(trigger / full) * 100}%` }} />
        </div>
        <div className={styles.gaugeText}>
          <span className={styles.verdict}>{coming == null ? t("No forecast right now") : reached ? t("Reaches the trigger: the crew is told") : t("{short} under the trigger", { short: inches(trigger - coming) })}</span>
          <span><T text="Trigger {depth} · <link>Change</link>" depth={inches(trigger)} link={(inner) => <Link to={`/snow?edit=${jobId}`} replace>{inner}</Link>} /></span>
        </div>
      </div>
      )}
    </section>
  );
}

/** The next 48 hours' snow in a sentence: when it starts, when it's heaviest, and how much by when. */
export function snowStory(hours: Hour[]): string {
  const snowy = hours.filter((h) => h.snow_in > 0);
  const hardest = most(snowy, (h) => h.snow_in);
  if (!snowy.length || !hardest) return t("No snow in the next 48 hours.");
  return snowy[0] === hours[0]
    ? t("Snow is falling now, heaviest around {heaviest} at {rate} an hour. About {total} by {end}.", { heaviest: whenInSentence(hardest), rate: inches(hardest.snow_in), total: inches(sum(snowy.map((h) => h.snow_in))), end: whenInSentence(snowy[snowy.length - 1]!) })
    : t("Snow starts around {start}, heaviest around {heaviest} at {rate} an hour. About {total} by {end}.", { start: whenInSentence(snowy[0]!), heaviest: whenInSentence(hardest), rate: inches(hardest.snow_in), total: inches(sum(snowy.map((h) => h.snow_in))), end: whenInSentence(snowy[snowy.length - 1]!) });
}

/** The next 48 hours in a row to scroll through: the sky, the snow that hour and the temperature. */
function Hours({ w }: { w: Weather }) {
  return (
    <Card icon="clock" title={t("Hourly forecast")}>
      <p className={styles.summary}>{snowStory(w.hours)}</p>
      <div className={styles.hours} role="list">
        {w.hours.map((h, i) => {
          const falling = h.snow_in >= 0.05 ? inches(h.snow_in) : "";
          const label = falling
            ? i === 0
              ? t("Now: {temp}, {sky}, {falling} of snow", { temp: deg(h.temp_f), sky: skyLabel(h.sky, h.night), falling })
              : t("{time}: {temp}, {sky}, {falling} of snow", { time: when(h), temp: deg(h.temp_f), sky: skyLabel(h.sky, h.night), falling })
            : i === 0
              ? t("Now: {temp}, {sky}", { temp: deg(h.temp_f), sky: skyLabel(h.sky, h.night) })
              : t("{time}: {temp}, {sky}", { time: when(h), temp: deg(h.temp_f), sky: skyLabel(h.sky, h.night) });
          return (
            <div key={h.time} role="listitem" className={styles.hour} data-new-day={(i > 0 && hourOf(h.time) === 0) || undefined} aria-label={label}>
              <span className={styles.when}>{i === 0 ? t("Now") : hourOf(h.time) === 0 ? dayLabel(h.time) : hourLabel(h.time)}</span>
              <SkyArt sky={h.sky} night={h.night} size={36} />
              <span className={styles.falling}>{falling}</span>
              <span className={styles.hourTemp}>{deg(h.temp_f)}</span>
            </div>
          );
        })}
      </div>
    </Card>
  );
}

/** The snow adding up from now, hour by hour, with the trigger (a customer's) as a line it crosses or stays under. */
function PilingUp({ w, trigger }: { w: Weather; trigger: number | null }) {
  let total = 0;
  const data = w.hours.map((h, i) => {
    total += h.snow_in;
    return { at: i === 0 ? t("Now") : when(h), words: i === 0 ? t("Now") : whenInSentence(h), now: i === 0, total: Math.round(total * 100) / 100 };
  });
  const crossed = trigger == null ? undefined : data.find((d) => d.total >= trigger);
  const top = Math.ceil(Math.max(total, trigger ?? 0) * 1.2 * 2) / 2;
  if (total <= 0) return null;
  return (
    <Card icon="snow" title={t("Snow piling up")}>
      <p className={styles.summary}>
        {trigger == null
          ? t("From now, {total} in 48 hours.", { total: inches(total) })
          : crossed
            ? crossed.now
              ? t("From now, it passes the {trigger} trigger right away and reaches {total} in 48 hours.", { trigger: inches(trigger), total: inches(total) })
              : t("From now, it passes the {trigger} trigger around {time} and reaches {total} in 48 hours.", { trigger: inches(trigger), time: crossed.words, total: inches(total) })
            : t("From now, {total} in 48 hours: under the {trigger} trigger.", { total: inches(total), trigger: inches(trigger) })}
      </p>
      <div className={styles.chart}>
        <ChartContainer config={{ total: { label: t("Snow since now"), color: "#fff" } }} label={trigger == null ? t("Snow adding up over the next 48 hours") : t("Snow adding up over the next 48 hours, against the trigger")} height={190}>
          <AreaChart data={data} margin={{ top: 14, right: 0, bottom: 0, left: 4 }}>
            <CartesianGrid vertical={false} />
            <XAxis dataKey="at" tickLine={false} axisLine={false} tickMargin={8} interval="preserveStartEnd" minTickGap={28} />
            <YAxis orientation="right" width={48} tickLine={false} axisLine={false} tickMargin={8} tickCount={4} domain={[0, top]} tickFormatter={(n: number) => (t.locale === "en" ? `${n} in` : inches(n))} />
            <ChartTooltip cursor={{ stroke: "rgba(255, 255, 255, 0.5)" }} isAnimationActive={false} content={<ChartTooltipContent labelKey="at" format={inches} indicator="line" />} />
            {trigger != null && <ReferenceLine y={trigger} stroke="#ffcf70" strokeWidth={2} strokeDasharray="5 5" label={{ value: t("Trigger {depth}", { depth: inches(trigger) }), position: "insideBottomLeft", fill: "rgba(255, 255, 255, 0.9)", fontSize: 11, fontWeight: 700 }} />}
            <Area type="monotone" dataKey="total" stroke="var(--color-total)" strokeWidth={2} fill="var(--color-total)" fillOpacity={0.14} dot={false} activeDot={{ r: 4, stroke: "rgba(8, 15, 30, 0.6)", strokeWidth: 2 }} {...CHART_MOTION} />
          </AreaChart>
        </ChartContainer>
      </div>
    </Card>
  );
}

/** Day by day: its sky, its snow, and its low and high on one scale for the whole stretch. */
function Days({ w }: { w: Weather }) {
  const lo = Math.min(...w.days.flatMap((d) => (d.temp_min_f == null ? [] : [d.temp_min_f])));
  const hi = Math.max(...w.days.flatMap((d) => (d.temp_max_f == null ? [] : [d.temp_max_f])));
  const at = (temp: number) => (hi > lo ? Math.min(100, Math.max(0, ((temp - lo) / (hi - lo)) * 100)) : 50);
  const colors = lo >= 32 ? `linear-gradient(90deg, ${FREEZING}, ${WARM})` : hi <= 32 ? `linear-gradient(90deg, ${COLD}, ${FREEZING})` : `linear-gradient(90deg, ${COLD}, ${FREEZING} ${at(32)}%, ${WARM})`;
  return (
    <Card icon="calendar" title={t("{count}-day forecast", { count: w.days.length })}>
      <div role="list">
        {w.days.map((d, i) => (
          <div key={d.date} role="listitem" className={styles.day}>
            <span>{i === 0 ? t("Today") : dayLabel(d.date)}</span>
            <SkyArt sky={d.sky} size={32} label={skyLabel(d.sky)} />
            <span className={styles.daySnow}>{d.snow_in > 0 ? inches(d.snow_in) : ""}</span>
            <span className={styles.low}>{deg(d.temp_min_f)}</span>
            <span className={styles.track} aria-hidden="true">
              {d.temp_min_f != null && d.temp_max_f != null && <span className={styles.span} style={{ background: colors, clipPath: `inset(0 ${100 - at(d.temp_max_f)}% 0 ${at(d.temp_min_f)}% round 999px)` }} />}
              {i === 0 && w.now.temp_f != null && <span className={styles.nowDot} style={{ left: `${at(w.now.temp_f)}%` }} />}
            </span>
            <span className={styles.high}>{deg(d.temp_max_f)}</span>
          </div>
        ))}
      </div>
    </Card>
  );
}

/** The wind, the cold and the long view, a tile each. */
function Tiles({ w }: { w: Weather }) {
  const day = w.hours.slice(0, 24);
  const gust = most(day, (h) => h.gust_mph);
  const freezing = day.filter((h) => h.temp_f != null && h.temp_f <= 32).length;
  const coldest = most(day, (h) => (h.temp_f == null ? null : -h.temp_f));
  const total = sum(w.days.map((d) => d.snow_in));
  const biggest = most(w.days, (d) => d.snow_in);
  const from = w.now.wind_from_deg;
  const chill = w.now.feels_f != null && w.now.temp_f != null ? w.now.feels_f - w.now.temp_f : 0;
  return (
    <div className={styles.tiles}>
      <Card icon="wind" title={t("Wind")} className={styles.tile}>
        <div className={styles.windRow}>
          <div className={styles.tileValue}>{mph(w.now.wind_mph)}</div>
          {from != null && (
            <div className={styles.compass} role="img" aria-label={t("From the {direction}", { direction: windDirection(from) })}>
              {/* The arrow points the way the wind is going. */}
              <span className={styles.needle} style={{ transform: `rotate(${(from + 180) % 360}deg)` }}><svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2l6 18-6-4.5L6 20z" fill="currentColor" /></svg></span>
            </div>
          )}
        </div>
        <div className={styles.tileNote}>{from != null && gust?.gust_mph != null
          ? t("From the {direction}. Gusts to {speed} around {time}.", { direction: windDirection(from), speed: mph(gust.gust_mph), time: hourLabel(gust.time) })
          : from != null
            ? t("From the {direction}.", { direction: windDirection(from) })
            : gust?.gust_mph != null
              ? t("Gusts to {speed} around {time}.", { speed: mph(gust.gust_mph), time: hourLabel(gust.time) })
              : ""}</div>
      </Card>
      <Card icon="thermometer" title={t("Feels like")} className={styles.tile}>
        <div className={styles.tileValue}>{deg(w.now.feels_f)}</div>
        <div className={styles.tileNote}>{chill <= -3 ? t("The wind makes it feel colder.") : chill >= 3 ? t("It feels warmer than it is.") : t("About what the thermometer says.")}</div>
      </Card>
      <Card icon="snow" title={t("Freezing")} className={styles.tile}>
        <div className={styles.tileValue}>{t.plural(freezing, { one: "{count} hour", other: "{count} hours" })}</div>
        <div className={styles.tileNote}>{[t("Of the next {count}, at or below 32°.", { count: day.length }), coldest ? t("Coldest {temp} around {time}.", { temp: deg(coldest.temp_f), time: hourLabel(coldest.time) }) : null].filter(Boolean).join(" ")}</div>
      </Card>
      <Card icon="cloudSnow" title={t("{count}-day snow", { count: w.days.length })} className={styles.tile}>
        <div className={styles.tileValue}>{inches(total)}</div>
        <div className={styles.tileNote}>{biggest && biggest.snow_in > 0 ? t("Most on {day}: {depth}.", { day: formatDay(`${biggest.date}T12:00:00`), depth: inches(biggest.snow_in) }) : t("None expected.")}</div>
      </Card>
    </div>
  );
}
