/**
 * The words and figures of the redesigned roofing screens (the Trade-Roofing boards): the project
 * page's band and track (flow/page.ts), the list's pipeline (flow/projects.ts), the estimate table's
 * columns (estimate/rows.ts), the line by a new roof estimate's Start, and the iPad's price bar
 * (visit/price.ts). Every figure is worked out from the project; these check the sentences hold.
 */
import { english } from "@crewtavo/core/i18n";
import { describe, expect, it } from "vitest";
import { bandWords, estimateLine, invoicesLine, offerLine, trackNotes, type BandFacts, type TrackFacts } from "../src/features/roofing/flow/page";
import { PIPE_OF, projectPipeline, rowAmount } from "../src/features/roofing/flow/projects";
import { amountText, lineSource, SOURCE_WORDS, tableDetail } from "../src/features/roofing/estimate/rows";
import { changesLine } from "../src/features/roofing/visit/price";

const plain = (s: string | null) => (s ?? "").replace(/[  ]/g, " ");

const facts = (patch: Partial<BandFacts> = {}): BandFacts => ({
  step: "range",
  state: "unsent",
  who: "dana",
  rep: "Sam",
  measured: true,
  squares: 29.6,
  onSite: null,
  priced: true,
  pricing: false,
  optionCount: 0,
  rangeNow: { low: 23650, high: 27250 },
  rangeSent: null,
  outdated: false,
  sentOn: null,
  yesOn: null,
  chosen: null,
  visitAt: null,
  pricedOnSite: null,
  exactSentOn: null,
  total: 24703,
  signedOn: null,
  job: null,
  invoiceText: null,
  ...patch,
});

describe("the band on a roofing project", () => {
  it("says what to do next, with the homeowner's name where a sentence starts with it", () => {
    expect(plain(bandWords(facts()).title)).toBe("Priced from the roof. Send dana the range.");
    expect(plain(bandWords(facts()).sub)).toBe("Dana sees $23,650 to $27,250 and says yes to a visit for the exact price.");
  });

  it("counts the options in words", () => {
    const words = bandWords(facts({ optionCount: 3, rangeNow: { low: 23673, high: 44737 } }));
    expect(plain(words.title)).toBe("Three options priced from the roof. Send dana the range.");
    expect(plain(words.sub)).toContain("across the three");
  });

  it("says the range is out, and when it changed since", () => {
    const sent = facts({ state: "waiting", rangeSent: { low: 23650, high: 27250 }, sentOn: "Dec 5" });
    expect(plain(bandWords(sent).title)).toBe("Dana has the range: $23,650 to $27,250.");
    const changed = bandWords({ ...sent, outdated: true, rangeNow: { low: 24000, high: 27600 } });
    expect(plain(changed.title)).toBe("The estimate changed since dana got the range.");
    expect(plain(changed.sub)).toBe("Sent Dec 5 at $23,650 to $27,250. Send it again and dana sees $24,000 to $27,600.");
  });

  it("names the visit and who goes", () => {
    const words = bandWords(facts({ step: "visit", state: "accepted", rangeSent: { low: 23650, high: 27250 }, visitAt: "Tue, Dec 15, 9:00 AM" }));
    expect(plain(words.title)).toBe("Dana said yes to $23,650 to $27,250. Sam sees dana Tue, Dec 15, 9:00 AM.");
  });

  it("says why a roof is measured on site", () => {
    const words = bandWords(facts({ step: "takeoff", measured: false, onSite: { reason: "Trees cover the back slope." } }));
    expect(words.title).toBe("Sam measures this roof on site.");
    expect(words.sub).toMatch(/^Not from the air: Trees cover the back slope\. Once it's measured/);
  });

  it("is closed for a lost estimate, whatever the step", () => {
    expect(bandWords(facts({ state: "closed", step: "visit" })).title).toBe("This estimate is closed.");
  });
});

describe("the invoices line", () => {
  const invoice = (patch: Partial<{ number: number | null; kind: string; status: string; total: number; balance_due: number }> = {}) => ({ number: 1, kind: "deposit", status: "sent", total: 6000, balance_due: 6000, ...patch });

  it("says a draft is waiting to be sent first", () => {
    expect(plain(invoicesLine([invoice({ status: "draft" })], "Greg"))).toBe("Invoice #1, the deposit for $6,000.00, is a draft: send it to Greg.");
  });

  it("says what's billed and still to pay, leaving void ones out", () => {
    expect(plain(invoicesLine([invoice({ balance_due: 0, status: "paid" }), invoice({ number: 2, kind: "final", total: 18703, balance_due: 18703 }), invoice({ number: 3, status: "void" })], "Greg"))).toBe(
      "$24,703.00 billed on 2 invoices; $18,703.00 still to pay.",
    );
    expect(plain(invoicesLine([invoice({ balance_due: 0, status: "paid" })], "Greg"))).toBe("$6,000.00 billed and paid. Bill the rest once the roof is on.");
  });

  it("says what to bill with none yet", () => {
    expect(invoicesLine([], "Greg")).toBe("Bill the deposit now, and the rest once the roof is on.");
  });
});

describe("the track's notes", () => {
  const track = (patch: Partial<TrackFacts> = {}): TrackFacts => ({
    step: "range",
    who: "dana",
    measuredOn: "Dec 2",
    squares: 29.6,
    onSite: false,
    optionCount: 3,
    lineCount: 0,
    sentOn: null,
    yesOn: null,
    visitAt: null,
    signedOn: null,
    job: null,
    invoiceText: null,
    ...patch,
  });

  it("says what each step came to, how far the current one is, and what later ones will be", () => {
    const notes = trackNotes(track());
    expect(notes.takeoff).toBe("Dec 2 · 29.6 sq");
    expect(notes.estimate).toBe("3 options");
    expect(notes.range).toBe("3 options, not sent");
    expect(notes.visit).toBe("The exact price, on the roof");
    expect(notes.schedule).toBe("A crew and a day");
  });

  it("follows the project along", () => {
    const notes = trackNotes(track({ step: "schedule", sentOn: "Dec 5", yesOn: "Dec 6", signedOn: "Dec 15", job: { number: 42, scheduled: false } }));
    expect(notes.range).toBe("Yes on Dec 6");
    expect(notes.visit).toBe("Signed Dec 15");
    expect(notes.schedule).toBe("Job #42, not scheduled");
    expect(notes.invoice).toBe("Deposit and the rest");
  });
});

describe("the estimate in a line", () => {
  it("gives the span of the options, or the lines and their sum", () => {
    expect(plain(estimateLine([{ total: 44737 }, { total: 23673 }, { total: 31000 }], 3, 20, 0))).toBe("3 options, $23,673 to $44,737");
    expect(estimateLine([], 2, 0, 0)).toBe("2 options, not priced yet");
    expect(plain(estimateLine([], 0, 12, 18304))).toBe("12 lines, $18,304");
    expect(estimateLine([], 0, 0, 0)).toBeNull();
  });
});

describe("the list's pipeline", () => {
  it("puts each group in its part, and nothing closed in any", () => {
    expect(PIPE_OF.measure).toBe("priced");
    expect(PIPE_OF.range).toBe("out");
    expect(PIPE_OF.scheduled).toBe("work");
    expect(PIPE_OF.unpaid).toBe("bill");
    expect(PIPE_OF.lost).toBeNull();
  });

  it("counts what's being priced and sums the rest, ranges at their low end", () => {
    const parts = projectPipeline([
      { group: "measure", price: null },
      { group: "send", price: { kind: "total", amount: 18000 } },
      { group: "range", price: { kind: "range", low: 23650, high: 27250 } },
      { group: "visit", price: { kind: "from", amount: 30000 } },
      { group: "signed", price: { kind: "total", amount: 24703 } },
      { group: "unpaid", price: { kind: "total", amount: 12000 } },
    ]);
    expect(parts.map((p) => [p.key, p.count, p.amount])).toEqual([
      ["priced", 2, null],
      ["out", 2, 53650],
      ["work", 1, 24703],
      ["bill", 1, 12000],
    ]);
    expect(parts[0]!.sub).toBe("to measure, price or send");
    expect(parts[1]!.sub).toBe("2 projects · low end of each range");
    expect(parts[1]!.from).toBe(true);
    expect(parts[2]!.sub).toBe("1 project · 1 to schedule");
    expect(parts[3]!.sub).toBe("1 project · 1 waiting on payment");
  });

  it("counts nothing for a row not priced yet", () => {
    expect(rowAmount(null)).toBe(0);
    expect(rowAmount({ kind: "range", low: 100, high: 200 })).toBe(100);
  });
});

describe("the estimate table's columns", () => {
  const own = new Set(["svc-vent"]);

  it("says where each line comes from", () => {
    expect(lineSource({ name: "Architectural shingle roof", service_id: null, formula: "squares" }, own)).toBe("roof");
    expect(lineSource({ name: "Drip edge", service_id: null, formula: "eave_ft + rake_ft" }, own)).toBe("edges");
    expect(lineSource({ name: "Ridge cap", service_id: null, formula: "ridge_ft + hip_ft" }, own)).toBe("ridge");
    expect(lineSource({ name: "Valley flashing", service_id: null, formula: "valley_ft" }, own)).toBe("valleys");
    expect(lineSource({ name: "Ridge vent", service_id: "svc-vent", formula: null }, own)).toBe("package");
    expect(lineSource({ name: "Chimney flashing", service_id: "svc-chimney", formula: null }, own)).toBe("added");
    expect(english(SOURCE_WORDS.added)).toBe("Added");
  });

  it("gives a short amount", () => {
    expect(plain(amountText(29.6, "square"))).toBe("29.6 sq");
    expect(plain(amountText(219, "ft"))).toBe("219 ft");
    expect(plain(amountText(3, ""))).toBe("3 ea");
  });

  it("says what a line is worked out from, under its name", () => {
    expect(tableDetail({ name: "Architectural shingle roof", service_id: null, formula: "squares" }, own, 12)).toBe("Roof squares with 12% waste");
    expect(tableDetail({ name: "Drip edge", service_id: null, formula: "eave_ft + rake_ft" }, own)).toBe("Eaves and rakes");
    expect(tableDetail({ name: "Ridge vent", service_id: "svc-vent", formula: null }, own)).toBe("In the package");
    expect(tableDetail({ name: "Dumpster", service_id: null, formula: null, description: "20-yard" }, own)).toBe("20-yard");
  });
});

describe("a new roof estimate's Start line", () => {
  it("says what the homeowner will see from the packages picked", () => {
    expect(offerLine([{ name: "Good" }, { name: "Better" }, { name: "Best" }], "Dana Whitfield", "aerial")).toBe("3 options: Dana sees each one's range, from the cheapest to the priciest");
    expect(offerLine([{ name: "Architectural shingle" }], null, "report")).toBe("Architectural shingle: the homeowner sees one range, then says yes to a visit");
    expect(offerLine([], "Dana", "aerial")).toBe("No package yet: you'll price this roof by hand once it's drawn");
    expect(offerLine([], "Dana", "onsite")).toBe("No package yet: you'll price this roof by hand");
  });
});

describe("what moved the price on the iPad", () => {
  it("adds up the changes since the range", () => {
    expect(plain(changesLine([{ kind: "added", amount: 650 }, { kind: "added", amount: 380 }]))).toBe("up $1,030 with 2 added");
    expect(plain(changesLine([{ kind: "removed", amount: -450 }]))).toBe("down $450 with 1 taken off");
    expect(plain(changesLine([{ kind: "added", amount: 650 }, { kind: "changed", amount: -450 }]))).toBe("up $200 with 2 changes");
    expect(plain(changesLine([{ kind: "changed", amount: 0 }]))).toBe("the same price with 1 change");
  });

  it("says nothing with nothing changed or no range", () => {
    expect(changesLine([])).toBeNull();
    expect(changesLine(null)).toBeNull();
  });
});
