import { TIPS_LAW_NOTE } from "@crewtavo/core/autopay";
import { businessCountry, clientAddressLabels, countryChoices, REGION_MAX } from "@crewtavo/core/countries";
import { attachesInvoicePdf, LATE_FEE_LAW_NOTE, lateFeeSettings, minimumCharge, type LateFee } from "@crewtavo/core/billing";
import { BREAK_PAY_HINTS, BREAK_PAY_LABELS, breakPay, type BreakPay } from "@crewtavo/core/breaks";
import { CLOCK_MODE_HINTS, CLOCK_MODE_LABELS, clockMode, type ClockMode } from "@crewtavo/core/clock";
import { FT_PER_M } from "@crewtavo/core/geo";
import { GEOFENCE_MODE_HINTS, GEOFENCE_MODE_LABELS, GEOFENCE_NOTE, GEOFENCE_RADIUS, geofence, geofenceRadius, type GeofenceMode } from "@crewtavo/core/geofence";
import { completesWhenVisitsDone } from "@crewtavo/core/jobBilling";
import { distanceUnit, IRS_STANDARD_RATE } from "@crewtavo/core/mileage";
import { countryTaxName, TAX_NAME_MAX, TAX_NUMBER_MAX, taxNumberLabel, taxPercent, taxRateFromPercent } from "@crewtavo/core/money";
import { regionNeeded } from "@crewtavo/core/postcards";
import { PRESETS } from "@crewtavo/core/presets";
import { PRIVACY_URL_MAX, privacyUrlTyped } from "@crewtavo/core/privacyPolicy";
import { workdays } from "@crewtavo/core/slots";
import { arrivalWindowMin } from "@crewtavo/core/time";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type FormEvent } from "react";
import { Button, useJustDone } from "@/components/ui/Button";
import { DecimalInput } from "@/components/ui/DecimalInput";
import { Field, FormChecks, FormError } from "@/components/ui/Field";
import { Section } from "@/components/ui/Section";
import { SectionSkeleton } from "@/components/ui/Skeleton";
import { ErrorState } from "@/components/ui/States";
import { api, supabase, unwrap } from "@/lib/api";
import { SpanishBetaLine, languageOption } from "@/components/SpanishBeta";
import { languageChoice, msg, t } from "@/lib/i18n";
import { clockText, CURRENCIES, timeZoneChoices, timeZoneLabel } from "@/lib/format";
import { useSession } from "@/lib/session";
import { formatPhoneTyping } from "@/lib/validate";
import { CompanyLogo } from "./CompanyLogo";
import { JobCostSettings } from "./JobCostSettings";
import { NextNumbers } from "./NextNumberSettings";
import { InvoiceEmailSettings } from "./InvoiceEmailSettings";
import { QuoteSettings } from "./QuoteSettings";
import { SaveBar, Suffix, SwitchRow, unsavedCount, unsavedNote } from "./SettingsKit";
import { loadSettings } from "@/lib/companySettings";
import { Select } from "@/components/ui/Select";
import { FIELD_PAYMENTS, fieldPayments } from "@crewtavo/core/fieldPay";
import { NumberInput } from "@/components/ui/NumberInput";

// The clock at the property's choices of how close counts as there, in meters, said in feet too.
const RADII = [100, 150, 200, 300, 400, 500];
const radiusLabel = (m: number) => t("{m} m ({ft} ft)", { m, ft: (Math.round((m * FT_PER_M) / 10) * 10).toLocaleString("en-US") });
// Monday first, as the week reads; settings.working_hours.days keeps them as 0 (Sunday) to 6.
const WEEK = [[1, msg("Mon")], [2, msg("Tue")], [3, msg("Wed")], [4, msg("Thu")], [5, msg("Fri")], [6, msg("Sat")], [0, msg("Sun")]] as const;
const BRAND_COLORS = [
  { value: "#0f2a35", name: msg("Ink") }, { value: "#3b7d23", name: msg("Green") }, { value: "#1d4ed8", name: msg("Blue") }, { value: "#b45309", name: msg("Rust") },
  { value: "#be123c", name: msg("Red") }, { value: "#6d28d9", name: msg("Purple") }, { value: "#0f766e", name: msg("Teal") }, { value: "#1f2937", name: msg("Charcoal") },
];

/** The tax rate box: "Sales tax" for a tax that's just "Tax" (in the US, as it always was), else its name ("VAT", "GST/HST"). */
const taxBoxLabel = (f: Record<string, string>) => {
  const name = f.tax_name?.trim() || countryTaxName(f.country);
  return name === "Tax" ? t("Sales tax") : name;
};
/** What the tax is called where the business works, until it says otherwise ("Tax", "VAT", "GST/HST"). */
const defaultTaxName = (country: string) => {
  const name = countryTaxName(country);
  return name === "Tax" ? t("Tax") : name;
};
/** "VAT number", "GST/HST number", or "Tax number" for a tax that's just "Tax" or "Sales tax". */
const taxNumberText = (name: string) => (taxNumberLabel(name) === "Tax number" ? t("Tax number") : t("{name} number", { name: name.trim() }));

export function CompanySettings() {
  const session = useSession();
  const { company } = session;
  // The trades' names in Spanish, loaded only for someone using it (the same file the setup preview reads).
  const [tradeName, setTradeName] = useState<((name: string) => string) | null>(null);
  useEffect(() => {
    if (t.locale !== "es") return;
    let live = true;
    void import("@crewtavo/core/presetsEs").then((m) => live && setTradeName(() => (name: string) => m.spanishText(name)));
    return () => {
      live = false;
    };
  }, []);
  const queryClient = useQueryClient();
  const details = useQuery({
    queryKey: ["company", company.id],
    queryFn: async () => {
      const [row, settings] = await Promise.all([supabase().from("companies").select("name, slug, phone, email, website, address, timezone, currency, country, trade_preset").eq("id", company.id).single(), loadSettings(company.id)]);
      return { ...unwrap(row), settings };
    },
  });
  const [f, setF] = useState<Record<string, string> | null>(null);
  // What was loaded (or last saved), to say how many changes are waiting.
  const [loaded, setLoaded] = useState<Record<string, string> | null>(null);
  useEffect(() => {
    if (!details.data || f) return;
    const d = details.data;
    const a = (d.address ?? {}) as Record<string, string>;
    const s = (d.settings ?? {}) as Record<string, any>;
    const fee = lateFeeSettings(s);
    const start: Record<string, string> = {
      name: d.name, phone: d.phone ?? "", email: d.email ?? "", website: d.website ?? "", trade: d.trade_preset,
      privacy_url: typeof s.privacy_url === "string" ? s.privacy_url : "",
      line1: a.line1 ?? "", city: a.city ?? "", region: a.region ?? "", postal_code: a.postal_code ?? "",
      timezone: d.timezone, currency: d.currency, country: businessCountry(d), locale: s.locale === "es" ? "es" : "en", payment_terms_days: String(s.payment_terms_days ?? 30), default_tax_rate: String(taxPercent(s.default_tax_rate ?? 0)),
      tax_name: typeof s.tax_name === "string" ? s.tax_name : "", tax_number: typeof s.tax_number === "string" ? s.tax_number : "",
      quote_valid_days: String(s.quote_valid_days ?? 30), hours_start: s.working_hours?.start ?? "07:00", hours_end: s.working_hours?.end ?? "18:00",
      workdays: workdays(s).join(","),
      arrival_window_min: String(arrivalWindowMin(s)),
      color: s.branding?.color ?? "#0f2a35",
      hub_tips: s.hub_tips ? "1" : "",
      attach_invoice_pdf: attachesInvoicePdf(s) ? "1" : "",
      field_payments: fieldPayments(s),
      hub_crew_photos: s.hub_crew_photos === true ? "1" : "",
      record_location: s.clock?.record_location === false ? "" : "1",
      breaks: breakPay(s),
      clock_mode: clockMode(s),
      geofence_mode: geofence(s).mode,
      geofence_radius: String(geofence(s).radius),
      // Empty: the IRS's standard rate (core mileage.ts), kept up to date with Crewtavo.
      mileage_reimburse: s.mileage?.reimburse === true ? "1" : "",
      mileage_rate: typeof s.mileage?.rate === "number" ? String(s.mileage.rate) : "",
      complete_jobs: completesWhenVisitsDone(s) ? "1" : "",
      minimum_charge: String(minimumCharge(s) ?? ""),
      late_fee: fee?.type ?? "off", late_fee_amount: fee ? String(fee.amount) : "", late_fee_days: String(fee?.grace_days ?? 7),
    };
    setF(start);
    setLoaded(start);
  }, [details.data, f]);

  const save = useMutation({
    // The button says it saved. Only an address the map couldn't find is worth a toast, since it changes how routes start.
    meta: { inline: true, success: (r: { located: boolean | null }) => (r.located === false ? t("Shop address not found on the map. Routes start from the first stop.") : null) },
    mutationFn: async () => {
      const v = f!;
      // Kept to 0.0001%, as quotes and invoices keep it (8.875% stays 8.875%).
      const tax = taxRateFromPercent(v.default_tax_rate);
      if (!(Number(v.default_tax_rate) >= 0 && tax < 1)) throw new Error(t("{name} must be between 0 and 100%.", { name: taxBoxLabel(v) }));
      if (v.hours_end <= v.hours_start) throw new Error(t("The workday has to end after it starts."));
      if (!v.workdays) throw new Error(t("Pick at least one workday."));
      if (v.website && !/^https?:\/\//.test(v.website)) v.website = `https://${v.website}`;
      const privacy = privacyUrlTyped(v.privacy_url ?? "");
      if (privacy === "invalid") throw new Error(t("Enter the link to your privacy policy as a web address, like https://example.com/privacy."));
      const minimum = Number(v.minimum_charge || 0);
      if (!(minimum >= 0 && minimum <= 1_000_000)) throw new Error(t("Enter a minimum charge of 0 or more, or leave it empty."));
      const unit = distanceUnit(v.country);
      const mileageRate = v.mileage_rate.trim() === "" ? null : Number(v.mileage_rate);
      if (mileageRate !== null && !(mileageRate >= 0 && mileageRate <= 100)) throw new Error(unit === "mi" ? t("Enter the mileage rate a mile, like 0.70.") : t("Enter the mileage rate a kilometre, like 0.70."));
      if (v.mileage_reimburse === "1" && mileageRate === null && unit === "km") throw new Error(t("Enter the rate you pay mileage back at a kilometre."));
      let lateFee: LateFee | null = null;
      if (v.late_fee === "flat" || v.late_fee === "percent") {
        const amount = Number(v.late_fee_amount);
        const days = Number(v.late_fee_days || 0);
        if (!(amount > 0) || (v.late_fee === "percent" && amount > 100)) throw new Error(v.late_fee === "percent" ? t("Enter a late fee between 0 and 100%.") : t("Enter the late fee amount."));
        if (!(Number.isInteger(days) && days >= 0 && days <= 365)) throw new Error(t("Enter the days after the due date, 0 to 365."));
        lateFee = { type: v.late_fee, amount: Math.round(amount * 100) / 100, grace_days: days };
      }
      const previous = (details.data?.settings ?? {}) as Record<string, any>;
      const address = { line1: v.line1.trim(), city: v.city.trim(), region: v.region.trim(), postal_code: v.postal_code.trim() };
      const oldAddress = (details.data?.address ?? {}) as Record<string, string>;
      let depot = previous.depot ?? null;
      let located: boolean | null = null;
      // Looked up in the country being saved with it, again when only the country changed.
      const movedCountry = Boolean(details.data) && v.country !== businessCountry(details.data!);
      if (address.line1 && (address.line1 !== oldAddress.line1 || address.city !== oldAddress.city || !depot || movedCountry)) {
        const hit = await api.post<{ found: boolean; lat?: number; lng?: number; source?: string }>("/geocode", { address: [address.line1, address.city, address.region, address.postal_code].filter(Boolean).join(", "), country: v.country }).catch(() => ({ found: false }) as { found: boolean; lat?: number; lng?: number; source?: string });
        located = hit.found;
        // With the geocoder that found it, as the server keeps for every spot on the map.
        depot = hit.found ? { lat: hit.lat, lng: hit.lng, source: hit.source } : null;
      }
      // Only the settings on this screen, merged into the ones saved when it saves (merge_company_settings),
      // so a change made since it opened (a weather rule, an app turned on) isn't undone.
      const settings = {
        // The language the clients' side starts in, when a client hasn't their own (clients.locale).
        // Left out while nobody may choose one, so saving other settings then can't undo it.
        ...(languageChoice() && { locale: v.locale === "es" ? "es" : "en" }),
        payment_terms_days: Math.max(0, Math.round(Number(v.payment_terms_days) || 0)),
        default_tax_rate: tax,
        // What quotes and invoices call the tax (empty: the country's name for it, core taxName) and the business's number for it.
        tax_name: v.tax_name.trim().replace(/\s+/g, " ") || null,
        tax_number: v.tax_number.trim().replace(/\s+/g, " ") || null,
        quote_valid_days: Math.max(1, Math.round(Number(v.quote_valid_days) || 30)),
        working_hours: { start: v.hours_start, end: v.hours_end, days: v.workdays.split(",").map(Number) },
        arrival_window_min: Number(v.arrival_window_min),
        branding: { color: v.color },
        hub_tips: v.hub_tips === "1",
        // Read by the server when it emails an invoice (services/sales.ts deliver, core attachesInvoicePdf).
        attach_invoice_pdf: v.attach_invoice_pdf === "1",
        // Read by the server before a crew takes a payment on site (routes/fieldPay.ts, core fieldPay.ts).
        field_payments: v.field_payments,
        // Read by the server when it shows a client their visits (routes/public.ts): off unless chosen.
        hub_crew_photos: v.hub_crew_photos === "1",
        // mode: read by the database too, when a visit is finished (private.clock_mode).
        // geofence: the clock at the property, off unless chosen here (core/geofence.ts).
        clock: { record_location: v.record_location === "1", breaks: v.breaks, mode: v.clock_mode, geofence: { mode: v.geofence_mode, radius: geofenceRadius(v.geofence_radius) } },
        // Business trips in people's own cars paid back with their pay (Timesheets → Pay; the database
        // checks a pay line against it, private.period_trips). No rate: the IRS's, for a business in miles.
        mileage: { reimburse: v.mileage_reimburse === "1", rate: mileageRate === null ? null : Math.round(mileageRate * 10_000) / 10_000 },
        // Read by the database when a job's last visit is finished (private.completes_finished_jobs).
        jobs: { complete_when_visits_done: v.complete_jobs === "1" },
        // Both off unless set (the database adds the lines: 20261104000100 and 000200).
        minimum_charge: minimum > 0 ? Math.round(minimum * 100) / 100 : null,
        late_fee: lateFee,
        // Shown in the footer of the pages clients and the public use (core privacyPolicy.ts).
        privacy_url: privacy,
        // Only when the shop was looked up again: routes start there.
        ...(located !== null && { depot }),
      };
      unwrap(
        await supabase()
          .from("companies")
          .update({ name: v.name.trim(), phone: v.phone.trim() || null, email: v.email.trim() || null, website: v.website.trim() || null, timezone: v.timezone, currency: v.currency, country: v.country, address, ...(v.trade in PRESETS ? { trade_preset: v.trade } : {}) })
          .eq("id", company.id),
      );
      unwrap(await supabase().rpc("merge_company_settings", { p_company: company.id, p_settings: settings as never }));
      return { located };
    },
    onSuccess: () => {
      // What's on screen is what's saved now.
      setLoaded(f);
      queryClient.invalidateQueries({ queryKey: ["company", company.id] });
      void session.refresh();
    },
  });

  const saved = useJustDone(save);
  if (details.isPending || !f) return details.error ? <ErrorState error={details.error} onRetry={() => details.refetch()} /> : <SectionSkeleton rows={8} />;
  const set = (key: string) => (e: { target: { value: string } }) => setF({ ...f, [key]: e.target.value });
  const unsaved = unsavedCount(f, loaded);
  const logo = ((details.data?.settings ?? {}) as Record<string, any>).branding?.logo ?? null;
  const days = f.workdays ? f.workdays.split(",").map(Number) : [];
  const ownColor = !BRAND_COLORS.some((c) => c.value === f.color);
  // The shop address in the words of the country picked below, as it changes.
  const words = clientAddressLabels(f.country);

  return (
    <>
    <form className="settings-body" onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
      <Section level={3} title={t("Business")}>
        <div className="set-grid">
          <Field label={t("Business name")}><input className="input" value={f.name} onChange={set("name")} required maxLength={200} /></Field>
          <Field label={t("Trade")} hint={t("Picks your starter prices and terms. Paving and Roofing are apps: turn on either or both in Apps.")}>
            <Select className="select" value={f.trade} onChange={set("trade")}>
              {Object.values(PRESETS).map((p) => <option key={p.id} value={p.id}>{tradeName ? tradeName(p.name) : p.name}</option>)}
            </Select>
          </Field>
          <Field label={t("Phone")}><input className="input" type="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: formatPhoneTyping(e.target.value) })} maxLength={40} /></Field>
          <Field label={t("Email")}><input className="input" type="email" value={f.email} onChange={set("email")} maxLength={200} /></Field>
          <Field label={t("Website")} optional><input className="input" value={f.website} onChange={set("website")} maxLength={200} placeholder="https://" /></Field>
          <Field label={t("Privacy policy link")} optional hint={t("Shown at the bottom of your booking forms, Client Hub, referral, showcase and unsubscribe pages. Pages that collect personal details should link one.")}>
            <input className="input" value={f.privacy_url} onChange={set("privacy_url")} maxLength={PRIVACY_URL_MAX} placeholder="https://" />
          </Field>
          <div className="field set-full">
            <span>{t("Logo")} <span className="optional">{t("(quotes, invoices, Client Hub and emails)")}</span></span>
            <CompanyLogo path={logo} />
          </div>
          <div className="field set-full">
            <span id="brand-color-label">{t("Brand color")} <span className="optional">{t("(Client Hub and emails)")}</span></span>
            <div className="set-swatches" role="group" aria-labelledby="brand-color-label">
              {BRAND_COLORS.map((c) => <button key={c.value} type="button" className="set-swatch" aria-label={t("Brand color: {name}", { name: t(c.name) })} aria-pressed={f.color === c.value} title={t(c.name)} onClick={() => setF({ ...f, color: c.value })} style={{ background: c.value }} />)}
              {/* A color box can't be pressed (aria-pressed): its ring is data-on, and its name says it's the one in use. */}
              <input type="color" className="set-swatch" value={f.color} onChange={set("color")} aria-label={ownColor ? t("Custom brand color, in use") : t("Custom brand color")} title={t("Your own color")} data-on={ownColor || undefined} />
            </div>
          </div>
        </div>
        <div className="set-rows">
          <SwitchRow
            label={t("Show the crew's photos in the Client Hub")}
            hint={t("On a client's visit, each person's profile photo in place of their initial, so they know who's coming. Never a subcontractor's. Off: initials only.")}
            checked={f.hub_crew_photos === "1"}
            onChange={(on) => setF({ ...f, hub_crew_photos: on ? "1" : "" })}
          />
        </div>
      </Section>
      <Section level={3} title={t("Shop address")}>
        <p className="set-note">
          {regionNeeded(f.country)
            ? t("Your postal address. It's shown at the bottom of marketing emails, which can't go out without a street or PO box, city, {region} and {postalCode}.", { region: t(words.regionInText), postalCode: t(words.postalCodeInText) })
            : t("Your postal address. It's shown at the bottom of marketing emails, which can't go out without a street or PO box, city and {postalCode}.", { postalCode: t(words.postalCodeInText) })}
        </p>
        <div className="set-grid">
          <Field label={t("Street")} className="set-full"><input className="input" value={f.line1} onChange={set("line1")} maxLength={200} /></Field>
          <div className="set-grid set-grid-3 set-full">
            <Field label={t("City")}><input className="input" value={f.city} onChange={set("city")} maxLength={100} /></Field>
            <Field label={t(words.region)} optional={words.regionOptional}><input className="input" value={f.region} onChange={set("region")} maxLength={REGION_MAX} /></Field>
            <Field label={t(words.postalCode)}><input className="input" value={f.postal_code} onChange={set("postal_code")} maxLength={12} /></Field>
          </div>
        </div>
      </Section>
      <Section level={3} title={t("Defaults")}>
        <div className="set-grid">
          <Field label={t("Country")} hint={t("Where you work. It decides how addresses are found on the map, how phone numbers are read, and whether subs are asked for US tax forms (W-9, 1099).")}>
            <Select className="select" value={f.country} onChange={set("country")}>
              {countryChoices(t.locale).map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
            </Select>
          </Field>
          <Field label={t("Time zone")}>
            <Select className="select" value={f.timezone} onChange={set("timezone")}>
              {timeZoneChoices(f.timezone).map((z) => <option key={z} value={z}>{timeZoneLabel(z, t.locale)}</option>)}
            </Select>
          </Field>
          <Field label={t("Currency")} hint={t("Changing it doesn't convert amounts already saved.")}>
            <Select className="select" value={f.currency} onChange={set("currency")}>
              {!CURRENCIES.some((c) => c.code === f.currency) && <option value={f.currency}>{f.currency}</option>}
              {CURRENCIES.map((c) => <option key={c.code} value={c.code}>{c.code} · {t(c.name)}</option>)}
            </Select>
          </Field>
          {languageChoice() && (
            <Field label={t("Language")} hint={<>{t("The language your booking form, Client Hub, documents and emails start in. A client can have their own, on their page.")}{f.locale === "es" && <> <SpanishBetaLine /></>}</>}>
              <Select className="select" value={f.locale} onChange={set("locale")}>
                {(["en", "es"] as const).map((l) => <option key={l} value={l} lang={l}>{languageOption(l)}</option>)}
              </Select>
            </Field>
          )}
          <Field label={<>{taxBoxLabel(f)}<span className="sr-only"> (%)</span></>}>
            <Suffix unit="%"><DecimalInput className="input" inputMode="decimal" value={f.default_tax_rate} onChange={(e) => setF({ ...f, default_tax_rate: e.target.value.replace(/[^0-9.]/g, "") })} /></Suffix>
          </Field>
          <Field label={t("Tax name")} optional hint={t("What quotes and invoices call it, like VAT or GST/HST. Empty: {name}.", { name: defaultTaxName(f.country) })}>
            <input className="input" value={f.tax_name} onChange={set("tax_name")} maxLength={TAX_NAME_MAX} placeholder={defaultTaxName(f.country)} />
          </Field>
          <Field label={taxNumberText(f.tax_name.trim() || defaultTaxName(f.country))} optional hint={t("Your registration number for it, printed with your details on quotes and invoices.")}>
            <input className="input" value={f.tax_number} onChange={set("tax_number")} maxLength={TAX_NUMBER_MAX} />
          </Field>
          <Field label={<>{t("Invoice due after")}<span className="sr-only"> {t("(days)")}</span></>} hint={t("0 means due on receipt. A client can have their own, on their page.")}>
            <Suffix unit={t("days", { context: "unit" })}><NumberInput className="input" min={0} max={365} value={f.payment_terms_days} onChange={set("payment_terms_days")} /></Suffix>
          </Field>
          <Field label={<>{t("Quotes valid for")}<span className="sr-only"> {t("(days)")}</span></>}>
            <Suffix unit={t("days", { context: "unit" })}><NumberInput className="input" min={1} max={365} value={f.quote_valid_days} onChange={set("quote_valid_days")} /></Suffix>
          </Field>
          <Field label={t("Minimum charge")} optional hint={t("An invoice under it gets a Minimum charge line that makes up the difference.")}>
            <DecimalInput className="input" inputMode="decimal" value={f.minimum_charge} placeholder={t("Off")} onChange={(e) => setF({ ...f, minimum_charge: e.target.value.replace(/[^0-9.]/g, "") })} />
          </Field>
          <Field label={t("Late fee")} className="set-full" hint={f.late_fee === "off" ? t("Added once to an invoice still unpaid after its due date.") : `${t("Added once, if it's still unpaid that many days after it's due. Late fees aren't taxed. You can take one off an invoice, or turn them off for it, on the invoice.")} ${t(LATE_FEE_LAW_NOTE)}`}>
            <Select className="select set-narrow" value={f.late_fee} onChange={set("late_fee")}>
              <option value="off">{t("Off")}</option>
              <option value="flat">{t("A flat amount")}</option>
              <option value="percent">{t("A percent of what's owed")}</option>
            </Select>
          </Field>
          {f.late_fee !== "off" && (
            <>
              <Field label={f.late_fee === "percent" ? t("Late fee (%)") : t("Late fee amount")}>
                <DecimalInput className="input" inputMode="decimal" value={f.late_fee_amount} onChange={(e) => setF({ ...f, late_fee_amount: e.target.value.replace(/[^0-9.]/g, "") })} required />
              </Field>
              <Field label={<>{t("Days after the due date")}<span className="sr-only"> {t("(days)")}</span></>}>
                <Suffix unit={t("days", { context: "unit" })}><NumberInput className="input" min={0} max={365} value={f.late_fee_days} onChange={set("late_fee_days")} /></Suffix>
              </Field>
            </>
          )}
        </div>
        <div className="set-rows">
          {/* The one switch for tips (settings.hub_tips): the Client Hub, the receipt and the server all follow it. */}
          <SwitchRow
            label={t("Let clients add a tip when they pay online")}
            hint={<>{t("Also offered on the receipt after an automatic charge. Off: no tip choice anywhere, and no tip is charged.")} {t(TIPS_LAW_NOTE)}</>}
            checked={f.hub_tips === "1"}
            onChange={(on) => setF({ ...f, hub_tips: on ? "1" : "" })}
          />
          <SwitchRow
            label={t("Attach the invoice as a PDF to invoice emails")}
            hint={<>{t("Clients can open, save or print it without the link. The email still has the link to view and pay online.")} {t("You can still choose for each invoice as you send it.")}</>}
            checked={f.attach_invoice_pdf === "1"}
            onChange={(on) => setF({ ...f, attach_invoice_pdf: on ? "1" : "" })}
          />
        </div>
        <div className="set-grid">
          <Field
            label={t("Who takes payments on site")}
            className="set-full"
            hint={t("On a finished visit: a code the client scans to pay by card or save a card for autopay, or cash or a check recorded there. Crews see what's owed, never your prices. Cards are typed only on Stripe's page, on the client's own phone.")}
          >
            <Select className="select set-narrow" value={f.field_payments} onChange={set("field_payments")}>
              {FIELD_PAYMENTS.map((o) => <option key={o.value} value={o.value}>{t(o.label)}</option>)}
            </Select>
          </Field>
        </div>
      </Section>
      <Section level={3} title={t("Workday")}>
        <div className="set-grid">
          <Field label={t("Workday starts")}><input className="input" type="time" value={f.hours_start} onChange={set("hours_start")} /></Field>
          <Field label={t("Workday ends")}><input className="input" type="time" value={f.hours_end} onChange={set("hours_end")} /></Field>
          <div className="field set-full">
            <span id="workdays-label">{t("Workdays")}</span>
            <div className="segmented set-days" role="group" aria-labelledby="workdays-label">
              {WEEK.map(([d, label]) => {
                const on = days.includes(d);
                return (
                  <button key={d} type="button" aria-pressed={on} onClick={() => setF({ ...f, workdays: (on ? days.filter((x) => x !== d) : [...days, d]).sort().join(",") })}>
                    {label}
                  </button>
                );
              })}
            </div>
            <span className="hint">{t("Find a time and clients moving a visit online only get these days.")}</span>
          </div>
          <Field label={t("Arrival window")} className="set-full" hint={t("What clients are told in their portal and reminders, like “between {from} and {to}”.", { from: clockText(9, 0, { minutes: true }), to: clockText(11, 0, { minutes: true }) })}>
            <Select className="select set-narrow" value={f.arrival_window_min} onChange={set("arrival_window_min")}>
              <option value="0">{t("None: the start time")}</option>
              {[30, 60, 120, 180, 240].map((m) => <option key={m} value={m}>{m < 60 ? t("{m} minutes", { m }) : m === 60 ? t("1 hour") : t("{hours} hours", { hours: m / 60 })}</option>)}
            </Select>
          </Field>
        </div>
      </Section>
      <Section level={3} title={t("Jobs")}>
        <div className="set-rows">
          <SwitchRow
            label={t("When the last visit of a one-off job is finished, mark the work complete")}
            hint={t("The job moves to Requires invoicing and the people who handle invoices are told. A job on autopay isn't marked, since that charges the card: they're told to mark it themselves. Off: jobs wait for Mark work complete, and they're still told.")}
            checked={f.complete_jobs === "1"}
            onChange={(on) => setF({ ...f, complete_jobs: on ? "1" : "" })}
          />
        </div>
      </Section>
      <Section level={3} title={t("Time clock")}>
        <div className="set-grid">
          <Field label={t("How the clock works")} hint={t(CLOCK_MODE_HINTS[f.clock_mode as ClockMode])}>
            <Select className="select" value={f.clock_mode} onChange={set("clock_mode")}>
              {(Object.keys(CLOCK_MODE_LABELS) as ClockMode[]).map((m) => <option key={m} value={m}>{t(CLOCK_MODE_LABELS[m])}</option>)}
            </Select>
          </Field>
          <Field label={t("Breaks")} hint={t(BREAK_PAY_HINTS[f.breaks as BreakPay])}>
            <Select className="select" value={f.breaks} onChange={set("breaks")}>
              {(Object.keys(BREAK_PAY_LABELS) as BreakPay[]).map((b) => <option key={b} value={b}>{t(BREAK_PAY_LABELS[b])}</option>)}
            </Select>
          </Field>
          <Field label={t("At the property")} hint={f.geofence_mode === "off" ? t(GEOFENCE_MODE_HINTS.off) : `${t(GEOFENCE_MODE_HINTS[f.geofence_mode as GeofenceMode])} ${t(GEOFENCE_NOTE)}`}>
            <Select className="select" value={f.geofence_mode} onChange={set("geofence_mode")}>
              {(Object.keys(GEOFENCE_MODE_LABELS) as GeofenceMode[]).map((m) => <option key={m} value={m}>{t(GEOFENCE_MODE_LABELS[m])}</option>)}
            </Select>
          </Field>
          {f.geofence_mode !== "off" && (
            <Field label={t("How close counts as there")} hint={t("The phone compares where it is with the property's spot on the map itself. Where it was is saved only if the switch below is on.")}>
              <Select className="select" value={f.geofence_radius} onChange={set("geofence_radius")}>
                {!RADII.includes(Number(f.geofence_radius)) && <option value={f.geofence_radius}>{radiusLabel(Number(f.geofence_radius))}</option>}
                {RADII.map((m) => <option key={m} value={m}>{m === GEOFENCE_RADIUS.default ? t("{distance} (usual)", { distance: radiusLabel(m) }) : radiusLabel(m)}</option>)}
              </Select>
            </Field>
          )}
        </div>
        <div className="set-rows">
          <SwitchRow
            label={t("Save where people are when they clock in and out")}
            hint={t("The office and crew leads see it on Timesheets.")}
            checked={f.record_location === "1"}
            onChange={(on) => setF({ ...f, record_location: on ? "1" : "" })}
          />
          <SwitchRow
            label={t("Pay mileage back with pay")}
            hint={t("Business trips people log in their own cars (Timesheets → Mileage) are added to their pay on Timesheets → Pay. Trips in a company truck aren't.")}
            checked={f.mileage_reimburse === "1"}
            onChange={(on) => setF({ ...f, mileage_reimburse: on ? "1" : "" })}
          />
        </div>
        {f.mileage_reimburse === "1" && (
          <div className="set-grid">
            <Field
              label={distanceUnit(f.country) === "mi" ? t("Rate a mile") : t("Rate a kilometre")}
              optional={distanceUnit(f.country) === "mi"}
              hint={distanceUnit(f.country) === "mi" ? t("Empty: the IRS standard rate, {cents}¢ a mile for miles driven from July 1, 2026, and the new one when it changes.", { cents: Math.round(IRS_STANDARD_RATE.rate * 1000) / 10 }) : t("What the business pays back a kilometre.")}
            >
              <Suffix unit={t("{currency} / {unit}", { currency: f.currency, unit: distanceUnit(f.country) })}>
                <DecimalInput className="input" inputMode="decimal" value={f.mileage_rate} onChange={(e) => setF({ ...f, mileage_rate: e.target.value.replace(/[^0-9.]/g, "") })} placeholder={distanceUnit(f.country) === "mi" ? String(IRS_STANDARD_RATE.rate) : undefined} />
              </Suffix>
            </Field>
          </div>
        )}
      </Section>
      <FormError error={save.error} />
      <SaveBar note={unsavedNote(unsaved)}>
        <Button type="submit" variant="primary" loading={save.isPending} done={saved}>{t("Save company settings")}</Button>
        <FormChecks />
      </SaveBar>
    </form>
    {/* Saved by itself: the hourly profit check goes by when its line changes. */}
    <JobCostSettings settings={(details.data?.settings ?? {}) as Record<string, unknown>} />
    {/* Saved by itself, through the database's own function: not one of the settings above. */}
    <NextNumbers />
    <QuoteSettings />
    {/* Saved by itself: the business's own words for an invoice's email. */}
    <InvoiceEmailSettings />
    </>
  );
}
