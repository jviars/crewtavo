/**
 * The records a generated website's live slots are filled from. Everything here is read with the
 * server's own key because publishing is a company job, but every query is held to the one company
 * whose site it is. Only material already meant for clients or the public goes in: active services
 * and their prices, Google reviews, service areas, published showcases, the public forms and the
 * booking embed. Never client names, jobs, prices someone hasn't published, or secrets.
 */
import { EMBED_HEIGHT } from "@crewtavo/core/bookingEmbed";
import { forClients, translator, type Translate } from "@crewtavo/core/i18n";
import { marketingOn } from "@crewtavo/core/marketing";
import { isFresh, profileLink, quoteReviews, reviewsFreshSince, type QuoteReview } from "@crewtavo/core/reviews";
import { moneyShort } from "@crewtavo/core/subOffers";
import { dbError, HttpError } from "../lib/http";
import type { Db } from "../lib/supabase";

export interface WebsiteCompany {
  id: string;
  name: string;
  slug: string;
  phone: string | null;
  email: string | null;
  website: string | null;
  currency: string;
  country: string;
  address: { line1?: string; line2?: string; city?: string; region?: string; postal_code?: string };
  locale: "en" | "es";
  logo_path: string | null;
}

export interface WebsiteService {
  id: string;
  name: string;
  description: string | null;
  category: string | null;
  unit: string;
  unit_price: number;
  price: string;
  picture: string | null;
  picture_width: number | null;
  picture_height: number | null;
  updated_at: string;
}

export interface WebsiteReviews {
  rating: number | null;
  count: number | null;
  link: string | null;
  items: QuoteReview[];
}

export interface WebsiteArea {
  id: string;
  name: string;
  zips: string[];
  updated_at: string;
}

export interface WebsiteShowcase {
  id: string;
  title: string;
  description: string;
  show_town: boolean;
  published_at: string | null;
  updated_at: string;
  photos: Array<{ id: number; role: string; public_path: string | null; sort: number }>;
}

export interface WebsiteFormSlot {
  id: string;
  name: string;
  action: string;
  bot_check: "off" | "script" | "turnstile";
  turnstile_site_key: string | null;
  promo: boolean;
  updated_at: string;
}

export interface WebsiteBookingSlot {
  id: string;
  name: string;
  url: string;
  height: number;
  updated_at: string;
}

export interface WebsiteLiveData {
  company: WebsiteCompany;
  services: WebsiteService[];
  reviews: WebsiteReviews | null;
  areas: WebsiteArea[];
  showcases: WebsiteShowcase[];
  quote_form: WebsiteFormSlot | null;
  careers_form: WebsiteFormSlot | null;
  promo_codes: boolean;
  booking: WebsiteBookingSlot | null;
}

const number = (value: unknown) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};

const fail = (error: { message: string } | null) => {
  if (error) throw dbError(error);
};

const appOn = (settings: Record<string, unknown>, key: string) => (settings[key] as { enabled?: unknown } | undefined)?.enabled === true;

/** The language client-facing slots use: the business's own language choice, defaulting to English. */
export function slotTranslator(company: WebsiteCompany): Translate {
  return forClients(translator(company.locale));
}

/**
 * Load the live records for one company. `base` is this Crewtavo's own public origin, because the
 * form actions and booking frame point back to it from the static website.
 */
export async function loadWebsiteLiveData(admin: Db, companyId: string, base: string): Promise<WebsiteLiveData> {
  const home = base.replace(/\/$/, "");
  const companyResult = await admin.from("companies").select("id, name, slug, phone, email, website, currency, country, address, settings").eq("id", companyId).maybeSingle();
  fail(companyResult.error);
  const row = companyResult.data;
  if (!row) throw new HttpError(404, "The company wasn't found.");
  const settings = (row.settings ?? {}) as Record<string, unknown>;
  const branding = (settings.branding ?? {}) as { logo?: unknown };
  const company: WebsiteCompany = {
    id: row.id,
    name: row.name,
    slug: row.slug,
    phone: row.phone ?? null,
    email: row.email ?? null,
    website: row.website ?? null,
    currency: row.currency ?? "USD",
    country: row.country ?? "US",
    address: ((row.address ?? {}) as WebsiteCompany["address"]) || {},
    locale: settings.locale === "es" ? "es" : "en",
    logo_path: typeof branding.logo === "string" ? branding.logo : null,
  };

  const servicesResult = await admin
    .from("services")
    .select("id, name, description, category, unit, unit_price, picture, picture_width, picture_height, updated_at")
    .eq("company_id", companyId)
    .eq("active", true)
    .order("sort")
    .order("name")
    .limit(80);
  fail(servicesResult.error);
  const services = (servicesResult.data ?? []).map((service) => ({
    id: service.id,
    name: service.name,
    description: service.description ?? null,
    category: service.category ?? null,
    unit: service.unit,
    unit_price: number(service.unit_price),
    price: moneyShort(number(service.unit_price), company.currency),
    picture: service.picture ?? null,
    picture_width: service.picture_width ?? null,
    picture_height: service.picture_height ?? null,
    updated_at: service.updated_at,
  }));

  const areasResult = await admin.from("zones").select("id, name, zips, updated_at").eq("company_id", companyId).order("name").limit(80);
  fail(areasResult.error);
  const areas = (areasResult.data ?? []).map((zone) => ({ id: zone.id, name: zone.name, zips: zone.zips ?? [], updated_at: zone.updated_at }));

  const formsResult = appOn(settings, "website_forms") || appOn(settings, "careers")
    ? await admin.from("website_forms").select("id, kind, key, name, bot_check, updated_at").eq("company_id", companyId).order("created_at").limit(20)
    : { data: [], error: null };
  fail(formsResult.error);
  let turnstileSiteKey: string | null = null;
  if ((formsResult.data ?? []).some((form) => form.bot_check === "turnstile")) {
    const turnstile = await admin.from("website_form_turnstile").select("site_key").eq("company_id", companyId).maybeSingle();
    fail(turnstile.error);
    turnstileSiteKey = turnstile.data?.site_key ?? null;
  }
  const promoResult = await admin.from("promo_codes").select("id", { count: "exact", head: true }).eq("company_id", companyId).eq("active", true);
  fail(promoResult.error);
  const formSlot = (kind: "contact" | "careers"): WebsiteFormSlot | null => {
    if (!appOn(settings, kind === "careers" ? "careers" : "website_forms")) return null;
    const form = (formsResult.data ?? []).find((row) => row.kind === kind);
    if (!form) return null;
    return {
      id: form.id,
      name: form.name,
      action: `${home}/f/${form.key}`,
      bot_check: form.bot_check === "script" || form.bot_check === "turnstile" ? form.bot_check : "off",
      turnstile_site_key: turnstileSiteKey,
      promo: (promoResult.count ?? 0) > 0,
      updated_at: form.updated_at,
    };
  };

  const bookingResult = await admin.from("intake_forms").select("id, slug, name, active, updated_at").eq("company_id", companyId).eq("active", true).order("created_at").limit(1).maybeSingle();
  fail(bookingResult.error);
  const booking = bookingResult.data
    ? {
        id: bookingResult.data.id,
        name: bookingResult.data.name,
        url: `${home}/book/${encodeURIComponent(company.slug)}/${encodeURIComponent(bookingResult.data.slug)}`,
        height: EMBED_HEIGHT,
        updated_at: bookingResult.data.updated_at,
      }
    : null;

  let showcases: WebsiteShowcase[] = [];
  if (marketingOn(settings)) {
    const showcaseResult = await admin
      .from("showcases")
      .select("id, title, description, show_town, published_at, updated_at")
      .eq("company_id", companyId)
      .eq("status", "published")
      .order("published_at", { ascending: false })
      .limit(12);
    fail(showcaseResult.error);
    const found = showcaseResult.data ?? [];
    const photosResult = found.length
      ? await admin.from("showcase_photos").select("id, company_id, showcase_id, role, public_path, sort").eq("company_id", companyId).in("showcase_id", found.map((row) => row.id)).order("sort").limit(100)
      : { data: [], error: null };
    fail(photosResult.error);
    const photos = new Map<string, WebsiteShowcase["photos"]>();
    for (const photo of photosResult.data ?? []) {
      if (!photo.public_path) continue;
      const list = photos.get(photo.showcase_id) ?? [];
      if (list.length < 8) list.push({ id: photo.id, role: photo.role, public_path: photo.public_path, sort: photo.sort });
      photos.set(photo.showcase_id, list);
    }
    showcases = found.map((showcase) => ({ ...showcase, photos: photos.get(showcase.id) ?? [] }));
  }

  let reviews: WebsiteReviews | null = null;
  if (marketingOn(settings)) {
    const syncResult = await admin.from("review_syncs").select("location_id, average_rating, total_reviews, last_synced_at").eq("company_id", companyId).maybeSingle();
    fail(syncResult.error);
    const sync = syncResult.data;
    if (sync?.location_id) {
      const fields = "reviewer_name, reviewer_anonymous, rating, comment, posted_at, quote_pick, deleted_at";
      const since = reviewsFreshSince();
      const live = () => admin.from("reviews").select(fields).eq("company_id", companyId).eq("location_id", sync.location_id!).is("deleted_at", null).gt("seen_at", since);
      const [picked, newest, app] = await Promise.all([
        live().not("quote_pick", "is", null).order("quote_pick").limit(3),
        live().eq("rating", 5).not("comment", "is", null).order("posted_at", { ascending: false }).limit(20),
        admin.from("integrations").select("settings").match({ company_id: companyId, provider: "google_business" }).maybeSingle(),
      ]);
      fail(picked.error);
      fail(newest.error);
      fail(app.error);
      const items = quoteReviews(picked.data?.length ? picked.data : (newest.data ?? []));
      const heard = isFresh(sync.last_synced_at);
      const count = heard ? (sync.total_reviews ?? null) : null;
      if (items.length || Number(count) > 0) {
        const business = (app.data?.settings ?? {}) as { location?: string };
        reviews = {
          rating: !heard || sync.average_rating === null ? null : Number(sync.average_rating),
          count,
          link: business.location === sync.location_id ? profileLink(business as never) : null,
          items,
        };
      }
    }
  }

  return {
    company,
    services,
    reviews,
    areas,
    showcases,
    quote_form: formSlot("contact"),
    careers_form: formSlot("careers"),
    promo_codes: (promoResult.count ?? 0) > 0,
    booking,
  };
}

/** The records, without clocks or signed addresses, in one stable order: what a refresh compares. */
function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => [key, stable(item)]),
  );
}
export const websiteLiveDataJson = (data: WebsiteLiveData) => JSON.stringify(stable(data));
