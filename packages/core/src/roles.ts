/**
 * Member roles, mirroring the public.member_role enum in Postgres. Every level but Subcontractor is
 * the team; a sub is an outsider who signs in to see their own jobs and paperwork, and nothing else
 * (docs/subcontractors-plan.md).
 */
import { msg } from "./i18n";

export const ROLES = ["owner", "admin", "office", "estimator", "crew_lead", "field_crew", "subcontractor"] as const;
export type Role = (typeof ROLES)[number];

/** Role groups used by API route guards. RLS in Postgres enforces the same rules. */
export const ADMINS: readonly Role[] = ["owner", "admin"];
export const OFFICE: readonly Role[] = ["owner", "admin", "office"];
export const SALES: readonly Role[] = ["owner", "admin", "office", "estimator"];
export const DISPATCH: readonly Role[] = ["owner", "admin", "office", "estimator", "crew_lead"];
/** The team: every level but Subcontractor. What "a member of the company" means (private.is_member). */
export const STAFF: readonly Role[] = ["owner", "admin", "office", "estimator", "crew_lead", "field_crew"];
/** Everyone on the team. */
export const EVERYONE: readonly Role[] = STAFF;
/** The team and subs: only for the few routes a sub uses (My day, their visits, push, their photo). */
export const WITH_SUBS: readonly Role[] = ROLES;

export const ROLE_LABELS: Record<Role, string> = {
  owner: msg("Owner"),
  admin: msg("Admin"),
  office: msg("Office"),
  estimator: msg("Estimator"),
  crew_lead: msg("Crew lead"),
  field_crew: msg("Field crew"),
  subcontractor: msg("Subcontractor"),
};

export const isRole = (value: unknown): value is Role => typeof value === "string" && (ROLES as readonly string[]).includes(value);
/** On the team (every level but Subcontractor). */
export const isStaff = (role: unknown): role is Role => typeof role === "string" && (STAFF as readonly string[]).includes(role);

/**
 * Areas a role can be given. A member's access level (above) decides which records they can reach;
 * a custom role can switch areas off within that level. Mirrors private.level_permissions() in
 * supabase/migrations, which enforces the same rules in the database.
 */
export const PERMISSIONS = [
  { key: "sales", group: msg("Sales and money"), label: msg("Quotes and sales"), hint: msg("Requests, quotes and the prices on them") },
  { key: "invoices", group: msg("Sales and money"), label: msg("Invoices and payments"), hint: msg("Send invoices, take payments and give refunds") },
  { key: "job_costs", group: msg("Sales and money"), label: msg("Job costs and profit"), hint: msg("What each job costs and makes, including people's pay rates") },
  { key: "reports", group: msg("Sales and money"), label: msg("Finance and metrics"), hint: msg("The Finance and Metrics pages: revenue, what's owed, how the business is doing") },
  { key: "schedule", group: msg("Jobs and crews"), label: msg("Schedule the whole team"), hint: msg("Put anyone on any visit. Without it, a crew lead plans only their own crew") },
  { key: "timesheets", group: msg("Jobs and crews"), label: msg("Approve timesheets"), hint: msg("Check and approve hours. A crew lead approves only their own crew's") },
  { key: "equipment", group: msg("Jobs and crews"), label: msg("Manage equipment and maintenance"), hint: msg("Add equipment, log maintenance and hand it out to crews. With Inventory, set up trucks' stock and restock levels") },
  { key: "subs", group: msg("Jobs and crews"), label: msg("Subcontractors, their paperwork and pay"), hint: msg("Offer subs jobs, keep their insurance on file and pay them") },
  { key: "marketing", group: msg("Growing the business"), label: msg("Marketing"), hint: msg("Campaigns, reviews, postcards, the website and social posts") },
  { key: "automations", group: msg("Growing the business"), label: msg("Automations"), hint: msg("Rules that run on their own, like follow-up texts and review requests") },
  { key: "hiring", group: msg("Growing the business"), label: msg("Job applicants and hiring"), hint: msg("The careers page and the people who apply") },
  { key: "settings", group: msg("Running the business"), label: msg("Business setup"), hint: msg("Price list, packages, checklists, crews and booking forms") },
  { key: "kb_edit", group: msg("Running the business"), label: msg("Write and edit guides"), hint: msg("The team's how-to guides and job descriptions") },
  { key: "team", group: msg("Running the business"), label: msg("Manage people and roles"), hint: msg("Invite people, change their roles and pay, and reset their passwords") },
  { key: "apps", group: msg("Running the business"), label: msg("Connect apps"), hint: msg("Stripe, email, texting, Google and the other connections") },
] as const;
export type Permission = (typeof PERMISSIONS)[number]["key"];

const ALL: Permission[] = PERMISSIONS.map((p) => p.key);
export const LEVEL_PERMISSIONS: Record<Role, readonly Permission[]> = {
  owner: ALL,
  admin: ALL,
  office: ALL.filter((p) => p !== "team" && p !== "apps"),
  estimator: ["sales", "schedule", "equipment"],
  // A crew lead always runs their own crew; "schedule" extends that to every crew.
  crew_lead: ["schedule", "timesheets", "equipment"],
  field_crew: [],
  // A sub reaches their own visits and paperwork through their level alone, never an area.
  subcontractor: [],
};

/** What each access level can reach, in a few words, for picking a level. */
export const LEVEL_SUMMARY: Record<Role, string> = {
  owner: msg("Everything, including billing and ownership"),
  admin: msg("Everything"),
  office: msg("All clients, jobs and money"),
  estimator: msg("Clients, requests, quotes and the schedule. No invoices"),
  crew_lead: msg("Schedules and staffs their own crew, sees its time. Sees the whole schedule. No prices"),
  field_crew: msg("Only their own visits and time. No prices"),
  subcontractor: msg("Only their own jobs, their price on each, and their paperwork. A client's phone and email only if you allow it"),
};

export const isPermission = (value: unknown): value is Permission => typeof value === "string" && (ALL as string[]).includes(value);

/** Effective areas for a member: their custom role's list, or everything their level allows. */
export function memberPermissions(role: Role, customPermissions?: readonly string[] | null): Permission[] {
  const allowed = LEVEL_PERMISSIONS[role];
  return customPermissions ? allowed.filter((p) => customPermissions.includes(p)) : [...allowed];
}

/**
 * Who is shown people's pay rates: the office with Job costs and profit (Pay, job costing), and the
 * owner or an admin who manages people, since they set the rates (Settings → People; the database
 * lets them, memberships' policies). Nobody else: GET /api/team leaves the rates out for them.
 */
export function seesPayRates(role: string, permissions: readonly string[]): boolean {
  if (role === "owner") return true;
  return (OFFICE as readonly string[]).includes(role) && (permissions.includes("job_costs") || ((ADMINS as readonly string[]).includes(role) && permissions.includes("team")));
}

/** Who sees a client's invoices and payments: the office with Invoices and payments (the database's rule for them). */
export function seesInvoices(role: string, permissions: readonly string[]): boolean {
  return (OFFICE as readonly string[]).includes(role) && permissions.includes("invoices");
}

/** The areas behind the Stripe key, the company's email (Apps or Settings) and the team. */
export const ADMIN_AREAS: readonly Permission[] = ["apps", "settings", "team"];

/**
 * Admin-level access: an owner, or an admin whose areas (their custom role's, or all of them)
 * include one of ADMIN_AREAS, so they could switch Stripe or make more admins. Giving it asks for
 * the giver's password (POST /api/team/invite, PATCH /api/team/:userId/access, /api/team/roles); the
 * database refuses it from the browser (private.admin_level, the admin_grants migration).
 */
export function adminLevel(role: string, customPermissions?: readonly string[] | null): boolean {
  return isRole(role) && ADMINS.includes(role) && memberPermissions(role, customPermissions).some((p) => ADMIN_AREAS.includes(p));
}

/**
 * Who may make a password reset link for whom (Settings → People): only for someone strictly below
 * them, so nobody can take over an account with as much access as their own. The owner: everyone
 * but other owners. An admin: people below admin. Never for a sub, who signs in with a link from
 * their page under Subs. The API enforces it (apps/api/src/routes/recovery.ts).
 */
export function canMakeResetLink(requester: Role, target: Role): boolean {
  if (target === "subcontractor") return false;
  if (requester === "owner") return target !== "owner";
  if (requester === "admin") return target !== "owner" && target !== "admin";
  return false;
}
