/**
 * HTTP for Tavo campaigns: the piece pictures the browser renders (since no server draws HTML) and
 * the workspace facts the campaign screen needs. Everything a send does is a tool, so the chat's
 * own rules — marketing access, and the one OK — decide it; these routes only carry pictures and
 * reads the database can't.
 */
import { OFFICE } from "@crewtavo/core";
import { msg } from "@crewtavo/core/i18n";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { tavoBeta, type AppEnv } from "../env";
import { requireCompany, requireUser } from "../lib/auth";
import { dbError, HttpError, readJson } from "../lib/http";
import { clientIp } from "../lib/visitor";
import { adminClient } from "../lib/supabase";
import { allow } from "../lib/limit";
import { isJpeg } from "../services/photos";
import { companyLob } from "../services/postcards";
import { emailReady } from "../lib/notify";
import { audienceFacts, loadCampaignPieces, renditionStoragePath } from "../services/assistantCampaigns";
import type { CampaignAudience } from "@crewtavo/core/campaigns";

export const assistantCampaigns = new Hono<AppEnv>();
const NOT_FOUND = msg("That campaign board isn't there anymore.");
const BETA_NOT_FOUND = msg("Not found");
type Ctx = Context<AppEnv>;

async function betaOnly(c: Ctx, next: () => Promise<void>) {
  if (!tavoBeta(c.env)) throw new HttpError(404, c.var.t(BETA_NOT_FOUND));
  await next();
}
const marketing = [requireUser, requireCompany(OFFICE, "marketing"), betaOnly] as const;

const RENDITION_MAX_BYTES = 24 * 1024 * 1024;

async function campaignProject(c: Ctx, projectId: string) {
  const { data, error } = await c.var.db.from("assistant_projects").select("id, title, kind").eq("id", projectId).eq("company_id", c.var.companyId).maybeSingle();
  if (error) throw dbError(error);
  if (!data || data.kind !== "campaign") throw new HttpError(404, c.var.t(NOT_FOUND));
  return data;
}

/**
 * The pieces as they stand: what each still needs before a send can read it (the picture not drawn
 * yet, the piece changed since), and the connections the sends go through, so the campaign screen
 * can say honestly what isn't ready. Empty renditions are normal: they fill in while the board is
 * open.
 */
assistantCampaigns.get("/assistant/campaigns/:projectId/pieces", ...marketing, async (c) => {
  const project = await campaignProject(c, c.req.param("projectId"));
  const pieces = await loadCampaignPieces(c.var.db, project.id);
  const admin = adminClient(c.env);
  const [metaRow, lob, email] = await Promise.all([
    admin.from("integrations").select("status").match({ company_id: c.var.companyId, provider: "meta" }).maybeSingle(),
    companyLob(c.env, admin, c.var.companyId).catch(() => null),
    emailReady(c.env, c.var.companyId),
  ]);
  return c.json({
    pieces: pieces.map((piece) => ({
      path: piece.frame.path,
      kind: piece.frame.kind,
      title: piece.frame.title,
      ready: !piece.problem,
      problem: piece.problem,
      rendition: piece.rendition ? { width: piece.rendition.width, height: piece.rendition.height, file_version: piece.rendition.file_version, storage_path: piece.rendition.storage_path } : null,
      file_version: piece.file?.version ?? null,
    })),
    connections: { meta: metaRow.data?.status === "connected", lob: Boolean(lob), email },
  });
});

/** An audience as the send tools take it: the same keys campaign_send_facts reads. */
const audienceInput = z
  .object({
    statuses: z.array(z.enum(["lead", "active", "archived"])).optional(),
    tags_any: z.array(z.string().max(60)).max(20).optional(),
    tags_none: z.array(z.string().max(60)).max(20).optional(),
    no_visit_days: z.number().int().min(1).max(3650).nullable().optional(),
    cities: z.array(z.string().max(100)).max(50).optional(),
    services: z.array(z.string().max(120)).max(50).optional(),
    recurring: z.enum(["yes", "no"]).optional(),
    recurring_ending: z.boolean().optional(),
  })
  .strict();

/**
 * Who an audience reaches now, for the send card's own lines: the counts on it are read live, as
 * they will be when the send goes, rather than copied from what the model was told. The same facts
 * the campaign_send_facts tool reads, in the same shape.
 */
assistantCampaigns.post("/assistant/campaigns/:projectId/audience-facts", ...marketing, async (c) => {
  const project = await campaignProject(c, c.req.param("projectId"));
  const body = await readJson(c, z.object({ postcard_audience: audienceInput.optional(), email_audience: audienceInput.optional() }));
  const out: Record<string, unknown> = {};
  if (body.postcard_audience) {
    const facts = await audienceFacts(c.var.db, c.var.companyId, body.postcard_audience as CampaignAudience, true);
    out.postcards = {
      count: facts.count,
      no_address: facts.left_out.filter((row) => row.reason !== "opted_out" && row.reason !== "archived").map((row) => row.name),
      opted_out: facts.left_out.filter((row) => row.reason === "opted_out").length,
    };
  }
  if (body.email_audience) {
    const facts = await audienceFacts(c.var.db, c.var.companyId, body.email_audience as CampaignAudience, false);
    out.email = { count: facts.count, opted_out: facts.opted_out ?? 0, no_email: facts.no_email ?? 0 };
  }
  return c.json({ ...out, project: project.id });
});

/**
 * One piece's picture as the browser drew it. The upload must be the file version it names, of a
 * piece that's really on the board: anything else would let a picture that isn't the piece go out
 * as the piece. Stored inside the project's own folder, one per version; the row says which file
 * version it draws so a send never mistakes an old picture for the piece. This route is the only
 * writer of rendition rows (people can't write the table), so the row always names the file it
 * saved here.
 */
assistantCampaigns.post("/assistant/campaigns/:projectId/renditions", ...marketing, async (c) => {
  const project = await campaignProject(c, c.req.param("projectId"));
  const body = await c.req.parseBody();
  const path = typeof body.path === "string" ? body.path : "";
  const fileVersion = Number(body.file_version);
  const width = Number(body.width);
  const height = Number(body.height);
  const upload = body.picture;
  if (!path || !Number.isInteger(fileVersion) || fileVersion < 1) throw new HttpError(400, c.var.t(msg("The rendition doesn't say which piece and version it draws.")));
  if (!(upload instanceof File) || !upload.size) throw new HttpError(400, c.var.t(msg("The picture isn't there.")));
  if (upload.size > RENDITION_MAX_BYTES) throw new HttpError(400, c.var.t(msg("The picture is too large.")));
  const bytes = new Uint8Array(await upload.arrayBuffer());
  if (!isJpeg(bytes)) throw new HttpError(400, c.var.t(msg("The picture is a JPEG, as the board draws it.")));
  const [fileRow, frameRow] = await Promise.all([
    c.var.db.from("assistant_project_files").select("version").eq("project_id", project.id).eq("path", path).eq("deleted", false).maybeSingle(),
    c.var.db.from("assistant_board_frames").select("id, kind").eq("project_id", project.id).eq("path", path).maybeSingle(),
  ]);
  if (fileRow.error) throw dbError(fileRow.error);
  if (frameRow.error) throw dbError(frameRow.error);
  if (!fileRow.data || !frameRow.data) throw new HttpError(400, c.var.t(msg("That piece isn't on the board.")));
  if (!["post", "postcard"].includes(frameRow.data.kind)) throw new HttpError(400, c.var.t(msg("Only the post and postcard pieces go out as pictures.")));
  if (fileRow.data.version !== fileVersion) throw new HttpError(409, c.var.t(msg("The piece changed while its picture was drawn. Draw it again.")));
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 8 || height < 8 || width > 12000 || height > 12000) throw new HttpError(400, c.var.t(msg("The picture's size doesn't add up.")));
  const storagePath = renditionStoragePath(c.var.companyId, project.id, path, fileVersion);
  const admin = adminClient(c.env);
  const { error: uploadError } = await admin.storage.from("files").upload(storagePath, bytes, { contentType: "image/jpeg", upsert: true });
  if (uploadError) throw new HttpError(500, c.var.t(msg("The picture couldn't be saved. Try again.")));
  const { error: writeError } = await admin.from("assistant_campaign_renditions").upsert({
    project_id: project.id,
    company_id: c.var.companyId,
    path,
    file_version: fileVersion,
    storage_path: storagePath,
    width,
    height,
    bytes: bytes.length,
    created_by: c.var.userId,
    updated_at: new Date().toISOString(),
  } as never, { onConflict: "project_id,path" });
  if (writeError) throw dbError(writeError);
  return c.json({ ok: true, storage_path: storagePath }, 201);
});

// A frozen campaign picture, fetched by mail apps reading a designed campaign email: the copy made
// when the campaign was written, under unguessable ids, images only. Long-cached: a copy never
// changes, because a sent email can't.
assistantCampaigns.on(["GET", "HEAD"], "/public/campaign-art/:company/:campaign/:file", async (c) => {
  const { company, campaign, file } = c.req.param();
  if (!/^[0-9a-f-]{36}$/.test(company) || !/^[0-9a-f-]{36}$/.test(campaign) || !/^[0-9a-f-]{36}\.(jpg|jpeg|png|webp|gif)$/.test(file)) throw new HttpError(404, "Picture not found.");
  if (!(await allow(c.env, `campaign-art:${clientIp(c)}`, 600, 60))) throw new HttpError(429, "Too many requests. Try again in a minute.");
  const admin = adminClient(c.env);
  const path = `${company}/campaign-art/${campaign}/${file}`;
  const downloaded = await admin.storage.from("files").download(path);
  if (downloaded.error || !downloaded.data) throw new HttpError(404, "Picture not found.");
  const bytes = new Uint8Array(await downloaded.data.arrayBuffer());
  if (!bytes.length) throw new HttpError(404, "Picture not found.");
  const type = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif" }[file.split(".").pop()!] ?? "image/jpeg";
  const headers = { "Content-Type": type, "Content-Length": String(bytes.length), "X-Content-Type-Options": "nosniff", "X-Robots-Tag": "noindex", "Cache-Control": "public, max-age=31536000, immutable" };
  return c.req.method === "HEAD" ? c.body(null, 200, headers) : c.body(bytes, 200, headers);
});
