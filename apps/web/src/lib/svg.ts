/** What an SVG file needs before a browser can draw it as a picture the way it was made. */

const attribute = (tag: string, name: string) => new RegExp(`\\s${name}\\s*=\\s*["']\\s*([^"']*)`, "i").exec(tag)?.[1]?.trim();

/**
 * An SVG that says neither its size nor which part of it shows is drawn 300 × 150 and cut off there:
 * the same one with `room` for what it may hold, for its empty margins to be cut off afterwards.
 * Null for one that says either, which is drawn as it is.
 */
export function roomyIfUnsized(svg: string, room = 1000): string | null {
  const root = /<svg\b[^>]*>/i.exec(svg)?.[0];
  if (!root || attribute(root, "viewBox")) return null;
  const size = (name: string) => /^[\d.]+(?!.*%)/.test(attribute(root, name) ?? "");
  if (size("width") && size("height")) return null;
  const bare = root.replace(/\s(?:width|height|viewBox)\s*=\s*(?:"[^"]*"|'[^']*')/gi, "");
  return svg.replace(root, () => bare.replace(/^<svg/i, `<svg viewBox="0 0 ${room} ${room}" width="${room}" height="${room}"`));
}

const ANY_DEVICE = /^(?:serif|sans-serif|monospace|cursive|fantasy|math|emoji|system-ui|ui-[\w-]+|-apple-system|BlinkMacSystemFont|inherit|initial|unset)$/i;
const QUOTES = `(?:["']|&quot;|&#39;|&apos;)*`;
const NAME = `\\s*${QUOTES}\\s*[^,;"'}<>&]+${QUOTES}`;
const FAMILY = new RegExp(`font-family\\s*[:=](${NAME}(?:\\s*,${NAME})*)`, "gi");
/** Each list of fonts asked for, first choice first. */
const familiesIn = (css: string) =>
  [...css.matchAll(FAMILY)]
    .map((found) => found[1]!.replace(/["']|&quot;|&#39;|&apos;/g, "").split(",").map((name) => name.trim()).filter(Boolean))
    .filter((names) => names.length);

const squeezed = (name: string) => name.replace(/[\s-]/g, "").toLowerCase();
const plain = (name: string) => squeezed(name.replace(/-[^-]*$/, "").replace(/(?:PS)?(?:MT)?$/, ""));
/** Design programs write the font file's own name and then the font's: Oswald-Bold, Oswald. */
const sameFont = (a: string, b: string) => squeezed(a) === squeezed(b) || plain(a) === plain(b);

/** The fonts an SVG's words ask for and doesn't bring along, each with the other names it goes by there: without them its words are drawn in another. */
export function fontsAskedFor(svg: string): string[][] {
  if (!/<text[\s>]/i.test(svg)) return [];
  const faces = svg.match(/@font-face\s*\{[^}]*\}/gi) ?? [];
  const brought = new Set(faces.filter((face) => /url\(\s*["']?data:/i.test(face)).flatMap(familiesIn).flat());
  const asked = familiesIn(svg)
    .filter(([first]) => !brought.has(first!) && !ANY_DEVICE.test(first!))
    .map(([first, ...others]) => [first!, ...others.filter((name) => sameFont(first!, name))]);
  return [...new Map(asked.map((names) => [names.join(), names])).values()];
}

/** Whether an SVG shows a picture that's only linked from it, which a browser leaves out of one drawn as a picture. */
export const linksAPicture = (svg: string) => /<(?:image|feImage|use)\b[^>]*?\s(?:xlink:)?href\s*=\s*["']\s*(?!data:|#)[^"'\s]/i.test(svg);

/** Whether this device has a font: words in it come out another width than in one of the two it would fall back to. A font this page brought itself isn't there for a picture. */
export function onThisDevice(family: string): boolean {
  if ([...document.fonts].some((face) => face.family.replace(/["']/g, "").toLowerCase() === family.toLowerCase())) return false;
  const ctx = document.createElement("canvas").getContext("2d")!;
  const width = (font: string) => {
    ctx.font = `72px ${font}`;
    return ctx.measureText("mmMMwwWWiiIIllLL@#&0189").width;
  };
  return ["monospace", "serif"].some((other) => width(`"${family}", ${other}`) !== width(other));
}
