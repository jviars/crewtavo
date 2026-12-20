/**
 * The sections of Settings each person sees, grouped the way people look for things (and where
 * Jobber puts them): you, the business, quotes and invoices, scheduling, talking to clients, the team,
 * what it connects to, and about (where it's hosted, and its terms). Search (the command palette) lists the same ones, with the words people type when
 * they're looking for them, Jobber's too.
 */
import { featureOn } from "@/components/shell/nav";
import type { IconName } from "@/components/ui/Icon";
import { msg, t } from "@/lib/i18n";
import { can, hasRole, isSub, type Session } from "@/lib/session";

export type SettingsTab = "profile" | "booking-link" | "company" | "payments" | "schedule" | "address" | "hosting" | "storage" | "team" | "roles" | "crews" | "zones" | "sales-areas" | "prices" | "memberships" | "templates" | "contracts" | "checklists" | "custom-fields" | "client-notifications" | "email" | "calendars" | "assistants" | "api" | "maps" | "data" | "license" | "weather";
export type SettingsItem = { label: string; icon: IconName; keywords: string } & ({ tab: SettingsTab } | { to: string });

export function settingsGroups(session: Session): Array<{ title: string; items: SettingsItem[] }> {
  const isAdmin = hasRole(session, "admin");
  const isOffice = hasRole(session, "admin", "office");
  const managesTeam = isAdmin && can(session, "team");
  const managesSettings = isOffice && can(session, "settings");
  const canSell = hasRole(session, "admin", "office", "estimator");
  const sellsPackages = canSell && can(session, "sales");
  const managesEmail = isAdmin && (can(session, "apps") || can(session, "settings"));
  const connectsApps = isAdmin && can(session, "apps");
  const profile: SettingsItem = { tab: "profile", label: msg("Profile"), icon: "user", keywords: "my account name photo picture avatar password phone notifications theme dark mode appearance language idioma español spanish spare keys recovery calendar feed directions maps app measure map default imagery" };
  // A sub's settings are their own profile and notifications.
  if (isSub(session)) return [{ title: msg("You"), items: [profile] }];

  const groups: Array<{ title: string; items: Array<SettingsItem | false | undefined> }> = [
    {
      title: msg("You"),
      items: [
        profile,
        // Your own link for anyone to book time with you (routes/meetings.ts LINK_ROLES): not field crew.
        hasRole(session, "admin", "office", "estimator", "crew_lead") && { tab: "booking-link", label: t("Booking link"), icon: "link", keywords: "booking link book a time with me my calendar appointments meeting scheduling link calendly appointment page share my availability free times" },
      ],
    },
    {
      title: t("Business"),
      items: [
        isAdmin && { tab: "company", label: t("Company"), icon: "home", keywords: "business name address phone email website brand color client hub crew photos faces sales tax time zone workday hours quotes valid invoice due attach pdf invoice email attachment email template message subject line items jobs last visit finished mark work complete requires invoicing numbering next number invoice number quote number job number starting number" },
        // Autopay's terms, timing and cap, and the cards brought in from Stripe: for the people who look after money.
        isAdmin && can(session, "invoices") && { tab: "payments", label: t("Payments"), icon: "card", keywords: "payments autopay automatic charge card on file saved card bank receipts tips tip stripe limit cap terms refund" },
        session.role === "owner" && { tab: "data", label: t("Your data"), icon: "download", keywords: "export download backup all data everything spreadsheet spreadsheets csv excel google sheets zip copy move switch leave another app crm jobber housecall pro usage reports error reports errors sentry anonymous analytics telemetry privacy" },
      ],
    },
    {
      title: msg("Quotes and invoices"),
      items: [
        canSell && { tab: "prices", label: t("Price list"), icon: "list", keywords: "services products prices rates costs catalog formulas materials import products & services" },
        managesSettings && { tab: "memberships", label: t("Memberships"), icon: "star", keywords: "memberships plans service plans service agreements maintenance agreements club members member pricing member discount program subscription yearly annual monthly renew renewal lawn program tune-up" },
        // Roofing → Packages with Roofing installed, as roofing/data.ts packagesPath (not imported: it brings the presets into search).
        sellsPackages && { to: featureOn(session.company?.settings, "roofing_app") ? "/roofing/packages" : "/packages", label: t("Packages"), icon: "package", keywords: "packages bundles tiers good better best options choices pictures photos highlights warranty sell offer roof systems" },
        managesSettings && { tab: "templates", label: t("Document style"), icon: "palette", keywords: "estimate template quote proposal invoice template letterhead logo color font lettering terms warranty signature signatures license insurance insurer footer print pdf paper look" },
        managesSettings && { tab: "contracts", label: t("Contract terms"), icon: "file", keywords: "contract builder terms and conditions clauses sections disclaimers fine print agreement warranty payment right to cancel liens permits initials fill-ins legal attorney" },
        managesSettings && { tab: "custom-fields", label: t("Custom fields"), icon: "table", keywords: "custom fields extra fields your own fields gate code permit number unit model clients properties jobs quotes invoices" },
      ],
    },
    {
      title: msg("Scheduling"),
      items: [
        isAdmin && { tab: "schedule", label: t("Schedule and routes"), icon: "navigation", keywords: "routes route optimize organize order stops lawn mowing drive time driving speed shop automatic time steps 5 minutes 15 minutes precision calendar snap" },
        // Changed by the people who change the price list and checklists (set_weather_rules).
        managesSettings && { tab: "weather", label: t("Weather rules"), icon: "sun", keywords: "weather rain wind temperature hold forecast cold heat dry time sealcoat asphalt" },
        isAdmin && { tab: "maps", label: t("Maps"), icon: "map", keywords: "imagery satellite aerial google esri measure key api cloud default map" },
      ],
    },
    {
      title: t("Client communication"),
      items: [
        managesSettings && { to: "/booking", label: t("Online booking"), icon: "globe", keywords: "booking form request form website embed intake" },
        // The same people as Automations, since each switch is one of its rules.
        isOffice && can(session, "automations") && { tab: "client-notifications", label: t("Client notifications"), icon: "bell", keywords: "reminders follow-ups notifications visit booked moved rescheduled cancelled confirmation reminder assessment on my way quote invoice past due review job follow-up emails texts" },
        managesEmail && { tab: "email", label: t("Email"), icon: "mail", keywords: "smtp outgoing mail sender gmail outlook mailbox" },
      ],
    },
    {
      title: t("Team"),
      items: [
        managesTeam && { tab: "team", label: t("People"), icon: "users", keywords: "team members staff employees invite users photos pictures" },
        managesTeam && { tab: "roles", label: t("Roles"), icon: "lock", keywords: "permissions access levels custom roles" },
        managesSettings && { tab: "crews", label: t("Crews"), icon: "clients", keywords: "teams groups" },
        managesSettings && { tab: "zones", label: t("Zones and skills"), icon: "map", keywords: "zones territories service areas zip codes postal codes routing dispatch skills certifications licenses qualifications capacity who can do what where crews work" },
        managesSettings && { tab: "sales-areas", label: t("Sales areas"), icon: "pin", keywords: "sales areas territories territory zip codes postal codes assign leads requests automatically salesperson salesman estimator who gets which lead round robin" },
        managesSettings && { tab: "checklists", label: t("Checklists"), icon: "clipboard", keywords: "forms inspections job checklist job forms" },
      ],
    },
    {
      title: msg("Automate and connect"),
      items: [
        connectsApps && { tab: "calendars", label: t("Calendars"), icon: "calendar", keywords: "google calendar outlook apple ics calendar file import sync" },
        { tab: "assistants", label: msg("AI assistants"), icon: "sparkle", keywords: "claude chatgpt mcp connector ai assistant access permissions read only full access" },
        // Keys and webhooks are the business's connections out, as apps are: whoever connects apps.
        connectsApps && { tab: "api", label: msg("API and webhooks"), icon: "code", keywords: "api keys key token bearer webhooks webhook zapier zap make integromat n8n pipedream integrations developers rest http json events signing secret" },
        isOffice && can(session, "automations") && { to: "/automations", label: t("Automations"), icon: "bolt", keywords: "rules reminders follow ups workflows" },
      ],
    },
    {
      // Where this Crewtavo runs (its files, its own domain, its server), then its terms.
      title: msg("About"),
      items: [
        // Every Crewtavo has files, on Railway or not.
        isAdmin && can(session, "settings") && { tab: "storage", label: t("Storage"), icon: "hardDrive", keywords: "self-hosting storage space room disk files photos uploads limit quota full gb tb volume bucket who's using usage per person role trash" },
        isAdmin && session.config.singleCompany && { tab: "address", label: t("Web address"), icon: "globe", keywords: "self-hosting domain url custom domain cloudflare railway link" },
        isAdmin && session.config.singleCompany && session.config.platform === "railway" && { tab: "hosting", label: t("Hosting"), icon: "cloud", keywords: "self-hosting railway cost costs bill billing usage plan hobby pro trial credit card limit upgrade memory cpu disk storage server" },
        { tab: "license", label: msg("Terms and license"), icon: "file", keywords: "terms license agpl open source source code version updates about" },
      ],
    },
  ];
  return groups.map((g) => ({ title: g.title, items: g.items.filter((i): i is SettingsItem => Boolean(i)) })).filter((g) => g.items.length);
}
