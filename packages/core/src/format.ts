/**
 * Numbers, money, dates, times and durations in one person's language, the same on the server as
 * on a screen. `locale` is Crewtavo's own ("en" or "es"): numbers and money use en-US or es-US
 * (US-style numbers in both), while dates and times also follow the business's country through
 * regional.ts dateTag. The Intl formatters are shared rather than made again for every row.
 *
 * Make one where the language is known: `formatter(client.locale ?? business.locale, { country, currency })`.
 * The web app's lib/format.ts keeps the screen's language and the business's country and currency;
 * emails, PDFs and API answers make one per recipient.
 */
import { intlLocaleOf, isLocale, languageChoice, type Locale } from "./i18n";
import { clockStyle, dateTag, type ClockStyle } from "./regional";

export interface FormatterOptions {
  /** The business's country (companies.country): dates and times are written its way. */
  country?: string | null;
  /** The business's currency (companies.currency): money shows its symbol. */
  currency?: string | null;
}

export interface MoneyFormatOptions {
  minimumFractionDigits?: number;
  maximumFractionDigits?: number;
  /** Compact over $1,000 ("$9.9K"); whole dollars under it. */
  compact?: boolean;
}

const numberFormats = new Map<string, Intl.NumberFormat>();
const dateFormats = new Map<string, Intl.DateTimeFormat>();
const currencies = new Map<string, string>();

function keyOf(options: Intl.NumberFormatOptions | Intl.DateTimeFormatOptions): string {
  return JSON.stringify(Object.entries(options).filter(([, value]) => value !== undefined).sort(([a], [b]) => a.localeCompare(b)));
}

function numberFormat(tag: string, options: Intl.NumberFormatOptions): Intl.NumberFormat {
  const key = `${tag}\n${keyOf(options)}`;
  let found = numberFormats.get(key);
  if (!found) {
    found = new Intl.NumberFormat(tag, options);
    numberFormats.set(key, found);
  }
  return found;
}

function dateFormat(tag: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${tag}\n${keyOf(options)}`;
  let found = dateFormats.get(key);
  if (!found) {
    found = new Intl.DateTimeFormat(tag, options);
    dateFormats.set(key, found);
  }
  return found;
}

/** A currency code Intl knows, or USD: a bad one shouldn't keep an email or PDF from going out. */
function knownCurrency(code: string | null | undefined): string {
  const wanted = (code || "USD").toUpperCase();
  let known = currencies.get(wanted);
  if (!known) {
    try {
      new Intl.NumberFormat("en-US", { style: "currency", currency: wanted });
      known = wanted;
    } catch {
      known = "USD";
    }
    currencies.set(wanted, known);
  }
  return known;
}

/** Dates the pages write as a day (`2026-10-15`) are noon, so no time zone moves them to the day before. */
function asDate(value: string | Date, time = false): Date {
  if (value instanceof Date) return value;
  const text = String(value);
  return new Date(text.length === 10 ? `${text}T12:00:00` : time ? text.replace(" ", "T") : text);
}

export interface Formatter {
  readonly locale: Locale;
  /** The Intl tag for numbers and money: en-US or es-US. */
  readonly numberLocale: string;
  /** The Intl tag for dates and times: the business's country's way in the language. */
  readonly dateLocale: string;
  /** Whole dollars as formatMoney does on the web ("$1,235"); pass digits for another rounding. */
  money: (value: number | null | undefined, options?: MoneyFormatOptions) => string;
  /** Money with the currency's cents ("$1,234.50"). */
  moneyCents: (value: number | null | undefined) => string;
  /** "$9.9K", "$1.2M"; under $1,000, whole dollars. */
  moneyCompact: (value: number | null | undefined) => string;
  /** A number in the language's US-style grouping, to `digits` decimal places. */
  number: (value: number, digits?: number, minimumDigits?: number) => string;
  /** "Thu, Oct 15". */
  day: (value: string | Date, timeZone?: string) => string;
  /** "Oct 15, 2026"; pass Intl options for another date shape. */
  date: (value: string | Date, options?: Intl.DateTimeFormatOptions) => string;
  /** "7:20 AM", in `timeZone` when given. */
  time: (value: string | Date, timeZone?: string, options?: Intl.DateTimeFormatOptions) => string;
  /** "Thu, Oct 16, 7:00 AM", in `timeZone` when given. */
  dateTime: (value: string | Date, timeZone?: string, options?: Intl.DateTimeFormatOptions) => string;
  /** A time of day from its hour and minute: "7 AM", "1:30 PM", or the country's own clock. */
  clock: (hour: number, minute?: number, options?: { minutes?: boolean; style?: ClockStyle }) => string;
  /** "1h 05m", "7m" (Spanish minutes are "min"). */
  duration: (ms: number) => string;
  /** A weekday's name in the language (0 is Sunday). */
  weekday: (day: number, width?: "long" | "short" | "narrow") => string;
  /** A month's name in the language (1 is January). */
  month: (month: number, width?: "long" | "short" | "narrow") => string;
}


/** Whether Intl knows a time zone name ("America/New_York"). */
export function knownTimeZoneName(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** A formatter for one person's language, for a business in `options.country` charging `options.currency`. */
export function formatter(locale: Locale | null | undefined = "en", options: FormatterOptions = {}): Formatter {
  const language = isLocale(locale) && languageChoice() ? locale : "en";
  const country = options.country || "US";
  const currency = knownCurrency(options.currency);
  const numbers = intlLocaleOf(language);
  const dates = dateTag(country, language);
  const hourDigits = (): "2-digit" | "numeric" => (language !== "es" && clockStyle(country) === "24" ? "2-digit" : "numeric");

  const moneyWith = (value: number | null | undefined, digits: MoneyFormatOptions = {}): string => {
    const compact = digits.compact === true;
    const maximum = digits.maximumFractionDigits ?? (compact ? 1 : 0);
    const minimum = digits.minimumFractionDigits;
    return numberFormat(numbers, {
      style: "currency",
      currency,
      currencyDisplay: "narrowSymbol",
      ...(compact && { notation: "compact" as const }),
      maximumFractionDigits: maximum,
      ...(minimum !== undefined && { minimumFractionDigits: minimum }),
    }).format(value ?? 0);
  };

  const out: Formatter = {
    locale: language,
    numberLocale: numbers,
    dateLocale: dates,
    money: (value, digits) => moneyWith(value, digits),
    moneyCents: (value) =>
      numberFormat(numbers, { style: "currency", currency, currencyDisplay: "narrowSymbol" }).format(value ?? 0),
    moneyCompact: (value) => moneyWith(value, Math.abs(value ?? 0) < 1000 ? {} : { compact: true }),
    number: (value, digits = 0, minimumDigits = digits) => numberFormat(numbers, { minimumFractionDigits: minimumDigits, maximumFractionDigits: digits }).format(value),
    day: (value, timeZone) => out.date(value, { weekday: "short", month: "short", day: "numeric", year: undefined, ...(timeZone && { timeZone }) }),
    date: (value, options = {}) => {
      const d = asDate(value);
      return Number.isNaN(d.getTime()) ? "" : dateFormat(dates, { month: "short", day: "numeric", year: "numeric", ...options }).format(d);
    },
    time: (value, timeZone, options = {}) => {
      const d = asDate(value, true);
      return Number.isNaN(d.getTime()) ? "" : dateFormat(dates, { hour: hourDigits(), minute: "2-digit", ...(timeZone && { timeZone }), ...options }).format(d);
    },
    dateTime: (value, timeZone, options = {}) => {
      const d = asDate(value);
      return Number.isNaN(d.getTime()) ? "" : dateFormat(dates, { weekday: "short", month: "short", day: "numeric", hour: hourDigits(), minute: "2-digit", ...(timeZone && { timeZone }), ...options }).format(d);
    },
    clock: (hour, minute = 0, { minutes = false, style } = {}) => {
      const clock = style ?? (language === "es" ? "a.m." : clockStyle(country));
      const mm = String(minute).padStart(2, "0");
      if (clock === "24") return `${String(hour % 24).padStart(2, "0")}:${mm}`;
      const [am, pm] = clock === "AM" ? ["AM", "PM"] : clock === "a.m." ? ["a.m.", "p.m."] : ["am", "pm"];
      return `${hour % 12 || 12}${minute || minutes ? `:${mm}` : ""} ${hour % 24 < 12 ? am : pm}`;
    },
    duration: (ms) => {
      const minutes = Math.max(0, Math.floor(ms / 60_000));
      const h = Math.floor(minutes / 60);
      const m = minutes % 60;
      const minuteUnit = language === "es" ? "min" : "m";
      return h ? `${h}h ${String(m).padStart(2, "0")}${minuteUnit}` : `${m}${minuteUnit}`;
    },
    weekday: (day, width = "long") => dateFormat(dates, { weekday: width, timeZone: "UTC" }).format(new Date(Date.UTC(2026, 0, 4 + day, 12))),
    month: (month, width = "long") => dateFormat(dates, { month: width, timeZone: "UTC" }).format(new Date(Date.UTC(2026, month - 1, 1, 12))),
  };
  return out;
}
