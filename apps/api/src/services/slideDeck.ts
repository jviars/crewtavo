/**
 * A deck (core slides.ts) as a PowerPoint file: words, tables and charts that can be changed in
 * PowerPoint, Keynote or Google Slides, with the notes under each slide. Made here with no AI.
 */
import { layoutDeck, plain, SLIDE_FONT, SLIDE_HEIGHT, SLIDE_WIDTH, type Deck, type SlideBox } from "@crewtavo/core/slides";
import { unzipSync, zipSync } from "fflate";
import PptxGenJS from "pptxgenjs";

type Slide = PptxGenJS.Slide;

/** A color as the file writes it: no #. */
const hex = (color: string) => color.replace("#", "").toUpperCase();

function draw(pptx: PptxGenJS, slide: Slide, box: SlideBox, pictures: ReadonlyMap<string, string>, lang: string) {
  const at = { x: box.x, y: box.y, w: box.w, h: box.h };
  if (box.kind === "words") {
    slide.addText(
      box.lines.map((line, i) => ({ text: line.text, options: { ...(line.bullet ? { bullet: { indent: 18 } } : {}), breakLine: i < box.lines.length - 1, paraSpaceAfter: box.lines.length > 1 ? Math.round(box.size * 0.45) : 0 } })),
      { ...at, margin: 0, lang, fontFace: SLIDE_FONT, fontSize: box.size, bold: box.bold ?? false, color: hex(box.color), align: box.align ?? "left", valign: box.valign, fit: "shrink" },
    );
  } else if (box.kind === "picture") {
    const data = pictures.get(box.picture.path);
    if (data) slide.addImage({ ...at, data, altText: box.picture.name });
  } else if (box.kind === "table") {
    const line = { type: "solid" as const, pt: 0.75, color: "D9DEE3" };
    const none = { type: "none" as const };
    slide.addTable(
      [
        box.columns.map((text) => ({ text, options: { bold: true, color: hex(box.ink), fill: { color: hex(box.color) } } })),
        ...box.rows.map((row) => box.columns.map((_, c) => ({ text: row[c] ?? "", options: { color: "1B2733" } }))),
      ],
      { x: box.x, y: box.y, w: box.w, colW: box.widths, rowH: box.heights, fontFace: SLIDE_FONT, fontSize: box.size, valign: "middle", margin: [0.04, 0.1, 0.04, 0.1], border: [none, none, line, none] },
    );
  } else {
    const { chart } = box;
    const labels = chart.data.map((row) => plain(String(row[chart.x] ?? "")));
    const format = chart.format === "money" ? `"${box.currency.replaceAll('"', "")}"#,##0` : chart.format === "percent" ? '0.#"%"' : "#,##0.##";
    const pie = chart.type === "pie";
    slide.addChart(
      pie ? pptx.ChartType.pie : pptx.ChartType[chart.type as "bar" | "line" | "area"],
      chart.series.map((series) => ({ name: plain(series.label), labels, values: chart.data.map((row) => (typeof row[series.key] === "number" ? (row[series.key] as number) : 0)) })),
      {
        ...at,
        chartColors: (pie ? labels.map((_, i) => box.colors[i % box.colors.length]!) : box.colors.slice(0, chart.series.length)).map(hex),
        ...(chart.title ? { showTitle: true, title: plain(chart.title), titleFontFace: SLIDE_FONT, titleFontSize: 14, titleColor: "5B6875" } : { showTitle: false }),
        showLegend: pie || chart.series.length > 1,
        legendPos: "b",
        legendFontFace: SLIDE_FONT,
        legendFontSize: 12,
        ...(pie
          ? { showPercent: false, showValue: true, dataLabelPosition: "outEnd" as const, dataLabelColor: "1B2733", dataLabelFontFace: SLIDE_FONT, dataLabelFontSize: 14, dataLabelFormatCode: format, dataBorder: { pt: 1.5, color: "FFFFFF" } }
          : { catAxisLabelFontFace: SLIDE_FONT, catAxisLabelFontSize: 12, valAxisLabelFontFace: SLIDE_FONT, valAxisLabelFontSize: 12, valAxisLabelFormatCode: format, valGridLine: { color: "E3E7EB", size: 0.75 }, catGridLine: { style: "none" as const }, barGapWidthPct: 60, ...(chart.stacked ? { barGrouping: "stacked" as const } : {}) }),
      },
    );
  }
}

/** The .pptx, with `pictures` as data URLs by the path each slide names. */
export async function slideDeckFile(deck: Deck, pictures: ReadonlyMap<string, string>): Promise<Uint8Array> {
  const pptx = new PptxGenJS();
  pptx.defineLayout({ name: "WIDE", width: SLIDE_WIDTH, height: SLIDE_HEIGHT });
  pptx.layout = "WIDE";
  pptx.title = deck.title;
  // Not its `company` too: the library writes that one unescaped, and a name with an & makes a file PowerPoint calls damaged.
  pptx.author = deck.business;
  pptx.theme = { headFontFace: SLIDE_FONT, bodyFontFace: SLIDE_FONT };
  for (const { background, boxes, notes } of layoutDeck(deck)) {
    const slide = pptx.addSlide();
    slide.background = { color: hex(background) };
    for (const box of boxes) draw(pptx, slide, box, pictures, deck.language === "es" ? "es-US" : "en-US");
    if (notes) slide.addNotes(notes);
  }
  const made = unzipSync((await pptx.write({ outputType: "uint8array" })) as Uint8Array);
  // Without the folders the library lists in the zip: some online viewers won't open a file that has them.
  return zipSync(Object.fromEntries(Object.entries(made).filter(([name]) => !name.endsWith("/"))));
}
