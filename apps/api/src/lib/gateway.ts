/**
 * Gateway to the instance's Firebase project, in place of Supabase's own API gateway: the browser
 * and supabase-js use this server's address as the Supabase URL (server.ts mounts it always;
 * see lib/firebase.ts). The same paths answer, but from Firestore, Firebase Auth and Cloud
 * Storage instead of PostgREST, GoTrue and Storage:
 *
 *   /auth/v1/*     sign-in, sign-out, links, password changes (lib/fireauth.ts)
 *   /rest/v1/*     the Data API: tables and RPCs, PostgREST-style (lib/firedb.ts, lib/rpc.ts)
 *   /storage/v1/*  files: uploads, downloads, signed links, resumable uploads (lib/firestorage.ts)
 *
 * The guards from the old gateway are kept: sign-in guessing is counted per account, emailed
 * links only go through with this server's signature on them, Auth's own mail is never sent from
 * a browser, a new password through Auth only within 15 minutes of opening a link, and uploads
 * are held to the storage limits (lib/storageLimits.ts). What changed is what verifies a token:
 * Firebase ID tokens, checked with the Admin SDK, instead of HS256 keys signed with JWT_SECRET.
 * The server itself never calls these routes over HTTP — it uses the Admin SDK in-process — so
 * there is no service-role key any more.
 */
import type { HttpBindings } from "@hono/node-server";
import { Hono, type Context } from "hono";
import type { Env } from "../env";
import { guardAssistant, guardConsent } from "./assistants";
import { bearerToken, EMAILED_SIGN_INS, signedInWithin } from "./auth";
import { allow } from "./limit";
import { authRoute, guardLink, guardSignIn, isGuessable, NO_AUTH_MAIL, readUpTo, sendsAuthMail } from "./signInGuard";
import { firebaseBucket, firestore } from "./firebase";
import type { FireQuery } from "./firedb";
import { publicUploadsFrom, type PublicUploads } from "./publicUploads";
import { guardStorage, routedPath, snapshotsFrom, tusMetadata, type SnapshotSource } from "./storageLimits";
import { adminClient, userClient } from "./supabase";
import { connectionOf, visitorIp } from "./visitor";

type Gateway = { Bindings: HttpBindings };

/**
 * `storage`: where the storage limits' numbers come from (the database, unless a test says
 * otherwise). `uploads`: the records and daily counts that hold uploads through the links the
 * server makes for people without an account (lib/publicUploads.ts). The second and third
 * arguments keep the old call shape (server.ts used to pass the Supabase service addresses);
 * they are ignored now — Firebase has no services to forward to.
 */
export function gateway(
  env: Env,
  _stack?: unknown,
  {
    storage = snapshotsFrom(() => adminClient(env)),
    uploads = publicUploadsFrom(env),
  }: { storage?: SnapshotSource; uploads?: PublicUploads } = {},
) {
  const routes = new Hono<Gateway>();
  const visitor = (c: Context<Gateway>) => visitorIp(env, c.req.raw.headers, connectionOf(c.env));

  // Auth's discovery documents: Firebase has no OAuth 2.1 authorisation server for AI
  // assistants' connectors (that flow is a follow-up, AUDIT.md), so there is nothing to fetch.
  for (const doc of ["oauth-authorization-server", "openid-configuration"]) {
    routes.get(`/auth/v1/.well-known/${doc}`, (c) =>
      c.json({ message: "This Crewtavo doesn't run an OAuth authorisation server yet." }, 503),
    );
  }

  // An AI assistant's token only reads here unless the person allowed it to change things, and never
  // changes their sign-in (lib/assistants.ts)...
  routes.all("/auth/v1/*", async (c) => {
    const address = visitor(c);
    const request = c.req.raw;
    const url = new URL(request.url);
    const route = authRoute(url, "/auth/v1");
    // Signing an app up with Auth's OAuth server needs no sign-in: a few an hour from each visitor.
    if (registersApp(request) && !(await allow(env, `oauth-register:ip:${address}`, APP_SIGN_UPS, 3600))) {
      return c.json({ code: 429, error_code: "over_request_rate_limit", msg: "Too many apps signed up from here. Try again in an hour." }, 429, { "Retry-After": "3600" });
    }
    return withinSize(request, MAX_AUTH_BODY, "/auth/v1", (sized) =>
      // ...and only someone on a team connects one (a sub's sign-in can't).
      guardConsent(env, sized, "/auth/v1", (consented) =>
        guardAssistant(env, consented, "/auth/v1", async (req) => {
          const r = authRoute(new URL(req.url), "/auth/v1");
          // An emailed link is redeemed only with this server's signature on its token, and Auth's
          // own emails (which would make tokens without one, or replace a link someone is waiting
          // on) are only ever asked for by this server (lib/signInGuard.ts).
          if (r === "/verify") return guardLink(env, req, (unwrapped) => handleAuth(env, unwrapped));
          if (sendsAuthMail(r)) return Response.json({ code: 403, error_code: "validation_failed", msg: NO_AUTH_MAIL }, { status: 403 });
          return isGuessable(req.method, new URL(req.url), "/auth/v1") ? guardSignIn(env, req, (checked) => handleAuth(env, checked)) : guardPasswordChange(env, req, (checked) => handleAuth(env, checked));
        }),
      ),
    );
  });

  routes.all("/rest/v1/*", (c) =>
    withinSize(c.req.raw, MAX_REST_BODY, "/rest/v1", (sized) => guardAssistant(env, sized, "/rest/v1", (request) => handleRest(env, request))),
  );

  routes.all("/storage/v1/*", async (c) => {
    if (throughS3(c.req.raw)) {
      return c.json({ statusCode: "403", error: "Forbidden", message: NO_S3 }, 403);
    }
    if (copiesAsPerson(c.req.raw)) {
      return c.json({ statusCode: "403", error: "Forbidden", message: "Crewtavo copies and moves stored files itself. Upload the file where you want it instead." }, 403);
    }
    if (unsizedUpload(c.req.raw)) {
      return c.json({ statusCode: "411", error: "Length Required", message: "Send the file's size (Content-Length) with the upload, or send it as a form." }, 411);
    }
    const request = c.req.raw;
    // Who is uploading, resolved once with the Admin SDK: a signed-in person's Firebase ID token,
    // or a signed upload link the server made (its token is a row in Firestore, not a JWT).
    const resolved = await resolveStorageActor(env, request);
    const send = (r: Request) => handleStorage(env, r);
    // A signed-in person's upload over the company's storage limit, or their own, is refused before
    // anything is stored (lib/storageLimits.ts); so is one through a link the server made for
    // someone without an account that's bigger than it was made for, or past the day's worth.
    const links = { uploads, visitor: visitor(c) };
    const res = await guardAssistant(env, request, "/storage/v1", (r) => (storesFile(r) ? guardStorage(storage, null, r, send, links, resolved) : send(r)));
    return safeFile(request, res);
  });
  return routes;
}

/** The most a request to the Data API or to Auth may send. Far past the biggest the app sends, and far short of what would tie the server up. Storage has its own limits (lib/storageLimits.ts). */
export const MAX_REST_BODY = 20 * 1024 * 1024;
export const MAX_AUTH_BODY = 1024 * 1024;

/**
 * A request whose body is bigger than `max` is turned away before it is read: by its
 * Content-Length when it says one, or as it arrives when it doesn't.
 */
async function withinSize(request: Request, max: number, prefix: string, next: (request: Request) => Promise<Response>): Promise<Response> {
  if (!request.body) return next(request);
  const tooLarge = () =>
    prefix === "/auth/v1"
      ? Response.json({ code: 413, error_code: "request_too_large", msg: "That request is too large." }, { status: 413 })
      : Response.json({ code: "PGRST413", message: "That's too much to send at once. Send it in smaller parts.", details: null, hint: null }, { status: 413 });
  const length = request.headers.get("content-length");
  if (length !== null) return Number(length) > max ? tooLarge() : next(request);
  let size = 0;
  let over = false;
  const counted = request.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        size += chunk.byteLength;
        if (size <= max) return controller.enqueue(chunk);
        over = true;
        controller.error(new Error("The request is too large."));
      },
    }),
  );
  const res = await next(new Request(request.url, { method: request.method, headers: request.headers, body: counted, duplex: "half" } as RequestInit)).catch((error: unknown) => {
    if (over) return null;
    throw error;
  });
  return over || !res ? tooLarge() : res;
}

/** Sign-ups of AI assistants' apps with an OAuth server (which needs no sign-in) from one visitor, an hour. */
export const APP_SIGN_UPS = 30;

/** An app signing itself up with an OAuth server (dynamic client registration), by any spelling of its path. */
const registersApp = (request: Request) => request.method.toUpperCase() === "POST" && authRoute(new URL(request.url), "/auth/v1") === "/oauth/clients/register";

/** What a change to the signed-in person's account may carry (PUT /auth/v1/user). Never an email or phone. */
const USER_FIELDS = ["password", "nonce", "data", "channel", "code_challenge", "code_challenge_method"];
/** How long after opening a reset, invitation or sign-in link a new password can be chosen. */
export const PASSWORD_LINK_SECONDS = 15 * 60;
export const PASSWORD_LINK_STALE = "That link was opened more than 15 minutes ago. Use Forgot password on the sign-in page to get a new one.";
export const PASSWORD_TOO_SHORT = "Use at least 8 characters for your password.";
export const NO_SIGN_IN_CHANGE = "Crewtavo doesn't change the email or phone someone signs in with.";

/**
 * A new password straight through Auth (PUT /auth/v1/user with a password) only within 15 minutes of
 * opening a reset, invitation or sign-in link (the app's "Choose a new password" screen). Anywhere
 * else it's changed in Crewtavo with the current one (POST /api/account/password), so a leftover or
 * stolen session can't set its own and then pass every password check (lib/auth.ts confirmPassword).
 */
async function guardPasswordChange(env: Env, request: Request, send: (request: Request) => Promise<Response>): Promise<Response> {
  let path = new URL(request.url).pathname.slice("/auth/v1".length);
  try {
    path = decodeURIComponent(path);
  } catch {
    // Auth turns away a path it can't read.
  }
  if (!["PUT", "PATCH"].includes(request.method) || path.replace(/\/+/g, "/").replace(/\/$/, "").toLowerCase() !== "/user") return send(request);
  const text = await readUpTo(request, 64 * 1024);
  let parsed: unknown = null;
  try {
    parsed = text === null ? null : JSON.parse(text);
  } catch {
    // Not JSON: refused below.
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return Response.json({ code: 400, error_code: "bad_json", msg: "Send the change as JSON." }, { status: 400 });
  if (Object.keys(parsed).some((name) => ["email", "phone"].includes(name.toLowerCase()))) {
    return Response.json({ code: 403, error_code: "validation_failed", msg: NO_SIGN_IN_CHANGE }, { status: 403 });
  }
  const fields: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(parsed)) if (USER_FIELDS.includes(name.toLowerCase())) fields[name.toLowerCase()] = value;
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  const claims = await adminClient(env).auth.getClaims(token);
  if ("password" in fields && !signedInWithin((claims.data?.claims ?? null) as unknown as Record<string, unknown> | null, EMAILED_SIGN_INS, PASSWORD_LINK_SECONDS)) {
    return Response.json({ code: 403, error_code: "reauthentication_needed", msg: PASSWORD_LINK_STALE }, { status: 403 });
  }
  if (typeof fields.password === "string" && fields.password.length < 8) {
    return Response.json({ code: 422, error_code: "weak_password", msg: PASSWORD_TOO_SHORT }, { status: 422 });
  }
  return send(new Request(request.url, { method: request.method, headers: request.headers, body: JSON.stringify(fields) }));
}

// ---------------------------------------------------------------------------------------------
// /auth/v1 — Firebase Auth behind GoTrue's paths
// ---------------------------------------------------------------------------------------------

function authError(status: number, code: string, msg: string): Response {
  return Response.json({ code: status, error_code: code, msg }, { status });
}

/** The signed-in person from a Bearer Firebase ID token, or null. */
async function gatewayUser(env: Env, request: Request): Promise<{ uid: string } | null> {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return null;
  const claims = await adminClient(env).auth.getClaims(token);
  return claims.data ? { uid: claims.data.claims.sub } : null;
}

async function handleAuth(env: Env, request: Request): Promise<Response> {
  const url = new URL(request.url);
  const route = authRoute(url, "/auth/v1");
  const method = request.method.toUpperCase();
  const auth = adminClient(env).auth;
  const json = async (): Promise<Record<string, unknown>> => {
    try {
      return (await request.json()) as Record<string, unknown>;
    } catch {
      return {};
    }
  };

  // Sign-in with email + password, or refresh a session.
  if (route === "/token" && method === "POST") {
    const body = await json();
    const grant = url.searchParams.get("grant_type") ?? String(body.grant_type ?? "");
    if (grant === "password") {
      const { data, error } = await auth.signInWithPassword({ email: String(body.email ?? ""), password: String(body.password ?? "") });
      if (error || !data) return authError(error?.status ?? 400, "invalid_grant", error?.message ?? "That email or password isn't right.");
      return Response.json(toGoTrueSession({ user: data.user, accessToken: data.session.access_token, refreshToken: data.session.refresh_token, expiresIn: data.session.expires_in }));
    }
    if (grant === "refresh_token") {
      const refreshed = await auth.refreshSession(String(body.refresh_token ?? ""));
      if (!refreshed) return authError(401, "invalid_grant", "Your session has expired. Sign in again.");
      const refreshedUser = await auth.getUser(refreshed.access_token);
      if (refreshedUser.error || !refreshedUser.data) return authError(401, "invalid_grant", "Your session has expired. Sign in again.");
      return Response.json(toGoTrueSession({ user: refreshedUser.data.user, accessToken: refreshed.access_token, refreshToken: refreshed.refresh_token, expiresIn: refreshed.expires_in }));
    }
    return authError(400, "unsupported_grant_type", "That kind of sign-in isn't supported here.");
  }

  // Who is signed in.
  if (route === "/user" && method === "GET") {
    const user = await gatewayUser(env, request);
    if (!user) return authError(401, "invalid_token", "Sign in to continue.");
    const { data, error } = await auth.getUser(user.uid);
    if (error || !data) return authError(401, "invalid_token", "Sign in to continue.");
    return Response.json(toGoTrueUser(data.user));
  }

  // Change the signed-in person's password (guarded above) or profile data.
  if (route === "/user" && (method === "PUT" || method === "PATCH")) {
    const user = await gatewayUser(env, request);
    if (!user) return authError(401, "invalid_token", "Sign in to continue.");
    const body = await json();
    const { data, error } = await auth.admin.updateUserById(user.uid, {
      ...(typeof body.password === "string" ? { password: body.password } : {}),
      ...(body.data && typeof body.data === "object" ? { userMetadata: body.data as Record<string, unknown> } : {}),
    });
    if (error || !data) return authError(error?.status ?? 400, "validation_failed", error?.message ?? "Couldn't change that.");
    return Response.json(toGoTrueUser(data.user));
  }

  // Sign out: end this session everywhere (a refresh token is revoked).
  if (route === "/logout" && method === "POST") {
    const token = bearerToken(request.headers.get("authorization") ?? undefined);
    if (token) await auth.signOut(token, "global").catch(() => undefined);
    return new Response(null, { status: 204 });
  }

  // Redeem an emailed link (invite, reset, sign-in) or an emailed code.
  if (route === "/verify" && method === "POST") {
    const body = await json();
    const { data, error } = await auth.verifyOtp({
      token_hash: String(body.token_hash ?? ""),
      type: String(body.type ?? ""),
      email: typeof body.email === "string" ? body.email : undefined,
    });
    if (error || !data) return authError(403, "otp_expired", "Email link is invalid or has expired");
    return Response.json(toGoTrueSession({ user: data.user, accessToken: data.session.access_token, refreshToken: data.session.refresh_token, expiresIn: data.session.expires_in }));
  }

  // Auth's settings, as the web app probes them (which sign-in methods are on).
  if (route === "/settings" && method === "GET") {
    return Response.json({
      external: { google: false },
      disable_signup: true,
      mailer_autoconfirm: true,
      phone: false,
      saml: false,
    });
  }

  // The browser never signs anyone up, sends auth mail, or registers OAuth apps here: the server
  // does that itself (routes/setup.ts, lib/signInGuard.ts). Firebase's OAuth authorisation server
  // for AI assistants is a follow-up (AUDIT.md).
  if ((route === "/signup" || route === "/otp" || route === "/magiclink" || route === "/recover" || route === "/resend") && method === "POST") {
    return authError(403, "validation_failed", NO_AUTH_MAIL);
  }
  if (route.startsWith("/oauth/")) {
    return authError(503, "not_available", "Signing in with another service isn't set up on this Crewtavo yet.");
  }
  return authError(404, "not_found", "That isn't an address this Crewtavo answers.");
}

function toGoTrueUser(user: { id: string; email?: string | null; user_metadata?: Record<string, unknown>; app_metadata?: Record<string, unknown>; created_at?: string; last_sign_in_at?: string | null }): Record<string, unknown> {
  return {
    id: user.id,
    aud: "authenticated",
    role: "authenticated",
    email: user.email ?? null,
    email_confirmed_at: user.created_at ?? null,
    phone: "",
    confirmed_at: user.created_at ?? null,
    last_sign_in_at: user.last_sign_in_at ?? null,
    app_metadata: user.app_metadata ?? {},
    user_metadata: user.user_metadata ?? {},
    identities: [],
    created_at: user.created_at ?? new Date().toISOString(),
    updated_at: user.created_at ?? new Date().toISOString(),
  };
}

function toGoTrueSession(session: { user: { id: string; email?: string | null; user_metadata?: Record<string, unknown>; app_metadata?: Record<string, unknown>; created_at?: string; last_sign_in_at?: string | null }; accessToken: string; refreshToken: string; expiresIn: number }): Record<string, unknown> {
  return {
    access_token: session.accessToken,
    token_type: "bearer",
    expires_in: session.expiresIn,
    expires_at: Math.floor(Date.now() / 1000) + session.expiresIn,
    refresh_token: session.refreshToken,
    user: toGoTrueUser(session.user),
  };
}

// ---------------------------------------------------------------------------------------------
// /rest/v1 — PostgREST-style reads and writes over Firestore (lib/firedb.ts, lib/rpc.ts)
// ---------------------------------------------------------------------------------------------

function pgError(status: number, code: string, message: string): Response {
  return Response.json({ code, message, details: null, hint: null }, { status });
}

function parseFilterValue(raw: string): unknown {
  if (raw === "null") return null;
  if (raw === "true") return true;
  if (raw === "false") return false;
  if (/^-?\d+(\.\d+)?$/.test(raw)) return Number(raw);
  return raw;
}

function parseListValue(raw: string): unknown[] {
  const inner = raw.startsWith("(") && raw.endsWith(")") ? raw.slice(1, -1) : raw;
  if (!inner) return [];
  // Values may be quoted ("a,b") — split on commas outside quotes.
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (const ch of inner) {
    if (ch === '"') quoted = !quoted;
    else if (ch === "," && !quoted) {
      out.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  out.push(cur);
  return out.map((v) => parseFilterValue(v.replace(/^"(.*)"$/, "$1")));
}

async function handleRest(env: Env, request: Request): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.slice("/rest/v1".length).replace(/^\/+/, "");
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return pgError(401, "PGRST301", "JWT expired");
  let db;
  try {
    db = await userClient(env, token);
  } catch {
    return pgError(401, "PGRST301", "JWT expired");
  }
  const method = request.method.toUpperCase();
  const prefer = request.headers.get("prefer") ?? "";
  const wantCount = prefer.includes("count=exact");
  const wantRepresentation = prefer.includes("return=representation");
  const objectJson = (request.headers.get("accept") ?? "").includes("application/vnd.pgrst.object+json");

  // RPCs: POST /rest/v1/rpc/<function>
  if (path.startsWith("rpc/")) {
    const fn = decodeURIComponent(path.slice(4).split("/")[0]!);
    if (method !== "POST") return pgError(405, "PGRST105", "Only POST is allowed for RPCs.");
    let args: Record<string, unknown> = {};
    try {
      const body: unknown = await request.json();
      if (body && typeof body === "object" && !Array.isArray(body)) args = body as Record<string, unknown>;
    } catch {
      // No arguments.
    }
    const { data, error } = await db.rpc(fn, args);
    if (error) return pgError(error.status ?? 400, error.code ?? "PGRST000", error.message);
    return Response.json(data ?? null);
  }

  const table = decodeURIComponent(path.split("/")[0]!);
  if (!table) return pgError(404, "PGRST106", "That table doesn't exist here.");
  const params = url.searchParams;
  type AnyQuery = FireQuery<Record<string, unknown>>;
  const tableQuery = () => db.from(table as never) as unknown as AnyQuery;

  // Filters from the query string: col=eq.value, or=(...), and the rest.
  const applyFilters = (q: AnyQuery) => {
    for (const [name, raw] of params) {
      if (["select", "order", "limit", "offset"].includes(name)) continue;
      if (name === "or") {
        q.or(raw);
        continue;
      }
      if (name === "and") {
        // AND groups are the default: split and apply each.
        for (const part of raw.replace(/^\(|\)$/g, "").split(",")) {
          const m = part.match(/^([^.]+)\.(.+)$/);
          if (m) applyOne(q, m[1]!, m[2]!);
        }
        continue;
      }
      applyOne(q, name, raw);
    }
    return q;
  };
  const applyOne = (q: AnyQuery, column: string, raw: string) => {
    const dot = raw.indexOf(".");
    if (dot < 0) return;
    const op = raw.slice(0, dot);
    const value = raw.slice(dot + 1);
    switch (op) {
      case "eq": q.eq(column, parseFilterValue(value)); break;
      case "neq": q.neq(column, parseFilterValue(value)); break;
      case "gt": q.gt(column, parseFilterValue(value)); break;
      case "gte": q.gte(column, parseFilterValue(value)); break;
      case "lt": q.lt(column, parseFilterValue(value)); break;
      case "lte": q.lte(column, parseFilterValue(value)); break;
      case "like": q.like(column, value); break;
      case "ilike": q.ilike(column, value); break;
      case "is":
        if (value === "null") q.is(column, null);
        else if (value === "true") q.is(column, true);
        else if (value === "false") q.is(column, false);
        break;
      case "in": q.in(column, parseListValue(value)); break;
      case "cs": q.contains(column, parseListValue(value)); break;
      case "cd": q.containedBy(column, parseListValue(value)); break;
      case "ov": q.overlaps(column, parseListValue(value)); break;
      case "fts":
      case "plfts":
      case "phfts":
      case "wfts": {
        // No full-text index on Firestore: every word must appear in the column (case-insensitive).
        const words = value.replace(/['"()|&!:*]/g, " ").split(/\s+/).filter(Boolean);
        for (const word of words) q.ilike(column, `%${word}%`);
        break;
      }
      case "not": {
        const inner = value.match(/^([a-z]+)\.(.+)$/);
        if (inner) q.not(column, inner[1]!, parseFilterValue(inner[2]!));
        break;
      }
      default:
        break;
    }
  };

  // Ordering and paging.
  const applyOrder = (q: AnyQuery) => {
    const order = params.get("order");
    if (!order) return q;
    for (const part of order.split(",")) {
      const bits = part.split(".");
      const column = bits[0]!;
      const ascending = !bits.includes("desc");
      const nullsFirst = bits.includes("nullsfirst") ? true : bits.includes("nullslast") ? false : undefined;
      q.order(column, { ascending, ...(nullsFirst !== undefined ? { nullsFirst } : {}) });
    }
    return q;
  };
  const rangeHeader = request.headers.get("range");
  const rangeMatch = rangeHeader?.match(/^items=(\d+)-(\d+)$/);
  const limitParam = params.get("limit");
  const offsetParam = params.get("offset");
  let from = rangeMatch ? Number(rangeMatch[1]) : offsetParam !== null ? Number(offsetParam) : 0;
  let to = rangeMatch ? Number(rangeMatch[2]) : limitParam !== null ? from + Number(limitParam) - 1 : null;
  if (Number.isNaN(from) || from < 0) from = 0;
  if (to !== null && (Number.isNaN(to) || to < from)) to = from;

  const selectSpec = params.get("select") ?? "*";

  if (method === "GET") {
    let q = tableQuery().select(selectSpec, { count: wantCount ? "exact" : undefined });
    q = applyFilters(q);
    q = applyOrder(q);
    if (to !== null) q = q.range(from, to);
    else if (from > 0) q = q.range(from, from + 999);
    if (objectJson) {
      const { data, error } = await q.single();
      if (error) return pgError(error.status ?? 406, error.code ?? "PGRST116", error.message);
      return Response.json(data, { headers: { "Content-Range": "0-0/1" } });
    }
    const { data, error } = await q;
    if (error) return pgError(error.status ?? 400, error.code ?? "PGRST000", error.message);
    const rows = data ?? [];
    // count=exact: the total is the size of the unpaged match (bounded by the fetch cap).
    let total: number | null = null;
    if (wantCount) {
      const all = await applyOrder(applyFilters(tableQuery().select("id")));
      total = (all.data ?? []).length;
    }
    const end = rows.length ? from + rows.length - 1 : from - 1;
    return Response.json(rows, {
      headers: {
        "Content-Range": total !== null ? `${from}-${end}/${total}` : `${from}-${end}/*`,
        ...(wantCount ? { "Content-Range": `${from}-${end}/${total}` } : {}),
      },
    });
  }

  if (method === "POST") {
    let body: unknown = null;
    try {
      body = await request.json();
    } catch {
      return pgError(400, "PGRST000", "Send the rows as JSON.");
    }
    const rows = Array.isArray(body) ? body : [body];
    if (rows.some((r) => !r || typeof r !== "object" || Array.isArray(r))) return pgError(400, "PGRST000", "Send the rows as JSON objects.");
    const onConflict = params.get("on_conflict");
    const mergeDuplicates = prefer.includes("resolution=merge-duplicates");
    let q = tableQuery();
    if (onConflict || mergeDuplicates) {
      q = q.upsert(rows as Record<string, unknown>[], { onConflict: onConflict ?? undefined, ignoreDuplicates: !mergeDuplicates });
    } else {
      q = q.insert(rows as Record<string, unknown>[]);
    }
    q.select(selectSpec);
    if (objectJson) {
      const { data, error } = await q.single();
      if (error) return pgError(error.status ?? 400, error.code ?? "PGRST000", error.message);
      return Response.json(data, { status: 201 });
    }
    const { data, error } = await q;
    if (error) return pgError(error.status ?? 400, error.code ?? "PGRST000", error.message);
    if (!wantRepresentation && !prefer.includes("return=")) return new Response(null, { status: 201 });
    return Response.json(data ?? [], { status: 201 });
  }

  if (method === "PATCH" || method === "DELETE") {
    let patch: Record<string, unknown> = {};
    if (method === "PATCH") {
      try {
        patch = (await request.json()) as Record<string, unknown>;
      } catch {
        return pgError(400, "PGRST000", "Send the changes as JSON.");
      }
    }
    let q = applyFilters(tableQuery());
    q = method === "PATCH" ? q.update(patch) : q.delete();
    q.select(selectSpec);
    if (objectJson) {
      const { data, error } = await q.single();
      if (error) return pgError(error.status ?? 400, error.code ?? "PGRST000", error.message);
      return Response.json(data ?? null);
    }
    const { data, error } = await q;
    if (error) return pgError(error.status ?? 400, error.code ?? "PGRST000", error.message);
    if (!wantRepresentation) return new Response(null, { status: 204 });
    return Response.json(data ?? []);
  }

  return pgError(405, "PGRST105", "That method isn't allowed here.");
}

// ---------------------------------------------------------------------------------------------
// /storage/v1 — Cloud Storage behind Storage's paths (lib/firestorage.ts)
// ---------------------------------------------------------------------------------------------

export const NO_S3 = "Crewtavo doesn't use Storage's S3 address. Open and upload files in Crewtavo.";

/** Who is uploading, resolved once with the Admin SDK (see lib/storageLimits.ts ResolvedActor). */
async function resolveStorageActor(env: Env, request: Request): Promise<{ user?: string | null; serverLink?: string | null }> {
  const url = new URL(request.url);
  // A signed upload link the server made: its token is a row in Firestore (lib/firestorage.ts).
  const token = request.headers.get("x-signature") ?? url.searchParams.get("token");
  if (token) {
    const doc = await firestore(env).collection("upload_tokens").doc(token).get().catch(() => null);
    const data = doc?.data() as { path?: string } | undefined;
    if (data?.path) return { user: null, serverLink: data.path };
  }
  const bearer = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (bearer) {
    const claims = await adminClient(env).auth.getClaims(bearer);
    if (claims.data) return { user: claims.data.claims.sub };
  }
  return {};
}

async function handleStorage(env: Env, request: Request): Promise<Response> {
  const url = new URL(request.url);
  const path = routedPath(url.pathname);
  if (path === null) return Response.json({ statusCode: "400", error: "Bad Request", message: "That address can't be read." }, { status: 400 });
  const method = request.method.toUpperCase();
  const admin = adminClient(env);

  // Resumable uploads (tus): POST creates one, PATCH sends a piece, HEAD asks where it is.
  if (path.startsWith("/storage/v1/upload/resumable")) {
    return handleTus(env, request, path);
  }

  const m = path.match(/^\/storage\/v1\/object\/([^/]+)\/?(.*)$/);
  if (!m) return Response.json({ statusCode: "404", error: "Not Found", message: "That isn't a storage address." }, { status: 404 });
  const [, action, rest] = m as [string, string, string];
  const segments = rest.split("/").filter(Boolean);

  // POST /object/sign/<bucket>/<path> — a signed link to one file.
  if (action === "sign" && method === "POST" && segments.length >= 2) {
    const [bucket, ...name] = segments as [string, ...string[]];
    const body = await request.json().catch(() => ({})) as { expiresIn?: number };
    const { data, error } = await admin.storage.from(bucket).createSignedUrl(decodeURIComponent(name.join("/")), Number(body.expiresIn ?? 3600));
    if (error) return Response.json({ statusCode: String(error.status ?? 400), error: "Bad Request", message: error.message }, { status: error.status ?? 400 });
    return Response.json({ signedURL: data!.signedUrl });
  }
  // POST /object/sign/<bucket> — signed links to several files.
  if (action === "sign" && method === "POST" && segments.length === 1) {
    const [bucket] = segments as [string];
    const body = await request.json().catch(() => ({})) as { paths?: string[]; expiresIn?: number };
    const { data, error } = await admin.storage.from(bucket).createSignedUrls(body.paths ?? [], Number(body.expiresIn ?? 3600));
    if (error) return Response.json({ statusCode: String(error.status ?? 400), error: "Bad Request", message: error.message }, { status: error.status ?? 400 });
    return Response.json(data);
  }
  // POST /object/list[-v2]/<bucket> — a folder's listing.
  if ((action === "list" || action === "list-v2") && method === "POST" && segments.length === 1) {
    const [bucket] = segments as [string];
    const body = await request.json().catch(() => ({})) as { prefix?: string; search?: string; limit?: number; offset?: number };
    const { data, error } = await admin.storage.from(bucket).list(body.prefix ?? "", { search: body.search, limit: body.limit, offset: body.offset });
    if (error) return Response.json({ statusCode: String(error.status ?? 400), error: "Bad Request", message: error.message }, { status: error.status ?? 400 });
    return Response.json(data);
  }
  // POST /object/info/<bucket>/<path>
  if (action === "info" && method === "POST" && segments.length >= 2) {
    const [bucket, ...name] = segments as [string, ...string[]];
    const { data, error } = await admin.storage.from(bucket).info(decodeURIComponent(name.join("/")));
    if (error) return Response.json({ statusCode: String(error.status ?? 400), error: "Bad Request", message: error.message }, { status: error.status ?? 400 });
    return Response.json(data);
  }
  // POST /object/exists/<bucket>/<path>
  if (action === "exists" && method === "POST" && segments.length >= 2) {
    const [bucket, ...name] = segments as [string, ...string[]];
    const { data } = await admin.storage.from(bucket).exists(decodeURIComponent(name.join("/")));
    return Response.json(data ?? false);
  }
  // POST /object/upload/sign/<bucket>/<path> — a signed upload link.
  if (action === "upload" && segments[0] === "sign" && method === "POST" && segments.length >= 3) {
    const [, , bucket, ...name] = segments as [string, string, string, ...string[]];
    const { data, error } = await admin.storage.from(bucket).createSignedUploadUrl(decodeURIComponent(name.join("/")));
    if (error) return Response.json({ statusCode: String(error.status ?? 400), error: "Bad Request", message: error.message }, { status: error.status ?? 400 });
    return Response.json({ url: data!.signedUrl, token: data!.token });
  }
  // POST /object/copy, /object/move — only the server does these, in-process. Over HTTP it's a person.
  if ((action === "copy" || action === "move") && method === "POST") {
    return Response.json({ statusCode: "403", error: "Forbidden", message: "Crewtavo copies and moves stored files itself. Upload the file where you want it instead." }, { status: 403 });
  }
  // DELETE /object/<bucket> with {prefixes} — delete several files.
  if (segments.length === 1 && method === "DELETE") {
    const [bucket] = segments as [string];
    const body = await request.json().catch(() => ({})) as { prefixes?: string[] };
    const { data, error } = await admin.storage.from(bucket).remove(body.prefixes ?? []);
    if (error) return Response.json({ statusCode: String(error.status ?? 400), error: "Bad Request", message: error.message }, { status: error.status ?? 400 });
    return Response.json(data);
  }
  // GET /object/<bucket>/<path> — download a file.
  if (segments.length >= 2 && method === "GET") {
    const [bucket, ...name] = segments as [string, ...string[]];
    const filePath = decodeURIComponent(name.join("/"));
    const store = admin.storage.from(bucket);
    const { data: info } = await store.info(filePath);
    const { data, error } = await store.download(filePath);
    if (error || !data) return Response.json({ statusCode: "404", error: "Not Found", message: "That file doesn't exist." }, { status: 404 });
    const headers: Record<string, string> = {
      "Content-Type": (info?.metadata as { mimetype?: string } | undefined)?.mimetype ?? "application/octet-stream",
    };
    if (url.searchParams.get("download") !== null) headers["Content-Disposition"] = `attachment; filename="${encodeURIComponent(filePath.split("/").pop() ?? "file")}"`;
    return new Response(data as unknown as BodyInit, { headers });
  }
  // POST or PUT /object/<bucket>/<path> — upload a file, whole.
  if (segments.length >= 2 && (method === "POST" || method === "PUT")) {
    const [bucket, ...name] = segments as [string, ...string[]];
    const filePath = decodeURIComponent(name.join("/"));
    const contentType = request.headers.get("content-type") ?? "";
    let body: Uint8Array;
    let type: string | undefined;
    let upsert = false;
    if (contentType.toLowerCase().startsWith("multipart/form-data")) {
      const form = await request.formData();
      const file = form.get("file");
      if (!(file instanceof Blob)) return Response.json({ statusCode: "400", error: "Bad Request", message: "Send the file as a form field named \"file\"." }, { status: 400 });
      body = new Uint8Array(await file.arrayBuffer());
      type = file.type || undefined;
      const cc = form.get("cacheControl");
      if (typeof cc === "string" && cc) type = type ?? undefined;
      const up = form.get("upsert");
      upsert = up === "true";
    } else {
      body = new Uint8Array(await request.arrayBuffer());
      type = contentType.split(";")[0]!.trim() || undefined;
      upsert = request.headers.get("x-upsert") === "true";
    }
    const { data, error } = await admin.storage.from(bucket).upload(filePath, body, { contentType: type, upsert });
    if (error) return Response.json({ statusCode: String(error.status ?? 400), error: "Bad Request", message: error.message }, { status: error.status ?? 400 });
    return Response.json({ Id: data!.id, Key: data!.path });
  }
  return Response.json({ statusCode: "404", error: "Not Found", message: "That isn't a storage address." }, { status: 404 });
}

/**
 * Resumable uploads (tus 1.0.0), as the plans uploader and lib/resumable.ts send them: 6 MB at a
 * time. A session is a Cloud Storage resumable-upload URI kept in Firestore (tus_uploads), so
 * pieces can arrive on any replica and the offset survives a restart.
 */
async function handleTus(env: Env, request: Request, path: string): Promise<Response> {
  const admin = adminClient(env);
  const tusHeaders = (headers: Record<string, string>) => new Headers({ "Tus-Resumable": "1.0.0", ...headers });
  const rest = path.replace(/^\/storage\/v1\/upload\/resumable\/?/, "");
  const method = request.method.toUpperCase();

  // POST /upload/resumable — start one. Under /sign it's a signed upload link's (x-signature).
  if (method === "POST" && (rest === "" || rest.startsWith("sign/"))) {
    const length = Number(request.headers.get("upload-length") ?? "0");
    if (!length || Number.isNaN(length)) return Response.json({ statusCode: "400", error: "Bad Request", message: "Send the file's size (Upload-Length) when the upload starts." }, { status: 400 });
    const meta = tusMetadata(request.headers.get("upload-metadata"));
    if (!meta || meta.bucketName !== "files" || !meta.objectName) {
      return Response.json({ statusCode: "400", error: "Bad Request", message: "That upload doesn't say which bucket and file it's for." }, { status: 400 });
    }
    const objectName = meta.objectName;
    const file = firebaseBucket(env).file(objectName);
    const [uri] = await file.createResumableUpload({
      metadata: { contentType: meta.contentType ?? undefined, cacheControl: meta.cacheControl ?? undefined },
    });
    const id = crypto.randomUUID();
    await admin.firestore.collection("tus_uploads").doc(id).set({
      uri,
      bucket: "files",
      path: objectName,
      length,
      offset: 0,
      contentType: meta.contentType ?? null,
      createdAt: new Date().toISOString(),
    });
    const location = `/storage/v1/upload/resumable/${id}`;
    return new Response(null, { status: 201, headers: tusHeaders({ Location: location, "Upload-Offset": "0" }) });
  }

  const id = rest.split("/")[0]!;
  const ref = admin.firestore.collection("tus_uploads").doc(id);
  const snap = await ref.get();
  if (!snap.exists) return Response.json({ statusCode: "404", error: "Not Found", message: "That upload isn't there any more. Start it again." }, { status: 404 });
  const upload = snap.data() as { uri: string; length: number; offset: number; path: string };

  // HEAD — where the upload is.
  if (method === "HEAD") {
    return new Response(null, { status: 200, headers: tusHeaders({ "Upload-Offset": String(upload.offset), "Upload-Length": String(upload.length) }) });
  }
  // DELETE — cancel it.
  if (method === "DELETE") {
    await ref.delete();
    return new Response(null, { status: 204, headers: tusHeaders({}) });
  }
  // PATCH — one piece.
  if (method === "PATCH") {
    const offset = Number(request.headers.get("upload-offset") ?? "-1");
    if (offset !== upload.offset) {
      return new Response(null, { status: 409, headers: tusHeaders({ "Upload-Offset": String(upload.offset) }) });
    }
    const chunk = new Uint8Array(await request.arrayBuffer());
    const end = offset + chunk.byteLength - 1;
    const res = await fetch(upload.uri, {
      method: "PUT",
      headers: { "Content-Length": String(chunk.byteLength), "Content-Range": `bytes ${offset}-${end}/${upload.length}` },
      body: chunk as unknown as BodyInit,
    });
    if (res.status === 308) {
      const range = res.headers.get("range") ?? "";
      const m = range.match(/bytes=0-(\d+)/);
      const newOffset = m ? Number(m[1]) + 1 : offset + chunk.byteLength;
      await ref.update({ offset: newOffset });
      return new Response(null, { status: 204, headers: tusHeaders({ "Upload-Offset": String(newOffset) }) });
    }
    if (res.ok) {
      await ref.delete();
      return new Response(null, { status: 204, headers: tusHeaders({ "Upload-Offset": String(upload.length) }) });
    }
    return Response.json({ statusCode: String(res.status), error: "Bad Request", message: "Storage didn't take that piece. Try the upload again." }, { status: res.status });
  }
  return Response.json({ statusCode: "405", error: "Method Not Allowed", message: "That method isn't allowed here." }, { status: 405 });
}

// ---------------------------------------------------------------------------------------------
// The old gateway's helpers, kept
// ---------------------------------------------------------------------------------------------

/**
 * The POSTs to Storage that only read: a signed link to one file (sign/<bucket>/<name>) or to
 * several (sign/<bucket>), and a folder's listing (list/<bucket>, list-v2/<bucket>). Exactly these
 * routes and only as POSTs: Storage's router takes anything else under them (a PUT, or a longer
 * path) as an upload into a bucket named "sign" or "list".
 */
const READS_BY_POST = /^\/storage\/v1\/object\/(?:sign\/[^/]+(?:\/.+)?|list\/[^/]+|list-v2\/[^/]+)$/;

/**
 * Whether a request to Storage can put a file where Storage keeps them: an upload (POST or PUT to
 * object/<bucket>/<name>), a signed upload (object/upload/sign/...), a resumable one
 * (upload/resumable), a copy or a move (object/copy, object/move), and anything else that isn't
 * known to only read or delete.
 */
export function storesFile(request: Request): boolean {
  const path = new URL(request.url).pathname;
  const override = request.headers.get("x-http-method-override");
  return [request.method, ...(override ? [override] : [])].some((method) => {
    const verb = method.trim().toUpperCase();
    if (["GET", "HEAD", "OPTIONS", "DELETE"].includes(verb)) return false;
    return !(verb === "POST" && READS_BY_POST.test(path));
  });
}

/** Storage's S3 address (s3/...), as Storage's router reads the path. */
const S3 = /^\/storage\/v1\/s3(?:\/|$)/;

/**
 * A request to Storage's S3 address, to read or to write. Nothing in Crewtavo uses it, so it's closed.
 */
export function throughS3(request: Request): boolean {
  const path = routedPath(new URL(request.url).pathname);
  return path !== null && (S3.test(path) || S3.test(path.toLowerCase().replace(/\/+/g, "/")));
}

/**
 * Storage's copy and move (object/copy, object/move), as its router reads the path. Only the server
 * does these, in-process — over HTTP it's always a person, so it's always refused.
 */
const COPY_OR_MOVE = /^\/storage\/v1\/object\/(?:copy|move)\/?$/;
export function copiesAsPerson(request: Request): boolean {
  if (!storesFile(request)) return false;
  const path = routedPath(new URL(request.url).pathname);
  return path !== null && COPY_OR_MOVE.test(path);
}

/** Stored files a browser may show in place: PDFs and photos. Not SVG drawings, which can run scripts. */
const SHOWN_INLINE = new Set(["application/pdf", "image/jpeg", "image/png", "image/heic", "image/heif", "image/webp", "image/gif"]);

/**
 * A stored file, as served from this server's own address (where the app and its sign-in live).
 * Every file is served as exactly its type (nosniff); anything but a PDF or a photo downloads
 * instead of opening, and if it's opened anyway it runs in a sandbox with nothing allowed.
 */
export function safeFile(request: Request, res: Response): Response {
  if (!["GET", "HEAD"].includes(request.method)) return res;
  const headers = new Headers(res.headers);
  headers.set("X-Content-Type-Options", "nosniff");
  const type = (headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  if (res.ok && !SHOWN_INLINE.has(type)) {
    const named = headers.get("content-disposition")?.match(/;\s*filename\*?=.*$/i)?.[0] ?? "";
    headers.set("Content-Disposition", `attachment${named}`);
    headers.set("Content-Security-Policy", "sandbox; default-src 'none'");
  }
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

/**
 * A file sent to Storage as the bare body, without saying how big it is (a chunked upload).
 * Storage would take it whatever its size, so it's refused here. Forms are fine without a length.
 */
export function unsizedUpload(request: Request): boolean {
  if (!["POST", "PUT", "PATCH"].includes(request.method) || !request.body) return false;
  if (request.headers.has("content-length")) return false;
  return !(request.headers.get("content-type") ?? "").toLowerCase().startsWith("multipart/form-data");
}
