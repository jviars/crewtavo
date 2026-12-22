/**
 * The pictures on a page that could be its business's logo, best guess first (services/siteLogo.ts
 * fetches them). A page can be five megabytes written to be slow to read, so this runs on the thread
 * that can be stopped (services/files/pictureThread.ts), looks at everything once, and writes out
 * only the few it would take.
 */
import { parseHTML } from "linkedom";
import { SVG_MOST_CHARS } from "./pictureDraw";

/** Where on the page it was: its own link, the header, what the page says is its logo, or its icon. */
export type FoundIn = "link" | "header" | "said" | "icon";

/** A logo to try: an SVG drawn in the page itself, or where a picture is. */
export type LogoGuess = { found: FoundIn; score: number } & ({ svg: string; colorless: boolean } | { href: string });

/** As much of an element as is used here; linkedom's own types are the browser's. */
interface El {
  localName: string;
  parentElement: El | null;
  childNodes: ArrayLike<{ nodeType: number; textContent: string | null }>;
  attributes: ArrayLike<{ name: string; value: string }>;
  textContent: string | null;
  getAttribute(name: string): string | null;
  querySelectorAll(selector: string): Iterable<El>;
}

const LOGO = /logo(?!ut)/i;
const BRAND = /logo(?!ut)|site-?(?:title|brand|name)|navbar-?brand|\bbrand\b/i;
/** Whose logo it is instead: a partner's, a maker's, a review site's, a newspaper's, a card company's. The short ones only as words of their own: Pressler, Visalia and pressure washing are businesses. */
const NOT_THEIRS = /(?<![a-z])(?:press|angi|visa|badge|award|review|client|partner|partnership|sponsor|customer|vendor|google|yelp|houzz|bbb)(?=s?(?![a-z])|s?logo)|angi(?:e?'?s)?[-_ ]?list|featured|gdpr|cookie|consent|certif|payment|affiliat|association|testimonial|manufactur|supplier|as-seen|facebook|instagram|mastercard|paypal|carousel|slider|marquee/i;
/** A picture that's a button, by its own name: a house or three lines at the top of a page isn't the business's logo. */
const SIGN = /(?<![a-z])(?:home|house|menu|hamburger|search|cart|phone)(?![a-z])/i;
/** clientLogos as the two words it is. */
const apart = (text: string) => text.replace(/([a-z])([A-Z])/g, "$1 $2");
/** More of a name than anyone writes by hand. */
const MOST_NAME = 1000;

const words = (el: El, names: string[]) => names.map((name) => (el.getAttribute(name) ?? "").slice(0, MOST_NAME)).join(" ");
const pathOf = (src: string) => (/^data:/i.test(src) ? "" : src.slice(0, MOST_NAME).replace(/^(?:https?:)?\/\/[^/]*/i, ""));

/** The biggest address in a srcset, else where the picture says it is, lazy loaders' own places first. */
function sourceOf(img: El): string | null {
  const sets = [img.getAttribute("data-srcset"), img.getAttribute("srcset")].filter((set): set is string => Boolean(set));
  const sized = sets.flatMap((set) => set.split(/,\s+/).map((part) => part.trim().split(/\s+/)).map(([href, size]) => ({ href: href!, size: parseFloat(size ?? "1") || 1 }))).filter((one) => one.href && !one.href.startsWith("data:"));
  const biggest = sized.sort((a, b) => b.size - a.size)[0]?.href;
  return biggest ?? img.getAttribute("data-src") ?? img.getAttribute("data-lazy-src") ?? img.getAttribute("data-original") ?? img.getAttribute("src");
}

const bare = (url: URL) => url.host.replace(/^www\./, "");
const squeezed = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");

/** What an element says about the pictures inside it. */
interface Around {
  words: string;
  header: boolean;
  footer: boolean;
  home: boolean;
}

/** Each element is read once, however many pictures are inside it. */
function readerFor(page: URL, base: URL): (el: El) => Around {
  const read = new WeakMap<El, Around>();
  return (el) => {
    const had = read.get(el);
    if (had) return had;
    const role = el.getAttribute("role");
    let home = false;
    if (el.localName === "a") {
      // A link to a place on the page itself, or to its other language, isn't one to the front page.
      const href = el.getAttribute("href")?.trim();
      try {
        const to = href && !href.includes("#") ? new URL(href, base) : null;
        home = to !== null && bare(to) === bare(page) && !to.search && /^\/(?:index\.\w+|home)?$/.test(to.pathname);
      } catch {
        // A link that isn't one leads nowhere.
      }
    }
    const about = {
      words: words(el, ["class", "id", "aria-label", "title"]),
      header: el.localName === "header" || el.localName === "nav" || role === "banner" || /(?:^|[\s_-])(?:header|navbar|topbar|masthead)(?:$|[\s_-])/i.test(words(el, ["class", "id"])),
      footer: el.localName === "footer" || role === "contentinfo",
      home,
    };
    read.set(el, about);
    return about;
  };
}

/** How likely it's this site's own logo, by what it and what's around it are called; 0 when nothing says so. */
function likely(el: El, page: URL, read: (el: El) => Around): number {
  const path = pathOf(sourceOf(el) ?? "");
  const file = path.split(/[?#]/)[0]!.split("/").at(-1)!;
  const said = words(el, ["class", "id", "alt", "title", "aria-label"]);
  const own = `${said} ${path}`;
  let around = "";
  let header = false;
  let footer = false;
  let home = false;
  for (let up = el.parentElement, depth = 0; up && depth < 12; up = up.parentElement, depth++) {
    const about = read(up);
    if (depth < 4) around += ` ${about.words}`;
    header ||= about.header;
    footer ||= about.footer;
    home ||= about.home;
  }
  // Greenlawn Care's logo on greenlawn.com is likely to say greenlawn. The folder it's in may too, for every picture there.
  const site = squeezed(page.hostname.replace(/^www\./, "").split(".")[0]!);
  const named = site.length > 3 && squeezed(`${said} ${file}`).includes(site);
  // Award Landscaping's own logo, at the top of its own site, isn't an award.
  const surely = header && home && named;
  if ((!surely && NOT_THEIRS.test(apart(own))) || (!header && NOT_THEIRS.test(apart(around)))) return 0;
  // A picture that's only called a logo could be anybody's.
  if (!header && !home && !named) return 0;
  // Nothing calls it a logo, so only a link home says it is: not the crew's photo there, nor the menu's own house.
  if (!LOGO.test(own) && !BRAND.test(around) && (!home || (!named && SIGN.test(apart(`${words(el, ["class", "id"])} ${file}`))))) return 0;
  const score = (LOGO.test(own) ? 4 : 0) + (BRAND.test(around) ? 2 : 0) + (header ? 3 : 0) + (home ? 2 : 0) + (named ? 2 : 0) - (footer ? 3 : 0);
  return score >= 4 ? score : 0;
}

/** Names an HTML parser makes small, as SVG spells them. */
const SVG_NAMES = Object.fromEntries(["linearGradient", "radialGradient", "clipPath", "textPath", "foreignObject", "feColorMatrix", "feGaussianBlur", "feOffset", "feBlend", "feFlood", "feComposite", "feMerge", "feMergeNode", "feDropShadow"].map((name) => [name.toLowerCase(), name]));
/** And the names of what they're given. In small letters a file has no viewBox, and the drawing is cut off. */
const SVG_ATTRIBUTES = Object.fromEntries(["viewBox", "preserveAspectRatio", "gradientUnits", "gradientTransform", "spreadMethod", "clipPathUnits", "maskUnits", "maskContentUnits", "patternUnits", "patternContentUnits", "patternTransform", "filterUnits", "primitiveUnits", "stdDeviation", "tableValues"].map((name) => [name.toLowerCase(), name]));
const xml = (text: string) => text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const SHAPES = new Set(["path", "rect", "circle", "ellipse", "polygon", "text"]);
/** What an element says it's painted with, as an attribute or in its own style. */
const paint = (el: El, what: "fill" | "stroke") => el.getAttribute(what) ?? new RegExp(`(?:^|;)\\s*${what}\\s*:\\s*([^;]+)`, "i").exec(el.getAttribute("style") ?? "")?.[1] ?? null;

/**
 * An SVG drawn in a page, written out as a file of its own: HTML lets it leave out what a file can't.
 * A shape the page's styles color, in an SVG that otherwise fills nothing, would be missing without
 * them, so it's filled as one with no color is; `colorless` when that's so of any. Null for one bigger
 * than a logo is.
 */
function svgFile(svg: El): { svg: string; colorless: boolean } | null {
  let left = SVG_MOST_CHARS;
  let colorless = false;
  const ownStyles = [...svg.querySelectorAll("style")].some((style) => /fill|stroke/i.test(style.textContent ?? ""));
  const spent = (text: string) => {
    left -= text.length;
    if (left < 0) throw new RangeError("too big");
    return text;
  };
  const written = (el: El, fill: string | null, stroke: string | null): string => {
    fill = paint(el, "fill") ?? fill;
    stroke = paint(el, "stroke") ?? stroke;
    const fromPage = !ownStyles && SHAPES.has(el.localName) && Boolean(el.getAttribute("class")) && !stroke && (!fill || (/^\s*none\s*$/i.test(fill) && !paint(el, "fill")));
    colorless ||= fromPage;
    const name = SVG_NAMES[el.localName] ?? el.localName;
    if (!/^[a-z][\w-]*$/i.test(name) || name === "script" || name === "foreignObject") return "";
    let open = `<${name}${name === "svg" ? ' xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"' : ""}${fromPage ? ' fill="currentColor"' : ""}`;
    for (const { name: key, value } of Array.from(el.attributes)) {
      if (/^[a-z][\w-]*$|^xlink:href$/i.test(key) && !/^(?:on|xmlns)/i.test(key)) open += spent(` ${SVG_ATTRIBUTES[key.toLowerCase()] ?? key}="${xml(value)}"`);
    }
    let inside = "";
    for (const node of Array.from(el.childNodes)) {
      if (node.nodeType === 1) inside += written(node as unknown as El, fill, stroke);
      else if (node.nodeType === 3) inside += spent(xml(node.textContent ?? ""));
    }
    return `${spent(open)}>${inside}${spent(`</${name}>`)}`;
  };
  try {
    const file = written(svg, null, null);
    return { svg: file, colorless: colorless || takesPageColor(file) };
  } catch (error) {
    // Too big, or nested deeper than anything drawn by a person.
    if (error instanceof RangeError) return null;
    throw error;
  }
}
/** Nothing in it says a color, or it takes the page's. A color the page may change comes with one to use otherwise. */
const takesPageColor = (svg: string) => /currentColor|var\(\s*--[\w-]+\s*\)/i.test(svg) || !/(?:fill|stroke|stop-color)\s*[=:]\s*(?:["']\s*)?(?!none)[#a-z]/i.test(svg);

/** What the page says its logo is, for search engines (schema.org, in JSON-LD). */
function saidLogos(texts: string[]): string[] {
  const out: string[] = [];
  const address = (logo: unknown): void => {
    if (typeof logo === "string") {
      if (logo.trim()) out.push(logo);
    } else if (Array.isArray(logo)) logo.slice(0, 3).forEach(address);
    else if (logo && typeof logo === "object") address((logo as { url?: unknown; contentUrl?: unknown }).url ?? (logo as { contentUrl?: unknown }).contentUrl);
  };
  for (const text of texts) {
    try {
      const said: unknown = JSON.parse(text);
      const things = (Array.isArray(said) ? said : [said]).flatMap((one) => (one && typeof one === "object" ? [one, ...(Array.isArray((one as { "@graph"?: unknown })["@graph"]) ? (one as { "@graph": unknown[] })["@graph"] : [])] : []));
      for (const thing of things.slice(0, 50) as Array<{ logo?: unknown; publisher?: { logo?: unknown } }>) address(thing?.logo ?? thing?.publisher?.logo);
    } catch {
      // Written wrong, as plenty are.
    }
  }
  return out;
}

/** Where the page's addresses start from: what it says, when that's an address, else the page. */
function baseOf(said: string | null | undefined, page: URL): URL {
  try {
    const base = new URL(said ?? "", page);
    return /^https?:$/.test(base.protocol) ? base : page;
  } catch {
    return page;
  }
}

/** The page's logos, best guess first. */
export function logosOn(html: string, at: string): LogoGuess[] {
  const page = new URL(at);
  const { document } = parseHTML(html);
  const all = (selector: string, most: number) => [...document.querySelectorAll(selector)].slice(0, most) as unknown as El[];
  const base = baseOf(all("base[href]", 1)[0]?.getAttribute("href"), page);
  const read = readerFor(page, base);
  const full = (href: string) => {
    if (/^data:/i.test(href)) return href;
    try {
      return new URL(href, base).href;
    } catch {
      return href;
    }
  };
  const likeliest = all("img, svg", 400)
    .map((el) => ({ el, score: likely(el, page, read) }))
    .filter(({ el, score }) => score > 0 && (el.localName === "svg" || sourceOf(el)))
    .sort((a, b) => b.score - a.score);
  // One much less likely than the best is somebody else's, or nobody's. Only these few are written out.
  const best = likeliest
    .filter(({ score }) => score >= likeliest[0]!.score - 3)
    .slice(0, 4)
    .flatMap(({ el, score }): LogoGuess[] => {
      if (el.localName !== "svg") return [{ found: "header", score, href: full(sourceOf(el)!) }];
      const file = svgFile(el);
      return file ? [{ found: "header", score, ...file }] : [];
    });
  const links = all("link[rel][href]", 60).map((el) => ({ rel: (el.getAttribute("rel") ?? "").toLowerCase(), type: el.getAttribute("type") ?? "", href: el.getAttribute("href")! }));
  const icons = [...links.filter((l) => /\bicon\b/.test(l.rel) && !/mask/.test(l.rel) && (/svg/i.test(l.type) || /\.svg(?:[?#]|$)/i.test(l.href))), ...links.filter((l) => l.rel.includes("apple-touch-icon"))];
  const black = (one: LogoGuess) => "svg" in one && one.colorless;
  const top = best.filter((one) => one.score === best[0]!.score);
  const said = saidLogos(all('script[type="application/ld+json"]', 20).map((el) => (el.textContent ?? "").slice(0, 200_000))).slice(0, 3).map((href) => ({ found: "said" as const, score: 0, href: full(href) }));
  // Some sites say a photo of theirs is their logo, so one that isn't called a logo waits its turn.
  const named = said.filter((one) => LOGO.test(pathOf(one.href)));
  return [
    ...top.filter((one) => !black(one)),
    // One that lost its colors only when there's no other that's surely theirs.
    ...(top.some(black) ? named : []),
    ...top.filter(black),
    ...best.filter((one) => !top.includes(one)),
    ...(top.some(black) ? [] : named),
    ...icons.slice(0, 2).map(({ href }) => ({ found: "icon" as const, score: 0, href: full(href) })),
    ...said.filter((one) => !named.includes(one)),
  ];
}
