/**
 * Spanish upkeep beyond coverage: clients are spoken to with usted and the team with tú, glossary
 * terms don't drift, dates/times/punctuation are written as es-US Spanish, and a compact control
 * whose Spanish needs much more room can't slip in without its 375px look.
 */
import { describe, expect, it } from "vitest";
import {
  glossaryProblemsIn,
  lengthProblemsIn,
  styleProblemsIn,
  toneProblemsIn,
  upkeepProblems,
  type CatalogEntry,
} from "../../../scripts/i18n-upkeep.mjs";

const entry = (key: string, spanish: string, file = "field.ts"): CatalogEntry => ({
  key,
  english: key.includes("::") ? key.slice(key.indexOf("::") + 2) : key,
  context: key.includes("::") ? key.slice(0, key.indexOf("::")) : null,
  spanish,
  form: "other",
  file,
  filePath: `packages/core/src/i18n/es/${file}`,
  line: 1,
});

describe("tone", () => {
  it("catches tú in a client line and usted in a team line", () => {
    expect(toneProblemsIn([entry("client::Save", "Guarda tu cambio", "hub.ts")])).toHaveLength(1);
    expect(toneProblemsIn([entry("Save", "Guarde su cambio")])).toHaveLength(1);
  });

  it("accepts usted for a client and tú for the team", () => {
    expect(toneProblemsIn([entry("client::Save", "Guarde su cambio", "hub.ts")])).toEqual([]);
    expect(toneProblemsIn([entry("Save", "Guarda tu cambio")])).toEqual([]);
  });

  it("knows an automation's client template from the office's own editor words", () => {
    const template = entry("Hi {{client.first_name}}, please sign here", "Hola {{client.first_name}}, firme aquí", "automations.ts");
    const editor = entry("Write what they read", "Escribe lo que leen", "automations.ts");
    expect(toneProblemsIn([template, editor])).toEqual([]);
  });
});

describe("style", () => {
  it("catches a spaced percent, bare pm, English months and the wrong article before a time", () => {
    const problems = styleProblemsIn([entry("When", "El 50 % el March a la 2:30 pm")]);
    expect(problems.join("\n")).toContain("percent");
    expect(problems.join("\n")).toContain("a.m. and p.m.");
    expect(problems.join("\n")).toContain("English month");
    expect(problems.join("\n")).toContain("las 2:30");
  });

  it("accepts es-US punctuation, Spanish dates and n.º in client numbers", () => {
    expect(styleProblemsIn([entry("When", "El 50% el 15 de marzo a las 2:30 p.m.")])).toEqual([]);
    expect(styleProblemsIn([entry("Invoice {number}", "Factura n.º {number}", "hub.ts")])).toEqual([]);
  });
});

describe("the glossary", () => {
  it("catches a high-risk term written with another word", () => {
    expect(glossaryProblemsIn([entry("Crew", "Equipo")])).toHaveLength(1);
    expect(glossaryProblemsIn([entry("Estimate", "Cotización")])).toHaveLength(1);
  });

  it("accepts the glossary's word and leaves verb uses of a noun alone", () => {
    expect(glossaryProblemsIn([entry("Crew", "Cuadrilla")])).toEqual([]);
    expect(glossaryProblemsIn([entry("Invoice them", "Facturarlos")])).toEqual([]);
  });
});

describe("compact-control length", () => {
  const entries = [entry("Add", "Agregarlo ahora")];
  const uses = new Map([["Add", ["apps/web/src/Screen.tsx:1 element Button"]]]);
  const lines = new Map([["Add", { value: "Agregarlo ahora" }]]);

  it("flags Spanish much longer than its English until that key has its 375px look", () => {
    expect(lengthProblemsIn(entries, uses, new Set(), lines)).toHaveLength(1);
  });

  it("doesn't flag a key already looked at, or a much longer translation outside a compact control", () => {
    expect(lengthProblemsIn(entries, uses, new Set(["Add"]), lines)).toEqual([]);
    expect(lengthProblemsIn(entries, new Map(), new Set(), lines)).toEqual([]);
  });
});

describe("the Spanish catalog today", () => {
  it("has no tone, glossary, style or unreviewed compact-length problems", () => {
    expect(upkeepProblems()).toEqual([]);
  }, 60_000);
});
