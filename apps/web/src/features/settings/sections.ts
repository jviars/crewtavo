/**
 * The sections of Settings each person sees, in the groups people look for them in: you, the
 * business, sales, the work, the team, clients, what it connects to, and this Crewtavo (where it
 * runs, and its terms). Search (the rail's, the home's, the command palette's) lists the same ones,
 * with the words people type when they're looking for them, Jobber's too, and the single settings
 * inside them (SETTINGS_FIELDS) it can open a page at.
 *
 * Company's tax, numbering, invoice email, jobs, workday and time clock have pages of their own
 * since December 2026, and Profile's notifications: an old link to one of them opens its new page
 * (movedTab).
 */
import { featureOn } from "@/components/shell/nav";
import type { IconName } from "@/components/ui/Icon";
import { msg } from "@/lib/i18n";
import { can, hasRole, isSub, type Session } from "@/lib/session";
import { chatOn } from "../chat/data";

export type SettingsTab =
  | "profile" | "notifications" | "booking-link"
  | "company" | "payments" | "custom-fields" | "data"
  | "quotes-invoices" | "prices" | "memberships" | "templates" | "contracts" | "sales-areas"
  | "jobs" | "workday" | "schedule" | "weather" | "checklists"
  | "team" | "roles" | "crews" | "zones"
  | "client-notifications" | "email"
  | "calendars" | "maps" | "assistants" | "api"
  | "storage" | "address" | "hosting" | "license";
export type SettingsItem = { label: string; icon: IconName; keywords: string } & ({ tab: SettingsTab } | { to: string });
export type SettingsGroup = { title: string; items: SettingsItem[] };

export function settingsGroups(session: Session): SettingsGroup[] {
  const isAdmin = hasRole(session, "admin");
  const isOffice = hasRole(session, "admin", "office");
  const managesTeam = isAdmin && can(session, "team");
  const managesSettings = isOffice && can(session, "settings");
  const canSell = hasRole(session, "admin", "office", "estimator");
  const sellsPackages = canSell && can(session, "sales");
  const managesEmail = isAdmin && (can(session, "apps") || can(session, "settings"));
  const connectsApps = isAdmin && can(session, "apps");
  const profile: SettingsItem = { tab: "profile", label: msg("Profile"), icon: "user", keywords: "my account name photo picture avatar password phone theme dark mode appearance language idioma español spanish spare keys key file recovery calendar feed directions maps app measure map default imagery signature" };
  // A sub's settings are their own profile, with their notifications on it.
  if (isSub(session)) return [{ title: msg("You"), items: [profile] }];

  const groups: Array<{ title: string; items: Array<SettingsItem | false | undefined> }> = [
    {
      title: msg("You"),
      items: [
        profile,
        { tab: "notifications", label: msg("Notifications"), icon: "bell", keywords: "notifications alerts bell push phone email text quiet hours do not disturb chat mentions messages what reaches me" },
        // Your own link for anyone to book time with you (routes/meetings.ts LINK_ROLES): not field crew.
        hasRole(session, "admin", "office", "estimator", "crew_lead") && { tab: "booking-link", label: msg("Booking link"), icon: "link", keywords: "booking link book a time with me my calendar appointments meeting scheduling link calendly appointment page share my availability free times" },
      ],
    },
    {
      // Company and the pages split from it save through merge_company_settings: owners and admins.
      title: msg("Business"),
      items: [
        isAdmin && { tab: "company", label: msg("Company"), icon: "home", keywords: "business name address shop address phone email website privacy policy trade logo brand color client hub crew photos faces country time zone currency language clients' language" },
        // Autopay's terms, timing and cap, tips, payments on site and scheduled payments: for the people who look after money.
        isAdmin && can(session, "invoices") && { tab: "payments", label: msg("Payments"), icon: "card", keywords: "payments autopay automatic charge card on file saved card bank receipts tips tip gratuity stripe limit cap terms refund on site cash check field payments scheduled payments payment schedule deposit" },
        managesSettings && { tab: "custom-fields", label: msg("Custom fields"), icon: "table", keywords: "custom fields extra fields your own fields gate code permit number unit model clients properties jobs quotes invoices" },
        session.role === "owner" && { tab: "data", label: msg("Your data"), icon: "download", keywords: "export download backup all data everything spreadsheet spreadsheets csv excel google sheets zip copy move switch leave another app crm jobber housecall pro import usage reports error reports errors sentry anonymous analytics telemetry privacy" },
      ],
    },
    {
      title: msg("Sales"),
      items: [
        isAdmin && { tab: "quotes-invoices", label: msg("Quotes and invoices"), icon: "receipt", keywords: "sales tax vat gst hst tax name tax number quotes valid expire invoice due payment terms net 30 due on receipt minimum charge late fee attach pdf invoice email attachment email template message subject numbering next number invoice number quote number job number starting number quote alerts big quotes draft quotes ai drafts" },
        canSell && { tab: "prices", label: msg("Price list"), icon: "list", keywords: "services products prices rates costs catalog formulas materials import products & services" },
        // Roofing → Packages with Roofing installed, as roofing/data.ts packagesPath (not imported: it brings the presets into search).
        sellsPackages && { to: featureOn(session.company?.settings, "roofing_app") ? "/roofing/packages" : "/packages", label: msg("Packages"), icon: "package", keywords: "packages bundles tiers good better best options choices pictures photos highlights warranty sell offer roof systems" },
        managesSettings && { tab: "memberships", label: msg("Memberships"), icon: "star", keywords: "memberships plans service plans service agreements maintenance agreements club members member pricing member discount program subscription yearly annual monthly renew renewal lawn program tune-up" },
        managesSettings && { tab: "templates", label: msg("Document style"), icon: "palette", keywords: "estimate template quote proposal invoice template letterhead logo color font lettering terms warranty signature signatures license insurance insurer footer print pdf paper look" },
        managesSettings && { tab: "contracts", label: msg("Contract terms"), icon: "file", keywords: "contract builder terms and conditions clauses sections disclaimers fine print agreement warranty payment right to cancel liens permits initials fill-ins legal attorney" },
        managesSettings && { tab: "sales-areas", label: msg("Sales areas"), icon: "pin", keywords: "sales areas territories territory zip codes postal codes assign leads requests automatically salesperson salesman estimator who gets which lead round robin" },
      ],
    },
    {
      title: msg("Work"),
      items: [
        isAdmin && { tab: "jobs", label: msg("Jobs and costing"), icon: "job", keywords: "jobs last visit finished mark work complete requires invoicing job costing profit margin alert below margin receipts read receipts supplier invoices ai expenses" },
        isAdmin && { tab: "workday", label: msg("Workday and time clock"), icon: "clock", keywords: "workday hours working hours start end workdays days of the week arrival window time clock clock in clock out breaks lunch paid unpaid geofence at the property gps location mileage reimbursement irs rate" },
        isAdmin && { tab: "schedule", label: msg("Schedule and routes"), icon: "navigation", keywords: "routes route optimize organize order stops lawn mowing drive time driving speed shop automatic time steps 5 minutes 15 minutes precision calendar snap" },
        // Changed by the people who change the price list and checklists (set_weather_rules).
        managesSettings && { tab: "weather", label: msg("Weather rules"), icon: "sun", keywords: "weather rain wind temperature hold forecast cold heat dry time sealcoat asphalt" },
        managesSettings && { tab: "checklists", label: msg("Checklists"), icon: "clipboard", keywords: "forms inspections job checklist job forms" },
      ],
    },
    {
      title: msg("Team"),
      items: [
        managesTeam && { tab: "team", label: msg("People"), icon: "users", keywords: "team members staff employees invite users photos pictures" },
        managesTeam && { tab: "roles", label: msg("Roles"), icon: "lock", keywords: "permissions access levels custom roles" },
        managesSettings && { tab: "crews", label: msg("Crews"), icon: "clients", keywords: "teams groups" },
        managesSettings && { tab: "zones", label: msg("Zones and skills"), icon: "map", keywords: "zones territories service areas zip codes postal codes routing dispatch skills certifications licenses qualifications capacity who can do what where crews work" },
      ],
    },
    {
      title: msg("Clients"),
      items: [
        // The same people as Automations, since each switch is one of its rules.
        isOffice && can(session, "automations") && { tab: "client-notifications", label: msg("Client notifications"), icon: "bell", keywords: "reminders follow-ups notifications visit booked moved rescheduled cancelled confirmation reminder assessment on my way quote invoice past due review job follow-up emails texts" },
        managesEmail && { tab: "email", label: msg("Email"), icon: "mail", keywords: "smtp outgoing mail sender gmail outlook mailbox" },
        managesSettings && { to: "/booking", label: msg("Online booking"), icon: "globe", keywords: "booking form request form website embed intake" },
      ],
    },
    {
      title: msg("Connections"),
      items: [
        connectsApps && { tab: "calendars", label: msg("Calendars"), icon: "calendar", keywords: "google calendar outlook apple ics calendar file import sync" },
        isAdmin && { tab: "maps", label: msg("Maps"), icon: "map", keywords: "imagery satellite aerial google esri measure key api cloud default map" },
        { tab: "assistants", label: msg("AI assistants"), icon: "sparkle", keywords: "claude chatgpt mcp connector ai assistant access permissions read only full access" },
        // Keys and webhooks are the business's connections out, as apps are: whoever connects apps.
        connectsApps && { tab: "api", label: msg("API and webhooks"), icon: "code", keywords: "api keys key token bearer webhooks webhook zapier zap make integromat n8n pipedream integrations developers rest http json events signing secret" },
        isOffice && can(session, "automations") && { to: "/automations", label: msg("Automations"), icon: "bolt", keywords: "rules reminders follow ups workflows" },
      ],
    },
    {
      // Where this Crewtavo runs (its files, its own domain, its server), then its terms.
      title: msg("This Crewtavo"),
      items: [
        // Every Crewtavo has files, on Railway or not.
        isAdmin && can(session, "settings") && { tab: "storage", label: msg("Storage"), icon: "hardDrive", keywords: "self-hosting storage space room disk files photos uploads limit quota full gb tb volume bucket who's using usage per person role trash" },
        isAdmin && session.config.singleCompany && { tab: "address", label: msg("Web address"), icon: "globe", keywords: "self-hosting domain url custom domain cloudflare railway link" },
        isAdmin && session.config.singleCompany && session.config.platform === "railway" && { tab: "hosting", label: msg("Hosting"), icon: "cloud", keywords: "self-hosting railway cost costs bill billing usage plan hobby pro trial credit card limit upgrade memory cpu disk storage server" },
        { tab: "license", label: msg("Terms and license"), icon: "file", keywords: "terms license agpl open source source code version updates about" },
      ],
    },
  ];
  return groups.map((g) => ({ title: g.title, items: g.items.filter((i): i is SettingsItem => Boolean(i)) })).filter((g) => g.items.length);
}

/**
 * The parts of Company and Profile that moved to pages of their own, by the id they're found at:
 * an old link (a bookmark, a guide, an email) to ?tab=company#numbering opens Quotes and invoices
 * at Numbering. The ids are the ones the parts carry on their new pages.
 */
const MOVED: Record<string, SettingsTab> = {
  "company#tax": "quotes-invoices",
  "company#billing": "quotes-invoices",
  "company#numbering": "quotes-invoices",
  "company#quote-alerts": "quotes-invoices",
  "company#invoice-email": "quotes-invoices",
  "company#tips": "payments",
  "company#on-site": "payments",
  "company#scheduled-payments": "payments",
  "company#jobs": "jobs",
  "company#job-costing": "jobs",
  "company#receipts": "jobs",
  "company#workday": "workday",
  "company#time-clock": "workday",
  "profile#notifications": "notifications",
  "profile#chat-notifications": "notifications",
};

/** The page a moved part is on now (see MOVED), for ?tab= and its #id; null when it didn't move. */
export function movedTab(tab: string | null, hash: string): SettingsTab | null {
  const id = hash.replace(/^#/, "");
  return tab && id ? (MOVED[`${tab}#${id}`] ?? null) : null;
}

/**
 * Single settings a search finds inside the pages: Settings' search lists them under Settings,
 * each opening its page at its part (the id there). Only those on pages the person sees are listed.
 */
export interface SettingsField {
  tab: SettingsTab; part: string; label: string; id: string; keywords: string;
  /** Drawn only when this is true for the person (Team chat's part, only while chat is on). */
  when?: (session: Session) => boolean;
}
export const SETTINGS_FIELDS: SettingsField[] = [
  { tab: "company", part: msg("Company"), label: msg("Business name"), id: "details", keywords: "name company trade phone website" },
  { tab: "company", part: msg("Company"), label: msg("Privacy policy link"), id: "details", keywords: "privacy policy gdpr" },
  { tab: "company", part: msg("How you look to clients"), label: msg("Logo"), id: "look", keywords: "logo picture image brand" },
  { tab: "company", part: msg("How you look to clients"), label: msg("Brand color"), id: "look", keywords: "color colour brand" },
  { tab: "company", part: msg("How you look to clients"), label: msg("Crew photos in the Client Hub"), id: "look", keywords: "crew photos faces client hub" },
  { tab: "company", part: msg("Company"), label: msg("Shop address"), id: "shop", keywords: "shop address depot yard office street postal" },
  { tab: "company", part: msg("Region and money"), label: msg("Time zone"), id: "region", keywords: "time zone timezone" },
  { tab: "company", part: msg("Region and money"), label: msg("Currency"), id: "region", keywords: "currency money dollars" },
  { tab: "company", part: msg("Region and money"), label: msg("Clients' language"), id: "region", keywords: "language spanish español idioma clients" },
  { tab: "quotes-invoices", part: msg("Tax"), label: msg("Sales tax"), id: "tax", keywords: "tax rate vat gst hst percent" },
  { tab: "quotes-invoices", part: msg("Tax"), label: msg("Tax number"), id: "tax", keywords: "tax number vat number registration" },
  { tab: "quotes-invoices", part: msg("Invoices and quotes"), label: msg("Invoice due after"), id: "billing", keywords: "payment terms net due date due on receipt" },
  { tab: "quotes-invoices", part: msg("Invoices and quotes"), label: msg("Quotes valid for"), id: "billing", keywords: "quote expiry expires valid days" },
  { tab: "quotes-invoices", part: msg("Invoices and quotes"), label: msg("Minimum charge"), id: "billing", keywords: "minimum charge trip charge smallest invoice" },
  { tab: "quotes-invoices", part: msg("Invoices and quotes"), label: msg("Late fee"), id: "billing", keywords: "late fee overdue past due interest penalty" },
  { tab: "quotes-invoices", part: msg("Invoices and quotes"), label: msg("Attach the invoice as a PDF"), id: "billing", keywords: "pdf attachment attach invoice email" },
  { tab: "quotes-invoices", part: msg("Quote alerts and drafts"), label: msg("Tell me about quotes over"), id: "quote-alerts", keywords: "big quotes alert large quote notify" },
  { tab: "quotes-invoices", part: msg("Quote alerts and drafts"), label: msg("Draft quotes with AI"), id: "quote-alerts", keywords: "ai draft claude openai automatic quote" },
  { tab: "quotes-invoices", part: msg("Numbering"), label: msg("Next invoice number"), id: "numbering", keywords: "numbering next number invoice number quote number job number request number start" },
  { tab: "quotes-invoices", part: msg("Invoice email"), label: msg("Invoice email"), id: "invoice-email", keywords: "invoice email subject message template words" },
  { tab: "payments", part: msg("Payments"), label: msg("Tips"), id: "tips", keywords: "tips tip gratuity" },
  { tab: "payments", part: msg("Payments"), label: msg("Who takes payments on site"), id: "on-site", keywords: "on site field payments cash check crew collect" },
  { tab: "payments", part: msg("Payments"), label: msg("Send scheduled payments by themselves"), id: "scheduled-payments", keywords: "payment schedule deposit installments progress payments" },
  { tab: "jobs", part: msg("Jobs"), label: msg("Mark work complete after the last visit"), id: "jobs", keywords: "complete finished requires invoicing last visit" },
  { tab: "jobs", part: msg("Job costing"), label: msg("Profit margin alert"), id: "job-costing", keywords: "profit margin alert below costing" },
  { tab: "jobs", part: msg("Receipts"), label: msg("Read receipts with AI"), id: "receipts", keywords: "receipts supplier invoices expenses ai read" },
  { tab: "workday", part: msg("Workday"), label: msg("Workday hours"), id: "workday", keywords: "hours start end working hours" },
  { tab: "workday", part: msg("Workday"), label: msg("Workdays"), id: "workday", keywords: "days week weekend saturday sunday" },
  { tab: "workday", part: msg("Workday"), label: msg("Arrival window"), id: "workday", keywords: "arrival window between eta" },
  { tab: "workday", part: msg("Time clock"), label: msg("How the clock works"), id: "time-clock", keywords: "time clock clock in clock out timesheets" },
  { tab: "workday", part: msg("Time clock"), label: msg("Breaks"), id: "time-clock", keywords: "breaks lunch paid unpaid" },
  { tab: "workday", part: msg("Time clock"), label: msg("At the property"), id: "time-clock", keywords: "geofence gps location property distance" },
  { tab: "workday", part: msg("Time clock"), label: msg("Pay mileage back with pay"), id: "time-clock", keywords: "mileage reimbursement miles irs rate" },
  { tab: "profile", part: msg("Profile"), label: msg("Password"), id: "password", keywords: "password change reset sign in" },
  { tab: "profile", part: msg("Profile"), label: msg("Appearance"), id: "appearance", keywords: "dark mode light theme appearance" },
  { tab: "profile", part: msg("Profile"), label: msg("Calendar feed"), id: "calendar-feed", keywords: "calendar feed ics subscribe google apple outlook" },
  { tab: "notifications", part: msg("Notifications"), label: msg("Team chat"), id: "chat-notifications", keywords: "chat mentions messages quiet hours", when: chatOn },
];

/** What a search's words find among the sections and the settings in them, each word anywhere in its name or its words. */
/** The single settings this person can be taken to: on a page they see, and drawn for them. */
export function settingsFields(groups: SettingsGroup[], session: Session): SettingsField[] {
  const tabs = new Set(groups.flatMap((g) => g.items.flatMap((i) => ("tab" in i ? [i.tab] : []))));
  return SETTINGS_FIELDS.filter((f) => tabs.has(f.tab) && (!f.when || f.when(session)));
}

export function searchSettings(groups: SettingsGroup[], session: Session, query: string, translate: (text: string) => string): { pages: SettingsItem[]; fields: SettingsField[] } {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return { pages: [], fields: [] };
  const has = (text: string) => words.every((w) => text.toLowerCase().includes(w));
  const pages = groups.flatMap((g) => g.items).filter((i) => has(`${translate(i.label)} ${i.label} ${i.keywords}`));
  const fields = settingsFields(groups, session).filter((f) => has(`${translate(f.label)} ${f.label} ${translate(f.part)} ${f.keywords}`));
  return { pages, fields };
}
