/**
 * Turning a website project's page into the file a browser gets. The source HTML is Tavo's design,
 * but publishing never trusts it: it is parsed, scripts and remote references are already stripped
 * by the board rules, stylesheet files are folded in, project pictures become files beside the page,
 * and each Crewtavo live slot is replaced with plain markup carrying the records as they are now.
 * What comes out is ordinary HTML a static host can serve — no framework, no hydration, no build.
 */
import { createHash } from "node:crypto";
import { parse, parseFragment, serialize } from "parse5";
import type { DefaultTreeAdapterMap } from "parse5";
import { embedCode } from "@crewtavo/core/bookingEmbed";
import { designFontFaces, designFontsIn } from "@crewtavo/core/designFonts";
import type { Translate } from "@crewtavo/core/i18n";
import { TURNSTILE_SCRIPT } from "@crewtavo/core/websiteForms";
import { validateWebsitePage, websiteLinkTarget, websitePageAddress } from "@crewtavo/core/assistantWebsite";
import type { LocalBusiness, WithContext } from "schema-dts";
import { cleanBoardCss, sanitizeBoardHtml } from "./boardHtml";
import type { WebsiteLiveData, WebsiteService, WebsiteShowcase } from "./assistantWebsiteData";

type Node = DefaultTreeAdapterMap["node"];
type Element = DefaultTreeAdapterMap["element"];
type ParentNode = DefaultTreeAdapterMap["parentNode"];

export interface WebsiteSnapshotFile {
  id: string;
  kind: string;
  version: number;
  publish?: boolean;
  content?: string | null;
  storage_path?: string | null;
  size_bytes?: number | null;
}

export interface WebsiteRenderAsset {
  key: string;
  kind: "project" | "service" | "showcase" | "company";
  storage_path: string;
  output_path: string;
}

export interface WebsiteRenderOptions {
  pagePath: string;
  files: Record<string, WebsiteSnapshotFile>;
  data: WebsiteLiveData;
  /** Whose website this is: its pictures may only come from this company's and this project's folders. */
  owner: WebsiteFileOwner;
  t: Translate;
  /** publish writes asset paths into the site; preview uses the address this callback returns. */
  mode: "preview" | "publish";
  /** Preview only: the signed address for a storage path (project pictures and records). */
  previewUrl?: (storagePath: string) => string | null;
  /** Publish only: the site's own origin, once known, for canonical and search data. */
  siteUrl?: string | null;
  /** This Crewtavo's own public origin: form actions, booking frames and check scripts. */
  appUrl: string;
}

export interface WebsiteRenderResult {
  html: string;
  assets: WebsiteRenderAsset[];
  /** Each live slot kind found on the page and the stable record JSON it was filled with. */
  slots: Partial<Record<"services" | "reviews" | "areas" | "showcases" | "quote_form" | "book" | "careers", string>>;
  /** The files of the typefaces the page uses from Crewtavo's own (core designFonts). */
  fonts: string[];
}

const childrenOf = (node: Node): Node[] => ("childNodes" in node ? (node.childNodes as Node[]) : []);
const isElement = (node: Node): node is Element => "tagName" in node && Array.isArray((node as Element).attrs);
const attr = (element: Element, name: string) => element.attrs.find((a) => a.name === name)?.value ?? null;
const setAttr = (element: Element, name: string, value: string) => {
  const existing = element.attrs.find((a) => a.name === name);
  if (existing) existing.value = value;
  else element.attrs.push({ name, value, namespace: undefined, prefix: undefined });
};

function* walk(node: Node): Generator<Element> {
  if (isElement(node)) yield node;
  for (const child of childrenOf(node)) yield* walk(child);
}

const escapeHtml = (value: unknown) =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const normalizePath = (path: string) => {
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return parts.join("/");
};

const resolvePath = (href: string, pagePath: string) => {
  if (href.startsWith("/")) return normalizePath(href.slice(1));
  const base = pagePath.includes("/") ? pagePath.slice(0, pagePath.lastIndexOf("/")) : "";
  return normalizePath(`${base}/${href}`);
};

const extensionOf = (path: string) => {
  const ext = /\.([A-Za-z0-9]{1,8})$/.exec(path)?.[1]?.toLowerCase();
  return ext && /^[a-z0-9]+$/.test(ext) ? ext : "bin";
};

export interface WebsiteFileOwner {
  companyId: string;
  projectId: string;
}

/** The one folder of the files bucket a website project's own pictures are kept in (assistant_project_picture_change). */
export const websiteProjectFolder = (owner: WebsiteFileOwner) => `${owner.companyId}/assistant-projects/${owner.projectId}/`;

/**
 * Whether a stored file may go into a website. Publishing copies files with the server's key, so the
 * path itself is checked rather than trusted from a row: a project picture must be in that project's
 * own folder and a record's picture (a service's, a showcase's) in its company's, as one plain key
 * with no empty, "." or ".." part. Anything else is left out of the page and never read.
 */
export function websiteFileAllowed(kind: WebsiteRenderAsset["kind"], storagePath: string, owner: WebsiteFileOwner): boolean {
  if (!storagePath || storagePath.length > 600 || storagePath.includes("\\")) return false;
  if (storagePath.split("/").some((part) => part === "" || part === "." || part === "..")) return false;
  return storagePath.startsWith(kind === "project" ? websiteProjectFolder(owner) : `${owner.companyId}/`);
}

/** The fixed project picture reference inside HTML or CSS, as one lower-case id. */
const PROJECT_REF = /crewtavo:file\/[0-9a-f-]{36}/gi;

function replaceNode(element: Element, html: string) {
  const parent = element.parentNode as ParentNode | null;
  if (!parent || !("childNodes" in parent)) return;
  const siblings = parent.childNodes as Node[];
  const at = siblings.indexOf(element as Node);
  if (at < 0) return;
  const fragment = parseFragment(html);
  const replacement = fragment.childNodes as Node[];
  for (const child of replacement) (child as { parentNode?: unknown }).parentNode = parent;
  siblings.splice(at, 1, ...replacement);
  element.childNodes = [];
}

function appendToHead(document: DefaultTreeAdapterMap["document"], html: string) {
  const head = [...walk(document as Node)].find((element) => element.tagName.toLowerCase() === "head");
  if (!head) return;
  const fragment = parseFragment(html);
  for (const child of fragment.childNodes as Node[]) {
    (child as { parentNode?: unknown }).parentNode = head;
    (head.childNodes as Node[]).push(child);
  }
}

/** One file reference's place in the published site: stable by what is copied, so two records sharing one picture share one file. */
function assetPath(kind: WebsiteRenderAsset["kind"], storagePath: string, extension: string) {
  const name = (storagePath.split("/").pop() ?? "file").replace(/\.[A-Za-z0-9]{1,8}$/, "").replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-|-$/g, "").slice(0, 42) || "file";
  const hash = createHash("sha256").update(storagePath).digest("hex").slice(0, 12);
  return `assets/${kind}/${name}-${hash}.${extension}`;
}

/** The fixed wrapper class names Tavo designs around, with item classes beneath them. */
export const WEBSITE_SLOT_CLASSES = {
  services: "crewtavo-live-services",
  reviews: "crewtavo-live-reviews",
  areas: "crewtavo-live-areas",
  showcases: "crewtavo-live-showcases",
  quote_form: "crewtavo-live-quote-form",
  book: "crewtavo-live-booking",
  careers: "crewtavo-live-careers",
} as const;

function checkMarkup(action: string, botCheck: "off" | "script" | "turnstile", siteKey: string | null) {
  if (botCheck === "script") return { inside: "", page: `<script src="${escapeHtml(`${action.replace(/\/+$/, "")}/check.js`)}" async></script>` };
  if (botCheck === "turnstile" && siteKey) {
    return {
      inside: `<div class="cf-turnstile" data-sitekey="${escapeHtml(siteKey)}"></div>`,
      page: `<script src="${TURNSTILE_SCRIPT}" async defer></script>`,
    };
  }
  return { inside: "", page: "" };
}

function servicesMarkup(data: WebsiteLiveData, t: Translate, urlFor: (kind: WebsiteRenderAsset["kind"], id: string, storagePath: string) => string, mode: "preview" | "publish") {
  if (!data.services.length) {
    return mode === "preview" ? `<div class="crewtavo-services-empty"><p>${escapeHtml(t("No services yet — this fills itself from price list items marked Book online."))}</p></div>` : "";
  }
  return `<div class="${WEBSITE_SLOT_CLASSES.services}">${data.services
    .map((service: WebsiteService) => {
      const src = service.picture ? urlFor("service", service.id, service.picture) : "";
      const picture = src ? `<div class="service-photo"><img src="${escapeHtml(src)}" alt="${escapeHtml(service.name)}" loading="lazy"></div>` : "";
      const price = service.unit_price > 0 ? `<p class="service-price">${escapeHtml(service.price)}</p>` : "";
      return `<article class="service-item" data-service-id="${escapeHtml(service.id)}">${picture}<div class="service-copy"><h3 class="service-name">${escapeHtml(service.name)}</h3>${service.description ? `<p class="service-description">${escapeHtml(service.description)}</p>` : ""}${price}</div></article>`;
    })
    .join("")}</div>`;
}

function reviewsMarkup(data: WebsiteLiveData, t: Translate, mode: "preview" | "publish") {
  const reviews = data.reviews;
  if (!reviews) return mode === "preview" ? `<div class="crewtavo-reviews-empty"><p>${escapeHtml(t("No reviews yet — this fills itself when Google reviews are synced."))}</p></div>` : "";
  const stars = (rating: number) => `<span class="review-stars" aria-label="${escapeHtml(t("{count} out of 5 stars", { count: rating }))}">${"★".repeat(Math.max(1, Math.min(5, Math.round(rating))))}</span>`;
  const summary = reviews.rating !== null && reviews.count !== null ? `<div class="reviews-summary"><strong>${reviews.rating.toFixed(1)}</strong> ${stars(reviews.rating)} <span>${escapeHtml(t("{count} Google reviews", { count: reviews.count }))}</span></div>` : "";
  const items = reviews.items
    .map((review) => `<figure class="review-item">${stars(review.rating)}<blockquote>${escapeHtml(review.text)}</blockquote><figcaption>${escapeHtml(review.name)}<time datetime="${escapeHtml(review.date)}">${escapeHtml(review.date)}</time></figcaption></figure>`)
    .join("");
  const link = reviews.link ? `<p class="reviews-link"><a href="${escapeHtml(reviews.link)}" rel="noopener">${escapeHtml(t("Read the reviews on Google"))}</a></p>` : "";
  return `<div class="${WEBSITE_SLOT_CLASSES.reviews}">${summary}<div class="reviews-list">${items}</div>${link}</div>`;
}

function areasMarkup(data: WebsiteLiveData, t: Translate, mode: "preview" | "publish") {
  if (!data.areas.length) return mode === "preview" ? `<div class="crewtavo-areas-empty"><p>${escapeHtml(t("No service areas yet — this fills itself from Areas."))}</p></div>` : "";
  return `<div class="${WEBSITE_SLOT_CLASSES.areas}"><ul class="areas-list">${data.areas
    .map((area) => `<li class="area-item"><strong>${escapeHtml(area.name)}</strong>${area.zips.length ? `<span class="area-zips">${area.zips.map((zip) => `<span>${escapeHtml(zip)}</span>`).join("")}</span>` : ""}</li>`)
    .join("")}</ul></div>`;
}

function showcasesMarkup(data: WebsiteLiveData, t: Translate, urlFor: (kind: WebsiteRenderAsset["kind"], id: string, storagePath: string) => string, mode: "preview" | "publish") {
  if (!data.showcases.length) return mode === "preview" ? `<div class="crewtavo-showcases-empty"><p>${escapeHtml(t("No showcases yet — this fills itself when one is published."))}</p></div>` : "";
  const showcaseHtml = (showcase: WebsiteShowcase) => {
    const photos = showcase.photos
      .map((photo) => ({ photo, src: photo.public_path ? urlFor("showcase", String(photo.id), photo.public_path) : "" }))
      .filter(({ src }) => src)
      .map(({ photo, src }) => `<img class="showcase-photo showcase-${escapeHtml(photo.role)}" src="${escapeHtml(src)}" alt="${escapeHtml(showcase.title)}" loading="lazy">`)
      .join("");
    return `<article class="showcase-item"><div class="showcase-photos">${photos}</div><div class="showcase-copy"><h3>${escapeHtml(showcase.title)}</h3>${showcase.description ? `<p>${escapeHtml(showcase.description)}</p>` : ""}</div></article>`;
  };
  return `<div class="${WEBSITE_SLOT_CLASSES.showcases}">${data.showcases.map(showcaseHtml).join("")}</div>`;
}

function quoteFormMarkup(data: WebsiteLiveData, t: Translate) {
  const form = data.quote_form;
  if (!form) return "";
  const check = checkMarkup(form.action, form.bot_check, form.turnstile_site_key);
  const html = `<form class="${WEBSITE_SLOT_CLASSES.quote_form}" action="${escapeHtml(form.action)}" method="POST">
<label class="field"><span>${escapeHtml(t("Name"))}</span><input type="text" name="name" autocomplete="name" required></label>
<label class="field"><span>${escapeHtml(t("Email"))}</span><input type="email" name="email" autocomplete="email" required></label>
<label class="field"><span>${escapeHtml(t("Phone"))}</span><input type="tel" name="phone" autocomplete="tel"></label>
<label class="field"><span>${escapeHtml(t("Address"))}</span><input type="text" name="address" autocomplete="street-address"></label>
<label class="field field-wide"><span>${escapeHtml(t("Message"))}</span><textarea name="message" rows="5" required></textarea></label>
${form.promo ? `<label class="field"><span>${escapeHtml(t("Promo code"))}</span><input type="text" name="promo" autocomplete="off"></label>` : ""}
<input type="text" name="_gotcha" class="crewtavo-check-field" style="display:none" tabindex="-1" autocomplete="off" aria-hidden="true">
${check.inside}
<button class="submit" type="submit">${escapeHtml(t("Send"))}</button>
</form>${check.page}`;
  return html;
}

function careersMarkup(data: WebsiteLiveData, t: Translate) {
  const form = data.careers_form;
  if (!form) return "";
  const check = checkMarkup(form.action, form.bot_check, form.turnstile_site_key);
  return `<form class="${WEBSITE_SLOT_CLASSES.careers}" action="${escapeHtml(form.action)}" method="POST" enctype="multipart/form-data">
<label class="field"><span>${escapeHtml(t("Name"))}</span><input type="text" name="name" autocomplete="name" required></label>
<label class="field"><span>${escapeHtml(t("Email"))}</span><input type="email" name="email" autocomplete="email" required></label>
<label class="field"><span>${escapeHtml(t("Phone"))}</span><input type="tel" name="phone" autocomplete="tel" required></label>
<label class="field"><span>${escapeHtml(t("City and state"))}</span><input type="text" name="location" autocomplete="address-level2"></label>
<label class="field"><span>${escapeHtml(t("Position"))}</span><input type="text" name="position"></label>
<label class="field"><span>${escapeHtml(t("When can you start?"))}</span><input type="text" name="start_date"></label>
<label class="field"><span>${escapeHtml(t("Availability"))}</span><select name="availability"><option>${escapeHtml(t("Full-time"))}</option><option>${escapeHtml(t("Part-time"))}</option><option>${escapeHtml(t("Seasonal"))}</option></select></label>
<label class="field"><span>${escapeHtml(t("Years of experience"))}</span><input type="text" name="experience"></label>
<label class="field"><span>${escapeHtml(t("Valid driver's license?"))}</span><select name="drivers_license"><option>${escapeHtml(t("Yes"))}</option><option>${escapeHtml(t("No"))}</option></select></label>
<label class="field"><span>${escapeHtml(t("Résumé"))}</span><input type="file" name="resume" accept=".pdf,.doc,.docx,.odt,.rtf,.pages"></label>
<label class="field field-wide"><span>${escapeHtml(t("Tell us about yourself"))}</span><textarea name="message" rows="5"></textarea></label>
<label class="field"><span>${escapeHtml(t("How did you hear about the job?"))}</span><input type="text" name="heard_from"></label>
<input type="text" name="_gotcha" class="crewtavo-check-field" style="display:none" tabindex="-1" autocomplete="off" aria-hidden="true">
${check.inside}
<button class="submit" type="submit">${escapeHtml(t("Apply"))}</button>
</form>${check.page}`;
}

function bookingMarkup(data: WebsiteLiveData) {
  const booking = data.booking;
  if (!booking) return "";
  return `<div class="${WEBSITE_SLOT_CLASSES.book}">${embedCode(booking.url, booking.name)}</div>`;
}

function titleAndDescription(document: DefaultTreeAdapterMap["document"], fallback: string) {
  const elements = [...walk(document as Node)];
  const title = elements.find((element) => element.tagName.toLowerCase() === "title");
  const words = title?.childNodes.map((node) => ("value" in node ? String(node.value) : "")).join("").trim() || fallback;
  const meta = elements.find((element) => element.tagName.toLowerCase() === "meta" && (attr(element, "name") ?? "").toLowerCase() === "description");
  return { title: words, description: meta ? (attr(meta, "content") ?? "") : "" };
}

type LocalBusinessNode = Extract<LocalBusiness, { "@type": "LocalBusiness" }>;

/** The business for search engines: what its public pages already show, never its street address or email. */
function localBusinessJson(data: WebsiteLiveData, pageUrl: string, image: string | null) {
  const json: WithContext<LocalBusinessNode> = {
    "@context": "https://schema.org",
    "@type": "LocalBusiness",
    name: data.company.name,
    url: pageUrl,
    ...(image ? { image } : {}),
    ...(data.company.phone ? { telephone: data.company.phone } : {}),
    ...(data.areas.length ? { areaServed: data.areas.map((area) => area.name) } : {}),
    ...(data.reviews?.rating && data.reviews.count ? { aggregateRating: { "@type": "AggregateRating", ratingValue: data.reviews.rating, reviewCount: data.reviews.count } } : {}),
  };
  return JSON.stringify(json).replace(/</g, "\\u003c");
}

function hostOfUrl(url: string) {
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}

/**
 * Render one publishable HTML page. Missing project files and missing records never throw here:
 * a page the owner is still building still previews, and a live slot with nothing public yet is
 * simply empty on the published site.
 */
export function renderWebsitePage(options: WebsiteRenderOptions): WebsiteRenderResult {
  const page = options.files[options.pagePath];
  if (!page || page.kind !== "page" || typeof page.content !== "string") throw new Error(`The page ${options.pagePath} isn't in the website.`);
  const assets: WebsiteRenderAsset[] = [];
  const assetKeys = new Set<string>();
  const byId = new Map(Object.values(options.files).filter((file) => file.storage_path).map((file) => [file.id, file]));

  const urlForStorage = (kind: WebsiteRenderAsset["kind"], storagePath: string) => {
    if (!websiteFileAllowed(kind, storagePath, options.owner)) return "";
    if (options.mode === "preview") return options.previewUrl?.(storagePath) ?? "";
    const outputPath = assetPath(kind, storagePath, extensionOf(storagePath));
    const key = `${kind}:${storagePath}`;
    if (!assetKeys.has(key)) {
      assetKeys.add(key);
      assets.push({ key, kind, storage_path: storagePath, output_path: outputPath });
    }
    // Pages are served at clean addresses like /about/, where a relative assets/… would look below it.
    return `/${outputPath}`;
  };

  const hydrateProjectRefs = (text: string) =>
    text.replace(PROJECT_REF, (whole) => {
      const id = /[0-9a-f-]{36}/i.exec(whole)?.[0]?.toLowerCase();
      const file = id ? byId.get(id) : undefined;
      return file?.storage_path ? urlForStorage("project", file.storage_path) : "";
    });

  const html = sanitizeBoardHtml(page.content);
  let document = parse(html);

  // Stylesheet files are part of the design: fold each linked project stylesheet into the page.
  for (const element of [...walk(document as Node)]) {
    if (element.tagName.toLowerCase() !== "link" || (attr(element, "rel") ?? "").toLowerCase() !== "stylesheet") continue;
    const href = attr(element, "href");
    if (!href || /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith("//")) continue;
    const path = resolvePath(href.split(/[?#]/, 1)[0] ?? href, options.pagePath);
    const sheet = options.files[path];
    if (!sheet || sheet.kind !== "stylesheet" || typeof sheet.content !== "string") continue;
    const css = cleanBoardCss(sheet.content);
    replaceNode(element, `<style data-crewtavo-stylesheet="${escapeHtml(path)}">${css.replace(/<\/style/gi, "<\\/style")}</style>`);
  }

  const urlFor = (kind: WebsiteRenderAsset["kind"], _id: string, storagePath: string) => urlForStorage(kind, storagePath);
  const slots: WebsiteRenderResult["slots"] = {};
  const stable = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(stable);
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, stable(item)]));
  };
  const fill = (element: Element, kind: keyof NonNullable<WebsiteRenderResult["slots"]>, markup: string, source: unknown) => {
    replaceNode(element, markup);
    slots[kind] = JSON.stringify(stable(source));
  };

  for (const element of [...walk(document as Node)]) {
    const tag = element.tagName.toLowerCase();
    if (tag === "crewtavo-services") fill(element, "services", servicesMarkup(options.data, options.t, urlFor, options.mode), options.data.services);
    else if (tag === "crewtavo-reviews") fill(element, "reviews", reviewsMarkup(options.data, options.t, options.mode), options.data.reviews);
    else if (tag === "crewtavo-areas") fill(element, "areas", areasMarkup(options.data, options.t, options.mode), options.data.areas);
    else if (tag === "crewtavo-showcases") fill(element, "showcases", showcasesMarkup(options.data, options.t, urlFor, options.mode), options.data.showcases);
    else if (tag === "crewtavo-quote-form") fill(element, "quote_form", quoteFormMarkup(options.data, options.t), options.data.quote_form);
    else if (tag === "crewtavo-careers") fill(element, "careers", careersMarkup(options.data, options.t), options.data.careers_form);
    else if (tag === "crewtavo-book") fill(element, "book", bookingMarkup(options.data), options.data.booking);
  }

  // Project file references become release paths before the search data is added, so the first
  // picture can be its image and the asset list is complete when the page is handed back.
  document = parse(hydrateProjectRefs(serialize(document)));

  if (options.mode === "preview") {
    const labels: Record<string, string> = {
      [WEBSITE_SLOT_CLASSES.services]: "services",
      [WEBSITE_SLOT_CLASSES.reviews]: "reviews",
      [WEBSITE_SLOT_CLASSES.areas]: "service areas",
      [WEBSITE_SLOT_CLASSES.showcases]: "showcases",
      [WEBSITE_SLOT_CLASSES.quote_form]: "quote form",
      [WEBSITE_SLOT_CLASSES.book]: "booking",
      [WEBSITE_SLOT_CLASSES.careers]: "careers form",
    };
    const classes = Object.keys(labels);
    const css = `${classes.map((name) => `.${name}`).join(",")}{outline:1.5px dashed #2f66d0;outline-offset:4px;position:relative}${classes
      .map((name) => `.${name}::before{content:"Live from Crewtavo: ${labels[name]}"}`)
      .join("")}${classes.map((name) => `.${name}::before`).join(",")}{position:absolute;z-index:30;top:-22px;right:0;padding:2px 7px;border-radius:6px;background:#2f66d0;color:#fff;font:600 11px/1.4 system-ui,sans-serif;letter-spacing:0;pointer-events:none;white-space:nowrap}`;
    appendToHead(document, `<style data-crewtavo-preview-labels="">${css}</style>`);
  }

  if (options.mode === "publish") {
    // A published page is served at its clean address (/about/ for about.html), where a link
    // written relative to the project file ("contact.html") would look under /about/. Each link to
    // one of the site's own pages becomes that page's address from the top of the site.
    const pages = new Set(Object.keys(options.files).filter((path) => options.files[path]?.kind === "page"));
    for (const element of [...walk(document as Node)]) {
      const tag = element.tagName.toLowerCase();
      if (tag !== "a" && tag !== "area") continue;
      const href = attr(element, "href");
      const target = href ? websiteLinkTarget(href, options.pagePath, pages) : null;
      if (target) setAttr(element, "href", `${websitePageAddress(target.path)}${target.suffix}`);
    }
    const origin = (options.siteUrl ?? "").replace(/\/$/, "");
    const pageUrl = origin ? `${origin}${websitePageAddress(options.pagePath)}` : "";
    const { title, description } = titleAndDescription(document, options.data.company.name);
    if (origin) {
      appendToHead(document, `<link rel="canonical" href="${escapeHtml(pageUrl || origin)}">`);
      const firstAsset = assets.find((asset) => /\.(jpe?g|png|webp)$/i.test(asset.output_path));
      appendToHead(document, `<script type="application/ld+json">${localBusinessJson(options.data, pageUrl || origin, firstAsset ? `${origin}/${firstAsset.output_path}` : null)}</script>`);
    }
    appendToHead(document, `<meta property="og:title" content="${escapeHtml(title)}">${description ? `<meta property="og:description" content="${escapeHtml(description)}">` : ""}${pageUrl ? `<meta property="og:url" content="${escapeHtml(pageUrl)}">` : ""}`);
  }

  // The typefaces it names that Crewtavo keeps (core designFonts): copied into a published site, so it never waits on another one for them.
  const typefaces = designFontsIn(serialize(document));
  if (typefaces.length) appendToHead(document, `<style data-crewtavo-typefaces="">${designFontFaces(typefaces, options.mode === "publish" ? (file) => `/${websiteFontPath(file)}` : undefined)}</style>`);

  const rendered = serialize(document);
  if (options.mode === "publish") {
    const check = validateWebsitePage(rendered, { appHost: hostOfUrl(options.appUrl) });
    if (!check.ok) throw new Error(`The page can't be published: ${check.problems.join(" ")}`);
  }
  return { html: rendered, assets, slots, fonts: typefaces.flatMap((font) => font.files.map(({ file }) => file)) };
}

/** Where a published site keeps one of Crewtavo's typefaces. */
export const websiteFontPath = (file: string) => `assets/typefaces/${file}`;

/** One page's rendered files are its HTML plus the assets it asked for. */
export interface RenderedWebsitePage extends WebsiteRenderResult {
  path: string;
}

/** Render every publishable page in a snapshot, sharing copied assets between pages. */
export function renderWebsiteFiles(input: Omit<WebsiteRenderOptions, "pagePath">): { pages: RenderedWebsitePage[]; assets: WebsiteRenderAsset[] } {
  const pages: RenderedWebsitePage[] = [];
  const assets = new Map<string, WebsiteRenderAsset>();
  for (const [path, file] of Object.entries(input.files).sort(([a], [b]) => a.localeCompare(b))) {
    if (file.kind !== "page" || file.publish === false || typeof file.content !== "string") continue;
    const rendered = renderWebsitePage({ ...input, pagePath: path });
    for (const asset of rendered.assets) if (!assets.has(asset.key)) assets.set(asset.key, asset);
    pages.push({ path, ...rendered });
  }
  return { pages, assets: [...assets.values()] };
}
