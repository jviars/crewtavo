/**
 * Publishing a Tavo website. A version is an immutable snapshot of the project's files; publishing
 * renders that snapshot with the live records, copies every picture and font into the release, adds
 * its sitemap, robots, security headers and redirects, and uploads one gzipped tar to the Website
 * service Crewtavo created in the business's own Railway project. Railway is never searched by
 * service name: only the id stored on the website row is used, so this can never touch the service
 * Crewtavo itself runs on. Without Railway access the same files are the zip the owner downloads.
 */
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createGzip } from "node:zlib";
import { strToU8, zipSync } from "fflate";
import { SitemapStream, streamToPromise } from "sitemap";
import { pack } from "tar-stream";
import { ADMINS } from "@crewtavo/core";
import { WEBSITE_FILE_LIMIT, WEBSITE_RELEASE_LIMIT, websiteContentType, websitePageAddress, websitePublishPagePaths } from "@crewtavo/core/assistantWebsite";
import type { Env } from "../env";
import { checkWebsiteService, createGeneratedDomain, createWebsiteService, deploymentStatus, generatedDomains, RailwayError, uploadWebsiteRelease } from "../integrations/railway";
import { mustWrite, noteFailedWrite } from "../lib/dbWrite";
import { asJson, dbError, HttpError } from "../lib/http";
import type { Db } from "../lib/supabase";
import { shareJpeg } from "../lib/shareImage";
import { loadWebsiteLiveData, slotTranslator, websiteLiveDataJson, type WebsiteLiveData } from "./assistantWebsiteData";
import { renderWebsiteFiles, websiteFileAllowed, websiteFontPath, type WebsiteFileOwner, type WebsiteRenderAsset, type WebsiteSnapshotFile } from "./assistantWebsiteRender";
import { designFontBytes } from "./designFontFiles";
import { railwayAccess } from "./railway";

export interface WebsiteFileOut {
  path: string;
  bytes: Uint8Array;
  contentType: string;
}

export interface WebsiteVersionRow {
  id: string;
  project_id: string;
  company_id: string;
  version: number;
  files: Record<string, WebsiteSnapshotFile>;
  source_hash: string;
  created_by: string | null;
  created_at: string;
}

export interface WebsitePublishRow {
  id: string;
  project_id: string;
  company_id: string;
  version_id: string;
  automatic: boolean;
  state: "queued" | "going" | "live" | "failed" | "superseded";
  data_hash: string | null;
  data: WebsiteLiveData | null;
  slot_sources: Record<string, string>;
  railway_deployment_id: string | null;
  url: string | null;
  logs_url: string | null;
  error: string | null;
  queued_by: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

export interface WebsiteSiteRow {
  project_id: string;
  company_id: string;
  railway_service_id: string | null;
  railway_domain: string | null;
  custom_domain: string | null;
  custom_domain_id: string | null;
  custom_domain_status: string | null;
  domain_records: unknown[];
  live_publish_id: string | null;
  republish_after: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

const sha256 = (text: string | Uint8Array) => createHash("sha256").update(text).digest("hex");
const textBytes = (text: string) => strToU8(text);
const failure = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 1000);

function versionFiles(row: { files: unknown }): Record<string, WebsiteSnapshotFile> {
  return (row.files && typeof row.files === "object" ? row.files : {}) as Record<string, WebsiteSnapshotFile>;
}

function pageUrl(origin: string, path: string) {
  return `${origin}${websitePageAddress(path)}`;
}

async function sitemapXml(paths: string[], origin: string) {
  const stream = new SitemapStream({ hostname: origin });
  for (const path of paths) stream.write({ url: pageUrl(origin, path).slice(origin.length) || "/" });
  stream.end();
  return (await streamToPromise(stream)).toString();
}

function securityHeaders(appUrl: string, scriptHashes: readonly string[] = []) {
  const app = new URL(appUrl).origin;
  const cloudflare = "https://challenges.cloudflare.com";
  const hashes = scriptHashes.length ? ` ${scriptHashes.join(" ")}` : "";
  return `/*
  Content-Security-Policy: default-src 'none'; script-src ${app} ${cloudflare}${hashes}; style-src 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src ${app} ${cloudflare}; frame-src ${app} ${cloudflare}; form-action ${app}; base-uri 'none'; object-src 'none'; frame-ancestors 'none'
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=()
  Cache-Control: public, max-age=0, must-revalidate

/assets/*
  Cache-Control: public, max-age=31536000, immutable
`;
}

function redirects(paths: string[]) {
  const lines = ["# Send the file addresses to the clean ones Railway already serves.", "/index.html / 301"];
  for (const path of paths) {
    if (path === "index.html" || !/\.html?$/i.test(path)) continue;
    lines.push(`/${path} ${websitePageAddress(path)} 301`);
  }
  return `${lines.join("\n")}\n`;
}

function robotsTxt(origin: string) {
  return `User-agent: *\nAllow: /\n\nSitemap: ${origin}/sitemap.xml\n`;
}

async function downloadAsset(admin: Db, asset: WebsiteRenderAsset, owner: WebsiteFileOwner): Promise<Uint8Array> {
  // The renderer already leaves such a file out; this is the last check before the server's key reads it.
  if (!websiteFileAllowed(asset.kind, asset.storage_path, owner)) throw new Error(`A file the website uses isn't one of this business's own (${asset.storage_path.split("/").pop() ?? "file"}).`);
  const { data, error } = await admin.storage.from("files").download(asset.storage_path);
  if (error || !data) throw new Error(`A file the website uses couldn't be read (${asset.storage_path.split("/").pop() ?? "file"}).`);
  return new Uint8Array(await data.arrayBuffer());
}

/** Big photos go out as web-sized JPEGs, well before Railway's 25 MiB file boundary. */
const RESIZE_PHOTOS_AT = 15 * 1024 * 1024;
const PHOTO_WIDTHS = [2400, 1600, 1000];

async function prepareAsset(admin: Db, asset: WebsiteRenderAsset, owner: WebsiteFileOwner): Promise<{ path: string; bytes: Uint8Array }> {
  let bytes = await downloadAsset(admin, asset, owner);
  let path = asset.output_path;
  if (!/\.(jpe?g|png)$/i.test(path) || bytes.length < RESIZE_PHOTOS_AT) return { path, bytes };
  let problem: unknown = null;
  for (const width of PHOTO_WIDTHS) {
    try {
      const made = await shareJpeg(bytes, { max: width });
      if (made.body.length < bytes.length) {
        bytes = made.body;
        path = path.replace(/\.[A-Za-z0-9]+$/, ".jpg");
      }
      if (bytes.length <= WEBSITE_FILE_LIMIT) return { path, bytes };
    } catch (error) {
      problem = error;
      break;
    }
  }
  if (bytes.length <= WEBSITE_FILE_LIMIT) return { path, bytes };
  const name = asset.storage_path.split("/").pop() ?? "picture";
  if (problem) throw new Error(`A picture the website uses (${name}) couldn't be resized for publishing. Save it as a smaller JPEG and try again.`);
  throw new Error(`A picture the website uses (${name}) is still over Railway's 25 MB file limit after resizing. Save it smaller and try again.`);
}

/**
 * Render a version into the exact files of a release. `siteUrl` may be empty for a zip whose final
 * address isn't known yet; Railway publishes always have one before this is called.
 */
export async function buildWebsiteRelease(input: {
  admin: Db;
  appUrl: string;
  version: WebsiteVersionRow;
  data: WebsiteLiveData;
  siteUrl?: string | null;
}): Promise<{ files: WebsiteFileOut[]; slot_sources: Record<string, string>; totalBytes: number }> {
  const files = versionFiles(input.version);
  const paths = websitePublishPagePaths(files);
  if (!paths.length) throw new Error("The website needs at least one page before it can be published.");
  const origin = input.siteUrl?.replace(/\/+$/, "") || null;
  const owner: WebsiteFileOwner = { companyId: input.version.company_id, projectId: input.version.project_id };
  const rendered = renderWebsiteFiles({
    files,
    data: input.data,
    owner,
    t: slotTranslator(input.data.company),
    mode: "publish",
    siteUrl: origin,
    appUrl: input.appUrl,
  });
  const assets = new Map<string, WebsiteRenderAsset>();
  for (const asset of rendered.assets) if (!assets.has(asset.key)) assets.set(asset.key, asset);
  const prepared = new Map<string, { path: string; bytes: Uint8Array }>();
  // Pictures are held whole while they are resized; copying them one at a time keeps a large
  // release from multiplying that memory inside one publish.
  for (const asset of assets.values()) prepared.set(asset.key, await prepareAsset(input.admin, asset, owner));
  // A PNG or .jpeg photo that became a publish-sized JPEG keeps its stable id but changes ending;
  // the pages were rendered before its size was known, so their references move with it.
  const pagesHtml = rendered.pages.map((page) => {
    let html = page.html;
    for (const asset of assets.values()) {
      const finalPath = prepared.get(asset.key)?.path;
      if (finalPath && finalPath !== asset.output_path) html = html.replaceAll(`/${asset.output_path}`, `/${finalPath}`);
    }
    return { ...page, html };
  });
  const out: WebsiteFileOut[] = pagesHtml.map((page) => ({ path: page.path, bytes: textBytes(page.html), contentType: websiteContentType(page.path) }));
  for (const asset of assets.values()) {
    const file = prepared.get(asset.key)!;
    out.push({ path: file.path, bytes: file.bytes, contentType: websiteContentType(file.path) });
  }
  for (const file of new Set(rendered.pages.flatMap((page) => page.fonts))) {
    // One that can't be read is left out: the page then shows the family named after it.
    const bytes = await designFontBytes(file, input.appUrl);
    if (bytes) out.push({ path: websiteFontPath(file), bytes, contentType: websiteContentType(file) });
  }
  if (origin) {
    out.push({ path: "sitemap.xml", bytes: textBytes(await sitemapXml(paths, origin)), contentType: "application/xml; charset=utf-8" });
    out.push({ path: "robots.txt", bytes: textBytes(robotsTxt(origin)), contentType: "text/plain; charset=utf-8" });
  }
  const scriptHashes = [
    ...new Set(
      pagesHtml.flatMap((page) =>
        [...page.html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
          .filter((match) => !/\bsrc\s*=/i.test(match[1] ?? ""))
          .map((match) => `'sha256-${createHash("sha256").update(match[2] ?? "").digest("base64")}'`),
      ),
    ),
  ];
  out.push({ path: "_headers", bytes: textBytes(securityHeaders(input.appUrl, scriptHashes)), contentType: "text/plain; charset=utf-8" });
  out.push({ path: "_redirects", bytes: textBytes(redirects(paths)), contentType: "text/plain; charset=utf-8" });

  const seen = new Set<string>();
  let totalBytes = 0;
  for (const file of out) {
    if (seen.has(file.path)) throw new Error(`Two website files would both be ${file.path}.`);
    seen.add(file.path);
    if (file.bytes.length > WEBSITE_FILE_LIMIT) throw new Error(`${file.path} is over Railway's 25 MB file limit.`);
    totalBytes += file.bytes.length;
  }
  if (totalBytes > WEBSITE_RELEASE_LIMIT) throw new Error("The website is over Railway's 1 GB release limit.");

  const slot_sources: Record<string, string> = {};
  for (const page of pagesHtml) {
    for (const [kind, source] of Object.entries(page.slots)) {
      const hash = sha256(String(source));
      if (slot_sources[kind] && slot_sources[kind] !== hash) throw new Error(`The ${kind.replace("_", " ")} slot is not the same on every page.`);
      slot_sources[kind] = hash;
    }
  }
  return { files: out.sort((a, b) => a.path.localeCompare(b.path)), slot_sources, totalBytes };
}

/**
 * The release as a zip, for the fallback download and for keeping or testing a version locally,
 * on any host. Each page but the home page goes in its own folder
 * (about.html as about/index.html), so the clean addresses its links use (/about/) open on a plain
 * file host too, not only on one that reads _redirects.
 */
export function websiteZip(files: WebsiteFileOut[]): Uint8Array {
  const input: Record<string, Uint8Array> = {};
  const paths = new Set(files.map((file) => file.path));
  for (const file of files) {
    const folder = /\.html?$/i.test(file.path) && !/(^|\/)index\.html?$/i.test(file.path) ? `${websitePageAddress(file.path).slice(1)}index.html` : null;
    input[folder && !paths.has(folder) ? folder : file.path] = file.bytes;
  }
  return zipSync(input, { level: 9 });
}

/** The release as the gzipped tar Railway's backboard `up` endpoint takes. */
export async function websiteTarGz(files: WebsiteFileOut[]): Promise<Buffer> {
  const archive = pack();
  const gzip = createGzip({ level: 9 });
  archive.pipe(gzip);
  const chunks: Buffer[] = [];
  gzip.on("data", (chunk: Buffer) => chunks.push(chunk));
  const done = once(gzip, "end");
  for (const file of files) {
    await new Promise<void>((resolve, reject) => {
      archive.entry({ name: `./${file.path}`, type: "file", mode: 0o644, size: file.bytes.length }, Buffer.from(file.bytes), (error) => (error ? reject(error) : resolve()));
    });
  }
  archive.finalize();
  await done;
  return Buffer.concat(chunks);
}

/** What decides whether a refresh has anything new to say: the records, plus the addresses baked into files. */
export const dataHashFor = (data: WebsiteLiveData, domain = "", appUrl = "") => sha256(JSON.stringify([websiteLiveDataJson(data), domain, appUrl]));

async function readPublish(admin: Db, id: string): Promise<WebsitePublishRow | null> {
  const { data, error } = await admin.from("assistant_website_publishes").select("*").eq("id", id).maybeSingle();
  if (error) throw dbError(error);
  return data as WebsitePublishRow | null;
}

async function readVersion(admin: Db, projectId: string, id: string): Promise<WebsiteVersionRow> {
  const { data, error } = await admin.from("assistant_website_versions").select("*").eq("project_id", projectId).eq("id", id).maybeSingle();
  if (error) throw dbError(error);
  if (!data) throw new Error("That website version isn't there anymore.");
  return { ...(data as Omit<WebsiteVersionRow, "files">), files: versionFiles(data) };
}

async function readSite(admin: Db, projectId: string): Promise<WebsiteSiteRow | null> {
  const { data, error } = await admin.from("assistant_website_sites").select("*").eq("project_id", projectId).maybeSingle();
  if (error) throw dbError(error);
  return data as WebsiteSiteRow | null;
}

async function ensureSite(admin: Db, project: { id: string; company_id: string }): Promise<WebsiteSiteRow> {
  const existing = await readSite(admin, project.id);
  if (existing) return existing;
  await mustWrite(admin.from("assistant_website_sites").upsert({ project_id: project.id, company_id: project.company_id } as never, { onConflict: "project_id" }));
  const made = await readSite(admin, project.id);
  if (!made) throw new Error("The website's publishing row couldn't be made.");
  return made;
}

async function markFailed(admin: Db, publishId: string, projectId: string, error: unknown) {
  const message = failure(error);
  const now = new Date().toISOString();
  await mustWrite(admin.from("assistant_website_publishes").update({ state: "failed", error: message, finished_at: now } as never).eq("id", publishId).in("state", ["queued", "going"]));
  await mustWrite(admin.from("assistant_website_sites").update({ last_error: message, updated_at: now } as never).eq("project_id", projectId));
}

/** The owner hears when a data-only refresh didn't go out; a publish they pressed already fails on screen. */
async function tellRepublishFailed(admin: Db, companyId: string, projectId: string, message: string) {
  const title = "The website couldn't update itself";
  const body = `Crewtavo tried to publish the same website files with the new prices, reviews or service areas, but it didn't go out: ${message} Open the website project and use Publish to try again.`;
  const link = `/assistant/boards/${projectId}`;
  const { data: people, error: peopleError } = await admin.from("memberships").select("user_id").eq("company_id", companyId).eq("active", true).in("role", [...ADMINS]);
  if (peopleError) throw dbError(peopleError);
  if (!people?.length) return;
  const { data: existing, error: readError } = await admin.from("notifications").select("id").eq("company_id", companyId).eq("kind", "hosting").eq("title", title).eq("body", body).eq("link", link).limit(1);
  if (readError) throw dbError(readError);
  if (existing?.length) return;
  const { error } = await admin.from("notifications").insert(people.map((person) => ({ company_id: companyId, user_id: person.user_id, kind: "hosting", title, body, link })));
  if (error) throw dbError(error);
}

/** A publish someone pressed can finish after the sheet is closed, so its ending is in the bell too. */
async function tellManualPublish(admin: Db, input: { companyId: string; projectId: string; userId: string | null; url?: string; error?: string }) {
  if (!input.userId) return;
  const link = `/assistant/boards/${input.projectId}`;
  const row = input.url
    ? {
        title: "The website is live",
        body: `The website can be seen at ${input.url.replace(/^https:\/\//, "")}. Crewtavo keeps its prices, reviews and service areas current from here.`,
      }
    : {
        title: "The website didn't go out",
        body: `${input.error ?? "Railway didn't say why."} Open the website project and use Publish to try again.`,
      };
  await noteFailedWrite(admin.from("notifications").insert({ company_id: input.companyId, user_id: input.userId, kind: "hosting", title: row.title, body: row.body, link }), "say how a website publish ended", { company_id: input.companyId });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Wait for Railway's build of one upload. `railway up` calls the upload accepted when it is only
 * queued; the deployment query is what says whether the site really went live. Transient read
 * failures get another tick, while refused access and terminal failures end the publish at once.
 */
async function waitForWebsiteDeployment(access: Parameters<typeof deploymentStatus>[0], deploymentId: string, logsUrl: string | null) {
  const until = Date.now() + 10 * 60_000;
  for (;;) {
    let status: string | null = null;
    try {
      status = await deploymentStatus(access, deploymentId);
    } catch (error) {
      if (error instanceof RailwayError && error.denied) throw error;
      // A deployment whose status can't be read once is still building; the next tick answers.
    }
    if (status === "SUCCESS") return;
    if (status === "FAILED" || status === "CRASHED" || status === "REMOVED") {
      throw new Error(`Railway couldn't build the website (${status.toLowerCase()}).${logsUrl ? ` Open its build logs in Railway: ${logsUrl}` : ""}`);
    }
    if (Date.now() > until) throw new Error("Railway is still building the website after ten minutes. Open its build logs in Railway, then publish again if it finishes.");
    await sleep(5_000);
  }
}

/**
 * Carry one queued publish through Railway. Safe to call again for the same row: the first claim is
 * the only one that goes. Anything thrown before the claim is the caller's; afterwards the row is
 * marked failed rather than left going forever.
 */
export async function runWebsitePublish(env: Env, admin: Db, publishId: string): Promise<{ ok: boolean; error?: string }> {
  const first = await readPublish(admin, publishId);
  if (!first) return { ok: false, error: "That publish isn't there anymore." };
  if (!["queued", "going"].includes(first.state)) return { ok: first.state === "live" };
  const now = new Date().toISOString();
  const claim = await admin.from("assistant_website_publishes").update({ state: "going", started_at: first.started_at ?? now } as never).eq("id", publishId).eq("state", "queued").select("id").maybeSingle();
  if (claim.error) throw dbError(claim.error);
  if (!claim.data) return { ok: false, error: "That publish is already running." };

  try {
    const publish = (await readPublish(admin, publishId))!;
    const [version, projectResult] = await Promise.all([
      readVersion(admin, publish.project_id, publish.version_id),
      admin.from("assistant_projects").select("id, company_id, title, kind").eq("id", publish.project_id).eq("company_id", publish.company_id).maybeSingle(),
    ]);
    if (projectResult.error) throw dbError(projectResult.error);
    const project = projectResult.data;
    if (!project || project.kind !== "website") throw new Error("That project isn't a website.");
    const appUrl = env.APP_URL;
    if (!appUrl) throw new Error("Crewtavo doesn't know its own web address yet, so forms on the website couldn't send anywhere.");

    const access = await railwayAccess(env, admin, publish.company_id);
    if (!access) throw new Error("Railway isn't connected. Connect it in Settings → Web address, or download the website as a zip instead.");

    let site = await ensureSite(admin, project);
    if (!site.railway_service_id) {
      const service = await createWebsiteService(env, access, "website");
      await mustWrite(admin.from("assistant_website_sites").update({ railway_service_id: service.id, updated_at: new Date().toISOString() } as never).eq("project_id", project.id));
      site = { ...site, railway_service_id: service.id };
    }
    const serviceId = site.railway_service_id;
    if (!serviceId) throw new Error("The website's Railway service couldn't be made.");
    await checkWebsiteService(env, access, serviceId);

    let railwayDomain = site.railway_domain;
    if (!railwayDomain) {
      let domains = await generatedDomains(env, access, serviceId);
      if (!domains.length) {
        try {
          domains = [await createGeneratedDomain(env, access, serviceId)];
        } catch (error) {
          // Railway often provisions a Website's address itself moments after the service is made.
          domains = await generatedDomains(env, access, serviceId);
          if (!domains.length) throw error;
        }
      }
      railwayDomain = domains[0]!.domain;
      await mustWrite(admin.from("assistant_website_sites").update({ railway_domain: railwayDomain, updated_at: new Date().toISOString() } as never).eq("project_id", project.id));
    }

    if (!railwayDomain) throw new Error("Railway didn't give the website an address.");
    // A retry carries on with the records this publish already read. A new publish — a rollback
    // included — reads today's records here: versions freeze files, never prices or reviews.
    const data = publish.data ?? (await loadWebsiteLiveData(admin, publish.company_id, appUrl));
    const domain = site.custom_domain_status === "done" && site.custom_domain ? site.custom_domain : railwayDomain;
    const dataHash = dataHashFor(data, domain, appUrl);
    const release = await buildWebsiteRelease({ admin, appUrl, version, data, siteUrl: `https://${domain}` });
    await mustWrite(admin.from("assistant_website_publishes").update({ data_hash: dataHash, data: asJson(JSON.parse(websiteLiveDataJson(data)) as never), slot_sources: asJson(release.slot_sources as never) } as never).eq("id", publishId));
    const tarball = await websiteTarGz(release.files);
    const uploaded = await uploadWebsiteRelease(env, access, serviceId, tarball, `Crewtavo website v${version.version}`);
    await mustWrite(admin.from("assistant_website_publishes").update({ railway_deployment_id: uploaded.deploymentId, logs_url: uploaded.logsUrl || null } as never).eq("id", publishId));
    await waitForWebsiteDeployment(access, uploaded.deploymentId, uploaded.logsUrl || null);

    const finished = new Date().toISOString();
    // The partial live index allows only one live publish per project, so the old one leaves first.
    await mustWrite(admin.from("assistant_website_publishes").update({ state: "superseded" } as never).eq("project_id", project.id).eq("state", "live").neq("id", publishId));
    await mustWrite(
      admin
        .from("assistant_website_publishes")
        .update({ state: "live", railway_deployment_id: uploaded.deploymentId, url: `https://${domain}`, logs_url: uploaded.logsUrl || null, error: null, finished_at: finished } as never)
        .eq("id", publishId),
    );
    await mustWrite(
      admin
        .from("assistant_website_sites")
        .update({ live_publish_id: publishId, last_error: null, updated_at: finished } as never)
        .eq("project_id", project.id),
    );
    // A record changed while this upload was building leaves its own later refresh in place. Only a
    // refresh already due when this publish read the records is certainly covered by them.
    await mustWrite(
      admin
        .from("assistant_website_sites")
        .update({ republish_after: null, updated_at: finished } as never)
        .eq("project_id", project.id)
        .lte("republish_after", first.started_at ?? now),
    );
    if (!first.automatic) await tellManualPublish(admin, { companyId: publish.company_id, projectId: project.id, userId: first.queued_by, url: `https://${domain}` });
    return { ok: true };
  } catch (error) {
    await markFailed(admin, publishId, first.project_id, error).catch(() => undefined);
    if (first.automatic) await tellRepublishFailed(admin, first.company_id, first.project_id, failure(error)).catch(() => undefined);
    else await tellManualPublish(admin, { companyId: first.company_id, projectId: first.project_id, userId: first.queued_by, error: failure(error) }).catch(() => undefined);
    return { ok: false, error: failure(error) };
  }
}

/** Queue a publish of an immutable version. The caller has already read/made that version under RLS. */
export async function queueWebsitePublish(
  db: Db,
  input: { projectId: string; companyId: string; versionId: string; userId: string | null; automatic?: boolean; data?: WebsiteLiveData | null },
): Promise<WebsitePublishRow> {
  const { data, error } = await db
    .from("assistant_website_publishes")
    .insert({ project_id: input.projectId, company_id: input.companyId, version_id: input.versionId, automatic: input.automatic === true, queued_by: input.userId, ...(input.data ? { data: asJson(JSON.parse(websiteLiveDataJson(input.data)) as never) } : {}) } as never)
    .select("*")
    .single();
  if (error) throw dbError(error);
  return data as WebsitePublishRow;
}

/** Queue the project's current files as a new immutable version, then publish them. */
export async function snapshotAndQueueWebsitePublish(db: Db, input: { projectId: string; userId: string }): Promise<{ version: WebsiteVersionRow; publish: WebsitePublishRow }> {
  const { data: version, error } = await db.rpc("assistant_website_snapshot", { p_project_id: input.projectId });
  if (error) throw dbError(error);
  const row = { ...(version as Omit<WebsiteVersionRow, "files">), files: versionFiles(version) };
  const publish = await queueWebsitePublish(db, { projectId: input.projectId, companyId: row.company_id, versionId: row.id, userId: input.userId });
  return { version: row, publish };
}

/** How long a publish may stay queued or going before it is taken for one a restart cut off. */
export const STUCK_PUBLISH_MINUTES = 20;
const STUCK_PUBLISH = "This publish stopped partway, most likely because Crewtavo restarted while it was going out.";

/**
 * End the publishes a server restart cut off. Left alone, one stays queued or going for good: the
 * project's one active publish then refuses every later Publish and Go back, refreshes skip the site,
 * and the sheet waits forever. The longest real publish (copying pictures, the upload, ten minutes of
 * Railway's build) is well inside STUCK_PUBLISH_MINUTES, so only an abandoned one is ended. Whoever
 * pressed Publish hears it in the bell; a refresh cut off is simply tried again, since its records
 * are still due.
 */
export async function sweepStuckWebsitePublishes(admin: Db, now = Date.now()): Promise<number> {
  const cutoff = new Date(now - STUCK_PUBLISH_MINUTES * 60_000).toISOString();
  const fields = "id, project_id, company_id, automatic, queued_by, started_at";
  const [going, queued] = await Promise.all([
    admin.from("assistant_website_publishes").select(fields).eq("state", "going").lt("started_at", cutoff).limit(50),
    admin.from("assistant_website_publishes").select(fields).eq("state", "queued").lt("created_at", cutoff).limit(50),
  ]);
  if (going.error) throw dbError(going.error);
  if (queued.error) throw dbError(queued.error);
  let swept = 0;
  for (const row of [...(going.data ?? []), ...(queued.data ?? [])]) {
    const finished = new Date(now).toISOString();
    // Only a row still queued or going is ended: one that finished meanwhile keeps its own ending.
    const { data: ended, error } = await admin
      .from("assistant_website_publishes")
      .update({ state: "failed", error: STUCK_PUBLISH, started_at: row.started_at ?? finished, finished_at: finished } as never)
      .eq("id", row.id)
      .in("state", ["queued", "going"])
      .select("id");
    if (error) throw dbError(error);
    if (!ended?.length) continue;
    swept++;
    await mustWrite(admin.from("assistant_website_sites").update({ last_error: STUCK_PUBLISH, updated_at: finished } as never).eq("project_id", row.project_id));
    if (!row.automatic) await tellManualPublish(admin, { companyId: row.company_id, projectId: row.project_id, userId: row.queued_by, error: STUCK_PUBLISH }).catch(() => undefined);
  }
  return swept;
}

/**
 * Data-only republishes whose time has come. They reuse the live publish's immutable version: a
 * changed price, review or service area never republishes a file Tavo or someone has since edited.
 * File edits always need someone to press Publish again.
 */
export async function runWebsiteRepublishes(env: Env, admin: Db, limit = 3): Promise<{ swept: number; checked: number; published: number; failed: number }> {
  // A publish a restart cut off would hold its site's one active slot forever; it ends first.
  const swept = await sweepStuckWebsitePublishes(admin);
  const due = await admin.from("assistant_website_sites").select("project_id, company_id, live_publish_id, railway_domain, custom_domain, custom_domain_status").not("live_publish_id", "is", null).lte("republish_after", new Date().toISOString()).order("republish_after").limit(limit);
  if (due.error) throw dbError(due.error);
  let published = 0;
  let failed = 0;
  for (const site of due.data ?? []) {
    try {
      if (!env.APP_URL) throw new Error("Crewtavo doesn't know its own web address yet.");
      const checkedAt = new Date().toISOString();
      const live = await readPublish(admin, site.live_publish_id!);
      if (!live || live.state !== "live" || !live.data_hash) {
        await mustWrite(admin.from("assistant_website_sites").update({ republish_after: null, updated_at: new Date().toISOString() } as never).eq("project_id", site.project_id).lte("republish_after", checkedAt));
        continue;
      }
      const running = await admin.from("assistant_website_publishes").select("id", { count: "exact", head: true }).eq("project_id", site.project_id).in("state", ["queued", "going"]);
      if (running.error) throw dbError(running.error);
      if ((running.count ?? 0) > 0) continue;
      const data = await loadWebsiteLiveData(admin, site.company_id, env.APP_URL);
      const domain = site.custom_domain_status === "done" && site.custom_domain ? site.custom_domain : site.railway_domain;
      const hash = dataHashFor(data, domain ?? "", env.APP_URL);
      if (hash === live.data_hash) {
        // Only the refresh that was due when these records were read is done. A trigger that fired
        // meanwhile points two minutes ahead and must survive, or that change would never go out.
        await mustWrite(admin.from("assistant_website_sites").update({ republish_after: null, updated_at: new Date().toISOString() } as never).eq("project_id", site.project_id).lte("republish_after", checkedAt));
        continue;
      }
      const publish = await queueWebsitePublish(admin, { projectId: site.project_id, companyId: site.company_id, versionId: live.version_id, userId: null, automatic: true });
      const result = await runWebsitePublish(env, admin, publish.id);
      if (result.ok) published++;
      else {
        failed++;
        // Railway being down or disconnected must not mean one try every minute forever.
        await mustWrite(admin.from("assistant_website_sites").update({ republish_after: new Date(Date.now() + 6 * 60 * 60_000).toISOString(), updated_at: new Date().toISOString() } as never).eq("project_id", site.project_id));
      }
    } catch (error) {
      failed++;
      await mustWrite(admin.from("assistant_website_sites").update({ republish_after: new Date(Date.now() + 6 * 60 * 60_000).toISOString(), last_error: failure(error), updated_at: new Date().toISOString() } as never).eq("project_id", site.project_id)).catch(() => undefined);
    }
  }
  return { swept, checked: due.data?.length ?? 0, published, failed };
}
