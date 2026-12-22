/**
 * Slides Tavo makes in its chat: a PowerPoint file laid out by core slides.ts, in the business's own
 * color, with the photos and pictures that are in the chat.
 */
import { parseAnswerChart } from "@crewtavo/core/answerChart";
import type { ChatPartFile } from "@crewtavo/core/assistantChat";
import { SlideTooFull, type Deck, type SlidePicture } from "@crewtavo/core/slides";
import { z } from "zod";
import { aiMade } from "../lib/aiMade";
import { settingsAs } from "../lib/companySettings";
import { adminClient } from "../lib/supabase";
import { pictureSize } from "../services/documentPdf";
import { isPng } from "../services/logo";
import { slideDeckFile } from "../services/slideDeck";
import { currencyOf, MADE_FILE, storeMade } from "./files";
import { companyArg, rows as fetchRows, tool, type ToolContext } from "./tool";

const MOST_PICTURES = 12;

const slideInput = z.object({
  title: z.string().trim().min(1).max(90),
  text: z.string().trim().max(600).optional().describe("A sentence or two."),
  bullets: z.array(z.string().trim().min(1).max(160)).max(8).optional(),
  stats: z.array(z.object({ value: z.string().trim().min(1).max(20), label: z.string().trim().min(1).max(60) })).min(1).max(4).optional().describe("Big figures: value $48,200, label Billed in March."),
  table: z.object({ columns: z.array(z.string().max(40)).min(1).max(7), rows: z.array(z.array(z.string().max(120))).min(1).max(14) }).optional(),
  chart: z.record(z.string(), z.unknown()).optional().describe('The same data as a ```chart block: {"type":"bar","x":"month","y":["billed"],"labels":{"billed":"Billed"},"format":"money","data":[{"month":"Jan","billed":1200}]}.'),
  picture: z.string().trim().max(200).optional().describe("The name of a photo attached in this chat, or of a picture you made here. Never one made with AI as the business's own work: the slide says Made with AI under those."),
  notes: z.string().trim().max(2000).optional().describe("What to say, for whoever presents it. It isn't on the slide."),
});

/** A photo or picture in this chat by its name, as the slide's own copy. */
async function pictureIn(ctx: ToolContext, name: string): Promise<{ picture: SlidePicture; data: string }> {
  const own = `${ctx.companyId}/ai-chat/${ctx.userId}/`;
  const here = [...(ctx.chatFiles ?? []).filter((f) => f.type.startsWith("image/")), ...(ctx.chatPictures?.() ?? [])].filter((f) => f.path.startsWith(own)).reverse();
  const file = here.find((f) => f.name === name) ?? here.find((f) => f.name.toLowerCase() === name.toLowerCase());
  if (!file) throw new Error(`There's no picture called ${name} in this chat. Here: ${[...new Set(here.map((f) => f.name))].join(", ") || "none"}.`);
  const got = await adminClient(ctx.env).storage.from("files").download(file.path);
  if (got.error || !got.data) throw new Error(`${file.name} couldn't be opened. Leave it off, or ask them to attach it again.`);
  const bytes = new Uint8Array(await got.data.arrayBuffer());
  const size = pictureSize(bytes);
  if (!size) throw new Error(`${file.name} can't go on a slide: only JPEG and PNG pictures can.`);
  return { picture: { path: file.path, name: file.name, ...size, ...(aiMade(bytes, file.name) ? { ai: true } : {}) }, data: `data:image/${isPng(bytes) ? "png" : "jpeg"};base64,${Buffer.from(bytes).toString("base64")}` };
}

export const slideTools = {
  export_to_slides: tool({
    description:
      "Make a PowerPoint deck (.pptx) to present or send: a season review, a pitch to a property manager, crew training. A first slide is made from the title, subtitle, business and date, so don't write one: it counts as one of however many slides they asked for. Keep each slide to one point: a title that says it, then a few short bullets, big figures, or one of a table, a chart or a picture, beside or under the words. Look the numbers up first, and say about the business only what its records or the person told you. The file appears in the chat with a preview of every slide; to change it, make it again whole.",
    input: z.object({
      title: z.string().trim().min(1).max(100),
      subtitle: z.string().trim().max(160).optional(),
      slides: z.array(slideInput).min(1).max(30),
      language: z.enum(["en", "es"]).optional().describe("The language you wrote the slides in, English if left out: the date is written in it too."),
      ...companyArg,
    }),
    beta: true,
    run: async (ctx, a) => {
      const pictures = new Map<string, string>();
      const found = new Map<string, SlidePicture>();
      const slides: Deck["slides"] = [];
      for (const [i, { chart, picture, ...slide }] of a.slides.entries()) {
        const which = `Slide ${i + 2}, "${slide.title}",`;
        if ([chart, picture, slide.table].filter(Boolean).length > 1) throw new Error(`${which} has more than one of a table, a chart and a picture. Give each its own slide.`);
        const drawn = chart ? parseAnswerChart(JSON.stringify(chart)) : null;
        if (chart && !drawn) throw new Error(`${which} has a chart that can't be drawn. Give type, x, y, format and data, as in a chart block, with numbers as numbers.`);
        if (picture && !found.has(picture)) {
          if (found.size >= MOST_PICTURES) throw new Error(`A deck takes ${MOST_PICTURES} pictures at most.`);
          const one = await pictureIn(ctx, picture);
          found.set(picture, one.picture);
          pictures.set(one.picture.path, one.data);
        }
        slides.push({ ...slide, ...(drawn ? { chart: drawn } : {}), ...(picture ? { picture: found.get(picture)! } : {}) });
      }
      const [business, settings, currency] = await Promise.all([fetchRows(ctx.db.from("companies").select("name").eq("id", ctx.companyId).limit(1)), settingsAs(ctx.db, ctx.companyId), currencyOf(ctx)]);
      const color = (settings as { branding?: { color?: unknown } } | null)?.branding?.color;
      const deck: Deck = {
        title: a.title,
        ...(a.subtitle ? { subtitle: a.subtitle } : {}),
        business: typeof business[0]?.name === "string" ? business[0].name : "",
        date: new Date().toLocaleDateString(a.language === "es" ? "es-US" : "en-US", { year: "numeric", month: "long", day: "numeric", timeZone: ctx.timezone }),
        color: typeof color === "string" ? color : "#0F2A35",
        currency,
        ...(a.language ? { language: a.language } : {}),
        slides,
      };
      const bytes = await slideDeckFile(deck, pictures).catch((error) => {
        throw error instanceof SlideTooFull ? new Error(error.message) : error;
      });
      const path = await storeMade(ctx, bytes, "pptx");
      const file: ChatPartFile = { path, name: `${a.title.replace(/\.pptx$/i, "")}.pptx`, kind: "slides", meta: { bytes: bytes.byteLength, deck } };
      return { file: file.name, slides: slides.length + 1, [MADE_FILE]: file };
    },
  }),
};
