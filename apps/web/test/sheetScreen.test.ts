/**
 * The Sheet screen's own pieces: a grid range said as people write it ("F4", "F4:G9"), and a made
 * file's card line ("Spreadsheet · 3 sheets · 64 rows · 820 KB"), and when an answer has written the open file over.
 */
import { describe, expect, it } from "vitest";
import { rangeA1 } from "../src/features/assistant/SheetGrid";
import { madeFileMeta, writtenOver } from "../src/features/assistant/madeFile";

describe("a range as people write it", () => {
  it("says one cell as its name, and a block as its corners", () => {
    expect(rangeA1({ startRow: 3, startColumn: 5, endRow: 3, endColumn: 5 } as never)).toBe("F4");
    expect(rangeA1({ startRow: 0, startColumn: 0, endRow: 0, endColumn: 0 } as never)).toBe("A1");
    expect(rangeA1({ startRow: 3, startColumn: 5, endRow: 8, endColumn: 6 } as never)).toBe("F4:G9");
    // past Z the letters double up, as in Excel
    expect(rangeA1({ startRow: 0, startColumn: 26, endRow: 0, endColumn: 26 } as never)).toBe("AA1");
    expect(rangeA1({ startRow: 9, startColumn: 27, endRow: 9, endColumn: 27 } as never)).toBe("AB10");
  });
});

describe("a made file's card line", () => {
  it("says what it is, what's in it, and how big it is", () => {
    const sheet = madeFileMeta({ path: "p", name: "prices.xlsx", type: "", size: 820 * 1024, kind: "spreadsheet", sheets: ["Clients", "Summary", "Price rule"], rows: 64 });
    expect(sheet).toBe("Spreadsheet · 3 sheets · 64 rows · 820 KB");
    expect(madeFileMeta({ path: "p", name: "letter.docx", type: "", size: 30_000, kind: "document" })).toBe("Document · 29 KB");
    expect(madeFileMeta({ path: "p", name: "report.pdf", type: "", size: 2 * 1024 * 1024, kind: "pdf" })).toBe("PDF · 2 MB");
    expect(madeFileMeta({ path: "p", name: "one.xlsx", type: "", size: 2048, kind: "spreadsheet", sheets: ["Clients"], rows: 1 })).toBe("Spreadsheet · 1 sheet · 1 row · 2 KB");
    // A deck's first slide is made from its title, over the ones it was given.
    const deck = { title: "Season review", business: "Green Acres", date: "", color: "#3b7d23", currency: "$", slides: [{ title: "April", text: "Our best month." }] };
    expect(madeFileMeta({ path: "p", name: "review.pptx", type: "", size: 38_000, kind: "slides", deck })).toBe("PowerPoint · 2 slides · 37 KB");
  });
});

describe("when Tavo has written the open file over", () => {
  const path = "c/ai-chat/u/1bd8539b-a8f0-4796-9719-10c6ac9e347b.xlsx";
  const made = { id: "a1", role: "assistant", state: "done", files: [{ path, name: "prices.xlsx", type: "", size: 1 }] };

  it("doesn't count the answer that made it, already in the chat when the screen opened", () => {
    const seen = new Set<string>();
    expect(writtenOver([{ id: "q1", role: "user", state: "done" }, made], path, seen, true)).toBe(false);
    // and it isn't news later either
    expect(writtenOver([made], path, seen)).toBe(false);
  });

  it("counts a later answer that names it, once", () => {
    const seen = new Set<string>(["a1"]);
    const later = { id: "a2", role: "assistant", state: "done", files: [{ path, name: "prices.xlsx", type: "", size: 2 }] };
    expect(writtenOver([made, later], path, seen)).toBe(true);
    expect(writtenOver([made, later], path, seen)).toBe(false);
    const other = { id: "a3", role: "assistant", state: "done", files: [{ path: "c/ai-chat/u/other.xlsx", name: "o.xlsx", type: "", size: 1 }] };
    expect(writtenOver([made, later, other], path, seen)).toBe(false);
  });

  it("waits for an answer still being written, even one there when the screen opened", () => {
    const seen = new Set<string>();
    const working = { ...made, id: "a4", state: "working" };
    expect(writtenOver([working], path, seen, true)).toBe(false);
    expect(writtenOver([{ ...working, state: "done" }], path, seen)).toBe(true);
  });
});
