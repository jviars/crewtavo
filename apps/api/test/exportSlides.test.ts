/**
 * The PowerPoint file Tavo makes (assistant-tools/slides.ts): one PowerPoint can open whatever the
 * words are, with real charts and tables, the business's own color, and only pictures from this chat.
 */
import { unzipSync, strFromU8 } from "fflate";
import { describe, expect, it, vi } from "vitest";
import { MADE_FILE } from "../src/assistant-tools/files";
import { slideTools } from "../src/assistant-tools/slides";
import type { ToolContext } from "../src/assistant-tools/tool";
import { memoryClient, memoryDb, type MemoryDb } from "./fixtures/memoryDb";

const server = vi.hoisted(() => ({ world: null as unknown }));
vi.mock("../src/lib/supabase", async (original) => ({ ...(await original<object>()), adminClient: () => memoryClient(server.world as MemoryDb) }));

const COMPANY = "11111111-1111-1111-1111-111111111111";
const USER = "22222222-2222-2222-2222-222222222222";
const OWN = `${COMPANY}/ai-chat/${USER}`;
const PNG = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));

function setup(over: Partial<ToolContext> = {}) {
  const world = memoryDb({ companies: [{ id: COMPANY, name: "Reed & Sons <Lawn>", currency: "USD" }] });
  // Read as the app does: the settings column itself isn't anyone's to select.
  world.rpc.company_settings = () => ({ branding: { color: "#3b7d23" } });
  server.world = world;
  const ctx = { db: memoryClient(world), env: {}, userId: USER, companyId: COMPANY, timezone: "America/Chicago", role: "owner", permissions: [], ...over } as unknown as ToolContext;
  const make = async (slides: unknown[], title = "Season review", more: Record<string, unknown> = {}) => {
    const result = (await slideTools.export_to_slides.run(ctx, slideTools.export_to_slides.input.parse({ title, slides, ...more }))) as Record<string | symbol, unknown>;
    const file = result[MADE_FILE] as { path: string; name: string; kind: string; meta: { deck: { slides: unknown[]; color: string } } };
    return { result, file, parts: unzipSync(world.files[file.path]!) };
  };
  return { world, make };
}

describe("export_to_slides", () => {
  it("makes a PowerPoint file whose every part holds, whatever the words are", async () => {
    const nasty = `Mulch & "beds" <front> it's`;
    const { make } = setup();
    const { result, file, parts } = await make([
      { title: nasty, bullets: [nasty], notes: nasty, chart: { type: "bar", title: nasty, x: "month", y: ["billed"], labels: { billed: nasty }, format: "money", data: [{ month: nasty, billed: 1200 }, { month: "Feb", billed: 1500 }] } },
      { title: "Quotes", table: { columns: ["Client", nasty], rows: [["Grace", nasty], ["Dan"]] } },
      { title: "Work", chart: { type: "pie", x: "work", y: ["billed"], data: [{ work: nasty, billed: 5 }, { work: "Mowing", billed: 7 }] } },
    ], nasty);
    expect(file.kind).toBe("slides");
    expect(file.path.startsWith(`${OWN}/`)).toBe(true);
    expect(file.path.endsWith(".pptx")).toBe(true);
    // The first slide is made from the title.
    expect(result.slides).toBe(4);
    const names = Object.keys(parts);
    expect(names.filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))).toHaveLength(4);
    expect(names.filter((name) => /^ppt\/charts\/chart\d+\.xml$/.test(name))).toHaveLength(2);
    expect(names.filter((name) => name.endsWith("/"))).toEqual([]);
    // One character left as it was typed, in any part, and PowerPoint calls the file damaged.
    for (const name of names.filter((n) => /\.(xml|rels)$/.test(n))) {
      expect(strFromU8(parts[name]!), name).not.toMatch(/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);)|<front>|<Lawn>|"beds"/i);
    }
    const slide = strFromU8(parts["ppt/slides/slide2.xml"]!);
    expect(slide).toContain("Mulch &amp; &quot;beds&quot; &lt;front&gt;");
    expect(strFromU8(parts["ppt/slides/slide1.xml"]!)).toContain("3B7D23");
    expect(strFromU8(parts["ppt/slides/slide1.xml"]!)).toContain("Reed &amp; Sons");
    expect(strFromU8(parts["ppt/notesSlides/notesSlide2.xml"]!)).toContain("Mulch &amp;");
    // The preview is drawn from what's kept with the file, not by reading it back.
    expect(file.meta.deck.slides).toHaveLength(3);
  });

  it("puts a photo attached in this chat on a slide, and no one else's file", async () => {
    const theirs = `${COMPANY}/ai-chat/33333333-3333-3333-3333-333333333333/x.png`;
    const files = [{ path: `${OWN}/a.png`, name: "Front bed.png", type: "image/png", size: 10 }, { path: theirs, name: "Other.png", type: "image/png", size: 10 }];
    const { world, make } = setup({ chatFiles: files });
    world.files[`${OWN}/a.png`] = PNG;
    world.files[theirs] = PNG;
    const { parts } = await make([{ title: "Before", picture: "front bed.png" }]);
    const media = Object.keys(parts).filter((name) => name.startsWith("ppt/media/"));
    expect(media).toHaveLength(1);
    expect(Buffer.from(parts[media[0]!]!).equals(Buffer.from(PNG))).toBe(true);
    await expect(make([{ title: "Before", picture: "Other.png" }])).rejects.toThrow("There's no picture called Other.png in this chat. Here: Front bed.png.");
  });

  it("writes the date, and marks the words for spelling, in the slides' own language", async () => {
    const { make } = setup();
    const first = async (more: Record<string, unknown>) => strFromU8((await make([{ title: "Abril", text: "El mejor mes." }], "Temporada", more)).parts["ppt/slides/slide1.xml"]!);
    const month = (locale: string) => new Date().toLocaleDateString(locale, { month: "long", timeZone: "America/Chicago" });
    const spanish = await first({ language: "es" });
    expect(spanish).toContain(` de ${month("es-US")} de `);
    expect(spanish).toContain('lang="es-US"');
    const english = await first({});
    expect(english).toContain(`${month("en-US")} `);
    expect(english).not.toContain("es-US");
  });

  it("says under a picture made with AI that it was, and not under a photo", async () => {
    const { world, make } = setup({ chatFiles: [{ path: `${OWN}/a.png`, name: "Front bed.png", type: "image/png", size: 10 }], chatPictures: () => [{ path: `${OWN}/b.png`, name: "Spring lawn (AI).png" }] });
    world.files[`${OWN}/a.png`] = PNG;
    world.files[`${OWN}/b.png`] = PNG;
    const slides = [{ title: "Before", picture: "Front bed.png" }, { title: "The look", picture: "Spring lawn (AI).png" }];
    const { parts } = await make(slides);
    expect(strFromU8(parts["ppt/slides/slide2.xml"]!)).not.toContain("Made with AI");
    expect(strFromU8(parts["ppt/slides/slide3.xml"]!)).toContain("Made with AI");
    expect(strFromU8((await make(slides, "Temporada", { language: "es" })).parts["ppt/slides/slide3.xml"]!)).toContain("Hecha con IA");
  });

  it("tells the model what to change when a slide can't be made", async () => {
    const { world, make } = setup();
    const table = { columns: ["A"], rows: [["1"]] };
    await expect(make([{ title: "Both", table, chart: { type: "bar", x: "a", y: ["b"], data: [{ a: "x", b: 1 }] } }])).rejects.toThrow('Slide 2, "Both", has more than one of a table, a chart and a picture.');
    await expect(make([{ title: "Bad chart", chart: { type: "radar" } }])).rejects.toThrow("has a chart that can't be drawn");
    const wide = { columns: Array(7).fill("Notes"), rows: Array(14).fill(Array(7).fill("A long note about what was done there, and why it took longer than it should have.")) };
    await expect(make([{ title: "Full", table: wide }])).rejects.toThrow("Cut it down, or split it over two slides.");
    expect(Object.keys(world.files)).toEqual([]);
  });
});
