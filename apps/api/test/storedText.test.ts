/**
 * The words of the business's stored files, for Tavo's file search (services/files/storedText.ts):
 * each kind read from real bytes made here (a PDF, a Word document, a spreadsheet, text and a web
 * page), what a file is told by its first bytes rather than its name, and the background reading,
 * which keeps a file it can't read with the reason so it isn't tried again, tries again later only
 * when Storage didn't answer, and does nothing at all while Tavo's beta switch is off.
 */
import { Document, Packer, Paragraph, TextRun } from "docx";
import ExcelJS from "exceljs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { readOfficeFile } from "../src/services/files/officeRead";
import { pdfWords } from "../src/services/files/pdfReader";
import { claimedKind, htmlWords, indexFileTexts, keptWords, MOST_STORED_CHARS, readStoredText, sniffedKind, wordsOf } from "../src/services/files/storedText";
import { memoryClient, memoryDb, type MemoryDb, type Row } from "./fixtures/memoryDb";
import { pdfBytes } from "./fixtures/pdfBytes";

const current = vi.hoisted(() => ({ world: null as unknown as MemoryDb, admins: 0, opened: [] as string[] }));
vi.mock("../src/lib/supabase", async (original) => ({
  ...(await original<typeof import("../src/lib/supabase")>()),
  adminClient: () => (current.admins++, memoryClient(() => current.world)),
}));
vi.mock("../src/lib/storedFile", () => ({ storedFile: async (_admin: unknown, path: string) => (current.opened.push(path), current.world.files[path] ?? null) }));

const words = (text: string) => new TextEncoder().encode(text) as Uint8Array<ArrayBuffer>;

async function docxBytes(lines: string[]): Promise<Uint8Array<ArrayBuffer>> {
  const doc = new Document({ sections: [{ children: lines.map((line) => new Paragraph({ children: [new TextRun(line)] })) }] });
  return new Uint8Array(await Packer.toBuffer(doc));
}

async function xlsxBytes(rows: unknown[][]): Promise<Uint8Array<ArrayBuffer>> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Prices");
  for (const row of rows) ws.addRow(row);
  return new Uint8Array(await wb.xlsx.writeBuffer());
}

describe("reading a stored file's words", () => {
  it("reads a PDF page after page, its lines kept", async () => {
    const text = await pdfWords(pdfBytes([["Roof warranty", "Covers shingles for 10 years."], ["Labor is covered for 2 years."]]));
    expect(text).toContain("Roof warranty\nCovers shingles for 10 years.");
    expect(text.indexOf("Labor is covered")).toBeGreaterThan(text.indexOf("Covers shingles"));
  });

  it("reads a PDF on the reading thread's way too, as a third kind beside spreadsheets and Word documents", async () => {
    expect(await readOfficeFile("pdf", pdfBytes([["Permit 2026-114"]]))).toContain("Permit 2026-114");
  });

  it("says a PDF with no words in it may be scanned pages, and a broken one can't be opened", async () => {
    await expect(pdfWords(pdfBytes([[]]))).rejects.toThrow(/scanned/);
    await expect(pdfWords(words("%PDF-1.4\nnot really a pdf"))).rejects.toThrow(/PDF/);
  });

  it("reads a Word document, a spreadsheet, text and a web page by their bytes", async () => {
    expect((await wordsOf("doc", await docxBytes(["Scope of work", "Tear off and replace."]))).text).toContain("Tear off and replace.");
    const sheet = (await wordsOf("sheet", await xlsxBytes([["Service", "Price"], ["Aeration", 95]]))).text;
    expect(sheet).toContain("Aeration | 95");
    expect((await wordsOf("text", words("Gate code 4411\r\nDog in the yard"))).text).toBe("Gate code 4411\nDog in the yard");
    const page = (await wordsOf("html", words("<html><head><title>Spec</title><style>p{color:red}</style></head><body><p>Use 30-year &amp; ice shield</p><script>alert(1)</script><ul><li>One</li><li>Two</li></ul></body></html>"))).text;
    expect(page).toBe("Spec\nUse 30-year & ice shield\nOne\nTwo");
  });

  it("keeps a web page's words that aren't tags, and leaves out comments, scripts and styles", () => {
    expect(htmlWords("Price < 100 &lt;b&gt; <!-- hidden --> <b>bold</b> &#169; &#x2014;")).toBe("Price < 100 <b> bold © —");
    expect(htmlWords("<div>Before<script>var a = '</div>';</script>After</div>")).toBe("BeforeAfter");
    expect(htmlWords("<p>unclosed <b")).toBe("unclosed");
  });

  it("caps what's kept, says so, and never keeps a zero byte or half a character", () => {
    const long = keptWords("a".repeat(MOST_STORED_CHARS + 500));
    expect(long.cut).toBe(true);
    expect(long.text.length).toBeLessThanOrEqual(MOST_STORED_CHARS + 20);
    expect(long.text.endsWith("(cut short)")).toBe(true);
    expect(keptWords("one\u0000two\ud800three")).toEqual({ text: "onetwothree", cut: false });
    expect(keptWords("short")).toEqual({ text: "short", cut: false });
  });

  it("goes by a file's first bytes, not its name: a photo named .pdf has no words, a PDF named .txt is read as one", async () => {
    expect(sniffedKind(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), "pdf")).toBe("photo");
    expect(sniffedKind(pdfBytes([["x"]]), "text")).toBe("pdf");
    expect(sniffedKind(await docxBytes(["x"]), "other")).toBe("doc");
    expect(sniffedKind(await xlsxBytes([["x"]]), "doc")).toBe("sheet");
    // Bytes that aren't words aren't read as words, whatever the name.
    expect(sniffedKind(new Uint8Array([1, 0, 2, 0, 3]), "text")).toBe("other");
    expect(claimedKind({ file_name: "Roof.HEIC", content_type: null })).toBe("photo");
    expect(claimedKind({ file_name: "plans.dwg", content_type: "application/octet-stream" })).toBe("other");
    expect(claimedKind({ file_name: "notes", content_type: "text/markdown; charset=utf-8" })).toBe("text");
  });
});

describe("opening a stored file to read it", () => {
  beforeEach(() => {
    current.world = memoryDb();
    current.opened = [];
  });

  it("doesn't download a photo, a file it can't read or one over 25 MB", async () => {
    const admin = memoryClient(current.world) as never;
    expect(await readStoredText(admin, { path: "co1/a.jpg", file_name: "a.jpg", content_type: "image/jpeg", size_bytes: 10 })).toMatchObject({ kind: "photo", text: "", error: null });
    expect(await readStoredText(admin, { path: "co1/a.dwg", file_name: "a.dwg", content_type: null, size_bytes: 10 })).toMatchObject({ kind: "other", error: null });
    expect(await readStoredText(admin, { path: "co1/big.pdf", file_name: "big.pdf", content_type: "application/pdf", size_bytes: 26 * 1024 * 1024 })).toMatchObject({ kind: "pdf", error: expect.stringMatching(/25 MB/), retry: false });
    expect(current.opened).toEqual([]);
  });

  it("tries again later when Storage doesn't answer, but not when the file itself can't be read", async () => {
    const admin = memoryClient(current.world) as never;
    expect(await readStoredText(admin, { path: "co1/gone.pdf", file_name: "gone.pdf", content_type: "application/pdf", size_bytes: 10 })).toMatchObject({ error: expect.any(String), retry: true });
    current.world.files["co1/bad.docx"] = words("PK\u0003\u0004 word/document.xml but not a real zip");
    expect(await readStoredText(admin, { path: "co1/bad.docx", file_name: "bad.docx", content_type: null, size_bytes: 10 })).toMatchObject({ kind: "doc", error: expect.any(String), retry: false });
  });
});

describe("the background reading of stored files", () => {
  const BETA = { CREWTAVO_TAVO_BETA: "1" } as Env;
  const file = (id: string, file_name: string, created_at: string): Row => ({ id, company_id: "co1", path: `co1/plans/${id}/${file_name}`, file_name, content_type: null, size_bytes: 100, created_at, superseded_at: null, archived: false, deleted_at: null });

  /** file_texts_due, acted out: current files with no words kept, kept for an older path, or due a retry, oldest first. */
  function world(files: Row[]): MemoryDb {
    const w = memoryDb({ plan_files: files, file_texts: [] });
    w.rpc.file_texts_due = (args, db) =>
      db.tables.plan_files!
        .filter((f) => !f.superseded_at && !f.archived && !f.deleted_at)
        .filter((f) => {
          const kept = db.tables.file_texts!.find((t) => t.file_id === f.id);
          return !kept || kept.path !== f.path || (kept.retry_after != null && kept.retry_after <= new Date().toISOString());
        })
        .sort((a, b) => a.created_at.localeCompare(b.created_at))
        .slice(0, args.p_limit)
        .map((f) => ({ ...f, tries: db.tables.file_texts!.find((t) => t.file_id === f.id)?.tries ?? null }));
    return w;
  }

  beforeEach(() => {
    current.admins = 0;
    current.opened = [];
  });

  it("does nothing at all while Tavo's beta switch is off: no database, no Storage", async () => {
    current.world = world([file("f1", "notes.txt", "2026-12-01")]);
    current.world.files["co1/plans/f1/notes.txt"] = words("Gate code 4411");
    expect(await indexFileTexts({} as Env)).toEqual({ read: 0, unreadable: 0 });
    expect(current.admins).toBe(0);
    expect(current.world.rpcs).toEqual([]);
    expect(current.opened).toEqual([]);
    expect(current.world.tables.file_texts).toEqual([]);
  });

  it("reads the oldest files first, and one that fails never stops the rest", async () => {
    const files = [file("f1", "warranty.pdf", "2026-12-01"), file("f2", "broken.pdf", "2026-12-02"), file("f3", "missing.txt", "2026-12-03"), file("f4", "porch.jpg", "2026-12-04"), file("f5", "prices.xlsx", "2026-12-05")];
    current.world = world(files);
    current.world.files["co1/plans/f1/warranty.pdf"] = pdfBytes([["Ten year shingle warranty"]]) as Uint8Array<ArrayBuffer>;
    current.world.files["co1/plans/f2/broken.pdf"] = words("%PDF-1.4\nthis is not a PDF");
    current.world.files["co1/plans/f4/porch.jpg"] = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
    current.world.files["co1/plans/f5/prices.xlsx"] = await xlsxBytes([["Aeration", 95]]);
    const result = await indexFileTexts(BETA);
    expect(result).toMatchObject({ read: 3, unreadable: 2 });
    // Only Storage not answering is the server's problem to report; a broken PDF is the file's own.
    expect(result.problems).toEqual([expect.stringContaining("f3")]);
    expect(current.opened).toEqual(["co1/plans/f1/warranty.pdf", "co1/plans/f2/broken.pdf", "co1/plans/f3/missing.txt", "co1/plans/f5/prices.xlsx"]);
    const kept = Object.fromEntries(current.world.tables.file_texts!.map((t) => [t.file_id, t]));
    expect(kept.f1).toMatchObject({ kind: "pdf", text: expect.stringContaining("Ten year shingle warranty"), error: null, retry_after: null });
    expect(kept.f2).toMatchObject({ kind: "pdf", text: "", error: expect.any(String), retry_after: null });
    expect(kept.f3).toMatchObject({ error: expect.any(String), retry_after: expect.any(String), tries: 1 });
    expect(kept.f4).toMatchObject({ kind: "photo", text: "", error: null });
    expect(kept.f5).toMatchObject({ kind: "sheet", text: expect.stringContaining("Aeration | 95") });
  });

  it("doesn't read a file it couldn't read again, run after run", async () => {
    current.world = world([file("f2", "broken.pdf", "2026-12-02")]);
    current.world.files["co1/plans/f2/broken.pdf"] = words("%PDF-1.4\nthis is not a PDF");
    expect(await indexFileTexts(BETA)).toMatchObject({ read: 0, unreadable: 1 });
    current.opened = [];
    expect(await indexFileTexts(BETA)).toEqual({ read: 0, unreadable: 0 });
    expect(await indexFileTexts(BETA)).toEqual({ read: 0, unreadable: 0 });
    expect(current.opened).toEqual([]);
  });

  it("tries a file Storage didn't give again only once its wait is over, and stops after a few tries", async () => {
    current.world = world([file("f3", "missing.txt", "2026-12-03")]);
    let now = Date.parse("2026-12-21T10:00:00Z");
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      for (let tries = 1; tries <= 6; tries++) {
        vi.setSystemTime(now);
        await indexFileTexts(BETA, { clock: () => now });
        now += 24 * 60 * 60_000;
      }
    } finally {
      vi.useRealTimers();
    }
    // Four tries in all, then it's kept as it is and left alone.
    expect(current.opened).toHaveLength(4);
    expect(current.world.tables.file_texts![0]).toMatchObject({ tries: 4, retry_after: null, error: expect.any(String) });
  });
});
