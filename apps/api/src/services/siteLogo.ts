/**
 * A business's logo from its website, for a design: the picture its header calls a logo, else the one
 * the page says is its logo for search engines, else its icon. A picture's own link gives that
 * picture. Everything a page says is a stranger's: only public https addresses are asked (webReader.ts
 * openLink), what comes back is a picture only if its bytes are one, an SVG is drawn and never kept
 * (services/designPicture.ts), and none of the page's words go any further than here.
 */
import type { FoundIn, LogoGuess } from "../lib/pageLogos";
import { NotAPicture } from "../lib/pictureDraw";
import { readLimitedBytes, TooLargeError } from "../lib/publicHttp";
import { designPicture, saysSvg, type DesignPicture } from "./designPicture";
import { logosSafely } from "./files/pictureThread";
import { openLink, PageProblem } from "./webReader";

export interface SiteLogo {
  picture: DesignPicture;
  found: FoundIn;
  /** The site it came from, where the link led. */
  host: string;
  /** Its colors are given in a way that can't be read here (by the page's own styles, say), so it came out black, or part of it did. */
  colorless?: true;
}

/** The page has no logo that can be taken from it: none was seen (`none`), it's written in a font only the site has (`words`), or it's there and couldn't be fetched or drawn (`lost`). */
export class NoLogo extends Error {
  constructor(readonly why: "none" | "words" | "lost") {
    super(why);
    this.name = "NoLogo";
  }
}

const MOST_BYTES = 5 * 1024 * 1024;
/** The pictures tried before giving up, best guess first. */
const MOST_TRIES = 8;
/** Smaller than this it's a spacer, or an icon too small to print. */
const LEAST_PX = 32;
const ACCEPT = "text/html, application/xhtml+xml, image/svg+xml, image/png, image/jpeg, image/webp, image/gif;q=0.8";

/** A link's bytes, whatever they turn out to be. */
async function bytesAt(link: string, signal: AbortSignal): Promise<{ url: URL; bytes: Uint8Array; page: boolean }> {
  const { url, response } = await openLink(link, ACCEPT, signal);
  try {
    const bytes = new Uint8Array(await readLimitedBytes(response, MOST_BYTES));
    return { url, bytes, page: /^\s*(?:text\/html|application\/xhtml)/i.test(String(response.headers["content-type"] ?? "")) };
  } catch (error) {
    throw new PageProblem(error instanceof TooLargeError ? "too_big" : "cut_off");
  }
}

/** A picture written into the page as its own address. */
function dataBytes(href: string): Uint8Array | null {
  const match = /^data:image\/[\w.+-]+(?:;[\w=-]+)*?(;base64)?,(.*)$/is.exec(href);
  if (!match || match[2]!.length > MOST_BYTES) return null;
  try {
    return match[1] ? new Uint8Array(Buffer.from(match[2]!, "base64")) : new TextEncoder().encode(decodeURIComponent(match[2]!));
  } catch {
    return null;
  }
}

/** The logo at a website's link, or the picture when the link is a picture's own. Throws PageProblem when it can't be opened, NoLogo or NotAPicture when there's none to have. */
export async function siteLogo(link: string, signal: AbortSignal): Promise<SiteLogo> {
  const { url, bytes, page } = await bytesAt(link, signal);
  if (!page || saysSvg(bytes)) {
    const picture = await designPicture(bytes);
    return { picture, found: "link", host: url.host, ...(picture.look?.colorless ? { colorless: true } : {}) };
  }
  let guesses: LogoGuess[];
  try {
    guesses = await logosSafely(new TextDecoder().decode(bytes), url.href);
  } catch (error) {
    // Written so that it can't be read, or can't be in the time there is. A fault of the server's own isn't that.
    throw error instanceof NotAPicture ? new NoLogo("none") : error;
  }
  let written = false;
  /** The site has one it calls its logo, and it wasn't to be had: that's not the same as having none. */
  let lost = false;
  const tried = new Set<string>();
  for (const one of guesses.slice(0, MOST_TRIES)) {
    let from: Uint8Array | { svg: string } | null = null;
    if ("svg" in one) from = { svg: one.svg };
    else if (/^data:/i.test(one.href)) from = dataBytes(one.href);
    else {
      try {
        const at = new URL(one.href, url);
        // A page still in http often links its logo so too; the same address over https is the only one asked.
        if (at.protocol === "http:") at.protocol = "https:";
        if (tried.has(at.href)) continue;
        tried.add(at.href);
        from = (await bytesAt(at.href, signal)).bytes;
      } catch (error) {
        // Not to be had: the next guess may be.
        if (signal.aborted) throw error;
      }
    }
    if (!from) {
      if (one.found !== "icon") lost = true;
      continue;
    }
    const picture = await designPicture(from).catch((error) => {
      if (!(error instanceof NotAPicture)) throw error;
      if (error.message === "words") written = true;
      else if (one.found !== "icon") lost = true;
      return null;
    });
    if (!picture || Math.max(picture.width, picture.height) < LEAST_PX) continue;
    return { picture, found: one.found, host: url.host, ...(("svg" in one && one.colorless) || picture.look?.colorless ? { colorless: true as const } : {}) };
  }
  throw new NoLogo(written ? "words" : lost ? "lost" : "none");
}
