/**
 * The database's own error messages (`raise exception '…' using errcode = '22023' | 'P0002'`) have
 * their Spanish. Those are the two codes the API passes through to a person (apps/api/src/lib/http.ts
 * dbError); every other code is replaced by a generic message there. The messages are read from each
 * function's newest definition in supabase/migrations, so a new or reworded one fails here until
 * es/database.ts says it.
 */
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ROOT } from "../../../scripts/i18n.mjs";
import { setLanguageChoice } from "../src/i18n";
import { installSpanish } from "../src/i18n/es";
import database, { DATABASE_ERRORS } from "../src/i18n/es/database";
import { compilePattern, translateError } from "../src/i18n/patterns";

interface Raised {
  fn: string;
  code: string;
  /** The message as the database writes it: '' read as one quote, % left in. */
  text: string;
}

/** Every function's newest definition (the last migration, and the last place in it, that creates it). */
function newestFunctions(): Map<string, string> {
  const dir = path.join(ROOT, "supabase/migrations");
  const latest = new Map<string, string>();
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    const sql = fs.readFileSync(path.join(dir, file), "utf8");
    for (const m of sql.matchAll(/create (?:or replace )?function\s+([\w."]+)\s*\(/gi)) {
      const open = sql.slice(m.index).search(/\$[a-z_]*\$/i);
      if (open < 0) continue;
      const start = m.index + open;
      const tag = /^\$[a-z_]*\$/i.exec(sql.slice(start))![0];
      const end = sql.indexOf(tag, start + tag.length);
      latest.set(m[1]!.toLowerCase().replace(/"/g, ""), sql.slice(start + tag.length, end));
    }
  }
  return latest;
}

/** The messages of every `raise exception` with 22023 or P0002; `unread` holds the ones whose text isn't one plain literal. */
function raised(): { messages: Raised[]; unread: { fn: string; statement: string }[] } {
  const messages: Raised[] = [];
  const unread: { fn: string; statement: string }[] = [];
  for (const [fn, body] of newestFunctions()) {
    for (const m of body.matchAll(/raise exception\b([^;]*);/gi)) {
      const statement = m[1]!;
      const code = /errcode\s*=\s*'(\w+)'/i.exec(statement)?.[1];
      if (code !== "22023" && code !== "P0002") continue;
      const literal = /^\s*'((?:[^']|'')*)'\s*(?:,|using\b)/is.exec(statement);
      if (literal) messages.push({ fn, code, text: literal[1]!.replace(/''/g, "'") });
      else unread.push({ fn, statement: statement.trim() });
    }
  }
  return { messages, unread };
}

/**
 * The functions a client's page reaches: what the API's public and Client Hub routes call (routes/public.ts and the
 * booking, form and upload helpers it uses), the hub_ and public_ functions, the card a client saves for autopay
 * and the agreement they make, and whatever those call in turn.
 */
function clientFunctions(): Set<string> {
  const api = path.join(ROOT, "apps/api/src");
  const entry = new Set<string>(["public.autopay_save_payment_method", "public.autopay_record_authorization"]);
  for (const file of ["routes/public.ts", "lib/publicUploads.ts", "services/formBookings.ts", "services/onlineBooking.ts", "routes/websiteForms.ts"]) {
    for (const m of fs.readFileSync(path.join(api, file), "utf8").matchAll(/rpc\(\s*"([a-z_0-9]+)"/g)) entry.add(`public.${m[1]}`);
  }
  const functions = newestFunctions();
  for (const name of functions.keys()) if (/^public\.(hub_|public_)/.test(name)) entry.add(name);
  const reached = new Set<string>();
  const queue = [...entry];
  while (queue.length) {
    const name = queue.pop()!;
    if (reached.has(name)) continue;
    reached.add(name);
    for (const m of (functions.get(name) ?? "").matchAll(/\b((?:public|private)\.[a-z_0-9]+)\s*\(/g)) queue.push(m[1]!);
  }
  return reached;
}

/** What a `%` is filled with when nothing below says otherwise: a value as the database would pass (a count, a name, an amount). */
const SAMPLE = "12";

/** Messages whose `%` is only right with some values (the database writes a fragment, or nothing, there). */
const SAMPLES: Record<string, string[]> = {
  "Something changed since the preview%. Preview again, then apply": ["", " (job #12)"],
  "This job is invoiced %, so its payment schedule no longer applies": ["after each visit", "as repeating work"],
  "This job's payment schedule still has payments to come: %. Billing it % would bill them twice, so drop them from the job first": ["3|after each visit", "3|as repeating work"],
  "% was also marked paid for % to % after this, and that mark left out the days the two share as already paid. Take back that one first.": ["Ana Ortiz|Oct 15|Oct 20"],
  "This campaign's cards were made less than 7 days ago, and Lob may still need its picture. It can be deleted from %.": ["December 19"],
  "This trip was paid back with % to %. Take back that paid mark first to change it.": ["Oct 15|Oct 20"],
  "% #% is already used, so the next number has to be % or higher. Two %s can't share a number.": ["Request|41|42|request", "Quote|41|42|quote", "Job|41|42|job", "Invoice|41|42|invoice"],
};

/** Every way the database writes a message: its `%`s filled in, in order. */
function written(text: string): string[] {
  const options = SAMPLES[text];
  const fill = (values: string[]) => {
    let i = 0;
    return text.replace(/%%/g, "\u0000").replace(/%/g, () => values[i++] ?? SAMPLE).replace(/\u0000/g, "%");
  };
  if (!options) return [fill([])];
  return options.map((o) => fill(o.split("|")));
}

/**
 * Messages that stay in English on purpose. Each one is a message that is not a sentence of its own.
 */
const STAYS_ENGLISH: Record<string, string> = {
  "%": "Not a message: the function passes along another's message as it is (a `raise exception '%'`), which is translated where it was written.",
};

beforeEach(() => {
  setLanguageChoice(true);
  installSpanish();
});
afterEach(() => setLanguageChoice(false));

describe("the database's error messages", () => {
  it("reads the database's own messages", () => {
    const { messages, unread } = raised();
    expect(messages.length).toBeGreaterThan(400);
    // Every message is one plain sentence: none is built from parts a pattern can't read.
    expect(unread).toEqual([]);
  });

  it("has Spanish for every message a person can be shown", () => {
    const { messages } = raised();
    const missing: string[] = [];
    for (const text of new Set(messages.map((m) => m.text))) {
      if (STAYS_ENGLISH[text]) continue;
      for (const sentence of written(text)) if (translateError("es", sentence) === sentence) missing.push(sentence);
    }
    expect(missing).toEqual([]);
  });

  it("keeps its allow-list to messages the database still writes", () => {
    const written = new Set(raised().messages.map((m) => m.text));
    expect(Object.keys(STAYS_ENGLISH).filter((text) => !written.has(text))).toEqual([]);
  });

  it("stays English while Spanish is off (the lines, which the choice gates)", () => {
    setLanguageChoice(false);
    expect(translateError("es", "Pay not found")).toBe("Pay not found");
  });

  it("has a client's own line, with usted, for each message of its own a client can be shown", () => {
    const reached = clientFunctions();
    const catalog = database as Record<string, string>;
    const lacking = raised()
      .messages.filter((m) => reached.has(m.fn) && m.text in catalog && !(`client::${m.text}` in catalog))
      .map((m) => m.text);
    expect([...new Set(lacking)]).toEqual([]);
    // And the client's line is the one a client's page gets.
    expect(translateError("es", "Say which card to save", true)).toBe("Indique qué tarjeta guardar");
    expect(translateError("es", "Say which card to save")).toBe("Indica qué tarjeta guardar");
  });

  it("leaves no client line without its plain line", () => {
    const catalog = database as Record<string, string>;
    expect(Object.keys(catalog).filter((k) => k.startsWith("client::") && !(k.slice("client::".length) in catalog))).toEqual([]);
  });

  it("has no pattern of its own that no message uses", () => {
    const sentences = [...new Set(raised().messages.flatMap((m) => written(m.text)))];
    const unused = DATABASE_ERRORS.filter(([en]) => !sentences.some((sentence) => compilePattern(en).test(sentence)));
    expect(unused.map(([en]) => en)).toEqual([]);
  });

  it.each([
    ["This quote is already approved", "Esta cotización ya está aprobada"],
    ["This quote is already something new", "Esta cotización ya está something new"],
    ["That invoice is written off, so it takes no payments.", "Esa factura está dada de baja, así que no admite pagos."],
    ["Pay that's agreed can't be draft.", "Un pago aceptado no puede quedar en borrador."],
    ["Unknown time zone \"Mars/Base\". Pick one from the list, like America/New_York", "Zona horaria desconocida \"Mars/Base\". Elige una de la lista, como America/New_York"],
    ["Their piece pay for this period has changed since you looked (it's now $1,250.50). Look again, then mark them paid.", "Su pago por pieza de este período cambió desde que lo viste (ahora es $1,250.50). Revisa de nuevo y luego marca el pago."],
    ["Some of their hours in this period have already been paid with another period (7.50 h are left to pay). Look again, then mark them paid.", "Una parte de sus horas de este período ya se pagó con otro período (quedan 7.50 h por pagar). Revisa de nuevo y luego marca el pago."],
    ["Ana Ortiz has pay on record. Turn them off instead.", "Ana Ortiz tiene pagos registrados. Mejor desactiva a esa persona."],
    ["Invoice #41 is already used, so the next number has to be 42 or higher. Two invoices can't share a number.", "La factura #41 ya está en uso, así que el siguiente número tiene que ser 42 o mayor. Dos facturas no pueden compartir un número."],
    ["Order #8 was cancelled. Make it a draft again to receive it.", "El pedido #8 se canceló. Vuelve a ponerlo en borrador para recibirlo."],
    ["Enter how many 2\" PVC elbows came.", "Escribe cuántos llegaron de 2\" PVC elbows."],
    ["That's more than the 80.00 still owed on that invoice.", "Eso es más de los 80.00 que aún se deben en esa factura."],
    ["This job is invoiced as repeating work, so its payment schedule no longer applies", "Este trabajo se factura como trabajo recurrente, así que su calendario de pagos ya no aplica"],
    ["\"9021\" isn't a zip or postal code.", "\"9021\" no es un código postal."],
    ["Ana Ortiz was also marked paid for Oct 15 to Oct 20 after this, and that mark left out the days the two share as already paid. Take back that one first.", "A Ana Ortiz también se le marcó el pago del 15 de oct al 20 de oct después de esto, y esa marca dejó fuera los días que los dos períodos comparten como ya pagados. Primero quita esa marca."],
    ["This campaign's cards were made less than 7 days ago, and Lob may still need its picture. It can be deleted from December 19.", "Las tarjetas de esta campaña se hicieron hace menos de 7 días, y puede que Lob todavía necesite su imagen. Se podrá eliminar a partir del 19 de diciembre."],
    ["This trip was paid back with Oct 15 to Oct 20. Take back that paid mark first to change it.", "Este viaje se reembolsó con el pago del 15 de oct al 20 de oct. Primero hay que quitar esa marca de pagado para cambiarlo."],
  ])("reads %s", (english, spanish) => {
    expect(translateError("es", english)).toBe(spanish);
  });
});
