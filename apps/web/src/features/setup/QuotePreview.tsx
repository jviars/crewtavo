/**
 * Setup's live preview: the business's first quote as its clients will see it, at this Crewtavo's own
 * address. The name writes itself in as it's typed; picking a trade drops in four of that trade's
 * own services at its starting prices, and counts up what else it starts with. The client is a
 * sample, and says so.
 */
import type { PresetService, TradePreset } from "@crewtavo/core/presets";
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { initials } from "@/components/ui/Avatar";
import { Icon, type IconName } from "@/components/ui/Icon";
import { formatDate } from "@/lib/format";
import s from "./Onboard.module.css";
import { getLocale, t } from "@/lib/i18n";

/** The full presets (services, checklists, forms, weather rules), loaded apart from the app since only setup shows them. */
export function usePresetDetails() {
  const [details, setDetails] = useState<Record<string, TradePreset> | null>(null);
  useEffect(() => {
    let live = true;
    // In Spanish, the starter content as a Spanish business gets it, so the sample quote reads in Spanish
    // too; the Spanish loads only then (presetsEs.ts), so English never carries it.
    const spanish = getLocale() === "es";
    Promise.all([import("@crewtavo/core/presets"), spanish ? import("@crewtavo/core/presetsEs") : null])
      .then(([m, es]) => live && setDetails(es ? Object.fromEntries(Object.entries(m.PRESETS).map(([id, p]) => [id, es.spanishPreset(p)])) : m.PRESETS))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  return details;
}

/**
 * How much of a service a sample quote has, by what it's priced by: a big area or length for work
 * priced in cents a foot (sealcoat, striping), a small one for costlier work (a patch); one of
 * anything else.
 */
function sampleQty(unit: string, price: number): number {
  if (unit === "sq ft") return price < 1 ? 1200 : 120;
  if (unit === "ft") return price < 1 ? 300 : 150;
  return ({ square: 24, ton: 6, "cu yd": 4, hr: 2 } as Record<string, number>)[unit] ?? 1;
}

/**
 * Four of a trade's services for the sample quote, in the trade's own order: priced ones that aren't
 * a fee, a trip charge or labor by the hour, and only one of each kind ("Weekly mow", not also
 * "Bi-weekly mow"), so the quote reads like real work.
 */
export function sampleLines(preset: TradePreset): { name: string; qty: number; service: PresetService }[] {
  const kinds = new Set<string>();
  const out: { name: string; qty: number; service: PresetService }[] = [];
  for (const service of preset.services) {
    if (out.length === 4) break;
    if (!service.unit_price || service.unit === "hr" || /\bfee\b|trip charge/i.test(service.name)) continue;
    const kind = service.name.toLowerCase().split(/[^a-z]+/).filter(Boolean).at(-1) ?? "";
    if (kinds.has(kind)) continue;
    kinds.add(kind);
    out.push({ name: service.name, qty: sampleQty(service.unit, service.unit_price), service });
  }
  return out;
}

export const moneyIn = (currency: string, cents = true) => {
  const format = new Intl.NumberFormat("en-US", { style: "currency", currency, currencyDisplay: "narrowSymbol", minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: 2 });
  return (value: number) => format.format(value);
};

/** A browser window, at `address`; `to` slides a new address in over it. */
export function BrowserWindow({ address, to, children }: { address: string; to?: string | null; children: ReactNode }) {
  return (
    <div className={s.win}>
      <div className={s.winBar}>
        <i /><i /><i />
        <span className={s.url}>
          {to && to !== address ? (
            <>
              <span data-was=""><Icon name="lock" size={12} /><span>{address}</span></span>
              <span data-now=""><Icon name="lock" size={12} /><span>{to}</span></span>
            </>
          ) : (
            <span><Icon name="lock" size={12} /><span>{address}</span></span>
          )}
        </span>
      </div>
      {children}
    </div>
  );
}

const delay = (seconds: number) => ({ "--d": `${seconds}s` }) as CSSProperties;

export interface QuoteProps {
  business: string;
  owner: string;
  currency: string;
  /** The trade picked, once there is one. */
  preset?: TradePreset;
  tradeName?: string;
  /** "trade": its lines have just come in, so they rise in and ring. */
  fresh?: boolean;
  /** The logo just added (an object URL), in place of the initials. */
  logo?: string | null;
}

/** The quote itself, in a browser window at this Crewtavo's address. */
export function QuoteWindow({ business, owner, currency, preset, tradeName, fresh, logo }: QuoteProps) {
  const money = moneyIn(currency);
  const lines = preset ? sampleLines(preset) : [];
  const total = lines.reduce((sum, l) => sum + l.qty * l.service.unit_price, 0);
  return (
    <BrowserWindow address={window.location.host}>
      <div className={s.q}>
        <div className={s.qh}>
          {logo ? <img key={logo} className={`${s.logo} ${s.new}`} src={logo} alt="" /> : <span className={s.tile} data-empty={business ? undefined : ""}>{business ? initials(business) : <Icon name="home" size={18} />}</span>}
          <div style={{ minWidth: 0 }}>
            <div className={s.qn} data-empty={business ? undefined : ""}>{business || t("Your business")}</div>
            {tradeName ? <div key={tradeName} className={`${s.qs} ${fresh ? s.new : ""}`} style={delay(0.15)}>{tradeName}</div> : <div className={s.qs}>&nbsp;</div>}
          </div>
          <div className={s.qr}><b>{t("Quote #1")}</b>{formatDate(new Date())}</div>
        </div>
        <div className={s.qto}>{t("For Jordan Lee · 14 Maple Ct")} <span className={s.tag}>{t("Sample")}</span></div>
        {lines.length
          ? lines.map((l, i) => (
              <div key={`${preset!.id}:${l.name}`} className={`${s.ql} ${fresh ? s.new : ""}`} style={delay(0.3 + i * 0.2)}>
                <b>{l.name}</b>
                <em>{money(l.qty * l.service.unit_price)}</em>
                <small>{l.qty === 1 ? (l.service.unit === "ea" ? t("Each") : t("Per {unit}", { unit: l.service.unit })) : t("{qty} {unit} at {price}", { qty: l.qty.toLocaleString("en-US"), unit: l.service.unit, price: money(l.service.unit_price) })}</small>
              </div>
            ))
          : [46, 58, 38, 50].map((w, i) => (
              <div key={w} className={s.ql}>
                <span className={s.sk} style={{ width: `${w}%` }} />
                <em><span className={s.sk} style={{ width: 44 }} /></em>
                <small><span className={s.sk} style={{ width: `${[30, 24, 34, 28][i]}%`, height: 7, marginTop: 6 }} /></small>
              </div>
            ))}
        <div className={s.qt}><span>{t("Total")}</span><b>{money(total)}</b></div>
        <div className={s.qf}>
          <span className={s.av}>{initials(owner) || "?"}</span>
          <div>{owner || t("You")}<small>{business ? t("Owner, {business}", { business }) : t("Owner")}</small></div>
          <span className={s.go}>{t("Approve quote")}</span>
        </div>
      </div>
    </BrowserWindow>
  );
}

/** What a trade starts with, as counts: "21 services", "11 price formulas"… The numbers count up from 0. */
export function TradeCounts({ preset, counting = true, start = 0.9 }: { preset: TradePreset; counting?: boolean; start?: number | undefined }) {
  const parts: [IconName, number, string, string][] = [
    ["tag", preset.services.length, "service", "services"],
    ["calculator", preset.formulas.length, "price formula", "price formulas"],
    ["roofing", preset.packages?.length ?? 0, "roof package", "roof packages"],
    ["checklist", preset.checklists.length, "checklist", "checklists"],
    ["fileText", preset.intake_forms.length, "form", "forms"],
    ["cloud", preset.weather_rules.length, "weather rule", "weather rules"],
  ];
  return (
    <ul key={preset.id} className={s.chips}>
      {parts.filter(([, n]) => n > 0).map(([icon, n, one, many], i) => (
        <li key={many} className={s.chip} style={counting ? delay(start + i * 0.12) : { animation: "none" }}>
          <Icon name={icon} size={14} />
          {counting ? <b className={s.count} style={{ ["--to" as string]: n, ...delay(start + 0.1 + i * 0.12) }} /> : <b>{n}</b>}
          {n === 1 ? one : many}
        </li>
      ))}
    </ul>
  );
}

/** On a phone, a small quote under the name field: how the name will look on it. */
export function PhoneQuote({ business }: { business: string }) {
  return (
    <div className={`${s.pq} ${s.phoneOnly}`} aria-hidden="true">
      <div className={s.pqLbl}><i className={s.pulse} />{t("How your quotes will look")}</div>
      <div className={s.pqCard}>
        <div className={s.qh}>
          <span className={s.tile} data-empty={business ? undefined : ""}>{business ? initials(business) : <Icon name="home" size={16} />}</span>
          <div style={{ minWidth: 0 }}>
            <div className={s.qn} data-empty={business ? undefined : ""}>{business || t("Your business")}</div>
            <div className={s.qs}>{t("Quote #1 · {date}", { date: formatDate(new Date()) })}</div>
          </div>
        </div>
        <div className={s.pqSk}>{[70, 52, 62].map((w) => <span key={w} className={s.sk} style={{ width: `${w}%` }} />)}</div>
      </div>
    </div>
  );
}
