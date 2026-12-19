/**
 * Connected businesses, as the app shows them (services/connections.ts and connectionWork.ts).
 *
 * Owners and admins connect, approve, choose what the other business may do here and end a
 * connection (the "apps" area, as connected apps are). The office uses a connection that's open:
 * messages, the clients passed either way (with the sales area) and work offered to us. Linking one
 * of our subs to their own Crewtavo is the subs office's. No AI assistant gets here
 * (noAssistants): what goes to another business is people's to send. Off on the public demo.
 */
import { ADMINS, OFFICE } from "@crewtavo/core";
import { CONNECTION_LIMITS } from "@crewtavo/core/connections";
import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { z } from "zod";
import type { AppEnv } from "../env";
import { requireCompany, requireUser } from "../lib/auth";
import { kickConnections } from "../lib/background";
import { HttpError, param, readJson, readQuery, uuid } from "../lib/http";
import { allow } from "../lib/limit";
import { noAssistants } from "../lib/noAssistants";
import { adminClient } from "../lib/supabase";
import {
  acceptInvite,
  approveConnection,
  changeAllows,
  companyConnection,
  connectionCheckCode,
  connectionsOff,
  createInvite,
  endConnection,
  listConnections,
  openConnectionSecret,
  ownConnectionAddress,
  previewInvite,
  showOnSchedule,
} from "../services/connections";
import {
  answerOffer,
  answerReferral,
  linkSub,
  listMessages,
  listOffers,
  listReferrals,
  offerDone,
  sendConnectionMessage,
  sendReferral,
} from "../services/connectionWork";

export const connections = new Hono<AppEnv>();

const off = createMiddleware<AppEnv>(async (c, next) => {
  if (connectionsOff(c.env)) throw new HttpError(403, "Connecting to other businesses is off on the demo.");
  await next();
});

const manage = [requireUser, noAssistants, off, requireCompany(ADMINS, "apps")] as const;
const office = [requireUser, noAssistants, off, requireCompany(OFFICE)] as const;
const sales = [requireUser, noAssistants, off, requireCompany(OFFICE, "sales")] as const;
const subs = [requireUser, noAssistants, off, requireCompany(OFFICE, "subs")] as const;

const allows = z.array(z.enum(["referrals", "calendar", "work", "messages"])).max(4);
const code = z.string().trim().min(10).max(2000);

/** This Crewtavo's own address, as APP_URL says: never the address a request came to. */
function ourAddress(c: AppEnv["Bindings"]) {
  const ours = ownConnectionAddress(c);
  if (!ours) throw new HttpError(503, "Crewtavo doesn't know its own web address yet, so it can't connect to other businesses.");
  return ours;
}

/** Each person a few tries a minute at connecting: an invite is held to tries at the other end too. */
async function connectLimit(c: { env: AppEnv["Bindings"]; var: { userId: string } }) {
  if (!(await allow(c.env, `connect-try:${c.var.userId}`, 20, 600))) throw new HttpError(429, "Too many tries. Wait a few minutes and try again.");
}

connections.get("/connections", ...office, async (c) => {
  const admins = (ADMINS as readonly string[]).includes(c.var.role);
  return c.json({ connections: await listConnections(adminClient(c.env), c.var.companyId, { admins }) });
});

connections.get("/connections/:id", ...office, async (c) => {
  const id = param(c, "id");
  const admins = (ADMINS as readonly string[]).includes(c.var.role);
  const admin = adminClient(c.env);
  const found = (await listConnections(admin, c.var.companyId, { admins })).find((r) => r.id === id);
  if (!found) throw new HttpError(404, "That connection isn't here.");
  if (admins && (found.status === "approval" || found.status === "waiting")) {
    const row = await companyConnection(admin, c.var.companyId, id);
    if (row.secret_sealed && row.peer_id) {
      found.check_code = await connectionCheckCode(await openConnectionSecret(c.env, row.secret_sealed), row.id, row.peer_id);
    }
  }
  return c.json({ connection: found });
});

connections.post("/connections/invite", ...manage, async (c) => {
  const body = await readJson(c, z.object({ note: z.string().max(CONNECTION_LIMITS.note).nullable().optional(), allow: allows }));
  await connectLimit(c);
  const invite = await createInvite(c.env, adminClient(c.env), c.var.companyId, c.var.userId, ourAddress(c.env), body);
  return c.json(invite, 201);
});

connections.post("/connections/preview", ...manage, async (c) => {
  const body = await readJson(c, z.object({ code }));
  await connectLimit(c);
  return c.json(await previewInvite(c.env, body.code));
});

connections.post("/connections/accept", ...manage, async (c) => {
  const body = await readJson(c, z.object({ code, allow: allows }));
  await connectLimit(c);
  const conn = await acceptInvite(c.env, adminClient(c.env), c.var.companyId, c.var.userId, ourAddress(c.env), body);
  return c.json({ id: conn.id }, 201);
});

connections.post("/connections/:id/approve", ...manage, async (c) => {
  const conn = await approveConnection(adminClient(c.env), c.var.companyId, param(c, "id"), c.var.userId);
  kickConnections(c);
  return c.json({ id: conn.id });
});

connections.patch("/connections/:id", ...manage, async (c) => {
  const body = await readJson(c, z.object({ allow: allows.optional(), show_on_schedule: z.boolean().optional() }));
  const admin = adminClient(c.env);
  const id = param(c, "id");
  if (body.allow) {
    await changeAllows(admin, c.var.companyId, id, body.allow, c.var.userId);
    kickConnections(c);
  }
  if (body.show_on_schedule !== undefined) {
    const conn = await companyConnection(admin, c.var.companyId, id);
    if (body.show_on_schedule && (conn.status !== "active" || !conn.peer_allows.includes("calendar"))) {
      throw new HttpError(409, "They don't share when they're busy, so there's nothing to show.");
    }
    await showOnSchedule(admin, conn, body.show_on_schedule, c.var.userId);
  }
  return c.json({ ok: true });
});

connections.post("/connections/:id/end", ...manage, async (c) => {
  await endConnection(adminClient(c.env), c.var.companyId, param(c, "id"), c.var.userId);
  kickConnections(c);
  return c.json({ ok: true });
});

// ---- Messages ----

connections.get("/connections/:id/messages", ...office, async (c) => {
  const admin = adminClient(c.env);
  const conn = await companyConnection(admin, c.var.companyId, param(c, "id"));
  return c.json({ messages: await listMessages(admin, c.var.companyId, conn.id) });
});

connections.post("/connections/:id/messages", ...office, async (c) => {
  const body = await readJson(c, z.object({ body: z.string().min(1).max(CONNECTION_LIMITS.message) }));
  if (!(await allow(c.env, `connect-message:${c.var.userId}`, 60, 60))) throw new HttpError(429, "Too many messages at once. Wait a minute.");
  const message = await sendConnectionMessage(adminClient(c.env), c.var.companyId, c.var.userId, param(c, "id"), body.body);
  kickConnections(c);
  return c.json({ message }, 201);
});

// ---- Clients passed on ----

connections.get("/connections/:id/referrals", ...sales, async (c) => {
  const admin = adminClient(c.env);
  const conn = await companyConnection(admin, c.var.companyId, param(c, "id"));
  return c.json({ referrals: await listReferrals(admin, c.var.companyId, { connectionId: conn.id }) });
});

connections.get("/connection-referrals", ...sales, async (c) => {
  return c.json({ referrals: await listReferrals(adminClient(c.env), c.var.companyId, { waiting: true }) });
});

connections.post("/connections/:id/referrals", ...sales, async (c) => {
  const body = await readJson(c, z.object({
    client_id: uuid,
    request_id: uuid.nullable().optional(),
    include: z.object({ email: z.boolean(), phone: z.boolean(), address: z.boolean() }),
    title: z.string().trim().min(1).max(CONNECTION_LIMITS.referralTitle),
    details: z.string().max(CONNECTION_LIMITS.referralDetails).nullable().optional(),
    note: z.string().max(CONNECTION_LIMITS.referralNote).nullable().optional(),
    consent: z.literal(true, { message: "Check that the client agreed to be passed on." }),
  }));
  if (!(await allow(c.env, `connect-referral:${c.var.userId}`, 30, 3600))) throw new HttpError(429, "Too many clients sent at once. Wait a while.");
  const referral = await sendReferral(adminClient(c.env), c.var.db, c.var.companyId, c.var.userId, param(c, "id"), body);
  kickConnections(c);
  return c.json({ referral }, 201);
});

connections.post("/connection-referrals/:id/answer", ...sales, async (c) => {
  const body = await readJson(c, z.object({ take: z.boolean() }));
  const result = await answerReferral(adminClient(c.env), c.var.companyId, c.var.userId, param(c, "id"), body.take);
  kickConnections(c);
  return c.json(result);
});

// ---- Work offered to us ----

connections.get("/connections/:id/offers", ...office, async (c) => {
  const admin = adminClient(c.env);
  const conn = await companyConnection(admin, c.var.companyId, param(c, "id"));
  return c.json({ offers: await listOffers(admin, c.var.companyId, { connectionId: conn.id }) });
});

connections.get("/connection-offers", ...office, async (c) => {
  const { waiting } = readQuery(c, z.object({ waiting: z.enum(["1", "0"]).optional() }));
  return c.json({ offers: await listOffers(adminClient(c.env), c.var.companyId, { waiting: waiting === "1" }) });
});

connections.post("/connection-offers/:id/answer", ...office, async (c) => {
  const body = await readJson(c, z.object({ accept: z.boolean(), reason: z.string().max(CONNECTION_LIMITS.declineReason).nullable().optional() }));
  const result = await answerOffer(c.env, adminClient(c.env), c.var.companyId, c.var.userId, param(c, "id"), body);
  if (result.queued) kickConnections(c);
  return c.json(result);
});

connections.post("/connection-offers/:id/done", ...office, async (c) => {
  const result = await offerDone(adminClient(c.env), c.var.companyId, c.var.userId, param(c, "id"));
  kickConnections(c);
  return c.json(result);
});

// ---- One of our subs, on their own Crewtavo ----

connections.put("/subcontractors/:id/connection", ...subs, async (c) => {
  const body = await readJson(c, z.object({ connection_id: uuid.nullable() }));
  const result = await linkSub(adminClient(c.env), c.var.db, c.var.companyId, param(c, "id"), body.connection_id);
  kickConnections(c);
  return c.json(result);
});
