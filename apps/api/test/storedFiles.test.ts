/**
 * Tavo's file search (assistant-tools/storedFiles.ts). The memory database doesn't stand in for
 * row-level security (supabase/tests/file_texts_test.sql does); here the person's client and the
 * server's are separate worlds, so what the person's client returns is what they can see. What
 * matters is that the server's key only ever opens the path of a row the person's own query just
 * returned, never anything the model sends, and that a file is read a slice at a time.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { partsAround, placesOf, READ_SLICE, storedFileTools } from "../src/assistant-tools/storedFiles";
import type { ToolContext } from "../src/assistant-tools/tool";
import { memoryClient, memoryDb, type MemoryDb, type Row } from "./fixtures/memoryDb";
import { pdfBytes } from "./fixtures/pdfBytes";

const current = vi.hoisted(() => ({ server: null as unknown as MemoryDb, opened: [] as string[] }));
vi.mock("../src/lib/supabase", async (original) => ({
  ...(await original<typeof import("../src/lib/supabase")>()),
  adminClient: () => memoryClient(() => current.server),
}));
vi.mock("../src/lib/storedFile", () => ({ storedFile: async (_admin: unknown, path: string) => (current.opened.push(path), current.server.files[path] ?? null) }));

const WARRANTY = "11111111-1111-4111-8111-111111111111";
const BID = "22222222-2222-4222-8222-222222222222";
const OLD_SPEC = "33333333-3333-4333-8333-333333333333";
const SPEC = "44444444-4444-4444-8444-444444444444";
const PHOTO = "55555555-5555-4555-8555-555555555555";
const JOB = "66666666-6666-4666-8666-666666666666";

const planFile = (id: string, fields: Partial<Row>): Row => ({ id, company_id: "co1", title: "File", file_name: "file.txt", content_type: null, size_bytes: 100, path: `co1/plans/${id}/file.txt`, archived: false, superseded_at: null, replaces_id: null, job_id: JOB, quote_id: null, request_id: null, property_id: null, ...fields });

/** Every file, as the server sees them; the person's client sees `visible` of them. */
function worlds(visible: string[]) {
  const files = [
    planFile(WARRANTY, { title: "GAF warranty", file_name: "warranty.txt", path: `co1/plans/${WARRANTY}/warranty.txt` }),
    planFile(BID, { title: "Bid sheet", file_name: "bid.pdf", path: `co1/plans/${BID}/bid.pdf` }),
    planFile(OLD_SPEC, { title: "Spec", superseded_at: "2026-12-01T00:00:00Z" }),
    planFile(SPEC, { title: "Spec", replaces_id: OLD_SPEC }),
    planFile(PHOTO, { title: "Porch", file_name: "porch.jpg", content_type: "image/jpeg", path: `co1/plans/${PHOTO}/porch.jpg` }),
  ];
  current.server = memoryDb({ plan_files: files, file_texts: [], companies: [{ id: "co1", settings: { drive: { enabled: true } } }] });
  const person = memoryDb({ plan_files: files.filter((f) => visible.includes(f.id)), companies: current.server.tables.companies! });
  // file_texts is readable as its file is: the person's view of it follows the server's rows for files they see.
  Object.defineProperty(person.tables, "file_texts", { get: () => current.server.tables.file_texts!.filter((t) => visible.includes(t.file_id)), enumerable: true });
  return person;
}

function ctxFor(person: MemoryDb, role: ToolContext["role"] = "owner"): ToolContext {
  return {
    db: memoryClient(person) as unknown as ToolContext["db"],
    env: { CREWTAVO_TAVO_BETA: "1" } as Env,
    userId: "u1",
    companyId: "co1",
    timezone: "America/Chicago",
    role,
    permissions: [],
    access: null,
    origin: "http://localhost",
    assistants: { enabled: true, read_only: false },
  };
}

const read = (ctx: ToolContext, input: Record<string, unknown>) => storedFileTools.read_stored_file.run(ctx, storedFileTools.read_stored_file.input.parse(input));
const search = (ctx: ToolContext, input: Record<string, unknown>) => storedFileTools.search_files.run(ctx, storedFileTools.search_files.input.parse(input));

beforeEach(() => {
  current.opened = [];
});

describe("reading a stored file", () => {
  it("opens only the path of the row the person's own lookup returned, never one the model sends", async () => {
    const person = worlds([WARRANTY]);
    current.server.files[`co1/plans/${WARRANTY}/warranty.txt`] = new TextEncoder().encode("Shingles are covered for 10 years.") as Uint8Array<ArrayBuffer>;
    current.server.files["co2/plans/theirs/contract.txt"] = new TextEncoder().encode("Another company's contract") as Uint8Array<ArrayBuffer>;
    const got = (await read(ctxFor(person), { id: WARRANTY, path: "co2/plans/theirs/contract.txt", folder_id: "f9", start: 0 })) as Row;
    expect(got.text).toBe("Shingles are covered for 10 years.");
    expect(JSON.stringify(got)).not.toContain("co2");
    expect(current.opened).toEqual([`co1/plans/${WARRANTY}/warranty.txt`]);
    // It never hands the model a stored path either.
    expect(JSON.stringify(got)).not.toContain("plans/");
  });

  it("says a file the person can't see isn't there, the same as one that never was, and opens nothing", async () => {
    const person = worlds([WARRANTY]);
    current.server.files[`co1/plans/${BID}/bid.pdf`] = pdfBytes([["Our cost is $8,200"]]) as Uint8Array<ArrayBuffer>;
    const hidden = await read(ctxFor(person, "field_crew"), { id: BID }).catch((e: Error) => e.message);
    const missing = await read(ctxFor(person, "field_crew"), { id: "77777777-7777-4777-8777-777777777777" }).catch((e: Error) => e.message);
    expect(hidden).toBe("That file isn't there, or you can't see it.");
    expect(missing).toBe(hidden);
    expect(current.opened).toEqual([]);
    expect(current.server.tables.file_texts).toEqual([]);
  });

  it("reads a long file a slice at a time, says how long it is, and keeps its words so the next slice isn't downloaded again", async () => {
    const person = worlds([WARRANTY]);
    const text = Array.from({ length: 7000 }, (_, i) => `Line ${String(i).padStart(4, "0")}`).join("\n");
    current.server.files[`co1/plans/${WARRANTY}/warranty.txt`] = new TextEncoder().encode(text) as Uint8Array<ArrayBuffer>;
    const ctx = ctxFor(person);
    const first = (await read(ctx, { id: WARRANTY })) as Row;
    expect(first).toMatchObject({ start: 0, end: READ_SLICE, total_chars: text.length });
    expect(first.text).toBe(text.slice(0, READ_SLICE));
    expect(first.more).toContain(`start ${READ_SLICE}`);
    const second = (await read(ctx, { id: WARRANTY, start: first.end })) as Row;
    expect(second.text).toBe(text.slice(READ_SLICE, READ_SLICE * 2));
    const last = (await read(ctx, { id: WARRANTY, start: READ_SLICE * 2 })) as Row;
    expect(last.end).toBe(text.length);
    expect(last.more).toBeUndefined();
    expect(first.text + second.text + last.text).toBe(text);
    expect(((await read(ctx, { id: WARRANTY, start: text.length + 5 })) as Row).note).toMatch(/past the end/);
    // Downloaded once; every later slice came from the words kept.
    expect(current.opened).toHaveLength(1);
    expect(current.server.tables.file_texts).toEqual([expect.objectContaining({ file_id: WARRANTY, company_id: "co1", kind: "text", path: `co1/plans/${WARRANTY}/warranty.txt` })]);
  });

  it("with words to find, reads only the parts around them in place of the whole file", async () => {
    const person = worlds([WARRANTY]);
    const filler = (n: number) => Array.from({ length: n }, (_, i) => `Clause ${String(i).padStart(4, "0")} of the general terms.`).join("\n");
    const text = `${filler(900)}\nThe workmanship WARRANTY\n   period is ten years from completion.\n${filler(900)}\nA second warranty period note.\n${filler(50)}`;
    current.server.files[`co1/plans/${WARRANTY}/warranty.txt`] = new TextEncoder().encode(text) as Uint8Array<ArrayBuffer>;
    const ctx = ctxFor(person);
    // The words as the person would say them: any spacing, either case, a line break between them.
    const found = (await read(ctx, { id: WARRANTY, find: "warranty period" })) as Row;
    expect(found.total_chars).toBe(text.length);
    expect(found.found).toBe(2);
    expect(found.text).toBeUndefined();
    const parts = found.parts as Array<{ start: number; end: number; text: string }>;
    expect(parts).toHaveLength(2);
    expect(parts[0]!.text).toContain("period is ten years from completion.");
    expect(parts[1]!.text).toContain("A second warranty period note.");
    for (const part of parts) expect(part.text).toBe(text.slice(part.start, part.end));
    // A few thousand characters, where reading to the first clause alone took a whole 30,000-character slice.
    const sent = parts.reduce((n, part) => n + part.text.length, 0);
    expect(sent).toBeLessThan(7_000);
    expect(text.indexOf("WARRANTY")).toBeGreaterThan(READ_SLICE);
    // Words that aren't there say so in a sentence, with no text at all.
    const none = (await read(ctx, { id: WARRANTY, find: "arbitration" })) as Row;
    expect(none.note).toMatch(/"arbitration" isn't in its words/);
    expect(none.parts).toBeUndefined();
    // Still downloaded once, and still the person's own lookup that named the path.
    expect(current.opened).toEqual([`co1/plans/${WARRANTY}/warranty.txt`]);
  });

  it("with words to find, reads on from where the last places ended", async () => {
    const person = worlds([WARRANTY]);
    const text = Array.from({ length: 8 }, (_, i) => `${"x".repeat(5000)} deposit ${i} `).join("");
    current.server.files[`co1/plans/${WARRANTY}/warranty.txt`] = new TextEncoder().encode(text) as Uint8Array<ArrayBuffer>;
    const ctx = ctxFor(person);
    const first = (await read(ctx, { id: WARRANTY, find: "deposit" })) as Row;
    expect(first.found).toBe(8);
    expect((first.parts as unknown[]).length).toBe(3);
    const next = Number(/start (\d+)/.exec(String(first.more))![1]);
    expect(text.slice(next, next + 9)).toBe("deposit 3");
    const second = (await read(ctx, { id: WARRANTY, find: "deposit", start: next })) as Row;
    expect((second.parts as Array<{ text: string }>)[0]!.text).toContain("deposit 3");
    expect(second.found).toBe(5);
    const past = (await read(ctx, { id: WARRANTY, find: "deposit", start: text.lastIndexOf("deposit") + 1 })) as Row;
    expect(past.note).toMatch(/isn't in it from \d+ on/);
  });

  it("with words that come up every few lines, still reads a few thousand characters and says where to read on", async () => {
    const person = worlds([WARRANTY]);
    // "warranty" in a warranty: on every line, 2,000 lines of it.
    const text = Array.from({ length: 2000 }, (_, i) => `${i}. This warranty covers the item on line ${i} for the term stated.`).join("\n");
    expect(text.length).toBeGreaterThan(100_000);
    current.server.files[`co1/plans/${WARRANTY}/warranty.txt`] = new TextEncoder().encode(text) as Uint8Array<ArrayBuffer>;
    const ctx = ctxFor(person);
    const seen: string[] = [];
    let start = 0;
    let kept = 0;
    for (let reads = 0; reads < 4; reads++) {
      const found = (await read(ctx, { id: WARRANTY, find: "warranty", start })) as Row;
      const parts = found.parts as Array<{ start: number; end: number; text: string }>;
      const sent = parts.reduce((n, part) => n + part.text.length, 0);
      // One read never runs on to the whole file, however many places there are.
      expect(sent).toBeLessThan(10_000);
      expect(JSON.stringify(found).length).toBeLessThan(12_000);
      expect(found.found).toBe("200 or more");
      seen.push(...parts.map((part) => part.text));
      kept = Number(found.total_chars);
      // And it says where the next places begin: past everything just read.
      const next = Number(/start (\d+)/.exec(String(found.more))![1]);
      expect(next).toBeGreaterThan(parts.at(-1)!.end - 400);
      expect(text.slice(next, next + 8)).toBe("warranty");
      start = next;
    }
    // Reading on moved through the file: four reads, four different stretches.
    expect(new Set(seen).size).toBe(seen.length);
    // Past the two-hundredth place, words are still found from where the read starts.
    // (Crewtavo keeps the first 100,000 characters of a file's words, and says so.)
    expect(kept).toBeGreaterThan(90_000);
    expect(text.slice(0, kept - 3000).split("warranty").length - 1).toBeGreaterThan(200);
    const late = (await read(ctx, { id: WARRANTY, find: "warranty", start: kept - 3000 })) as Row;
    expect((late.parts as Array<{ start: number }>)[0]!.start).toBeGreaterThanOrEqual(kept - 3000 - 800);
    expect(late.more).toBeUndefined();
  });

  it("reads a PDF on the spot when the background reading hasn't got to it yet", async () => {
    const person = worlds([BID]);
    current.server.files[`co1/plans/${BID}/bid.pdf`] = pdfBytes([["Tear-off and haul away: $1,450"]]) as Uint8Array<ArrayBuffer>;
    expect(((await read(ctxFor(person), { id: BID })) as Row).text).toContain("Tear-off and haul away: $1,450");
  });

  it("answers a photo with a plain sentence, not an error, and doesn't download it", async () => {
    const person = worlds([PHOTO]);
    const got = (await read(ctxFor(person), { id: PHOTO })) as Row;
    expect(got.note).toMatch(/Porch is a photo/);
    expect(got.text).toBeUndefined();
    expect(current.opened).toEqual([]);
  });

  it("points an older version to the current one instead of reading it", async () => {
    const person = worlds([OLD_SPEC, SPEC]);
    const got = (await read(ctxFor(person), { id: OLD_SPEC })) as Row;
    expect(got.note).toContain(SPEC);
    expect(current.opened).toEqual([]);
  });
});

describe("searching stored files", () => {
  const hit = (fields: Partial<Row>): Row => ({ id: WARRANTY, title: "GAF warranty", file_name: "GAF_warranty.pdf", content_type: "application/pdf", size_bytes: 245_000, updated_at: "2026-12-02T15:00:00Z", folder_id: null, folder_name: null, property_id: null, property_label: null, client_id: "cl1", client_name: "Dana Ruiz", request_id: null, request_title: null, quote_id: null, quote_number: null, quote_title: null, job_id: JOB, job_number: 1042, job_title: "Ruiz reroof", read: true, snippet: "Shingles are covered for 10 years", rank: 1, ...fields });

  it("asks the database as the person, for their company, with the record they named", async () => {
    const person = worlds([]);
    person.rpc.search_files = () => [hit({})];
    const got = (await search(ctxFor(person), { query: "shingle warranty", record: { kind: "job", id: JOB } })) as Row;
    expect(person.rpcs).toEqual([{ fn: "search_files", args: { p_company: "co1", p_query: "shingle warranty", p_limit: 8, p_any: false, p_job: JOB } }]);
    expect(current.server.rpcs).toEqual([]);
    expect(got.files).toEqual([
      { id: WARRANTY, title: "GAF warranty", file_name: "GAF_warranty.pdf", type: "PDF", size: "239 KB", updated: "2026-12-02", where: "Job #1042 · Ruiz reroof (Dana Ruiz)", link: `/drive?file=${WARRANTY}`, snippet: "Shingles are covered for 10 years" },
    ]);
  });

  it("looks for any of the words when no file has them all, and says so", async () => {
    const person = worlds([]);
    person.rpc.search_files = (args) => (args.p_any ? [hit({ read: false, snippet: null })] : []);
    const got = (await search(ctxFor(person), { query: "ice shield underlayment" })) as Row;
    expect(person.rpcs.map((r) => r.args.p_any)).toEqual([false, true]);
    expect(got.matched).toBe("any of the words");
    expect(got.files[0]).toMatchObject({ words_read_yet: false });
    expect(got.note).toMatch(/haven't been read yet/);
  });

  it("links field crew to the job a file is on, since Drive isn't theirs", async () => {
    const person = worlds([]);
    person.rpc.search_files = () => [hit({})];
    const got = (await search(ctxFor(person, "field_crew"), { query: "warranty" })) as Row;
    expect(got.files[0].link).toBe(`/jobs/${JOB}`);
  });

  it("needs words or a record to look in", async () => {
    await expect(search(ctxFor(worlds([])), {})).rejects.toThrow(/what to look for/);
  });
});

describe("finding words in a file's text", () => {
  it("finds the words together whatever the spacing or case, and treats what was typed as words, never a pattern", () => {
    const text = "Net 30.\nPayment terms:  NET\n30 days (see 4.2).  Price is $1,200.00 [firm].";
    expect(placesOf(text, "net 30")).toEqual([0, text.indexOf("NET\n30")]);
    expect(placesOf(text, "$1,200.00 [firm]")).toEqual([text.indexOf("$1,200.00")]);
    expect(placesOf(text, "(see 4.2)")).toEqual([text.indexOf("(see 4.2)")]);
    expect(placesOf(text, ".*")).toEqual([]);
    expect(placesOf(text, "   ")).toEqual([]);
    // From a place on: the first is behind it, the second still found.
    expect(placesOf(text, "net 30", 1)).toEqual([text.indexOf("NET\n30")]);
    // Looked for up to a point, from wherever the read starts.
    const many = "ab ".repeat(1000);
    expect(placesOf(many, "ab")).toHaveLength(200);
    expect(placesOf(many, "ab", 2700)[0]).toBe(2700);
  });

  it("falls back to the longest word that's there when the words aren't side by side", () => {
    const text = "Warranty\nYears covered | 10\nLabor | included";
    expect(placesOf(text, "labor warranty years")).toEqual([0]);
    expect(placesOf(text, "roof gutters")).toEqual([]);
  });

  // Half of a character made of two, left on its own.
  const halved = (text: string) => /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(text);

  it("runs overlapping places together, and never cuts a character made of two in half", () => {
    const text = `${"a".repeat(3000)}🙂first ${"b".repeat(500)} second ${"c".repeat(6000)} third`;
    const { parts, next } = partsAround(text, [text.indexOf("first"), text.indexOf("second"), text.indexOf("third")]);
    expect(next).toBeNull();
    // The first two are within reach of each other: one part holds both.
    expect(parts).toHaveLength(2);
    expect(parts.reduce((n, part) => n + part.text.length, 0)).toBeLessThan(10_000);
    expect(parts[0]!.text).toContain("first");
    expect(parts[0]!.text).toContain("second");
    expect(parts[1]!.text).toContain("third");
    for (const part of parts) {
      expect(part.text).toBe(text.slice(part.start, part.end));
      expect(halved(part.text)).toBe(false);
    }
    // Cut right at the two halves of a character: the part starts after it, not in it.
    const split = partsAround(text, [text.indexOf("🙂") + 1 + 800]);
    expect(split.parts[0]!.start).toBe(text.indexOf("🙂") + 2);
    expect(halved(split.parts[0]!.text)).toBe(false);
    expect(halved("🙂".slice(1))).toBe(true);
  });
});
