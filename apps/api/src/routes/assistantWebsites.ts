/**
 * HTTP for Tavo websites: live previews, publishing, versions and rollback, the zip fallback, and
 * the website's own domain. The project rows themselves stay under PostgREST row-level security;
 * these routes are for what the database can't do: render records into slots, copy files out of
 * Storage, call Railway, and hand back a zip.
 */
import { ADMINS, OFFICE } from "@crewtavo/core";
import { designMemoryFrom, hasDesignMemory } from "@crewtavo/core/assistantBoard";
import { normalizeDomain } from "@crewtavo/core/address";
import { msg } from "@crewtavo/core/i18n";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { tavoBeta, type AppEnv, type Env } from "../env";
import { runInBackground } from "../lib/background";
import { requireCompany, requireUser } from "../lib/auth";
import { appUrl, asJson, dbError, HttpError, readJson, uuid } from "../lib/http";
import { adminClient } from "../lib/supabase";
import { addCustomDomain, certificateOf, checkWebsiteService, customDomainStatus, railwayIds, railwayRecords } from "../integrations/railway";
import { findZone, publicLookup } from "../lib/dns";
import { checkWebsiteFiles, pickedDesignHtml } from "../services/assistantWebsiteCheck";
import { loadWebsiteLiveData, type WebsiteLiveData } from "../services/assistantWebsiteData";
import { renderWebsitePage, websiteFileAllowed, type WebsiteFileOwner, type WebsiteSnapshotFile } from "../services/assistantWebsiteRender";
import {
  buildWebsiteRelease,
  queueWebsitePublish,
  runWebsitePublish,
  snapshotAndQueueWebsitePublish,
  websiteZip,
  type WebsitePublishRow,
  type WebsiteVersionRow,
} from "../services/assistantWebsites";
import { railwayAccess, railwayState } from "../services/railway";
import { platformOf } from "../lib/address";
import { slotTranslator } from "../services/assistantWebsiteData";

export const assistantWebsites = new Hono<AppEnv>();
const NOT_FOUND = msg("That website isn't there anymore.");
const BETA_NOT_FOUND = msg("Not found");
const DEMO_OFF = msg("Publishing websites is off on the demo.");
const publishingOff = (env: Pick<Env, "CREWTAVO_DEMO">) => Boolean(env.CREWTAVO_DEMO && env.CREWTAVO_DEMO !== "0");
type Ctx = Context<AppEnv>;

// The website workspace is part of the Tavo beta: none of it answers where boards themselves are off.
// The check sits behind requireCompany (rather than in a use() before it) so a sub is refused for
// being a sub, in the same words as everywhere else, before the beta decides anything.
async function betaOnly(c: Ctx, next: () => Promise<void>) {
  if (!tavoBeta(c.env)) throw new HttpError(404, c.var.t(BETA_NOT_FOUND));
  await next();
}
const marketing = [requireUser, requireCompany(OFFICE, "marketing"), betaOnly] as const;

async function websiteProject(c: Ctx, projectId: string) {
  const { data, error } = await c.var.db.from("assistant_projects").select("id, company_id, user_id, title, kind, personal, design_memory, design_project_id").eq("id", projectId).eq("company_id", c.var.companyId).eq("kind", "website").maybeSingle();
  if (error) throw dbError(error);
  if (!data) throw new HttpError(404, c.var.t(NOT_FOUND));
  return data;
}

function derivedFiles(files: Array<{ id: string; path: string; kind: string; content: string | null; storage_path: string | null; version: number; size_bytes: number }>, frames: Array<{ path: string; kind: string }>) {
  const frameByPath = new Map(frames.map((frame) => [frame.path, frame.kind]));
  const out: Record<string, WebsiteSnapshotFile> = {};
  for (const file of files) {
    const frame = frameByPath.get(file.path);
    const kind = file.kind === "text" && /\.html?$/i.test(file.path) ? "page" : file.kind === "text" && /\.css$/i.test(file.path) ? "stylesheet" : file.kind === "picture" ? "picture" : /\.(woff2?|ttf|otf)$/i.test(file.path) ? "font" : "asset";
    out[file.path] = {
      id: file.id,
      kind,
      version: file.version,
      content: file.content,
      storage_path: file.storage_path,
      size_bytes: file.size_bytes,
      publish: kind === "page" ? frame === "website" || (!frame && !file.path.startsWith("directions/")) : false,
    };
  }
  return out;
}

async function currentWebsiteFiles(c: Ctx, projectId: string) {
  const [filesResult, framesResult] = await Promise.all([
    c.var.db.from("assistant_project_files").select("id, path, kind, content, storage_path, version, size_bytes").eq("project_id", projectId).eq("deleted", false).order("path").limit(500),
    c.var.db.from("assistant_board_frames").select("path, kind").eq("project_id", projectId).limit(300),
  ]);
  if (filesResult.error) throw dbError(filesResult.error);
  if (framesResult.error) throw dbError(framesResult.error);
  return derivedFiles(filesResult.data ?? [], framesResult.data ?? []);
}

/**
 * Sign every project picture and live-record photo a preview can ask for, for five minutes. Only the
 * project's own pictures and this company's record photos are signed: a file row pointing anywhere
 * else in the bucket is never handed to the browser with the server's key.
 */
async function previewUrls(c: Ctx, owner: WebsiteFileOwner, files: Record<string, WebsiteSnapshotFile>, data: Awaited<ReturnType<typeof loadWebsiteLiveData>>) {
  const paths = new Set<string>();
  const add = (kind: Parameters<typeof websiteFileAllowed>[0], path: string | null | undefined) => {
    if (path && websiteFileAllowed(kind, path, owner)) paths.add(path);
  };
  for (const file of Object.values(files)) add("project", file.storage_path);
  for (const service of data.services) add("service", service.picture);
  for (const showcase of data.showcases) for (const photo of showcase.photos) add("showcase", photo.public_path);
  const urls = new Map<string, string>();
  const list = [...paths];
  if (!list.length) return urls;
  const { data: signed, error } = await adminClient(c.env).storage.from("files").createSignedUrls(list, 300);
  if (error) throw new HttpError(500, c.var.t(msg("The website's pictures couldn't be opened. Try again.")));
  for (const row of signed ?? []) if (row.path && row.signedUrl) urls.set(row.path, row.signedUrl);
  return urls;
}

/** The rendered current page, with live slots filled, exactly as publishing fills them. */
assistantWebsites.get("/assistant/websites/:projectId/preview", ...marketing, async (c) => {
  const projectId = uuid.parse(c.req.param("projectId"));
  await websiteProject(c, projectId);
  const files = await currentWebsiteFiles(c, projectId);
  const pages = Object.entries(files).filter(([, file]) => file.kind === "page" && file.publish !== false).map(([path]) => path);
  if (!pages.length) throw new HttpError(409, c.var.t(msg("The website needs at least one page before it can be previewed.")));
  const page = c.req.query("page") && pages.includes(c.req.query("page")!) ? c.req.query("page")! : pages.includes("index.html") ? "index.html" : pages[0]!;
  const data = await loadWebsiteLiveData(adminClient(c.env), c.var.companyId, appUrl(c));
  const owner: WebsiteFileOwner = { companyId: c.var.companyId, projectId };
  const signed = await previewUrls(c, owner, files, data);
  const rendered = renderWebsitePage({
    pagePath: page,
    files,
    data,
    owner,
    t: slotTranslator(data.company),
    mode: "preview",
    previewUrl: (path) => signed.get(path) ?? null,
    appUrl: appUrl(c),
  });
  return c.json({ page, pages, html: rendered.html });
});

/** Publishing state for the workspace: the site row, newest versions and newest publishes. */
assistantWebsites.get("/assistant/websites/:projectId", ...marketing, async (c) => {
  const projectId = uuid.parse(c.req.param("projectId"));
  const project = await websiteProject(c, projectId);
  const admin = adminClient(c.env);
  const [site, versions, publishes, railway, files, frames] = await Promise.all([
    c.var.db.from("assistant_website_sites").select("*").eq("project_id", projectId).maybeSingle(),
    c.var.db.from("assistant_website_versions").select("id, version, source_hash, created_at").eq("project_id", projectId).order("version", { ascending: false }).limit(20),
    c.var.db.from("assistant_website_publishes").select("*").eq("project_id", projectId).order("created_at", { ascending: false }).limit(20),
    railwayState(c.env, admin, c.var.companyId),
    c.var.db.from("assistant_project_files").select("path, kind, content, deleted").eq("project_id", projectId).eq("deleted", false).order("path").limit(300),
    c.var.db.from("assistant_board_frames").select("id, path, kind, x, y, width, height, picked").eq("project_id", projectId).limit(300),
  ]);
  for (const result of [site, versions, publishes, files, frames]) if (result.error) throw dbError(result.error);
  const memory = hasDesignMemory(project.design_memory) ? designMemoryFrom(project.design_memory) : null;
  const check = memory ? checkWebsiteFiles({ memory, files: files.data ?? [], frames: frames.data ?? [], pick: await pickedDesignHtml(c.var.db, project, memory) }) : null;
  const onRailway = platformOf(c.env) === "railway" && Boolean(railwayIds(c.env));
  // Connecting Railway is Settings → Hosting's (routes/railway.ts): an owner or admin with Settings, on a
  // one-business Crewtavo. Anyone else who can publish is told to ask one rather than shown a button that refuses.
  const canConnect = onRailway && c.env.CREWTAVO_SINGLE_COMPANY === "1" && ADMINS.includes(c.var.role) && c.var.permissions.includes("settings");
  return c.json({
    project,
    site: site.data,
    versions: versions.data ?? [],
    publishes: publishes.data ?? [],
    railway: { ...railway, on_railway: onRailway, can_connect: canConnect },
    design: { matches: check?.ok === true && check.finish?.close === true, checked: check?.ok === true },
  });
});

/** Publish the current files as a new immutable version. Upload finishes in the background. */
assistantWebsites.post("/assistant/websites/:projectId/publish", ...marketing, async (c) => {
  const projectId = uuid.parse(c.req.param("projectId"));
  if (publishingOff(c.env)) throw new HttpError(403, c.var.t(DEMO_OFF));
  await websiteProject(c, projectId);
  const active = await c.var.db.from("assistant_website_publishes").select("id", { count: "exact", head: true }).eq("project_id", projectId).in("state", ["queued", "going"]);
  if (active.error) throw dbError(active.error);
  if ((active.count ?? 0) > 0) throw new HttpError(409, c.var.t(msg("This website is already being published.")));
  const { version, publish } = await snapshotAndQueueWebsitePublish(c.var.db, { projectId, userId: c.var.userId });
  runInBackground(c, runWebsitePublish(c.env, adminClient(c.env), publish.id));
  return c.json({ version: { id: version.id, version: version.version }, publish });
});

/** Roll back by publishing an old immutable version again: history itself is never rewritten. */
assistantWebsites.post("/assistant/websites/:projectId/versions/:versionId/publish", ...marketing, async (c) => {
  const projectId = uuid.parse(c.req.param("projectId"));
  const versionId = uuid.parse(c.req.param("versionId"));
  if (publishingOff(c.env)) throw new HttpError(403, c.var.t(DEMO_OFF));
  await websiteProject(c, projectId);
  const version = await c.var.db.from("assistant_website_versions").select("id, company_id").eq("project_id", projectId).eq("id", versionId).maybeSingle();
  if (version.error) throw dbError(version.error);
  if (!version.data) throw new HttpError(404, c.var.t(msg("That website version isn't there anymore.")));
  const active = await c.var.db.from("assistant_website_publishes").select("id", { count: "exact", head: true }).eq("project_id", projectId).in("state", ["queued", "going"]);
  if (active.error) throw dbError(active.error);
  if ((active.count ?? 0) > 0) throw new HttpError(409, c.var.t(msg("This website is already being published.")));
  const publish = await queueWebsitePublish(c.var.db, { projectId, companyId: c.var.companyId, versionId, userId: c.var.userId });
  runInBackground(c, runWebsitePublish(c.env, adminClient(c.env), publish.id));
  return c.json({ publish });
});

async function versionForDownload(c: Ctx, projectId: string, versionId: string): Promise<WebsiteVersionRow> {
  const { data, error } = await c.var.db.from("assistant_website_versions").select("*").eq("project_id", projectId).eq("id", versionId).maybeSingle();
  if (error) throw dbError(error);
  if (!data) throw new HttpError(404, c.var.t(msg("That website version isn't there anymore.")));
  return { ...(data as Omit<WebsiteVersionRow, "files">), files: data.files as unknown as WebsiteVersionRow["files"] };
}

function zipResponse(zip: Uint8Array, name: string) {
  return new Response(zip.buffer.slice(zip.byteOffset, zip.byteOffset + zip.byteLength) as ArrayBuffer, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${name}"`,
      "Cache-Control": "no-store",
    },
  });
}

function zipName(title: string, version: number | null) {
  const base = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "website";
  return `${base}${version ? `-v${version}` : ""}.zip`;
}

/** The current files as a zip without asking Railway: the fallback for Docker installs or refused access. */
assistantWebsites.post("/assistant/websites/:projectId/zip", ...marketing, async (c) => {
  const projectId = uuid.parse(c.req.param("projectId"));
  const project = await websiteProject(c, projectId);
  const files = await currentWebsiteFiles(c, projectId);
  const version: WebsiteVersionRow = { id: "current", project_id: projectId, company_id: c.var.companyId, version: 0, files, source_hash: "", created_by: null, created_at: new Date().toISOString() };
  const data = await loadWebsiteLiveData(adminClient(c.env), c.var.companyId, appUrl(c));
  const { data: site } = await c.var.db.from("assistant_website_sites").select("railway_domain, custom_domain, custom_domain_status").eq("project_id", projectId).maybeSingle();
  const domain = site?.custom_domain_status === "done" && site.custom_domain ? site.custom_domain : site?.railway_domain;
  const release = await buildWebsiteRelease({ admin: adminClient(c.env), appUrl: appUrl(c), version, data, siteUrl: domain ? `https://${domain}` : null });
  return zipResponse(websiteZip(release.files), zipName(project.title, null));
});

/** The exact static files of one version as a zip: the fallback when Railway isn't connected. */
assistantWebsites.get("/assistant/websites/:projectId/versions/:versionId/download", ...marketing, async (c) => {
  const projectId = uuid.parse(c.req.param("projectId"));
  const versionId = uuid.parse(c.req.param("versionId"));
  const project = await websiteProject(c, projectId);
  const version = await versionForDownload(c, projectId, versionId);
  const before = await c.var.db
    .from("assistant_website_publishes")
    .select("data")
    .eq("project_id", projectId)
    .eq("version_id", versionId)
    .not("data", "is", null)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (before.error) throw dbError(before.error);
  const stored = before.data ? (before.data.data as unknown as WebsiteLiveData) : undefined;
  const data = stored ?? (await loadWebsiteLiveData(adminClient(c.env), c.var.companyId, appUrl(c)));
  const { data: site } = await c.var.db.from("assistant_website_sites").select("railway_domain, custom_domain, custom_domain_status").eq("project_id", projectId).maybeSingle();
  const domain = site?.custom_domain_status === "done" && site.custom_domain ? site.custom_domain : site?.railway_domain;
  const release = await buildWebsiteRelease({ admin: adminClient(c.env), appUrl: appUrl(c), version, data, siteUrl: domain ? `https://${domain}` : null });
  return zipResponse(websiteZip(release.files), zipName(project.title, version.version));
});

/** Add or re-check the website's own domain on its Website service, never on Crewtavo's service. */
assistantWebsites.post("/assistant/websites/:projectId/domain", ...marketing, async (c) => {
  const projectId = uuid.parse(c.req.param("projectId"));
  const body = await readJson(c, z.object({ domain: z.string().trim().min(4).max(253) }));
  if (publishingOff(c.env)) throw new HttpError(403, c.var.t(DEMO_OFF));
  await websiteProject(c, projectId);
  const domain = normalizeDomain(body.domain);
  if (!domain) throw new HttpError(400, c.var.t(msg("That doesn't look like a web address.")));
  const admin = adminClient(c.env);
  const access = await railwayAccess(c.env, admin, c.var.companyId);
  if (!access) throw new HttpError(400, c.var.t(msg("Connect Railway in Settings → Web address first.")));
  const { data: site, error: siteError } = await admin.from("assistant_website_sites").select("*").eq("project_id", projectId).maybeSingle();
  if (siteError) throw dbError(siteError);
  if (!site?.railway_service_id) throw new HttpError(409, c.var.t(msg("Publish the website once before adding its address.")));
  await checkWebsiteService(c.env, access, site.railway_service_id);
  const added = site.custom_domain_id && site.custom_domain === domain
    ? { ...(await customDomainStatus(c.env, access, site.custom_domain_id)), added: false }
    : await addCustomDomain(c.env, access, domain, site.railway_service_id, null);
  const zone = (await findZone(publicLookup(), domain))?.zone ?? null;
  const status = certificateOf(added.status) === "issued" && added.status.verified ? "done" : "waiting";
  const newlyDone = status === "done" && (site.custom_domain_status !== "done" || site.custom_domain !== added.domain);
  const { error } = await admin
    .from("assistant_website_sites")
    .update({
      custom_domain: added.domain,
      custom_domain_id: added.id,
      custom_domain_status: status,
      domain_records: asJson(railwayRecords(added.domain, added.status, zone)),
      ...(newlyDone && site.live_publish_id ? { republish_after: new Date(Date.now() + 2 * 60_000).toISOString() } : {}),
      updated_at: new Date().toISOString(),
    } as never)
    .eq("project_id", projectId);
  if (error) throw dbError(error);
  return c.json({ domain: added.domain, status, records: railwayRecords(added.domain, added.status, zone), certificate: certificateOf(added.status) });
});
