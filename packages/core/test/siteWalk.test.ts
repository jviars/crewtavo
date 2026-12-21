import { describe, expect, it } from "vitest";
import { transcribeCost } from "../src/aiSpend";
import { putWords, walkText } from "../src/siteWalk";

describe("a site walk's words", () => {
  it("come out in the order they were said, under the time each part started", () => {
    expect(walkText([{ at: 300, words: "And the  back\nfence." }, { at: 0, words: " Front bed first. " }, { at: 3725, words: "That's it." }])).toBe("[0:00] Front bed first.\n\n[5:00] And the back fence.\n\n[1:02:05] That's it.");
  });

  it("leave out a part where nobody spoke, and are empty when nobody did at all", () => {
    expect(walkText([{ at: 0, words: "" }, { at: 150, words: "Hello." }])).toBe("[2:30] Hello.");
    expect(walkText([{ at: 0, words: "  " }])).toBe("");
    expect(walkText([])).toBe("");
  });
});

describe("spoken words in a message", () => {
  it("go where the cursor is, spaced from the words beside them", () => {
    expect(putWords("", 0, "Call Dana.")).toEqual({ text: "Call Dana.", cursor: 10 });
    expect(putWords("Tell Dana", 9, "we're late")).toEqual({ text: "Tell Dana we're late", cursor: 20 });
    expect(putWords("Tell late", 5, "Dana we're")).toEqual({ text: "Tell Dana we're late", cursor: 16 });
    expect(putWords("Tell.", 4, "Dana")).toEqual({ text: "Tell Dana.", cursor: 9 });
  });

  it("leave the message alone when nothing was heard, and stand a cursor that's out of range", () => {
    expect(putWords("As it was", 3, "  ")).toEqual({ text: "As it was", cursor: 3 });
    expect(putWords("Hi", 99, "there")).toEqual({ text: "Hi there", cursor: 8 });
  });
});

describe("what writing out a recording costs", () => {
  it("goes by its length", () => {
    expect(transcribeCost(150, 600_000)).toBeCloseTo(0.01125);
  });

  it("holds the length told to what a file that size could be", () => {
    // Told it's a second long, or a year: the file says otherwise.
    expect(transcribeCost(1, 3_200_000)).toBeCloseTo((100 / 60) * 0.0045);
    expect(transcribeCost(31_536_000, 60_000)).toBeCloseTo((60 / 60) * 0.0045);
    expect(transcribeCost(Number.NaN, 60_000)).toBeGreaterThan(0);
  });
});
