import { describe, expect, it } from "vitest";
import { chatTitle } from "../src/assistantChat";

describe("what a chat is called", () => {
  it("is named by the ask, not by what's pasted under it", () => {
    expect(chatTitle("make me an excel sheet from this\n1\tAmelia Brooks\tamelia.brooks@example.com\t(540) 555-0100")).toBe("Make me an excel sheet from this");
    expect(chatTitle("\n\n  add these:\n- Rosa\n- Maya")).toBe("Add these");
  });

  it("leaves off /plan, and keeps any other command", () => {
    expect(chatTitle("/plan a spring mailing")).toBe("A spring mailing");
    expect(chatTitle("/research what sealcoating costs near us")).toBe("What sealcoating costs near us");
    expect(chatTitle("/walk Write up the notes.")).toBe("Write up the notes.");
    expect(chatTitle("/design a flyer for spring cleanups")).toBe("A flyer for spring cleanups");
    expect(chatTitle("/plan")).toBe("/plan");
    expect(chatTitle("/planning notes")).toBe("/planning notes");
  });

  it("is named by the first sentence of a longer ask", () => {
    expect(chatTitle("Which invoices are more than 30 days late? Put them in a table with who owes.")).toBe("Which invoices are more than 30 days late?");
    expect(chatTitle("Add a new client, Rosa Delgado, at 12 Mill Lane. Then log a request from her.")).toBe("Add a new client, Rosa Delgado, at 12 Mill Lane");
    expect(chatTitle("Text Mr. Smith. Then call him.")).toBe("Text Mr. Smith. Then call him.");
  });

  it("ends a long line at a whole word", () => {
    const title = chatTitle("which clients had their driveway sealed last spring, and who among them hasn't been called about this year's visit yet?");
    expect(title).toBe("Which clients had their driveway sealed last spring, and who among them hasn't…");
    expect(title.length).toBeLessThanOrEqual(81);
    expect(chatTitle("x".repeat(200))).toBe(`X${"x".repeat(79)}…`);
  });
});
