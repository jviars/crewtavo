/**
 * Scanning in Inventory (features/inventory/scan.ts): what a scanned code is and which part has it;
 * and the part and shelf labels (labels.ts), a PDF read back here as a PDF reader would.
 */
import { describe, expect, it } from "vitest";
import { codeKey, partFor, partLink, placeLink, readScan } from "../src/features/inventory/scan";
import { labelsPdf, paperFor, perSheet, type Label } from "../src/features/inventory/labels";

const PLACE = "0d4f6c3e-2b1a-4c5d-9e8f-7a6b5c4d3e2f";
const PART = "8a7b6c5d-4e3f-4a1b-8c9d-0e1f2a3b4c5d";
const parts = [
  { id: PART, name: "Copper pipe ½″", unit: "ft", category: null, barcode: "012345678905", active: true },
  { id: "11111111-2222-4333-8444-555555555555", name: "Ball valve", unit: "ea", category: null, barcode: "BV-100", active: true },
  { id: "66666666-7777-4888-9999-000000000000", name: "Teflon tape", unit: "roll", category: null, barcode: null, active: true },
];

describe("readScan", () => {
  it("reads a shelf label and a part label, from this server or another", () => {
    expect(readScan(placeLink("https://crew.example.com", PLACE))).toEqual({ kind: "place", id: PLACE });
    expect(readScan(partLink("https://old.example.org", PART))).toEqual({ kind: "part", id: PART });
    expect(readScan(`  ${placeLink("http://localhost:5173", PLACE.toUpperCase())}/ `)).toEqual({ kind: "place", id: PLACE });
  });
  it("takes anything else as a code, as it's printed", () => {
    expect(readScan(" 012345678905 ")).toEqual({ kind: "code", code: "012345678905" });
    expect(readScan("https://supplier.example.com/p/12345")).toEqual({ kind: "code", code: "https://supplier.example.com/p/12345" });
    expect(readScan("https://crew.example.com/inventory/locations/not-an-id")).toEqual({ kind: "code", code: "https://crew.example.com/inventory/locations/not-an-id" });
    expect(readScan("https://crew.example.com/jobs?part=" + PART)).toEqual({ kind: "code", code: "https://crew.example.com/jobs?part=" + PART });
    expect(readScan("   ")).toBeNull();
  });
});

describe("partFor", () => {
  it("finds a part by its label or its code", () => {
    expect(partFor(parts, { kind: "part", id: PART })?.name).toBe("Copper pipe ½″");
    expect(partFor(parts, { kind: "code", code: "BV-100" })?.name).toBe("Ball valve");
  });
  it("finds a UPC-A read as the EAN-13 it also is, and back", () => {
    expect(codeKey("012345678905")).toBe(codeKey("0012345678905"));
    expect(partFor(parts, { kind: "code", code: "0012345678905" })?.id).toBe(PART);
  });
  it("finds nothing for a code no part has, a shelf, or a part taken off the price list", () => {
    expect(partFor(parts, { kind: "code", code: "bv-100" })).toBeNull();
    expect(partFor(parts, { kind: "place", id: PLACE })).toBeNull();
    expect(partFor(parts, { kind: "part", id: "99999999-9999-4999-8999-999999999999" })).toBeNull();
  });
});

const text = (bytes: Uint8Array) => String.fromCharCode(...bytes);
const labels = (count: number): Label[] =>
  Array.from({ length: count }, (_, i) => ({ qr: partLink("https://crew.example.com", PART), title: `Part ${i + 1} (spare) — Teflón tape, ½″ \\ 3/4`, lines: ["BV-100", "ea"] }));

/** The PDF as a reader sees it: its pages and the words on each. */
async function read(bytes: Uint8Array) {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await pdfjs.getDocument({ data: bytes.slice(), useSystemFonts: false }).promise;
  const pages: Array<{ width: number; height: number; words: string }> = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    const [, , width, height] = page.view;
    pages.push({ width: width!, height: height!, words: content.items.map((item) => ("str" in item ? item.str : "")).join("\n") });
  }
  return pages;
}

describe("labelsPdf", () => {
  it("fills Letter sheets 30 at a time and A4 sheets 21 at a time", async () => {
    expect(perSheet("letter")).toBe(30);
    expect(perSheet("a4")).toBe(21);
    const letter = await read(labelsPdf(labels(31), "letter"));
    expect(letter).toHaveLength(2);
    expect(letter[0]).toMatchObject({ width: 612, height: 792 });
    const a4 = await read(labelsPdf(labels(21), "a4"));
    expect(a4).toHaveLength(1);
    expect(Math.round(a4[0]!.width)).toBe(595);
  });
  it("writes each label's name and lines, with accents, quotes and slashes as they are", async () => {
    const [page] = await read(labelsPdf([{ qr: placeLink("https://crew.example.com", PLACE), title: "Truck 2 (Ford)", lines: ["Paving crew", "Teflón ½″ \\ 3/4"] }], "letter"));
    expect(page!.words).toContain("Truck 2 (Ford)");
    expect(page!.words).toContain("Paving crew");
    expect(page!.words).toContain('Teflón ½" \\ 3/4');
  });
  it("cuts a long name short to fit, and prints letters Helvetica hasn't as ?", async () => {
    const [page] = await read(labelsPdf([{ qr: "BV-100", title: "Extra long schedule forty PVC pressure pipe with bell end, white, twenty foot length", lines: ["配管"] }], "letter"));
    expect(page!.words).toMatch(/…/);
    expect(page!.words).not.toContain("twenty foot length");
    expect(page!.words).toContain("??");
  });
  it("is a PDF whose cross-reference table points at each object", () => {
    const pdf = text(labelsPdf(labels(3), "letter"));
    expect(pdf.startsWith("%PDF-1.4")).toBe(true);
    const xref = Number(/startxref\n(\d+)/.exec(pdf)![1]);
    expect(pdf.slice(xref, xref + 4)).toBe("xref");
    const offsets = [...pdf.slice(xref).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
    offsets.forEach((at, i) => expect(pdf.slice(at).startsWith(`${i + 1} 0 obj`)).toBe(true));
  });
  it("leaves the labels already used on a sheet blank", async () => {
    expect(await read(labelsPdf(labels(30), "letter", 5))).toHaveLength(2);
    expect(await read(labelsPdf(labels(25), "letter", 5))).toHaveLength(1);
    const pdf = text(labelsPdf(labels(1), "letter", 4));
    // The fifth label: the second column of the second row.
    expect(pdf).toMatch(/BT \/F2 9\.5 Tf 285\.5 /);
  });
  it("makes an empty sheet when there's nothing to print", async () => {
    expect(await read(labelsPdf([], "a4"))).toHaveLength(1);
  });
});

describe("paperFor", () => {
  it("is Letter in North America and A4 elsewhere", () => {
    expect(paperFor("US")).toBe("letter");
    expect(paperFor("ca")).toBe("letter");
    expect(paperFor(null)).toBe("letter");
    expect(paperFor("GB")).toBe("a4");
    expect(paperFor("ES")).toBe("a4");
  });
});
