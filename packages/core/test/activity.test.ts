/**
 * What the database writes in the activity feed and in search results (es/activity.ts): each shape
 * still what its functions write today, each put into Spanish whole, with its dates; and English, and
 * whatever somebody typed, exactly as it is.
 */
import { afterEach, describe, expect, it } from "vitest";
import { sqlFunction } from "../../../scripts/i18n.mjs";
import { ACTIVITY, ASSISTANT_TEAM_BODIES, SEARCH } from "../src/i18n/es/activity";
import { setLanguageChoice } from "../src/i18n";
import { installSpanish } from "../src/i18n/es";
import { activityText, translateSearch } from "../src/i18n/patterns";

/** Sentences the database puts together from parts, where no one format() holds the words: the parts to find. */
const ASSEMBLED: Record<string, string[]> = {
  "Quote #{number} approved ({amount})": ["Quote #%s approved%s (%s)"],
  "Quote #{number} approved by {name} ({amount})": ["Quote #%s approved%s (%s)", "' by '"],
  "{client} said yes to {price} to {high} for quote #{number}, leaning toward {option}": ["%s said yes to %s to %s for quote #%s", "', leaning toward %s'"],
  "{client} said yes to {price} to {high} for quote #{number}": ["%s said yes to %s to %s for quote #%s"],
  "Invoice #{number} for {client} edited (total still {amount})": ["Invoice #%s for %s edited (total still %s)"],
  "Visit completed: {generated} ({client})": ["'Visit completed'", "' (' || private.client_name(v_client) || ')'"],
  "Visit completed: {generated}": ["'Visit completed'", "'%s: %s%s'"],
  "Visit started: {generated} ({client})": ["'Visit started'", "' (' || private.client_name(v_client) || ')'"],
  "Visit started: {generated}": ["'Visit started'", "'%s: %s%s'"],
  "On the way: {generated} ({client})": ["'On the way'", "' (' || private.client_name(v_client) || ')'"],
  "On the way: {generated}": ["'On the way'", "'%s: %s%s'"],
  "Visit booked: {generated} ({client})": ["'Visit booked'", "'%s: %s (%s)'"],
  "Visit moved: {generated} ({client})": ["'Visit moved'", "'%s: %s (%s)'"],
  "Visit cancelled: {generated} ({client})": ["'Visit cancelled'", "'%s: %s (%s)'"],
  "{client} asked to cancel {generated}": ["%s asked to %s %s", "'cancel'"],
  "{client} asked to move {generated}": ["%s asked to %s %s", "'move'"],
  "Snow service scheduled: {generated}": ["'Snow service scheduled: '"],
  "Snow service done: {generated}": ["'Snow service done: '"],
  "New client: {name}": ["'New client: '"],
  "New equipment: {name}": ["'New equipment: '"],
  "Maintenance on {name}": ["'Maintenance'", "'%s on %s'"],
  "Repair on {name}": ["'Repair'", "'%s on %s'"],
  "Reminder due: {generated}": ["'Reminder due: '"],
  "{sub} declined the new price for {job} ({price}): {reason}": ["%s declined the new price for %s (%s)", "': ' || p.decline_reason"],
  "{sub} declined the new price for {job} ({price})": ["%s declined the new price for %s (%s)"],
  "{sub} declined {job} ({price}): {reason}": ["%s declined %s (%s)", "': ' || p.decline_reason"],
  "{sub} declined {job} ({price})": ["%s declined %s (%s)"],
  "Price change undone on job #{number} for {client}: back to {amount} a month": ["Price change undone on job #%s for %s: back to %s %s", "'a month'"],
  "Price change undone on job #{number} for {client}: back to {amount} a visit": ["Price change undone on job #%s for %s: back to %s %s", "'a visit'"],
  "Prices changed on job #{number} for {client}: {old} to {amount} a month ({changes})": ["Prices changed on job #%s for %s: %s to %s %s (%s)", "'a month'"],
  "Prices changed on job #{number} for {client}: {old} to {amount} a visit ({changes})": ["Prices changed on job #%s for %s: %s to %s %s (%s)", "'a visit'"],
  "{client} earned a {amount} referral credit: {friend} paid their first invoice. It went on invoice {invoices}.": ["%s earned a %s referral credit: %s paid their first invoice. %s", "'It went on %s %s.'", "'invoice'"],
  "{client} earned a {amount} referral credit: {friend} paid their first invoice. It went on invoices {invoices}.": ["%s earned a %s referral credit: %s paid their first invoice. %s", "'It went on %s %s.'", "'invoices'"],
  "{client} earned a {amount} referral credit: {friend} paid their first invoice. {applied} went on invoice {invoices}, and {rest} goes on their next one.": ["%s went on %s %s, and %s goes on their next one.", "'invoice'"],
  "{client} earned a {amount} referral credit: {friend} paid their first invoice. {applied} went on invoices {invoices}, and {rest} goes on their next one.": ["%s went on %s %s, and %s goes on their next one.", "'invoices'"],
  "{client} earned a {amount} referral credit: {friend} paid their first invoice. It goes on their next invoice.": ["%s earned a %s referral credit: %s paid their first invoice. %s", "'It goes on their next invoice.'"],
  "{client} earned a {amount} referral credit: {friend} paid their first invoice. It's kept off invoices until someone applies it.": ["%s earned a %s referral credit: %s paid their first invoice. %s", "'It's kept off invoices until someone applies it.'"],
  "{friend}'s invoice #{number} isn't paid anymore, but {used} of {client}'s {amount} referral credit is used already (on invoice #{used_on}). Anything left is kept off invoices until you decide.": ["%s's invoice #%s isn't paid anymore, but %s of %s's %s referral credit is used already (%s)", "'on invoice #%s'"],
  "{friend}'s invoice #{number} isn't paid anymore, but {used} of {client}'s {amount} referral credit is used already (given outside Crewtavo). Anything left is kept off invoices until you decide.": ["%s's invoice #%s isn't paid anymore, but %s of %s's %s referral credit is used already (%s)", "'given outside Crewtavo'"],
  "{name}'s AI assistant added time for {person}": ["%s's AI assistant %s", "'added time for %s'"],
  "{name}'s AI assistant deleted time for {person}": ["%s's AI assistant %s", "'deleted time for %s'"],
  "{name}'s AI assistant approved {person}'s time": ["%s's AI assistant %s", "'approved %s's time'"],
  "{name}'s AI assistant took back approval of {person}'s time": ["%s's AI assistant %s", "'took back approval of %s's time'"],
  "{name}'s AI assistant changed {person}'s time": ["%s's AI assistant %s", "'changed %s's time'"],
  // One action of several (they're joined with ", "): the words of that one.
  ...Object.fromEntries(
    ASSISTANT_TEAM_BODIES.map(([english]) => [english, ["%s's AI assistant %s", english.replace("{name}'s AI assistant ", "").replace(/\{\w+\}/g, "%s")]]),
  ),
};

/** What isn't in a function's text: the parts above, else the sentence as one format() text, else each run of its words. */
function missingFrom(english: string, sql: string): string[] {
  if (ASSEMBLED[english]) return ASSEMBLED[english]!.filter((part) => !sql.includes(part));
  if (sql.includes(english.replace(/\{\w+\}/g, "%s"))) return [];
  return english
    .split(/\{\w+\}/)
    .map((piece) => piece.replace(/^[\s(:,]+|[\s):,]+$/g, ""))
    .filter((piece) => (piece.match(/[A-Za-z]/g) ?? []).length >= 2 && !sql.includes(piece));
}

/** A value for a capture as the database writes it. */
function sample(name: string): string {
  if (name === "long") return "December 14, 2026";
  if (name === "date") return "Dec 14, 2026";
  if (name === "ordinal") return "3rd";
  if (name === "number" || name === "used_on") return "12";
  if (name === "invoices") return "#12, #14";
  if (/^(amount|price|high|old|used|applied|rest)$/.test(name)) return "$1,200.00";
  if (name === "wordLevel") return "Crew lead";
  if (name === "title" || name === "job") return "Work on deck: phase 2";
  return "Ana Ortiz";
}
const written = (english: string) => english.replace(/\{(\w+)\}/g, (_, name: string) => sample(name));
afterEach(() => setLanguageChoice(false));

const ENGLISH = /\b(?:Dec|December|invoice|Invoice|quote|Quote|job|Job|paid|sent|opened|Visit|visit|joined|cancelled|renews|renewed|ended|ends|AI assistant|referral|Autopay|offered|accepted|declined)\b/;

describe("the activity feed, in Spanish", () => {
  installSpanish();

  it("knows every summary as the database writes it today: a change of wording in a migration fails here", () => {
    const stale: string[] = [];
    for (const group of ACTIVITY) {
      // A group with no `from` is the server's own composition (routes/account.ts noteAdminGrant),
      // pinned word for word in apps/web/test/chunk7bPeople.test.ts instead.
      if (!group.from.length) continue;
      const sql = group.from.map((name) => sqlFunction(name)).join("\n");
      for (const verb of group.verbs) {
        // The verb itself, as a literal or built from a case.
        const parts = verb.split(".");
        if (!sql.includes(`'${verb}'`) && !(sql.includes(`'${parts[0]}.'`) && sql.includes(`'${parts[1]!.replace(/_requested$/, "")}'`)) && !sql.includes(`'${verb.replace(/^visit\./, "visit.")}'`) && !(verb.startsWith("equipment.") && sql.includes("'equipment.'")) && !(verb.startsWith("visit.") && sql.includes(`'visit.' ||`)))
          stale.push(`${group.from.join(", ")} no longer write the verb '${verb}'`);
      }
      for (const [english] of group.shapes) {
        const missing = missingFrom(english, sql);
        if (missing.length) stale.push(`[${group.verbs.join(", ")}] "${english}" isn't what ${group.from.join(", ")} write any more (not found: ${missing.join(" | ")})`);
      }
    }
    expect(stale).toEqual([]);
  });

  it("puts every shape into Spanish whole, with its dates, and the names, titles and amounts left as they are", () => {
    for (const group of ACTIVITY) {
      for (const [english] of group.shapes) {
        const summary = written(english);
        const out = activityText("es", { verb: group.verbs[0]!, summary });
        expect(out, summary).not.toBe(summary);
        for (const name of (english.match(/\{(\w+)\}/g) ?? []).map((c) => c.slice(1, -1)).filter((n) => !["long", "date", "ordinal", "wordLevel"].includes(n))) expect(out, summary).toContain(sample(name));
        expect(out.replaceAll(sample("title"), "").replaceAll("Ana Ortiz", ""), summary).not.toMatch(ENGLISH);
      }
    }
  });

  it("reads real summaries, with the date a month and day written out", () => {
    const es = (verb: string, summary: string) => activityText("es", { verb, summary });
    expect(es("invoice.paid", "Invoice #12 paid by Ana Ortiz ($300.00)")).toBe("Factura #12 pagada por Ana Ortiz ($300.00)");
    expect(es("invoice.overdue", "Invoice #12 for Ana Ortiz is past due ($300.00 owing)")).toBe("La factura #12 de Ana Ortiz está vencida (saldo pendiente: $300.00)");
    expect(es("quote.approved", "Quote #4 approved by Ana Ortiz ($9,400.00)")).toBe("Cotización #4 aprobada por Ana Ortiz ($9,400.00)");
    expect(es("quote.approved", "Quote #4 approved ($9,400.00)")).toBe("Cotización #4 aprobada ($9,400.00)");
    expect(es("request.created", "New request #7 from Ana Ortiz: Fix the gate: it sticks")).toBe("Solicitud nueva #7 de Ana Ortiz: Fix the gate: it sticks");
    expect(es("job.created", "Job #5 created for Ana Ortiz: Weekly mowing")).toBe("Trabajo #5 creado para Ana Ortiz: Weekly mowing");
    expect(es("job.recurring_third_visit", "Job #5 for Ana Ortiz reached its 3rd visit")).toBe("El trabajo #5 de Ana Ortiz llegó a su visita 3.ª");
    expect(es("job.recurring_third_visit", "Job #5 for Ana Ortiz reached its 12th visit")).toBe("El trabajo #5 de Ana Ortiz llegó a su visita 12.ª");
    expect(es("visit.completed", "Visit completed: Mow front (Ana Ortiz)")).toBe("Visita terminada: Mow front (Ana Ortiz)");
    expect(es("visit.en_route", "On the way: Mow front")).toBe("En camino: Mow front");
    expect(es("visit.rescheduled", "Visit moved: Mow front (Ana Ortiz)")).toBe("Visita movida: Mow front (Ana Ortiz)");
    expect(es("job.prices_changed", "Prices changed on job #5 for Ana Ortiz: $60.00 to $65.00 a visit (Mowing $60.00 to $65.00)")).toBe(
      "Cambió el precio del trabajo #5 de Ana Ortiz: de $60.00 a $65.00 por visita (Mowing $60.00 to $65.00)",
    );
    expect(es("autopay.charge_requested", "Charging $300.00 to Ana Ortiz's Visa ending 4242 for invoice #12")).toBe("Cobrando $300.00 a Ana Ortiz (Visa ending 4242) por la factura #12");
    expect(es("sub_offer.declined", "Bo Lee declined Weekly mowing ($1,200): too far")).toBe("Bo Lee rechazó Weekly mowing ($1,200): too far");
    expect(es("assistant.team", "Dana Ruiz's AI assistant added Bo Lee as Crew lead")).toBe("El asistente de IA de Dana Ruiz agregó a Bo Lee como Jefe de cuadrilla");
    expect(es("assistant.team", "Dana Ruiz's AI assistant changed Bo Lee's role to Office")).toBe("El asistente de IA de Dana Ruiz cambió el rol de Bo Lee a Oficina");
    expect(es("assistant.time", "Dana Ruiz's AI assistant approved Bo Lee's time")).toBe("El asistente de IA de Dana Ruiz aprobó el tiempo de Bo Lee");
  });


  it("translates a generated snow visit title inside the snow service's own words", () => {
    setLanguageChoice(true);
    expect(activityText("es", { verb: "snow.completed", summary: "Snow service done: Smith lot (push 2 of 3)" })).toBe("Servicio de nieve terminado: Smith lot (pasada 2 de 3)");
    expect(activityText("es", { verb: "snow.scheduled", summary: "Snow service scheduled: Salt: Smith lot (push 1 of 2)" })).toBe("Servicio de nieve programado: Pasada de sal: Smith lot (pasada 1 de 2)");
  });

  it("translates a generated snow visit title inside the ordinary visit rows too, and leaves a typed title as it is", () => {
    setLanguageChoice(true);
    expect(activityText("es", { verb: "visit.completed", summary: "Visit completed: Smith lot (push 2 of 3) (Ana Ortiz)" })).toBe("Visita terminada: Smith lot (pasada 2 de 3) (Ana Ortiz)");
    expect(activityText("es", { verb: "visit.completed", summary: "Visit completed: Weekly mowing (Ana Ortiz)" })).toBe("Visita terminada: Weekly mowing (Ana Ortiz)");
  });

  it("writes the dates the database spells out in Spanish: a membership's renewal, end and new term", () => {
    const es = (verb: string, summary: string) => activityText("es", { verb, summary });
    expect(es("membership.renewing", "Ana Ortiz's Gold plan renews on December 14, 2026")).toBe("Ana Ortiz: la membresía Gold plan se renueva el 14 de diciembre de 2026");
    expect(es("membership.ending", "Ana Ortiz's Gold plan ends on March 1, 2027")).toBe("Ana Ortiz: la membresía Gold plan termina el 1 de marzo de 2027");
    expect(es("membership.renewed", "Ana Ortiz's Gold plan renewed to December 14, 2027")).toBe("Ana Ortiz: la membresía Gold plan se renovó hasta el 14 de diciembre de 2027");
    expect(es("membership.ended", "Ana Ortiz's Gold plan ended")).toBe("Ana Ortiz: la membresía Gold plan terminó");
    expect(es("membership.ended", "Ana Ortiz's Gold plan was ended")).toBe("Ana Ortiz: se terminó la membresía Gold plan");
    expect(es("membership.cancelled", "Ana Ortiz cancelled Gold plan from the Client Hub")).toBe("Ana Ortiz canceló Gold plan desde el Portal del cliente");
    // A date that isn't one the database spells ("14 December 2026", outside the US) is left as it came.
    expect(es("membership.renewing", "Ana Ortiz's Gold plan renews on 14 December 2026")).toBe("Ana Ortiz's Gold plan renews on 14 December 2026");
  });

  it("goes by the verb: the same words under another verb, or none, are left alone", () => {
    expect(activityText("es", { verb: "quote.sent", summary: "Invoice #12 sent to Ana Ortiz ($300.00)" })).toBe("Invoice #12 sent to Ana Ortiz ($300.00)");
    expect(activityText("es", { verb: "unheard.of", summary: "New client: Ana Ortiz" })).toBe("New client: Ana Ortiz");
  });

  it("leaves what it doesn't know, and an assistant's several changes at once, in English", () => {
    for (const [verb, summary] of [
      ["invoice.paid", "Invoice #12 was settled somehow"],
      ["equipment.serviced", "Oil change on Truck 1"],
      ["assistant.team", "Dana Ruiz's AI assistant added Bo Lee as Crew lead, changed Bo Lee's pay rate"],
      ["member.password_link", "Dana made a password reset link for Bo"],
      ["client.created", ""],
    ] as const) {
      expect(activityText("es", { verb, summary })).toBe(summary);
    }
  });

  it("changes nothing in English, or for no language at all", () => {
    for (const group of ACTIVITY) {
      for (const [english] of group.shapes) {
        const summary = written(english);
        expect(activityText("en", { verb: group.verbs[0]!, summary })).toBe(summary);
        expect(activityText(null, { verb: group.verbs[0]!, summary })).toBe(summary);
        expect(activityText(undefined, { verb: group.verbs[0]!, summary })).toBe(summary);
      }
    }
  });
});

describe("search results, in Spanish", () => {
  installSpanish();

  const row = (kind: string, title: string, subtitle: string | null = null) => ({ kind, id: "1", title, subtitle, number: null as number | null });

  it("knows what global_search writes today", () => {
    const sql = sqlFunction("public.global_search");
    for (const group of SEARCH) {
      expect(sql, group.kind).toContain(`'${group.kind}'::text`);
      for (const [english] of [...(group.titles ?? []), ...(group.subtitles ?? [])]) {
        const parts = english.split(/\{\w+\}/).map((p) => p.trim()).filter(Boolean);
        for (const part of parts) expect(sql, english).toContain(part);
      }
    }
  });

  it("writes an invoice with no title, and what a file is on, in Spanish", () => {
    expect(translateSearch("es", row("invoice", "Invoice #12", "Ana Ortiz")).title).toBe("Factura #12");
    expect(translateSearch("es", row("file", "Plan A", "Job #12 · Ana Ortiz")).subtitle).toBe("Trabajo #12 · Ana Ortiz");
    expect(translateSearch("es", row("file", "Plan A", "Quote #4")).subtitle).toBe("Cotización #4");
    expect(translateSearch("es", row("file", "Plan A", "Company files · Ana Ortiz")).subtitle).toBe("Archivos de la empresa · Ana Ortiz");
    expect(translateSearch("es", row("kb", "Mowing", "Safety · Draft")).subtitle).toBe("Safety · Borrador");
    expect(translateSearch("es", row("kb", "Mowing", "Draft")).subtitle).toBe("Borrador");
    expect(translateSearch("es", row("rule", "Review ask", "On")).subtitle).toBe("Activada");
    expect(translateSearch("es", row("rule", "Review ask", "Off")).subtitle).toBe("Apagada");
    expect(translateSearch("es", row("chat", "Linked job", "#crew · Bo Lee")).title).toBe("Trabajo vinculado");
  });

  it("leaves what somebody typed, and a word under another kind of result, exactly as it is", () => {
    // A client named "Draft", a guide titled "Invoice #12", a file in a client's folder "On".
    for (const r of [row("client", "Invoice #12", "Draft"), row("kb", "Invoice #12", "Draft · Safety"), row("job", "Linked job", "On"), row("invoice", "Weekly mowing (December 2026)", "Draft"), row("file", "Plan A", "Ana Ortiz · Job #12"), row("chat", "See you at 7", "Draft")]) {
      expect(translateSearch("es", r)).toBe(r);
    }
  });

  it("changes nothing in English, or for no language at all", () => {
    const r = row("invoice", "Invoice #12", "Draft");
    expect(translateSearch("en", r)).toBe(r);
    expect(translateSearch(null, r)).toBe(r);
    const file = row("file", "Plan A", "Job #12 · Ana Ortiz");
    expect(translateSearch("en", file)).toBe(file);
  });
});
