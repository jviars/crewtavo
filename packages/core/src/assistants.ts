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
