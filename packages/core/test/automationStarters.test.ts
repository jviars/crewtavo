/// <reference types="node" />
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { messageFor, validateRule, type Action } from "../src/automations";
import { addSpanishVersions, reviewMessageFor, spanishReviewMessage, STARTER_MESSAGES, withSpanishStarter } from "../src/automationStarters";
import { setLanguageChoice } from "../src/i18n";
import { installSpanish } from "../src/i18n/es";
import { DEFAULT_REVIEW_MESSAGE } from "../src/marketing";

/**
 * Two-language messages: which words a client is sent, the Spanish starters and who gets them, and
 * that the starter messages are word for word the ones the database installs (the English is
 * pinned in englishStarters.test.ts).
 */
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (file: string) => fs.readFileSync(path.join(ROOT, "supabase/schema/private/functions", `${file}.sql`), "utf8");
const unquote = (text: string, escape: string) => {
  const plain = text.replace(/''/g, "'");
  return escape ? plain.replace(/\\n/g, "\n") : plain;
};

interface Starter {
  key: string;
  name: string;
  description: string | null;
  trigger: string;
  delay: number;
  enabled: boolean;
  messages: Array<{ type: string; subject?: string; body: string }>;
}

function starters(file: string): Starter[] {
  return read(file)
    .split(/\((?:p_company|c\.id), '/)
    .slice(1)
    .map((part) => {
      const head = part.match(/^(\w+)', '((?:[^']|'')*)',\s*(null|'(?:[^']|'')*'), '([a-z_.]+)', (\d+)/)!;
      const messages = [...part.matchAll(/jsonb_build_object\('type', '(send_email|send_sms)',\s*(?:'subject', (E?)'((?:[^']|'')*)',\s*)?'body', (E?)'((?:[^']|'')*)'\)/g)].map((m) => ({
        type: m[1]!,
        ...(m[3] !== undefined && { subject: unquote(m[3], m[2]!) }),
        body: unquote(m[5]!, m[4]!),
      }));
      return {
        key: head[1]!,
        name: unquote(head[2]!, ""),
        description: head[3] === "null" ? null : unquote(head[3]!.slice(1, -1), ""),
        trigger: head[4]!,
        delay: Number(head[5]),
        enabled: /\)\), (true|false)\)/.exec(part)![1] === "true",
        messages,
      };
    });
}


beforeEach(() => {
  installSpanish();
  setLanguageChoice(true);
});
afterEach(() => setLanguageChoice(false));

const email = (over: Partial<Extract<Action, { type: "send_email" }>> = {}): Extract<Action, { type: "send_email" }> => ({ type: "send_email", subject: "Hello", body: "English body", ...over });

describe("the starter messages", () => {
  it("are the database's, word for word, and no others but the request's own", () => {
    const rules = [...starters("install_default_automations"), ...starters("install_visit_notice_rules"), ...starters("install_snow_automations")];
    const sql = rules.flatMap((r) => r.messages).map((m) => (m.type === "send_email" ? `${m.type}|${m.subject}|${m.body}` : `${m.type}||${m.body}`));
    const texts = read("add_visit_notice_texts").match(/\('visit_\w+', '(?:[^']|'')*'\)/g)!.map((l) => l.replace(/''/g, "'").replace(/^\('visit_\w+', '/, "").replace(/'\)$/, ""));
    for (const body of texts) sql.push(`send_sms||${body}`);
    const ours = STARTER_MESSAGES.map((m) => (m.type === "send_email" ? `${m.type}|${m.subject}|${m.body}` : `${m.type}||${m.body}`));
    for (const line of sql) expect(ours, line.slice(0, 60)).toContain(line);
    expect(ours.filter((line) => !sql.includes(line)).map((line) => line.split("|")[1])).toEqual(["{{company.name}} got your request"]);
  });
});

describe("which words a client is sent", () => {
  it("is the Spanish for a client who reads Spanish, the English for anyone else", () => {
    const action = email({ es: { subject: "Hola", body: "Cuerpo" } });
    expect(messageFor(action, "es")).toEqual({ subject: "Hola", body: "Cuerpo", locale: "es" });
    expect(messageFor(action, "en")).toEqual({ subject: "Hello", body: "English body", locale: "en" });
    expect(messageFor(action, null)).toMatchObject({ subject: "Hello", locale: "en" });
  });

  it("is the English when the Spanish isn't written, and old actions are as they were", () => {
    expect(messageFor(email(), "es")).toEqual({ subject: "Hello", body: "English body", locale: "en" });
    expect(messageFor(email({ es: { subject: "Hola", body: "  " } }), "es")).toMatchObject({ body: "English body", locale: "en" });
    expect(messageFor({ type: "send_sms", body: "Hi" }, "es")).toEqual({ subject: "", body: "Hi", locale: "en" });
    expect(messageFor({ type: "send_sms", body: "Hi", es: { body: "Hola" } }, "es")).toMatchObject({ body: "Hola", locale: "es" });
  });

  it("says the Spanish to everyone when there is no English, so nobody is sent nothing", () => {
    expect(messageFor(email({ subject: "", body: "", es: { subject: "Hola", body: "Cuerpo" } }), "en")).toMatchObject({ body: "Cuerpo", locale: "es" });
  });

  it("asks for a whole Spanish email, and a text that fits", () => {
    const rule = (action: Action) => ({ name: "x", trigger: "quote.sent", delay_minutes: 0, conditions: [], actions: [action] });
    expect(validateRule(rule(email({ es: { subject: "Hola", body: "" } }))).join(" ")).toMatch(/Spanish/i);
    expect(validateRule(rule({ type: "send_sms", body: "Hi", es: { body: "x".repeat(641) } })).join(" ")).toMatch(/Spanish|640/);
    expect(validateRule(rule(email({ es: { subject: "Hola", body: "Cuerpo" } })))).toEqual([]);
  });
});

describe("the Spanish starters", () => {
  const first = STARTER_MESSAGES.find((m) => m.type === "send_email")!;
  const starter = { type: "send_email", subject: (first as { subject: string }).subject, body: first.body } as Action;

  it("are added to a message that still says exactly a starter's English, in usted", () => {
    const next = withSpanishStarter(starter) as Extract<Action, { type: "send_email" }>;
    expect(next.es?.subject).toBe("Seguimiento de su cotización de {{company.name}}");
    expect(next.es?.body).toContain("Hola {{client.first_name}}");
    expect(next.es?.body).toContain("Puede revisarla");
    expect(next.subject).toBe((starter as { subject: string }).subject);
  });

  it("are not added to words the business changed, or a Spanish it already has", () => {
    expect(withSpanishStarter({ ...starter, body: `${first.body} Thanks!` } as Action)).toBeNull();
    expect(withSpanishStarter({ ...starter, es: { subject: "Mío", body: "Mío" } } as Action)).toBeNull();
    expect(withSpanishStarter({ type: "add_tag", tag: "x" })).toBeNull();
  });

  it("come back only for the rules that changed, with the rest of each rule as it was", () => {
    const rules = [
      { id: "a", name: "A", actions: [starter, { type: "add_tag", tag: "x" } as Action] },
      { id: "b", name: "B", actions: [{ ...starter, body: "mine" } as Action] },
    ];
    const changed = addSpanishVersions(rules);
    expect(changed.map((r) => r.id)).toEqual(["a"]);
    expect(changed[0]!.actions[1]).toEqual({ type: "add_tag", tag: "x" });
    expect(addSpanishVersions(changed)).toEqual([]);
  });

  it("go on the review message only while it is Crewtavo's own or blank", () => {
    expect(spanishReviewMessage({})).toContain("gracias por elegir a {{company.name}}");
    expect(spanishReviewMessage({ review_message: DEFAULT_REVIEW_MESSAGE })).not.toBeNull();
    expect(spanishReviewMessage({ review_message: "Our own {{link}}" })).toBeNull();
    expect(spanishReviewMessage({ review_message_es: "Mío {{link}}" })).toBeNull();
  });

  it("choose the review message for a client's language", () => {
    expect(reviewMessageFor({}, "es")).toContain("Hola {{client.first_name}}");
    expect(reviewMessageFor({}, "en")).toBe(DEFAULT_REVIEW_MESSAGE);
    expect(reviewMessageFor({ review_message: "Own {{link}}" }, "es")).toBe("Own {{link}}");
    expect(reviewMessageFor({ review_message: "Own {{link}}", review_message_es: "Propio {{link}}" }, "es")).toBe("Propio {{link}}");
    expect(reviewMessageFor({ review_message: "Own {{link}}", review_message_es: "Propio {{link}}" }, "en")).toBe("Own {{link}}");
  });

  it("are English only while language choice is off", () => {
    setLanguageChoice(false);
    expect(addSpanishVersions([{ id: "a", name: "A", actions: [starter] }])).toEqual([]);
    expect(reviewMessageFor({}, "es")).toBe(DEFAULT_REVIEW_MESSAGE);
  });
});
