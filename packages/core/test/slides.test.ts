import { describe, expect, it } from "vitest";
import { parseAnswerChart } from "../src/answerChart";
import { layoutDeck, SLIDE_HEIGHT, SLIDE_WIDTH, SlideTooFull, type Deck, type DeckSlide, type SlideBox } from "../src/slides";

const chart = parseAnswerChart(JSON.stringify({ type: "bar", x: "month", y: ["billed"], format: "money", data: [{ month: "Jan", billed: 1200 }] }))!;
const picture = { path: "co/ai-chat/me/a.jpg", name: "Front bed.jpg", width: 3000, height: 4000 };
const deckOf = (slides: DeckSlide[], over: Partial<Deck> = {}): Deck => ({ title: "Season review", business: "Green Acres", date: "December 21, 2026", color: "#3b7d23", currency: "$", slides, ...over });
const words = (boxes: SlideBox[]) => boxes.flatMap((box) => (box.kind === "words" ? box.lines.map((line) => line.text) : []));

describe("layoutDeck", () => {
  it("makes the first slide from the title, and keeps everything on the slide and off everything else", () => {
    const table = { columns: ["Client", "Quote"], rows: Array.from({ length: 10 }, (_, i) => [`Client ${i}`, `$${i}00`]) };
    const bullets = ["Call the three clients with open quotes", "Book mulch before the 15th"];
    const stats = [{ value: "$83,550", label: "Billed" }, { value: "64", label: "Clients" }];
    const slides = layoutDeck(deckOf([
      { title: "Figures", stats },
      { title: "Figures and words", stats, bullets },
      { title: "Chart", bullets, chart },
      { title: "Picture", text: "The front bed before we started.", picture },
      { title: "Table", text: "Call these first.", table },
      { title: "Everything a slide takes", stats, text: "One line.", table: { ...table, rows: table.rows.slice(0, 3) } },
      { title: "Words", bullets },
    ], { subtitle: "What we billed" }));
    expect(slides).toHaveLength(8);
    expect(words(slides[0]!.boxes)).toEqual(["Season review", "What we billed", "Green Acres  ·  December 21, 2026"]);
    for (const { boxes } of slides) {
      for (const box of boxes) {
        expect(Math.min(box.x, box.y)).toBeGreaterThanOrEqual(0);
        expect(box.x + box.w).toBeLessThanOrEqual(SLIDE_WIDTH);
        expect(box.y + box.h).toBeLessThanOrEqual(SLIDE_HEIGHT);
        for (const other of boxes) {
          if (other === box) continue;
          const apart = box.x + box.w <= other.x + 0.001 || other.x + other.w <= box.x + 0.001 || box.y + box.h <= other.y + 0.001 || other.y + other.h <= box.y + 0.001;
          expect(apart, `${JSON.stringify(box).slice(0, 120)} over ${JSON.stringify(other).slice(0, 120)}`).toBe(true);
        }
      }
    }
  });

  it("leaves room under a picture made with AI for the line that says so", () => {
    const boxes = layoutDeck(deckOf([{ title: "The look", picture: { ...picture, ai: true } }]))[1]!.boxes;
    const drawn = boxes.find((b) => b.kind === "picture")!;
    const line = boxes.find((b) => b.kind === "words" && b.lines[0]?.text === "Made with AI")!;
    const foot = boxes.find((b) => b.kind === "words" && b.lines[0]?.text === "2")!;
    expect(line.y).toBeGreaterThanOrEqual(drawn.y + drawn.h);
    expect(line.y + line.h).toBeLessThanOrEqual(foot.y);
  });

  it("keeps a picture's own shape", () => {
    const box = layoutDeck(deckOf([{ title: "Before", picture }]))[1]!.boxes.find((b) => b.kind === "picture")!;
    expect(box.w / box.h).toBeCloseTo(0.75, 3);
  });

  it("says which slide has more than fits, instead of running it off the bottom", () => {
    const rows = Array.from({ length: 14 }, () => Array.from({ length: 7 }, () => "A long note about what was done there, and why it took longer than it should have, twice over."));
    expect(() => layoutDeck(deckOf([{ title: "Fine", text: "Fine." }, { title: "Too much", table: { columns: Array(7).fill("Notes"), rows } }]))).toThrow(SlideTooFull);
    expect(() => layoutDeck(deckOf([{ title: "Fine", text: "Fine." }, { title: "Too much", table: { columns: Array(7).fill("Notes"), rows } }]))).toThrow(/Slide 3, "Too much", has more rows than fits/);
  });

  it("writes on the brand color in whichever of white and dark reads better, and on white never in a pale one", () => {
    const ink = (color: string) => (layoutDeck(deckOf([], { color }))[0]!.boxes[0] as Extract<SlideBox, { kind: "words" }>).color;
    expect(ink("#0f2a35")).toBe("#FFFFFF");
    expect(ink("#ffe14d")).toBe("#1B2733");
    const value = layoutDeck(deckOf([{ title: "A", stats: [{ value: "64", label: "Clients" }] }], { color: "#ffe14d" }))[1]!.boxes[1] as Extract<SlideBox, { kind: "words" }>;
    expect([value.lines[0]!.text, value.color]).toEqual(["64", "#1B2733"]);
    // A color that isn't one leaves Crewtavo's own.
    expect(layoutDeck(deckOf([], { color: "green" }))[0]!.background).toBe("#0F2A35");
  });

  it("takes out line breaks, control characters and the ** an AI writes for bold", () => {
    expect(words(layoutDeck(deckOf([{ title: "**April**\nwas\u0007 best", bullets: ["Up **20%**"] }]))[1]!.boxes).slice(0, 2)).toEqual(["April was best", "Up 20%"]);
  });
});
