/** The Hono app. server.ts serves it, with the web app and the background-task scheduler. */
import { isLocale, msg, translator } from "@crewtavo/core/i18n";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { translateError } from "@crewtavo/core/i18n/patterns";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { secureHeaders } from "hono/secure-headers";
import { routePath } from "hono/route";
import type { AppEnv } from "./env";
import { bearerToken } from "./lib/auth";
import { safeEqual } from "./lib/crypto";
import { HttpError, isClientPath, requestTranslator } from "./lib/http";
import { reportError } from "./lib/monitoring";
import { noteServerProblem } from "./lib/problemCounts";
import { mcp } from "./mcp";
import { account } from "./routes/account";
import { analytics, pageViews } from "./routes/analytics";
import { address, addressWellKnown } from "./routes/address";
import { apiSettings } from "./routes/apiSettings";
import { apiV1 } from "./routes/apiV1";
import { apps } from "./routes/apps";
import { chatgpt } from "./routes/chatgpt";
import { automations } from "./routes/automations";
import { autopay } from "./routes/autopay";
import { memberships } from "./routes/memberships";
import { backups } from "./routes/backups";
import { usageReports } from "./routes/usageReports";
import { calendar } from "./routes/calendar";
import { calendarShares } from "./routes/calendarShares";
import { bookingLinks } from "./routes/meetings";
import { assistant } from "./routes/assistant";
import { assistantWebsites } from "./routes/assistantWebsites";
import { assistantCampaigns } from "./routes/assistantCampaigns";
import { assistantVoice } from "./routes/assistantVoice";
import { chat } from "./routes/chat";
import { chatDirect } from "./routes/chatDirect";
import { chatThreads } from "./routes/chatThreads";
import { chatPrefs } from "./routes/chatPrefs";
import { chatSeen } from "./routes/chatSeen";
import { chatField } from "./routes/chatField";
import { chatLinks } from "./routes/chatLinks";
import { chatSaved } from "./routes/chatSaved";
import { chatTavo } from "./routes/chatTavo";
import { chatSearch } from "./routes/chatSearch";
import { documentPdfRoutes } from "./routes/documentPdf";
import { drive } from "./routes/drive";
import { email } from "./routes/email";
import { googleReviews } from "./routes/googleReviews";
import { jobPay } from "./routes/jobPay";
import { marketing } from "./routes/marketing";
import { materials } from "./routes/materials";
import { receipts } from "./routes/receipts";
import { messages } from "./routes/messages";
import { metrics } from "./routes/metrics";
import { quo } from "./routes/quo";
import { packages } from "./routes/packages";
import { pay } from "./routes/pay";
import { paving } from "./routes/paving";
import { postcards } from "./routes/postcards";
import { publicRoutes } from "./routes/public";
import { push } from "./routes/push";
import { railway } from "./routes/railway";
import { roofing } from "./routes/roofing";
import { snow } from "./routes/snow";
import { inventory } from "./routes/inventory";
import { fieldPay } from "./routes/fieldPay";
import { sales } from "./routes/sales";
import { schedule } from "./routes/schedule";
import { recovery } from "./routes/recovery";
import { reviewCompare } from "./routes/reviewCompare";
import { setup } from "./routes/setup";
import { guideShares } from "./routes/guideShares";
import { showcases } from "./routes/showcases";
import { signInCodes } from "./routes/signInCodes";
import { signing } from "./routes/signing";
import { social } from "./routes/social";
import { storage } from "./routes/storage";
import { subOffers } from "./routes/subOffers";
import { subs } from "./routes/subs";
import { formInbox, formTooLarge, formVisitorLimit, websiteForms } from "./routes/websiteForms";
import { runTask, TASKS, type TaskName } from "./tasks";

installSpanish();

export const app = new Hono<AppEnv>();

const secure = secureHeaders({ crossOriginResourcePolicy: false });
// A website form's pages (routes/websiteForms.ts) show where the form was, and site builders put
// their HTML blocks in a frame of their own (Wix, GoDaddy, Google Sites): they hold nothing to protect.
const framable = secureHeaders({ crossOriginResourcePolicy: false, xFrameOptions: false });
app.use((c, next) => (c.req.path.startsWith("/f/") ? framable(c, next) : secure(c, next)));
// The request's language, sent by the web app only while people may choose one. Even then it is
// English until that choice is on: translator() is the one gate, so no route has to know about it.
app.use(async (c, next) => {
  const asked = c.req.header("x-crewtavo-locale");
  const t = translator(isLocale(asked) ? asked : null);
  c.set("locale", t.locale);
  c.set("t", requestTranslator(c.req.path, t));
  await next();
});
// Bodies are read into memory, so one huge request could exhaust it. The biggest real one is a
// quote approval with a drawn signature (a few hundred KB); files go straight to Storage. Calendar
// files are the exception: their events are read from them (up to 10 MB of text, sent as JSON). So
// is an application to a careers form, which sends its résumé with it (up to 3 files of 10 MB each,
// packages/core/src/careers.ts): a website's form can't upload to Storage first.
const TOO_LARGE = msg("That's too large to send.");
const NOT_FOUND = msg("Not found");
const tooLarge = (c: Context<AppEnv>) => c.json({ error: c.var.t(TOO_LARGE) }, 413);
const smallBody = bodyLimit({ maxSize: 2 * 1024 * 1024, onError: tooLarge });
const calendarFile = bodyLimit({ maxSize: 12 * 1024 * 1024, onError: tooLarge });
const CALENDAR_FILE = /^\/api\/calendars\/(file|[0-9a-f-]{36}\/file)$/i;
// A spreadsheet the Sheet screen puts away carries its workbook as JSON (routes/assistant.ts): bigger than the bytes it writes.
const SHEET_WRITE = /^\/api\/assistant\/sheet$/i;
// A document to make into a PDF carries its signatures as drawn (services/documentPdf.ts).
const DOCUMENT_PDF = /^\/api\/public\/documents\/[^/]+$/;
// A receipt to read is sent with it (up to 8 MB, as base64: routes/receipts.ts): it isn't stored until the expense is saved.
const RECEIPT_READ = /^\/api\/receipts\/read$/;
// Talking to Tavo sends a recording a couple of minutes at a time (routes/assistantVoice.ts, which holds each to 8 MB).
const VOICE_PIECE = /^\/api\/assistant\/voice$/;
const formPost = bodyLimit({ maxSize: 32 * 1024 * 1024, onError: (c) => formTooLarge(c) });
const FORM_ADDRESS = /^\/f\/[a-z0-9]{8,32}$/;
app.use(async (c, next) => {
  if (c.req.method !== "POST") return smallBody(c, next);
  if (CALENDAR_FILE.test(c.req.path) || DOCUMENT_PDF.test(c.req.path) || RECEIPT_READ.test(c.req.path) || SHEET_WRITE.test(c.req.path) || VOICE_PIECE.test(c.req.path)) return calendarFile(c, next);
  if (!FORM_ADDRESS.test(c.req.path)) return smallBody(c, next);
  // A form's post is the biggest anyone can send without signing in, so the visitor's limit comes
  // before any of it is read: by the size limit here, or by the form's own route.
  return (await formVisitorLimit(c)) ?? formPost(c, next);
});
// Where people run into problems, counted for the usage report (lib/problemCounts.ts): the route as
// written and the status, never the address asked for or anything sent.
app.use(async (c, next) => {
  await next();
  if (c.res.status >= 400) noteServerProblem((c.var as { companyId?: string }).companyId, c.req.method, routePath(c, -1), c.res.status);
});
// MCP clients may run in a browser (for example the MCP Inspector).
app.use(
  "/mcp",
  cors({ origin: "*", allowHeaders: ["Authorization", "Content-Type", "Mcp-Protocol-Version"], exposeHeaders: ["WWW-Authenticate"] }),
);
app.use("/.well-known/*", cors({ origin: "*" }));

// Crewtavo's API for a business's own tools, with its own keys and errors (routes/apiV1.ts): first,
// so nothing else under /api answers for it.
app.route("/api", apiV1);
app.route("/api", account);
app.route("/api", setup);
app.route("/api", recovery);
app.route("/api", signInCodes);
app.route("/api", schedule);
app.route("/api", sales);
app.route("/api", apps);
app.route("/api", apiSettings);
app.route("/api", chatgpt);
app.route("/api", automations);
app.route("/api", autopay);
app.route("/api", memberships);
app.route("/api", marketing);
app.route("/api", googleReviews);
app.route("/api", social);
app.route("/api", postcards);
app.route("/api", showcases);
app.route("/api", guideShares);
app.route("/api", reviewCompare);
app.route("/api", messages);
app.route("/api", quo);
app.route("/api", pay);
app.route("/api", metrics);
app.route("/api", jobPay);
app.route("/api", paving);
app.route("/api", roofing);
app.route("/api", snow);
app.route("/api", inventory);
app.route("/api", fieldPay);
app.route("/api", packages);
app.route("/api", materials);
app.route("/api", receipts);
app.route("/api", signing);
app.route("/api", subs);
app.route("/api", subOffers);
app.route("/api", publicRoutes);
app.route("/api", documentPdfRoutes);
app.route("/api", calendar);
app.route("/api", calendarShares);
app.route("/api", bookingLinks);
app.route("/api", chat);
app.route("/api", assistant);
app.route("/api", assistantWebsites);
app.route("/api", assistantCampaigns);
app.route("/api", assistantVoice);
app.route("/api", chatDirect);
app.route("/api", chatThreads);
app.route("/api", chatPrefs);
app.route("/api", chatSeen);
app.route("/api", chatField);
app.route("/api", chatSearch);
app.route("/api", chatLinks);
app.route("/api", chatSaved);
app.route("/api", chatTavo);
app.route("/api", email);
app.route("/api", push);
app.route("/api", address);
app.route("/api", railway);
app.route("/api", analytics);
app.route("/api", websiteForms);
app.route("/api", drive);
app.route("/api", storage);
app.route("/api", backups);
app.route("/api", usageReports);
app.route("/", addressWellKnown);
app.route("/", mcp);
// Website analytics: the script for the business's website, and its page views (routes/analytics.ts).
app.route("/", pageViews);
// Website forms: the address the business's own form sends to (routes/websiteForms.ts).
app.route("/", formInbox);

/** Scheduled tasks over HTTP, for running one by hand (server.ts's scheduler calls runTask directly). */
app.on(["GET", "POST"], "/api/cron/:task", async (c) => {
  const secret = c.env.CRON_SECRET;
  const token = bearerToken(c.req.header("authorization"));
  if (!secret || !token || !safeEqual(token, secret)) throw new HttpError(401, msg("Unauthorized"));
  const task = c.req.param("task") as TaskName;
  if (!TASKS.includes(task)) throw new HttpError(404, "Unknown task");
  return c.json({ task, ...(await runTask(task, c.env)) });
});

app.notFound((c) => c.json({ error: c.var.t(NOT_FOUND) }, 404));

app.onError((error, c) => {
  const locale = c.var.locale ?? "en";
  if (error instanceof HTTPException) return c.json({ error: translateError(locale, error.message, isClientPath(c.req.path)) }, error.status);
  console.error(error);
  reportError(error, { route: c.req.routePath, method: c.req.method });
  return c.json({ error: translateError(locale, msg("Something went wrong. Try again."), isClientPath(c.req.path)) }, 500);
});
