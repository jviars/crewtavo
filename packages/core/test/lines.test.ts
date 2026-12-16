/**
 * The lines the database writes on a client's quote or invoice (es/lines.ts): each still what its
 * functions write today, and each put into Spanish whole, while English and the business's own
 * words stay exactly as they are.
 */
import { afterEach, describe, expect, it } from "vitest";
import { sqlFunction } from "../../../scripts/i18n.mjs";
import { setLanguageChoice, translator } from "../src/i18n";
import { installSpanish } from "../src/i18n/es";
import { LINE_GROUPS } from "../src/i18n/es/lines";
import { translateLine, translateLines } from "../src/i18n/patterns";

/** Lines the database puts together from parts, where no one literal holds the words: the parts to find. */
const ASSEMBLED: Record<string, string[]> = {
  "Taxed part of {pct}% of the {amount} contract": ["'Taxed part'", "' of '", "'% of the '", "' contract'"],
  "Untaxed part of {pct}% of the {amount} contract": ["'Untaxed part'", "' of '", "'% of the '", "' contract'"],
  "Part of the {amount} total, tax included": ["'Part of the '", "' total'", "', tax included'"],
  "Extra work, visit on {date}\n{note}": ["concat_ws(E'\\n', 'Extra work, visit on '"],
  "Visit on {date}: {note}": ["'Visit on '", "': ' || r.price_note"],
  "Visit on {date}: {depth} of snow": ["'Visit on '", "': ' || r.price_note", "' in of snow'"],
  "Visit on {date}: Included in the storm's price": ["'Visit on '", "': ' || r.price_note", "'Included in the storm's price'"],
  "{title} ({month})": ["' (' || to_char(v_month, 'FMMonth YYYY') || ')'"],
  "The invoice was due {long}": ["'The invoice was due '", "'FMMonth FMDD, YYYY'"],
  "Membership, {number} months": ["format('Membership, %s months'"],
  "Invoice #{number} · {reason}": ["'Invoice #'", "' · '"],
  "{title} · Nobody has it yet": ["'Nobody has it yet'", "' · '"],
  "{client} said yes to the range · {person}": ["' said yes to the range'", "' · '"],
  "{client} · exact price out {days} days · {person}": ["'exact price out '", "' days'", "' · '"],
  "{client} · exact price out {days} days": ["'exact price out '", "' days'", "' · '"],
  "exact price out {days} days": ["'exact price out '", "' days'"],
};

/** What isn't in a function's text: the parts above, else each run of words between {captures}. */
function missingFrom(english: string, sql: string): string[] {
  if (ASSEMBLED[english]) return ASSEMBLED[english]!.filter((part) => !sql.includes(part));
  return english
    .split(/\{\w+\}/)
    .map((piece) => piece.replace(/^[\s(:,]+|[\s):,]+$/g, ""))
    .filter((piece) => (piece.match(/[A-Za-z]/g) ?? []).length >= 2 && !sql.includes(piece));
}

/** A value for a capture as the database writes it; a title with " on " and ": " in it, to stay whole. */
function sample(name: string): string {
  if (name === "date") return "Dec 14, 2026";
  if (name === "month") return "December 2026";
  if (name === "long") return "December 14, 2026";
  if (name === "number") return "12";
  if (name === "days") return "3";
  if (name === "pct") return "40.0";
  if (name === "amount") return "$12,400.00";
  if (name === "code") return "SPRING25";
  if (name === "payment") return "On approval";
  if (name === "note") return "Gate on the left: ring twice";
  if (/^depth/.test(name)) return "4.0 in";
  if (/^clock/.test(name)) return "7:00 AM";
  return "Work on deck: phase 2";
}
const written = (english: string) => english.replace(/\{(\w+)\}/g, (_, name: string) => sample(name));
const ENGLISH = /\b(?:Dec|December|Deposit|Visit|visit|Less|invoice|Progress|Retainage|Taxed|Untaxed|Part of|Extra work|Late fee|Membership|Promo code|Discount|minimum|contract)\b/;

afterEach(() => setLanguageChoice(false));

describe("lines the database writes on a client's quote or invoice", () => {
  installSpanish();

  it("knows every line as the database writes it today: a change of wording in a migration fails here", () => {
    const stale: string[] = [];
    for (const group of LINE_GROUPS) {
      const sql = group.from.map((name) => sqlFunction(name)).join("\n");
      for (const [english] of group.lines) {
        const missing = missingFrom(english, sql);
        if (missing.length) stale.push(`"${english}" isn't what ${group.from.join(", ")} write any more (not found: ${missing.join(" | ")})`);
      }
    }
    expect(stale).toEqual([]);
  });

  it("puts every one into Spanish whole, with its dates, and the title, amounts and names left as they are", () => {
    setLanguageChoice(true);
    for (const group of LINE_GROUPS) {
      for (const [english] of group.lines) {
        const line = written(english);
        const out = translateLine("es", line);
        expect(out, line).not.toBe(line);
        const kept = (english.match(/\{(\w+)\}/g) ?? []).map((c) => c.slice(1, -1)).filter((n) => !["date", "month", "long"].includes(n) && !/^depth/.test(n) && !/^clock/.test(n));
        for (const name of kept) expect(out, line).toContain(sample(name));
        expect(out.replaceAll(sample("title"), "").replaceAll(sample("note"), "").replaceAll(sample("payment"), ""), line).not.toMatch(ENGLISH);
      }
    }
    expect(translateLine("es", "Visit on Dec 14, 2026")).toBe("Visita del 14 dic 2026");
    expect(translateLine("es", "Weekly mowing (December 2026)")).toBe("Weekly mowing (diciembre de 2026)");
    expect(translateLine("es", "The invoice was due December 4, 2026")).toBe("La factura vencía el 4 de diciembre de 2026");
    expect(translateLine("es", "Less deposit (invoice #12)")).toBe("Menos el anticipo (factura n.º 12)");
    expect(translateLine("es", "Less On approval (invoice #14)")).toBe("Menos On approval (factura n.º 14)");
    expect(translateLine("es", "Extra work, visit on Dec 14, 2026\nTwo beds: by the porch")).toBe("Trabajo adicional, visita del 14 dic 2026\nTwo beds: by the porch");
    expect(translateLine("es", "Visit on Dec 14, 2026: 4.0 in of snow")).toBe("Visita del 14 dic 2026: 4.0 pulg de nieve");
    expect(translateLine("es", "Visit on Dec 14, 2026: Included in the storm's price")).toBe("Visita del 14 dic 2026: incluida en el precio de la tormenta");
    expect(translateLine("es", "Smith lot (push 2 of 3)")).toBe("Smith lot (pasada 2 de 3)");
    expect(translateLine("es", "Salt: Smith lot (push 1 of 2)")).toBe("Pasada de sal: Smith lot (pasada 1 de 2)");
    expect(translateLine("es", "Clear by 7:00 AM")).toBe("Despejar antes de las 7:00 a.m.");
    expect(translateLine("es", "Clear by 19:00")).toBe("Despejar antes de las 7:00 p.m.");
    expect(translateLine("es", "Clear by 01:00")).toBe("Despejar antes de la 1:00 a.m.");
    expect(translateLine("es", "First priority")).toBe("Primera prioridad");
    expect(translateLines("es", "Clear by 7:00 AM\nFirst priority\nClose the gate")).toBe("Despejar antes de las 7:00 a.m.\nPrimera prioridad\nClose the gate");
    expect(translateLine("es", "Tear-off and disposal (2 layers)")).toBe("Tear-off and disposal (2 capas)");
    expect(translateLine("es", "Asked to change the visit on 2026-12-10: Salt: Smith lot (push 1 of 2)")).toBe("Se pidió cambiar la visita del 10 de dic de 2026: Pasada de sal: Smith lot (pasada 1 de 2)");
    expect(translateLine("es", "Asked to change the visit on an unscheduled day: Lawn mowing")).toBe("Se pidió cambiar la visita de un día sin programar: Lawn mowing");
  });

  it("reads the paving calculator's generated scope, translating its fixed parts and standard names only", () => {
    setLanguageChoice(true);
    expect(translateLine("es", "Mill and overlay")).toBe("Fresado y sobrecapa");
    expect(translateLine("es", '12,000 sq ft (1,333 sq yd). Top coat asphalt, 2" deep: 147 tons. Crusher run base stone (21A): 13 tons. Liquid asphalt emulsion (CRS-2): 134 gal. Milling (2"). Saw cutting: 120 ft.')).toBe(
      '12,000 pies² (1,333 yardas²). Asfalto de capa de rodadura, 2 pulg de espesor: 147 toneladas. Base de piedra triturada (21A): 13 toneladas. Emulsión asfáltica líquida (CRS-2): 134 galones. Fresado (2"). Corte con sierra: 120 pies.',
    );
    // A custom name stays as typed, while the generated units and depth around it still read in Spanish.
    expect(translateLine("es", '900 sq ft (100 sq yd). Surface mix, 1" deep: 1 ton. Binder stone: 2 tons.')).toBe('900 pies² (100 yardas²). Surface mix, 1 pulg de espesor: 1 tonelada. Binder stone: 2 toneladas.');
    expect(translateLine("es", "12,000 sq ft (1,333 sq yd).")).toBe("12,000 pies² (1,333 yardas²).");
    // Not the calculator's scope: nothing is half translated.
    expect(translateLine("es", "12,000 sq ft of warehouse floor.")).toBe("12,000 sq ft of warehouse floor.");
  });

  it("leaves what the business typed, and anything near a shape but not one, exactly as it is", () => {
    setLanguageChoice(true);
    for (const typed of ["Weekly mowing", "Deposit", "Visit on Tuesday", "Late fees", "Discount for seniors", "Mowing (March)", "Less 10%", "", null, undefined]) {
      expect(translateLine("es", typed)).toBe(typed);
    }
  });

  it("changes nothing in English, or while nobody may choose a language", () => {
    const line = "Deposit for Work on deck: phase 2";
    expect(translateLine("en", "Tear-off and disposal (2 layers)")).toBe("Tear-off and disposal (2 layers)");
    setLanguageChoice(true);
    expect(translateLine("en", line)).toBe(line);
    expect(translateLine(translator("en").locale, line)).toBe(line);
    setLanguageChoice(false);
    // A Spanish reader's translator says English while the choice is off, and so the line stays English;
    // and even "es" said outright changes nothing.
    expect(translateLine(translator("es").locale, line)).toBe(line);
    expect(translateLine("es", line)).toBe(line);
  });
});
