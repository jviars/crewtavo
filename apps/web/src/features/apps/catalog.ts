/**
 * What the Apps pages show about each app. How an app connects, and whether this deployment can
 * offer it, comes from the API (apps/api/src/integrations/registry.ts); the words and pictures
 * people read live here.
 */
import type { WebsiteSite } from "@crewtavo/core/website";
import { useQuery } from "@tanstack/react-query";
import type { IconName } from "@/components/ui/Icon";
import { api } from "@/lib/api";
import { msg, t } from "@/lib/i18n";
import { can, hasRole, useSession } from "@/lib/session";

export interface AppRow {
  id: string;
  name: string;
  category: "Team" | "Marketing" | "Calendar" | "AI" | "Accounting" | "Payments" | "Pricing" | "Messaging" | "Website" | "Weather";
  description: string;
  /**
   * builtin: part of Crewtavo, turned on or off here (team chat). site: the website's editor, by its
   * address (Sveltia CMS). connector: what a server from before Claude's and ChatGPT's pages were
   * about their keys still calls ChatGPT.
   */
  auth: "oauth" | "api_key" | "link" | "connector" | "builtin" | "site";
  docs: string;
  available: boolean;
  redirect_uri: string | null;
  status: "connected" | "disconnected" | "error";
  account_label?: string | null;
  last_sync_at?: string | null;
  last_error?: string | null;
  /** Calendar apps: how many calendars were added from this app, and how many have a problem. */
  calendars?: number;
  calendar_errors?: number;
  /**
   * Stripe only, once it's set up: the company's own key or the server's, and the last import.
   * autopay and refunds: the company's own key can save and charge cards, and make refunds (false
   * on the server's key, and on a key made before autopay that needs updating). full_key: the
   * company's own key is a full secret key, which can also make payouts.
   */
  stripe?: { own: boolean; webhook: boolean; livemode: boolean; autopay: boolean; refunds: boolean; full_key: boolean; import: StripeImport | null };
  /** Stripe only: whether the owners are emailed about Stripe changes (no company email or server sender: the bell only). */
  owners_emailed?: boolean;
  /** QuickBooks and Zoho Books: the company can sign in with its own app there (AppKeysCard). */
  takes_app_keys?: boolean;
  /** That app's keys, once saved (never the secret). Meta's Configuration ID too, if there is one. */
  app_keys?: { client_id: string; sandbox: boolean; accounts_server: string | null; config_id?: string | null } | null;
  /** Sveltia CMS: the website's editor, once its address is added. */
  website?: WebsiteSite | null;
  /** ABC Supply, once it's connected: the account and branch prices come from, and the others to pick. */
  supplier?: SupplierSettings | null;
  /** Google Business Profile: the location reviews come from and what's in the way (routes/apps.ts). */
  google_business?: GoogleBusinessState;
  /** Facebook & Instagram: the Page and Instagram account posts go to, and what's in the way. */
  meta?: MetaState;
  /** Twilio: whose account texts go from, and where the number's incoming texts go (routes/apps.ts). */
  twilio?: TwilioState | null;
  /** Quo: the number texts go from, its webhook, the switches and the last import (routes/quo.ts). */
  quo?: QuoState | null;
  /** Lob, once connected: whether its key is a test key (nothing mailed) or a live one. */
  lob?: { mode: "test" | "live" | null } | null;
  /** Vercel AI Gateway only, once it's set up: kept to Token Pass's models, and whether that's the key's own limit. */
  vercel_gateway?: { pass_only: boolean; scoped: boolean } | null;
  /** Ollama only, once it's set up: its cloud, or the business's own server and its address. */
  ollama?: { cloud: boolean; address: string | null } | null;
  searxng?: { address: string } | null;
  /** ChatGPT, once the company's OpenAI key is saved: the model it uses and the ones to pick from. */
  openai?: OpenAiState;
  /** ChatGPT: the person looking has connected their own ChatGPT plan (each person's own). */
  my_plan?: boolean;
  /** ChatGPT: the company lets everyone on the team connect their own plan. */
  team_plans?: boolean;
}

export interface OpenAiState {
  model: string | null;
  models: Array<{ slug: string; display_name: string }>;
  /** The server sets the model (OPENAI_MODEL), so it isn't picked on the page. */
  model_locked: boolean;
}

/** Crewtavo's own AI: the keys the company added, the one it chose with both, and the service that answers now. */
export interface AiState {
  claude: boolean;
  chatgpt: boolean;
  choice: "claude" | "chatgpt" | null;
  /** The server has a Claude key of its own, used by a company with no key. */
  server: boolean;
  service: "claude" | "chatgpt" | null;
}

export interface TwilioState {
  /** The company connected its own Twilio account; `from_number` is the number texts go from. */
  own: boolean;
  /** Texts go from the Twilio account the server was set up with (the company hasn't connected its own). */
  server: boolean;
  from_number: string | null;
  /** The address Twilio sends incoming texts to for this Crewtavo, and whether the company's number does. */
  webhook_url: string;
  webhook_set: boolean;
  /** Where the number sends incoming texts now, when that's somewhere else. */
  other_webhook: string | null;
  /** This Crewtavo has a public https address, which Twilio needs to reach it. */
  reachable: boolean;
  /** Quo is connected too, and texts go through it instead (Apps → Quo); Twilio takes over again if Quo is disconnected. */
  quo?: boolean;
}

/** Bringing in a Quo number's past texts and calls (apps/api/src/lib/quo.ts QuoImportState). */
export interface QuoImport {
  status: "running" | "done" | "failed";
  /** From this day (YYYY-MM-DD), or everything Quo has. */
  since: string | null;
  started_at: string;
  finished_at?: string;
  updated_at?: string;
  error?: string;
  /** skipped: texts and calls with numbers that aren't a client's or a contact's, left in Quo. */
  counts: { texts: number; calls: number; skipped: number };
  /** It was running, and stopped hearing from itself: its server restarted. Starting it again carries on. */
  stopped?: boolean;
}

/** Quo on its app page (apps/api/src/routes/quo.ts QuoState). */
export interface QuoState {
  /** The number texts go from: Quo's id for it, the number in E.164 and its name in Quo. */
  number: { id: string; number: string; name: string } | null;
  webhook: {
    /** Crewtavo made it in Quo, for this address. */
    set: boolean;
    /** It was made for another address (this Crewtavo moved): bringing it up to date fixes it. */
    moved: boolean;
    url: string;
    /** Why it couldn't be set up, in words. */
    problem: string | null;
  };
  /** Quo can reach this Crewtavo (a public https address). */
  reachable: boolean;
  /** When Quo's last delivery got through (noted every few minutes at most). */
  heard_at: string | null;
  /** The number's calls go on clients' timelines. */
  calls: boolean;
  /** Texts Crewtavo sends by itself go to Quo's Done view, not its inbox. */
  quiet: boolean;
  import: QuoImport | null;
  /** The business has its own Twilio account connected too, which Quo takes texts over from. */
  twilio: boolean;
}

/** A Quo import that's still going: running, and not one whose server stopped. */
export const quoImportRunning = (state: QuoImport | null | undefined) => state?.status === "running" && !state.stopped;

export interface MetaState {
  page: { id: string; name: string | null; picture: string | null } | null;
  instagram: { id: string; username: string | null } | null;
  /** The Instagram account linked to the Page, whether or not posts go to it. */
  page_instagram: { id: string; username: string | null } | null;
  pages: number | null;
  /** Permissions posting needs that weren't granted. */
  missing: string[];
  /** signin (Reconnect), pick (a Page to pick), permissions, or null. */
  problem: "signin" | "pick" | "permissions" | null;
  /** A Page in a business portfolio: Instagram needs ads_management and ads_read too. */
  needs_business_permissions: boolean;
  live_confirmed_at: string | null;
  /** When Meta asks for a new sign-in (Unix seconds). */
  data_access_expires_at: number | null;
  /** The 60-day sign-in ran out: posting goes on, but changing the Page needs a new sign-in. */
  user_token_expired: boolean;
  user_name: string | null;
  scheduled_posts: number;
  marketing_on: boolean;
}

export interface GoogleBusinessState {
  location: { id: string; title: string | null; address: string | null; maps_uri: string | null } | null;
  /** The location the reviews here came from, kept from before disconnecting too: picking another removes them. */
  kept_location?: string | null;
  /** review_syncs.problem: approval, not_enabled, signin, pick, location or error. */
  problem: string | null;
  problem_detail?: string | null;
  problem_message?: string | null;
  last_synced_at?: string | null;
  next_sync_at?: string | null;
  first_synced_at?: string | null;
  progress?: { seen: number; total: number | null } | null;
  /** Reviews brought in and still on Google. */
  review_count: number;
  review_url?: { current: string | null; suggested: string | null };
  /** Signed in with the company's own Google app, which needs Google's approval of its own. */
  own_app: boolean;
  /** The Google Cloud project's number, which Google's access form asks for. */
  project_number: string | null;
  marketing_on: boolean;
}

export interface SupplierSettings {
  environment: "production" | "sandbox";
  ship_to: string;
  ship_to_name: string;
  branch: string;
  branch_name: string;
  accounts: Array<{ number: string; name: string; city: string | null; state: string | null; branches: Array<{ number: string; name: string; home: boolean }> }>;
}

export interface StripeImport {
  status: "running" | "done" | "failed";
  since: string | null;
  started_at: string;
  finished_at?: string;
  error?: string;
  /** Why the saved cards didn't come in, when that pass failed but the rest of the import finished. */
  cards_error?: string;
  /**
   * cards: clients whose card saved in Stripe came in (an import on a key that can save cards).
   * cards_unmatched: Stripe customers with a card who matched no one client. Older imports have neither.
   */
  counts: { invoices: number; payments: number; clients: number; payouts: number; cards?: number; cards_unmatched?: number };
}

/**
 * What Crewtavo's Stripe key may do: add its webhook, customers and invoices (with their items),
 * read payments, fees, deposits and the account's name, and for autopay save cards and bank
 * accounts (Checkout in setup mode), charge them and refund payments. Stripe's create-key form sets
 * these from its link (each name is a row there; balance transactions come under Balance). Stripe
 * doesn't document that, so the names have to be checked on Stripe's form whenever this list
 * changes; if one stops working, people still land on the form.
 */
export const STRIPE_KEY_PERMISSIONS = [
  "webhook_write", "customer_write", "invoice_write", "charge_read", "balance_read", "balance_transaction_source_read", "payout_read", "connected_account_read",
  "setup_intent_write", "payment_method_write", "payment_intent_write", "checkout_session_write", "refund_write",
];
/** Under the password that changing Stripe or the company's email asks for: someone who signs in with Google or a link may have none yet. */
export const PASSWORD_HINT = msg("To make sure it's you. No password yet? Set one under Settings → Profile.");

/** Stripe's create-key form with the permissions above already set. */
export const STRIPE_NEW_KEY = `https://dashboard.stripe.com/apikeys/create?name=Crewtavo&${STRIPE_KEY_PERMISSIONS.map((p) => `permissions%5B%5D=rak_${p}`).join("&")}`;

/** A live full secret key, which can do anything in the Stripe account, payouts included: warned about, but taken. */
export const isFullSecretKey = (key: string) => key.trim().startsWith("sk_live_");

/** An import that hasn't reported in this long died with its server (IMPORT_STALE_MS on the API). */
export const importRunning = (state: StripeImport | null | undefined) => state?.status === "running" && Date.now() - Date.parse(state.started_at) < 30 * 60_000;

export interface AppsData {
  /** The connector's address, which the app pages showed once. Settings → AI assistants shows it now, from the page's own address. */
  mcp_url: string;
  /** Not there from a server older than this page. */
  ai?: AiState;
  apps: AppRow[];
}

/**
 * How often Apps is read again: every 3 seconds while a Stripe import runs, every 4 while a Quo
 * number's past texts and calls come in, every 5 while Google reviews are coming in for the first
 * time (the app page's "Bringing in your reviews: 50 of 145", as the Reviews tab does), and not
 * otherwise.
 */
export function appsPollMs(apps: ReadonlyArray<Pick<AppRow, "stripe" | "google_business" | "quo">> | undefined): number | false {
  if (apps?.some((a) => importRunning(a.stripe?.import))) return 3000;
  if (apps?.some((a) => quoImportRunning(a.quo?.import))) return 4000;
  if (apps?.some((a) => a.google_business?.progress)) return 5000;
  return false;
}

/**
 * Marketing is in this person's menu when it's installed: owners, admins and office staff with the
 * marketing area. An admin who connects apps without it manages Marketing's apps, but their Open and
 * Marketing → Reviews links would lead to "no access".
 */
export const usesMarketing = (session: Parameters<typeof hasRole>[0] & Parameters<typeof can>[0]) => hasRole(session, "admin", "office") && can(session, "marketing");

/** The Apps list, for owners and admins who can connect apps. */
export function useApps() {
  const session = useSession();
  const allowed = hasRole(session, "admin") && can(session, "apps");
  const query = useQuery({
    queryKey: ["apps", session.company.id],
    enabled: allowed,
    queryFn: () => api.get<AppsData>("/apps"),
    // Follow a Stripe or Quo import while it runs, and a first sync of Google reviews while they come in.
    refetchInterval: (q) => appsPollMs(q.state.data?.apps),
  });
  return { allowed, ...query };
}

export const CATEGORY_LABELS: Record<AppRow["category"], string> = {
  Team: msg("Built by Crewtavo"),
  Marketing: msg("Marketing"),
  Calendar: msg("Calendars"),
  AI: msg("AI"),
  Accounting: msg("Accounting"),
  Payments: msg("Payments"),
  Pricing: msg("Material prices"),
  Messaging: msg("Messaging"),
  Website: msg("Your website"),
  Weather: msg("Weather"),
};

/**
 * The apps whose names are plain words, by id: Crewtavo's own, Other calendars and Open-Meteo (commercial).
 * They read in the office's language, as the menu and Settings name them (Roofing is Techos in both);
 * another company's product keeps its own name.
 */
export const PLAIN_NAMES: Record<string, string> = {
  team_chat: msg("Team Chat"),
  website_analytics: msg("Website Analytics"),
  website_forms: msg("Website Forms"),
  careers: msg("Careers"),
  drive: msg("Drive"),
  marketing: msg("Marketing"),
  paving: msg("Paving"),
  roofing: msg("Roofing"),
  snow: msg("Snow"),
  inventory: msg("Inventory"),
  ics_calendar: msg("Other calendars"),
  open_meteo: msg("Open-Meteo (commercial)"),
};

/** An app's category on its own page: the built-in ones are simply Crewtavo's. */
export const categoryName = (category: AppRow["category"]) => (category === "Team" ? "Crewtavo" : t(CATEGORY_LABELS[category] ?? category));

/** The row of related apps at the bottom of an app's page. */
export const MORE_LABELS: Record<AppRow["category"], string> = {
  Team: msg("More built-in apps"),
  Marketing: msg("More marketing apps"),
  Calendar: msg("More calendars"),
  AI: msg("More AI apps"),
  Accounting: msg("More accounting apps"),
  Payments: msg("More payment apps"),
  Pricing: msg("More material prices"),
  Messaging: msg("More messaging apps"),
  Website: msg("More website apps"),
  Weather: msg("More weather apps"),
};

/** "Add a Zoho calendar", "Add an Outlook calendar"... */
export const CALENDAR_NOUNS: Record<string, string> = {
  google_calendar: "a Google calendar",
  zoho_calendar: "a Zoho calendar",
  outlook_calendar: "an Outlook calendar",
  apple_calendar: "an iCloud calendar",
  ics_calendar: "a calendar",
};

export interface AppInfo {
  developer: string;
  /** One line under the name, like an app store subtitle. */
  tagline: string;
  about: string;
  highlights: Array<{ icon: IconName; title: string; text: string }>;
  /** What Crewtavo can see and do in the other app. */
  access: string[];
  connectsWith: string;
  /** Where to find a calendar's ICS link (calendar apps added by link). */
  steps?: string[];
  website: string;
  /** Where Open goes once it's installed, when not the website: a page in Crewtavo, or the app itself. */
  open?: string;
  /**
   * An app that works but isn't proven everywhere yet: it's marked Beta on the grid and on its
   * page, which says this one sentence about what to watch.
   */
  beta?: string;
}

const CALENDAR_HIGHLIGHTS: AppInfo["highlights"] = [
  { icon: "calendar", title: msg("Next to your visits"), text: msg("Events show on the schedule in the calendar's color, by day, week and month.") },
  { icon: "clock", title: msg("Find a time knows"), text: msg("Busy time counts when Crewtavo suggests open slots, so nobody gets double-booked.") },
  { icon: "refresh", title: msg("Always current"), text: msg("Read again every 15 minutes, with repeats, moved meetings and cancellations.") },
];

export const LINK_ACCESS = [msg("Read the events on the calendars you add"), msg("Nothing else: it can't change the calendar")];

export const APP_INFO: Record<string, AppInfo> = {
  team_chat: {
    developer: "Crewtavo",
    tagline: msg("Channels for the whole team, each crew and the office"),
    about:
      msg("Talk to your team where the work already is. Post news everyone reads in Announcements, keep each crew's day in its own channel, and keep quotes and billing in the office's. Who sees each channel goes by role, the same roles as Settings → Roles, so field crew only see what's theirs. Share photos from the job, link a job so everyone opens the same one, and @mention a person or a whole role to get their attention, with a push to their phone."),
    highlights: [
      { icon: "hash", title: msg("Channels by role"), text: msg("Announcements, the whole team, each crew and the office. You decide who sees and posts in each.") },
      { icon: "mention", title: msg("@mentions"), text: msg("Mention someone or a whole role, like @Field crew. They get a push on their phone.") },
      { icon: "camera", title: msg("Photos and jobs"), text: msg("Send photos from the job site and link a job so everyone opens the same one.") },
    ],
    access: [msg("Show chat to the people on your team, by their role"), msg("Keep messages and photos in your own Crewtavo, like everything else"), msg("Turning it off hides chat and keeps every message")],
    connectsWith: "Crewtavo",
    website: "https://crewtavo.com/docs/connections/team-chat/",
    open: "/chat",
  },
  website_analytics: {
    developer: "Crewtavo",
    tagline: msg("Who visits your website, and what brings in work"),
    about:
      msg("Paste one line into your website and see how many people visit it, which pages they read, where they came from (Google, Facebook, Yelp, an email or a campaign) and whether they were on a phone or a computer, in Marketing. Booking requests from your website's form say which page and source brought them in, so you can tell what's worth your time and money. It works like Google Analytics without the cookies: nothing that tells who a visitor is gets kept, so most businesses don't need a cookie banner for it, and it's all in your own Crewtavo."),
    highlights: [
      { icon: "metrics", title: msg("Visits and pages"), text: msg("Visitors and page views against the period before, and the pages people read most.") },
      { icon: "globe", title: msg("Where they came from"), text: msg("Search, social, directories like Yelp, AI assistants, emails and your own campaign links.") },
      { icon: "requests", title: msg("What brings in work"), text: msg("Booking requests from your website show the page and source behind each one.") },
    ],
    access: [
      msg("Count page views on your website, with the page, where the visitor came from and their kind of device"),
      msg("No cookies, and nothing kept that tells who a visitor is: a visitor is a code that changes every day"),
      msg("Skip people who asked websites not to track them"),
      msg("Uninstalling stops counting and keeps your numbers"),
    ],
    connectsWith: msg("A line on your website"),
    website: "https://crewtavo.com/docs/connections/website-analytics/",
    open: "/marketing?tab=website",
  },
  website_forms: {
    developer: "Crewtavo",
    tagline: msg("Your website's own form, sending to Crewtavo"),
    about:
      msg("Keep the contact or quote form your website already has, in its own fonts and colors, and change one thing: where it sends. Install, copy your form's address into its action, and every message becomes a request in Crewtavo and an email to the people you choose, with Reply going straight to whoever sent it. Messages from someone you already know land on their client record, found by their email or phone number; anyone new becomes a lead. It works like Formspree, so a Formspree form moves over by changing its address, and it's free and kept in your own Crewtavo."),
    highlights: [
      { icon: "code", title: msg("Any form, any website"), text: msg("Wix, Squarespace, WordPress or hand-written HTML: point the form's action here and it works.") },
      { icon: "requests", title: msg("Straight into Requests"), text: msg("Each message is a request on the right client, with every field the form asked.") },
      { icon: "mail", title: msg("In your inbox too"), text: msg("An email for each message to up to five people. Reply, and you're answering the customer.") },
    ],
    access: [
      msg("Take messages sent to your forms' addresses, from your website or any other you allow"),
      msg("Turn away what looks like a bot: a hidden field and hourly limits on every form, plus a check you can turn on for each one and decide when it starts turning messages away"),
      msg("With Cloudflare Turnstile turned on for a form, ask Cloudflare whether each message came from a person"),
      msg("Add requests, and new clients for people it doesn't find by email or phone"),
      msg("Email each message to the people you list, from your connected email"),
      msg("Uninstalling stops taking messages and keeps your forms and requests"),
    ],
    connectsWith: msg("Your website's form"),
    website: "https://crewtavo.com/docs/connections/website-forms/",
    open: "/requests?from=website",
  },
  careers: {
    developer: "Crewtavo",
    tagline: msg("Job applications from your website, résumés and all"),
    about:
      msg("Keep the careers page and Apply form your website already has, in its own fonts and colors, and change one thing: where it sends. Install, copy your form's address into its action, and every application lands in Applicants, a new place in the sidebar for the office: when they applied, the position, when they can start, their availability, pay, experience and driver's license, and their résumé. The people you choose get an email for each one, with Reply going straight to the applicant. Move each one from New to Interview to Hired, rate them, set the interview and keep notes. Applicants never become clients, and only owners, admins and office staff with the hiring area see them."),
    highlights: [
      { icon: "user", title: msg("Applicants in the sidebar"), text: msg("Everyone who applied, newest first, with where each one stands and who's waiting to hear back.") },
      { icon: "file", title: msg("Résumés kept private"), text: msg("Files come in with the application, and only the people who hire can open them.") },
      { icon: "mail", title: msg("In your inbox too"), text: msg("An email for each application to up to five people. Reply, and you're answering the applicant.") },
    ],
    access: [
      msg("Take applications sent to your careers forms' addresses, with up to 3 files each"),
      msg("Turn away what looks like a bot: a hidden field and hourly limits on every form, plus a check you can turn on for each one and decide when it starts turning messages away"),
      msg("With Cloudflare Turnstile turned on for a form, ask Cloudflare whether each application came from a person"),
      msg("Add applicants, seen only by owners, admins and office staff with the hiring area"),
      msg("Email each application to the people you list, from your connected email"),
      msg("Uninstalling stops taking applications and keeps your forms and applicants"),
    ],
    connectsWith: msg("Your website's Apply form"),
    website: "https://crewtavo.com/docs/connections/careers/",
    open: "/applicants",
  },
  drive: {
    developer: "Crewtavo",
    tagline: msg("All your files in one place"),
    about:
      msg("Every file your business keeps, in one place in the sidebar. Company files holds the ones that belong to no client, like your forms, price sheets and insurance papers, in folders you make. Clients lists every file on each client's properties, requests, quotes and jobs, so the plans from last year's job are one tap away. Drop in as many files as you like, big plan sets included, open PDFs, Word documents and pictures right in Crewtavo, fill in a form or mark up a plan, and each save keeps the one before it as an older version. Attach a file to a job and the crew on it gets it on their visit. Pick files in your Google Drive to copy them in. Files deleted in Crewtavo, from a plan to a visit photo or a receipt, wait in the Trash for 30 days. Most go straight back where they were; a sub's paperwork, an applicant's file or a receipt whose record is gone is downloaded from the Trash instead."),
    highlights: [
      { icon: "folder", title: msg("Company folders"), text: msg("Forms, price sheets and insurance papers in folders of your own, with no client needed.") },
      { icon: "edit", title: msg("Open and edit"), text: msg("Fill in a PDF form, mark up a plan or change a Word document without leaving Crewtavo.") },
      { icon: "history", title: msg("Every version kept"), text: msg("Saving or uploading a new version keeps the older ones, so you can always go back.") },
      { icon: "trash", title: msg("A 30-day Trash"), text: msg("Deleted files, from plans to visit photos and receipts, wait 30 days in the Trash, to put back or download.") },
      { icon: "cloud", title: msg("From Google Drive"), text: msg("Pick files in your Google Drive and they're copied into Crewtavo.") },
      { icon: "link", title: msg("On the right job"), text: msg("Attach a file to a client's property, a request, a quote or a job, and the crew on it gets it.") },
    ],
    access: [
      msg("Show Drive in the menu to owners, admins, office staff and estimators"),
      msg("Keep your files in your own Crewtavo, like everything else"),
      msg("Copy the files you pick in Google Drive into Crewtavo, with a Google sign-in that lasts an hour and is never kept"),
      msg("Keep deleted files in the Trash for 30 days, then delete them for good"),
      msg("Uninstalling hides Drive and keeps every file and folder"),
    ],
    connectsWith: msg("Google Drive (import)"),
    website: "https://crewtavo.com/docs/connections/drive/",
    open: "/drive",
  },
  marketing: {
    developer: "Crewtavo",
    tagline: msg("Reviews, referrals, campaigns and social posts that bring in work"),
    about:
      msg("Turn happy clients into more work. Crewtavo asks for a Google review after a job, a visit or a paid invoice, whichever you choose, by text, email or both. Anyone who hasn't opened the link gets up to two reminders, and no client is asked automatically more than once every six months. Every client has a referral link to share, an email can ask for referrals a week after a job, and they get a $ or % credit on their next invoice once the friend pays their first one. Automated campaigns send by themselves: re-engage clients who haven't had a visit in a year, win back lost quotes and follow up on quotes nobody has answered. One-off email campaigns go to the clients you pick, by status, tags, city, the services they've had, their recurring work or time since their last visit, with promo codes and one-click unsubscribe. Every campaign shows who opened it, who clicked and the work it brought in. Post job photos your crew marks OK to share, and 4 and 5-star Google reviews as a picture, to your Facebook Page, Instagram and Google Business Profile, now or later, or have new 5-star reviews post by themselves. Clients who opt out aren't asked, and anyone who texts STOP gets no more texts."),
    highlights: [
      { icon: "star", title: msg("Reviews"), text: msg("Ask after a job, a visit or a paid invoice, with up to two reminders for anyone who hasn't opened the link.") },
      { icon: "gift", title: msg("Referrals"), text: msg("A link for every client, an email asking for referrals after a job, and a $ or % credit on their next invoice once the friend pays.") },
      { icon: "mail", title: msg("Campaigns"), text: msg("Re-engage past clients, win back lost quotes and close pending quotes by themselves, or email the clients you pick, and see opens, clicks and the work they bring in.") },
      { icon: "share", title: msg("Social"), text: msg("Post job photos and 4 and 5-star reviews to Facebook, Instagram and Google, now or later, with a caption AI can draft.") },
    ],
    access: [
      msg("Show Marketing in the menu to owners, admins and office staff with the marketing area"),
      msg("Email and text your clients from your connected email and Twilio, asking each automatically at most once every 6 months"),
      msg("Leave out clients who opted out of marketing or reviews, and texts to anyone who texted STOP"),
      msg("Put referral credits clients earn on their next invoices"),
      msg("Count opens and clicks on campaign and quote follow-up emails, with a tracking image and tracked links"),
      msg("Post photos marked OK to share and 4 and 5-star reviews to the pages you connect, never with a client's name or address"),
      msg("Uninstalling hides Marketing and stops every automatic message it sends to clients, and keeps everything"),
    ],
    connectsWith: msg("Your email and Twilio"),
    website: "https://crewtavo.com/docs/clients/marketing/",
    open: "/marketing",
  },
  paving: {
    developer: "Crewtavo",
    tagline: msg("Parking lots and driveways, from takeoff to invoice"),
    about:
      msg("Adds Paving to the sidebar. Start from an address, measure the lot on the aerial map, and each project goes from the takeoff to the estimate, the proposal, the schedule and the invoice in one place. The measuring map gets paving items, like asphalt, sealcoat, crack seal and stall rows, each in its own color. Your trade in Settings → Company only picks your starter prices and terms, so you can have Roofing too."),
    highlights: [
      { icon: "paving", title: msg("A Paving section"), text: msg("Every project in one place, from the takeoff to the invoice.") },
      { icon: "area", title: msg("Takeoffs on the map"), text: msg("Asphalt, sealcoat, crack seal, stalls and striping, measured on the aerial.") },
      { icon: "quote", title: msg("Estimate to proposal"), text: msg("The takeoff's quantities price the estimate, then go out as a proposal.") },
    ],
    access: [
      msg("Show Paving in the menu to owners, admins, office staff and estimators with the sales area"),
      msg("Show paving items on the measuring map"),
      msg("Uninstalling hides Paving and keeps every takeoff and estimate"),
    ],
    connectsWith: "Crewtavo",
    website: "https://crewtavo.com/docs/",
    open: "/paving",
  },
  roofing: {
    developer: "Crewtavo",
    tagline: msg("Roof estimates, from measuring to invoice"),
    about:
      msg("Adds Roofing to the sidebar. Start from an address and a roof package, measure the roof on the map with its pitch and edges, and each project goes from the estimate to the price range the homeowner is sent first, the site visit, the schedule and the invoice. Packages become roofs priced by the square, with Good, Better and Best options, and roof tools show on every measurement. Your trade in Settings → Company only picks your starter prices and terms, so you can have Paving too."),
    highlights: [
      { icon: "roofing", title: msg("A Roofing section"), text: msg("Every roof estimate in one place, from measuring to the invoice.") },
      { icon: "package", title: msg("Roof packages"), text: msg("Good, Better and Best, priced by the square from the measured roof.") },
      { icon: "dollar", title: msg("A price range first"), text: msg("Send the homeowner a range, then set the exact price on site.") },
    ],
    access: [
      msg("Show Roofing in the menu to owners, admins, office staff and estimators with the sales area"),
      msg("Show roof tools on every measurement, and price packages as roofs"),
      msg("Uninstalling hides Roofing and keeps every estimate, package and price range"),
    ],
    connectsWith: "Crewtavo",
    website: "https://crewtavo.com/docs/",
    open: "/roofing",
  },
  snow: {
    developer: "Crewtavo",
    tagline: msg("Snow customers, and crews told the day before"),
    about:
      msg("Adds Snow to the sidebar. Mark any job as a snow customer: the inches that send the plow, the inches that send the salt, how soon it's cleared and who works it, a sub included. From 10am to 10pm the snow forecast from 6pm through the next day, so an overnight storm counts whole, is checked every hour at each property. When it calls for service, those people and whoever schedules your team are told once, and again if the storm grows into more pushes, and a subcontractor on it answers whether they can go out. A storm that turns up on the day itself, or grew overnight, is caught from 4am: they're told then, and you can schedule it for today. Salting customers are warned of freezing rain and refreezes. Nothing is scheduled by itself unless you turn that on: the Storm tab sorts your customers by what's left to do, and you schedule a storm in one click, which puts the crew and the people on tomorrow's visits. With Schedule storms automatically switched on there, each storm is scheduled as its people are told. On the day it shows how far along each customer is, and who's past the time they were to be clear by. Every storm goes in the season's log with what fell, a printable service report for each visit, and what it bills, by the push or by the depth of the storm. Set your standard storm prices once, as multiples of a push, and each customer's prices fill from them."),
    highlights: [
      { icon: "snow", title: msg("A trigger for each customer"), text: msg("Plow at 2 inches, salt at half an inch, clear by 7: each job has its own.") },
      { icon: "bell", title: msg("Told the day before"), text: msg("The crew, the subs on it and your schedulers hear when the forecast through tomorrow reaches it.") },
      { icon: "calendarCheck", title: msg("Schedule in one click"), text: msg("Every customer that reaches their trigger gets a visit tomorrow, with its people on it.") },
    ],
    access: [
      msg("Show Snow in the menu to owners, and to admins and office staff with the schedule area"),
      msg("Check the forecast at each snow customer's property with the source picked in Settings (the US National Weather Service unless you change it, and Open-Meteo outside the United States), sending only its location"),
      msg("Notify the job's crew, the people you put on it, and owners, admins and office staff with the schedule area when the forecast calls for service, and ask the subcontractors who'd go out whether they can"),
      msg("With Schedule storms automatically switched on, put a storm's visits on the schedule as its people are told"),
      msg("Email a snow customer you set to be told when its storm is scheduled and when each visit is done, through two Automations rules you can reword or turn off"),
      msg("Show the National Weather Service's winter alerts in force where your snow customers are"),
      msg("Uninstalling hides Snow and stops the notices, and keeps every snow customer and trigger"),
    ],
    connectsWith: "Crewtavo",
    website: "https://crewtavo.com/docs/",
    open: "/snow",
  },
  inventory: {
    developer: "Crewtavo",
    tagline: msg("Parts on every truck, and orders to your suppliers"),
    about:
      msg("Adds Inventory to the sidebar and My truck to each tech's phone. Each truck from Equipment and the shop keeps its own parts, counted from every move: a part a tech logs on a visit comes off their truck and goes on the job, and if they took it from another van, they say so and it comes off that one. Moving parts from the shop or between trucks is one step, so neither count breaks. Count a truck any time and what was off stays in its history. Set how many of each part a truck should carry, and Order what's low makes a draft order to fill it back up, less what's already on order. Send orders to suppliers by email with a PDF, receive what came onto the truck or shelf it went to, and record the supplier's bill. Techs see parts and counts, never what they cost."),
    highlights: [
      { icon: "truck", title: msg("Stock on each truck"), text: msg("Parts used on a visit come off the tech's truck, or the van they took them from.") },
      { icon: "arrowRight", title: msg("Moves, not retyped counts"), text: msg("Shop to truck and van to van in one step, with who and when.") },
      { icon: "package", title: msg("Orders and receiving"), text: msg("Order what's low, send it to the supplier, and receive it onto the truck.") },
    ],
    access: [
      msg("Show Inventory in the menu to everyone on the team, and My truck to crew leads and field crew"),
      msg("Show suppliers, parts orders and what parts cost only to owners, admins and office staff with the Job costs and profit area"),
      msg("Take each part logged on a visit off the truck or shelf it came from"),
      msg("Email parts orders to your suppliers from your business's email"),
      msg("Uninstalling hides Inventory and keeps every truck's stock, order and supplier"),
    ],
    connectsWith: "Crewtavo",
    website: "https://crewtavo.com/docs/",
    open: "/inventory",
  },
  google_business: {
    developer: "Google",
    tagline: msg("Your Google reviews in Crewtavo"),
    about:
      msg("See every Google review of your business in Marketing → Reviews: your rating and how it's trending, how many you've answered and how fast, and which review asks led to a review. Reply right from Crewtavo, starting from a suggestion AI drafts from what the client wrote, and the office hears about new reviews, low ratings first. Each review is matched to the client who left it when only one fits, and that client isn't asked for a review again. Google approves each Crewtavo server's access to reviews first, which takes about 2 weeks, and review asks keep working meanwhile."),
    highlights: [
      { icon: "star", title: msg("Reviews in Marketing"), text: msg("Your rating, a monthly trend, response rate and time to reply, with every review and its reply.") },
      { icon: "sparkle", title: msg("Reply with a suggestion"), text: msg("AI drafts a short reply from what they wrote. Read it, change it, then post it on Google.") },
      { icon: "check", title: msg("Asks stop once they've reviewed"), text: msg("A client matched to their review isn't asked again, and their reminders stop.") },
    ],
    access: [
      msg("See your business's locations"),
      msg("Read your reviews"),
      msg("Post, change and delete the replies you write here, publicly on Google"),
      msg("Post to your Business Profile when you post from Marketing → Social"),
      msg("It can't change or remove your reviews"),
      msg("Needs Marketing - Crewtavo"),
      msg("Uninstalling stops bringing reviews in and keeps the ones already here"),
    ],
    connectsWith: msg("Google sign-in"),
    website: "https://crewtavo.com/docs/connections/google-business-profile/",
    open: "/marketing?tab=reviews",
  },
  meta: {
    developer: "Meta",
    tagline: msg("Post to your Facebook Page and Instagram"),
    about:
      msg("Post job photos your crew marks OK to share, and 4 and 5-star Google reviews as a square picture, to your Facebook Page and its Instagram account from Marketing → Social, now or at a time you pick. AI can draft the caption, and posts never name a client or show their address: photos go up without their location. New 5-star reviews can post by themselves, a few a day, with time to change or cancel each one. It connects through a Meta app you make for your own business in about ten minutes, so nobody else's app sits between you and your Page."),
    highlights: [
      { icon: "camera", title: msg("Job photos"), text: msg("Pick up to 10 photos marked OK to share. Instagram gets them padded to fit, never cropped.") },
      { icon: "star", title: msg("Reviews as pictures"), text: msg("A 4 or 5-star review becomes a square card in your brand colour, with the reviewer's first name and last initial. Automatic posts are 5-star reviews only.") },
      { icon: "calendar", title: msg("Now or later"), text: msg("Schedule posts, change or cancel them before they go, and see each one's link or what went wrong.") },
    ],
    access: [
      msg("Post photos and reviews to the Page and Instagram account you pick, when someone posts or schedules one (or automatic posts are on)"),
      msg("See the Pages you manage and the Instagram accounts linked to them"),
      msg("It can't read your messages, comments or ads"),
      msg("Needs Marketing - Crewtavo"),
      msg("Uninstalling signs your Meta app out of your Page and keeps the posts already made"),
    ],
    connectsWith: msg("Your own Meta app"),
    website: "https://crewtavo.com/docs/connections/facebook-and-instagram/",
    open: "/marketing?tab=social",
  },
  google_calendar: {
    developer: "Google",
    tagline: msg("Your Google calendars on the schedule, and visits on Google"),
    about:
      msg("See appointments from your Google calendars next to your crews' visits, so nobody books over a supplier meeting or a day off. Crewtavo can also put every visit on a Google calendar it makes for you and keep it up to date as the schedule changes, so anyone you share it with sees the day on their phone."),
    highlights: [
      { icon: "calendar", title: msg("Pick your calendars"), text: msg("Choose which calendars show on the schedule. Each one can belong to a crew.") },
      { icon: "clock", title: msg("Find a time knows"), text: msg("Busy time on those calendars counts when Crewtavo suggests an open slot.") },
      { icon: "calendarCheck", title: msg("Visits on Google"), text: msg("New, moved and finished visits show up in Google Calendar too, so the day is on everyone's phone.") },
    ],
    access: [
      msg("See the list of your calendars"),
      msg("Read events on the calendars you choose to show"),
      msg("Make one calendar for your visits and keep it up to date"),
      msg("It can't change or delete any of your own events"),
    ],
    connectsWith: msg("Google sign-in"),
    steps: [
      msg("In Google Calendar on a computer, open Settings (the gear at the top)."),
      msg("Under Settings for my calendars, click the calendar."),
      msg("In Integrate calendar, copy the Secret address in iCal format."),
    ],
    website: "https://calendar.google.com/",
    open: "/schedule",
  },
  zoho_calendar: {
    developer: "Zoho",
    tagline: msg("Zoho calendars on your schedule"),
    about:
      msg("Show any Zoho calendar next to your crews' visits: the office calendar, a crew's calendar or someone's days off. Crewtavo reads it from its private ICS link, including repeating events and the changes made to them."),
    highlights: CALENDAR_HIGHLIGHTS,
    access: LINK_ACCESS,
    connectsWith: msg("Calendar link (ICS)"),
    steps: [
      msg("In Zoho Calendar, open the calendar's settings (Settings, then My Calendars, or the ⋮ menu next to it)."),
      msg("Under Share or Publish, turn on the private address."),
      msg("Copy the private ICS link."),
    ],
    website: "https://www.zoho.com/calendar/",
    open: "/schedule",
  },
  outlook_calendar: {
    developer: "Microsoft",
    tagline: msg("Outlook and Microsoft 365 calendars on your schedule"),
    about:
      msg("Show Outlook.com, Microsoft 365 and Exchange calendars next to your crews' visits. Crewtavo reads a published calendar's ICS link, with Outlook's time zones, repeating meetings and free or busy time."),
    highlights: CALENDAR_HIGHLIGHTS,
    access: LINK_ACCESS,
    connectsWith: msg("Calendar link (ICS)"),
    steps: [
      msg("In Outlook on the web, open Settings, then Calendar, then Shared calendars."),
      msg("Under Publish a calendar, pick the calendar and Can view all details, then Publish."),
      msg("Copy the ICS link (not the HTML one)."),
    ],
    website: "https://outlook.office.com/calendar/",
    open: "/schedule",
  },
  apple_calendar: {
    developer: "Apple",
    tagline: msg("iCloud calendars on your schedule"),
    about:
      msg("Show calendars from iPhone, iPad and Mac (iCloud) next to your crews' visits. Turn on Public Calendar for the calendar and add its link here. Anyone with that link can see the calendar, so Crewtavo keeps it encrypted."),
    highlights: CALENDAR_HIGHLIGHTS,
    access: LINK_ACCESS,
    connectsWith: msg("Calendar link (webcal)"),
    steps: [
      msg("On iPhone, open Calendar and tap Calendars at the bottom."),
      msg("Tap ⓘ next to the calendar and turn on Public Calendar."),
      msg("Tap Share Link, then Copy. (On a Mac or at icloud.com, the share button next to the calendar has the same option.)"),
    ],
    website: "https://www.icloud.com/calendar/",
    open: "/schedule",
  },
  ics_calendar: {
    developer: msg("Any calendar app"),
    tagline: msg("Any calendar with an ICS or webcal link"),
    about:
      msg("Yahoo, Fastmail, Proton, Nextcloud, booking and rental tools, holiday and school calendars: if it gives you a subscribe link, its events can sit next to your crews' visits."),
    highlights: CALENDAR_HIGHLIGHTS,
    access: LINK_ACCESS,
    connectsWith: msg("Calendar link (ICS)"),
    steps: [
      msg("In your calendar app, look for Share, Publish, Export or Subscribe."),
      msg("Copy the link that ends in .ics or starts with webcal://."),
    ],
    website: "https://en.wikipedia.org/wiki/ICalendar",
    open: "/schedule",
  },
  tavily: {
    developer: "Tavily",
    tagline: msg("Web search for the Assistant, on your own key"),
    about:
      msg("Tavily is a search service made for AI assistants. With it connected, the Assistant can search the web and read pages in a chat: what's happening now, prices, or what your own records don't hold. Crewtavo's AI services mostly search on their own; this is for the ones that can't — a model on Vercel AI Gateway or on your own computer, or a ChatGPT plan that doesn't allow it. Searching costs about half a cent to a cent each time, billed by Tavily to your own account; what each search cost is counted in the company's AI budgets. Who may search is set in Settings → AI assistants, and each chat has a Web pill to turn it off there."),
    highlights: [
      { icon: "globe", title: msg("The web in a chat"), text: msg("Ask what's happening now or what something costs, with the pages it used linked.") },
      { icon: "shieldCheck", title: msg("Careful with what it reads"), text: msg("Only links you typed or a search returned are opened, and changes after reading wait for your OK.") },
      { icon: "dollar", title: msg("Counted in budgets"), text: msg("Each search's cost joins the AI budgets under Settings → AI assistants.") },
    ],
    access: [
      msg("Send Tavily the words of each search the Assistant makes — never your records or clients"),
      msg("Tavily bills your account directly for searches"),
      msg("Uninstalling removes your key from Crewtavo"),
    ],
    connectsWith: msg("Key from Tavily"),
    website: "https://www.tavily.com/",
  },
  brave: {
    developer: "Brave",
    tagline: msg("Web search for the Assistant, on your own key"),
    about:
      msg("Brave Search is an independent search index with an API for apps. With it connected, the Assistant can search the web and read pages in a chat: what's happening now, prices, or what your own records don't hold. Crewtavo's AI services mostly search on their own; this is for the ones that can't — a model on Vercel AI Gateway or on your own computer, or a ChatGPT plan that doesn't allow it. Searches are billed by Brave to your own account (about $5 per thousand, with a free monthly allowance); what each search cost is counted in the company's AI budgets. Who may search is set in Settings → AI assistants, and each chat has a Web pill to turn it off there."),
    highlights: [
      { icon: "globe", title: msg("The web in a chat"), text: msg("Ask what's happening now or what something costs, with the pages it used linked.") },
      { icon: "shieldCheck", title: msg("Careful with what it reads"), text: msg("Only links you typed or a search returned are opened, and changes after reading wait for your OK.") },
      { icon: "dollar", title: msg("Counted in budgets"), text: msg("Each search's cost joins the AI budgets under Settings → AI assistants.") },
    ],
    access: [
      msg("Send Brave the words of each search the Assistant makes — never your records or clients"),
      msg("Brave bills your account directly for searches"),
      msg("Uninstalling removes your key from Crewtavo"),
    ],
    connectsWith: msg("Key from Brave Search"),
    website: "https://brave.com/search/api/",
  },
  searxng: {
    developer: "SearXNG",
    tagline: msg("Web search for the Assistant, on a server you run"),
    about:
      msg("SearXNG is a free, self-hosted search server: it asks the big search engines and brings their results together, with nothing billed and nothing tracked. Run one yourself (a small Docker container), give Crewtavo its address, and the Assistant can search the web and read pages in a chat — for the AI services that can't search on their own: a model on Vercel AI Gateway or on your own computer, or a ChatGPT plan that doesn't allow it. Searching costs nothing per use. Who may search is set in Settings → AI assistants, and each chat has a Web pill to turn it off there."),
    highlights: [
      { icon: "globe", title: msg("The web in a chat"), text: msg("Ask what's happening now or what something costs, with the pages it used linked.") },
      { icon: "cloud", title: msg("Your own server"), text: msg("Free software you run yourself: no key, no per-search bill.") },
      { icon: "shieldCheck", title: msg("Careful with what it reads"), text: msg("Only links you typed or a search returned are opened, and changes after reading wait for your OK.") },
    ],
    access: [
      msg("Send your SearXNG server the words of each search the Assistant makes — never your records or clients"),
      msg("Your server asks the search engines it was set up with, under their terms"),
      msg("Uninstalling removes the server's address from Crewtavo"),
    ],
    connectsWith: msg("Your server's address"),
    website: "https://docs.searxng.org/",
  },
  anthropic: {
    developer: "Anthropic",
    tagline: msg("Crewtavo's AI on your own Anthropic key"),
    about:
      msg("Power Crewtavo's own AI with Claude: rewriting a message, drafting a quote, a campaign, a caption or a reply to a review, answering a crew's question from your guides, and reading receipts. It also answers in the Assistant, Crewtavo's own AI chat, which looks things up and makes changes as the person asking. Add your Anthropic API key and everyone's asks, and anything Crewtavo drafts by itself, use it; Anthropic bills your account for what's used. Only what an ask is about goes to Anthropic: the message to rewrite, the request and price list a quote is drafted from, the review a reply answers, the parts of your guides that match a question, the receipt to read. To use Crewtavo from inside Claude instead, add the connector in Settings → AI assistants."),
    highlights: [
      { icon: "sparkle", title: msg("Drafts and answers"), text: msg("Rewrites, quote and campaign drafts, captions, review replies and answers from your guides.") },
      { icon: "receipt", title: msg("Receipts read for you"), text: msg("A photo or a supplier's invoice fills in the expense for you to check, once you turn reading on.") },
      { icon: "dollar", title: msg("Billed to you"), text: msg("Anthropic bills your own account for what Crewtavo's AI uses.") },
    ],
    access: [
      msg("Send Anthropic what an ask is about: the message to rewrite, the request and price list a quote is drafted from, the review a reply answers, the receipt to read"),
      msg("Send the parts of your guides that match a question, to answer it"),
      msg("In the Assistant chat, send what someone asks and what it looks up to answer: the records that person's role can see. It changes things only as that person, within the limit set for their role"),
      msg("Anthropic bills your account directly for what's used"),
      msg("Uninstalling removes your key from Crewtavo"),
    ],
    connectsWith: msg("Key from Anthropic"),
    website: "https://claude.ai/",
  },
  open_meteo: {
    developer: "Open-Meteo",
    tagline: msg("For commercial use, with your own key. Non-commercial use is included in Crewtavo."),
    about:
      msg("This app is for commercial use of Open-Meteo. Non-commercial use is already included in Crewtavo, with nothing to add: Open-Meteo's free service is a choice in Settings → Weather rules, and it's where the forecast for a property outside the United States comes from when the source is the US National Weather Service, as it is until you change it. Open-Meteo's terms keep that free service to non-commercial use. A paid Open-Meteo plan comes with a key and a commercial licence: paste the key here, then pick Open-Meteo (commercial) in Settings → Weather rules, and every forecast, for the weather warnings on visits and for Snow, is asked of the paid service with your key. The forecasts are the same ones. Remove the key and forecasts go back to the National Weather Service."),
    highlights: [
      { icon: "cloudSnow", title: msg("The same forecasts"), text: msg("Hour by hour and ten days out, for every property.") },
      { icon: "check", title: msg("Licensed for business"), text: msg("Open-Meteo's paid plans allow commercial use. Its free service, built in, doesn't.") },
      { icon: "settings", title: msg("One switch"), text: msg("Pick it in Settings → Weather rules once the key is in.") },
    ],
    access: [
      msg("Ask Open-Meteo's paid service for forecasts with your key, sending only each property's location"),
      msg("Nothing else: no clients, prices or anything else from Crewtavo"),
      msg("Open-Meteo bills your account directly"),
    ],
    connectsWith: msg("Key from Open-Meteo"),
    website: "https://open-meteo.com/en/pricing",
    open: "/settings?tab=weather",
  },
  fal: {
    developer: "fal",
    tagline: msg("Find all the paving or lawn in view at once"),
    about:
      msg("With fal.ai, Find everything in view outlines all the asphalt and concrete on the aerial at once, cuts the islands and buildings out of the lot, and counts the striped stalls. For a lawn, it outlines the grass with the buildings cut out and marks each tree, trampoline and play set to trim around. A takeoff starts drawn and you check it instead of tracing it. It runs Meta's Segment Anything model (SAM 3) on fal.ai, with your own fal.ai account: about half a cent for each thing it looks for, billed by fal. Only the aerial picture of the property you're measuring goes to fal.ai. Without it, the free Find in Measure still outlines one lot or lawn at a time, right in the browser, but can't pick out trees or play sets."),
    highlights: [
      { icon: "sparkle", title: msg("Outlined for you"), text: msg("Asphalt and concrete come back as shapes on the map, each marked as its takeoff item and ready to edit.") },
      { icon: "scissors", title: msg("Islands cut out"), text: msg("Planted islands and buildings in the lot come out of the asphalt, so sealcoat isn't priced on grass.") },
      { icon: "pin", title: msg("Stalls and trees counted"), text: msg("Striped stalls are counted where the imagery is sharp enough to see the lines, and a lawn's trees and play sets are marked to price the trimming.") },
    ],
    access: [msg("Send fal.ai the aerial picture of the property when someone uses Find everything in view in Measure"), msg("Nothing else: no clients, prices or anything else from Crewtavo"), "fal.ai bills your account directly, about half a cent per thing found"],
    connectsWith: msg("Key from fal.ai"),
    website: "https://fal.ai/",
    open: "/measure",
  },
  chatgpt: {
    developer: "OpenAI",
    tagline: msg("Crewtavo's AI on your OpenAI key or your ChatGPT plan"),
    about:
      msg("Power Crewtavo's own AI with OpenAI: rewriting a message, drafting a quote, a campaign, a caption or a reply to a review, answering a crew's question from your guides, and reading receipts. With an API key it also answers in the Assistant, Crewtavo's own AI chat, which looks things up and makes changes as the person asking. There are two ways, and you can use both. An OpenAI API key is for the whole company: everyone's asks, and anything Crewtavo drafts by itself, use it, and OpenAI bills your API account for what's used. Continue with ChatGPT is each person's own: sign in with your ChatGPT account and what you ask the AI yourself is answered on your ChatGPT Plus or Pro plan, never anyone else's asks. Only what an ask is about goes to OpenAI: the message to rewrite, the request and price list a quote is drafted from, the review a reply answers, the parts of your guides that match a question, the receipt to read. To use Crewtavo from inside ChatGPT instead, add the connector in Settings → AI assistants."),
    highlights: [
      { icon: "sparkle", title: msg("Drafts and answers"), text: msg("Rewrites, quote and campaign drafts, captions, review replies and answers from your guides.") },
      { icon: "receipt", title: msg("Receipts read for you"), text: msg("A photo or a supplier's invoice fills in the expense for you to check, once you turn reading on.") },
      { icon: "user", title: msg("A key, or your own plan"), text: msg("One OpenAI key for the whole company, or each person's ChatGPT plan for what they ask themselves.") },
    ],
    access: [
      msg("Send OpenAI what an ask is about: the message to rewrite, the request and price list a quote is drafted from, the review a reply answers, the receipt to read"),
      msg("Send the parts of your guides that match a question, to answer it"),
      msg("In the Assistant chat (with an API key), send what someone asks and what it looks up to answer: the records that person's role can see. It changes things only as that person, within the limit set for their role"),
      msg("With an API key, OpenAI bills your API account directly for what's used"),
      msg("With Continue with ChatGPT, your own ChatGPT plan pays for what you ask yourself, and what you ask goes to OpenAI on your own account"),
      msg("Uninstalling removes your key from Crewtavo and signs your ChatGPT plan out"),
    ],
    connectsWith: msg("OpenAI key or ChatGPT sign-in"),
    website: "https://chatgpt.com/",
  },
  openrouter: {
    developer: "OpenRouter",
    tagline: msg("Hundreds of AI models for the Assistant, on one key"),
    about:
      msg("OpenRouter is one account for AI models from many makers: Anthropic, OpenAI, Google, Meta, Mistral, DeepSeek and dozens more, some of them free. Add your OpenRouter key and Crewtavo's Assistant offers them all: the most used sit in its model menu, and the rest are a search away, each with its price. OpenRouter bills your account for what's used, and what each answer cost counts toward the monthly AI budgets you set in Settings → AI assistants. It powers the Assistant chat only: writing help, answers from your guides and receipt reading still use Claude or ChatGPT. What the Assistant looks up to answer someone goes to OpenRouter and on to the maker of the model they picked, so pick models from makers you're comfortable sending your business's records to."),
    highlights: [
      { icon: "sparkle", title: msg("Any model you like"), text: msg("Search hundreds of models by name or maker, with each one's price beside it.") },
      { icon: "dollar", title: msg("One bill, held to budget"), text: msg("OpenRouter bills your account, and each answer's real cost counts toward your team's AI budgets.") },
      { icon: "lock", title: msg("Held to each person's role"), text: msg("Whatever the model, the Assistant sees and changes only what the person asking can.") },
    ],
    access: [
      msg("Send OpenRouter, and through it the maker of the model picked, what someone asks the Assistant and what it looks up to answer: the clients, jobs, quotes and other records that person's role can see"),
      msg("Nothing on its own: it works only when someone asks, as that person, within the limit set for their role"),
      msg("OpenRouter bills your account directly for what's used"),
      msg("Uninstalling removes your key from Crewtavo"),
    ],
    connectsWith: msg("Key from OpenRouter"),
    website: "https://openrouter.ai/",
    open: "/assistant",
  },
  vercel_gateway: {
    developer: "Vercel",
    tagline: msg("Many AI models on one key, or a few on a flat monthly Token Pass"),
    about:
      msg("Vercel AI Gateway is one key for AI models from many makers: Anthropic, OpenAI, Google, DeepSeek, Moonshot AI, Z.ai and more. Vercel also sells Token Pass, a flat monthly plan that covers a few open models up to a limit, so you know what the AI costs before the month starts. Add your key and choose: every model, where Vercel uses your Token Pass first for the ones it covers and your AI Gateway credits for the rest, or Token Pass models only, which never touches your credits. What an answer costs your credits counts toward the monthly AI budgets you set in Settings → AI assistants; an answer Token Pass covers counts as nothing. It powers the Assistant chat only: writing help, answers from your guides and receipt reading still use Claude or ChatGPT. What the Assistant looks up to answer someone goes to Vercel and on to whoever runs the model they picked. Crewtavo has Vercel use only companies that don't train their AI on it, and leaves out models that no such company runs. Still, pick models you're comfortable sending your business's records to."),
    highlights: [
      { icon: "dollar", title: msg("A flat price, if you want one"), text: msg("With Token Pass models only, the Assistant stops at your plan's limit instead of billing you more.") },
      { icon: "sparkle", title: msg("Or any model"), text: msg("Search hundreds of models by name or maker, with each one's price beside it.") },
      { icon: "lock", title: msg("Held to each person's role"), text: msg("Whatever the model, the Assistant sees and changes only what the person asking can.") },
    ],
    access: [
      msg("Send Vercel, and through it whoever runs the model picked, what someone asks the Assistant and what it looks up to answer: the clients, jobs, quotes and other records that person's role can see"),
      msg("Nothing on its own: it works only when someone asks, as that person, within the limit set for their role"),
      msg("Vercel bills your team directly, for Token Pass and for any credits used"),
      msg("Uninstalling removes your key from Crewtavo"),
    ],
    connectsWith: msg("Key from Vercel"),
    website: "https://vercel.com/ai-gateway",
    open: "/assistant",
  },
  ollama: {
    developer: "Ollama",
    tagline: msg("Open AI models for the Assistant, on Ollama's cloud or your own computer"),
    about:
      msg("Ollama runs open AI models: Qwen, Gemma, DeepSeek, gpt-oss and many more. Use it two ways. With Ollama Cloud, Ollama runs the models and you add a key from your Ollama account. With a computer or server of your own that runs Ollama, you give Crewtavo its address, and what the Assistant looks up never leaves your own machines. Either way, Crewtavo's Assistant offers the models that can use tools, in its model menu. It powers the Assistant chat only: writing help, answers from your guides and receipt reading still use Claude or ChatGPT. Ollama doesn't charge for each answer (its cloud is a plan with its own limits, and your own computer is yours), so its answers don't count toward the monthly AI budgets. Models that can see take photos; none of them read PDFs here. A model on your own computer needs room for a long conversation, since the Assistant works with about 150 tools: bigger models on a computer with plenty of memory answer better and faster."),
    highlights: [
      { icon: "lock", title: msg("Can stay on your own computer"), text: msg("With your own server, what the Assistant reads to answer goes to it and nowhere else.") },
      { icon: "sparkle", title: msg("Open models"), text: msg("Pick from the models your server has pulled, or Ollama's cloud models, right in the Assistant's menu.") },
      { icon: "dollar", title: msg("No charge for each answer"), text: msg("Your own computer costs nothing to ask. Ollama's cloud is a plan, not a bill for each answer.") },
    ],
    access: [
      msg("Send Ollama's cloud, or the server whose address you give, what someone asks the Assistant and what it looks up to answer: the clients, jobs, quotes and other records that person's role can see"),
      msg("Nothing on its own: it works only when someone asks, as that person, within the limit set for their role"),
      msg("Ask your own server only at the address you give, and one on a private network only when whoever runs Crewtavo allows it"),
      msg("Uninstalling removes your key from Crewtavo"),
    ],
    connectsWith: msg("Ollama Cloud key, or your server's address"),
    website: "https://ollama.com/",
    open: "/assistant",
  },
  quickbooks: {
    developer: "Intuit",
    tagline: msg("Your books, without typing anything twice"),
    about:
      msg("When QuickBooks Online is your book of record, Crewtavo sends clients, invoices and payments there as they happen. Your bookkeeper works in QuickBooks; your team works in Crewtavo."),
    highlights: [
      { icon: "invoice", title: msg("Invoices"), text: msg("Sent invoices arrive with their lines, discounts and tax, and keep up when they change.") },
      { icon: "dollar", title: msg("Payments"), text: msg("Each payment is recorded against the right invoice.") },
      { icon: "users", title: msg("Customers"), text: msg("Clients are matched by name, or added.") },
    ],
    access: [msg("Read your company's name"), msg("Add customers, invoices and payments, and update or void the invoices it added")],
    connectsWith: msg("Intuit sign-in"),
    website: "https://quickbooks.intuit.com/",
    open: "https://qbo.intuit.com/",
    beta: msg("This sync hasn't been proven against every kind of QuickBooks account yet, so check the first few invoices in QuickBooks."),
  },
  zoho_books: {
    developer: "Zoho",
    tagline: msg("Your books, without typing anything twice"),
    about:
      msg("When Zoho Books is your book of record, Crewtavo sends clients, invoices and payments there as they happen, in whichever Zoho data center your account lives."),
    highlights: [
      { icon: "invoice", title: msg("Invoices"), text: msg("Sent invoices arrive with their lines and discounts, and their tax as an adjustment, and keep up when they change.") },
      { icon: "dollar", title: msg("Payments"), text: msg("Each payment is recorded against the right invoice.") },
      { icon: "users", title: msg("Contacts"), text: msg("Clients are added as customers.") },
    ],
    access: [msg("Read your organization's name"), msg("Add contacts, invoices and payments, and update or void the invoices it added")],
    connectsWith: msg("Zoho sign-in"),
    website: "https://www.zoho.com/books/",
    open: "https://books.zoho.com/",
    beta: msg("This sync hasn't been proven against every kind of Zoho Books account yet, so check the first few invoices in Zoho Books."),
  },
  stripe: {
    developer: "Stripe",
    tagline: msg("Invoices, payments and deposits, in step with Stripe"),
    about:
      msg("Invoices you send from Crewtavo go to Stripe too, and clients pay them by card or bank from their link or client portal, once. Invoices you make in Stripe, like a big job you'd rather bill by hand, come into Crewtavo by themselves. Every payment shows the fee Stripe kept and the bank deposit it arrived in, and your past invoices can come in from Stripe without anyone being emailed."),
    highlights: [
      { icon: "invoice", title: msg("Both ways"), text: msg("Sent invoices appear in Stripe; invoices made in Stripe come in here.") },
      { icon: "dollar", title: msg("Paid once"), text: msg("Card or bank. A bank payment shows as on its way until it clears.") },
      { icon: "receipt", title: msg("Fees and deposits"), text: msg("See what Stripe kept and which deposit each payment arrived in.") },
    ],
    access: [
      msg("Add customers, invoices and invoice items, and void invoices it made"),
      msg("Read invoices, payments, refunds, disputes and deposits"),
      msg("Add one webhook to your account so payments show up right away"),
      msg("Save cards for clients who agree, charge them, and refund payments"),
    ],
    connectsWith: msg("Key from Stripe"),
    website: "https://stripe.com/",
    open: "https://dashboard.stripe.com/",
  },
  abc_supply: {
    developer: msg("ABC Supply"),
    tagline: msg("Your own material prices in every roofing estimate"),
    about:
      msg("Connect your ABC Supply account and your estimates price their materials at your branch, at your prices: the shingles, underlayment, drip edge and everything else, in whole bundles, rolls and pieces. Pick each material from ABC's catalog once and say how many go into a square or a foot; after that every roof you measure comes out with exactly what to order and what it costs, next to the labor and your margin. Connecting also adds a Catalog to Roofing: ABC's items at your branch with your price on each, what your account buys most up front, every color and size with its specs, and your materials checked with ABC in one tap, so one ABC stops carrying is swapped out everywhere it's used. It uses an app you make in ABC's developer portal for your own company, so your prices stay between you and ABC."),
    highlights: [
      { icon: "search", title: msg("A catalog in Roofing"), text: msg("Browse ABC's items at your branch with your price on each: what you buy most, every color and size, and its specs.") },
      { icon: "roofing", title: msg("Priced from the roof"), text: msg("Squares and edges from the measurement become bundles, rolls and pieces, rounded up, at today's prices.") },
      { icon: "dollar", title: msg("Costs you can see"), text: msg("Each material, what it comes to, and the materials total sit next to the labor and the margin.") },
    ],
    access: [
      msg("Read your ABC account and branch, and ABC's catalog"),
      msg("Ask ABC for your prices on the materials your estimates use"),
      msg("Nothing else: it can't place orders or see your invoices"),
      msg("Prices are kept with your price list and estimates, never shown next to another supplier's"),
    ],
    connectsWith: msg("Keys from ABC Supply"),
    website: "https://www.abcsupply.com/",
    open: "/roofing/catalog",
  },
  lob: {
    developer: "Lob",
    tagline: msg("Postcards to your clients' mailboxes"),
    about:
      msg("Turn a campaign into a postcard: pick a size, put one of your job photos or any picture on the front and a short note on the back, and Lob prints and mails one to each client in the segment you choose, with your return address. Connect your own Lob account with its secret key. Start with the test key: Lob makes every card so you can see it in your Lob dashboard, but prints and mails nothing. Switch to the live key when you're ready, and Lob bills your account for each card it mails."),
    highlights: [
      { icon: "image", title: msg("Your photo on the front"), text: msg("A job photo, its drawn-on copy, or any picture you upload.") },
      { icon: "users", title: msg("The clients you pick"), text: msg("The same segments as email campaigns, with a full mailing address.") },
      { icon: "check", title: msg("Test before you mail"), text: msg("A test key makes the cards without mailing or charging anything.") },
    ],
    access: [msg("Make postcards in your Lob account, one for each client in a campaign"), msg("Read your Lob account to check the key"), msg("Nothing else: it can't see your other mail or billing")],
    connectsWith: msg("Key from Lob"),
    website: "https://www.lob.com/",
    open: "/marketing?tab=campaigns",
  },
  twilio: {
    developer: "Twilio",
    tagline: msg("Texts that reach your clients"),
    about:
      msg("Send visit reminders and on-my-way texts, and keep two-way conversations with clients in Messages. Connect your own Twilio account with three things from your Twilio console: your Account SID, your Auth Token and your number. Crewtavo checks them with Twilio before saving, texts from your number, and can point the number's replies at Messages for you. Twilio bills you directly for what you send."),
    highlights: [
      { icon: "bell", title: msg("Reminders"), text: msg("The day before, so clients leave the gate open.") },
      { icon: "truck", title: msg("On my way"), text: msg("One tap from the field when a crew heads out.") },
      { icon: "messages", title: msg("Conversations"), text: msg("Replies land in Messages for the whole office.") },
    ],
    access: [msg("Send texts from your number"), msg("Receive replies, and stop texting anyone who texts STOP"), msg("Set where your number sends incoming texts, only when you ask")],
    connectsWith: msg("Your Twilio account"),
    website: "https://www.twilio.com/",
    open: "/messages",
  },
  quo: {
    developer: "Quo",
    tagline: msg("Texts and calls from your Quo (OpenPhone) number"),
    about:
      msg("Quo, once called OpenPhone, is a phone system for small businesses. Connect your Quo workspace with an API key and pick one of its numbers: visit reminders, on-my-way texts and the texts you send from Messages then go out from that number, and show in your Quo inbox. Replies come into Messages, texts your team sends from the Quo app land on the client's timeline, and so do the number's calls, answered, missed or a voicemail, with Quo's summary, next steps and the voicemail's words. Calls from numbers that aren't clients wait under Unknown numbers in Messages, like texts do. Past texts and calls can be brought in too. Quo charges for texts sent through its API from your workspace's prepaid credits (about $0.01 a segment, per Quo's pricing page), and call summaries need a Quo plan that has them (Business or Scale). If you also have Twilio connected, Quo takes over your texts while it's connected."),
    highlights: [
      { icon: "messages", title: msg("Your Quo number"), text: msg("Reminders and replies go out from the number your clients already know, and show in Quo too.") },
      { icon: "phone", title: msg("Calls on the timeline"), text: msg("Missed calls, voicemails and Quo's call summaries, on the client they were with.") },
      { icon: "download", title: msg("Your history too"), text: msg("Bring in past texts and calls. Running it again never adds one twice.") },
    ],
    access: [
      msg("Send texts from your Quo number"),
      msg("Receive replies, texts sent from the Quo app and the number's calls, with Quo's summaries"),
      msg("Set up a webhook in your Quo workspace"),
    ],
    connectsWith: msg("Your Quo workspace"),
    website: "https://www.quo.com/",
    open: "/messages",
  },
  sveltia: {
    developer: "Sveltia",
    tagline: msg("Edit your website without leaving Crewtavo"),
    about:
      msg("Sveltia CMS is the editor many fast, modern websites come with: pages, blog posts, services and photos, with a preview as you type. Add your website's address once and Website appears in the menu with your editor right there, next to your clients and schedule. Sign in the way you do on your site, with GitHub or a token, and changes save to your website exactly as they do when you open it on its own. Decap CMS (once called Netlify CMS) works too."),
    highlights: [
      { icon: "globe", title: msg("Your site, in Crewtavo"), text: msg("Website in the menu opens your site's editor, for owners, admins and anyone with Marketing.") },
      { icon: "edit", title: msg("Pages, posts and photos"), text: msg("Write a post, change a price or swap a photo, and see it as visitors will before it goes live.") },
      { icon: "lock", title: msg("Your own sign-in"), text: msg("Sign in with GitHub, as you do on your site. Crewtavo never sees it.") },
    ],
    access: [
      msg("Show your website's editor (its /admin page) inside Crewtavo"),
      msg("Read that page and its settings, to check the editor is there and where it saves"),
      msg("Nothing else: it can't see your sign-in or change your website. Sveltia saves your edits, as it does on your site"),
    ],
    connectsWith: msg("Your website's address"),
    website: "https://sveltiacms.app/",
    open: "/website",
  },
};

/** Shown when an app has no entry above (a newer API than this web app). */
export const infoFor = (app: Pick<AppRow, "id" | "name" | "description" | "docs">): AppInfo =>
  APP_INFO[app.id] ?? { developer: app.name, tagline: app.description, about: app.description, highlights: [], access: [], connectsWith: "", website: app.docs };
