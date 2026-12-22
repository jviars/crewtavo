/**
 * Publishing Tavo websites: the immutable version is rendered with the live records, sent to the
 * Website service Crewtavo made on Railway as one gzipped tar, and data-only refreshes reuse that
 * version rather than files someone has since edited. Railway and the database are faked here; the
 * migration's rules are in supabase/tests.
 */
import { gunzipSync } from "node:zlib";
import { unzipSync, strFromU8 } from "fflate";
import { afterEach, describe, expect, it, vi } from "vitest";
import { app } from "../src/app";
import type { Env } from "../src/env";
import { encryptJson } from "../src/lib/crypto";
import type { Db } from "../src/lib/supabase";
import { checkWebsiteFiles } from "../src/services/assistantWebsiteCheck";
import { loadWebsiteLiveData, type WebsiteLiveData } from "../src/services/assistantWebsiteData";
import {
  buildWebsiteRelease,
  dataHashFor,
  runWebsitePublish,
  runWebsiteRepublishes,
  sweepStuckWebsitePublishes,
  websiteZip,
  type WebsiteVersionRow,
} from "../src/services/assistantWebsites";
import { memoryClient, memoryDb, type MemoryDb, type Row } from "./fixtures/memoryDb";

// The routes read who is signed in through the module's clients; the services are handed their db
// directly, so this only decides what the HTTP walk sees.
const current = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("../src/lib/supabase", async (original) => ({
  ...(await original<typeof import("../src/lib/supabase")>()),
  adminClient: () => current.db,
  userClient: () => current.db,
}));

const COMPANY = "8a000000-0000-4000-8000-000000000001";
const OWNER = "8a000000-0000-4000-8000-000000000002";
const PROJECT = "8a000000-0000-4000-8000-000000000010";
const VERSION = "8a000000-0000-4000-8000-000000000020";
const SERVICE = "8a000000-0000-4000-8000-000000000030";
const RAILWAY_DOMAIN = "riverbend-website.up.railway.app";
const HERO_FILE = "8a000000-0000-4000-8000-000000000040";
const HERO_STORAGE = `${COMPANY}/assistant-projects/${PROJECT}/pictures/hero.jpg`;

const env: Env = {
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
  SUPABASE_SECRET_KEY: "sb_secret_test",
  ENCRYPTION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i * 7))),
  APP_URL: "https://ops.example.com",
  RAILWAY_PROJECT_ID: "proj-1",
  RAILWAY_ENVIRONMENT_ID: "env-1",
  RAILWAY_SERVICE_ID: "svc-crewtavo",
  CREWTAVO_SINGLE_COMPANY: "1",
};

const HOME_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Riverbend Lawn</title>
  <meta name="description" content="Lawn care in Riverbend.">
  <link rel="stylesheet" href="site.css">
</head>
<body>
  <header><strong>Riverbend Lawn</strong></header>
  <main>
    <h1>Lawn care that shows up</h1>
    <img class="hero" src="crewtavo:file/8a000000-0000-4000-8000-000000000040" alt="A freshly mowed lawn">
    <crewtavo-services></crewtavo-services>
    <crewtavo-areas></crewtavo-areas>
    <crewtavo-quote-form></crewtavo-quote-form>
    <crewtavo-book></crewtavo-book>
  </main>
</body>
</html>`;

function snapshotFiles(): WebsiteVersionRow["files"] {
  return {
    "index.html": { id: "file-index", kind: "page", version: 1, publish: true, content: HOME_HTML },
    "site.css": {
      id: "file-css",
      kind: "stylesheet",
      version: 1,
      publish: false,
      content: "body{margin:0;font-family:system-ui;color:#1e2b1f}main{max-width:70rem;margin:auto;padding:2rem}.hero{width:100%}.service-item{border-top:1px solid #d8e0d5;padding:1rem 0}.hero-bg{background-image:url(\"crewtavo:file/8a000000-0000-4000-8000-000000000040\")}",
    },
    "pictures/hero.jpg": { id: HERO_FILE, kind: "picture", version: 1, publish: false, storage_path: HERO_STORAGE, size_bytes: 4 },
  };
}

function versionRow(files = snapshotFiles()): Row {
  return {
    id: VERSION,
    project_id: PROJECT,
    company_id: COMPANY,
    version: 1,
    files,
    source_hash: "0".repeat(64),
    created_by: OWNER,
    created_at: "2026-12-22T10:00:00.000Z",
  };
}

function publishRow(id: string, extra: Row = {}): Row {
  return {
    id,
    project_id: PROJECT,
    company_id: COMPANY,
    version_id: VERSION,
    automatic: false,
    state: "queued",
    data_hash: null,
    data: null,
    slot_sources: {},
    railway_deployment_id: null,
    url: null,
    logs_url: null,
    error: null,
    queued_by: OWNER,
    created_at: "2026-12-22T10:01:00.000Z",
    started_at: null,
    finished_at: null,
    ...extra,
  };
}

async function websiteWorld(): Promise<MemoryDb> {
  const ciphertext = await encryptJson(env, { api_key: "project-token", extra: { method: "token" } });
  const world = memoryDb(
    {
      companies: [
        {
          id: COMPANY,
          name: "Riverbend Lawn",
          slug: "riverbend-lawn",
          phone: "555-0100",
          email: "hello@riverbend.example",
          website: null,
          currency: "USD",
          country: "US",
          address: { line1: "10 Main Street", city: "Riverbend", region: "OH", postal_code: "43001" },
          settings: { website_forms: { enabled: true } },
        },
      ],
      services: [
        {
          id: SERVICE,
          company_id: COMPANY,
          name: "Weekly mowing",
          description: "Mowing, trimming and blowing every week.",
          category: null,
          unit: "visit",
          unit_price: 95,
          active: true,
          book_online: true,
          formula: null,
          sort: 1,
          picture: null,
          picture_width: null,
          picture_height: null,
          updated_at: "2026-12-20T12:00:00.000Z",
        },
      ],
      zones: [{ id: "zone-1", company_id: COMPANY, name: "Riverbend", zips: ["43001", "43002"], updated_at: "2026-12-19T12:00:00.000Z" }],
      website_forms: [{ id: "form-1", company_id: COMPANY, kind: "contact", key: "abc12345", name: "Ask for a quote", bot_check: "script", updated_at: "2026-12-18T12:00:00.000Z" }],
      website_form_turnstile: [],
      promo_codes: [],
      intake_forms: [{ id: "book-1", company_id: COMPANY, slug: "quote", name: "Ask for a quote", active: true, updated_at: "2026-12-18T12:00:00.000Z" }],
      integrations: [{ company_id: COMPANY, provider: "railway", status: "connected" }],
      integration_secrets: [{ company_id: COMPANY, provider: "railway", ciphertext }],
      memberships: [{ company_id: COMPANY, user_id: OWNER, role: "owner", active: true }],
      notifications: [],
      assistant_projects: [{ id: PROJECT, company_id: COMPANY, user_id: OWNER, kind: "website", title: "Riverbend website", personal: false, design_memory: {} }],
      assistant_website_versions: [versionRow()],
      assistant_website_publishes: [],
      assistant_website_sites: [],
    },
    { assistant_website_sites: ["project_id"] },
    {
      assistant_website_publishes: {
        automatic: false,
        state: "queued",
        data_hash: null,
        data: null,
        slot_sources: {},
        railway_deployment_id: null,
        url: null,
        logs_url: null,
        error: null,
        queued_by: null,
        created_at: "2026-12-22T10:01:00.000Z",
        started_at: null,
        finished_at: null,
      },
      assistant_website_sites: {
        railway_service_id: null,
        railway_domain: null,
        custom_domain: null,
        custom_domain_id: null,
        custom_domain_status: null,
        domain_records: [],
        live_publish_id: null,
        republish_after: null,
        last_error: null,
        created_at: "2026-12-22T09:00:00.000Z",
        updated_at: "2026-12-22T09:00:00.000Z",
      },
    },
  );
  world.files[HERO_STORAGE] = new Uint8Array([1, 2, 3, 4]);
  return world;
}

const dbOf = (world: MemoryDb) => memoryClient(world) as unknown as Db;

interface GraphqlCall {
  query: string;
  variables: Record<string, any>;
  headers: Headers;
}
interface WebsiteFake {
  graphql: GraphqlCall[];
  upload: { serviceId: string | null; headers: Headers; bytes: Uint8Array } | null;
}

/** Railway's GraphQL and `railway up` endpoint, shaped like the real answers. */
function serveRailway({ uploadStatus = 200, generated = false as boolean, deployment = "SUCCESS" } = {}): WebsiteFake {
  const fake: WebsiteFake = { graphql: [], upload: null };
  let madeDomain = false;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.host !== "backboard.railway.com") throw new Error(`unexpected request to ${url}`);
    if (url.pathname.endsWith("/up")) {
      fake.upload = {
        serviceId: url.searchParams.get("serviceId"),
        headers: new Headers(init?.headers),
        bytes: new Uint8Array(await new Response(init?.body ?? null).arrayBuffer()),
      };
      if (uploadStatus !== 200) return Response.json({ message: "release too large" }, { status: uploadStatus });
      return Response.json({
        deploymentId: "dep-1",
        url: `https://${RAILWAY_DOMAIN}?&`,
        logsUrl: "https://railway.com/project/proj-1/deployments/dep-1?&",
        deploymentDomain: RAILWAY_DOMAIN,
      });
    }
    const body = JSON.parse(String(init?.body ?? "{}")) as { query?: string; variables?: Record<string, any> };
    const query = body.query ?? "";
    fake.graphql.push({ query, variables: body.variables ?? {}, headers: new Headers(init?.headers) });
    const data = (value: unknown) => Response.json({ data: value });
    if (query.includes("serviceCreate")) return data({ serviceCreate: { id: "svc-website", name: "website" } });
    if (query.includes("serviceDomainCreate")) {
      madeDomain = true;
      return data({ serviceDomainCreate: { id: "dom-generated", domain: RAILWAY_DOMAIN } });
    }
    if (query.includes("serviceDomains")) return data({ domains: { serviceDomains: generated || madeDomain ? [{ id: "dom-generated", domain: RAILWAY_DOMAIN }] : [] } });
    if (query.includes("services(first: 100)")) {
      return data({ project: { services: { edges: [{ node: { id: "svc-crewtavo", kind: "IMAGE" } }, { node: { id: "svc-website", kind: "WEBSITE" } }] } } });
    }
    if (query.includes("deployment(id:")) return data({ deployment: { status: deployment } });
    return Response.json({ errors: [{ message: `unexpected query: ${query.slice(0, 100)}` }] });
  });
  return fake;
}

/** The files in a `railway up` tar, without needing to hit disk. */
function untar(gzipped: Uint8Array): Map<string, Buffer> {
  const tar = gunzipSync(Buffer.from(gzipped));
  const files = new Map<string, Buffer>();
  let at = 0;
  while (at + 512 <= tar.length) {
    const rawName = tar.subarray(at, at + 100).toString().replace(/\0.*$/, "");
    if (!rawName) break;
    const size = parseInt(tar.subarray(at + 124, at + 136).toString().replace(/\0.*$/, "").trim(), 8) || 0;
    at += 512;
    files.set(rawName.replace(/^\.\//, ""), tar.subarray(at, at + size));
    at += Math.ceil(size / 512) * 512;
  }
  return files;
}

const publishById = (world: MemoryDb, id: string) => world.tables.assistant_website_publishes.find((row) => row.id === id)!;
const siteRow = (world: MemoryDb) => world.tables.assistant_website_sites[0]!;

afterEach(() => vi.unstubAllGlobals());

describe("the website routes", () => {
  it("answer only in the Tavo beta, without swallowing the rest of the API", async () => {
    // Sign-in comes first, as on every assistant route: nobody signed in is told so either way.
    const path = `/api/assistant/websites/${PROJECT}`;
    expect((await app.request(path, { method: "GET" }, env)).status).toBe(401);
    expect((await app.request(path, { method: "GET" }, { ...env, CREWTAVO_TAVO_BETA: "1" })).status).toBe(401);
    // Signed in with the Marketing permission, the beta decides whether the workspace exists at all.
    const world = await websiteWorld();
    current.db = memoryClient(world, { sub: OWNER, role: "authenticated" });
    const headers = { Authorization: "Bearer token", "X-Company-Id": COMPANY };
    expect((await app.request(path, { method: "GET", headers }, env)).status).toBe(404);
    expect((await app.request(path, { method: "GET", headers }, { ...env, CREWTAVO_TAVO_BETA: "1" })).status).toBe(200);
  });
});

describe("publishing a website to Railway", () => {
  it("makes a Website service, uploads the rendered release as one gzipped tar, and marks it live", async () => {
    const world = await websiteWorld();
    const db = dbOf(world);
    world.tables.assistant_website_publishes.push(publishRow("pub-1"));
    const railway = serveRailway();

    expect(await runWebsitePublish(env, db, "pub-1")).toEqual({ ok: true });

    const serviceCreate = railway.graphql.find((call) => call.query.includes("serviceCreate"))!;
    expect(serviceCreate.variables).toEqual({ name: "website", projectId: "proj-1", environmentId: "env-1" });
    expect(serviceCreate.headers.get("project-access-token")).toBe("project-token");
    expect(serviceCreate.headers.get("authorization")).toBeNull();
    expect(railway.graphql.some((call) => call.query.includes("serviceDomainCreate"))).toBe(true);
    expect(railway.upload?.serviceId).toBe("svc-website");
    expect(railway.upload?.headers.get("content-type")).toBe("application/gzip");
    expect(railway.upload?.headers.get("project-access-token")).toBe("project-token");
    expect(railway.graphql.filter((call) => call.query.includes("deployment(id:")).length).toBeGreaterThan(0);

    const files = untar(railway.upload!.bytes);
    const assetName = [...files.keys()].find((name) => name.startsWith("assets/project/hero-") && name.endsWith(".jpg"));
    expect(assetName).toBeTruthy();
    expect([...files.keys()].sort()).toEqual(["_headers", "_redirects", assetName!, "index.html", "robots.txt", "sitemap.xml"].sort());
    expect(files.has("package.json")).toBe(false);
    expect([...files.get(assetName!)!]).toEqual([1, 2, 3, 4]);
    const html = files.get("index.html")!.toString();
    expect(html).toContain("Weekly mowing");
    expect(html).toContain(">$95</p>");
    expect(html).toContain("Riverbend");
    expect(html).toContain('action="https://ops.example.com/f/abc12345"');
    expect(html).toContain('src="https://ops.example.com/book/riverbend-lawn/quote?embed=1"');
    expect(html).toContain('class="crewtavo-check-field" style="display:none" tabindex="-1" autocomplete="off" aria-hidden="true"');
    expect(html).toContain('src="/assets/project/hero-');
    expect(html).toContain("font-family:system-ui");
    expect(html).toContain('url("/assets/project/hero-');
    expect(html).not.toContain("crewtavo-services");
    expect(html).not.toContain("crewtavo:file/");
    expect(files.get("sitemap.xml")!.toString()).toContain(`https://${RAILWAY_DOMAIN}/`);
    expect(files.get("robots.txt")!.toString()).toContain(`Sitemap: https://${RAILWAY_DOMAIN}/sitemap.xml`);
    expect(files.get("_headers")!.toString()).toContain("form-action https://ops.example.com");
    expect(files.get("_headers")!.toString()).toContain("'sha256-");
    expect(files.get("_redirects")!.toString()).toContain("/index.html / 301");

    const publish = publishById(world, "pub-1");
    expect(publish.state).toBe("live");
    expect(publish.url).toBe(`https://${RAILWAY_DOMAIN}`);
    expect(publish.railway_deployment_id).toBe("dep-1");
    expect(publish.logs_url).toBe("https://railway.com/project/proj-1/deployments/dep-1?");
    expect(publish.data_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(publish.data.services[0].name).toBe("Weekly mowing");
    expect(publish.slot_sources.services).toMatch(/^[0-9a-f]{64}$/);
    expect(siteRow(world)).toMatchObject({ railway_service_id: "svc-website", railway_domain: RAILWAY_DOMAIN, live_publish_id: "pub-1", republish_after: null, last_error: null });
    expect(world.tables.notifications.some((row) => row.user_id === OWNER && row.title === "The website is live")).toBe(true);
  });

  it("keeps a refresh scheduled when a record changed while the upload was going out", async () => {
    const world = await websiteWorld();
    const db = dbOf(world);
    const later = new Date(Date.now() + 2 * 60_000).toISOString();
    world.tables.assistant_website_sites.push({
      project_id: PROJECT,
      company_id: COMPANY,
      railway_service_id: null,
      railway_domain: null,
      custom_domain: null,
      custom_domain_id: null,
      custom_domain_status: null,
      domain_records: [],
      live_publish_id: null,
      republish_after: later,
      last_error: null,
      created_at: "2026-12-22T09:00:00.000Z",
      updated_at: "2026-12-22T09:00:00.000Z",
    });
    world.tables.assistant_website_publishes.push(publishRow("pub-race"));
    serveRailway();

    expect(await runWebsitePublish(env, db, "pub-race")).toEqual({ ok: true });
    expect(siteRow(world).republish_after).toBe(later);
  });

  it("refuses to upload anything to Crewtavo's own Railway service", async () => {
    const world = await websiteWorld();
    const db = dbOf(world);
    world.tables.assistant_website_sites.push({
      project_id: PROJECT,
      company_id: COMPANY,
      railway_service_id: "svc-crewtavo",
      railway_domain: RAILWAY_DOMAIN,
      custom_domain: null,
      custom_domain_id: null,
      custom_domain_status: null,
      domain_records: [],
      live_publish_id: null,
      republish_after: null,
      last_error: null,
      created_at: "2026-12-22T09:00:00.000Z",
      updated_at: "2026-12-22T09:00:00.000Z",
    });
    world.tables.assistant_website_publishes.push(publishRow("pub-safe"));
    const railway = serveRailway();

    const result = await runWebsitePublish(env, db, "pub-safe");
    expect(result.ok).toBe(false);
    expect(result.error).toContain("Crewtavo's own Railway service");
    expect(railway.upload).toBeNull();
    expect(railway.graphql).toEqual([]);
    expect(publishById(world, "pub-safe").state).toBe("failed");
  });
});

describe("data-only website refreshes", () => {
  async function liveWorld(price = 95) {
    const world = await websiteWorld();
    world.tables.services[0]!.unit_price = price;
    const db = dbOf(world);
    const data = await loadWebsiteLiveData(db, COMPANY, env.APP_URL!);
    const hash = dataHashFor(data, RAILWAY_DOMAIN, env.APP_URL!);
    world.tables.assistant_website_publishes.push(
      publishRow("pub-live", {
        automatic: true,
        state: "live",
        data_hash: hash,
        data,
        railway_deployment_id: "dep-old",
        url: `https://${RAILWAY_DOMAIN}`,
        logs_url: "https://railway.com/logs",
        queued_by: null,
        started_at: "2026-12-22T10:01:00.000Z",
        finished_at: "2026-12-22T10:02:00.000Z",
      }),
    );
    world.tables.assistant_website_sites.push({
      project_id: PROJECT,
      company_id: COMPANY,
      railway_service_id: "svc-website",
      railway_domain: RAILWAY_DOMAIN,
      custom_domain: null,
      custom_domain_id: null,
      custom_domain_status: null,
      domain_records: [],
      live_publish_id: "pub-live",
      republish_after: "2020-01-01T00:00:00.000Z",
      last_error: null,
      created_at: "2026-12-22T09:00:00.000Z",
      updated_at: "2026-12-22T09:00:00.000Z",
    });
    return { world, db, data, hash };
  }

  it("does nothing when the live records hash to what is already published", async () => {
    const { world, db } = await liveWorld();
    expect(await runWebsiteRepublishes(env, db)).toEqual({ swept: 0, checked: 1, published: 0, failed: 0 });
    expect(world.tables.assistant_website_publishes).toHaveLength(1);
    expect(siteRow(world).republish_after).toBeNull();
  });

  it("doesn't rebuild the site for a stranger's form post or a cost edit, which the pages don't show", async () => {
    const { world, db } = await liveWorld();
    // What the form post endpoint and the price list write: the form's counters, and every row's clock.
    Object.assign(world.tables.website_forms[0]!, { bots_blocked: 3, last_blocked_at: "2026-12-22T11:00:00.000Z", bot_check_missed: 1, updated_at: "2026-12-22T11:00:00.000Z" });
    Object.assign(world.tables.services[0]!, { unit_cost: 40, barcode: "MOW-1", updated_at: "2026-12-22T11:05:00.000Z" });
    Object.assign(world.tables.zones[0]!, { color: "#2f66d0", updated_at: "2026-12-22T11:06:00.000Z" });
    Object.assign(world.tables.intake_forms[0]!, { lead_time_days: 3, updated_at: "2026-12-22T11:07:00.000Z" });
    const railway = serveRailway({ generated: true });

    expect(await runWebsiteRepublishes(env, db)).toEqual({ swept: 0, checked: 1, published: 0, failed: 0 });
    expect(railway.upload).toBeNull();
    expect(world.tables.assistant_website_publishes).toHaveLength(1);
    expect(siteRow(world).republish_after).toBeNull();
  });

  it("republishes the same immutable version with the new price, superseding the old publish", async () => {
    const { world, db } = await liveWorld();
    world.tables.services[0]!.unit_price = 110;
    world.tables.services[0]!.updated_at = "2026-12-22T11:00:00.000Z";
    const railway = serveRailway({ generated: true });

    expect(await runWebsiteRepublishes(env, db)).toEqual({ swept: 0, checked: 1, published: 1, failed: 0 });

    expect(world.tables.assistant_website_publishes).toHaveLength(2);
    const next = world.tables.assistant_website_publishes.find((row) => row.id !== "pub-live")!;
    expect(next).toMatchObject({ automatic: true, state: "live", version_id: VERSION, queued_by: null });
    expect(publishById(world, "pub-live").state).toBe("superseded");
    expect(next.data.services[0].unit_price).toBe(110);
    const html = untar(railway.upload!.bytes).get("index.html")!.toString();
    expect(html).toContain(">$110</p>");
    expect(html).not.toContain(">$95</p>");
    expect(siteRow(world)).toMatchObject({ live_publish_id: next.id, republish_after: null, last_error: null });
  });

  it("tries a refresh a restart cut off again in the same minute, without bothering the owner", async () => {
    const { world, db } = await liveWorld();
    world.tables.services[0]!.unit_price = 110;
    world.tables.assistant_website_publishes.push(
      publishRow("pub-cut-off", { automatic: true, queued_by: null, state: "going", created_at: new Date(Date.now() - 40 * 60_000).toISOString(), started_at: new Date(Date.now() - 40 * 60_000).toISOString() }),
    );
    serveRailway({ generated: true });

    expect(await runWebsiteRepublishes(env, db)).toEqual({ swept: 1, checked: 1, published: 1, failed: 0 });
    expect(publishById(world, "pub-cut-off").state).toBe("failed");
    expect(siteRow(world).live_publish_id).not.toBe("pub-live");
    expect(world.tables.notifications).toEqual([]);
  });

  it("backs a failed refresh off for six hours and tells the owner what to do", async () => {
    const { world, db } = await liveWorld();
    world.tables.services[0]!.unit_price = 110;
    serveRailway({ generated: true, uploadStatus: 400 });

    expect(await runWebsiteRepublishes(env, db)).toEqual({ swept: 0, checked: 1, published: 0, failed: 1 });

    const next = world.tables.assistant_website_publishes.find((row) => row.id !== "pub-live")!;
    expect(next.state).toBe("failed");
    expect(next.error).toContain("Railway didn't take the website");
    expect(siteRow(world).live_publish_id).toBe("pub-live");
    expect(Date.parse(siteRow(world).republish_after) - Date.now()).toBeGreaterThan(5.9 * 60 * 60_000);
    const note = world.tables.notifications.find((row) => row.title === "The website couldn't update itself");
    expect(note).toMatchObject({ company_id: COMPANY, user_id: OWNER, kind: "hosting", link: `/assistant/boards/${PROJECT}` });
    expect(note?.body).toContain("new prices");
    expect(note?.body).toContain("use Publish to try again");
  });
});

describe("a publish a restart cut off", () => {
  const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const active = (world: MemoryDb) => world.tables.assistant_website_publishes.filter((row) => row.state === "queued" || row.state === "going");

  it("is ended after twenty minutes, so the website can be published again, and whoever pressed Publish hears why", async () => {
    const world = await websiteWorld();
    const db = dbOf(world);
    world.tables.assistant_website_publishes.push(publishRow("pub-stuck", { state: "going", created_at: minutesAgo(31), started_at: minutesAgo(30) }));
    world.tables.assistant_website_sites.push({ project_id: PROJECT, company_id: COMPANY, railway_service_id: "svc-website", railway_domain: RAILWAY_DOMAIN, live_publish_id: null, republish_after: null, last_error: null });

    expect(await runWebsiteRepublishes(env, db)).toMatchObject({ swept: 1, checked: 0 });

    const ended = publishById(world, "pub-stuck");
    expect(ended).toMatchObject({ state: "failed", error: "This publish stopped partway, most likely because Crewtavo restarted while it was going out." });
    expect(ended.finished_at).toBeTruthy();
    expect(active(world)).toEqual([]);
    expect(siteRow(world).last_error).toContain("stopped partway");
    const note = world.tables.notifications.find((row) => row.title === "The website didn't go out");
    expect(note).toMatchObject({ user_id: OWNER, kind: "hosting", link: `/assistant/boards/${PROJECT}` });
    expect(note?.body).toBe("This publish stopped partway, most likely because Crewtavo restarted while it was going out. Open the website project and use Publish to try again.");
  });

  it("ends one that never started too, giving it the start time a finished publish needs", async () => {
    const world = await websiteWorld();
    world.tables.assistant_website_publishes.push(publishRow("pub-never", { state: "queued", created_at: minutesAgo(25), started_at: null }));
    expect(await sweepStuckWebsitePublishes(dbOf(world))).toBe(1);
    expect(publishById(world, "pub-never")).toMatchObject({ state: "failed" });
    expect(publishById(world, "pub-never").started_at).toBeTruthy();
  });

  it("leaves a publish that is still building alone", async () => {
    const world = await websiteWorld();
    world.tables.assistant_website_publishes.push(publishRow("pub-building", { state: "going", created_at: minutesAgo(9), started_at: minutesAgo(8) }));
    world.tables.assistant_website_publishes.push(publishRow("pub-just-asked", { project_id: "other-project", state: "queued", created_at: minutesAgo(1) }));
    expect(await sweepStuckWebsitePublishes(dbOf(world))).toBe(0);
    expect(publishById(world, "pub-building").state).toBe("going");
    expect(publishById(world, "pub-just-asked").state).toBe("queued");
    expect(world.tables.notifications).toEqual([]);
  });
});

describe("only the business's own files go into a website", () => {
  const OTHER_COMPANY = "8a000000-0000-4000-8000-0000000000c2";
  const STOLEN_FILE = "8a000000-0000-4000-8000-000000000041";
  const INVOICE_FILE = "8a000000-0000-4000-8000-000000000042";
  const STOLEN = `${OTHER_COMPANY}/assistant-projects/8a000000-0000-4000-8000-0000000000d0/secret.jpg`;
  const INVOICE = `${COMPANY}/invoices/inv-1001.jpg`;
  const CLIMB = `${COMPANY}/assistant-projects/${PROJECT}/../../invoices/inv-1001.jpg`;
  const SERVICE_PHOTO = `${COMPANY}/services/8a000000-0000-4000-8000-000000000050.jpg`;
  const pageWith = (...ids: string[]) =>
    HOME_HTML.replace("<crewtavo-services></crewtavo-services>", `<crewtavo-services></crewtavo-services>${ids.map((id) => `<img class="extra" src="crewtavo:file/${id}" alt="">`).join("")}`);

  function strayFiles(): WebsiteVersionRow["files"] {
    return {
      ...snapshotFiles(),
      "index.html": { id: "file-index", kind: "page", version: 1, publish: true, content: pageWith(STOLEN_FILE, INVOICE_FILE, "8a000000-0000-4000-8000-000000000043") },
      "pictures/secret.jpg": { id: STOLEN_FILE, kind: "picture", version: 1, publish: false, storage_path: STOLEN, size_bytes: 3 },
      "pictures/invoice.jpg": { id: INVOICE_FILE, kind: "picture", version: 1, publish: false, storage_path: INVOICE, size_bytes: 3 },
      "pictures/climb.jpg": { id: "8a000000-0000-4000-8000-000000000043", kind: "picture", version: 1, publish: false, storage_path: CLIMB, size_bytes: 3 },
    };
  }

  async function strayWorld() {
    const world = await websiteWorld();
    for (const path of [STOLEN, INVOICE, CLIMB]) world.files[path] = new Uint8Array([9, 9, 9]);
    world.files[SERVICE_PHOTO] = new Uint8Array([5, 6, 7]);
    Object.assign(world.tables.services[0]!, { picture: SERVICE_PHOTO, picture_width: 800, picture_height: 600 });
    return world;
  }

  it("publishes without a picture whose file row points outside the project's own folder, and never reads it", async () => {
    const world = await strayWorld();
    const db = dbOf(world);
    const data = await loadWebsiteLiveData(db, COMPANY, env.APP_URL!);
    const read: string[] = [];
    const storage = db.storage.from("files");
    const spy = { ...db, storage: { from: () => ({ ...storage, download: (path: string) => (read.push(path), storage.download(path)) }) } } as unknown as Db;
    const release = await buildWebsiteRelease({ admin: spy, appUrl: env.APP_URL!, version: { ...versionRow(), files: strayFiles() } as WebsiteVersionRow, data, siteUrl: `https://${RAILWAY_DOMAIN}` });

    expect(read).not.toContain(STOLEN);
    expect(read).not.toContain(INVOICE);
    expect(read).not.toContain(CLIMB);
    expect(release.files.some((file) => [...file.bytes].join() === "9,9,9")).toBe(false);
    const html = strFromU8(release.files.find((file) => file.path === "index.html")!.bytes);
    expect(html).toContain('<img class="extra" src="" alt="">');
    // The project's own hero and the service's own photo still go out.
    expect(release.files.some((file) => file.path.startsWith("assets/project/hero-"))).toBe(true);
    const servicePhoto = release.files.find((file) => file.path.startsWith("assets/service/"));
    expect(servicePhoto && [...servicePhoto.bytes]).toEqual([5, 6, 7]);
    expect(html).toContain(`src="/${servicePhoto!.path}"`);
  });

  it("signs only the project's own pictures and the company's record photos for the preview", async () => {
    const world = await strayWorld();
    world.tables.assistant_project_files = Object.entries(strayFiles()).map(([path, file]) => ({
      id: file.id,
      project_id: PROJECT,
      company_id: COMPANY,
      path,
      kind: file.kind === "picture" ? "picture" : "text",
      content: file.content ?? null,
      storage_path: file.storage_path ?? null,
      version: file.version,
      size_bytes: file.size_bytes ?? 0,
      deleted: false,
    }));
    world.tables.assistant_board_frames = [];
    current.db = memoryClient(world, { sub: OWNER, role: "authenticated" });
    const res = await app.request(`/api/assistant/websites/${PROJECT}/preview`, { headers: { Authorization: "Bearer token", "X-Company-Id": COMPANY } }, { ...env, CREWTAVO_TAVO_BETA: "1" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { html: string };

    expect(world.signed).toContain(HERO_STORAGE);
    expect(world.signed).toContain(SERVICE_PHOTO);
    expect(world.signed).not.toContain(STOLEN);
    expect(world.signed).not.toContain(INVOICE);
    expect(world.signed).not.toContain(CLIMB);
    expect(body.html).not.toContain("secret.jpg");
    expect(body.html).not.toContain("invoices");
    expect(body.html).toContain(`https://storage.example/${HERO_STORAGE}`);
  });
});

describe("what the website makes public", () => {
  it("shows only the prices the booking forms offer, never a trip charge, a part or a formula line", async () => {
    const world = await websiteWorld();
    const extra = (id: string, name: string, more: Record<string, unknown>) => ({ id, company_id: COMPANY, name, description: null, unit: "each", unit_price: 40, active: true, book_online: false, formula: null, sort: 5, picture: null, ...more });
    world.tables.services.push(
      extra("svc-trip", "Trip charge", { add_to_every_job: true }),
      extra("svc-part", "Sprinkler head", { kind: "part", unit_cost: 12, barcode: "SPR-1" }),
      extra("svc-formula", "Mulch by the yard", { book_online: true, formula: { per: "area" } }),
      extra("svc-old", "Snow plowing", { book_online: true, active: false }),
      extra("svc-aeration", "Core aeration", { book_online: true, unit_price: 120, sort: 2 }),
    );

    const data = await loadWebsiteLiveData(dbOf(world), COMPANY, env.APP_URL!);

    expect(data.services.map((service) => service.name)).toEqual(["Weekly mowing", "Core aeration"]);
  });

  it("tells search engines the business's name, phone and areas, but not its street address or email", async () => {
    const world = await websiteWorld();
    const db = dbOf(world);
    const data = await loadWebsiteLiveData(db, COMPANY, env.APP_URL!);
    const release = await buildWebsiteRelease({ admin: db, appUrl: env.APP_URL!, version: { ...versionRow(), files: snapshotFiles() } as WebsiteVersionRow, data, siteUrl: `https://${RAILWAY_DOMAIN}` });
    const html = strFromU8(release.files.find((file) => file.path === "index.html")!.bytes);
    const json = JSON.parse(html.match(/<script type="application\/ld\+json">(.*?)<\/script>/s)![1]!);

    expect(json).toMatchObject({ "@type": "LocalBusiness", name: "Riverbend Lawn", telephone: "555-0100", areaServed: ["Riverbend"] });
    expect(json.address).toBeUndefined();
    expect(json.email).toBeUndefined();
    expect(html).not.toContain("10 Main Street");
    expect(html).not.toContain("hello@riverbend.example");
  });
});

describe("connecting Railway from the Publish sheet", () => {
  const MARKETER = "8a000000-0000-4000-8000-000000000077";
  async function stateFor(userId: string) {
    const world = await websiteWorld();
    world.tables.integrations = [];
    world.tables.integration_secrets = [];
    world.tables.memberships.push({ company_id: COMPANY, user_id: MARKETER, role: "office", active: true });
    world.tables.assistant_project_files = [];
    world.tables.assistant_board_frames = [];
    current.db = memoryClient(world, { sub: userId, role: "authenticated" });
    const res = await app.request(`/api/assistant/websites/${PROJECT}`, { headers: { Authorization: "Bearer token", "X-Company-Id": COMPANY } }, { ...env, CREWTAVO_TAVO_BETA: "1" });
    expect(res.status).toBe(200);
    return ((await res.json()) as { railway: { connected: boolean; on_railway: boolean; can_connect: boolean } }).railway;
  }

  it("offers the connection to an owner or admin, who can make it", async () => {
    expect(await stateFor(OWNER)).toMatchObject({ connected: false, on_railway: true, can_connect: true });
  });

  it("tells someone with Marketing to ask, since connecting Railway is only for an owner or admin with Settings", async () => {
    expect(await stateFor(MARKETER)).toMatchObject({ connected: false, on_railway: true, can_connect: false });
  });
});

describe("links between the website's pages", () => {
  const page = (title: string, body: string) =>
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><link rel="stylesheet" href="site.css"></head><body><header><nav><a href="index.html">Home</a></nav></header><main>${body}</main><footer>Riverbend Lawn</footer></body></html>`;
  const ABOUT = page(
    "About Riverbend Lawn",
    `<a href="contact.html">Contact</a> <a href="index.html#reviews">Reviews</a> <a href="/">Top</a> <a href="services/lawn.html?from=about">Lawns</a> <a href="/contact/">Clean</a> <a href="mailto:hi@riverbend.example">Mail</a> <a href="#team">Team</a> <a href="pictures/hero.jpg">Photo</a>`,
  );
  const LAWN = page("Lawn care", `<a href="../about.html">About</a> <a href="../contact.html">Contact</a> <a href="index.html">Services</a>`);
  const files = (): WebsiteVersionRow["files"] => ({
    ...snapshotFiles(),
    "about.html": { id: "file-about", kind: "page", version: 1, publish: true, content: ABOUT },
    "contact.html": { id: "file-contact", kind: "page", version: 1, publish: true, content: page("Contact Riverbend Lawn", "<p>Call us.</p>") },
    "services/lawn.html": { id: "file-lawn", kind: "page", version: 1, publish: true, content: LAWN },
    "services/index.html": { id: "file-services", kind: "page", version: 1, publish: true, content: page("Our services", "<p>Everything we do.</p>") },
  });
  const hrefs = (html: string) => [...html.matchAll(/<a\b[^>]*\bhref="([^"]*)"/g)].map((match) => match[1]);

  it("point at each page's clean address from the top of the site once published, so they work from /about/ too", async () => {
    const world = await websiteWorld();
    const db = dbOf(world);
    const data = await loadWebsiteLiveData(db, COMPANY, env.APP_URL!);
    const release = await buildWebsiteRelease({ admin: db, appUrl: env.APP_URL!, version: { ...versionRow(), files: files() } as WebsiteVersionRow, data, siteUrl: `https://${RAILWAY_DOMAIN}` });
    const html = (path: string) => strFromU8(release.files.find((file) => file.path === path)!.bytes);

    expect(hrefs(html("about.html"))).toEqual(["/", "/contact/", "/#reviews", "/", "/services/lawn/?from=about", "/contact/", "mailto:hi@riverbend.example", "#team", "pictures/hero.jpg"]);
    // A page in a folder reads its links from that folder, as the project does: its header's
    // index.html is the folder's own index page.
    expect(hrefs(html("services/lawn.html"))).toEqual(["/services/", "/about/", "/contact/", "/services/"]);
    expect(html("about.html")).toContain(`<link rel="canonical" href="https://${RAILWAY_DOMAIN}/about/">`);
    expect(html("services/index.html")).toContain(`<link rel="canonical" href="https://${RAILWAY_DOMAIN}/services/">`);
    const redirects = strFromU8(release.files.find((file) => file.path === "_redirects")!.bytes);
    expect(redirects).toContain("/about.html /about/ 301");
    expect(redirects).toContain("/services/index.html /services/ 301");
    expect(strFromU8(release.files.find((file) => file.path === "sitemap.xml")!.bytes)).toContain(`<loc>https://${RAILWAY_DOMAIN}/services/</loc>`);
  });

  it("stay as written in the preview, which shows the project's own files", async () => {
    const world = await websiteWorld();
    world.tables.assistant_project_files = Object.entries(files()).map(([path, file]) => ({
      id: file.id,
      project_id: PROJECT,
      company_id: COMPANY,
      path,
      kind: file.kind === "picture" ? "picture" : "text",
      content: file.content ?? null,
      storage_path: file.storage_path ?? null,
      version: file.version,
      size_bytes: file.size_bytes ?? 0,
      deleted: false,
    }));
    world.tables.assistant_board_frames = [];
    current.db = memoryClient(world, { sub: OWNER, role: "authenticated" });
    const res = await app.request(`/api/assistant/websites/${PROJECT}/preview?page=about.html`, { headers: { Authorization: "Bearer token", "X-Company-Id": COMPANY } }, { ...env, CREWTAVO_TAVO_BETA: "1" });
    expect(res.status).toBe(200);
    expect(hrefs(((await res.json()) as { html: string }).html)).toContain("contact.html");
  });

  it("open on any file host from the zip, each page in its own folder", async () => {
    const world = await websiteWorld();
    const db = dbOf(world);
    const data = await loadWebsiteLiveData(db, COMPANY, env.APP_URL!);
    const release = await buildWebsiteRelease({ admin: db, appUrl: env.APP_URL!, version: { ...versionRow(), files: files() } as WebsiteVersionRow, data, siteUrl: null });
    const names = Object.keys(unzipSync(websiteZip(release.files)));
    expect(names).toEqual(expect.arrayContaining(["index.html", "about/index.html", "contact/index.html", "services/lawn/index.html", "services/index.html"]));
    expect(names).not.toContain("about.html");
  });

  it("are read the same way by the finish check: from the page's folder, clean addresses included", () => {
    const memory = { version: 1, colors: [], typography: {}, shape: {}, tone: { keywords: [], avoid: [] }, assets: { photos: [], fonts: [] }, pages: [], decisions: [] } as never;
    const all = files();
    const projectFiles = Object.entries(all).map(([path, file]) => ({ path, kind: file.kind, content: file.content ?? null }));
    const frames = Object.keys(all)
      .filter((path) => path.endsWith(".html"))
      .map((path, index) => ({ id: `frame-${index}`, path, kind: "website", x: index * 1400, y: 0, width: 1280, height: 900, picked: false }));
    const linkProblems = (list: typeof projectFiles) => checkWebsiteFiles({ memory, files: list, frames }).problems.filter((problem) => problem.includes("links to"));

    expect(linkProblems(projectFiles)).toEqual(["about.html links to pictures/hero.jpg, which isn't a page in the project."]);
    const broken = projectFiles.map((file) => (file.path === "services/lawn.html" ? { ...file, content: LAWN.replace("../contact.html", "contact.html") } : file));
    expect(linkProblems(broken)).toContain("services/lawn.html links to contact.html, which isn't a page in the project.");
  });

  it("reports a form written by hand, which would send nothing, and not a menu that opens with a checkbox", () => {
    const memory = { version: 1, colors: [], typography: {}, shape: {}, tone: { keywords: [], avoid: [] }, assets: { photos: [], fonts: [] }, pages: [], decisions: [] } as never;
    const forms = (body: string) => {
      const files = [{ path: "index.html", kind: "html", content: `<!doctype html><html><body>${body}</body></html>` }] as never;
      return checkWebsiteFiles({ memory, files, frames: [{ id: "f1", path: "index.html", kind: "website", x: 0, y: 0, width: 1440, height: 900, picked: false }] as never }).problems.filter((problem) => problem.includes("handwritten form"));
    };
    expect(forms('<form><input type="email" id="e"><textarea id="m"></textarea></form>')).toHaveLength(1);
    expect(forms('<input type="checkbox" id="menu"><label for="menu">Menu</label>')).toEqual([]);
  });
});

describe("the design's typefaces", () => {
  it("are published with the site, only the ones it names, and shown in the preview", async () => {
    const world = await websiteWorld();
    const db = dbOf(world);
    const data = await loadWebsiteLiveData(db, COMPANY, env.APP_URL!);
    const sheet = snapshotFiles()["site.css"]!;
    const files = { ...snapshotFiles(), "site.css": { ...sheet, content: `${sheet.content} h1 { font-family: "Bebas Neue", Impact, sans-serif }` } };
    const release = await buildWebsiteRelease({ admin: db, appUrl: env.APP_URL!, version: { ...versionRow(), files } as unknown as WebsiteVersionRow, data, siteUrl: `https://${RAILWAY_DOMAIN}` });
    const fonts = release.files.filter((file) => file.path.endsWith(".woff2"));
    expect(fonts.map((file) => [file.path, file.contentType])).toEqual([["assets/typefaces/bebas-neue.woff2", "font/woff2"]]);
    expect(strFromU8(fonts[0]!.bytes.slice(0, 4))).toBe("wOF2");
    const home = strFromU8(release.files.find((file) => file.path === "index.html")!.bytes);
    expect(home).toContain("url(/assets/typefaces/bebas-neue.woff2)");
    expect(home).not.toContain("/design-fonts/");

    const plain = await buildWebsiteRelease({ admin: db, appUrl: env.APP_URL!, version: { ...versionRow(), files: snapshotFiles() } as WebsiteVersionRow, data, siteUrl: `https://${RAILWAY_DOMAIN}` });
    expect(plain.files.some((file) => file.path.endsWith(".woff2"))).toBe(false);
  });
});

describe("the zip fallback", () => {
  it("downloads the same rendered static files where Railway isn't connected, without a package file", async () => {
    const world = await websiteWorld();
    const db = dbOf(world);
    const data = (await loadWebsiteLiveData(db, COMPANY, env.APP_URL!)) as WebsiteLiveData;
    const version = { ...versionRow(), files: snapshotFiles() } as WebsiteVersionRow;
    const release = await buildWebsiteRelease({ admin: db, appUrl: env.APP_URL!, version, data, siteUrl: null });
    const zip = unzipSync(websiteZip(release.files));
    const names = Object.keys(zip).sort();

    const assetName = names.find((name) => name.startsWith("assets/project/hero-") && name.endsWith(".jpg"));
    expect(assetName).toBeTruthy();
    expect(names).toEqual(["_headers", "_redirects", assetName!, "index.html"].sort());
    expect(names).not.toContain("package.json");
    expect(names).not.toContain("sitemap.xml");
    const html = strFromU8(zip["index.html"]!);
    expect(html).toContain("Weekly mowing");
    expect(html).toContain(">$95</p>");
    expect(html).toContain('action="https://ops.example.com/f/abc12345"');
    expect(html).toContain('src="/assets/project/hero-');
    expect(html).toContain("font-family:system-ui");
    expect(html).not.toContain("crewtavo-services");
    expect(strFromU8(zip["_headers"]!)).toContain("Content-Security-Policy");
    expect(strFromU8(zip["_redirects"]!)).toContain("/index.html / 301");
  });
});
