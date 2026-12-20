import { describe, expect, it } from "vitest";
import { eventStillStarting, NOT_ANSWERING, notAnswering, STILL_STARTING, stillStarting } from "../src/stillStarting";

describe("a server that is still starting", () => {
  it("is told from its words, wherever a caller kept them", () => {
    expect(stillStarting(new Error(STILL_STARTING))).toBe(true);
    expect(stillStarting({ message: STILL_STARTING })).toBe(true);
    expect(stillStarting(STILL_STARTING)).toBe(true);
    expect(stillStarting(new Error(`Database error: ${STILL_STARTING}`))).toBe(true);
  });

  it("isn't taken for anything else, including a setup page's own words about it", () => {
    for (const other of [new Error("Couldn't list the openings"), new Error("Crewtavo is still starting. Try again in a moment."), { code: "23505", message: "duplicate key" }, "", null, undefined, 3]) {
      expect(stillStarting(other)).toBe(false);
    }
  });

  it("is found in an error report, as the SDK hands it over", () => {
    expect(eventStillStarting({ exception: { values: [{ type: "Error", value: STILL_STARTING }] } })).toBe(true);
    expect(eventStillStarting({ message: STILL_STARTING })).toBe(true);
    expect(eventStillStarting({ exception: { values: [{ type: "Error", value: "Couldn't list the openings" }] } })).toBe(false);
    expect(eventStillStarting({ exception: { values: [{ type: "Error" }] } })).toBe(false);
    expect(eventStillStarting({})).toBe(false);
    expect(eventStillStarting(null)).toBe(false);
  });
});

describe("a service that isn't answering once the server is up", () => {
  it("is told from its words, wherever a caller kept them, and isn't taken for still starting", () => {
    expect(notAnswering(new Error(NOT_ANSWERING))).toBe(true);
    expect(notAnswering({ message: NOT_ANSWERING })).toBe(true);
    expect(notAnswering(new Error(`claim_autopay_charges failed: ${NOT_ANSWERING}`))).toBe(true);
    expect(stillStarting(new Error(NOT_ANSWERING))).toBe(false);
    for (const other of [new Error(STILL_STARTING), new Error("Couldn't list the openings"), "", null, undefined]) expect(notAnswering(other)).toBe(false);
  });
});
