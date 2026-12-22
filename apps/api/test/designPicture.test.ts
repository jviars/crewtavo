/**
 * Logos and pictures made ready for a design (services/designPicture.ts, siteLogo.ts): an SVG drawn
 * as a see-through PNG or refused when it can't stand alone, a phone's notes left out, and a
 * website's own logo found among everyone else's. The websites are made up, and answered here.
 */
import { Readable } from "node:stream";
import { deflateSync, crc32 } from "node:zlib";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { pictureHeader, withoutNotes } from "../src/lib/pictureSize";
import { designPicture, saysSvg } from "../src/services/designPicture";
import { logosSafely, setPageWorker } from "../src/services/files/pageProcess";
import { drawSafely, setPictureWorker } from "../src/services/files/pictureThread";
import { NoLogo, siteLogo } from "../src/services/siteLogo";

const net = vi.hoisted(() => ({ pages: {} as Record<string, { type?: string; body?: string | Uint8Array; status?: number; to?: string }>, asked: [] as string[] }));
vi.mock("../src/lib/publicHttp", async (original) => ({
  ...(await original<object>()),
  publicGet: async (url: URL) => {
    net.asked.push(url.href);
    const page = net.pages[url.href];
    return Object.assign(Readable.from([Buffer.from((page?.body ?? "") as string)]), { complete: true, statusCode: page ? (page.status ?? 200) : 404, headers: { "content-type": page?.type ?? "text/html", ...(page?.to ? { location: page.to } : {}) } });
  },
}));

const svg = (inside: string, attributes = 'viewBox="0 0 200 100"') => `<svg xmlns="http://www.w3.org/2000/svg" ${attributes}>${inside}</svg>`;
const MARK = '<path fill="#1a7f37" d="M20 20h80v60H20z"/>';

/** A PNG of one color a pixel, laid out by hand, with any extra chunks before its pixels. */
function png(width: number, height: number, rgba: (x: number, y: number) => [number, number, number, number], extra: Array<[string, string]> = []): Uint8Array {
  const chunk = (name: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(name, "latin1"), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 6, 0, 0, 0], 8);
  const rows = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rows.set(rgba(x, y), y * (1 + width * 4) + 1 + x * 4);
  return new Uint8Array(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", head), ...extra.map(([name, words]) => chunk(name, Buffer.from(words))), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]));
}
/** 40 by 40, half white and half red, as Photoshop saves a JPEG for print. */
const CMYK_JPEG = "/9j/7gAOQWRvYmUAZAAAAAAA/9sAQwADAgIDAgIDAwMDBAMDBAUIBQUEBAUKBwcGCAwKDAwLCgsLDQ4SEA0OEQ4LCxAWEBETFBUVFQwPFxgWFBgSFBUU/8AAFAgAKAAoBEMRAE0RAFkRAEsRAP/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/aAA4EQwBNAFkASwAAPwD9U6+Mq+Mq/Q2iiiiiv0Q/4JG/81X/AO4T/wC3lfoh/wAEjf8Amq//AHCf/byuj8If8vf/AAD/ANmor9EK/RCujooooor+d+v53685ooooor9EP+CRv/NV/wDuE/8At5X6If8ABI3/AJqv/wBwn/28ro/CH/L3/wAA/wDZqK/RCv0Qro6KKKKK/nfr+d+vOaKKKKK/RD/gkb/zVf8A7hP/ALeV+iH/AASN/wCar/8AcJ/9vK6Pwh/y9/8AAP8A2aiv0Qr9EK6Oiiiiiv536/nfrzmiiiiiv0Q/4JG/81X/AO4T/wC3lfoh/wAEjf8Amq//AHCf/byuj8If8vf/AAD/ANmor9EK/RCujooooor+d+v53685ooooor9EP+CRv/NV/wDuE/8At5X6If8ABI3/AJqv/wBwn/28ro/CH/L3/wAA/wDZqK/RCv0Qro6KKKK//9k=";
const logoPng = () => png(120, 60, (x) => (x < 60 ? [255, 255, 255, 255] : [0, 0, 0, 0]));
const why = (promise: Promise<unknown>) => promise.then(() => "drawn", (error: Error) => `${error.name}: ${error.message}`);

beforeEach(() => {
  net.pages = {};
  net.asked = [];
});

describe("a picture made ready for a design", () => {
  it("draws an SVG as a sharp PNG with nothing behind it, and says what it looks like", async () => {
    const picture = await designPicture(new TextEncoder().encode(svg(MARK)));
    expect(picture).toMatchObject({ extension: "png", width: 1600, height: 800, see_through: true, look: { colors: ["#1a7f37"], light: 0 } });
    expect(pictureHeader(picture.bytes)).toMatchObject({ type: "png", width: 1600, height: 800 });
  });

  it("refuses an SVG that would come out wrong, rather than putting half a logo in a design", async () => {
    expect(await why(designPicture({ svg: svg(`${MARK}<text x="5" y="20">Greenlawn</text>`) }))).toBe("NotAPicture: words");
    expect(await why(designPicture({ svg: svg(`${MARK}<image href="https://elsewhere.example/a.png"/>`) }))).toBe("NotAPicture: elsewhere");
    expect(await why(designPicture({ svg: `<!DOCTYPE svg [<!ENTITY a "aaaa">]>${svg(MARK)}` }))).toBe("NotAPicture: entities");
    expect(await why(designPicture({ svg: svg("<g/>") }))).toBe("NotAPicture: empty");
    expect(await why(designPicture({ svg: svg(MARK, 'width="9000" height="2"') }))).toBe("NotAPicture: shape");
    expect(await why(designPicture({ svg: "<svg><path" }))).toBe("NotAPicture: broken");
  });

  it("keeps a PNG's see-through ground and leaves out what an app wrote into it", async () => {
    const noted = png(120, 60, (x) => (x < 60 ? [255, 255, 255, 255] : [0, 0, 0, 0]), [["tEXt", "Location\0 41.2,-95.9"], ["eXIf", "MM"]]);
    const picture = await designPicture(noted);
    expect(picture).toMatchObject({ extension: "png", width: 120, height: 60, see_through: true, look: { light: 1, colors: ["#ffffff"] } });
    expect(Buffer.from(picture.bytes).toString("latin1")).not.toContain("Location");
    expect(picture.bytes.byteLength).toBe(logoPng().byteLength);
  });

  it("makes a very large PNG smaller, still see-through", async () => {
    const picture = await designPicture(png(3000, 1000, (x) => (x < 1500 ? [200, 30, 30, 255] : [0, 0, 0, 0])));
    expect(picture).toMatchObject({ extension: "png", width: 1600, height: 533, see_through: true });
  });

  it("goes by the bytes, not a name, and holds the size a header may claim", async () => {
    expect(await why(designPicture(new TextEncoder().encode("<html>not a picture</html>"), "logo.png"))).toBe("NotAPicture: not_one");
    const huge = Buffer.from(logoPng());
    huge.writeUInt32BE(60_000, 16);
    expect(pictureHeader(huge)).toBeNull();
    expect(withoutNotes(new Uint8Array([1, 2, 3]), "png")).toBeInstanceOf(Uint8Array);
  });

  it("draws the colors an SVG gives in newer ways, and says so when it can't", async () => {
    const look = async (shape: string) => (await designPicture({ svg: svg(shape) })).look!;
    const box = 'd="M20 20h80v60H20z"';
    for (const shape of [
      `<path ${box} fill="var(--fill-0, #1D8F3A)"/>`,
      `<path ${box} fill="var(--a, rgb(29 143 58))"/>`,
      `<style>:root{--brand:#1D8F3A;--b:var(--brand)}.m{fill:var(--b)}</style><path class="m" ${box}/>`,
      `<path ${box} fill="#1D8F3A" style="fill:#1D8F3A;fill:color(display-p3 0.2 0.55 0.25);fill-opacity:1"/>`,
      `<style>.m{fill:#1d8f3a;fill:oklch(58% 0.15 148)}</style><path class="m" ${box}/>`,
    ]) {
      const seen = await look(shape);
      expect([shape, seen.colors, seen.colorless]).toEqual([shape, ["#1d8f3a"], undefined]);
    }
    for (const shape of [`<path ${box} fill="oklch(58% 0.15 148)"/>`, `<path ${box} fill="var(--theirs)"/>`, `<path ${box} style="fill:none;fill:oklch(58% 0.15 148)"/>`]) expect((await look(shape)).colorless).toBe(true);
    // Each of these standing for two of the next would be thousands of colors long.
    const doubling = Array.from({ length: 60 }, (_, n) => `--v${n}:${`var(--v${n + 1}) `.repeat(14)}`).join(";");
    expect(await why(designPicture({ svg: svg(`<style>:root{${doubling}}</style>${`<path fill="var(--v0)" ${box}/>`.repeat(40)}`) }))).toBe("NotAPicture: too_big");
  });

  it("gets a print shop's colors right", async () => {
    // White on the right, red on the left, in cyan, magenta, yellow and black.
    const picture = await designPicture(new Uint8Array(Buffer.from(CMYK_JPEG, "base64")));
    const [first, second] = picture.look!.colors.map((color) => [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16)));
    const near = (got: number[], wanted: number[]) => got.every((c, i) => Math.abs(c - wanted[i]!) < 14);
    expect([first!, second!].some((color) => near(color, [255, 255, 255]))).toBe(true);
    expect([first!, second!].some((color) => near(color, [229, 46, 46]))).toBe(true);
  });

  it("knows a tile with round corners from a picture with nothing behind it, and what's lost on white or on black", async () => {
    const look = async (shape: string, box = "0 0 100 100") => (await designPicture({ svg: svg(shape, `viewBox="${box}"`) })).look!;
    expect(await look('<rect width="100" height="100" rx="20" fill="#fff"/><path fill="#1a7f37" d="M30 30h40v40H30z"/>')).toMatchObject({ see_through: true, tile: true });
    expect((await look('<circle cx="50" cy="50" r="50" fill="#fff"/>')).tile).toBeUndefined();
    expect(await look('<path fill="#d62828" d="M10 10h80v80H10z"/>')).toMatchObject({ light: 0, dark: 0 });
    expect(await look('<path fill="#ffd400" d="M10 10h80v80H10z"/>')).toMatchObject({ light: 1, dark: 0 });
    expect(await look('<path fill="#1b2a49" d="M10 10h80v80H10z"/>')).toMatchObject({ light: 0, dark: 1 });
  });

  it("says a picture is too large, which isn't the same as not being one", async () => {
    const wide = Buffer.from(logoPng());
    wide.writeUInt32BE(8000, 16);
    expect(await why(designPicture(new Uint8Array(wide)))).toBe("NotAPicture: too_big");
  });

  it("isn't held up by a page of nothing but comments", () => {
    const at = performance.now();
    expect(saysSvg(new TextEncoder().encode(`${"<!---->".repeat(500)}<html>`))).toBe(false);
    expect(saysSvg(new TextEncoder().encode(`<?xml version="1.0"?>${"<!-- a -->\n".repeat(300)}<svg viewBox="0 0 1 1">`))).toBe(true);
    expect(performance.now() - at).toBeLessThan(500);
  });

  it("gives up on a drawing thread that ends without an answer", async () => {
    setPictureWorker(new URL("data:text/javascript,process.exit(0)"));
    try {
      await expect(drawSafely({ svg: svg(MARK) })).rejects.toThrow("couldn't be drawn");
    } finally {
      setPictureWorker(null);
    }
  });
});

describe("a website's logo", () => {
  const site = (body: string, at = "https://greenlawn.example/") => (net.pages[at] = { body: `<!doctype html><html><head>${/<link|<script/.test(body) ? body.split("<!--body-->")[0] : ""}</head><body>${body.split("<!--body-->").at(-1)}</body></html>` });
  const file = (at: string, body: string | Uint8Array, type = "image/png") => (net.pages[at] = { body, type });
  const find = (link = "https://greenlawn.example/") => siteLogo(link, AbortSignal.timeout(5000));

  it("takes the one in the header, not a partner's, a review site's or a photo", async () => {
    site(`<header><a href="/"><img class="custom-logo" src="/img/mark.png" alt="Greenlawn Care"></a></header>
      <img src="/hero.jpg"><div class="partners"><img alt="BigBrand logo" src="/bigbrand-logo.png"></div><section class="press"><img class="press-logo" src="/news-logo.png"></section>
      <footer><img src="/greenlawn-logo-white.png"></footer>`);
    file("https://greenlawn.example/img/mark.png", logoPng());
    const found = await find();
    expect(found).toMatchObject({ found: "header", host: "greenlawn.example", picture: { width: 120, see_through: true } });
    expect(net.asked).toEqual(["https://greenlawn.example/", "https://greenlawn.example/img/mark.png"]);
  });

  it("isn't put off by a business's own name, and still knows somebody else's logo", async () => {
    const shown = async (picture: string) => {
      site(`<header><a href="/">${picture}</a></header>`);
      for (const [name] of picture.matchAll(/[\w-]+\.png/g)) file(`https://greenlawn.example/${name}`, logoPng());
      return find().then((logo) => logo.found, (error: NoLogo) => error.why);
    };
    for (const name of ["greenlawn-pressure-washing-logo", "visalia-lawn-logo", "hanging-gardens-logo", "badger-lawn-logo", "pressler-logo", "angies-lawn-logo", "award-greenlawn-logo", "certified-greenlawn-logo"]) expect([name, await shown(`<img src="/${name}.png">`)]).toEqual([name, "header"]);
    for (const name of ["press-logo", "visa-logo", "angi-logo", "angies-list-logo", "best-of-badges-logo", "google-reviews-logo", "yelplogo", "partners-logo"]) expect([name, await shown(`<img src="/${name}.png">`)]).toEqual([name, "none"]);
    expect(await shown('<img class="clientLogo" src="/a.png">')).toBe("none");
  });

  it("takes a link to a place on the page, or to another language, for what it is: not a link home", async () => {
    const mark = '<header><a href="/"><img class="mark" src="/mark.png" alt="Greenlawn"></a></header>';
    const theirs = (href: string) => `${mark}<section class="brands"><a ${href}><img class="logo" src="/hunter-logo.png" alt="Hunter logo"></a></section>`;
    for (const name of ["mark", "hunter-logo", "icon"]) file(`https://greenlawn.example/${name}.png`, logoPng());
    for (const href of ['href="#"', 'href="/#brands"', 'href="/?lang=es"', ""]) {
      net.asked.length = 0;
      site(theirs(href));
      expect([href, (await find()).found, net.asked.at(-1)]).toEqual([href, "header", "https://greenlawn.example/mark.png"]);
    }
    // Nor is the menu's own sign, or a photo of the crew that only has the business's name.
    for (const top of ['<a href="#menu"><svg viewBox="0 0 9 9"><path d="M0 0h9v2H0z"/></svg></a>', '<a href="/"><svg class="icon-home" viewBox="0 0 9 9"><path d="M0 0h9v9H0z"/></svg></a>', '<img src="/greenlawn-crew.jpg" alt="The Greenlawn crew">']) {
      site(`<link rel="apple-touch-icon" href="/icon.png"><!--body--><header>${top}</header>`);
      expect([top, (await find()).found]).toEqual([top, "icon"]);
    }
    // A trade's badge, from the folder every picture of the site is in.
    site('<header><a class="brand" href="/"><img src="/media/greenlawn/mark.png"></a></header><div class="logo-row"><img src="/media/greenlawn/icons/quality-pro-logo.png"></div>');
    for (const name of ["mark", "icons/quality-pro-logo"]) file(`https://greenlawn.example/media/greenlawn/${name}.png`, logoPng());
    await find();
    expect(net.asked.at(-1)).toBe("https://greenlawn.example/media/greenlawn/mark.png");
    // The same site, with and without its www.
    site('<header><a href="https://www.greenlawn.example/"><img src="/mark.png"></a></header>');
    expect((await find()).found).toBe("header");
  });

  it("reads a page's own base for its addresses, and an SVG whose names were made small", async () => {
    site('<header><a href="/"><img class="logo" src="assets/logo.png"></a></header>', "https://greenlawn.example/about/");
    net.pages["https://greenlawn.example/about/"]!.body = String(net.pages["https://greenlawn.example/about/"]!.body).replace("<head>", '<head><base href="/">');
    file("https://greenlawn.example/assets/logo.png", logoPng());
    expect((await find("https://greenlawn.example/about/")).found).toBe("header");
    site('<header><a href="/" class="logo"><svg viewbox="0 0 400 60" width="200" height="30"><path fill="#1a7f37" d="M0 0h200v60H0z"/><path fill="#cc0000" d="M200 0h190v60H200z"/></svg></a></header>');
    expect([...(await find()).picture.look!.colors].sort()).toEqual(["#1a7f37", "#cc0000"]);
  });

  it("is quick about a page made to be slow", async () => {
    const quick = async (html: string) => {
      const at = performance.now();
      const logos = await logosSafely(html, "https://greenlawn.example/", AbortSignal.timeout(20_000));
      expect(performance.now() - at).toBeLessThan(4000);
      return logos;
    };
    const inside = '<path d="M0 0h9v9H0z"/>'.repeat(20);
    expect(await quick(`<header>${`<svg class="logo greenlawn">${inside}`.repeat(390)}${"</svg>".repeat(390)}</header>`)).toBeInstanceOf(Array);
    expect(await quick(`<header id="${"logo ".repeat(400_000)}">${'<img class="logo" src="/a.png">'.repeat(400)}</header>`)).toHaveLength(4);
    expect(await quick(`<header><svg class="logo"><path style="fill=${" ".repeat(200_000)}(" d="M0 0h9v9H0z"/></svg></header>`)).toHaveLength(1);
    // Bigger than a logo is: left out, and never written out.
    expect(await quick(`<header><svg class="logo"><path d="${"M0 0h9v9H0z".repeat(60_000)}"/></svg></header>`)).toEqual([]);
  });

  it("draws one that's part of the page itself, its gradients and all, and says when the page's styles held its color", async () => {
    const drawn = '<header><a href="/" class="logo"><svg viewBox="0 0 100 50" onload="x()"><script>alert(1)</script><defs><linearGradient id="g"><stop offset="0" stop-color="#c00"/><stop offset="1" stop-color="#c00"/></linearGradient></defs><path fill="url(#g)" d="M0 0h90v40H0z"/></svg></a></header>';
    site(drawn);
    const colored = await find();
    expect(colored).toMatchObject({ found: "header", picture: { extension: "png", look: { colors: ["#cc0000"] } } });
    expect(colored.colorless).toBeUndefined();
    site('<header><a href="/" class="logo"><svg viewBox="0 0 100 50"><path fill="currentColor" d="M0 0h90v40H0z"/></svg></a></header>');
    expect(await find()).toMatchObject({ colorless: true, picture: { look: { colors: ["#000000"] } } });
  });

  it("doesn't lose the part of one that the page's styles color", async () => {
    const drawn = (name: string) => `<header><a href="/" class="logo"><svg viewBox="0 0 100 50" fill="none"><path fill="#38ac4b" d="M0 0h90v10H0z"/>${name}</svg></a></header>`;
    site(drawn('<g><path class="logo-text" d="M0 20h90v20H0z"/></g>'));
    expect(await find()).toMatchObject({ colorless: true, picture: { look: { colors: ["#000000", "#38ac4b"] } } });
    // An outline, a shape that says it has no color, and one the SVG's own styles color are as they were.
    for (const [name, colors] of [['<path class="line" stroke="#cc0000" stroke-width="9" d="M0 30h90"/>', ["#38ac4b", "#cc0000"]], ['<path class="hit" fill="none" d="M0 20h90v20H0z"/>', ["#38ac4b"]], ['<style>.a{fill:#cc0000}</style><path class="a" d="M0 20h90v20H0z"/>', ["#38ac4b", "#cc0000"]]] as const) {
      site(drawn(name));
      const logo = await find();
      expect([name, logo.colorless, [...logo.picture.look!.colors].sort()]).toEqual([name, undefined, colors]);
    }
  });

  it("reads lazy pictures and the biggest of several sizes, over https", async () => {
    site('<header><a href="/"><img class="logo" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" data-srcset="/logo-1x.png 1x, http://cdn.example/logo-3x.png 3x"></a></header>');
    file("https://cdn.example/logo-3x.png", logoPng());
    expect((await find()).found).toBe("header");
    expect(net.asked.at(-1)).toBe("https://cdn.example/logo-3x.png");
  });

  it("goes on to what the page tells search engines, then its icon, when the header's can't be used", async () => {
    site(`<link rel="apple-touch-icon" href="/icon.png"><script type="application/ld+json">{"@graph":[{"@type":"Organization","logo":{"url":"https://greenlawn.example/said-logo.png"}}]}</script><!--body--><header><a href="/"><img class="logo" src="/logo.avif"></a></header>`);
    file("https://greenlawn.example/logo.avif", "not a picture we take", "image/avif");
    file("https://greenlawn.example/icon.png", logoPng());
    expect((await find()).found).toBe("icon");
    file("https://greenlawn.example/said-logo.png", logoPng());
    expect((await find()).found).toBe("said");
  });

  it("takes the picture itself from a picture's own link", async () => {
    file("https://cdn.example/a/logo.svg", svg(MARK), "image/svg+xml");
    expect(await find("https://cdn.example/a/logo.svg")).toMatchObject({ found: "link", host: "cdn.example", picture: { width: 1600 } });
  });

  it("says there's none, or that it's in the site's own font, and never hides a fault of its own", async () => {
    site('<h1>Greenlawn</h1><img src="/hero.png">');
    await expect(find()).rejects.toMatchObject({ why: "none" });
    site('<script type="application/ld+json">{"@type":"Organization","logo":""}</script><h1>Greenlawn</h1>');
    await expect(find()).rejects.toMatchObject({ why: "none" });
    site('<header><a href="/" class="logo"><svg viewBox="0 0 100 50"><text>Greenlawn</text></svg></a></header>');
    await expect(find()).rejects.toMatchObject({ why: "words" });
    // There, but the site won't hand it over, or it's no picture for a design.
    site('<header><a href="/"><img class="logo" src="/logo.png"></a></header>');
    await expect(find()).rejects.toMatchObject({ why: "lost" });
    file("https://greenlawn.example/logo.png", "not a picture");
    await expect(find()).rejects.toMatchObject({ why: "lost" });
    await expect(find()).rejects.toBeInstanceOf(NoLogo);
    net.pages["https://greenlawn.example/"] = { status: 403 };
    await expect(find()).rejects.toMatchObject({ kind: "unreachable" });
    site('<header><a href="/"><img class="logo" src="/logo.png"></a></header>');
    file("https://greenlawn.example/logo.png", logoPng());
    setPictureWorker(new URL("data:text/javascript,process.exit(0)"));
    try {
      await expect(find()).rejects.toThrow("couldn't be drawn");
    } finally {
      setPictureWorker(null);
    }
    // The same where the page is read, but one that can't be read in the time there is has none to give.
    try {
      setPageWorker(new URL("./fixtures/page-process.mjs", import.meta.url));
      await expect(find()).rejects.toThrow("exit code 3");
      site("<p>slow</p>");
      setPageWorker(new URL("./fixtures/page-process.mjs", import.meta.url), 1000);
      await expect(find()).rejects.toMatchObject({ why: "none" });
    } finally {
      setPageWorker(null);
    }
  }, 30_000);
});
