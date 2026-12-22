/**
 * The typefaces Tavo's designs can use: open-licensed families kept with Crewtavo itself
 * (apps/web/public/design-fonts, licenses beside them), since a design never loads anything from
 * another site. A frame only names a family; the board, an export and a published website each add
 * the font file for it. A mail app loads none, so an email falls back to the family after it.
 */
export interface DesignFont {
  family: string;
  files: ReadonlyArray<{ file: string; weight: string }>;
  /** What it's good for, for the AI choosing one. */
  use: string;
}
const one = (family: string, file: string, weight: string, use: string): DesignFont => ({ family, files: [{ file: `${file}.woff2`, weight }], use });

export const DESIGN_FONTS: readonly DesignFont[] = [
  one("Oswald", "oswald", "200 700", "condensed sans; signs, headlines, phone numbers"),
  one("Bebas Neue", "bebas-neue", "400", "tall capitals only; posters, shirts, truck doors"),
  one("Anton", "anton", "400", "very heavy condensed; one loud line"),
  { family: "Barlow Condensed", files: [{ file: "barlow-condensed-500.woff2", weight: "500" }, { file: "barlow-condensed-700.woff2", weight: "700" }], use: "highway-sign condensed, weights 500 and 700; cards, signs, labels" },
  one("Archivo", "archivo", "100 900", "sturdy grotesque; work brands, web pages"),
  one("Inter", "inter", "100 900", "neutral; small text and tables"),
  one("Figtree", "figtree", "300 900", "friendly geometric; Crewtavo's own"),
  one("Montserrat", "montserrat", "100 900", "wide geometric; names set in capitals"),
  one("Roboto Slab", "roboto-slab", "100 900", "plain slab serif; hardware-store feel"),
  one("Alfa Slab One", "alfa-slab-one", "400", "fat slab; badges, wood-type looks"),
  one("Graduate", "graduate", "400", "varsity block capitals; crew shirts and caps"),
  one("Source Serif 4", "source-serif-4", "200 900", "bookish serif; letters, menus, longer text"),
  one("Playfair Display", "playfair-display", "400 900", "high-contrast serif; elegant invitations, estates"),
  one("Yellowtail", "yellowtail", "400", "sign-painter's script; a name on a shirt or a truck"),
  one("Kaushan Script", "kaushan-script", "400", "brush script; one word"),
  one("Caveat", "caveat", "400 700", "handwriting; a note, an arrow's label"),
];

/** Where the font files are, on Crewtavo's own address. */
export const DESIGN_FONT_PATH = "/design-fonts/";

/** The families a page names, wherever in it it names them. One that's only a word in its text costs nothing: a browser loads a font when it's used. */
export function designFontsIn(html: string): DesignFont[] {
  if (!/font/i.test(html)) return [];
  return DESIGN_FONTS.filter((font) => new RegExp(`(?<![\\w-])${font.family}(?![\\w-])`, "i").test(html));
}

/** The @font-face rules for some families, each file at the address `at` gives it. */
export function designFontFaces(fonts: readonly DesignFont[], at: (file: string) => string = (file) => `${DESIGN_FONT_PATH}${file}`): string {
  return fonts
    .flatMap((font) => font.files.map(({ file, weight }) => `@font-face{font-family:"${font.family}";font-style:normal;font-weight:${weight};font-display:block;src:url(${at(file)}) format("woff2")}`))
    .join("");
}
