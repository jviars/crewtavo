/**
 * What a Tavo website project is made of: plain pages, stylesheets, fonts and pictures, with fixed
 * live slots Crewtavo fills when the site is rendered or published. These rules are platform-free so
 * Tavo's tools, the browser's checks and the publisher all agree on the same file shape.
 */

import { EMBED_SCRIPT } from "./bookingEmbed";

export const WEBSITE_FILE_KINDS = ["page", "stylesheet", "picture", "font", "asset"] as const;
export type WebsiteFileKind = (typeof WEBSITE_FILE_KINDS)[number];

export const WEBSITE_SLOT_KINDS = ["services", "reviews", "areas", "showcases", "quote_form", "book", "careers"] as const;
export type WebsiteSlotKind = (typeof WEBSITE_SLOT_KINDS)[number];

export const WEBSITE_SLOT_TAGS: Record<WebsiteSlotKind, string> = {
  services: "crewtavo-services",
  reviews: "crewtavo-reviews",
  areas: "crewtavo-areas",
  showcases: "crewtavo-showcases",
  quote_form: "crewtavo-quote-form",
  book: "crewtavo-book",
  careers: "crewtavo-careers",
};

export const WEBSITE_SLOT_TAG_LIST = Object.values(WEBSITE_SLOT_TAGS);
export const websiteSlotKindForTag = (tag: string): WebsiteSlotKind | null =>
  (Object.entries(WEBSITE_SLOT_TAGS).find(([, value]) => value === tag.toLowerCase())?.[0] as WebsiteSlotKind | undefined) ?? null;

/** Railway Websites' hard release boundaries, mirrored before anything is uploaded. */
export const WEBSITE_FILE_LIMIT = 25 * 1024 * 1024;
export const WEBSITE_RELEASE_LIMIT = 1024 * 1024 * 1024;

/** The file kind a path is edited as. Unknown binary files are assets; text is never guessed from bytes. */
export function websiteFileKind(path: string, binary = false): WebsiteFileKind {
  const lower = path.toLowerCase();
  if (/\.html?$/.test(lower)) return "page";
  if (/\.css$/.test(lower)) return "stylesheet";
  if (/\.(png|jpe?g|webp|gif|avif|svg)$/.test(lower)) return "picture";
  if (/\.(woff2?|ttf|otf)$/.test(lower)) return "font";
  return binary ? "asset" : "asset";
}

/** A project path with no scheme, host, leading slash or parent walk. Null when it can't be one. */
export function normalizeWebsitePath(path: string): string | null {
  const clean = path.trim().replace(/\\/g, "/").replace(/^\/+/, "");
  if (!clean || clean.length > 180 || /^[a-z][a-z0-9+.-]*:/i.test(clean) || clean.startsWith("//")) return null;
  const parts: string[] = [];
  for (const part of clean.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") return null;
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(part)) return null;
    parts.push(part);
  }
  const normalized = parts.join("/");
  return normalized && normalized.length <= 180 ? normalized : null;
}

/** Content types Railway is told for the plain files and copied assets. */
export function websiteContentType(path: string): string {
  const lower = path.toLowerCase();
  if (/\.html?$/.test(lower)) return "text/html; charset=utf-8";
  if (/\.css$/.test(lower)) return "text/css; charset=utf-8";
  if (/\.js$/.test(lower)) return "text/javascript; charset=utf-8";
  if (/\.json$/.test(lower)) return "application/json; charset=utf-8";
  if (/\.svg$/.test(lower)) return "image/svg+xml";
  if (/\.png$/.test(lower)) return "image/png";
  if (/\.jpe?g$/.test(lower)) return "image/jpeg";
  if (/\.webp$/.test(lower)) return "image/webp";
  if (/\.gif$/.test(lower)) return "image/gif";
  if (/\.avif$/.test(lower)) return "image/avif";
  if (/\.woff2$/.test(lower)) return "font/woff2";
  if (/\.woff$/.test(lower)) return "font/woff";
  if (/\.ttf$/.test(lower)) return "font/ttf";
  if (/\.otf$/.test(lower)) return "font/otf";
  if (/\.txt$/.test(lower)) return "text/plain; charset=utf-8";
  if (/\.xml$/.test(lower)) return "application/xml; charset=utf-8";
  return "application/octet-stream";
}

const attribute = (tag: string, name: string) => new RegExp(`${name}\\s*=\\s*(["'])(.*?)\\1`, "i").exec(tag)?.[2] ?? null;
const hostOf = (url: string) => {
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return null;
  }
};

/**
 * What a finished static page may still contain. Anchors may point anywhere (a Google review link
 * is a link, not a fetch), but anything the browser itself loads must be a file in the release or
 * one of Crewtavo's own fixed form/booking/check endpoints. The validation is deliberately simple:
 * it refuses the whole page rather than trying to rewrite HTML a model produced.
 */
export function validateWebsitePage(html: string, options: { appHost?: string | null } = {}): { ok: boolean; problems: string[] } {
  const problems: string[] = [];
  const appHost = options.appHost?.toLowerCase() ?? null;
  const add = (problem: string) => {
    if (!problems.includes(problem)) problems.push(problem);
  };
  if (/crewtavo:file\//i.test(html)) add("A project picture reference wasn't replaced.");
  for (const kind of WEBSITE_SLOT_KINDS) {
    if (new RegExp(`<${WEBSITE_SLOT_TAGS[kind]}[\\s>]`, "i").test(html)) add(`A live ${kind.replace("_", " ")} slot wasn't filled.`);
  }
  if (/<\s*(object|embed|base)\b/i.test(html)) add("The page embeds another document.");
  for (const match of html.matchAll(/<script\b[^>]*>[\s\S]*?<\/script>/gi)) {
    const whole = match[0];
    const tag = /<script\b[^>]*>/i.exec(whole)?.[0] ?? "";
    const type = (attribute(tag, "type") ?? "").toLowerCase().replace(/\s/g, "");
    if (type === "application/ld+json") continue;
    const src = attribute(tag, "src");
    if (!src) {
      const body = whole.replace(/^<script\b[^>]*>/i, "").replace(/<\/script>$/i, "").trim();
      if (body === EMBED_SCRIPT.trim()) continue;
    }
    const host = src ? hostOf(src) : null;
    const allowed = host && ((appHost && host === appHost) || host === "challenges.cloudflare.com");
    if (!allowed) add("The page has a script that isn't Crewtavo's form or booking check.");
  }
  for (const match of html.matchAll(/<iframe\b[^>]*>/gi)) {
    const host = hostOf(attribute(match[0], "src") ?? "");
    if (!host || !appHost || host !== appHost) add("The page has a frame that isn't Crewtavo's booking form.");
  }
  for (const match of html.matchAll(/<form\b[^>]*>/gi)) {
    const action = attribute(match[0], "action") ?? "";
    const host = hostOf(action);
    if (!host || !appHost || host !== appHost) add("A form sends somewhere other than Crewtavo.");
  }
  for (const match of html.matchAll(/<(img|source|video|audio|track)\b[^>]*>/gi)) {
    for (const name of ["src", "poster"]) {
      const value = attribute(match[0], name);
      if (value && /^https?:\/\//i.test(value)) add("A picture or video loads from another website.");
      if (value && /^\/\//.test(value)) add("A picture or video loads from another website.");
    }
    if (attribute(match[0], "srcset")) add("A responsive picture source wasn't copied into the site.");
  }
  for (const match of html.matchAll(/<link\b[^>]*>/gi)) {
    const rel = (attribute(match[0], "rel") ?? "").toLowerCase();
    const href = attribute(match[0], "href") ?? "";
    if (rel === "canonical" || rel === "icon" && !/^https?:\/\//i.test(href)) continue;
    if (/^https?:\/\//i.test(href) || /^\/\//.test(href)) add("The page loads a linked resource from another website.");
  }
  const cssUrls = html.match(/url\(\s*(["']?)(?:https?:)?\/\//gi);
  if (cssUrls?.length || /@import\s+(?:url\(\s*)?(["']?)(?:https?:)?\/\//i.test(html)) add("The page's styles load something from another website.");
  return { ok: !problems.length, problems };
}

/**
 * The clean address a published page is served at: "/" for index.html, "/about/" for about.html,
 * "/services/" for services/index.html. The sitemap, canonical links, redirects and the page's own
 * links all use it, so a visitor on /about/ follows the same address search engines were given.
 */
export function websitePageAddress(path: string): string {
  if (/^index\.html?$/i.test(path)) return "/";
  const folder = /^(.*\/)index\.html?$/i.exec(path)?.[1];
  if (folder) return `/${folder}`;
  return `/${path.replace(/\.html?$/i, "/")}`;
}

/**
 * The project page a link on `fromPage` means, and the ?query or #part after it, or null when the
 * link isn't to one of the site's own pages (another website, mailto:, a picture, a page that isn't
 * there). A relative link is read from the page's own folder, as it is in the project ("contact.html"
 * on services/lawn.html is services/contact.html); a root one ("/contact/", "/contact") from the
 * site's top. Clean addresses match the page they stand for.
 */
export function websiteLinkTarget(href: string, fromPage: string, pages: ReadonlySet<string>): { path: string; suffix: string } | null {
  const link = href.trim();
  if (!link || link.startsWith("#") || link.startsWith("//") || /^[a-z][a-z0-9+.-]*:/i.test(link)) return null;
  const cut = link.search(/[?#]/);
  const bare = cut < 0 ? link : link.slice(0, cut);
  const suffix = cut < 0 ? "" : link.slice(cut);
  if (!bare) return pages.has(fromPage) ? { path: fromPage, suffix } : null;
  const folder = bare.startsWith("/") || !fromPage.includes("/") ? "" : fromPage.slice(0, fromPage.lastIndexOf("/"));
  const parts: string[] = [];
  for (const part of `${folder}/${bare}`.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  const joined = parts.join("/");
  const candidates = !joined ? ["index.html", "index.htm"] : /\.html?$/i.test(joined) ? [joined] : [`${joined}.html`, `${joined}.htm`, `${joined}/index.html`, `${joined}/index.htm`];
  const path = candidates.find((candidate) => pages.has(candidate));
  return path ? { path, suffix } : null;
}

/** The pages in file order that publishing includes; index.html first when both orders tie. */
export function websitePublishPagePaths(files: Record<string, { kind: string; publish?: boolean }>): string[] {
  return Object.keys(files)
    .filter((path) => files[path]?.kind === "page" && files[path]?.publish !== false)
    .sort((a, b) => (a === "index.html" ? -1 : b === "index.html" ? 1 : a.localeCompare(b)));
}
