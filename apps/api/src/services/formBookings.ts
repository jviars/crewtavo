/**
 * Booking a priced service online, and paying a deposit for it (a booking form that offers
 * services: Settings → Online booking). The client picks price list items marked "Book online",
 * sees what they come to (core bookOnline), and picks a time. The time is held for them
 * (public.hold_form_booking): with no deposit it's booked at once; with one they pay it on Stripe's
 * own page, with the business's own Stripe, and it's booked when the payment comes in, by the
 * webhook or by the page they come back to, whichever is first (public.confirm_form_booking makes
 * it all once). A payment page nobody finishes runs out, and the time with it. Card numbers are only
 * ever typed on Stripe's page.
 */
import { bookingPrice, bookingProblem, BOOK_ONLINE_MAX, type BookableItem, type BookedLine, type DepositKind, type DepositRule } from "@crewtavo/core/bookOnline";
import { minimumCharge as businessMinimum } from "@crewtavo/core/billing";
import { clientAnswers } from "@crewtavo/core/forms";
import { taxName } from "@crewtavo/core/money";
import { servicePictureSrc } from "@crewtavo/core/presets";
import { localDate } from "@crewtavo/core/time";
import { formatter } from "@crewtavo/core/format";
import { translator, type Translate } from "@crewtavo/core/i18n";
import type { Env } from "../env";
import { bookingCheckout, bookingCheckoutPaid, expireBookingCheckout, stripeAccess } from "../integrations/stripe";
import { noteFailedWrite } from "../lib/dbWrite";
import { asJson, dbError, HttpError, savedLocale } from "../lib/http";
import { emailReady, smsReady } from "../lib/notify";
import type { Db } from "../lib/supabase";
import { centsCurrency, minimumCharge as stripeMinimum } from "./stripe";
import { geocodeAddress } from "./external";
import { BookingRefused, bookingCalendar, callOffBookedNotice, confirmBooking, formOpenings, type BookingCompany, type BookingForm } from "./onlineBooking";
import { saveLocation } from "./properties";
import { noteTextConsent } from "./textsOff";

/** What a priced booking form is read with, on top of BOOKING_FORM_FIELDS. */
export const PRICED_FORM_FIELDS = "offers_services, service_ids, deposit_kind, deposit_value";

export interface PricedForm extends BookingForm {
  offers_services?: boolean | null;
  service_ids?: string[] | null;
  deposit_kind?: string | null;
  deposit_value?: number | string | null;
  questions?: unknown;
}

export interface PricedCompany extends BookingCompany {
  country?: string | null;
  currency?: string | null;
}

/** A form books priced services when it offers them and lets clients pick a time. */
export const offersServices = (form: Pick<PricedForm, "pick_time" | "offers_services">) => Boolean(form.pick_time && form.offers_services);

/** How long a time is held: while the client pays (Stripe's page stays open 31 minutes), or a moment while it's booked. */
const HOLD_TO_PAY_MIN = 35;
const HOLD_TO_BOOK_MIN = 5;
/** How long Stripe's page stays open: the least Stripe allows is 30 minutes. */
const PAY_PAGE_MIN = 31;

const TAKEN = "That time was just taken. Please pick another.";

interface ServiceRow {
  id: string;
  name: string;
  description: string | null;
  unit: string;
  unit_price: number;
  taxable: boolean;
  book_every_weeks: number | null;
  picture: string | null;
  book_online: boolean;
  add_to_every_job: boolean;
  formula: string | null;
}

const item = (s: ServiceRow): BookableItem => ({ id: s.id, name: s.name, description: s.description, unit: s.unit, unit_price: s.unit_price, taxable: s.taxable, every_weeks: s.book_every_weeks });

/** The items a form offers (marked "Book online", at a price of their own), and the "Add to every job" ones that go on with them. */
export async function formMenu(admin: Db, company: PricedCompany, form: PricedForm) {
  const { data, error } = await admin
    .from("services")
    .select("id, name, description, unit, unit_price, taxable, book_every_weeks, picture, book_online, add_to_every_job, formula")
    .eq("company_id", company.id)
    .eq("active", true)
    .or("book_online.eq.true,add_to_every_job.eq.true")
    .order("sort")
    .order("name")
    .limit(200);
  if (error) throw dbError(error);
  const rows = (data ?? []) as ServiceRow[];
  const only = new Set(form.service_ids ?? []);
  return {
    offered: rows.filter((s) => s.book_online && !s.formula && (!only.size || only.has(s.id))),
    everyJob: rows.filter((s) => s.add_to_every_job && !s.formula).map(item),
  };
}

/** The deposit a form takes, while the business can take it (Stripe connected, in a currency counted in cents); null otherwise. */
export async function formDeposit(env: Env, admin: Db, company: PricedCompany, form: PricedForm): Promise<(DepositRule & { least: number }) | null> {
  const kind = (form.deposit_kind ?? "none") as DepositKind;
  if (kind === "none" || !(Number(form.deposit_value ?? 0) > 0)) return null;
  if (!(await stripeAccess(env, admin, company.id))) return null;
  try {
    const currency = centsCurrency(company.currency || "USD");
    return { kind, value: Number(form.deposit_value), least: stripeMinimum(currency) / 100 };
  } catch {
    return null;
  }
}

const taxRate = (settings: unknown) => {
  const rate = Number((settings as Record<string, unknown> | null)?.default_tax_rate ?? 0);
  return Number.isFinite(rate) && rate > 0 ? rate : 0;
};

/**
 * What the form's page shows to price a booking (GET /public/forms/...): the items, each with its
 * price and how often it repeats, the "Add to every job" ones, the tax, the minimum charge and the
 * deposit. Never what an item costs the business.
 */
export async function bookingMenu(env: Env, admin: Db, company: PricedCompany, form: PricedForm) {
  const [{ offered, everyJob }, deposit] = await Promise.all([formMenu(admin, company, form), formDeposit(env, admin, company, form)]);
  return {
    services: offered.map((s) => ({
      id: s.id, name: s.name, description: s.description, unit: s.unit, price: Number(s.unit_price), taxable: s.taxable, every_weeks: s.book_every_weeks,
      picture: s.picture ? servicePictureSrc(s.picture) : null,
    })),
    every_job: everyJob.map((s) => ({ id: s.id, name: s.name, description: s.description ?? null, unit: s.unit, price: Number(s.unit_price), taxable: s.taxable })),
    tax: { name: taxName(company.settings, company.country), rate: taxRate(company.settings) },
    minimum_charge: businessMinimum(company.settings as Record<string, unknown> | null),
    currency: (company.currency || "USD").toUpperCase(),
    deposit,
    max: BOOK_ONLINE_MAX,
  };
}

/** An amount in the business's currency. */
const money = (amount: number, currency: string, t?: Translate) => formatter(t?.locale ?? "en", { currency }).moneyCents(amount);

/** The form's answers in words, for the job's instructions: "Gate code: 1234". */
const answersText = (questions: unknown, answers: unknown) =>
  clientAnswers(questions, answers)
    .map((a) => `${a.label}: ${a.text}`)
    .join("\n")
    .slice(0, 4000) || null;

export interface PricedBookingInput {
  name: string;
  email?: string;
  phone?: string;
  address: { line1: string; city?: string; postal_code?: string };
  answers: Record<string, unknown>;
  services: string[];
  starts_at: string;
  promo: string | null;
  web_visit: unknown;
}

/** A booking row, as it's read back. */
export interface FormBookingRow {
  id: string;
  company_id: string;
  intake_form_id: string | null;
  status: "held" | "booked" | "released";
  hold_until: string | null;
  starts_at: string;
  ends_at: string;
  makes: "job" | "request";
  title: string;
  name: string;
  email: string | null;
  phone: string | null;
  address: { line1?: string; city?: string; postal_code?: string } | null;
  lines: BookedLine[];
  every_weeks: number | null;
  subtotal: number;
  tax: number;
  total: number;
  per_visit: number | null;
  deposit: number;
  currency: string | null;
  checkout_id: string | null;
  paid_at: string | null;
  client_id: string | null;
  request_id: string | null;
  job_id: string | null;
  visit_id: string | null;
}

const BOOKING_FIELDS =
  "id, company_id, intake_form_id, status, hold_until, starts_at, ends_at, makes, title, name, email, phone, address, lines, every_weeks, subtotal, tax, total, per_visit, deposit, currency, checkout_id, paid_at, client_id, request_id, job_id, visit_id";

export async function formBooking(admin: Db, companyId: string, bookingId: string): Promise<FormBookingRow | null> {
  const { data, error } = await admin.from("form_bookings").select(BOOKING_FIELDS).eq("company_id", companyId).eq("id", bookingId).maybeSingle();
  if (error) throw dbError(error);
  return data as unknown as FormBookingRow | null;
}

/** What public.confirm_form_booking answers. */
interface Confirmed {
  booking_id: string;
  new: boolean;
  makes: "job" | "request";
  client_id: string;
  property_id: string | null;
  matched: boolean;
  new_property: boolean;
  request_id: string;
  number: number | null;
  job_id: string | null;
  visit_id: string | null;
  starts_at: string;
  ends_at: string;
  booked: boolean;
  every_weeks: number | null;
  deposit: number;
}

/** What the client is told was paid, and what's to come: "Deposit paid: $20.00. Then $45.00 a visit, every week." */
export function pricedWords(b: Pick<FormBookingRow, "deposit" | "total" | "per_visit" | "every_weeks" | "currency">, t: Translate = translator("en")) {
  const currency = b.currency || "USD";
  const weeks = b.every_weeks;
  // "every week" / "every 2 weeks", as the client's language says it.
  const repeat = weeks ? (weeks === 1 ? t("every week") : t("every {count} weeks", { count: weeks })) : null;
  return [
    Number(b.deposit) > 0 ? t("Deposit paid: {amount}.", { amount: money(Number(b.deposit), currency, t) }) : t("Total: {amount}.", { amount: money(Number(b.total), currency, t) }),
    repeat && b.per_visit !== null ? t("Then {amount} a visit, {repeat}.", { amount: money(Number(b.per_visit), currency, t), repeat }) : null,
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * Books a held booking: all of it once (public.confirm_form_booking), then, for whoever got there
 * first, the rest: a recurring job's later visits, the client told (with what they paid and what's
 * to come), the "visit booked" rule's own message called off, where their say-so to texts came
 * from, and the address found on the map. `geocode` runs the map lookup (in the background, from a
 * request); `typed`, from the form's own page, as confirmBooking takes it.
 */
export async function finishFormBooking(
  env: Env,
  admin: Db,
  booking: FormBookingRow,
  payment: { amount: number; fee: number; ref: string; received_at: string } | null,
  baseUrl: string | null,
  options: { geocode?: (work: Promise<unknown>) => void; typed?: { email?: string; phone?: string } } = {},
) {
  const { data, error } = await admin.rpc("confirm_form_booking", { p_booking: booking.id, p_payment: payment ? asJson({ amount: payment.amount, fee: payment.fee, ref: payment.ref, received_at: payment.received_at, method: "card" }) : undefined });
  if (error) {
    if (error.code === "CBGON") throw new BookingRefused("That time was let go before it was booked. Please pick a time again.");
    if (error.code === "CBPAY") throw new HttpError(402, "The deposit hasn't been paid yet.");
    throw dbError(error);
  }
  const made = data as unknown as Confirmed;
  let told = { emailed: false, texted: false };
  if (!made.new) return { made, told };
  if (made.job_id && made.every_weeks) {
    // Its later visits, a year ahead, as the nightly task makes any recurring job's.
    try {
      const { materializeJob, recurringJob } = await import("../tasks");
      const job = await recurringJob(admin, made.job_id);
      if (job) await materializeJob(admin, job);
    } catch (problem) {
      console.error("A booked job's later visits weren't made now; the nightly task makes them", problem);
    }
  }
  told = await confirmBooking(
    env, admin,
    {
      companyId: booking.company_id, clientId: made.client_id, requestId: made.request_id, visitId: made.visit_id, title: booking.title, startsAt: made.starts_at,
      booked: made.booked, text: Boolean(booking.phone), details: (t) => pricedWords(booking, t), typed: options.typed,
    },
    baseUrl,
  );
  if (made.visit_id) await callOffBookedNotice(admin, made.visit_id);
  if (booking.phone && (await smsReady(env, booking.company_id))) await noteTextConsent(admin, booking.company_id, made.client_id, booking.phone, "booking_form");
  if (made.new_property && made.property_id && booking.address?.line1) {
    const address = booking.address;
    const work = (async () => {
      const { data: property } = await admin.from("properties").select("country").eq("id", made.property_id!).maybeSingle();
      const hit = await geocodeAddress([address.line1, address.city, address.postal_code].filter(Boolean).join(", "), { country: property?.country });
      if (hit) await saveLocation(admin, made.property_id!, hit);
    })().catch((problem) => console.error("A booked address wasn't found on the map", problem));
    if (options.geocode) options.geocode(work);
    else await work;
  }
  return { made, told };
}

/** Where the client comes back to from Stripe's page: the form's own page, with the booking. */
export const returnUrls = (baseUrl: string, companySlug: string, formSlug: string, bookingId: string) => {
  const page = `${baseUrl}/book/${encodeURIComponent(companySlug)}/${encodeURIComponent(formSlug)}?booking=${bookingId}`;
  return { successUrl: `${page}&session={CHECKOUT_SESSION_ID}`, cancelUrl: `${page}&cancelled=1` };
};

/**
 * A client books priced services at a time on a form. The items are priced again from the price list
 * as it is now, and the time checked again against the form's openings and then by the database. With
 * a deposit, Stripe's page to pay it on is opened and its address returned; without one, it's booked.
 */
export async function bookPricedTime(
  env: Env,
  admin: Db,
  company: PricedCompany,
  form: PricedForm,
  input: PricedBookingInput,
  page: { baseUrl: string; companySlug: string; formSlug: string; geocode?: (work: Promise<unknown>) => void },
  now = new Date(),
) {
  const { offered, everyJob } = await formMenu(admin, company, form);
  const byId = new Map(offered.map((s) => [s.id, s]));
  const ids = [...new Set(input.services)];
  if (ids.some((id) => !byId.has(id))) throw new HttpError(409, "A service you picked isn't offered online anymore. Refresh the page and pick again.");
  const picked = ids.map((id) => item(byId.get(id)!));
  const problem = bookingProblem(picked);
  if (problem) throw new HttpError(400, problem);

  const tz = company.timezone || "UTC";
  const start = new Date(input.starts_at);
  const day = await formOpenings(admin, company, form, { now, from: localDate(start, tz), days: 1 });
  if (!day.slots.some((s) => Date.parse(s.starts_at!) === start.getTime())) throw new BookingRefused(TAKEN);

  const deposit = await formDeposit(env, admin, company, form);
  const price = bookingPrice(picked, { everyJob, settings: company.settings, taxRate: taxRate(company.settings), deposit });
  const currency = (company.currency || "USD").toUpperCase();
  const { data: held, error } = await admin.rpc("hold_form_booking", {
    p_company: company.id, p_form: form.id, p_name: input.name,
    // Null, not left out, when one wasn't typed: the database is asked for the function by the names it's sent.
    p_email: (input.email ?? null) as string, p_phone: (input.phone ?? null) as string,
    p_address: asJson(input.address), p_answers: asJson(input.answers), p_starts_at: start.toISOString(),
    p_booking: asJson({
      title: price.title, notes: answersText(form.questions, input.answers), lines: price.lines, every_weeks: price.every_weeks,
      subtotal: price.subtotal, tax_rate: taxRate(company.settings), tax: price.tax, total: price.total, per_visit: price.per_visit, deposit: price.deposit, currency,
    }),
    p_hold_minutes: price.deposit > 0 ? HOLD_TO_PAY_MIN : HOLD_TO_BOOK_MIN,
    p_promo: input.promo ?? undefined, p_web_visit: input.web_visit ? asJson(input.web_visit) : undefined,
  });
  if (error) {
    if (error.code === "CBTKN" || error.code === "CBFUL") throw new BookingRefused(TAKEN);
    if (error.code === "CBONE") {
      throw new BookingRefused(`There's already a booking with this email or phone. To change it, ${company.phone ? `call us at ${company.phone}` : "get in touch with us"}.`);
    }
    throw dbError(error);
  }
  const bookingId = (held as { booking_id: string }).booking_id;
  const booking = (await formBooking(admin, company.id, bookingId))!;

  if (price.deposit <= 0) {
    const { made, told } = await finishFormBooking(env, admin, booking, null, page.baseUrl, { geocode: page.geocode, typed: { email: input.email, phone: input.phone } });
    return { status: "booked" as const, booking, made, told };
  }

  let checkout: { id: string; url: string };
  try {
    checkout = await bookingCheckout(env, admin, company.id, {
      id: bookingId, title: price.title, deposit: price.deposit, email: input.email ?? null, expiresAt: new Date(now.getTime() + PAY_PAGE_MIN * 60_000),
    }, returnUrls(page.baseUrl, page.companySlug, page.formSlug, bookingId));
  } catch (problem) {
    // Nothing to pay on: the time goes back at once.
    await noteFailedWrite(admin.from("form_bookings").update({ status: "released" }).eq("id", bookingId).eq("status", "held"), "give back a booking's time", { company_id: company.id, booking_id: bookingId });
    console.error("A booking's payment page couldn't be opened", problem);
    throw new HttpError(502, `We couldn't open the payment page just now. Try again in a moment${company.phone ? `, or call us at ${company.phone}` : ""}.`);
  }
  const saved = await admin.from("form_bookings").update({ checkout_id: checkout.id }).eq("id", bookingId);
  if (saved.error) throw dbError(saved.error);
  return { status: "pay" as const, booking: { ...booking, checkout_id: checkout.id }, checkout_url: checkout.url };
}

/**
 * Stripe says a booking's page was paid (the webhook), or the client came back from it (the return
 * page): booked, if it was paid, with what Stripe took. True when it's booked now.
 */
export async function paidFormBooking(env: Env, admin: Db, companyId: string, bookingId: string, sessionId: string, baseUrl: string | null) {
  const booking = await formBooking(admin, companyId, bookingId);
  if (!booking || booking.checkout_id !== sessionId) return { booking, booked: false };
  if (booking.status === "booked") return { booking, booked: true };
  const paid = await bookingCheckoutPaid(env, admin, companyId, bookingId, sessionId);
  if (!paid?.paid) return { booking, booked: false };
  await finishFormBooking(env, admin, booking, paid, baseUrl);
  return { booking: await formBooking(admin, companyId, bookingId), booked: true };
}

/** The client left Stripe's page without paying: the time goes back, and the page is closed so it can't be paid later. */
export async function releaseFormBooking(env: Env, admin: Db, booking: FormBookingRow) {
  if (booking.status !== "held") return;
  const { error } = await admin.from("form_bookings").update({ status: "released" }).eq("id", booking.id).eq("status", "held");
  if (error) throw dbError(error);
  if (booking.checkout_id) await expireBookingCheckout(env, admin, booking.company_id, booking.checkout_id);
}

/** What the page shows about a booking: never who booked it, only what and when, and what was paid. */
export async function bookingSummary(env: Env, admin: Db, company: PricedCompany, booking: FormBookingRow) {
  const held = booking.status === "held" && booking.hold_until !== null && Date.parse(booking.hold_until) > Date.now();
  const booked = booking.status === "booked";
  const [canEmail, canText] = booked ? await Promise.all([emailReady(env, company.id), smsReady(env, company.id)]) : [false, false];
  return {
    id: booking.id,
    status: booked ? ("booked" as const) : held ? ("held" as const) : ("released" as const),
    // A job made at once is booked; one the office OKs is asked for.
    confirmed: booked && booking.makes === "job",
    title: booking.title,
    starts_at: booking.starts_at,
    ends_at: booking.ends_at,
    lines: (booking.lines ?? []).map((l) => ({ name: l.name, price: Number(l.unit_price), every_weeks: l.every_weeks, every_job: l.every_job })),
    every_weeks: booking.every_weeks,
    subtotal: Number(booking.subtotal),
    tax: Number(booking.tax),
    total: Number(booking.total),
    per_visit: booking.per_visit === null ? null : Number(booking.per_visit),
    deposit: Number(booking.deposit),
    paid: booking.paid_at !== null,
    currency: booking.currency || (company.currency || "USD").toUpperCase(),
    emailed: booked && Boolean(booking.email) && canEmail,
    texted: booked && Boolean(booking.phone) && canText,
    // Without the address: this page opens from its link, so it says nothing of who booked or where.
    ...(booked && booking.visit_id && { calendar: bookingCalendar(company, { id: booking.visit_id, title: booking.title, starts_at: booking.starts_at, ends_at: booking.ends_at }, null, savedLocale((company.settings as Record<string, unknown> | null)?.locale)) }),
  };
}
