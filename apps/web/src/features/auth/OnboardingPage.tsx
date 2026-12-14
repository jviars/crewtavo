/**
 * Setting up the business, one question at a time (Onboard-3 to 5b on the design canvas): its name,
 * with the country, time zone and currency it starts with (and, while people may choose one, the
 * language: the owner's own and the one their clients' side starts in); its trade, whose preset sets up services,
 * forms and SOP categories; then the Crewtavo Terms (features/legal/License.tsx). Beside each, the
 * business's first quote as its clients will see it fills in as they answer (QuotePreview). Creating
 * it ticks off each part, then Railway's steps on Railway, or setup's last screen (SetupDone).
 */
import { countryChoices, countryFor, countryName, currencyForCountry } from "@crewtavo/core/countries";
import type { TradePreset } from "@crewtavo/core/presets";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Field, FormError } from "@/components/ui/Field";
import { Icon, type IconName } from "@/components/ui/Icon";
import { ErrorState } from "@/components/ui/States";
import { SpanishBetaLine, languageOption } from "@/components/SpanishBeta";
import { AGREE_TEXT, TERMS_POINTS, TERMS_REQUIRED, TERMS_VERSION, TermsText } from "@/features/legal/License";
import { PhoneQuote, QuoteWindow, TradeCounts, usePresetDetails } from "@/features/setup/QuotePreview";
import { SetupDone } from "@/features/setup/SetupDone";
import { SetupFrame, SetupTitle } from "@/features/setup/SetupFrame";
import { stepAfterTerms, useSetupSteps } from "@/features/setup/SetupProgress";
import { api } from "@/lib/api";
import { CURRENCIES, timeZoneChoices } from "@/lib/format";
import { T, getLocale, languageChoice, t, type Locale } from "@/lib/i18n";
import { LOCALES } from "@crewtavo/core/i18n";
import { USAGE_REPORTS_DOCS } from "@crewtavo/core/usageReport";
import o from "@/features/setup/Onboard.module.css";

interface PresetSummary { id: string; name: string; description: string }
type Step = 1 | 2 | 3;

/**
 * What creating the business sends (POST /companies). The language goes only while people may
 * choose one: it's the owner's own (their screens follow once the business is made) and the one the
 * booking form, Client Hub, documents and emails start in.
 */
export function companyBody(a: { name: string; preset: string; timezone: string; currency: string; country: string; terms: string; reports: boolean; language: Locale }) {
  return {
    name: a.name.trim(), trade_preset: a.preset, timezone: a.timezone, currency: a.currency, country: a.country, terms_version: a.terms, usage_reports: a.reports,
    ...(languageChoice() && { locale: a.language }),
  };
}

/**
 * The trades that match what was typed. A typed word matches a word of the trade's name or
 * description that starts like it (all but its last three letters, and at least four), so "plumber"
 * finds Plumbing and "electrician" Electrical. Only the trades matching the most words stay, so
 * "pool cleaning" is Pool, not Cleaning. Nothing typed keeps them all.
 */
export function searchTrades<T extends { name: string; description: string }>(trades: readonly T[], query: string): T[] {
  const words = (text: string) => text.toLocaleLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const typed = words(query).map((w) => w.slice(0, Math.max(4, w.length - 3)));
  if (!typed.length) return [...trades];
  const scores = trades.map((t) => {
    const own = words(`${t.name} ${t.description}`);
    return typed.filter((w) => own.some((o) => o.startsWith(w))).length;
  });
  const best = Math.max(...scores);
  return best ? trades.filter((_, i) => scores[i] === best) : [];
}

/** The currency a business in this time zone most likely charges in, of the ones Crewtavo offers; US dollars otherwise. */
export const currencyFor = (timeZone: string): string => currencyForCountry(countryFor(timeZone));

/** "Eastern time (New York)": what the zone's called, and the city it's named for. */
export function zoneLabel(zone: string): string {
  const city = zone.split("/").pop()!.replace(/_/g, " ");
  let name = "";
  try {
    name = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "longGeneric" }).formatToParts(new Date()).find((p) => p.type === "timeZoneName")?.value ?? "";
  } catch {
    // An old browser without generic names: the city alone.
  }
  return name && !name.startsWith("GMT") && name !== city ? `${name.replace(/ Time$/, " time")} (${city})` : city;
}

/** "US dollars", "Euros", "South African rand". */
const currencyLabel = (code: string) => {
  const name = CURRENCIES.find((c) => c.code === code)?.name ?? code;
  return name.endsWith("rand") ? name : `${name}s`;
};

/** A trade's own picture, on its tile. */
const TRADE_ICONS: Record<string, IconName> = {
  general: "apps", cleaning: "sparkle", electrical: "bolt", handyman: "wrench", hvac: "thermometer", landscaping: "tree",
  lawn_exterior: "plant", paving: "paving", pest_control: "bug", plumbing: "drop", pool_service: "waves", roofing_exteriors: "roofing",
};

/** "21 services and 11 price formulas", "2 checklists and 2 forms": how many of a kind, in words. */
const and = (parts: string[]) => (parts.length > 1 ? t("{list} and {last}", { list: parts.slice(0, -1).join(", "), last: parts.at(-1)! }) : parts[0] ?? "");

/** The parts of a new business, in the order they're made, each ticked off in turn. */
function buildParts(p: TradePreset | undefined, where: string) {
  if (!p) return [{ label: t("Your business"), note: where }, { label: t("Your services and prices") }, { label: t("Checklists and forms") }];
  return [
    { label: t("Your business"), note: where },
    { label: and([t.plural(p.services.length, { one: "{count} service", other: "{count} services" }), ...(p.formulas.length ? [t.plural(p.formulas.length, { one: "{count} price formula", other: "{count} price formulas" })] : [])]) },
    ...(p.packages?.length ? [{ label: t.plural(p.packages.length, { one: "{count} roof package", other: "{count} roof packages" }) }] : []),
    ...(p.checklists.length || p.intake_forms.length ? [{ label: and([...(p.checklists.length ? [t.plural(p.checklists.length, { one: "{count} checklist", other: "{count} checklists" })] : []), ...(p.intake_forms.length ? [t.plural(p.intake_forms.length, { one: "{count} form", other: "{count} forms" })] : [])]) }] : []),
    ...(p.weather_rules.length ? [{ label: t.plural(p.weather_rules.length, { one: "{count} weather rule", other: "{count} weather rules" }) }] : []),
  ];
}

/** "Starts with 21 services, checklists and forms": what the trade brings, in a sentence. */
function startsWith(p: TradePreset) {
  const services = <b>{t.plural(p.services.length, { one: "{count} service", other: "{count} services" })}</b>;
  if (p.checklists.length > 0 && p.intake_forms.length > 0) return <T text="Starts with {services}, checklists and forms" services={services} />;
  if (p.checklists.length > 0) return <T text="Starts with {services}, checklists" services={services} />;
  if (p.intake_forms.length > 0) return <T text="Starts with {services} and forms" services={services} />;
  return <T text="Starts with {services}" services={services} />;
}

/** "Eastern time": a zone's name without its city, for the line under the business's name. */
const zoneShort = (zone: string) => zoneLabel(zone).replace(/ \(.*\)$/, "");

/**
 * `ownerName` signs the sample quote. `onSignOut` is the session's, which leaves nothing of theirs
 * on the phone.
 */
export function OnboardingPage({ onCreated, onSignOut, ownerName = "" }: { onCreated: () => void; onSignOut: () => void; ownerName?: string }) {
  const presets = useQuery({ queryKey: ["presets"], queryFn: () => api.get<PresetSummary[]>("/presets") });
  const details = usePresetDetails();
  const steps = useSetupSteps();
  const [step, setStep] = useState<Step>(1);
  const [name, setName] = useState("");
  const [preset, setPreset] = useState("general");
  const [search, setSearch] = useState("");
  const [timezone, setTimezone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone || "America/New_York");
  const [country, setCountry] = useState(() => countryFor(timezone));
  const [currency, setCurrency] = useState(() => currencyFor(timezone));
  // The language the app is in already: picked on the sign-in page, or kept from before.
  const [language, setLanguage] = useState<Locale>(() => getLocale());
  const countries = useMemo(() => countryChoices(), []);
  // A country picked brings its currency, unless the currency was changed by hand; a time zone
  // picked brings its country the same way.
  const pickCountry = (next: string) => {
    if (currency === currencyForCountry(country)) setCurrency(currencyForCountry(next));
    setCountry(next);
  };
  const pickZone = (next: string) => {
    if (country === countryFor(timezone)) pickCountry(countryFor(next));
    setTimezone(next);
  };
  const [changing, setChanging] = useState(false);
  const [named, setNamed] = useState(false);
  const [agreed, setAgreed] = useState(false);
  // The anonymous daily usage report and error reports (packages/core/src/usageReport.ts): on unless they untick it.
  const [reports, setReports] = useState(true);
  const [touched, setTouched] = useState(false);
  // Made: each part then ticks off in turn before moving on.
  const [made, setMade] = useState(false);
  const [built, setBuilt] = useState(0);
  // Off Railway, setup ends here: "is ready" and what to do first, before Home.
  const [ready, setReady] = useState(false);
  const zones = useMemo(() => timeZoneChoices(timezone), [timezone]);
  const heading = useRef<HTMLHeadingElement>(null);
  const zonePicker = useRef<HTMLSelectElement>(null);
  const moved = useRef(false);
  const done = useRef(onCreated);
  done.current = onCreated;

  const queryClient = useQueryClient();
  const create = useMutation({
    meta: { inline: true },
    mutationFn: () => {
      if (name.trim().length < 2) throw new Error(t("Enter your business name."));
      return api.post<{ id: string }>("/companies", companyBody({ name, preset, timezone, currency, country, terms: TERMS_VERSION, reports, language }));
    },
    onSuccess: () => {
      // Whether Railway is connected is settled now (useRailwayHanded): a token that waited for the
      // business either became its connection or was dropped, and then Connect Railway is next.
      void queryClient.invalidateQueries({ queryKey: ["setup"] });
      setMade(true);
    },
  });

  const trade = presets.data?.find((p) => p.id === preset);
  const full = details?.[preset];
  const where = `${zoneShort(timezone)} · ${currencyLabel(currency)}`;
  const parts = buildParts(full, where);
  const business = name.trim();
  const owner = ownerName.trim();
  // On Railway setup goes on once the business is made: Connect Railway, or straight to the web
  // address when Railway was connected while it deployed.
  const next = stepAfterTerms(steps);

  // Change hides its own button: focus goes on to the first of the pickers it shows.
  useEffect(() => {
    if (changing) zonePicker.current?.focus();
  }, [changing]);

  // A new step is a new question: say it (the first one's field has focus already).
  useEffect(() => {
    if (moved.current) heading.current?.focus();
    moved.current = true;
  }, [step]);

  useEffect(() => {
    if (!made) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (built < parts.length && !still) {
      const timer = setTimeout(() => setBuilt((b) => b + 1), 550);
      return () => clearTimeout(timer);
    }
    if (still && built < parts.length) setBuilt(parts.length);
    const timer = setTimeout(() => (next ? done.current() : setReady(true)), 900);
    return () => clearTimeout(timer);
  }, [made, built, parts.length, next]);

  const found = searchTrades(presets.data ?? [], search);
  // General / Other and the trade picked stay in the list whatever's typed.
  const shown = presets.data?.filter((p) => p.id === "general" || p.id === preset || found.includes(p));
  const status = !search.trim() || !presets.data ? ""
    : found.length ? t.plural(found.length, { one: "{count} trade matches", other: "{count} trades match" })
    : t("No trade matches. General / Other works for any business.");

  const quote = (shownPreset: boolean, fresh = false) => (
    <QuoteWindow business={business} owner={owner} currency={currency} preset={shownPreset ? full : undefined} tradeName={shownPreset ? trade?.name : undefined} fresh={fresh} />
  );
  const live = t("a quote, as your clients see it");
  // The same three places on every step, so the quote stays put and only what changes in it moves.
  const stage = (shownPreset: boolean, opts: { fresh?: boolean; ready?: boolean; counts?: "count" | "still"; start?: number } = {}) => (
    <div className={o.stack}>
      {opts.ready ? <span className={o.ready}><Icon name="check" size={13} />{t("Ready to create")}</span> : null}
      {quote(shownPreset, opts.fresh)}
      {full && opts.counts ? <TradeCounts preset={full} counting={opts.counts === "count"} start={opts.start} /> : null}
    </div>
  );

  if (ready) {
    return <SetupDone at={steps.at(-1) ?? "terms"} business={business} owner={owner} currency={currency} presetId={preset} tradeName={trade?.name} companyId={create.data?.id} onHome={() => done.current()} onSignOut={onSignOut} />;
  }

  if (create.isPending || made) {
    const finished = made && built >= parts.length;
    return (
      <SetupFrame at="terms" made={made} step="making" live={live} stage={stage(true, { counts: "count", start: 0.6 })}>
        <div role="status">
          <SetupTitle>{t("Setting up {business}", { business })}</SetupTitle>
          <p className={o.lead}>{t("A few seconds. Crewtavo moves on by itself.")}</p>
        </div>
        <ol className={o.tasks}>
          {parts.map((part, i) => {
            const state = i < built ? "done" : i === built ? "now" : "wait";
            return (
              <li key={part.label} className={o.task} data-state={state}>
                <span className={o.st} aria-hidden="true">{state === "done" ? <span className={o.ok}><Icon name="check" size={14} bold /></span> : <span className={state === "now" ? o.spin : o.wait} />}</span>
                <span>{part.label}</span>
                {part.note && <small>{part.note}</small>}
              </li>
            );
          })}
        </ol>
        <div className={o.prog} aria-hidden="true"><i style={{ width: `${(Math.min(built, parts.length) / parts.length) * 100}%` }} /></div>
        <p className={o.after} data-on={finished || undefined}>
          {finished && <><Icon name="check" size={15} />{next === "railway" ? t("Done. Next, connect Railway.") : next === "address" ? t("Done. Next, your web address.") : t("Done.")}</>}
        </p>
      </SetupFrame>
    );
  }

  const nameProblem = named && business.length < 2 ? t("Enter your business name. It goes on your quotes and invoices.") : null;

  if (step === 1) {
    return (
      <SetupFrame at="name" step="name" onSignOut={onSignOut} live={live} stage={stage(false)} caption={t("No logo yet? Your initials stand in, and you can add one at the end.")}>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setNamed(true);
            if (business.length >= 2) setStep(2);
          }}
        >
          <SetupTitle focusRef={heading}>{t("What's your business called?")}</SetupTitle>
          <p className={o.lead}>{t("It goes on every quote, invoice and your client page.")}</p>
          <div className={o.form}>
            <Field label={t("Business name")} requiredMessage={t("Enter your business name. It goes on your quotes and invoices.")} error={nameProblem}>
              <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder={t("e.g. Ridgeline Outdoor")} required maxLength={200} autoFocus autoComplete="organization" />
            </Field>
            {!changing ? (
              <div>
                <div className={o.loc}>
                  <Icon name="globe" size={16} />
                  <span>{countryName(country)} · {zoneShort(timezone)} · {currencyLabel(currency)}</span>
                  <button type="button" className={o.linkish} onClick={() => setChanging(true)} aria-label={t("Change the country, time zone or currency")}>{t("Change")}</button>
                </div>
                <p className={o.picked}>{t("Picked from this device.")}</p>
              </div>
            ) : (
              <>
                <Field label={t("Time zone")}>
                  <select ref={zonePicker} className="select" value={timezone} onChange={(e) => pickZone(e.target.value)}>
                    {zones.map((z) => <option key={z} value={z}>{z.replace(/_/g, " ")}</option>)}
                  </select>
                </Field>
                <Field label={t("Country")}>
                  <select className="select" value={country} onChange={(e) => pickCountry(e.target.value)}>
                    {countries.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
                  </select>
                </Field>
                <Field label={t("Currency")}>
                  <select className="select" value={currency} onChange={(e) => setCurrency(e.target.value)}>
                    {CURRENCIES.map((c) => <option key={c.code} value={c.code}>{c.code} · {c.name}</option>)}
                  </select>
                </Field>
              </>
            )}
            {languageChoice() && (
              // In both languages, so someone who reads only Spanish finds it on an English page.
              <Field label={t("Language · Idioma")} hint={<>{t("Your screens, and what your clients get to start with. Change yours in Settings → Profile, theirs in Settings → Company.")}{language === "es" && <> <SpanishBetaLine /></>}</>}>
                <select className="select" value={language} onChange={(e) => setLanguage(e.target.value as Locale)}>
                  {LOCALES.map((l) => <option key={l} value={l} lang={l}>{languageOption(l)}</option>)}
                </select>
              </Field>
            )}
          </div>
          <PhoneQuote business={business} />
          <div className={o.acts}>
            <Button type="submit" variant="primary">{t("Continue")}<Icon name="arrowRight" size={18} /></Button>
          </div>
        </form>
      </SetupFrame>
    );
  }

  if (step === 2) {
    return (
      <SetupFrame
        at="trade"
        step="trade"
        back={() => setStep(1)}
        onSignOut={onSignOut}
        live={live}
        stage={stage(true, { fresh: true, counts: "count" })}
        caption={t("Starting prices from the trade. Setting your own is the first thing on Home.")}
      >
        <form onSubmit={(e) => { e.preventDefault(); setStep(3); }}>
          <SetupTitle focusRef={heading}>{t("What kind of work do you do?")}</SetupTitle>
          <p className={o.lead}>{t("Pick what most of your work is. You'll start with its services, prices, checklists and forms, and can add services from other trades later.")}</p>
          <label className={o.search}>
            <Icon name="search" size={16} />
            {/* Enter only searches; it doesn't go on. */}
            <input className="input" type="search" value={search} onChange={(e) => setSearch(e.target.value)} onKeyDown={(e) => e.key === "Enter" && e.preventDefault()} placeholder={t("Search trades, like plumbing or pool")} aria-label={t("Search trades")} maxLength={80} />
          </label>
          <span className={o.found} role="status">{status}</span>
          <fieldset className={o.trades}>
            <legend className="sr-only">{t("Trade")}</legend>
            {presets.isPending && Array.from({ length: 12 }, (_, i) => <div key={i} className={o.tradeSkel} />)}
            {presets.error && <div style={{ gridColumn: "1 / -1" }}><ErrorState compact error={presets.error} onRetry={() => presets.refetch()} /></div>}
            {shown?.map((p) => (
              <label key={p.id} className={o.trade} data-on={p.id === preset || undefined} title={p.description}>
                <input type="radio" name="preset" value={p.id} checked={p.id === preset} onChange={() => setPreset(p.id)} />
                <Icon name={TRADE_ICONS[p.id] ?? "apps"} size={18} />
                <span>{p.name}</span>
                {p.id === preset && <span className={o.tick} aria-hidden="true"><Icon name="check" size={12} bold /></span>}
              </label>
            ))}
          </fieldset>
          <div className={o.acts}>
            {full && <p className={o.sets}>{startsWith(full)}</p>}
            <Button type="submit" variant="primary" disabled={!presets.data}>{t("Continue")}<Icon name="arrowRight" size={18} /></Button>
          </div>
        </form>
      </SetupFrame>
    );
  }

  return (
    <SetupFrame
      at="terms"
      step="terms"
      back={() => setStep(2)}
      onSignOut={onSignOut}
      live={live}
      stage={stage(true, { ready: true, counts: "still" })}
      caption={t("Nothing is made until you press Create.")}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setTouched(true);
          // The box says what's missing.
          if (agreed) create.mutate();
        }}
      >
        <SetupTitle focusRef={heading}>{t("The Crewtavo Terms")}</SetupTitle>
        <p className={o.lead}>{t("The short version. The full terms are one click away.")}</p>
        <ul className={o.terms} aria-label={t("The Crewtavo Terms, in short")}>
          {TERMS_POINTS.map((p) => (
            <li key={p.head} className={o.term}>
              <span className={o.termIc} aria-hidden="true"><Icon name={p.icon} size={15} /></span>
              <b>{p.head}</b>
              <span>{p.text}</span>
            </li>
          ))}
        </ul>
        <div className={o.full}><TermsText /></div>
        <div className={o.agree}>
          <label className={o.check}>
            <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} aria-invalid={touched && !agreed ? true : undefined} aria-describedby={touched && !agreed ? "terms-error" : undefined} />
            <span>{AGREE_TEXT}</span>
          </label>
          {touched && !agreed && <span id="terms-error" className={o.err} role="alert">{TERMS_REQUIRED}</span>}
          <label className={o.check}>
            <input type="checkbox" checked={reports} onChange={(e) => setReports(e.target.checked)} />
            <span>
              {t("Send Crewtavo anonymous usage and error reports")}
              <small>
                {t("Which parts you use and what goes wrong, never your clients' details, amounts or messages. Turn it off any time in Settings.")}{" "}
                <a href={USAGE_REPORTS_DOCS} target="_blank" rel="noopener noreferrer">{t("What's in it")}</a>
              </small>
            </span>
          </label>
        </div>
        <div style={{ marginTop: 12 }}><FormError error={create.error} /></div>
        <div className={o.acts} style={{ marginTop: 14 }}>
          <Button type="submit" variant="primary" loading={create.isPending} disabled={!presets.data}>{t("Create {business}", { business })}<Icon name="arrowRight" size={18} /></Button>
        </div>
      </form>
    </SetupFrame>
  );
}
