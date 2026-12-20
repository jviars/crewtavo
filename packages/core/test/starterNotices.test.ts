/**
 * The office's notices from the starter automation rules (private.install_default_automations), read
 * in Spanish while the rule still says what it started with, and as written once its words change.
 * Every notify action the database installs is held here, so a new or reworded one fails until
 * es/notices.ts follows.
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { sqlFunction } from "../../../scripts/i18n.mjs";
import { setLanguageChoice } from "../src/i18n";
import { installSpanish } from "../src/i18n/es";
import { translateNotice } from "../src/i18n/patterns";

/** What a rule's {{fields}} are filled with here, as the notify action fills them. */
const SAMPLE: Record<string, string> = { number: "12", "client.name": "Ana Ortiz", title: "Spring cleanup", total: "$1,250.00" };
const fill = (template: string) => template.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, field: string) => SAMPLE[field] ?? field);

/** Each starter notice's English title, with the kind its trigger writes and what it reads as in Spanish. */
const EXPECTED: Record<string, { kind: string; title: string; body: string | null }> = {
  "Quote #{{number}} approved": { kind: "quote", title: "Cotización #12 aprobada", body: "Ana Ortiz aprobó “Spring cleanup” ($1,250.00)." },
  "Changes requested on quote #{{number}}": { kind: "quote", title: "Cambios solicitados en la cotización #12", body: "Ana Ortiz quiere cambios en “Spring cleanup”." },
  "{{client.name}} wants a visit": { kind: "quote", title: "Ana Ortiz quiere una visita", body: "Se aceptó el rango de precios de “Spring cleanup”. Agenda la visita en sitio." },
  // The body is the request's title, as the client typed it.
  "New request from {{client.name}}": { kind: "request", title: "Nueva solicitud de Ana Ortiz", body: "Spring cleanup" },
  "Invoice #{{number}} paid": { kind: "invoice", title: "Factura #12 pagada", body: "Ana Ortiz pagó $1,250.00." },
};

function starterNotices() {
  const sql = sqlFunction("private.install_default_automations");
  return [...sql.matchAll(/'type', 'notify'[\s\S]*?'title', '([^']*)'(?:,\s*'body', '([^']*)')?/g)].map((m) => ({ title: m[1]!, body: m[2] ?? null }));
}

beforeAll(() => installSpanish());
afterEach(() => setLanguageChoice(false));

describe("the starter rules' notices to the office", () => {
  it("are each known here", () => {
    const titles = starterNotices().map((n) => n.title);
    expect(titles.length).toBeGreaterThan(0);
    expect(titles.sort()).toEqual(Object.keys(EXPECTED).sort());
  });

  it("read in Spanish while a rule says what it started with", () => {
    setLanguageChoice(true);
    for (const notice of starterNotices()) {
      const expected = EXPECTED[notice.title]!;
      const written = { kind: expected.kind, title: fill(notice.title), body: notice.body == null ? null : fill(notice.body) };
      expect(translateNotice("es", written), notice.title).toEqual({ kind: expected.kind, title: expected.title, body: expected.body });
    }
  });

  it("stay as written once a rule's words are changed, and in English for English", () => {
    setLanguageChoice(true);
    const changed = { kind: "invoice", title: "Invoice #12 paid!!", body: "Ana Ortiz paid $1,250.00 — thank them." };
    expect(translateNotice("es", changed)).toEqual(changed);
    const english = { kind: "invoice", title: "Invoice #12 paid", body: "Ana Ortiz paid $1,250.00." };
    expect(translateNotice("en", english)).toEqual(english);
  });
});
