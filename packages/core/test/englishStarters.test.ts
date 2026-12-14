/// <reference types="node" />
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { greetingName, renderTemplate } from "../src/automations";
import { DEFAULT_REVIEW_MESSAGE } from "../src/marketing";

/**
 * The starter rules a new business gets, as the database installs them (supabase/schema/private
 * install_default_automations, install_visit_notice_rules, install_snow_automations and the texts
 * add_visit_notice_texts adds), pinned in English so work on a second language leaves them exactly
 * as they are. The files are read as they are, so a starter changed in a migration shows here.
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

describe("the starter rules a new business gets, in English", () => {
  it("are the ones the database installs", () => {
    const rules = [...starters("install_default_automations"), ...starters("install_visit_notice_rules"), ...starters("install_snow_automations")];
    expect(rules.map((r) => r.key)).toEqual([
      "notify_quote_approved", "notify_changes_requested", "notify_range_accepted", "notify_new_request", "notify_invoice_paid", "quote_followup", "invoice_overdue", "visit_reminder",
      "on_my_way", "review_after_job", "review_recurring", "referral_after_job", "reengage_past_clients", "win_back_lost_quotes", "visit_scheduled", "visit_rescheduled",
      "visit_cancelled", "snow_scheduled", "snow_completed",
    ]);
    expect(rules.filter((r) => r.messages.length).map((r) => ({ key: r.key, name: r.name, trigger: r.trigger, delay: r.delay, enabled: r.enabled, messages: r.messages }))).toMatchSnapshot();
  });

  it("have the texts the visit starters add", () => {
    expect(read("add_visit_notice_texts").match(/\('visit_\w+', '(?:[^']|'')*'\)/g)!.map((line) => line.replace(/''/g, "'"))).toEqual([
      "('visit_scheduled', 'Hi {{client.first_name}}, this is {{company.name}}. Your {{title}} visit is booked for {{date}}{{time}}.')",
      "('visit_rescheduled', 'Hi {{client.first_name}}, this is {{company.name}}. Your {{title}} visit has moved from {{old.date}}{{old.time}} to {{date}}{{time}}.')",
      "('visit_cancelled', 'Hi {{client.first_name}}, this is {{company.name}}. Your {{title}} visit on {{date}}{{time}} is cancelled.')",
    ]);
  });
});

describe("the words a message is filled in with, in English", () => {
  it("is the default review message until the business writes its own", () => {
    expect(DEFAULT_REVIEW_MESSAGE).toBe(
      "Hi {{client.first_name}}, thank you for choosing {{company.name}}! If you have a minute, would you leave us a quick review? It really helps a small business like ours.\n\n{{link}}",
    );
  });

  it("greets someone with no name as 'there' and a business by its whole name", () => {
    expect(greetingName(undefined)).toBe("there");
    expect(greetingName("  ")).toBe("there");
    expect(greetingName("Ana Smith")).toBe("Ana");
    expect(greetingName("Smith Brothers Construction")).toBe("Smith Brothers Construction");
  });

  it("leaves a value that is missing empty, and the rest as typed", () => {
    expect(renderTemplate("Hi {{client.first_name}}, {{date}}{{time}}.", { client: { first_name: "Ana" }, date: "Thursday, October 29", time: " at 9:00 AM" })).toBe("Hi Ana, Thursday, October 29 at 9:00 AM.");
    expect(renderTemplate("Total {{total}} {{missing}}!", { total: "$1.00" })).toBe("Total $1.00 !");
  });
});
