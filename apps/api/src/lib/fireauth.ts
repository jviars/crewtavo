/**
 * Firebase Auth behind the supabase-js `db.auth` surface the codebase uses.
 *
 * GoTrue concepts and their Firebase equivalents here:
 *   - access token (JWT)            → Firebase ID token; verified with Admin SDK verifyIdToken()
 *   - getClaims(token)              → decoded ID token, mapped to GoTrue claims (sub, email,
 *                                     app_metadata.providers, amr[] for signedInWithin())
 *   - admin.createUser/getUserById/ → Admin SDK createUser/getUser/listUsers/deleteUser/updateUser
 *     listUsers/deleteUser/updateUserById
 *   - admin.generateLink(type)      → Admin SDK generate*Link(); the Firebase oobCode is returned
 *                                     as GoTrue's `hashed_token` (the app seals it as before, and
 *                                     the compat /auth/v1/verify endpoint redeems it)
 *   - resetPasswordForEmail /       → Identity Toolkit accounts:sendOobCode (Firebase sends the
 *     signInWithOtp                 email with the project's templates)
 *   - signInWithPassword (throwaway → Identity Toolkit accounts:signInWithPassword (REST, needs
 *     check in confirmPassword)     FIREBASE_API_KEY — the public web API key)
 *   - verifyOtp({token_hash})       → the stored auth_tokens doc maps the token to its oobCode;
 *                                     email-link codes are redeemed with
 *                                     accounts:signInWithEmailLink, recovery codes mint a custom
 *                                     token for the user (the password is then set via updateUser)
 *   - signOut(token, "others")      → Admin SDK revokeRefreshTokens(uid)
 *
 * The Firebase Web API key (FIREBASE_API_KEY) is a public key (it ships in the web client
 * config); it only identifies the project for the Identity Toolkit REST calls.
 */
import type { Env } from "../env";
import { firebaseAuth, firebaseApp } from "./firebase.js";
import type { FireDb } from "./firedb.js";
import type { FireResult } from "./firedb.js";

export interface FireClaims {
  sub: string;
  email?: string;
  email_verified?: boolean;
  phone_number?: string;
  aud?: string;
  exp?: number;
  iat?: number;
  auth_time?: number;
  firebase?: { sign_in_provider?: string };
  client_id?: string;
  /** GoTrue claims carry role: "authenticated". */
  role?: string;
  /** Synthesised from the uid + auth time: Firebase ID tokens carry no session id. */
  session_id?: string;
  app_metadata?: Record<string, unknown>;
  user_metadata?: Record<string, unknown>;
  amr?: { method: string; timestamp: number }[];
}

export interface FireUser {
  id: string;
  email?: string;
  phone?: string;
  user_metadata?: Record<string, unknown>;
  app_metadata?: Record<string, unknown>;
  created_at?: string;
  updated_at?: string;
  email_confirmed_at?: string | null;
  last_sign_in_at?: string | null;
  /** GoTrue stamps an invite/reset send on the user; Firebase has no equivalent, so these stay unset. */
  invited_at?: string | null;
  recovery_sent_at?: string | null;
}

const IDENTITY_TOOLKIT = "https://identitytoolkit.googleapis.com/v1/accounts";
const SECURE_TOKEN = "https://securetoken.googleapis.com/v1/token";

function mapProvider(provider: string): string {
  if (provider === "password") return "password";
  if (provider === "phone") return "otp";
  if (provider === "emailLink") return "magiclink";
  return "oauth";
}

function toFireUser(record: {
  uid: string;
  email?: string;
  phoneNumber?: string;
  displayName?: string;
  photoURL?: string;
  emailVerified?: boolean;
  disabled?: boolean;
  metadata?: { creationTime?: string; lastSignInTime?: string };
  customClaims?: Record<string, unknown>;
  providerData?: { providerId: string }[];
}): FireUser {
  const providers = (record.providerData ?? []).map((p) => mapProvider(p.providerId.replace(".com", "")));
  return {
    id: record.uid,
    email: record.email,
    phone: record.phoneNumber,
    user_metadata: { full_name: record.displayName ?? null, avatar_url: record.photoURL ?? null },
    app_metadata: { providers, ...(record.customClaims ?? {}) },
    created_at: record.metadata?.creationTime,
    updated_at: record.metadata?.lastSignInTime,
    email_confirmed_at: record.emailVerified ? record.metadata?.creationTime ?? null : null,
    last_sign_in_at: record.metadata?.lastSignInTime ?? null,
  };
}

async function restJson(url: string, body: Record<string, unknown>): Promise<{ ok: boolean; status: number; json: Record<string, unknown> }> {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: res.ok, status: res.status, json };
}

/** One-time auth tokens (invite/recovery/magiclink) minted by generateLink. */
const AUTH_TOKENS = "auth_tokens";

export class FireAuth {
  private db: FireDb;
  constructor(db: FireDb) {
    this.db = db;
  }
  private get env(): Env {
    return this.db.env;
  }
  private get auth() {
    return firebaseAuth(this.env);
  }

  // -- verification ------------------------------------------------------------
  async getClaims(token: string): Promise<FireResult<{ claims: FireClaims }>> {
    try {
      const decoded = await this.auth.verifyIdToken(token);
      const provider = (decoded.firebase as { sign_in_provider?: string } | undefined)?.sign_in_provider ?? "password";
      const claims: FireClaims = {
        sub: decoded.uid,
        role: "authenticated",
        session_id: `${decoded.uid}:${decoded.auth_time ?? decoded.iat ?? 0}`,
        email: decoded.email,
        email_verified: decoded.email_verified,
        aud: decoded.aud,
        exp: decoded.exp,
        iat: decoded.iat,
        auth_time: decoded.auth_time,
        firebase: { sign_in_provider: provider },
        app_metadata: {
          providers: [mapProvider(provider.replace(".com", ""))],
          ...(decoded as unknown as Record<string, unknown>),
        },
        user_metadata: {},
        amr: [{ method: mapProvider(provider.replace(".com", "")), timestamp: decoded.auth_time ?? decoded.iat ?? 0 }],
      };
      if (typeof (decoded as Record<string, unknown>).client_id === "string") {
        claims.client_id = (decoded as Record<string, unknown>).client_id as string;
      }
      return { data: { claims }, error: null };
    } catch (e) {
      return { data: null, error: { message: e instanceof Error ? e.message : "Invalid token" } };
    }
  }

  async getUser(token: string): Promise<FireResult<{ user: FireUser }>> {
    const claims = await this.getClaims(token);
    if (claims.error || !claims.data) return { data: null, error: claims.error };
    try {
      const record = await this.auth.getUser(claims.data.claims.sub);
      return { data: { user: toFireUser(record) }, error: null };
    } catch (e) {
      return { data: null, error: { message: e instanceof Error ? e.message : "User not found" } };
    }
  }

  async getSession(token?: string): Promise<FireResult<{ session: { access_token: string; user: FireUser } | null }>> {
    if (!token) return { data: { session: null }, error: null };
    const user = await this.getUser(token);
    if (user.error || !user.data) return { data: null, error: user.error };
    return { data: { session: { access_token: token, user: user.data.user } }, error: null };
  }

  async signOut(token?: string, scope?: string): Promise<FireResult<null>> {
    if (token && scope === "others") {
      const claims = await this.getClaims(token);
      if (claims.data) await this.auth.revokeRefreshTokens(claims.data.claims.sub).catch(() => undefined);
    } else if (token && scope === "global") {
      const claims = await this.getClaims(token);
      if (claims.data) await this.auth.revokeRefreshTokens(claims.data.claims.sub).catch(() => undefined);
    }
    return { data: null, error: null };
  }

  /** Throwaway password check (confirmPassword): verifies the password, signs out again. */
  async signInWithPassword(args: { email: string; password: string }): Promise<FireResult<{ user: FireUser; session: { access_token: string; refresh_token: string; expires_in: number } }>> {
    const apiKey = this.env.FIREBASE_API_KEY;
    if (!apiKey) return { data: null, error: { message: "Firebase API key is not set (FIREBASE_API_KEY).", code: "500" } };
    const { ok, status, json } = await restJson(`${IDENTITY_TOOLKIT}:signInWithPassword?key=${apiKey}`, {
      email: args.email,
      password: args.password,
      returnSecureToken: true,
    });
    if (!ok) {
      const message = (json.error as { message?: string } | undefined)?.message ?? "Sign-in failed";
      return { data: null, error: { message, code: String(status) } };
    }
    const user = await this.getUser(json.idToken as string);
    if (user.error || !user.data) return { data: null, error: { message: "Couldn't read the account." } };
    return { data: { user: user.data.user, session: { access_token: json.idToken as string, refresh_token: json.refreshToken as string, expires_in: Number(json.expiresIn ?? 3600) } }, error: null };
  }

  /** Redeem a one-time token (emailed link or code) into a session. */
  async verifyOtp(args: { token_hash: string; type: string; email?: string }): Promise<FireResult<{ user: FireUser; session: { access_token: string; refresh_token: string; expires_in: number } }>> {
    const apiKey = this.env.FIREBASE_API_KEY;
    const doc = await this.db.firestore.collection(AUTH_TOKENS).doc(args.token_hash).get();
    if (!doc.exists) return { data: null, error: { message: "That link has expired or was already used." } };
    const rec = doc.data() as { email: string; type: string; oobCode: string; used?: boolean; expiresAt?: string };
    if (rec.used) return { data: null, error: { message: "That link was already used." } };
    if (rec.expiresAt && Date.parse(rec.expiresAt) < Date.now()) return { data: null, error: { message: "That link has expired." } };
    await doc.ref.update({ used: true }).catch(() => undefined);
    if (!apiKey) return { data: null, error: { message: "Firebase API key is not set (FIREBASE_API_KEY)." } };
    try {
      if (rec.type === "magiclink" || rec.type === "invite" || rec.type === "email") {
        // Email sign-in link: redeem the Firebase code for a session.
        const { ok, json } = await restJson(`${IDENTITY_TOOLKIT}:signInWithEmailLink?key=${apiKey}`, {
          email: rec.email,
          oobCode: rec.oobCode,
          returnSecureToken: true,
        });
        if (!ok) return { data: null, error: { message: (json.error as { message?: string } | undefined)?.message ?? "That link didn't work." } };
        const user = await this.getUser(json.idToken as string);
        if (user.error || !user.data) return { data: null, error: { message: "Couldn't read the account." } };
        return {
          data: { user: user.data.user, session: { access_token: json.idToken as string, refresh_token: json.refreshToken as string, expires_in: Number(json.expiresIn ?? 3600) } },
          error: null,
        };
      }
      // recovery (and anything else): mint a custom token for the account; the browser
      // then sets its new password while signed in. The reset code itself stays valid.
      const userRecord = await this.auth.getUserByEmail(rec.email);
      const customToken = await this.auth.createCustomToken(userRecord.uid);
      const { ok, json } = await restJson(`${IDENTITY_TOOLKIT}:signInWithCustomToken?key=${apiKey}`, {
        token: customToken,
        returnSecureToken: true,
      });
      if (!ok) return { data: null, error: { message: "Couldn't sign you in." } };
      const user = await this.getUser(json.idToken as string);
      if (user.error || !user.data) return { data: null, error: { message: "Couldn't read the account." } };
      return {
        data: { user: user.data.user, session: { access_token: json.idToken as string, refresh_token: json.refreshToken as string, expires_in: Number(json.expiresIn ?? 3600) } },
        error: null,
      };
    } catch (e) {
      return { data: null, error: { message: e instanceof Error ? e.message : "That link didn't work." } };
    }
  }

  async signInWithOtp(args: { email: string; options?: { emailRedirectTo?: string; shouldCreateUser?: boolean } }): Promise<FireResult<null>> {
    return this.sendOobCode("EMAIL_SIGNIN", args.email, args.options?.emailRedirectTo);
  }

  async resetPasswordForEmail(email: string, options?: { redirectTo?: string }): Promise<FireResult<null>> {
    return this.sendOobCode("PASSWORD_RESET", email, options?.redirectTo);
  }

  private async sendOobCode(requestType: "EMAIL_SIGNIN" | "PASSWORD_RESET", email: string, continueUrl?: string): Promise<FireResult<null>> {
    const apiKey = this.env.FIREBASE_API_KEY;
    if (!apiKey) return { data: null, error: { message: "Firebase API key is not set (FIREBASE_API_KEY)." } };
    const { ok, json } = await restJson(`${IDENTITY_TOOLKIT}:sendOobCode?key=${apiKey}`, {
      requestType,
      email,
      continueUrl,
      canHandleCodeInApp: true,
    });
    if (!ok) return { data: null, error: { message: (json.error as { message?: string } | undefined)?.message ?? "Couldn't send that email." } };
    return { data: null, error: null };
  }

  async updateUser(args: { password?: string; email?: string; data?: Record<string, unknown> }, token?: string): Promise<FireResult<{ user: FireUser }>> {
    const claims = token ? await this.getClaims(token) : null;
    if (!claims?.data) return { data: null, error: { message: "Sign in to continue." } };
    try {
      const record = await this.auth.updateUser(claims.data.claims.sub, {
        ...(args.password ? { password: args.password } : {}),
        ...(args.email ? { email: args.email } : {}),
        ...(args.data?.full_name ? { displayName: String(args.data.full_name) } : {}),
      });
      return { data: { user: toFireUser(record) }, error: null };
    } catch (e) {
      return { data: null, error: { message: e instanceof Error ? e.message : "Couldn't update the account." } };
    }
  }

  async resend(args: { type: string; email: string }): Promise<FireResult<null>> {
    if (args.type === "signup" || args.type === "email") return this.sendOobCode("EMAIL_SIGNIN", args.email);
    return this.sendOobCode("PASSWORD_RESET", args.email);
  }

  onAuthStateChange(): { data: { subscription: { unsubscribe: () => void } } } {
    return { data: { subscription: { unsubscribe: () => undefined } } };
  }

  // -- admin API (mirrors supabase-js auth.admin) --------------------------------
  admin = {
    createUser: async (args: {
      email: string;
      password?: string;
      email_confirm?: boolean;
      user_metadata?: { full_name?: string; [key: string]: unknown };
      /** Stored as Firebase custom claims (GoTrue's app_metadata). */
      app_metadata?: Record<string, unknown>;
      phone?: string;
    }): Promise<FireResult<{ user: FireUser }>> => {
      try {
        const record = await this.auth.createUser({
          email: args.email,
          password: args.password,
          displayName: args.user_metadata?.full_name ? String(args.user_metadata.full_name) : undefined,
          phoneNumber: args.phone,
          emailVerified: args.email_confirm ?? false,
        });
        if (args.app_metadata) await this.auth.setCustomUserClaims(record.uid, args.app_metadata);
        return { data: { user: toFireUser({ ...record, customClaims: args.app_metadata }) }, error: null };
      } catch (e) {
        return { data: null, error: { message: e instanceof Error ? e.message : "Couldn't create the account." } };
      }
    },

    getUserById: async (uid: string): Promise<FireResult<{ user: FireUser }>> => {
      try {
        const record = await this.auth.getUser(uid);
        return { data: { user: toFireUser(record) }, error: null };
      } catch {
        return { data: null, error: { message: "That account doesn't exist." } };
      }
    },

    listUsers: async (args?: { page?: number; perPage?: number }): Promise<FireResult<{ users: FireUser[] }>> => {
      const perPage = args?.perPage ?? 50;
      const result = await this.auth.listUsers(perPage);
      return { data: { users: result.users.map((u: any) => toFireUser(u)) }, error: null };
    },

    deleteUser: async (uid: string): Promise<FireResult<null>> => {
      try {
        await this.auth.deleteUser(uid);
        return { data: null, error: null };
      } catch (e) {
        return { data: null, error: { message: e instanceof Error ? e.message : "Couldn't delete the account." } };
      }
    },

    updateUserById: async (uid: string, args: { password?: string; email?: string; user_metadata?: Record<string, unknown> }): Promise<FireResult<{ user: FireUser }>> => {
      try {
        const record = await this.auth.updateUser(uid, {
          ...(args.password ? { password: args.password } : {}),
          ...(args.email ? { email: args.email } : {}),
          ...(args.user_metadata?.full_name ? { displayName: String(args.user_metadata.full_name) } : {}),
        });
        return { data: { user: toFireUser(record) }, error: null };
      } catch (e) {
        return { data: null, error: { message: e instanceof Error ? e.message : "Couldn't update the account." } };
      }
    },

    signOut: async (token: string, scope?: string): Promise<FireResult<null>> => this.signOut(token, scope),

    /**
     * Make a one-time link (invite / recovery / magiclink / email). Returns GoTrue's
     * shape: properties.action_link (the Firebase link) and properties.hashed_token
     * (the Firebase oobCode — the app seals it and the browser redeems it via
     * verifyOtp). The mapping is also stored in Firestore so verifyOtp can find it.
     */
    generateLink: async (args: {
      type: "invite" | "recovery" | "magiclink" | "email" | "signup";
      email: string;
      options?: { redirectTo?: string; data?: Record<string, unknown> };
    }): Promise<FireResult<{ properties: { action_link: string; hashed_token: string; redirect_to?: string; type: string }; user: FireUser }>> => {
      const email = args.email.trim().toLowerCase();
      let userRecord;
      try {
        userRecord = await this.auth.getUserByEmail(email);
      } catch {
        // Invite/magiclink for an unknown address: create the account first (GoTrue did).
        if (args.type === "invite" || args.type === "magiclink" || args.type === "signup") {
          const created = await this.admin.createUser({ email, email_confirm: false });
          if (created.error || !created.data) return { data: null, error: created.error ?? { message: "Couldn't create the account." } };
          userRecord = await this.auth.getUser(created.data.user.id);
        } else {
          return { data: null, error: { message: "That account doesn't exist." } };
        }
      }
      const redirectTo = args.options?.redirectTo;
      let link: string;
      try {
        if (args.type === "recovery") link = await this.auth.generatePasswordResetLink(email, redirectTo ? { url: redirectTo } : undefined);
        else if (args.type === "magiclink" || args.type === "invite") link = await this.auth.generateSignInWithEmailLink(email, { url: redirectTo ?? "" });
        else link = await this.auth.generateEmailVerificationLink(email, redirectTo ? { url: redirectTo } : undefined);
      } catch (e) {
        return { data: null, error: { message: e instanceof Error ? e.message : "Couldn't make that link." } };
      }
      const oobCode = new URL(link).searchParams.get("oobCode") ?? "";
      if (!oobCode) return { data: null, error: { message: "Couldn't make that link." } };
      await this.db.firestore
        .collection(AUTH_TOKENS)
        .doc(oobCode)
        .set({
          email,
          type: args.type,
          oobCode,
          used: false,
          createdAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        });
      return {
        data: {
          properties: { action_link: link, hashed_token: oobCode, redirect_to: redirectTo, type: args.type },
          user: toFireUser(userRecord),
        },
        error: null,
      };
    },

    inviteUserByEmail: async (email: string, options?: { redirectTo?: string; data?: Record<string, unknown> }): Promise<FireResult<{ user: FireUser }>> => {
      const made = await this.admin.generateLink({ type: "invite", email, options });
      if (made.error || !made.data) return { data: null, error: made.error ?? { message: "Couldn't invite that address." } };
      return { data: { user: made.data.user }, error: null };
    },
  };

  /** Mint a GoTrue-shaped session for a uid (used by the compat /auth/v1 endpoints). */
  async sessionForUid(uid: string): Promise<{ access_token: string; refresh_token: string; user: FireUser } | null> {
    const apiKey = this.env.FIREBASE_API_KEY;
    if (!apiKey) return null;
    const customToken = await this.auth.createCustomToken(uid);
    const { ok, json } = await restJson(`${IDENTITY_TOOLKIT}:signInWithCustomToken?key=${apiKey}`, {
      token: customToken,
      returnSecureToken: true,
    });
    if (!ok) return null;
    const user = await this.getUser(json.idToken as string);
    if (user.error || !user.data) return null;
    return { access_token: json.idToken as string, refresh_token: json.refreshToken as string, user: user.data.user };
  }

  /** Refresh a Firebase refresh token into a new ID token. */
  async refreshSession(refreshToken: string): Promise<{ access_token: string; refresh_token: string; expires_in: number } | null> {
    const apiKey = this.env.FIREBASE_API_KEY;
    if (!apiKey) return null;
    const res = await fetch(`${SECURE_TOKEN}?key=${apiKey}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken }),
    });
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok || typeof json.id_token !== "string") return null;
    return {
      access_token: json.id_token as string,
      refresh_token: (json.refresh_token as string) ?? refreshToken,
      expires_in: Number(json.expires_in ?? 3600),
    };
  }
}
