/**
 * Every notification the database writes for the team has its Spanish: this reads the newest
 * definition of every function in supabase/migrations and fails when one writes a kind of
 * notification, or a sentence, that es/notices.ts doesn't have a line for. (i18n.test.ts holds
 * the other direction: every line there is still what the database writes.)
 *
 * What it reads, from a function's own text:
 *   - the kind: the third column of each `insert into public.notifications`, or the kind a helper
 *     is called with (private.tell_assignee);
 *   - the words: every quoted sentence in a function that writes a notification, or calls one that
 *     does, or builds words for one (TEXT_HELPERS), less what is never a notification (NOT_NOTIFIED,
 *     with its reason). Each piece of a sentence, between its %s, must be in a line of NOTICES,
 *     SERVER_NOTICES or NOTICE_WORDS.
 * A new function, or a new sentence in an old one, that no line covers fails here with its name.
 */
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setLanguageChoice } from "../src/i18n";
import { installSpanish } from "../src/i18n/es";
import notify from "../src/i18n/es/notify";
import { translateNotice } from "../src/i18n/patterns";
import { NOTICE_WORDS, NOTICES, SERVER_NOTICES } from "../src/i18n/es/notices";

const MIGRATIONS = fileURLToPath(new URL("../../../supabase/migrations", import.meta.url));

/** The newest definition of every function, as written (quotes still doubled), the last one in the newest file that has it. A function dropped since has none. */
function newestFunctions(): Map<string, string> {
  const found = new Map<string, string>();
  for (const file of fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()) {
    const text = fs.readFileSync(`${MIGRATIONS}/${file}`, "utf8");
    for (const m of text.matchAll(/(create (?:or replace )?|drop )function (?:if exists )?((?:public|private)\.\w+)\(/g)) {
      if (m[1] === "drop ") {
        found.delete(m[2]!);
        continue;
      }
      const open = text.indexOf("$$", m.index);
      if (open < 0) continue;
      found.set(m[2]!, text.slice(m.index, text.indexOf("$$", open + 2)));
    }
  }
  return found;
}

/** Text between `(` and its closing `)`, from the character after the opening one. Quotes are respected. */
function balanced(text: string, from: number): { inside: string; end: number } {
  let depth = 1;
  let quoted = false;
  let i = from;
  for (; i < text.length && depth > 0; i++) {
    const c = text[i]!;
    if (c === "'") quoted = !quoted;
    else if (!quoted && c === "(") depth++;
    else if (!quoted && c === ")") depth--;
  }
  return { inside: text.slice(from, i - 1), end: i };
}

/** Splits at commas that are not inside quotes or brackets. */
function topLevel(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quoted = false;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === "'") quoted = !quoted;
    else if (quoted) continue;
    else if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (c === "," && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts.map((p) => p.trim());
}

const withoutComments = (sql: string) => sql.replace(/--[^\n]*/g, "");
const literals = (text: string) => [...text.matchAll(/'((?:[^']|'')*)'/g)].map((m) => m[1]!.replace(/''/g, "'"));
/** The values a kind expression gives: what follows `then` and `else` in a case, else its one literal. */
const kindsIn = (expression: string) => (/\bcase\b/i.test(expression) ? [...expression.matchAll(/\b(?:then|else)\s+'(\w+)'/gi)].map((m) => m[1]!) : literals(expression));

/** The text of a call's arguments, for every call of `name(` (a function's name, without its schema). */
function callsOf(sql: string, name: string): string[] {
  return [...sql.matchAll(new RegExp(`\\b(?:(?:public|private)\\.)?${name}\\s*\\(`, "g"))].map((m) => balanced(sql, m.index! + m[0].length).inside);
}

/** The statements `insert into public.notifications (...)`: their column list, and the text of what is inserted. */
function inserts(sql: string): { columns: string[]; values: string[] }[] {
  const out: { columns: string[]; values: string[] }[] = [];
  for (const m of sql.matchAll(/insert into (?:public\.)?notifications\s*\(/gi)) {
    const columns = balanced(sql, m.index! + m[0].length);
    const rest = sql.slice(columns.end);
    const values = /^\s*values\s*\(/i.exec(rest);
    let list: string;
    if (values) list = balanced(rest, values[0].length).inside;
    else {
      const select = /^\s*select\s/i.exec(rest);
      if (!select) continue;
      // The select list ends at its `from`, at the top level.
      const body = rest.slice(select[0].length);
      let depth = 0;
      let quoted = false;
      let stop = body.length;
      for (let i = 0; i < body.length; i++) {
        const c = body[i]!;
        if (c === "'") quoted = !quoted;
        else if (quoted) continue;
        else if (c === "(") depth++;
        else if (c === ")") depth--;
        else if (depth === 0 && /^\s+from\s/i.test(body.slice(i, i + 6))) {
          stop = i;
          break;
        }
      }
      list = body.slice(0, stop);
    }
    out.push({ columns: topLevel(columns.inside).map((c) => c.toLowerCase()), values: topLevel(list) });
  }
  return out;
}

const all = newestFunctions();
const clean = new Map([...all].map(([name, sql]) => [name, withoutComments(sql)]));

/** Functions that put what they're given into a notification: their callers write the words. */
const PASS_THROUGH = ["private.tell_sub", "private.tell_subs_office", "private.autopay_notify", "private.job_notify", "private.membership_notify", "private.tell_assignee"];

/** Functions that build words a notification carries but don't write one themselves. */
const TEXT_HELPERS = ["private.review_notice_title", "private.review_notice_body", "private.network_words", "private.social_check_words", "private.auto_post_when", "private.installment_name"];

/** The functions that write a notification: directly, or by calling one that does (all the way up). */
function writers(): Set<string> {
  const found = new Set([...clean].filter(([, sql]) => /insert into (?:public\.)?notifications/i.test(sql)).map(([name]) => name));
  for (let grew = true; grew; ) {
    grew = false;
    for (const [name, sql] of clean) {
      if (found.has(name)) continue;
      for (const writer of found) {
        if (callsOf(sql, writer.replace(/^\w+\./, "")).length) {
          found.add(name);
          grew = true;
          break;
        }
      }
    }
  }
  return found;
}

const english = (text: string) => text.replace(/\{\w+\}/g, "%s");
const SHAPES = [...NOTICES, ...SERVER_NOTICES].flatMap((g) => [...g.titles, ...g.bodies]).map(([en]) => english(en));
// A reason that rides inside a body as {nested} is read against the catalog (es/notify.ts) and the error table.
const WORDS = [...Object.keys(NOTICE_WORDS), ...Object.keys(notify)];

describe("every notification the database writes for the team has its Spanish", () => {
  const direct = [...clean].filter(([, sql]) => /insert into (?:public\.)?notifications/i.test(sql)).map(([name]) => name);

  it("finds the notification writers in the newest migrations (a guard on this test itself)", () => {
    expect(direct.length).toBeGreaterThan(30);
    expect(direct).toContain("private.notify_schedule");
    expect(direct).toContain("public.webhook_delivery_result");
    expect(writers().size).toBeGreaterThan(direct.length);
  });

  it("has a group for every function that writes one, or says why not", () => {
    const named = new Set(NOTICES.flatMap((g) => g.from));
    // The function only passes along what its callers write (their groups name them), or its words come from the
    // server (SERVER_NOTICES, in es/notices.ts: they are written in TypeScript and read against its own tests).
    const NOT_NAMED: Record<string, string> = {
      "private.tell_assignee": "passes along its callers' words: private.request_handed and private.quote_handed",
      "public.note_sending": "its words are the server's (lib/notify.ts): SERVER_NOTICES email_failing and texts_failing",
      "public.note_review_access": "its words are the server's (services/googleReviews.ts): SERVER_NOTICES review_access",
      "public.note_meta_access": "its words are the server's (services/social.ts): SERVER_NOTICES social_failed",
    };
    const missing = direct.filter((name) => !named.has(name) && !NOT_NAMED[name]);
    expect(missing, "functions that insert into notifications and have no group in NOTICES").toEqual([]);
    for (const name of Object.keys(NOT_NAMED)) expect(direct, `${name} is on the allow-list but no longer writes a notification`).toContain(name);
    // And the callers of the functions that pass words along are named, too.
    const callers = [...clean].filter(([name, sql]) => !PASS_THROUGH.includes(name) && PASS_THROUGH.some((helper) => callsOf(sql, helper.replace(/^\w+\./, "")).length)).map(([name]) => name);
    expect(callers.filter((name) => !named.has(name)), "functions that call tell_sub, autopay_notify and the like, with no group (their words are theirs)").toEqual([]);
  });

  it("has a group for every kind of notification a function writes", () => {
    const kinds = new Set([...NOTICES, ...SERVER_NOTICES].map((g) => g.kind));
    const written = new Map<string, string[]>();
    const note = (kind: string, by: string) => written.set(kind, [...(written.get(kind) ?? []), by]);
    for (const name of direct) {
      const sql = clean.get(name)!;
      for (const insert of inserts(sql)) {
        const at = insert.columns.indexOf("kind");
        expect(at, `${name} inserts a notification with no kind column`).toBeGreaterThanOrEqual(0);
        const expression = insert.values[at]!;
        if (/^[a-z_]+$/i.test(expression)) {
          // A variable the function sets above (v_kind := case ... end), or a parameter its callers give.
          const set = new RegExp(`${expression}\\s*:=([^;]+);`).exec(sql)?.[1];
          if (set) for (const kind of kindsIn(set)) note(kind, name);
          // A parameter whose callers pick the kind is only known for the functions below: any other must say so.
          else expect(PASS_THROUGH, `${name} inserts a notification of kind ${expression}, which this test can't read`).toContain(name);
        } else {
          for (const kind of kindsIn(expression)) note(kind, name);
        }
      }
    }
    // The kind that private.tell_assignee is called with (a request, a quote).
    for (const [name, sql] of clean) for (const call of callsOf(sql, "tell_assignee")) {
      const kind = literals(topLevel(call)[2] ?? "")[0];
      if (kind) note(kind, name);
    }
    expect(written.size, "kinds found").toBeGreaterThan(20);
    const missing = [...written].filter(([kind]) => !kinds.has(kind)).map(([kind, by]) => `${kind} (written by ${[...new Set(by)].join(", ")})`);
    expect(missing, "kinds of notification with no group").toEqual([]);
    // The server's own kinds the database also reads (a company-wide warning).
    expect(kinds.has("email_failing") && kinds.has("texts_failing")).toBe(true);
  });

  /**
   * Quoted text in these functions that no notification carries, by function and sentence, each with why. (Words that
   * only go to the activity feed, private.emit(...), and errors raised to a caller are left out by the reading itself.)
   */
  const NOT_NOTIFIED: Record<string, Record<string, string>> = {
    "private.autopay_charge_status": {
      "The invoice was deleted": "the function skips its notification for a charge ended with this reason",
      "Called off by the office": "the function skips its notification for a charge ended with this reason (the office did it)",
      "The invoice went back to draft": "the function skips its notification for a charge ended with this reason (the office did it)",
      "Paid another way": "the function skips its notification for a charge ended with this reason",
      "Sent the usual way": "the function skips its notification for a charge ended with this reason",
    },
    "public.autopay_bill": {
      "Paid another way": "autopay_charges.last_error of a charge that never ran: no notification follows",
      "The invoice was deleted": "autopay_charges.last_error of a charge whose invoice is gone: no notification follows",
    },
    "public.chat_send_due": { "Not on the team": "only returned to the caller: the notification is made only for someone who is still on the team" },
    "public.claim_social_posts": { "Crewtavo stopped partway, so it may have posted.": "social_post_networks.error, shown on the post: the notification is the post's title (finish_social_post)" },
    "public.end_social_network": { "Marketing was uninstalled": "social_post_networks.error, shown on the post, never a notification" },
    "public.marketing_set_enabled": { "Marketing was uninstalled": "social_post_networks.error, shown on the post, never a notification" },
    "public.hub_deposit_invoice": { "Deposit for ": "the name of an invoice line" },
    "public.webhook_delivery_result": { "Not sent: the endpoint was turned off.": "webhook_deliveries.error, shown in the delivery log; the notification is its own two sentences" },
  };

  /** Sentences in the functions' own text, that a notification may carry. */
  function sentences(name: string): string[] {
    const sql = clean.get(name)!;
    // Words that only go to the activity feed (private.emit(...)) and errors raised to a caller are not notifications.
    let text = sql;
    for (const call of ["emit"]) {
      for (;;) {
        const m = new RegExp(`\\b(?:private\\.)?${call}\\s*\\(`).exec(text);
        if (!m) break;
        text = text.slice(0, m.index) + text.slice(balanced(text, m.index + m[0].length).end);
      }
    }
    text = text.replace(/raise\s+(?:exception|warning|notice)[^;]*;/gi, "");
    return [...new Set(literals(text))]
      .filter((l) => /[A-Za-z]{3}/.test(l) && l.trim().includes(" "))
      // Code words (a kind, a status), links, date formats and queries.
      .filter((l) => !/^[/?&=a-z_%.-]+$/.test(l) && !/^(?:(?:FM)?(?:Dy|Mon|Month|DD|YYYY|HH12|HH24|MI|AM|PM)|[ ,:-])+$/.test(l) && !/^\s*(?:select|from|where|and|or)\b/i.test(l))
      // Intervals ("30 minutes", "1 month").
      .filter((l) => !/^\d+ (?:second|minute|hour|day|month)s?$/.test(l));
  }

  const covered = (piece: string) => SHAPES.some((shape) => shape.includes(piece)) || WORDS.some((word) => word.includes(piece));

  it("has Spanish for every sentence those functions put into one", () => {
    const names = [...new Set([...writers(), ...TEXT_HELPERS])].filter((name) => clean.has(name)).sort();
    const missing: string[] = [];
    for (const name of names) {
      for (const sentence of sentences(name)) {
        if (NOT_NOTIFIED[name]?.[sentence]) continue;
        const pieces = sentence.split(/%[sLI]/).map((p) => p.trim()).filter((p) => /[A-Za-z]{2}/.test(p));
        const bad = pieces.filter((piece) => !covered(piece));
        if (bad.length) missing.push(`${name}: ${JSON.stringify(sentence)}`);
      }
    }
    expect(missing, "sentences in a notification's function with no line in es/notices.ts (add the line, or list it in NOT_NOTIFIED with why)").toEqual([]);
    // The allow-list names sentences that exist.
    for (const [name, list] of Object.entries(NOT_NOTIFIED)) for (const sentence of Object.keys(list)) expect(sentences(name), `${name} no longer has "${sentence}"`).toContain(sentence);
  });
});

describe("what those notifications say in Spanish", () => {
  installSpanish();
  beforeEach(() => setLanguageChoice(true));
  afterEach(() => setLanguageChoice(false));
  const es = (kind: string, title: string, body: string | null = null) => {
    const out = translateNotice("es", { kind, title, body });
    return { title: out.title, body: out.body };
  };

  it("a Google review, with the reviewer's words as they wrote them", () => {
    expect(es("review_low", "Ana S. left a 1-star review", "Late and rude")).toEqual({ title: "Ana S. dejó una reseña de 1 estrella", body: "Late and rude" });
    expect(es("review_low", "Someone changed their review to 1 star", "No comment, just stars.")).toEqual({ title: "Alguien cambió su reseña a 1 estrella", body: "Sin comentario, solo estrellas." });
    expect(es("review", "Ana S. left a 5-star review", null).title).toBe("Ana S. dejó una reseña de 5 estrellas");
  });

  it("an automatic post, scheduled", () => {
    expect(es("social_scheduled", "A 5-star review posts tomorrow at 9:30 AM", "It goes to Facebook and Instagram. Change or cancel it before then.")).toEqual({
      title: "Se publicará una reseña de 5 estrellas mañana a las 9:30 a.m.",
      body: "Se publica en Facebook e Instagram. Cámbiala o cancélala antes de esa hora.",
    });
    expect(es("social_scheduled", "A 5-star review posts Dec 19 at 1 PM", "It goes to Facebook, Instagram and Google. Change or cancel it before then.")).toEqual({
      title: "Se publicará una reseña de 5 estrellas el 19 de dic a la 1 p.m.",
      body: "Se publica en Facebook, Instagram y Google. Cámbiala o cancélala antes de esa hora.",
    });
  });

  it("a post that didn't all go, in every way the database words it, with the caption left as it was written", () => {
    const check = (title: string, spanish: string) => expect(es("social_failed", title, "Fresh mulch, Ana's yard").title, title).toBe(spanish);
    check("A post went to Facebook and Instagram but not Google", "Una publicación se publicó en Facebook e Instagram, pero no en Google");
    check("A post went to Instagram but not Facebook and may have gone to Google. Check your Business Profile.", "Una publicación se publicó en Instagram, pero no en Facebook, y puede que haya salido en Google. Revisa tu Perfil de Negocio de Google.");
    check("A post went to Facebook and may have gone to Instagram. Check your Instagram account.", "Una publicación se publicó en Facebook y puede que haya salido en Instagram. Revisa tu cuenta de Instagram.");
    check("A post didn't go to Facebook and may have gone to Instagram and Google. Check them.", "Una publicación no se publicó en Facebook, y puede que haya salido en Instagram y Google. Revísalas.");
    check("A post may have gone to Facebook. Check your Page.", "Puede que una publicación haya salido en Facebook. Revisa tu Página.");
    check("A post may have gone to Facebook, Instagram and Google. Check them.", "Puede que una publicación haya salido en Facebook, Instagram y Google. Revísalas.");
    check("A post didn't go to Facebook and Google", "Una publicación no se publicó en Facebook y Google");
    check("A post didn't go to Facebook, Instagram and Google", "Una publicación no se publicó en Facebook, Instagram y Google");
    expect(es("social_failed", "A post didn't go to Instagram", "Fresh mulch, Ana's yard").body).toBe("Fresh mulch, Ana's yard");
  });

  it("a showcase that came down, a webhook that was turned off, and extra work that wasn't billed", () => {
    expect(es("showcase", "A showcase was taken down: Smith patio", "It came down by itself because the client asked that photos of their property not be posted. Its link now says it isn't available.")).toEqual({
      title: "Se quitó una muestra de trabajos: Smith patio",
      body: "Se quitó sola porque el cliente pidió que no se publiquen fotos de su propiedad. Su enlace ahora dice que no está disponible.",
    });
    expect(es("webhook", "A webhook was turned off", "hooks.example.com said it no longer wants these events (410 Gone), so Crewtavo stopped sending to it. You can turn it back on in Settings → API and webhooks.")).toEqual({
      title: "Se desactivó un webhook",
      body: "hooks.example.com dijo que ya no quiere estos eventos (410 Gone), así que Crewtavo dejó de enviarle. Puedes volver a activarlo en Configuración → API y webhooks.",
    });
    expect(es("invoice", "Extra work wasn't billed: its visit was cancelled", "Edging, Mulch, on Ana Ortiz: Spring cleanup, Dec 19. Put it on another visit from the job, or remove it.")).toEqual({
      title: "No se facturó un trabajo extra: se canceló su visita",
      body: "Edging, Mulch, en Ana Ortiz: Spring cleanup, 19 de dic. Pásalo a otra visita desde el trabajo, o quítalo.",
    });
  });

  it("the names the database makes up when it has none", () => {
    expect(es("time", "A crew member's clock is still running", "On the clock since 7:05 AM, 9 hours ago. Stop it if the day is done.").title).toBe("El reloj de un miembro de la cuadrilla sigue corriendo");
    expect(es("snow", "Someone can't go out for snow on Thu, Dec 19", "They answered no on My day. Their snow customers are on the Snow page.").title).toBe("Alguien no puede salir por la nieve el jue, 19 de dic");
    expect(es("invoice", "The client hasn't paid the $500.00 deposit on quote #12", "They approved it online but the deposit isn't paid yet. Invoice #31 is for it.").title).toBe("El cliente no ha pagado el anticipo de $500.00 de la cotización #12");
    expect(es("chat_scheduled", "Your scheduled message to Team chat wasn't sent", "You can't post in Team chat any more.")).toEqual({ title: "Tu mensaje programado para Chat del equipo no se envió", body: "Ya no puedes publicar en Chat del equipo." });
    expect(es("chat_scheduled", "Your scheduled message to #crew wasn't sent", "It couldn't be sent: another message has its id.").body).toBe("No se pudo enviar: otro mensaje tiene el mismo identificador.");
  });

  it("the reasons autopay gives for calling a charge off", () => {
    expect(es("autopay", "Invoice #12 for Ana Ortiz wasn't charged", "Autopay is off for this client. It's owed as usual; send a reminder if they need the Pay link.")).toMatchObject({
      body: "El pago automático está apagado para este cliente. Sigue pendiente como siempre; manda un recordatorio si necesitan el enlace de pago.",
    });
  });
});
