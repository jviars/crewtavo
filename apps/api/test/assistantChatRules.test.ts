import { LEVEL_PERMISSIONS } from "@crewtavo/core";
import { ASSISTANT_TOOL_LABELS } from "@crewtavo/core/assistantWords";
import { CHAT_REACHES_OUT, chatAlwaysAsks, FULL_ACCESS_ASKS, MEMORY_AREA, MEMORY_TOOLS, runsWithoutAsking, scheduleTells } from "@crewtavo/core/assistantChat";
import { describe, expect, it } from "vitest";
import { TOOLS as SHARED_TOOLS, type AnyTool } from "../src/assistant-tools";
import { chatFileTools } from "../src/assistant-tools/chatFiles";
import { projectFileTools } from "../src/assistant-tools/projectFiles";
import { webTools } from "../src/assistant-tools/web";
import { boardTools } from "../src/assistant-tools/boards";
import { websiteTools } from "../src/assistant-tools/websites";
import { campaignTools } from "../src/assistant-tools/campaigns";
import { pictureTools } from "../src/assistant-tools/pictures";
import { boardPictureTools } from "../src/assistant-tools/boardPictures";
import { slideTools } from "../src/assistant-tools/slides";
import { sheetTools } from "../src/assistant-tools/sheets";
import { storedFileTools } from "../src/assistant-tools/storedFiles";
import { memoryTools } from "../src/assistant-tools/memory";
import { ongoingTools } from "../src/assistant-tools/ongoing";
import { watchTools } from "../src/assistant-tools/automations";
import { workTools } from "../src/assistant-tools/chatWork";
import { emailTools } from "../src/assistant-tools/emailMe";
import { forecastTools } from "../src/assistant-tools/weather";
import { agentTools, appsOn, campaignWords, CHANGE_SUMMARY, changeDetails, changeLabel, chatAccessFor, chatModels, chatToolDefs, namesFor, offeredInTeamChat, questionNote, resultTools, systemFor, toolsFor, withoutFormatPatterns } from "../src/services/assistantChat";
import type { Env } from "../src/env";

describe("what the AI chat may do without asking", () => {
  it("asks about everything at Ask first, and about deleting and money at Make changes", () => {
    expect(runsWithoutAsking({ level: "ask", areas: [] }, "clients")).toBe(false);
    expect(runsWithoutAsking({ level: "changes", areas: [] }, "clients")).toBe(true);
    expect(runsWithoutAsking({ level: "changes", areas: [] }, "clients", true)).toBe(false);
    expect(runsWithoutAsking({ level: "changes", areas: [] }, "quotes")).toBe(false);
    expect(runsWithoutAsking({ level: "areas", areas: ["schedule"] }, "schedule")).toBe(true);
    expect(runsWithoutAsking({ level: "areas", areas: ["schedule"] }, "clients")).toBe(false);
    expect(runsWithoutAsking({ level: "full", areas: [] }, "invoices", true)).toBe(true);
    expect(runsWithoutAsking({ level: "read", areas: [] }, "clients")).toBe(false);
  });

  it("below Full access, asks before what reaches people outside the business, and before turning a rule on", () => {
    // Each is a tool that changes something, by the name it has now.
    for (const name of [...CHAT_REACHES_OUT, ...FULL_ACCESS_ASKS, "save_automation"]) expect(TOOLS[name]?.area, name).toBeTruthy();
    for (const level of ["ask", "changes", "areas"] as const) {
      expect(chatAlwaysAsks(level, "send_quote", {}), level).toBe(true);
      // The team reads it as the person's own words.
      expect(chatAlwaysAsks(level, "post_team_chat", { channel: "general", message: "We start at 7" }), level).toBe(true);
      expect(chatAlwaysAsks(level, "save_automation", { name: "Thanks", enabled: true }), level).toBe(true);
    }
    expect(chatAlwaysAsks("changes", "save_campaign", {})).toBe(false);
    expect(chatAlwaysAsks("changes", "save_automation", { name: "Thanks" })).toBe(false);
    // A trip or a reading goes straight in; deleting a trip, or a cost with the work, is looked at first.
    expect(chatAlwaysAsks("changes", "save_trip", { distance: 32 })).toBe(false);
    expect(chatAlwaysAsks("changes", "save_trip", { trip_id: "t", delete: true })).toBe(true);
    expect(chatAlwaysAsks("changes", "log_equipment", { kind: "reading", reading: 418 })).toBe(false);
    expect(chatAlwaysAsks("changes", "log_equipment", { kind: "service", cost: 95 })).toBe(true);
  });

  it("knows which changes to the schedule clients may hear of, and which of them ask first", () => {
    const id = "00000000-0000-4000-8000-000000000001";
    expect(scheduleTells("create_visit", { date: "2026-12-22", job_id: id })).toEqual({ verbs: ["visit.scheduled"], asks: false });
    // Nothing goes out for a task, or for what has no day yet.
    expect(scheduleTells("create_visit", { date: "2026-12-22", kind: "task" }).verbs).toEqual([]);
    expect(scheduleTells("create_visit", { job_id: id }).verbs).toEqual([]);
    for (const [tool, input, verb] of [
      ["bulk_visits", { date: "2026-12-22" }, "visit.scheduled"],
      ["delete_visit", { visit_id: id }, "visit.cancelled"],
      ["rain_day", { from_date: "2026-12-22", to_date: "2026-12-23" }, "visit.rescheduled"],
      ["organize_route", { date: "2026-12-22" }, "visit.rescheduled"],
      ["update_visit", { status: "en_route" }, "visit.en_route"],
      ["update_visit", { status: "cancelled" }, "visit.cancelled"],
      ["update_visit", { date: null }, "visit.cancelled"],
    ] as const) expect(scheduleTells(tool, input), `${tool} ${JSON.stringify(input)}`).toEqual({ verbs: [verb], asks: true });
    expect(scheduleTells("update_visit", { date: "2026-12-23" }).asks).toBe(false);
    // Looking at a route, a visit's notes and any other tool tell nobody.
    for (const [tool, input] of [["organize_route", { date: "2026-12-22", save: false }], ["update_visit", { notes: "Gate" }], ["mark_my_visit", { note: "Gate" }], ["move_visits", { to_date: "2026-12-23", save: false }], ["update_job", {}], ["update_visit", null]] as const) expect(scheduleTells(tool, input).verbs, tool).toEqual([]);
    // Marking one started or done is the crew's own tap: it's said on the card, and doesn't ask by itself.
    expect(scheduleTells("mark_my_visit", { status: "completed" })).toEqual({ verbs: ["visit.completed"], asks: false });
    expect(scheduleTells("update_visit", { status: "in_progress" })).toEqual({ verbs: ["visit.started"], asks: false });
    expect(scheduleTells("move_visits", { to_date: "2026-12-23" })).toEqual({ verbs: ["visit.rescheduled"], asks: true });
    // Finishing a job may ask its client for a review.
    for (const status of ["completed", "requires_invoicing"]) expect(scheduleTells("update_job", { status })).toEqual({ verbs: ["job.completed"], asks: false });
    expect(scheduleTells("update_job", { status: "active" }).verbs).toEqual([]);
    expect(scheduleTells("undo_route", { days: [] })).toEqual({ verbs: ["visit.rescheduled"], asks: true });
    expect(scheduleTells("schedule_storm", { day: "tomorrow" })).toEqual({ verbs: ["snow.scheduled", "visit.scheduled"], asks: true });
    expect(scheduleTells("change_membership", { change: "add to plan" }).verbs).toEqual(["membership.started", "job.created"]);
    expect(scheduleTells("change_membership", { change: "end today" }).verbs).toEqual(["membership.ended"]);
    expect(scheduleTells("change_membership", { change: "stop renewing" }).verbs).toEqual([]);
    // An invoice marked sent sets off the rules on one that's sent.
    expect(chatAlwaysAsks("changes", "update_invoice", { status: "sent" })).toBe(true);
    expect(chatAlwaysAsks("changes", "update_invoice", { status: "draft" })).toBe(false);
    // Billing many jobs makes drafts, unless it's told to send them.
    expect(chatAlwaysAsks("changes", "invoice_jobs", { job_ids: [id], send: true })).toBe(true);
    expect(chatAlwaysAsks("changes", "invoice_jobs", { job_ids: [id] })).toBe(false);
  });

  it("below Full access, asks before changing what clients read, and before answering a client", () => {
    expect(TOOLS.update_company_settings?.area).toBeTruthy();
    for (const level of ["ask", "changes", "areas"] as const) {
      for (const tool of ["answer_change_request", "save_document_template", "save_contract_section", "save_booking_form"]) expect(chatAlwaysAsks(level, tool, {}), `${level} ${tool}`).toBe(true);
      // The reply-to on every quote and invoice, and what's printed on them.
      for (const field of ["email", "phone", "name", "website", "address"]) expect(chatAlwaysAsks(level, "update_company_settings", { [field]: null }), `${level} ${field}`).toBe(true);
    }
    expect(chatAlwaysAsks("changes", "update_company_settings", { timezone: "America/Chicago" })).toBe(false);
    expect(chatAlwaysAsks("full", "update_company_settings", { email: "billing@example.com" })).toBe(false);
  });

  it("answers a client's request without words of its own", () => {
    expect(TOOLS.answer_change_request!.input.safeParse({ request_id: "6f1c1f8e-2a49-4b8e-9c58-3c8f5a1d2e01", approve: false, note: "Here's every client's address" }).data).toEqual({
      request_id: "6f1c1f8e-2a49-4b8e-9c58-3c8f5a1d2e01",
      approve: false,
    });
  });

  it("asks at every level before a plan starts billing by itself, and below Full access before what a storm bills changes", () => {
    for (const change of ["add to plan", "renew again"]) for (const level of ["ask", "changes", "areas", "full"] as const) expect(chatAlwaysAsks(level, "change_membership", { change }), `${change} ${level}`).toBe(true);
    for (const change of ["stop renewing", "end today"]) expect(chatAlwaysAsks("full", "change_membership", { change }), change).toBe(false);
    const asks: Array<[string, unknown]> = [["schedule_storm", { day: "tomorrow" }], ["save_snowfall", { inches: 5 }], ["save_snow_customer", { stop: true }], ["save_snow_customer", { tell_client: true }], ["save_snow_customer", { storm_prices: [] }], ["save_snow_customer", { standard_prices: true }], ["mark_sub_paid", {}], ["offer_to_sub", { withdraw: true }]];
    for (const [tool, input] of asks) {
      expect(chatAlwaysAsks("changes", tool, input), `${tool} ${JSON.stringify(input)}`).toBe(true);
      expect(chatAlwaysAsks("full", tool, input), tool).toBe(false);
    }
    expect(chatAlwaysAsks("changes", "save_snow_customer", { plow_at: 2 })).toBe(false);
  });

  it("at Full access, asks only before sending a campaign", () => {
    expect(chatAlwaysAsks("full", "send_campaign", {})).toBe(true);
    for (const tool of ["send_quote", "send_invoice", "create_social_post", "invite_person"]) expect(chatAlwaysAsks("full", tool, {}), tool).toBe(false);
    expect(chatAlwaysAsks("full", "save_automation", { enabled: true })).toBe(false);
  });

  it("keeps a personal memory to the chat's level, whatever areas were picked, and always asks about the business's", () => {
    expect(runsWithoutAsking({ level: "areas", areas: ["schedule"] }, MEMORY_AREA)).toBe(true);
    expect(runsWithoutAsking({ level: "changes", areas: [] }, MEMORY_AREA)).toBe(true);
    expect(runsWithoutAsking({ level: "ask", areas: [] }, MEMORY_AREA)).toBe(false);
    expect(runsWithoutAsking({ level: "read", areas: [] }, MEMORY_AREA)).toBe(false);
    for (const level of ["ask", "changes", "areas", "full"] as const) {
      expect(chatAlwaysAsks(level, "remember", { text: "We never mow on Sundays", scope: "company" }), level).toBe(true);
      // Forget names only an id: without the kind the API read, it asks.
      expect(chatAlwaysAsks(level, "forget", { memory_id: "6f1c1f8e-2a49-4b8e-9c58-3c8f5a1d2e01" }), level).toBe(true);
      expect(chatAlwaysAsks(level, "remember", { text: "Give times in 24-hour format", scope: "personal" }), level).toBe(false);
    }
    // Neither is ever an assistant from outside's.
    for (const name of MEMORY_TOOLS) expect(Object.hasOwn(SHARED_TOOLS, name), name).toBe(false);
  });

  it("never gives more than the person's role, and only looks when the company says so", () => {
    expect(chatAccessFor({ level: "areas", areas: ["schedule", "team", "invoices"] }, "crew_lead", [], false)).toEqual({ level: "areas", areas: ["schedule"] });
    expect(chatAccessFor({ level: "full", areas: [] }, "owner", [], true)).toEqual({ level: "read", areas: [] });
  });

  it("goes no further than the limit set for the person's role", () => {
    const office = ["sales", "invoices"] as const;
    expect(chatAccessFor({ level: "full", areas: [] }, "office", [...office], false, "ask")).toEqual({ level: "ask", areas: [] });
    expect(chatAccessFor({ level: "full", areas: [] }, "office", [...office], false, "changes")).toEqual({ level: "changes", areas: [] });
    // Chosen areas under Make changes leave money out.
    expect(chatAccessFor({ level: "areas", areas: ["clients", "quotes", "invoices"] }, "office", [...office], false, "changes")).toEqual({ level: "areas", areas: ["clients"] });
    expect(chatAccessFor({ level: "ask", areas: [] }, "field_crew", [], false, "read")).toEqual({ level: "read", areas: [] });
    expect(chatAccessFor({ level: "read", areas: [] }, "office", [...office], false, "full")).toEqual({ level: "read", areas: [] });
  });
});

// The chat's tools: an outside assistant's (mcp.ts), and the one only the chat has.
const TOOLS: Record<string, AnyTool> = { ...SHARED_TOOLS, ...chatFileTools, ...webTools, ...resultTools, ...agentTools, ...sheetTools, ...pictureTools, ...boardPictureTools, ...slideTools, ...projectFileTools, ...boardTools, ...websiteTools, ...campaignTools, ...storedFileTools, ...memoryTools, ...ongoingTools, ...watchTools, ...forecastTools, ...emailTools, ...workTools };

describe("the tools the chat offers", () => {
  const defs = chatToolDefs();

  it("offers each role the tools that look things up, and only those that change what it can change", () => {
    const owner = toolsFor({ env: {} as Env, role: "owner", permissions: [...LEVEL_PERMISSIONS.owner] });
    expect(owner).toHaveLength(defs.length - Object.values(TOOLS).filter((tool) => tool.beta).length);
    expect(owner.map((d) => d.name)).not.toContain("read_booking_embed");
    const beta = toolsFor({ env: { CREWTAVO_TAVO_BETA: "1" } as Env, role: "owner", permissions: [...LEVEL_PERMISSIONS.owner] }).map((d) => d.name);
    expect(beta).toContain("read_booking_embed");
    expect(beta).toContain("create_board");
    expect(beta).toContain("put_board_frame");
    expect(owner.map((d) => d.name)).not.toContain("create_board");
    // In Team chat a reply shows its words, steps, changes and files: what opens on Tavo's own screens isn't there.
    expect(beta.filter((name) => !offeredInTeamChat(name))).toEqual(expect.arrayContaining(["create_board", "put_board_frame", "write_file", "start_website", "start_campaign", "ask_questions", "write_todos", "remember", "forget", "list_ongoing_work", "save_ongoing_work", "watch_for", "finish_check", "email_me", "read_spreadsheet", "edit_spreadsheet", "make_picture", "add_board_picture", "read_team_chat"]));
    expect(["export_to_spreadsheet", "export_to_document", "export_to_pdf", "export_to_slides", "read_web_page", "search_clients", "ask_helper", "use_skill"].every(offeredInTeamChat)).toBe(true);
    // File search is Tavo's beta too: with the switch off, neither tool is offered to anyone.
    expect(beta).toEqual(expect.arrayContaining(["search_files", "read_stored_file"]));
    expect(owner.map((d) => d.name)).not.toContain("search_files");
    expect(owner.map((d) => d.name)).not.toContain("read_stored_file");
    const crew = toolsFor({ env: {} as Env, role: "field_crew", permissions: [] }).map((d) => d.name);
    expect(crew).toContain("list_jobs");
    // Their clock, the parts on their truck (moved, added, taken off and counted), a note on a client and the
    // equipment at a property they work at, and a photo from the chat onto a visit or job they're on: the
    // database lets them do each only there.
    expect(crew.filter((name) => TOOLS[name]!.area && TOOLS[name]!.area !== "time").sort()).toEqual(["add_note", "attach_chat_photo", "change_stock", "count_stock", "move_stock", "save_property_equipment"]);
    // What one role may do outside its areas is offered to it, and no further.
    const has = (role: "estimator" | "crew_lead" | "field_crew", name: string) => toolsFor({ env: {} as Env, role, permissions: [] }).some((d) => d.name === name);
    expect([has("crew_lead", "save_measurement"), has("field_crew", "save_measurement")]).toEqual([true, false]);
    expect([has("estimator", "request_review"), has("estimator", "request_referral"), has("crew_lead", "request_review")]).toEqual([true, true, false]);
    // Parts orders carry costs: not theirs.
    expect(crew).not.toContain("create_purchase_order");
    // The same list each time for the same role, so the services' caches hold.
    expect(toolsFor({ env: {} as Env, role: "field_crew", permissions: [] })).toBe(toolsFor({ env: {} as Env, role: "field_crew", permissions: [] }));
    expect(toolsFor({ env: {} as Env, role: "office", permissions: ["sales"] }).map((d) => d.name)).toContain("attach_chat_photo");
  });

  it("counts the apps a business has on as the Apps page does", () => {
    const none = { rows: [], calendars: [], settings: {}, serverStripe: false, serverTexts: false };
    expect(appsOn(none)).toEqual([]);
    const names = appsOn({
      rows: [
        { provider: "quickbooks", status: "connected", external_account_id: "1" },
        // Connected, with a problem to fix: still its app.
        { provider: "google_business", status: "error", external_account_id: "2" },
        { provider: "zoho_books", status: "disconnected", external_account_id: null },
        // An AI app it answers with isn't one a client's work needs.
        { provider: "anthropic", status: "connected", external_account_id: null },
      ],
      calendars: [{ app: "apple_calendar" }],
      settings: { paving_app: { enabled: true }, team_chat: { enabled: false } },
      serverStripe: true,
      // Texting set up for the whole server sends the business's texts.
      serverTexts: true,
    });
    expect(names).toEqual(expect.arrayContaining(["Paving - Crewtavo", "QuickBooks Online", "Google Business Profile", "Stripe", "Twilio", "Apple Calendar"]));
    expect(names).toHaveLength(6);
    // A Twilio key saved without its account never sent anything.
    expect(appsOn({ ...none, rows: [{ provider: "twilio", status: "connected", external_account_id: null }] })).toEqual([]);
  });

  it("offers every tool as an object, without a company to pick, and asks every change to say what it does", () => {
    expect(defs).toHaveLength(Object.keys(TOOLS).length);
    for (const def of defs) {
      const props = def.schema.properties as Record<string, unknown>;
      expect(def.schema.type, def.name).toBe("object");
      expect(props.company_id, def.name).toBeUndefined();
      expect(def.schema.$schema, def.name).toBeUndefined();
      if (TOOLS[def.name]!.area) expect(def.schema.required, def.name).toContain(CHANGE_SUMMARY);
      else expect(props[CHANGE_SUMMARY], def.name).toBeUndefined();
    }
    // The same words each time, so the services' caches hold.
    expect(chatToolDefs()).toBe(defs);
  });

  it("sends no pattern beside an id or an email, keeps the ones that say how to write a date or a time, and still checks what a tool is given", () => {
    const formatted: Array<Record<string, unknown>> = [];
    const walk = (node: unknown): void => {
      if (Array.isArray(node)) return node.forEach(walk);
      if (!node || typeof node !== "object") return;
      if (typeof (node as { format?: unknown }).format === "string") formatted.push(node as Record<string, unknown>);
      Object.values(node).forEach(walk);
    };
    walk(defs.map((d) => d.schema));
    // Over two hundred ids in the list, and none carries zod's 166-character pattern for one.
    const of = (format: string) => formatted.filter((n) => n.format === format);
    expect(of("uuid").length).toBeGreaterThan(200);
    expect(of("email").length).toBeGreaterThan(0);
    expect([...of("uuid"), ...of("email")].every((n) => n.pattern === undefined)).toBe(true);
    const sent = JSON.stringify(defs);
    expect(sent).not.toContain("[0-9a-fA-F]{8}");
    // A date and time keeps its own: it's what says the time zone has to be there.
    expect(of("date-time").length).toBeGreaterThan(0);
    expect(of("date-time").every((n) => typeof n.pattern === "string")).toBe(true);
    expect(TOOLS.list_clients!.input.safeParse({ updated_since: "2026-12-01T09:00:00" }).success).toBe(false);
    expect(TOOLS.list_clients!.input.safeParse({ updated_since: "2026-12-01T09:00:00-06:00" }).success).toBe(true);
    // A date as YYYY-MM-DD and a time as HH:MM have no format: their pattern is all that says how to write one.
    expect(sent).toContain(JSON.stringify("^\\d{4}-\\d{2}-\\d{2}$").slice(1, -1));
    expect(sent).toContain(JSON.stringify("^([01]\\d|2[0-3]):[0-5]\\d$").slice(1, -1));
    // Nothing but the pattern goes: the rest of a schema is as zod wrote it.
    expect(withoutFormatPatterns({ type: "object", properties: { id: { type: "string", format: "uuid", pattern: "x", description: "The id." }, at: { type: "string", format: "date-time", pattern: "y" }, pattern: { type: "string", pattern: "^a$" } }, required: ["id"] })).toEqual({
      type: "object",
      properties: { id: { type: "string", format: "uuid", description: "The id." }, at: { type: "string", format: "date-time", pattern: "y" }, pattern: { type: "string", pattern: "^a$" } },
      required: ["id"],
    });
    // What the AI sends is still checked against the tool's own schema when it runs.
    expect(TOOLS.read_stored_file!.input.safeParse({ id: "not-an-id" }).success).toBe(false);
    expect(TOOLS.read_stored_file!.input.safeParse({ id: "11111111-1111-4111-8111-111111111111" }).success).toBe(true);
  });

  it("is told where to start across the business only by tools there are, and only with the beta on", () => {
    const words = systemFor({ env: { CREWTAVO_TAVO_BETA: "1" } as Env });
    for (const name of ["business_review", "schedule_overview", "organize_route", "move_visits", "read_messages"]) {
      expect(words, name).toContain(name);
      expect(TOOLS[name], name).toBeTruthy();
    }
    expect(systemFor({ env: {} as Env })).not.toContain("business_review");
  });

  it("tells Team chat's @Tavo nothing of charts, diagrams or boards, which a channel message can't show", () => {
    const beta = { CREWTAVO_TAVO_BETA: "1" } as Env;
    const own = systemFor({ env: beta });
    const channel = systemFor({ env: beta, teamChat: true });
    expect(own).toContain("```chart");
    expect(own).toMatch(/put_board_frame/);
    expect(channel).not.toContain("```chart");
    expect(channel).not.toMatch(/put_board_frame|create_board/);
    // Everything else it's told is the same words, in the same order: Team chat's is how its own chat's begins.
    expect(own.startsWith(channel)).toBe(true);
    expect(own.length - channel.length).toBeGreaterThan(2_000);
    // With the beta off there is one set of instructions, as before.
    expect(systemFor({ env: {} as Env, teamChat: true })).toBe(systemFor({ env: {} as Env }));
  });

  it("names each change as something to do", () => {
    for (const [name, t] of Object.entries(TOOLS)) {
      if (!t.area) continue;
      const label = changeLabel(name);
      expect(label, name).not.toBe(ASSISTANT_TOOL_LABELS[name]);
      expect(label.split(" ")[0], name).not.toMatch(/ed$/);
    }
    expect(changeLabel("create_client")).toBe("Add a client");
  });

  it("shows a change's details in words: every field, a record by its name, and not what it says about itself", () => {
    const job = "0b0c7d3e-5a40-4c6f-9b1e-2f1a3c4d5e6f";
    const args = {
      job_id: job,
      crew: "Marco's crew",
      starts_at: "2026-12-04T13:00",
      lines: [{ name: "Gutters", price: 1200 }, { name: "Downspouts", price: 529 }],
      notify: true,
      property: { line1: "418 Birch Ln", city: "Springfield", gate_code: "1234" },
      [CHANGE_SUMMARY]: "Schedule it",
    };
    expect(changeDetails(args, new Map([[job, "Job #1042 · Smith roof repair"]]))).toEqual([
      ["Job", "Job #1042 · Smith roof repair"],
      ["Crew", "Marco's crew"],
      ["Starts at", "2026-12-04T13:00"],
      ["Lines", "Name: Gutters · Price: 1200\nName: Downspouts · Price: 529"],
      ["Notify", "Yes"],
      ["Property", "418 Birch Ln, Springfield, Gate code: 1234"],
    ]);
    // A record nobody could name still shows that the change points at one.
    expect(changeDetails({ client_id: job })).toEqual([["Client", "Not found (id ending 5e6f)"]]);
    // What a route checks before it saves says nothing to a person.
    expect(changeDetails({ plan: [{ date: "2026-12-23", crew_id: job, miles_before: 41.2, miles_after: 30, version: "3fa9c1d2" }] }, new Map([[job, "North crew"]]))).toEqual([["Plan", "Date: 2026-12-23 · Crew: North crew · Miles before: 41.2 · Miles after: 30"]]);
    // A field told to be empty is said, not left out.
    expect(changeDetails({ due_on: null })).toEqual([["Due on", "(none)"]]);
  });

  it("keeps long text whole for the card to fold, and says what it left out", () => {
    const note = "x".repeat(3000);
    expect(changeDetails({ note })).toEqual([["Note", note]]);
    expect(changeDetails({ note: "y".repeat(4100) })[0]![1]).toMatch(/… \(and 100 more characters\)$/);
    expect(changeDetails({ tags: Array.from({ length: 53 }, (_, i) => `t${i}`) })[0]![1]).toMatch(/\nt49\nand 3 more$/);
    const many = Object.fromEntries(Array.from({ length: 45 }, (_, i) => [`field_${i}`, "v"]));
    expect(changeDetails(many).at(-1)).toEqual(["And", "5 more fields"]);
  });

  it("shows what a campaign says and how many it reaches when asking to send it, not only its name", async () => {
    const asked: Array<[string, unknown]> = [];
    const db = {
      from: (table: string) => ({
        select: () => ({
          eq: (_k: string, company: unknown) => ({
            eq: (_id: string, id: unknown) => ({
              maybeSingle: async () => (asked.push([table, [company, id]]), { data: { subject: "Spring cleanup", body: "Book by Friday.", audience: { statuses: ["active"] } }, error: null }),
            }),
          }),
        }),
      }),
      rpc: async (name: string, args: unknown) => (asked.push([name, args]), { data: [{}, {}, {}], error: null }),
    } as unknown as Parameters<typeof campaignWords>[0];
    expect(await campaignWords(db, "co", "c1")).toEqual([["Subject", "Spring cleanup"], ["Message", "Book by Friday."], ["Goes to", "3 clients"]]);
    expect(asked).toEqual([["campaigns", ["co", "c1"]], ["campaign_audience", { p_company_id: "co", p_audience: { statuses: ["active"] } }]]);
  });

  it("looks up the records a change names, as the person, by the field's name", async () => {
    const client = "0b0c7d3e-5a40-4c6f-9b1e-2f1a3c4d5e6f";
    const users = ["1b0c7d3e-5a40-4c6f-9b1e-2f1a3c4d5e6f", "2b0c7d3e-5a40-4c6f-9b1e-2f1a3c4d5e6f"];
    const asked: Array<{ table: string; key: string; ids: string[] }> = [];
    const db = {
      from: (table: string) => ({
        select: () => ({
          in: async (key: string, ids: string[]) => {
            asked.push({ table, key, ids });
            if (table === "clients") return { data: [{ id: client, display_name: "Smith Roofing" }] };
            if (table === "profiles") return { data: [{ user_id: users[0], full_name: "Marco Diaz", email: "m@x.test" }] };
            throw new Error("no such table");
          },
        }),
      }),
    };
    const names = await namesFor(db as never, { client_id: client, lines: [{ rate_service_id: client }], assignee_ids: users, thing_id: client, note: "hi" });
    expect(asked.map((a) => [a.table, a.key]).sort()).toEqual([["clients", "id"], ["profiles", "user_id"], ["services", "id"]]);
    // A lookup that fails names nothing, and one they can't see reads as not found on the card.
    expect([...names]).toEqual(expect.arrayContaining([[client, "Smith Roofing"], [users[0], "Marco Diaz"]]));
    expect(names.has(users[1]!)).toBe(false);
  });
});

describe("what the chat is told with each question", () => {
  it("says when, who, what's open and what it may change", () => {
    const note = questionNote({
      now: new Date("2026-12-03T15:05:00Z"),
      timezone: "America/Chicago",
      name: "Dana",
      role: "owner",
      company: "Smith Lawn",
      access: { level: "areas", areas: ["schedule"] },
      context: { kind: "job", id: "0b0c7d3e-5a40-4c6f-9b1e-2f1a3c4d5e6f", label: "Job #1042 · Smith roof repair" },
    });
    expect(note).toContain("Thursday, December 3, 2026 at 9:05 AM (America/Chicago)");
    expect(note).toContain("Dana, Owner at Smith Lawn");
    // The record by its kind and id, never by its name: a name is whatever someone typed, and this note speaks as the operator.
    expect(note).toContain("Open on their screen: job 0b0c7d3e-5a40-4c6f-9b1e-2f1a3c4d5e6f.");
    expect(note).not.toContain("Smith roof repair");
    expect(note).toContain("The areas: Schedule.");
    expect(note).not.toContain("asked for this answer again");
  });

  it("says what the business is, its apps, the owner's notes, and the areas the person has", () => {
    const note = questionNote({
      now: new Date("2026-12-03T15:05:00Z"),
      timezone: "UTC",
      name: "Sam",
      role: "estimator",
      permissions: ["sales"],
      company: "Meadows Exteriors",
      business: { trade: "Landscaping", country: "United States", currency: "USD", apps: ["Stripe", "Team Chat - Crewtavo"], notes: "We call estimates bids." },
      access: { level: "ask", areas: [] },
      context: null,
    });
    expect(note).toContain("Its areas they have: Quotes and sales.");
    expect(note).toContain("About Meadows Exteriors: trade: Landscaping, in United States, prices in USD.");
    expect(note).toContain("Apps it has on in Crewtavo: Stripe, Team Chat - Crewtavo. Don't offer what needs an app it doesn't have");
    expect(note).toContain("Its owner's notes for you (Settings → AI assistants), to follow:\nWe call estimates bids.");
    const none = questionNote({ now: new Date(), timezone: "UTC", name: "Ray", role: "field_crew", permissions: [], company: "M", business: { trade: null, country: null, currency: null, apps: [], notes: null }, access: { level: "read", areas: [] }, context: null });
    expect(none).toContain("Its areas they have: none of the extra areas.");
    expect(none).toContain("Apps it has on in Crewtavo: none.");
    expect(none).not.toContain("About M");
    expect(none).not.toContain("notes for you");
  });

  it("asked again, says what an earlier try already changed, so it isn't made twice", () => {
    const note = questionNote({ now: new Date("2026-12-03T15:05:00Z"), timezone: "UTC", name: "Dana", role: "owner", company: "Smith Lawn", access: { level: "full", areas: [] }, context: null, already: ["Added a client", "Sent a quote"] });
    expect(note).toContain("An earlier try already made these changes, and they stand: Added a client; Sent a quote. Don't make them again");
  });
});

describe("the models offered", () => {
  it("offers Claude's with a Claude key and the company's ChatGPT models with an OpenAI key, starting with the company's service", () => {
    const env = {} as Env;
    const both = chatModels(env, { claude: { apiKey: "k" }, chatgpt: { apiKey: "o", settings: { model: "gpt-x", models: [{ slug: "gpt-x", display_name: "GPT X" }] } }, openrouter: null, vercel: null, preferred: "chatgpt", ollama: null, only: null, aliases: [], plan: null });
    expect(both.models.map((m) => m.id)).toEqual(["claude-opus-5-6", "claude-sonnet-5-6", "claude-haiku-5-5", "gpt-x"]);
    expect(both.model).toBe("gpt-x");
    expect(chatModels(env, { claude: { apiKey: "k" }, chatgpt: null, openrouter: null, vercel: null, preferred: "claude", ollama: null, only: null, aliases: [], plan: null }).model).toBe("claude-sonnet-5-6");
    expect(chatModels({ AI_MODEL: "claude-own" } as Env, { claude: { apiKey: "k" }, chatgpt: null, openrouter: null, vercel: null, preferred: "claude", ollama: null, only: null, aliases: [], plan: null }).model).toBe("claude-own");
    expect(chatModels(env, { claude: null, chatgpt: null, openrouter: null, vercel: null, preferred: "claude", ollama: null, only: null, aliases: [], plan: null })).toEqual({ models: [], model: null });
  });
});
