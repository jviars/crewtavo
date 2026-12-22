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
