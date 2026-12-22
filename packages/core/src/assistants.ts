/**
 * What a connected AI assistant (Claude, ChatGPT and other MCP clients) may change. Each
 * connection starts out only reading; the person who connected it can let it change chosen areas,
 * give it full access, which also lets it delete, or full access without money (prices, quotes,
 * invoices, payments, pay and promo codes). It never gets more than the person's own role (row-level
 * security and the database's own rules still apply), and some things stay out of reach whatever it's
 * given: sign-in, passwords and spare keys, connected apps and keys, and its own access.
 *
 * Prices are what clients pay: the price list (whose "Add to every job" items go on new jobs by
 * themselves), a job's lines and how it's billed (its retainage too, and a new job's billing), what
 * one visit bills, extra work on a visit, and changing prices across jobs. So are the money settings
 * on a client or the company: tax, payment terms, the minimum charge, late fees and tips, and
 * whether a job is charged automatically (autopay), which go with Invoices and payments.
 *
 * The web app's access picker, the MCP server (apps/api/src/mcp.ts) and the database
 * (private.assistant_may_change, in the assistant_areas migrations) use the same rules.
 */
import { msg, t } from "./i18n";
import type { Permission, Role } from "./roles";

const SALES_ROLES = ["owner", "admin", "office", "estimator"] as const;
const OFFICE_ROLES = ["owner", "admin", "office"] as const;

export const ASSISTANT_AREA_GROUPS = [msg("Customers and work"), msg("Schedule and time"), msg("Money"), msg("Marketing"), msg("Setup"), msg("Team")] as const;
export type AssistantAreaGroup = (typeof ASSISTANT_AREA_GROUPS)[number];

export const ASSISTANT_AREAS = [
  { key: "clients", label: msg("Clients and properties"), group: "Customers and work", money: false, roles: SALES_ROLES, permission: null },
  { key: "records", label: msg("Requests and notes"), group: "Customers and work", money: false, roles: SALES_ROLES, permission: null },
  { key: "jobs", label: msg("Jobs and recurring services"), group: "Customers and work", money: false, roles: SALES_ROLES, permission: null },
  // Crew leads schedule their own crew; the database holds them to it.
  { key: "schedule", label: msg("Schedule"), group: "Schedule and time", money: false, roles: ["owner", "admin", "office", "estimator", "crew_lead"], permission: null },
  // Everyone on the team has their own clock; the database decides whose time they can change. A sub
  // never connects an assistant (apps/api/src/mcp.ts), so no area lists Subcontractor.
  { key: "time", label: msg("Clocks and timesheets"), group: "Schedule and time", money: false, roles: ["owner", "admin", "office", "estimator", "crew_lead", "field_crew"], permission: null },
  // Inventory: parts on trucks and in the shop. Anyone on the team moves, counts and adds parts; the
  // database holds locations and restock levels to the Equipment area.
  { key: "stock", label: msg("Truck stock"), group: "Schedule and time", money: false, roles: ["owner", "admin", "office", "estimator", "crew_lead", "field_crew"], permission: null },
  { key: "quotes", label: msg("Quotes"), group: "Money", money: true, roles: SALES_ROLES, permission: "sales" },
  { key: "invoices", label: msg("Invoices and payments"), group: "Money", money: true, roles: OFFICE_ROLES, permission: "invoices" },
  { key: "pay", label: msg("Pay and pay rates"), group: "Money", money: true, roles: OFFICE_ROLES, permission: "job_costs" },
  // Suppliers and parts orders: what parts cost, and money going to a supplier.
  { key: "orders", label: msg("Suppliers and parts orders"), group: "Money", money: true, roles: OFFICE_ROLES, permission: "job_costs" },
  // The price list, what jobs charge and how they're billed, extra work on visits, and price changes
  // across jobs. Any role that sells may be offered it: the database holds each person to what their
  // own role may change (the price list itself needs the Settings area).
  { key: "prices", label: msg("Price list and job prices"), group: "Money", money: true, roles: SALES_ROLES, permission: null },
  // Campaigns, review and referral asks, Google review replies and social posts. Never a card charge.
  { key: "marketing", label: msg("Campaigns, reviews and social posts"), group: "Marketing", money: false, roles: OFFICE_ROLES, permission: "marketing" },
  // A discount is money, so "Full access, no money" leaves promo codes out.
  { key: "promos", label: msg("Promo codes"), group: "Marketing", money: true, roles: OFFICE_ROLES, permission: "marketing" },
  { key: "company", label: msg("Company details"), group: "Setup", money: false, roles: ["owner", "admin"], permission: null },
  { key: "templates", label: msg("Document styles and contract terms"), group: "Setup", money: false, roles: OFFICE_ROLES, permission: "settings" },
  { key: "crews", label: msg("Crews"), group: "Setup", money: false, roles: OFFICE_ROLES, permission: "settings" },
  { key: "checklists", label: msg("Checklists"), group: "Setup", money: false, roles: OFFICE_ROLES, permission: "settings" },
  { key: "booking", label: msg("Online booking forms"), group: "Setup", money: false, roles: OFFICE_ROLES, permission: "settings" },
  { key: "guides", label: msg("Guides"), group: "Setup", money: false, roles: OFFICE_ROLES, permission: "kb_edit" },
  { key: "automations", label: msg("Automations"), group: "Setup", money: false, roles: OFFICE_ROLES, permission: "automations" },
  { key: "team", label: msg("People and roles"), group: "Team", money: false, roles: ["owner", "admin"], permission: "team" },
] as const satisfies ReadonlyArray<{ key: string; label: string; group: AssistantAreaGroup; money: boolean; roles: readonly Role[]; permission: Permission | null }>;

export type AssistantArea = (typeof ASSISTANT_AREAS)[number]["key"];
export type AssistantLevel = "read" | "areas" | "full" | "full_no_money";
export interface AssistantAccess {
  level: AssistantLevel;
  /** What it may add and change when the level is "areas". */
  areas: AssistantArea[];
}

export const READ_ONLY_ACCESS: AssistantAccess = { level: "read", areas: [] };

export const isAssistantArea = (value: unknown): value is AssistantArea => ASSISTANT_AREAS.some((a) => a.key === value);
export const assistantAreaLabel = (area: AssistantArea) => ASSISTANT_AREAS.find((a) => a.key === area)?.label ?? area;
/** Prices, quotes, invoices and payments, pay, and promo codes: what "Full access, no money" leaves out. */
export const isMoneyArea = (area: AssistantArea) => ASSISTANT_AREAS.some((a) => a.key === area && a.money);
export const MONEY_AREAS: AssistantArea[] = ASSISTANT_AREAS.filter((a) => a.money).map((a) => a.key);

/** A stored connection (public.assistant_connections), or none: only reading. */
export function toAssistantAccess(row: { level?: string | null; areas?: readonly string[] | null } | null | undefined): AssistantAccess {
  if (row?.level === "full" || row?.level === "full_no_money") return { level: row.level, areas: [] };
  if (row?.level === "areas") return { level: "areas", areas: (row.areas ?? []).filter(isAssistantArea) };
  return READ_ONLY_ACCESS;
}

/**
 * Full access changes and deletes anything; full access without money the same, except prices,
 * quotes, invoices, payments, pay and promo codes; chosen areas add and change there, but don't delete.
 */
export function mayChange(access: AssistantAccess, area: AssistantArea, deleting = false): boolean {
  if (access.level === "full") return true;
  if (access.level === "full_no_money") return !isMoneyArea(area);
  return access.level === "areas" && !deleting && access.areas.includes(area);
}

/**
 * How far AI may go for each role, set by an owner or admin (Settings → AI assistants, or from the
 * permission menu in Crewtavo's own chat): companies.settings.assistants.roles. People choose up to
 * it, in a chat or for an assistant they connect, and never past their own role.
 *
 *   off       no AI: not Crewtavo's chat, and no assistant connected from outside
 *   read      look things up only
 *   ask       in Crewtavo's chat every change waits for the person's OK; an assistant connected from
 *             outside can't wait for one, so it only looks things up
 *   changes   changes on its own, but money and deleting wait for an OK in the chat, and an
 *             assistant connected from outside doesn't touch them
 *   full      whatever the person allows (a role nobody set)
 *
 * The owner is never limited. The database holds a connected assistant to the same limit
 * (private.assistant_switch, the assistant_role_limits migration).
 */
export type AiLimit = "off" | "read" | "ask" | "changes" | "full";
export const AI_LIMITS: readonly AiLimit[] = ["off", "read", "ask", "changes", "full"];
/** The roles an owner or admin can limit: the team but the owner (a sub never uses AI). */
export const AI_LIMITED_ROLES = ["admin", "office", "estimator", "crew_lead", "field_crew"] as const satisfies readonly Role[];

/** The limit for a role, from companies.settings.assistants. */
export function aiLimitFor(assistants: { roles?: unknown } | null | undefined, role: Role): AiLimit {
  if (role === "owner") return "full";
  if (role === "subcontractor") return "off";
  const set = (assistants?.roles as Record<string, unknown> | null | undefined)?.[role];
  return AI_LIMITS.includes(set as AiLimit) ? (set as AiLimit) : "full";
}

/** What a connected assistant may change under its person's limit: Make changes leaves money and deleting alone. */
export function underLimit(access: AssistantAccess, limit: AiLimit): AssistantAccess {
  if (limit === "full" || access.level === "read") return access;
  if (limit !== "changes") return READ_ONLY_ACCESS;
  const allowed = access.level === "areas" ? access.areas : ASSISTANT_AREAS.map((a) => a.key);
  return { level: "areas", areas: allowed.filter((a) => !isMoneyArea(a)) };
}

/** The areas this person's own role can change, so they're the only ones worth offering. */
export function areasForRole(role: Role, permissions: readonly Permission[]): AssistantArea[] {
  return ASSISTANT_AREAS.filter((a) => (a.roles as readonly Role[]).includes(role) && (a.permission === null || permissions.includes(a.permission))).map((a) => a.key);
}

/** What an area's refusal calls it: "This assistant can't change prices." */
const AREA_NOUNS: Record<AssistantArea, string> = {
  clients: "clients and properties",
  records: "requests and notes",
  jobs: "jobs",
  schedule: "the schedule",
  time: "clocks and timesheets",
  quotes: "quotes",
  invoices: "invoices and payments",
  pay: "pay",
  stock: "truck stock",
  orders: "parts orders",
  marketing: "campaigns, reviews and social posts",
  promos: "promo codes",
  company: "company details",
  prices: "prices",
  templates: "document styles and contract terms",
  crews: "crews",
  checklists: "checklists",
  booking: "booking forms",
  guides: "guides",
  automations: "automations",
  team: "people and roles",
};

/** What "Full access, no money" says to a change it can't make. The database says the same (hooks.before_request). */
export const MONEY_REFUSAL =
  "This assistant can't change money: prices, quotes, invoices, payments, pay, promo codes or parts orders. To let it, give it Full access in Crewtavo, under Settings → AI assistants.";

/** Why an assistant can't make a change, and where to allow it. The database says the same (hooks.before_request). */
export function assistantRefusal(area: AssistantArea, deleting = false, access: AssistantAccess = READ_ONLY_ACCESS): string {
  if (access.level === "full_no_money" && isMoneyArea(area)) {
    return MONEY_REFUSAL;
  }
  return deleting && access.level === "areas"
    ? "This assistant can't delete things. Only an assistant with full access can, in Crewtavo, under Settings → AI assistants."
    : `This assistant can't change ${AREA_NOUNS[area]}. To let it, choose what it can change in Crewtavo, under Settings → AI assistants.`;
}

/** "Read only", "Can change: Price list and job prices, Crews", "Full access", "Full access, no money". */
export function describeAssistantAccess(access: AssistantAccess): string {
  if (access.level === "full") return t("Full access");
  if (access.level === "full_no_money") return t("Full access, no money");
  if (access.level === "areas" && access.areas.length) return t("Can change: {areas}", { areas: access.areas.map((a) => t(assistantAreaLabel(a))).join(", ") });
  return t("Read only");
}

/**
 * What Tavo is doing while it writes or runs one of the tools that take a while (a sheet, a file, a
 * page, a helper, the web), for the answer's line: shown from the moment the model starts the call,
 * where the line otherwise said "Thinking" until the tool had finished. The other tools are over too
 * soon to name. A change may still wait for an OK, so these say what's being made ready, not that it's done.
 */
export const ASSISTANT_TOOL_DOING: Record<string, string> = {
  export_to_spreadsheet: msg("Making a spreadsheet"),
  edit_spreadsheet: msg("Changing the spreadsheet"),
  export_to_document: msg("Writing a Word document"),
  export_to_pdf: msg("Writing a PDF"),
  export_to_slides: msg("Making slides"),
  make_picture: msg("Making a picture"),
  write_file: msg("Writing a project file"),
  edit_file: msg("Editing a project file"),
  put_board_frame: msg("Drawing a design"),
  put_website_page: msg("Writing a website page"),
  put_campaign_piece: msg("Writing a campaign piece"),
  import_clients: msg("Getting clients ready to import"),
  import_schedule: msg("Getting a schedule ready to import"),
  save_guide: msg("Writing a guide"),
  ask_helper: msg("Asking a helper"),
  search_web: msg("Looking on the web"),
  read_web_page: msg("Reading a web page"),
};

/** What each MCP tool did, for Recent assistant activity. A test checks every tool has one. */
export const ASSISTANT_TOOL_LABELS: Record<string, string> = {
  // Clients and requests
  search_clients: msg("Searched clients"),
  list_clients: msg("Listed clients"),
  get_client: msg("Looked at a client"),
  create_client: msg("Added a client"),
  update_client: msg("Changed a client"),
  set_client_status: msg("Archived or restored clients"),
  delete_client: msg("Deleted a client"),
  save_property: msg("Saved a property"),
  delete_property: msg("Deleted a property"),
  list_property_equipment: msg("Looked at a property's equipment"),
  save_property_equipment: msg("Saved equipment at a property"),
  save_contact: msg("Saved a contact"),
  delete_contact: msg("Deleted a contact"),
  import_clients: msg("Imported clients"),
  list_duplicate_clients: msg("Looked for duplicate clients"),
  merge_clients: msg("Merged two clients"),
  list_requests: msg("Listed requests"),
  get_request: msg("Looked at a request"),
  create_request: msg("Logged a request"),
  add_note: msg("Added a note"),
  attach_chat_photo: msg("Attached a photo"),
  write_todos: msg("Updated the to-dos"),
  ask_questions: msg("Asked a question"),
  compact_chat: msg("Shortened the chat"),
  read_sent_message: msg("Read your new message"),
  list_files: msg("Listed project files"),
  find_files: msg("Searched project files"),
  read_file: msg("Read a project file"),
  write_file: msg("Wrote a project file"),
  edit_file: msg("Edited a project file"),
  delete_file: msg("Deleted a project file"),
  move_file: msg("Moved a project file"),
  create_board: msg("Made a board"),
  list_boards: msg("Listed boards"),
  list_board_frames: msg("Looked at a board"),
  put_board_frame: msg("Drew a design"),
  move_board_frame: msg("Moved a design"),
  add_board_note: msg("Added a board note"),
  mark_board_comment_done: msg("Marked a board comment done"),
  pick_board_design: msg("Picked a board's design"),
  board_design_memory: msg("Read a board's design"),
  board_size: msg("Checked a board size"),
  start_website: msg("Started the website"),
  website_live_slots: msg("Checked the website's live records"),
  put_website_page: msg("Wrote a website page"),
  check_website: msg("Checked the website"),
  start_campaign: msg("Started the campaign"),
  put_campaign_piece: msg("Wrote a campaign piece"),
  check_campaign: msg("Checked the campaign"),
  campaign_send_facts: msg("Counted the campaign's audience"),
  send_campaign_post: msg("Shared the campaign's post"),
  send_campaign_postcards: msg("Mailed the campaign's postcards"),
  send_campaign_email: msg("Sent the campaign's email"),
  ask_helper: msg("Asked a helper"),
  use_skill: msg("Used a skill"),
  // Jobs and the schedule
  list_jobs: msg("Listed jobs"),
  get_job: msg("Looked at a job"),
  create_job: msg("Created a job"),
  update_job: msg("Changed a job"),
  delete_job: msg("Deleted a job"),
  list_extra_work: msg("Looked at extra work on visits"),
  add_extra_work: msg("Added extra work to a visit"),
  delete_extra_work: msg("Removed extra work from a visit"),
  preview_price_change: msg("Previewed a price change"),
  change_prices: msg("Changed prices across jobs"),
  undo_price_change: msg("Undid a price change"),
  import_schedule: msg("Imported a schedule"),
  get_schedule: msg("Checked the schedule"),
  get_forecast: msg("Checked the forecast"),
  create_visit: msg("Scheduled a visit"),
  update_visit: msg("Changed a visit"),
  delete_visit: msg("Deleted a visit"),
  rain_day: msg("Moved a day's visits"),
  organize_route: msg("Organized a route"),
  find_time: msg("Looked for open time"),
  bulk_visits: msg("Scheduled visits for several jobs"),
  list_change_requests: msg("Looked at clients' requests to move or cancel visits"),
  answer_change_request: msg("Answered a client's request to move or cancel a visit"),
  // Money
  business_summary: msg("Looked at the business summary"),
  money_report: msg("Looked at money figures"),
  sales_report: msg("Looked at sales figures"),
  job_profit: msg("Looked at job profit"),
  team_hours_report: msg("Looked at team hours"),
  list_quotes: msg("Listed quotes"),
  get_quote: msg("Looked at a quote"),
  create_quote: msg("Created a quote"),
  update_quote: msg("Changed a quote"),
  send_quote: msg("Sent a quote"),
  convert_quote_to_job: msg("Turned a quote into a job"),
  mark_quote: msg("Marked a quote lost or archived"),
  list_measurements: msg("Looked at drawings from the measuring map"),
  save_measurement: msg("Drew and saved a measurement"),
  fill_quote_from_measurement: msg("Priced a quote from a drawing"),
  list_invoices: msg("Listed invoices"),
  get_invoice: msg("Looked at an invoice"),
  invoice_job: msg("Invoiced a job"),
  invoice_jobs: msg("Invoiced several jobs"),
  logged_work: msg("Looked at a job's logged hours and materials"),
  bill_logged_work: msg("Billed a job's logged hours and materials"),
  update_invoice: msg("Changed an invoice's custom fields or late fees"),
  remove_late_fee: msg("Took a late fee off an invoice"),
  edit_invoice_lines: msg("Edited an invoice's lines"),
  send_invoice: msg("Sent an invoice"),
  send_reminders: msg("Sent payment reminders"),
  record_payment: msg("Recorded a payment"),
  void_invoice: msg("Voided an invoice"),
  write_off_invoice: msg("Wrote off an invoice"),
  undo_write_off: msg("Undid an invoice write-off"),
  // Team, time and pay
  list_team: msg("Looked at the team"),
  invite_person: msg("Invited someone"),
  change_role: msg("Changed someone's role"),
  deactivate_person: msg("Removed someone's access"),
  restore_person: msg("Gave someone access back"),
  save_role: msg("Saved a role"),
  delete_role: msg("Deleted a role"),
  list_time: msg("Looked at time"),
  clock_in: msg("Clocked someone in"),
  clock_out: msg("Clocked someone out"),
  save_time_entry: msg("Saved a time entry"),
  delete_time_entry: msg("Deleted a time entry"),
  approve_time: msg("Approved time"),
  unapprove_time: msg("Took back a time approval"),
  pay_summary: msg("Looked at a pay period"),
  set_pay_rate: msg("Changed a pay rate"),
  mark_paid: msg("Marked people paid"),
  unmark_paid: msg("Took back a paid mark"),
  pay_history: msg("Looked at pay history"),
  // Inventory
  list_stock: msg("Looked at truck stock"),
  move_stock: msg("Moved parts between trucks"),
  change_stock: msg("Changed a truck's stock"),
  count_stock: msg("Counted parts on a truck"),
  list_purchase_orders: msg("Looked at parts orders"),
  create_purchase_order: msg("Made a parts order"),
  restock_order: msg("Made a restock order"),
  receive_purchase_order: msg("Received parts on an order"),
  // Setup
  search_sops: msg("Searched the knowledge base"),
  read_crewtavo_docs: msg("Read Crewtavo's help"),
  search_web: msg("Searched the web"),
  read_web_page: msg("Read a web page"),
  search_files: msg("Searched files"),
  read_stored_file: msg("Read a file"),
  read_tool_result: msg("Read more of a tool result"),
  list_ongoing_work: msg("Looked at ongoing work"),
  save_ongoing_work: msg("Saved ongoing work"),
  remove_ongoing_work: msg("Removed ongoing work"),
  save_bot: msg("Saved a bot"),
  answer_card: msg("Answered a card"),
  watch_for: msg("Saved an alert"),
  finish_check: msg("Wrote its notes for next time"),
  remember: msg("Saved to memory"),
  forget: msg("Forgot a memory"),
  export_to_spreadsheet: msg("Made a spreadsheet"),
  read_spreadsheet: msg("Read a spreadsheet"),
  edit_spreadsheet: msg("Changed a spreadsheet"),
  export_to_document: msg("Made a Word document"),
  export_to_pdf: msg("Made a PDF"),
  export_to_slides: msg("Made slides"),
  make_picture: msg("Made a picture"),
  web_search: msg("Searched the web"),
  web_fetch: msg("Read a web page"),
  equipment_maintenance: msg("Checked equipment maintenance"),
  equipment_paperwork: msg("Checked tags and inspection"),
  get_company_settings: msg("Looked at company settings"),
  update_company_settings: msg("Changed company settings"),
  list_custom_fields: msg("Looked at custom fields"),
  list_services: msg("Looked at the price list"),
  add_services: msg("Added to the price list"),
  update_service: msg("Changed a price list item"),
  delete_service: msg("Deleted a price list item"),
  list_crews: msg("Looked at crews"),
  save_crew: msg("Saved a crew"),
  set_crew_members: msg("Changed who's on a crew"),
  delete_crew: msg("Deleted a crew"),
  list_checklists: msg("Looked at checklists"),
  filled_checklists: msg("Looked at filled-in checklists"),
  save_checklist: msg("Saved a checklist"),
  delete_checklist: msg("Deleted a checklist"),
  list_weather_rules: msg("Looked at weather rules"),
  set_weather_rules: msg("Changed weather rules"),
  list_booking_forms: msg("Looked at booking forms"),
  read_booking_embed: msg("Read a booking form's embed code"),
  save_booking_form: msg("Saved a booking form"),
  delete_booking_form: msg("Deleted a booking form"),
  list_guide_categories: msg("Looked at guide categories"),
  get_guide: msg("Read a guide"),
  save_guide: msg("Saved a guide"),
  delete_guide: msg("Deleted a guide"),
  list_automations: msg("Looked at automations"),
  automation_options: msg("Looked at automation options"),
  save_automation: msg("Saved an automation"),
  delete_automation: msg("Deleted an automation"),
  list_document_templates: msg("Looked at document styles"),
  save_document_template: msg("Saved a document style"),
  delete_document_template: msg("Deleted a document style"),
  list_contract_sections: msg("Looked at contract terms"),
  save_contract_section: msg("Saved a contract section"),
  delete_contract_section: msg("Deleted a contract section"),
  // Marketing
  marketing_summary: msg("Looked at marketing"),
  list_campaigns: msg("Looked at campaigns"),
  save_campaign: msg("Saved a campaign"),
  send_campaign: msg("Sent or scheduled a campaign"),
  cancel_campaign: msg("Stopped a campaign"),
  delete_campaign: msg("Deleted a campaign"),
  request_review: msg("Asked a client for a review"),
  request_referral: msg("Asked a client for referrals"),
  list_reviews: msg("Looked at reviews"),
  reply_to_review: msg("Replied to a review"),
  remove_review_reply: msg("Took down a review reply"),
  list_social_photos: msg("Looked at photos to share"),
  list_social_posts: msg("Looked at social posts"),
  create_social_post: msg("Made a social post"),
  cancel_social_post: msg("Cancelled a social post"),
  delete_social_post: msg("Deleted a social post"),
  list_promo_codes: msg("Looked at promo codes"),
  save_promo_code: msg("Saved a promo code"),
  delete_promo_code: msg("Deleted a promo code"),
};

/**
 * What each change Tavo can ask about is called on its card, as something to do ("Schedule a visit"), by tool:
 * assistantChat's changeLabel writes these from ASSISTANT_TOOL_LABELS, and a test holds the two together. The card
 * shows one in the person's language through t().
 */
export const ASSISTANT_CHANGE_LABELS: Record<string, string> = {
  attach_chat_photo: msg("Attach a photo"),
  create_request: msg("Log a request"),
  add_note: msg("Add a note"),
  create_client: msg("Add a client"),
  update_client: msg("Change a client"),
  set_client_status: msg("Archive or restored clients"),
  delete_client: msg("Delete a client"),
  save_property: msg("Save a property"),
  delete_property: msg("Delete a property"),
  save_contact: msg("Save a contact"),
  delete_contact: msg("Delete a contact"),
  import_clients: msg("Import clients"),
  merge_clients: msg("Merge two clients"),
  save_property_equipment: msg("Save equipment at a property"),
  add_extra_work: msg("Add extra work to a visit"),
  delete_extra_work: msg("Remove extra work from a visit"),
  change_prices: msg("Change prices across jobs"),
  undo_price_change: msg("Undo a price change"),
  create_job: msg("Create a job"),
  update_job: msg("Change a job"),
  delete_job: msg("Delete a job"),
  import_schedule: msg("Import a schedule"),
  create_visit: msg("Schedule a visit"),
  update_visit: msg("Change a visit"),
  delete_visit: msg("Delete a visit"),
  rain_day: msg("Move a day's visits"),
  organize_route: msg("Organize a route"),
  bulk_visits: msg("Schedule visits for several jobs"),
  answer_change_request: msg("Answer a client's request to move or cancel a visit"),
  create_quote: msg("Create a quote"),
  update_quote: msg("Change a quote"),
  send_quote: msg("Send a quote"),
  convert_quote_to_job: msg("Turn a quote into a job"),
  mark_quote: msg("Mark a quote lost or archived"),
  save_measurement: msg("Draw and saved a measurement"),
  fill_quote_from_measurement: msg("Price a quote from a drawing"),
  invoice_job: msg("Invoice a job"),
  bill_logged_work: msg("Bill a job's logged hours and materials"),
  update_invoice: msg("Change an invoice's custom fields or late fees"),
  edit_invoice_lines: msg("Edit an invoice's lines"),
  remove_late_fee: msg("Take a late fee off an invoice"),
  invoice_jobs: msg("Invoice several jobs"),
  send_invoice: msg("Send an invoice"),
  send_reminders: msg("Send payment reminders"),
  record_payment: msg("Record a payment"),
  void_invoice: msg("Void an invoice"),
  write_off_invoice: msg("Write off an invoice"),
  undo_write_off: msg("Undo an invoice write-off"),
  invite_person: msg("Invite someone"),
  change_role: msg("Change someone's role"),
  deactivate_person: msg("Remove someone's access"),
  restore_person: msg("Give someone access back"),
  save_role: msg("Save a role"),
  delete_role: msg("Delete a role"),
  clock_in: msg("Clock someone in"),
  clock_out: msg("Clock someone out"),
  save_time_entry: msg("Save a time entry"),
  delete_time_entry: msg("Delete a time entry"),
  approve_time: msg("Approve time"),
  unapprove_time: msg("Take back a time approval"),
  set_pay_rate: msg("Change a pay rate"),
  mark_paid: msg("Mark people paid"),
  unmark_paid: msg("Take back a paid mark"),
  update_company_settings: msg("Change company settings"),
  add_services: msg("Add to the price list"),
  update_service: msg("Change a price list item"),
  delete_service: msg("Delete a price list item"),
  move_stock: msg("Move parts between trucks"),
  change_stock: msg("Change a truck's stock"),
  count_stock: msg("Count parts on a truck"),
  create_purchase_order: msg("Make a parts order"),
  restock_order: msg("Make a restock order"),
  receive_purchase_order: msg("Receive parts on an order"),
  save_crew: msg("Save a crew"),
  set_crew_members: msg("Change who's on a crew"),
  delete_crew: msg("Delete a crew"),
  save_checklist: msg("Save a checklist"),
  delete_checklist: msg("Delete a checklist"),
  set_weather_rules: msg("Change weather rules"),
  save_booking_form: msg("Save a booking form"),
  delete_booking_form: msg("Delete a booking form"),
  save_guide: msg("Save a guide"),
  delete_guide: msg("Delete a guide"),
  save_automation: msg("Save an automation"),
  delete_automation: msg("Delete an automation"),
  save_document_template: msg("Save a document style"),
  delete_document_template: msg("Delete a document style"),
  save_contract_section: msg("Save a contract section"),
  delete_contract_section: msg("Delete a contract section"),
  save_campaign: msg("Save a campaign"),
  send_campaign: msg("Send or scheduled a campaign"),
  send_campaign_post: msg("Share the campaign's post"),
  send_campaign_postcards: msg("Mail the campaign's postcards"),
  send_campaign_email: msg("Send the campaign's email"),
  cancel_campaign: msg("Stop a campaign"),
  delete_campaign: msg("Delete a campaign"),
  request_review: msg("Ask a client for a review"),
  request_referral: msg("Ask a client for referrals"),
  reply_to_review: msg("Reply to a review"),
  remove_review_reply: msg("Take down a review reply"),
  create_social_post: msg("Make a social post"),
  cancel_social_post: msg("Cancel a social post"),
  delete_social_post: msg("Delete a social post"),
  save_promo_code: msg("Save a promo code"),
  delete_promo_code: msg("Delete a promo code"),
  save_ongoing_work: msg("Save ongoing work"),
  remove_ongoing_work: msg("Remove ongoing work"),
  save_bot: msg("Save a bot"),
  watch_for: msg("Save an alert"),
  remember: msg("Save to memory"),
  forget: msg("Forget a memory"),
};

/**
 * The names of the lines on a change's card (a tool's inputs, as assistantChat's changeDetails words them: "Starts on"),
 * and the fixed words its values have. Shown through t(word, { context: "tavo" }) in the person's language.
 */
export const CHANGE_CARD_WORDS: readonly string[] = [
  msg("Access", "tavo"),
  msg("Actions", "tavo"),
  msg("Active", "tavo"),
  msg("Add to every job", "tavo"),
  msg("Address", "tavo"),
  msg("Alarm code", "tavo"),
  msg("All", "tavo"),
  msg("Amount", "tavo"),
  msg("Amounts", "tavo"),
  msg("Applies to", "tavo"),
  msg("Approve", "tavo"),
  msg("Areas", "tavo"),
  msg("Assignee", "tavo"),
  msg("At", "tavo"),
  msg("Attachment", "tavo"),
  msg("Audience", "tavo"),
  msg("Base role", "tavo"),
  msg("Billing address", "tavo"),
  msg("Billing mode", "tavo"),
  msg("Body", "tavo"),
  msg("Body markdown", "tavo"),
  msg("Brand color", "tavo"),
  msg("Campaign", "tavo"),
  msg("Caption", "tavo"),
  msg("Category", "tavo"),
  msg("Channel", "tavo"),
  msg("Checklist", "tavo"),
  msg("Cities", "tavo"),
  msg("City", "tavo"),
  msg("Client", "tavo"),
  msg("Client name", "tavo"),
  msg("Client tag", "tavo"),
  msg("Client tips", "tavo"),
  msg("Clients", "tavo"),
  msg("Code", "tavo"),
  msg("Color", "tavo"),
  msg("Comment", "tavo"),
  msg("Company", "tavo"),
  msg("Company label", "tavo"),
  msg("Company name", "tavo"),
  msg("Company signs", "tavo"),
  msg("Conditions", "tavo"),
  msg("Contact", "tavo"),
  msg("Counts", "tavo"),
  msg("Crew", "tavo"),
  msg("Custom fields", "tavo"),
  msg("Customer label", "tavo"),
  msg("Customer signs", "tavo"),
  msg("Cutouts", "tavo"),
  msg("Date", "tavo"),
  msg("Day", "tavo"),
  msg("Days", "tavo"),
  msg("Days from now", "tavo"),
  msg("Default depth in", "tavo"),
  msg("Delay minutes", "tavo"),
  msg("Deliver to", "tavo"),
  msg("Deposit amount", "tavo"),
  msg("Deposit percent", "tavo"),
  msg("Depth in", "tavo"),
  msg("Description", "tavo"),
  msg("Details", "tavo"),
  msg("Discount amount", "tavo"),
  msg("Duration min", "tavo"),
  msg("Edge", "tavo"),
  msg("Email", "tavo"),
  msg("Enabled", "tavo"),
  msg("File name", "tavo"),
  msg("End", "tavo"),
  msg("End time", "tavo"),
  msg("Ends on", "tavo"),
  msg("Entry", "tavo"),
  msg("Equipment", "tavo"),
  msg("Es", "tavo"),
  msg("Every days", "tavo"),
  msg("Every job", "tavo"),
  msg("Every months", "tavo"),
  msg("Every visit", "tavo"),
  msg("Every weeks", "tavo"),
  msg("Expect", "tavo"),
  msg("Expected on", "tavo"),
  msg("Extra", "tavo"),
  msg("Field", "tavo"),
  msg("First date", "tavo"),
  msg("First name", "tavo"),
  msg("Font", "tavo"),
  msg("Footer", "tavo"),
  msg("Form", "tavo"),
  msg("Formula", "tavo"),
  msg("Formula target", "tavo"),
  msg("From", "tavo"),
  msg("From date", "tavo"),
  msg("Full name", "tavo"),
  msg("Gate code", "tavo"),
  msg("Grace days", "tavo"),
  msg("Guide", "tavo"),
  msg("Header", "tavo"),
  msg("Id", "tavo"),
  msg("Initials", "tavo"),
  msg("Installed on", "tavo"),
  msg("Instructions", "tavo"),
  msg("Insurer", "tavo"),
  msg("Invoice", "tavo"),
  msg("Invoice day", "tavo"),
  msg("Invoice schedule", "tavo"),
  msg("Invoice sections", "tavo"),
  msg("Is primary", "tavo"),
  msg("Item", "tavo"),
  msg("Items", "tavo"),
  msg("Job", "tavo"),
  msg("Jobs", "tavo"),
  msg("Keep", "tavo"),
  msg("Key", "tavo"),
  msg("Kind", "tavo"),
  msg("Label", "tavo"),
  msg("Last name", "tavo"),
  msg("Late fee", "tavo"),
  msg("Lead source", "tavo"),
  msg("Letterhead", "tavo"),
  msg("License", "tavo"),
  msg("Line", "tavo"),
  msg("Line service", "tavo"),
  msg("Line1", "tavo"),
  msg("Line2", "tavo"),
  msg("Lines", "tavo"),
  msg("List price", "tavo"),
  msg("Location", "tavo"),
  msg("Lockbox code", "tavo"),
  msg("Lost reason", "tavo"),
  msg("Lot size sqft", "tavo"),
  msg("Make", "tavo"),
  msg("Make default", "tavo"),
  msg("Marketing opt out", "tavo"),
  msg("Material keys", "tavo"),
  msg("Material prices", "tavo"),
  msg("Max rain pct", "tavo"),
  msg("Max temp f", "tavo"),
  msg("Max uses", "tavo"),
  msg("Max wind mph", "tavo"),
  msg("Measurement", "tavo"),
  msg("Memory", "tavo"),
  msg("Merge", "tavo"),
  msg("Message", "tavo"),
  msg("Method", "tavo"),
  msg("Min subtotal", "tavo"),
  msg("Min temp f", "tavo"),
  msg("Minimum charge", "tavo"),
  msg("Mode", "tavo"),
  msg("Model", "tavo"),
  msg("Name", "tavo"),
  msg("Next check", "tavo"),
  msg("Networks", "tavo"),
  msg("New clients only", "tavo"),
  msg("New price", "tavo"),
  msg("No late fee", "tavo"),
  msg("No visit days", "tavo"),
  msg("Note", "tavo"),
  msg("Notes", "tavo"),
  msg("Notify email", "tavo"),
  msg("Notify sms", "tavo"),
  msg("On day of month", "tavo"),
  msg("On days", "tavo"),
  msg("On weekday", "tavo"),
  msg("Once per client", "tavo"),
  msg("Op", "tavo"),
  msg("Option", "tavo"),
  msg("Option group", "tavo"),
  msg("Optional", "tavo"),
  msg("Options", "tavo"),
  msg("Order", "tavo"),
  msg("Order number", "tavo"),
  msg("Outline", "tavo"),
  msg("Page numbers", "tavo"),
  msg("Paid on", "tavo"),
  msg("Part", "tavo"),
  msg("Part number", "tavo"),
  msg("Parts", "tavo"),
  msg("Paused", "tavo"),
  msg("Paving work", "tavo"),
  msg("Payment terms days", "tavo"),
  msg("Permissions", "tavo"),
  msg("Phone", "tavo"),
  msg("Place", "tavo"),
  msg("Points", "tavo"),
  msg("Post", "tavo"),
  msg("Postal code", "tavo"),
  msg("Preview", "tavo"),
  msg("Price", "tavo"),
  msg("Price change", "tavo"),
  msg("Pricing", "tavo"),
  msg("Promo code", "tavo"),
  msg("Properties", "tavo"),
  msg("Property", "tavo"),
  msg("Quantity", "tavo"),
  msg("Questions", "tavo"),
  msg("Quote", "tavo"),
  msg("Quote valid days", "tavo"),
  msg("Rate", "tavo"),
  msg("Rate service", "tavo"),
  msg("Received on", "tavo"),
  msg("Recipients", "tavo"),
  msg("Recurring", "tavo"),
  msg("Recurring ending", "tavo"),
  msg("Ref", "tavo"),
  msg("Reference", "tavo"),
  msg("Region", "tavo"),
  msg("Repeat", "tavo"),
  msg("Request", "tavo"),
  msg("Required", "tavo"),
  msg("Requires dry hours", "tavo"),
  msg("Resume on", "tavo"),
  msg("Review", "tavo"),
  msg("Review opt out", "tavo"),
  msg("Role", "tavo"),
  msg("Roles", "tavo"),
  msg("Roof pitch", "tavo"),
  msg("Round", "tavo"),
  msg("Rule", "tavo"),
  msg("Rules", "tavo"),
  msg("Sales tax percent", "tavo"),
  msg("Save", "tavo"),
  msg("Scheduled at", "tavo"),
  msg("Searches the web", "tavo"),
  msg("Season months", "tavo"),
  msg("Section", "tavo"),
  msg("Sections", "tavo"),
  msg("Send", "tavo"),
  msg("Serial", "tavo"),
  msg("Service", "tavo"),
  msg("Service area zips", "tavo"),
  msg("Services", "tavo"),
  msg("Shift series", "tavo"),
  msg("Show insurer", "tavo"),
  msg("Show license", "tavo"),
  msg("Show to client", "tavo"),
  msg("Sign dates", "tavo"),
  msg("Skip weekends", "tavo"),
  msg("Slope", "tavo"),
  msg("Slug", "tavo"),
  msg("Sop page", "tavo"),
  msg("Source", "tavo"),
  msg("Start", "tavo"),
  msg("Start time", "tavo"),
  msg("Starts on", "tavo"),
  msg("Status", "tavo"),
  msg("Statuses", "tavo"),
  msg("Subject", "tavo"),
  msg("Supplier", "tavo"),
  msg("Tag", "tavo"),
  msg("Tagline", "tavo"),
  msg("Tags", "tavo"),
  msg("Tags any", "tavo"),
  msg("Tags none", "tavo"),
  msg("Tax exempt", "tavo"),
  msg("Tax exempt note", "tavo"),
  msg("Taxable", "tavo"),
  msg("Template", "tavo"),
  msg("Terms", "tavo"),
  msg("Text", "tavo"),
  msg("Time entry", "tavo"),
  msg("Time fixed", "tavo"),
  msg("Times", "tavo"),
  msg("Timezone", "tavo"),
  msg("Tip", "tavo"),
  msg("Title", "tavo"),
  msg("To", "tavo"),
  msg("To date", "tavo"),
  msg("Trigger", "tavo"),
  msg("Type", "tavo"),
  msg("Unit", "tavo"),
  msg("Unit cost", "tavo"),
  msg("Unit price", "tavo"),
  msg("Upcoming visits", "tavo"),
  msg("Updated at", "tavo"),
  msg("User", "tavo"),
  msg("Valid until", "tavo"),
  msg("Value", "tavo"),
  msg("Visit", "tavo"),
  msg("Warranty until", "tavo"),
  msg("Waste pct", "tavo"),
  msg("Website", "tavo"),
  msg("Week", "tavo"),
  msg("What it does", "tavo"),
  msg("When", "tavo"),
  msg("Who reads it", "tavo"),
  msg("With service", "tavo"),
  msg("Work", "tavo"),
  msg("Workdays", "tavo"),
  msg("Working hours", "tavo"),
  msg("Yes", "tavo"),
  msg("No", "tavo"),
  msg("And", "tavo"),
  msg("Goes to", "tavo"),
  msg("(none)", "tavo"),
];
