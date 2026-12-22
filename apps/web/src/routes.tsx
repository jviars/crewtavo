import { Suspense, useEffect, useState, type ComponentType } from "react";
import { Navigate, Outlet, useLocation, type RouteObject } from "react-router-dom";
// The styles of the screens that download when shown here (signing in, the license, Railway's web
// address, Home) stay in the first stylesheet, before the app's own (styles/), where they've always
// been. Loaded with their screens they'd come after it, and win where a rule of theirs and one of
// the app's set the same thing on the same element.
import "@/features/auth/auth.module.css";
import "@/features/legal/legal.module.css";
import "@/features/settings/WebAddressSettings.module.css";
import "@/features/home/Home.module.css";
import "@/features/settings/Prefs.module.css";
import "@/features/home/WorkflowStrip.module.css";
import { RouteError } from "@/components/shell/RouteError";
import { InboxSkeleton, Loading, SectionSkeleton, ShellSkeleton, Skeleton, StatsSkeleton } from "@/components/ui/Skeleton";
import { NotFound } from "@/features/placeholder/ScreenPlaceholder";
import { deferred, loadable, type ComponentName } from "@/lib/deferred";
import { fetchAhead, spanishLoad } from "@/lib/spanish";
import { opensOnMyDay } from "@/lib/landing";
import { isSub, SessionProvider, useSession } from "@/lib/session";

type Loader = () => Promise<Record<string, unknown>>;

/**
 * Screens download when first opened; after sign-in the ones a person's navigation leads to are
 * fetched in the background (prefetchScreens). Home too: the pages clients open never need it.
 */
const screens = {
  home: loadable(spanishLoad("home", () => import("@/features/home/HomePage"))),
  schedule: spanishLoad("schedule", () => import("@/features/schedule/SchedulePage")),
  settings: spanishLoad("settings", () => import("@/features/settings/SettingsPage")),
  booking: spanishLoad("booking", () => import("@/features/booking/BookingAdminPage")),
  pipeline: spanishLoad("pipeline", () => import("@/features/pipeline/PipelinePage")),
  messages: spanishLoad("messages", () => import("@/features/messages/MessagesPage")),
  chat: spanishLoad("chat", () => import("@/features/chat/ChatPage")),
  chatSettings: spanishLoad("chatSettings", () => import("@/features/chat/ChatSettingsPage")),
  assistant: spanishLoad("assistant", () => import("@/features/assistant/AssistantPage")),
  assistantSheet: spanishLoad("assistantSheet", () => import("@/features/assistant/SheetPage")),
  assistantBoards: spanishLoad("assistantBoards", () => import("@/features/assistant/BoardsPage")),
  bots: spanishLoad("bots", () => import("@/features/assistant/BotsPage")),
  assistantBoard: spanishLoad("assistantBoard", () => import("@/features/assistant/BoardPage")),
  website: spanishLoad("website", () => import("@/features/website/WebsitePage")),
  timesheets: spanishLoad("timesheets", () => import("@/features/timesheets/TimesheetsPage")),
  finance: spanishLoad("finance", () => import("@/features/finance/FinancePage")),
  metrics: spanishLoad("metrics", () => import("@/features/metrics/MetricsPage")),
  field: spanishLoad("field", () => import("@/features/field/FieldTodayPage")),
  fieldVisit: spanishLoad("fieldVisit", () => import("@/features/field/FieldVisitPage")),
  myPaperwork: spanishLoad("myPaperwork", () => import("@/features/field/MyPaperworkPage")),
  myJobs: spanishLoad("myJobs", () => import("@/features/field/MyJobsPage")),
  kb: spanishLoad("kb", () => import("@/features/kb/KnowledgeBasePage")),
  sop: spanishLoad("sop", () => import("@/features/kb/SopPage")),
  sopEditor: spanishLoad("sopEditor", () => import("@/features/kb/SopEditorPage")),
  kbInsights: spanishLoad("kbInsights", () => import("@/features/kb/InsightsPage")),
  apps: spanishLoad("apps", () => import("@/features/apps/AppsPage")),
  app: spanishLoad("app", () => import("@/features/apps/AppDetailPage")),
  clients: spanishLoad("clients", () => import("@/features/clients/ClientsPage")),
  clientDuplicates: spanishLoad("clientDuplicates", () => import("@/features/clients/DuplicatesPage")),
  client: spanishLoad("client", () => import("@/features/clients/ClientPage")),
  requests: spanishLoad("requests", () => import("@/features/requests/RequestsPage")),
  request: spanishLoad("request", () => import("@/features/requests/RequestPage")),
  quotes: spanishLoad("quotes", () => import("@/features/quotes/QuotesPage")),
  paving: spanishLoad("paving", () => import("@/features/paving/PavingPage")),
  pavingProject: spanishLoad("pavingProject", () => import("@/features/paving/PavingProjectPage")),
  pavingCalculator: spanishLoad("pavingCalculator", () => import("@/features/paving/PavingCalculatorPage")),
  pavingCalculatorSetup: spanishLoad("pavingCalculatorSetup", () => import("@/features/paving/CalculatorSetupPage")),
  pavingWorksheet: spanishLoad("pavingWorksheet", () => import("@/features/paving/WorksheetPage")),
  roofing: spanishLoad("roofing", () => import("@/features/roofing/RoofingPage")),
  roofingProject: spanishLoad("roofingProject", () => import("@/features/roofing/RoofingProjectPage")),
  roofPackages: spanishLoad("roofPackages", () => import("@/features/roofing/RoofPackagesPage")),
  roofCatalog: spanishLoad("roofCatalog", () => import("@/features/roofing/catalog/RoofCatalogPage")),
  snow: spanishLoad("snow", () => import("@/features/snow/SnowPage")),
  snowReport: spanishLoad("snowReport", () => import("@/features/snow/SnowReportPage")),
  inventory: spanishLoad("inventory", () => import("@/features/inventory/InventoryPage")),
  stockLocation: spanishLoad("stockLocation", () => import("@/features/inventory/LocationPage")),
  purchaseOrder: spanishLoad("purchaseOrder", () => import("@/features/inventory/OrderPage")),
  myTruck: spanishLoad("myTruck", () => import("@/features/field/MyTruckPage")),
  // The salesperson's site visit on an iPad, often opened on a roof with weak signal.
  roofVisit: spanishLoad("roofVisit", () => import("@/features/roofing/visit/RoofVisitPages")),
  quote: spanishLoad("quote", () => import("@/features/quotes/QuotePage")),
  jobs: spanishLoad("jobs", () => import("@/features/jobs/JobsPage")),
  job: spanishLoad("job", () => import("@/features/jobs/JobPage")),
  invoices: spanishLoad("invoices", () => import("@/features/invoices/InvoicesPage")),
  invoice: spanishLoad("invoice", () => import("@/features/invoices/InvoicePage")),
  payouts: spanishLoad("payouts", () => import("@/features/invoices/PayoutsPage")),
  marketing: spanishLoad("marketing", () => import("@/features/marketing/MarketingPage")),
  campaign: spanishLoad("campaign", () => import("@/features/marketing/CampaignPage")),
  postcard: spanishLoad("postcard", () => import("@/features/marketing/PostcardPage")),
  automations: spanishLoad("automations", () => import("@/features/automations/AutomationsPage")),
  rule: spanishLoad("rule", () => import("@/features/automations/RulePage")),
  equipment: spanishLoad("equipment", () => import("@/features/equipment/EquipmentPage")),
  equipmentItem: spanishLoad("equipmentItem", () => import("@/features/equipment/EquipmentDetailPage")),
  applicants: spanishLoad("applicants", () => import("@/features/careers/ApplicantsPage")),
  applicant: spanishLoad("applicant", () => import("@/features/careers/ApplicantPage")),
  subs: spanishLoad("subs", () => import("@/features/subs/SubsPage")),
  sub: spanishLoad("sub", () => import("@/features/subs/SubPage")),
  subReports: spanishLoad("subReports", () => import("@/features/subs/SubReportsPage")),
  // Light on its own: its viewer, editors and Google's scripts load when they're first used.
  drive: spanishLoad("drive", () => import("@/features/drive/DrivePage")),
} satisfies Record<string, Loader>;

/** The measuring tool pulls in map libraries, so it's only fetched when opened. */
const measure = spanishLoad("measure", () => import("@/features/measure/MeasurePage"));

/**
 * The links that lead to each screen: the sidebar's and the phone's (components/shell/nav.ts), the
 * screens that open from another one (OTHER_SCREENS), and Settings' own (Online booking,
 * Automations, Packages), as reachablePaths (components/shell/reach.ts) gives them. A screen with
 * no link of its own opens from its list (a job from Jobs, a visit from My day).
 */
const reachedFrom = {
  home: ["/"],
  schedule: ["/schedule"],
  settings: ["/settings"],
  booking: ["/booking"],
  pipeline: ["/pipeline"],
  messages: ["/messages"],
  chat: ["/chat"],
  chatSettings: ["/chat/settings"],
  assistant: ["/assistant"],
  assistantSheet: ["/assistant"],
  assistantBoards: ["/assistant"],
  bots: ["/bots"],
  assistantBoard: ["/assistant"],
  website: ["/website"],
  timesheets: ["/timesheets"],
  finance: ["/finance"],
  metrics: ["/metrics"],
  field: ["/field"],
  fieldVisit: ["/field"],
  myPaperwork: ["/field/paperwork"],
  myJobs: ["/field/jobs"],
  kb: ["/kb"],
  sop: ["/kb"],
  sopEditor: ["/kb"],
  kbInsights: ["/kb"],
  apps: ["/apps"],
  app: ["/apps"],
  clients: ["/clients"],
  clientDuplicates: ["/clients/duplicates"],
  client: ["/clients"],
  requests: ["/requests"],
  request: ["/requests"],
  quotes: ["/quotes"],
  paving: ["/paving"],
  pavingProject: ["/paving"],
  pavingCalculator: ["/paving"],
  pavingCalculatorSetup: ["/paving"],
  pavingWorksheet: ["/paving"],
  roofing: ["/roofing"],
  roofingProject: ["/roofing"],
  roofPackages: ["/roofing", "/roofing/packages", "/packages"],
  roofCatalog: ["/roofing/catalog"],
  snow: ["/snow"],
  snowReport: ["/snow"],
  inventory: ["/inventory"],
  stockLocation: ["/inventory"],
  purchaseOrder: ["/inventory"],
  myTruck: ["/field/truck"],
  roofVisit: ["/roofing"],
  quote: ["/quotes"],
  jobs: ["/jobs"],
  job: ["/jobs"],
  invoices: ["/invoices"],
  invoice: ["/invoices"],
  payouts: ["/payouts"],
  marketing: ["/marketing"],
  campaign: ["/marketing"],
  postcard: ["/marketing"],
  automations: ["/automations"],
  rule: ["/automations"],
  equipment: ["/equipment"],
  equipmentItem: ["/equipment"],
  applicants: ["/applicants"],
  applicant: ["/applicants"],
  subs: ["/subs"],
  sub: ["/subs"],
  subReports: ["/subs/1099", "/subs/workers-comp"],
  drive: ["/drive", "/drive/trash"],
} satisfies Record<keyof typeof screens, readonly string[]>;

type Screen = keyof typeof screens;
/** Every screen fetched ahead for someone whose navigation leads to it. */
export const SCREENS = Object.keys(screens) as Screen[];

/** The screens the links given lead to, in the order they're listed above. */
export function screensReached(paths: Iterable<string>): Screen[] {
  const reach = new Set(paths);
  return (Object.keys(reachedFrom) as Screen[]).filter((screen) => reachedFrom[screen].some((path) => reach.has(path)));
}

/**
 * Save-Data on, or a 2G connection: nothing is fetched ahead, so a crew on a thin plan downloads only
 * the screens they open (which the phone then keeps for no signal, as it keeps every screen it loads).
 */
function savingData(): boolean {
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  return connection?.saveData === true || connection?.effectiveType === "slow-2g" || connection?.effectiveType === "2g";
}

const prefetched = new Set<Screen>();
/**
 * Warms the browser's cache with the screens a person's navigation leads to (reachablePaths), so
 * opening one is instant, and the phone keeps them for when there's no signal. Each once: called
 * again (another business, an app installed), it fetches only what's new.
 */
export function prefetchScreens(paths: Iterable<string>) {
  if (savingData()) return;
  const next = screensReached(paths).filter((screen) => !prefetched.has(screen));
  if (!next.length) return;
  next.forEach((screen) => prefetched.add(screen));
  const run = () => next.forEach((screen, i) => setTimeout(() => fetchAhead(() => screens[screen]()).catch(() => undefined), i * 60));
  if ("requestIdleCallback" in window) window.requestIdleCallback(run, { timeout: 4000 });
  else setTimeout(run, 1500);
}

/** An address that moved: keeps the query string (tab, date range) so old links and bookmarks still land. */
function Moved({ to }: { to: string }) {
  const { search, hash } = useLocation();
  return <Navigate to={{ pathname: to, search, hash }} replace />;
}

/** Signed-in screens outside the app's navigation are the team's: a sub opening one goes to My day. */
function TeamOnly() {
  const session = useSession();
  return isSub(session) ? <Navigate to="/field" replace /> : <Outlet />;
}

/** A screen named wrong (ComponentName) fails the type check. */
const page = <M,>(load: () => Promise<M>, name: ComponentName<M>): Pick<RouteObject, "lazy"> => ({
  lazy: async () => ({ Component: (await load())[name] as ComponentType }),
});

/**
 * The app's frame, and Home under it, aren't `page` routes: React Router shows nothing at all until
 * a screen opened first is in, and these show the shell's skeleton meanwhile, as when they came with
 * every page (lib/deferred.tsx). Opened at Home, the frame waits for Home too, so it's the skeleton
 * and then both together.
 */
const shell = loadable(() =>
  Promise.all([import("@/components/shell/AppShell"), window.location.pathname === "/" ? screens.home() : undefined]).then(([module]) => module),
);
const AppShell = deferred(shell, "AppShell");
const HomePage = deferred(screens.home, "HomePage");
const consent = loadable(spanishLoad("consent", () => import("@/features/auth/OAuthConsentPage")));
const OAuthConsentPage = deferred(consent, "OAuthConsentPage");

/**
 * The staff screens, with sign-in before them. The frame's code downloads alongside the session's
 * first requests, never with the pages clients open.
 */
function Staff() {
  useEffect(() => void shell().catch(() => undefined), []);
  return (
    <SessionProvider>
      <Suspense fallback={<ShellSkeleton />}>
        <AppShell />
      </Suspense>
    </SessionProvider>
  );
}

/** Home opened before its code is in (from another screen early on, or with Save-Data on): its shape, as the shell's skeleton draws it, until it is. */
function Home() {
  const session = useSession();
  // Decided as it's opened: a crew's app opens on My day, and the Home tab still opens Home.
  const [toMyDay] = useState(() => opensOnMyDay(session));
  if (toMyDay) {
    return (
      <Loading className="stack">
        <Navigate to="/field" replace />
        <Skeleton width={160} height={14} />
        <InboxSkeleton rows={3} />
      </Loading>
    );
  }
  return (
    <Suspense
      fallback={
        <Loading className="stack">
          <Skeleton width={160} height={14} />
          <Skeleton width={340} height={38} />
          <StatsSkeleton count={4} />
          <div className="detail-cols">
            <div className="detail-main"><InboxSkeleton rows={4} /></div>
            <div className="detail-side"><SectionSkeleton rows={4} /></div>
          </div>
        </Loading>
      }
    >
      <HomePage />
    </Suspense>
  );
}

/** Connecting Claude or ChatGPT: signed in, but no business needed. */
function Consent() {
  useEffect(() => void consent().catch(() => undefined), []);
  return (
    <SessionProvider requireCompany={false}>
      <Suspense fallback={<ShellSkeleton />}>
        <OAuthConsentPage />
      </Suspense>
    </SessionProvider>
  );
}

export const routes: RouteObject[] = [
  {
    // Staff screens: sign-in, then onboarding if the user has no company yet.
    element: <Staff />,
    errorElement: <RouteError fullPage />,
    children: [
      {
        // Errors inside a screen keep the navigation around them.
        errorElement: <RouteError />,
        children: [
          { index: true, element: <Home /> },
          { path: "schedule", ...page(screens.schedule, "SchedulePage") },
          { path: "settings", ...page(screens.settings, "SettingsPage") },
          { path: "booking", ...page(screens.booking, "BookingAdminPage") },
          { path: "pipeline", ...page(screens.pipeline, "PipelinePage") },
          { path: "messages", ...page(screens.messages, "MessagesPage") },
          { path: "chat", ...page(screens.chat, "ChatPage") },
          { path: "chat/settings", ...page(screens.chatSettings, "ChatSettingsPage") },
          { path: "chat/threads", ...page(screens.chat, "ChatPage") },
          { path: "chat/:channelId", ...page(screens.chat, "ChatPage") },
          { path: "assistant", ...page(screens.assistant, "AssistantPage") },
          { path: "assistant/sheet", ...page(screens.assistantSheet, "SheetPage") },
          { path: "assistant/boards", ...page(screens.assistantBoards, "BoardsPage") },
          { path: "assistant/boards/:projectId", ...page(screens.assistantBoard, "BoardPage") },
          { path: "assistant/:chatId", ...page(screens.assistant, "AssistantPage") },
          { path: "bots/:botId?", ...page(screens.bots, "BotsPage") },
          { path: "website", ...page(screens.website, "WebsitePage") },
          { path: "timesheets", ...page(screens.timesheets, "TimesheetsPage") },
          { path: "finance", ...page(screens.finance, "FinancePage") },
          { path: "metrics", ...page(screens.metrics, "MetricsPage") },
          // Reports became Finance and Metrics; Finance sends the tabs that moved on to Metrics.
          { path: "reports", element: <Moved to="/finance" /> },
          { path: "field", ...page(screens.field, "FieldTodayPage") },
          { path: "field/visits/:id", ...page(screens.fieldVisit, "FieldVisitPage") },
          // A sub's own paperwork (reminders link here).
          { path: "field/paperwork", ...page(screens.myPaperwork, "MyPaperworkPage") },
          { path: "field/truck", ...page(screens.myTruck, "MyTruckPage") },
          // A sub's job offers and work (offers' texts and notifications link to /field/jobs/<pay id>).
          { path: "field/jobs", ...page(screens.myJobs, "MyJobsPage") },
          { path: "field/jobs/:payId", ...page(screens.myJobs, "MyJobsPage") },
          { path: "measure", ...page(measure, "MeasurePage") },
          { path: "kb", ...page(screens.kb, "KnowledgeBasePage") },
          { path: "kb/new", ...page(screens.sopEditor, "SopEditorPage") },
          { path: "kb/insights", ...page(screens.kbInsights, "InsightsPage") },
          { path: "kb/:pageId", ...page(screens.sop, "SopPage") },
          { path: "kb/:pageId/edit", ...page(screens.sopEditor, "SopEditorPage") },
          { path: "apps", ...page(screens.apps, "AppsPage") },
          { path: "apps/:id", ...page(screens.app, "AppDetailPage") },
          { path: "clients", ...page(screens.clients, "ClientsPage") },
          { path: "clients/duplicates", ...page(screens.clientDuplicates, "DuplicatesPage") },
          { path: "clients/:id", ...page(screens.client, "ClientPage") },
          { path: "requests", ...page(screens.requests, "RequestsPage") },
          { path: "requests/:id", ...page(screens.request, "RequestPage") },
          { path: "paving", ...page(screens.paving, "PavingPage") },
          { path: "paving/calculator", ...page(screens.pavingCalculator, "PavingCalculatorPage") },
          { path: "paving/calculator/setup", ...page(screens.pavingCalculatorSetup, "CalculatorSetupPage") },
          { path: "paving/worksheets/:id", ...page(screens.pavingWorksheet, "WorksheetPage") },
          { path: "paving/:id", ...page(screens.pavingProject, "PavingProjectPage") },
          { path: "roofing", ...page(screens.roofing, "RoofingPage") },
          { path: "roofing/packages", ...page(screens.roofPackages, "RoofPackagesPage") },
          { path: "roofing/catalog", ...page(screens.roofCatalog, "RoofCatalogPage") },
          { path: "roofing/:id", ...page(screens.roofingProject, "RoofingProjectPage") },
          { path: "snow", ...page(screens.snow, "SnowPage") },
          { path: "snow/report/:visitId", ...page(screens.snowReport, "SnowReportPage") },
          { path: "inventory", ...page(screens.inventory, "InventoryPage") },
          { path: "inventory/locations/:id", ...page(screens.stockLocation, "LocationPage") },
          { path: "inventory/orders/:id", ...page(screens.purchaseOrder, "OrderPage") },
          // Every trade's packages; a roofer's are under Roofing (the page sends them there).
          { path: "packages", ...page(screens.roofPackages, "PackagesPage") },
          { path: "quotes", ...page(screens.quotes, "QuotesPage") },
          { path: "quotes/:id", ...page(screens.quote, "QuotePage") },
          { path: "jobs", ...page(screens.jobs, "JobsPage") },
          { path: "jobs/:id", ...page(screens.job, "JobPage") },
          { path: "invoices", ...page(screens.invoices, "InvoicesPage") },
          { path: "invoices/:id", ...page(screens.invoice, "InvoicePage") },
          { path: "payouts", ...page(screens.payouts, "PayoutsPage") },
          { path: "marketing", ...page(screens.marketing, "MarketingPage") },
          { path: "marketing/campaigns/:id", ...page(screens.campaign, "CampaignPage") },
          { path: "marketing/postcards/:id", ...page(screens.postcard, "PostcardPage") },
          { path: "automations", ...page(screens.automations, "AutomationsPage") },
          { path: "automations/:id", ...page(screens.rule, "RulePage") },
          { path: "equipment", ...page(screens.equipment, "EquipmentPage") },
          { path: "equipment/:id", ...page(screens.equipmentItem, "EquipmentDetailPage") },
          { path: "applicants", ...page(screens.applicants, "ApplicantsPage") },
          { path: "applicants/:id", ...page(screens.applicant, "ApplicantPage") },
          { path: "subs", ...page(screens.subs, "SubsPage") },
          { path: "subs/1099", ...page(screens.subReports, "YearEndPage") },
          { path: "subs/workers-comp", ...page(screens.subReports, "WorkersCompPage") },
          { path: "subs/:id", ...page(screens.sub, "SubPage") },
          { path: "drive", ...page(screens.drive, "DrivePage") },
          // Every deleted file in Crewtavo, not only Drive's: open even when Drive isn't installed.
          { path: "drive/trash", ...page(screens.drive, "DriveTrashPage") },
          { path: "*", element: <NotFound /> },
        ],
      },
    ],
  },
  // The site visit on an iPad: signed in, but full screen without the app's navigation.
  {
    errorElement: <RouteError fullPage />,
    element: (
      <SessionProvider>
        <TeamOnly />
      </SessionProvider>
    ),
    children: [
      { path: "roofing/:id/visit", ...page(screens.roofVisit, "RoofVisitPage") },
      { path: "roofing/:id/sign", ...page(screens.roofVisit, "RoofSignPage") },
      { path: "roofing/:id/signed", ...page(screens.roofVisit, "RoofSignedPage") },
    ],
  },
  // Claude/ChatGPT connector consent (Supabase OAuth server). Needs sign-in but not a company.
  {
    path: "oauth/consent",
    errorElement: <RouteError fullPage />,
    element: <Consent />,
  },
  // Client-facing pages work without an account.
  { path: "hub/:token", errorElement: <RouteError fullPage />, ...page(spanishLoad("hub", () => import("@/features/hub/HubPage")), "HubPage") },
  { path: "book/:company/:form", errorElement: <RouteError fullPage />, ...page(spanishLoad("bookingForm", () => import("@/features/booking/BookingFormPage")), "BookingFormPage") },
  { path: "u/:token", errorElement: <RouteError fullPage />, ...page(spanishLoad("unsubscribe", () => import("@/features/public/UnsubscribePage")), "UnsubscribePage") },
  { path: "refer/:token", errorElement: <RouteError fullPage />, ...page(spanishLoad("referral", () => import("@/features/public/ReferralPage")), "ReferralPage") },
  // A business's invite to share calendars: theirs to add, and a place for the link to yours.
  { path: "calendar-invite/:code", errorElement: <RouteError fullPage />, ...page(spanishLoad("calendarInvite", () => import("@/features/public/CalendarInvitePage")), "CalendarInvitePage") },
  { path: "meet/:company/:link", errorElement: <RouteError fullPage />, ...page(spanishLoad("meet", () => import("@/features/public/MeetPages")), "MeetPage") },
  { path: "meeting/:code", errorElement: <RouteError fullPage />, ...page(spanishLoad("meet", () => import("@/features/public/MeetPages")), "MeetingPage") },
  { path: "s/:token", errorElement: <RouteError fullPage />, ...page(spanishLoad("showcase", () => import("@/features/public/ShowcasePage")), "ShowcasePage") },
  // A guide shared by link with people outside the team.
  { path: "g/:token", errorElement: <RouteError fullPage />, ...page(spanishLoad("sharedGuide", () => import("@/features/public/SharedGuidePage")), "SharedGuidePage") },
  // A subcontractor's link to send in their W-9 and insurance.
  { path: "paperwork/:token", errorElement: <RouteError fullPage />, ...page(spanishLoad("paperwork", () => import("@/features/public/PaperworkPage")), "PaperworkPage") },
  // A team member's link, in a saved report's email, to stop that report's emails (Metrics → Saved).
  { path: "reports/stop/:token", errorElement: <RouteError fullPage />, ...page(spanishLoad("reportStop", () => import("@/features/public/ReportStopPage")), "ReportStopPage") },
  { path: "license", errorElement: <RouteError fullPage />, ...page(spanishLoad("license", () => import("@/features/public/LicensePage")), "LicensePage") },
];
