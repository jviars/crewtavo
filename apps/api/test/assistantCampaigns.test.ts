/**
 * The campaign's pieces and sends: pieces are checked against what a send needs (the picture drawn
 * from its exact HTML, the email's unsubscribe line and address), the sends refuse a picture that
 * isn't current, and the email's campaign is written with the piece's designed body. The database
 * is the memory stand-in and Lob, Meta and Resend are faked; the migration's rules are in
 * supabase/tests.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Row } from "./fixtures/memoryDb";
import { memoryClient, memoryDb, type MemoryDb } from "./fixtures/memoryDb";
import type { Db } from "../src/lib/supabase";

// The services read who writes through the module's clients; here both are the memory world.
const current = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("../src/lib/supabase", async (original) => ({
  ...(await original<typeof import("../src/lib/supabase")>()),
  adminClient: () => current.db,
  userClient: () => current.db,
}));
// Lob and Meta sign-ins are the sandbox keys the tests say they are; the front's picture bytes
// stand in for the stored file and its JPEG copy, as the postcards tests fake them.
const keys = vi.hoisted(() => ({ lob: "test_0123456789abcdef0123" }));
vi.mock("../src/integrations/tokens", async (original) => ({
  ...(await original<typeof import("../src/integrations/tokens")>()),
  loadSecret: async (_env: unknown, _admin: unknown, _company: unknown, provider: string) =>
    provider === "lob" ? { api_key: keys.lob } : provider === "meta" ? { extra: { page_token: "page-token", page_id: "pg1" } } : null,
}));
vi.mock("../src/lib/storedFile", () => ({ storedFile: async () => new Uint8Array([0xff, 0xd8, 0xff]) }));
vi.mock("../src/lib/shareImage", async (original) => ({ ...(await original<typeof import("../src/lib/shareImage")>()), shareJpeg: async () => ({ body: new Uint8Array([0xff, 0xd8, 0xff]), width: 1875, height: 1275 }) }));
import {
  checkCampaignPieces,
  emailFacts,
  postcardFacts,
  executeCampaignEmail,
  loadCampaignPieces,
  renditionStoragePath,
  sendKindsOf,
  type CampaignPiece,
} from "../src/services/assistantCampaigns";
import type { Env } from "../src/env";

const dbOf = (world: MemoryDb) => memoryClient(world) as unknown as Db;

const COMPANY = "8a000000-0000-4000-8000-000000000001";
const USER = "8c000000-0000-4000-8000-000000000002";
const PROJECT = "8a000000-0000-4000-8000-000000000010";

const env: Env = {
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
  SUPABASE_SECRET_KEY: "sb_secret_test",
  ENCRYPTION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i * 7))),
  APP_URL: "https://ops.example.com",
  MAILPIT_URL: "http://localhost:8025",
  EMAIL_FROM: "hello@example.com",
};

function piece(over: Partial<CampaignPiece>): CampaignPiece {
  return {
    frame: { id: "f1", path: "pieces/post.html", title: "Post", kind: "post", x: 0, y: 0, width: 1080, height: 1080, page: "Campaign", picked: false },
    file: { path: "pieces/post.html", kind: "file", content: "<html><body>hi</body></html>", version: 1 },
    rendition: { path: "pieces/post.html", file_version: 1, storage_path: "x", width: 1080, height: 1080, bytes: 1000, updated_at: "" },
    ...over,
  } as CampaignPiece;
}

describe("checking a campaign's pieces", () => {
  it("a post with a current picture is ready", () => {
    const { problems, ready } = checkCampaignPieces([piece({})]);
    expect(problems).toEqual([]);
    expect(ready).toEqual(["post:pieces/post.html"]);
  });
  it("a post whose picture is from old HTML isn't ready", () => {
    const { problems } = checkCampaignPieces([piece({ rendition: { ...piece({}).rendition!, file_version: 0 } })]);
    expect(problems).toEqual(["post:pieces/post.html:stale_rendition"]);
  });
  it("a post with no picture drawn yet isn't ready", () => {
    const { problems } = checkCampaignPieces([piece({ rendition: null })]);
    expect(problems).toEqual(["post:pieces/post.html:no_rendition"]);
  });
  it("an email with outside pictures isn't ready; one with only project pictures is", () => {
    const outside = piece({
      frame: { ...piece({}).frame, kind: "email", path: "pieces/email.html" },
      file: { path: "pieces/email.html", kind: "file", content: '<img src="https://evil.example.com/x.png"> hello', version: 1 },
      rendition: null,
    });
    expect(checkCampaignPieces([outside]).problems).toEqual(["email:pieces/email.html:outside_pictures"]);
    const inside = piece({
      frame: { ...piece({}).frame, kind: "email", path: "pieces/email.html" },
      file: { path: "pieces/email.html", kind: "file", content: '<img src="crewtavo:file/8a000000-0000-4000-8000-000000000099"> hello', version: 1 },
      rendition: null,
    });
    expect(checkCampaignPieces([inside]).problems).toEqual([]);
    expect(checkCampaignPieces([inside]).ready).toEqual(["email:pieces/email.html"]);
  });
  it("an email that would fetch anything from another address when opened isn't ready", () => {
    const email = (content: string) =>
      piece({ frame: { ...piece({}).frame, kind: "email", path: "pieces/email.html" }, file: { path: "pieces/email.html", kind: "file", content, version: 1 }, rendition: null });
    for (const content of [
      '<img src="crewtavo:file/8a000000-0000-4000-8000-000000000099" srcset="https://evil.example.com/x.png 2x">',
      "<html><head><style>.hero { background: url(https://evil.example.com/bg.gif) }</style></head><body class=hero>x</body></html>",
      '<html><head><style>@import "https://evil.example.com/s.css";</style></head><body>x</body></html>',
      '<table background="https://evil.example.com/t.gif"><tr><td>x</td></tr></table>',
      '<div style="background-image:url(&quot;https://evil.example.com/d.gif&quot;)">x</div>',
      '<div style="background-image:image-set(\'https://evil.example.com/s.gif\' 1x)">x</div>',
      '<img src="//evil.example.com/p.gif">',
      '<link rel="stylesheet" href="https://evil.example.com/l.css">',
    ]) {
      expect(checkCampaignPieces([email(content)]).problems, content).toEqual(["email:pieces/email.html:outside_pictures"]);
    }
    // Links out are the email's point, and its own pictures are copied for sending.
    expect(checkCampaignPieces([email('<a href="https://book.example.com/spring">Book</a><div style="background:url(crewtavo:file/8a000000-0000-4000-8000-000000000099)">x</div>')]).problems).toEqual([]);
  });
  it("the send kinds are the pieces that are ready", () => {
    expect(sendKindsOf([piece({})]).length).toBeGreaterThan(0);
    expect(sendKindsOf([])).toEqual([]);
  });
});

describe("audience facts", () => {
  it("an email's count is who it goes to: clients whose email an AI assistant put on file are left off, as the send leaves them off", async () => {
    const db = memoryDb({
      clients: [
        { id: "1", company_id: COMPANY, contact_from_assistant: false },
        { id: "2", company_id: COMPANY, contact_from_assistant: true },
        { id: "3", company_id: COMPANY, contact_from_assistant: false },
      ],
      client_contacts: [],
    });
    db.rpc.campaign_audience = () => [{ client_id: "1" }, { client_id: "2" }, { client_id: "3" }];
    db.rpc.campaign_audience_left_out = () => [
      { reason: "opted_out", clients: 6 },
      { reason: "no_email", clients: 2 },
    ];
    const facts = await emailFacts(dbOf(db), dbOf(db), COMPANY, { no_visit_days: 90 });
    expect(facts).toEqual({ count: 2, opted_out: 6, no_email: 2, assistant_added: 1 });
  });
  it("a postcard's count is the cards the send mails, counted as the send confirms it, and only address problems are named as no mailing address", async () => {
    const db = memoryDb();
    db.rpc.postcard_audience = () => [
      // More than the card names, opted out first: the address problems after them are still the ones named.
      ...Array.from({ length: 22 }, (_, i) => ({ client_id: `o${i}`, display_name: `Opted ${i}`, address: { line1: `${i} Elm St` }, left_out: "opted_out" })),
      { client_id: "1", display_name: "Dana", address: { line1: "1 Main St" }, left_out: null },
      { client_id: "2", display_name: "Sam", address: { line1: "2 Main St" }, left_out: null },
      { client_id: "3", display_name: "Kim", address: null, left_out: "no_address" },
      { client_id: "4", display_name: "Ray", address: { line1: "9 Rue" }, left_out: "outside_us" },
      // At an address another client's card goes to: mailed, just on one card.
      { client_id: "5", display_name: "Lee", address: { line1: "1 Main St" }, left_out: "same_address" },
      { client_id: "6", display_name: "Old", address: { line1: "8 Oak St" }, left_out: "archived" },
    ];
    // The database counts: here 1,402 cards, past the 1,000 rows the Data API answers with at once.
    db.rpc.postcard_audience_summary = () => ({
      count: 1402,
      left_out: { archived: 1, opted_out: 22, no_address: 30, outside_us: 4, bad_state: 0, too_long: 0, same_address: 9 },
    });
    const facts = await postcardFacts(dbOf(db), COMPANY, {});
    expect(facts).toEqual({ count: 1402, no_address: ["Kim", "Ray"], no_address_count: 34, opted_out: 22, archived: 1, same_address: 9 });
  });
});

describe("the rendition a send reads", () => {
  it("is stored inside the project's folder, one per file version", () => {
    expect(renditionStoragePath(COMPANY, PROJECT, "pieces/post.html", 3)).toBe(`${COMPANY}/assistant-projects/${PROJECT}/renditions/pieces-post.html-v3.jpg`);
  });
});

describe("sending a campaign email", () => {
  const emailRow = (over: Row = {}): Row => ({
    id: "f-email",
    project_id: PROJECT,
    path: "pieces/email.html",
    title: "Spring email",
    kind: "email",
    width: 640,
    height: 900,
    x: 0, y: 0, page: "Campaign", picked: false,
    ...over,
  });

  function emailWorld(html: string) {
    const db = memoryDb({
      companies: [{ id: COMPANY, name: "Riverbend", address: { line1: "123 Main St", city: "Round Rock", region: "TX", postal_code: "78664", country: "US" }, country: "US", settings: { marketing: { enabled: true } } }],
      assistant_projects: [{ id: PROJECT, company_id: COMPANY, user_id: USER, kind: "campaign", title: "Spring push" }],
      assistant_board_frames: [emailRow()],
      assistant_project_files: [{ project_id: PROJECT, path: "pieces/email.html", kind: "file", content: html, version: 2, deleted: false }],
      campaigns: [],
    }, {}, { campaigns: { status: "draft", channels: ["email"] } });
    db.rpc.campaign_audience = () => [{ client_id: "c1", display_name: "Dana", email: "dana@example.com" }];
    current.db = memoryClient(db, { sub: USER, role: "authenticated" });
    return db;
  }

  const sendArgs = (over: Record<string, unknown> = {}) => ({
    project_id: PROJECT,
    piece_path: "pieces/email.html",
    name: "Spring push",
    subject: "Spring aeration is booking now",
    audience: {},
    ...over,
  });

  it("writes a scheduled campaign with the piece's designed body", async () => {
    const db = emailWorld('<html><body>Designed. <a href="https://example.com/unsubscribe">unsubscribe</a> 123 Main St</body></html>');
    const result = await executeCampaignEmail(env, dbOf(db), COMPANY, USER, sendArgs({ scheduled_at: "2027-04-01T13:00:00.000Z" }));
    expect(result.recipients).toBe(1);
    const campaigns = db.tables.campaigns!;
    expect(campaigns).toHaveLength(1);
    expect(campaigns[0]!.html_body).toContain("Designed");
    expect(campaigns[0]!.status).toBe("scheduled");
    expect(campaigns[0]!.subject).toBe("Spring aeration is booking now");
  });

  it("refuses a piece that fetches from another address, and writes no campaign", async () => {
    const db = emailWorld('<html><body>Spring aeration is booking. <img src="https://tracker.example.com/open.gif"></body></html>');
    await expect(executeCampaignEmail(env, dbOf(db), COMPANY, USER, sendArgs())).rejects.toThrow(/pictures or styles from other websites/);
    expect(db.tables.campaigns).toHaveLength(0);
  });

  it("refuses, and leaves no draft behind, when a picture of the piece couldn't be copied for sending", async () => {
    const db = emailWorld('<html><body>Spring aeration is booking now. <img src="crewtavo:file/8a000000-0000-4000-8000-000000000099"></body></html>');
    await expect(executeCampaignEmail(env, dbOf(db), COMPANY, USER, sendArgs())).rejects.toThrow(/couldn't be copied/);
    expect(db.tables.campaigns).toHaveLength(0);
  });

  it("copies only the project's own pictures: a picture file whose stored copy lies elsewhere is refused, not sent", async () => {
    const PICTURE = "8a000000-0000-4000-8000-000000000099";
    const db = emailWorld(`<html><body>Spring aeration is booking now. <img src="crewtavo:file/${PICTURE}"></body></html>`);
    // Another of the business's files (a client's document, say), named as if it were the project's picture.
    const elsewhere = `${COMPANY}/clients/c1/insurance.jpg`;
    db.tables.assistant_project_files!.push({ id: PICTURE, project_id: PROJECT, path: "pictures/hero.jpg", kind: "picture", storage_path: elsewhere, version: 1, deleted: false });
    db.files[elsewhere] = new Uint8Array([0xff, 0xd8, 0xff, 0x02]) as Uint8Array<ArrayBuffer>;
    await expect(executeCampaignEmail(env, dbOf(db), COMPANY, USER, sendArgs())).rejects.toThrow(/couldn't be copied/);
    expect(Object.keys(db.files).filter((path) => path.includes("/campaign-art/"))).toEqual([]);
    expect(db.tables.campaigns).toHaveLength(0);
  });

  it("copies the project's own picture beside the campaign and points the email at the copy", async () => {
    const PICTURE = "8a000000-0000-4000-8000-000000000099";
    const db = emailWorld(`<html><body>Spring aeration is booking now. <img src="crewtavo:file/${PICTURE}"></body></html>`);
    const own = `${COMPANY}/assistant-projects/${PROJECT}/pictures/hero.jpg`;
    db.tables.assistant_project_files!.push({ id: PICTURE, project_id: PROJECT, path: "pictures/hero.jpg", kind: "picture", storage_path: own, version: 1, deleted: false });
    db.files[own] = new Uint8Array([0xff, 0xd8, 0xff, 0x02]) as Uint8Array<ArrayBuffer>;
    await executeCampaignEmail(env, dbOf(db), COMPANY, USER, sendArgs());
    const campaign = db.tables.campaigns![0]!;
    expect(campaign.html_body).toContain(`/api/public/campaign-art/${COMPANY}/${campaign.id}/${PICTURE}.jpg`);
    expect(db.files[`${COMPANY}/campaign-art/${campaign.id}/${PICTURE}.jpg`]).toBeDefined();
  });

  it("a send whose start is refused leaves no draft campaign behind", async () => {
    const db = emailWorld("<html><body>Spring aeration is booking now for every lawn.</body></html>");
    // Everyone in it has an email an AI assistant put on file, which an assistant never sends to.
    db.tables.clients = [{ id: "c1", company_id: COMPANY, contact_from_assistant: true }];
    db.tables.client_contacts = [];
    await expect(executeCampaignEmail(env, dbOf(db), COMPANY, USER, sendArgs())).rejects.toThrow(/AI assistant put on file/);
    expect(db.tables.campaigns).toHaveLength(0);
  });

  it("refuses an empty piece", async () => {
    const db = emailWorld("   ");
    await expect(
      executeCampaignEmail(env, dbOf(db), COMPANY, USER, sendArgs()),
    ).rejects.toThrow();
  });

  it("sends now when no time is given", async () => {
    const db = emailWorld("<html><body>x unsubscribe 123 Main St</body></html>");
    await executeCampaignEmail(env, dbOf(db), COMPANY, USER, sendArgs({ name: "Now push" }));
    expect(db.tables.campaigns![0]!.status).toBe("sending");
    expect(db.tables.campaigns![0]!.started_at).toBeTruthy();
  });

  it("refuses when the piece isn't in a campaign project", async () => {
    const db = memoryDb({
      assistant_projects: [{ id: PROJECT, company_id: COMPANY, user_id: USER, kind: "board", title: "Directions" }],
    });
    await expect(
      executeCampaignEmail(env, dbOf(db), COMPANY, USER, sendArgs()),
    ).rejects.toThrow(/isn't a campaign/i);
  });
});

describe("loading pieces", () => {
  it("joins frames, files and renditions by path", async () => {
    const db = memoryDb({
      assistant_board_frames: [
        { project_id: PROJECT, id: "f1", path: "pieces/post.html", title: "Post", kind: "post", x: 0, y: 0, width: 1080, height: 1080, page: "Campaign", picked: false },
        { project_id: PROJECT, id: "f2", path: "pieces/email.html", title: "Email", kind: "email", x: 1200, y: 0, width: 640, height: 900, page: "Campaign", picked: false },
      ],
      assistant_project_files: [
        { project_id: PROJECT, path: "pieces/post.html", kind: "file", content: "<html/>", version: 1, deleted: false },
        { project_id: PROJECT, path: "pieces/email.html", kind: "file", content: "<html/>", version: 1, deleted: false },
        { project_id: PROJECT, path: "pieces/gone.html", kind: "file", content: "<html/>", version: 1, deleted: true },
      ],
      assistant_campaign_renditions: [
        { project_id: PROJECT, path: "pieces/post.html", file_version: 1, storage_path: "x", width: 1080, height: 1080, bytes: 100, updated_at: "" },
      ],
    });
    const pieces = await loadCampaignPieces(dbOf(db), PROJECT);
    expect(pieces).toHaveLength(2);
    expect(pieces[0]!.rendition).toBeTruthy();
    expect(pieces[1]!.rendition).toBeNull();
  });
});

// The sends themselves, positive: impossible on a localhost stack (Meta and Lob fetch their
// pictures from the server, which a private address can't serve), so only here — the address is
// public, Lob and Meta are connected, and what each send builds is read back out of the world.
describe("executing the sends", () => {
  const POST_PATH = "pieces/post.html";
  const CARD_PATH = "pieces/postcard.html";

  function sendWorld(over: { tables?: Record<string, Row[]>; files?: Record<string, Uint8Array> } = {}) {
    const renditionBytes = new Uint8Array([0xff, 0xd8, 0xff, 0x01]);
    const storagePath = `${COMPANY}/assistant-projects/${PROJECT}/renditions/pieces-post.html-v1.jpg`;
    const cardStoragePath = `${COMPANY}/assistant-projects/${PROJECT}/renditions/pieces-postcard.html-v1.jpg`;
    const db = memoryDb({
      companies: [{ id: COMPANY, name: "Riverbend", slug: "riverbend", website: "https://riverbend.example.com", phone: null, country: "US", address: { line1: "123 Main St", city: "Round Rock", region: "TX", postal_code: "78664", country: "US" }, settings: { marketing: { enabled: true } } }],
      assistant_projects: [{ id: PROJECT, company_id: COMPANY, user_id: USER, kind: "campaign", title: "Spring push" }],
      assistant_board_frames: [
        { id: "f-post", project_id: PROJECT, path: POST_PATH, title: "Post", kind: "post", width: 1080, height: 1080, x: 0, y: 0, page: "Campaign", picked: false },
        { id: "f-card", project_id: PROJECT, path: CARD_PATH, title: "Postcard", kind: "postcard", width: 625, height: 425, x: 0, y: 0, page: "Campaign", picked: false },
      ],
      assistant_project_files: [
        { project_id: PROJECT, path: POST_PATH, kind: "file", content: "<html><body>post</body></html>", version: 1, deleted: false },
        { project_id: PROJECT, path: CARD_PATH, kind: "file", content: "<html><body>card</body></html>", version: 1, deleted: false },
      ],
      assistant_campaign_renditions: [
        { project_id: PROJECT, path: POST_PATH, file_version: 1, storage_path: storagePath, width: 2160, height: 2160, bytes: renditionBytes.length, updated_at: "" },
        { project_id: PROJECT, path: CARD_PATH, file_version: 1, storage_path: cardStoragePath, width: 1875, height: 1275, bytes: renditionBytes.length, updated_at: "" },
      ],
      integrations: [
        { company_id: COMPANY, provider: "lob", status: "connected", settings: { mode: "test" } },
        { company_id: COMPANY, provider: "meta", status: "connected", settings: { page_id: "pg1", granted: ["pages_show_list", "pages_read_engagement", "pages_manage_posts"] } },
      ],
      clients: [],
      properties: [],
      social_posts: [],
      attachments: [],
      postcard_campaigns: [],
      ...over.tables,
    }, {}, { postcard_campaigns: { status: "draft" }, social_posts: {} });
    db.files[storagePath] = renditionBytes as Uint8Array<ArrayBuffer>;
    db.files[cardStoragePath] = renditionBytes as Uint8Array<ArrayBuffer>;
    db.rpc.social_photo_facts = ({ p_ids }: Row) =>
      (p_ids as string[]).map((id) => ({ id, path: storagePath, content_type: "image/jpeg", shareable: true, client_id: null, job_id: null, problem: null }));
    db.rpc.postcard_audience_summary = () => ({ count: 3 });
    db.rpc.postcard_audience = () => [
      { client_id: "c1", display_name: "Dana", address: { line1: "1 Oak St" }, left_out: null },
      { client_id: "c2", display_name: "Lee", address: { line1: "2 Oak St" }, left_out: null },
      { client_id: "c3", display_name: "Sam", address: { line1: "3 Oak St" }, left_out: null },
    ];
    db.rpc.start_postcard_campaign = () => 3;
    Object.assign(db.files, over.files ?? {});
    current.db = memoryClient(db, { sub: USER, role: "authenticated" });
    return db;
  }

  it("the postcard send copies the rendition, writes the draft as the page would and starts it", async () => {
    const { executeCampaignPostcards } = await import("../src/services/assistantCampaigns");
    const db = sendWorld();
    const result = await executeCampaignPostcards(env, dbOf(db), COMPANY, USER, {
      project_id: PROJECT,
      piece_path: CARD_PATH,
      size: "4x6",
      name: "Spring cards",
      message: "Hi {{client.first_name}}, book at {{link}}",
      audience: {},
      expected_count: 3,
    });
    expect(result.status).toBe("sending");
    expect(result.recipients).toBe(3);
    expect(result.mode).toBe("test");
    const campaigns = db.tables.postcard_campaigns!;
    expect(campaigns).toHaveLength(1);
    expect(campaigns[0]!.front_path).toMatch(new RegExp(`^${COMPANY}/postcards/`));
    // The front is the piece's own picture, copied byte for byte into the cards' folder.
    expect(db.files[campaigns[0]!.front_path]).toBeDefined();
    expect(campaigns[0]!.audience).toEqual(expect.anything());
    expect(campaigns[0]!.size).toBe("4x6");
  });

  it("the postcard send refuses when the piece changed since its picture was drawn", async () => {
    const { executeCampaignPostcards } = await import("../src/services/assistantCampaigns");
    const db = sendWorld();
    db.tables.assistant_project_files!.find((f) => f.path === CARD_PATH)!.version = 2;
    await expect(
      executeCampaignPostcards(env, dbOf(db), COMPANY, USER, {
        project_id: PROJECT,
        piece_path: CARD_PATH,
        size: "4x6",
        name: "Spring cards",
        message: "Hi {{client.first_name}}",
        audience: {},
        expected_count: 3,
      }),
    ).rejects.toThrow(/isn't current/);
    expect(db.tables.postcard_campaigns ?? []).toHaveLength(0);
  });

  it("the post send makes the piece's picture a shareable attachment and the post as Social checks it", async () => {
    const { executeCampaignPost } = await import("../src/services/assistantCampaigns");
    const db = sendWorld();
    const result = await executeCampaignPost(env, dbOf(db), COMPANY, USER, {
      project_id: PROJECT,
      piece_path: POST_PATH,
      caption: "Spring aeration is booking now.",
      networks: ["facebook"],
    });
    expect(result.status).toBe("scheduled");
    const attachments = db.tables.attachments!;
    expect(attachments).toHaveLength(1);
    expect(attachments[0]).toMatchObject({ owner_type: "assistant_project", owner_id: PROJECT, shareable: true, content_type: "image/jpeg" });
    const posts = db.tables.social_posts!;
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ caption: "Spring aeration is booking now.", networks: ["facebook"], company_id: COMPANY });
    expect(posts[0]!.attachment_ids).toEqual([attachments[0]!.id]);
    expect(posts[0]!.scheduled_for).toBeTruthy();
  });

  it("the post send refuses a picture row that points anywhere but the piece's own drawing", async () => {
    const { executeCampaignPost } = await import("../src/services/assistantCampaigns");
    const db = sendWorld();
    // Someone else's file, named in the row as if it were this piece's picture.
    const elsewhere = `8b000000-0000-4000-8000-000000000001/clients/c9/license.jpg`;
    db.tables.assistant_campaign_renditions!.find((r) => r.path === POST_PATH)!.storage_path = elsewhere;
    db.files[elsewhere] = new Uint8Array([0xff, 0xd8, 0xff, 0x09]) as Uint8Array<ArrayBuffer>;
    await expect(
      executeCampaignPost(env, dbOf(db), COMPANY, USER, { project_id: PROJECT, piece_path: POST_PATH, caption: "Spring aeration is booking now.", networks: ["facebook"] }),
    ).rejects.toThrow(/isn't current/);
    expect(db.tables.attachments ?? []).toHaveLength(0);
    expect(db.tables.social_posts ?? []).toHaveLength(0);
  });

  it("the postcard send refuses one too", async () => {
    const { executeCampaignPostcards } = await import("../src/services/assistantCampaigns");
    const db = sendWorld();
    const elsewhere = `${COMPANY}/assistant-projects/${PROJECT}/renditions/pieces-post.html-v1.jpg`;
    db.tables.assistant_campaign_renditions!.find((r) => r.path === CARD_PATH)!.storage_path = elsewhere;
    await expect(
      executeCampaignPostcards(env, dbOf(db), COMPANY, USER, { project_id: PROJECT, piece_path: CARD_PATH, size: "4x6", name: "Spring cards", message: "Hi", audience: {}, expected_count: 3 }),
    ).rejects.toThrow(/isn't current/);
    expect(db.tables.postcard_campaigns ?? []).toHaveLength(0);
  });

  describe("with a live Lob key, which spends the business's money", () => {
    afterEach(() => {
      keys.lob = "test_0123456789abcdef0123";
    });
    const liveWorld = () => {
      keys.lob = "live_0123456789abcdef0123";
      const db = sendWorld();
      db.tables.integrations!.find((row) => row.provider === "lob")!.settings = { mode: "live" };
      return db;
    };
    const cardAsk = { piece_path: CARD_PATH, size: "4x6", name: "Spring cards", message: "Hi {{client.first_name}}, book at {{link}}", audience: {} };
    const toolCtx = (db: MemoryDb, role: string) =>
      ({
        db: dbOf(db), env, userId: USER, companyId: COMPANY, timezone: "America/Chicago", role, permissions: ["marketing"], access: null,
        origin: "https://ops.example.com", assistants: { enabled: true, read_only: false },
        chatProject: { chatId: "chat-1", answerId: "answer-1", ensure: async () => PROJECT, existing: async () => PROJECT },
      }) as never;
    const sendAs = async (db: MemoryDb, role: string) => {
      const { pinnedInput } = await import("../src/services/assistantChat");
      const { campaignTools } = await import("../src/assistant-tools/campaigns");
      const ctx = toolCtx(db, role);
      const call = JSON.parse(JSON.stringify(await pinnedInput(ctx, "send_campaign_postcards", cardAsk)));
      const send = campaignTools.send_campaign_postcards;
      return send.run(ctx, send.input.parse(call));
    };

    it("an owner's OK mails the cards, the number on the card being the number confirmed", async () => {
      const db = liveWorld();
      const result = (await sendAs(db, "owner")) as { status: string; mode: string; recipients: number };
      expect(result).toMatchObject({ status: "sending", mode: "live", recipients: 3 });
    });

    it("an admin's does too", async () => {
      const db = liveWorld();
      expect(await sendAs(db, "admin")).toMatchObject({ mode: "live" });
    });

    it("an assistant from outside Crewtavo, with no card to OK, never mails with a live key, even for an owner", async () => {
      const { campaignTools } = await import("../src/assistant-tools/campaigns");
      const db = liveWorld();
      const outside = { ...(toolCtx(db, "owner") as Record<string, unknown>), chatProject: undefined } as never;
      const send = campaignTools.send_campaign_postcards;
      await expect(send.run(outside, send.input.parse({ ...cardAsk, project_id: PROJECT, expected_count: 3 }))).rejects.toThrow(/only an owner or admin can send it/);
    });

    it("an office member's is refused, as on the postcards page, and the draft is left for an owner or admin to send", async () => {
      const db = liveWorld();
      await expect(sendAs(db, "office")).rejects.toThrow(/only an owner or admin can send it/);
    });
  });

  it("the post send says honestly when Facebook isn't connected", async () => {
    const { executeCampaignPost } = await import("../src/services/assistantCampaigns");
    const db = sendWorld();
    db.tables.integrations = db.tables.integrations!.filter((r) => r.provider !== "meta");
    await expect(
      executeCampaignPost(env, dbOf(db), COMPANY, USER, {
        project_id: PROJECT,
        piece_path: POST_PATH,
        caption: "Spring aeration is booking now.",
        networks: ["facebook"],
      }),
    ).rejects.toThrow(/Facebook isn't connected/);
    expect(db.tables.social_posts ?? []).toHaveLength(0);
  });
});

// The OK card and what runs after it: the card is made from the call, with what it says worked out
// right then (the board, the piece's version, how many it reaches) written into the call over
// whatever the model gave, and what runs after the OK is that call, read back from the database.
describe("what the card pins is what runs", () => {
  const toolCtx = (db: MemoryDb, over: Record<string, unknown> = {}) =>
    ({
      db: dbOf(db),
      env,
      userId: USER,
      companyId: COMPANY,
      timezone: "America/Chicago",
      role: "owner",
      permissions: ["marketing"],
      access: null,
      origin: "https://ops.example.com",
      assistants: { enabled: true, read_only: false },
      chatProject: { chatId: "chat-1", answerId: "answer-1", ensure: async () => PROJECT, existing: async () => PROJECT },
      ...over,
    }) as never;
  // As the answer is saved and read back before the OK runs it.
  const throughTheDatabase = (input: unknown) => JSON.parse(JSON.stringify(input)) as Record<string, unknown>;

  function emailCard(version = 2) {
    const db = memoryDb({
      companies: [{ id: COMPANY, name: "Riverbend", address: { line1: "123 Main St", city: "Round Rock", region: "TX", postal_code: "78664", country: "US" }, country: "US", settings: { marketing: { enabled: true } } }],
      assistant_projects: [{ id: PROJECT, company_id: COMPANY, user_id: USER, kind: "campaign", title: "Spring push" }],
      assistant_board_frames: [{ id: "f-email", project_id: PROJECT, path: "pieces/email.html", title: "Email", kind: "email", width: 640, height: 1200, x: 0, y: 0, page: "Campaign", picked: false }],
      assistant_project_files: [{ project_id: PROJECT, path: "pieces/email.html", kind: "file", content: "<html><body>Spring aeration is booking now for every lawn.</body></html>", version, deleted: false }],
      clients: [
        { id: "c1", company_id: COMPANY, contact_from_assistant: false },
        { id: "c2", company_id: COMPANY, contact_from_assistant: true },
      ],
      client_contacts: [],
      campaigns: [],
    }, {}, { campaigns: { status: "draft", channels: ["email"] } });
    db.rpc.campaign_audience = () => [
      { client_id: "c1", display_name: "Dana", email: "dana@example.com" },
      { client_id: "c2", display_name: "Lee", email: "lee@example.com" },
    ];
    db.rpc.campaign_audience_left_out = () => [];
    current.db = memoryClient(db, { sub: USER, role: "authenticated" });
    return db;
  }
  const emailAsk = { piece_path: "pieces/email.html", name: "Spring push", subject: "Spring aeration", audience: {} };

  it("the email card pins the board, the piece's version and the count it really reaches, over the model's own numbers", async () => {
    const { pinnedInput } = await import("../src/services/assistantChat");
    const db = emailCard();
    const pinned = await pinnedInput(toolCtx(db), "send_campaign_email", { ...emailAsk, piece_version: 9, expected_count: 40 });
    expect(pinned).toMatchObject({ ...emailAsk, project_id: PROJECT, piece_version: 2, expected_count: 1 });
  });

  it("an email whose piece changed after the card isn't sent, and writes nothing", async () => {
    const { pinnedInput } = await import("../src/services/assistantChat");
    const { campaignTools } = await import("../src/assistant-tools/campaigns");
    const db = emailCard();
    const ctx = toolCtx(db);
    const call = throughTheDatabase(await pinnedInput(ctx, "send_campaign_email", emailAsk));
    db.tables.assistant_project_files![0]!.version = 3;
    db.tables.assistant_project_files![0]!.content = "<html><body>Something else entirely, written after the OK.</body></html>";
    const send = campaignTools.send_campaign_email;
    await expect(send.run(ctx, send.input.parse(call))).rejects.toThrow(/changed after/);
    expect(db.tables.campaigns).toHaveLength(0);
  });

  it("an email whose piece is as the card showed it goes out", async () => {
    const { pinnedInput } = await import("../src/services/assistantChat");
    const { campaignTools } = await import("../src/assistant-tools/campaigns");
    const db = emailCard();
    const ctx = toolCtx(db);
    const call = throughTheDatabase(await pinnedInput(ctx, "send_campaign_email", emailAsk));
    const send = campaignTools.send_campaign_email;
    const result = (await send.run(ctx, send.input.parse(call))) as { recipients?: number };
    expect(result.recipients).toBe(1);
    expect(db.tables.campaigns).toHaveLength(1);
  });

  it("in Tavo, a send that wasn't pinned by a card doesn't run", async () => {
    const { campaignTools } = await import("../src/assistant-tools/campaigns");
    const db = emailCard();
    const send = campaignTools.send_campaign_email;
    await expect(send.run(toolCtx(db), send.input.parse({ ...emailAsk, project_id: PROJECT }))).rejects.toThrow(/presented again/);
    expect(db.tables.campaigns).toHaveLength(0);
  });

  it("a card for a piece that isn't on the board isn't made", async () => {
    const { pinnedInput } = await import("../src/services/assistantChat");
    const db = emailCard();
    await expect(pinnedInput(toolCtx(db), "send_campaign_email", { ...emailAsk, piece_path: "pieces/gone.html" })).rejects.toThrow(/isn't on the board/);
  });

  it("finding the board for the card never makes one", async () => {
    const { pinnedInput } = await import("../src/services/assistantChat");
    const db = emailCard();
    let made = 0;
    const ctx = toolCtx(db, { chatProject: { chatId: "chat-1", answerId: "answer-1", ensure: async () => (made++, PROJECT), existing: async () => null } });
    await expect(pinnedInput(ctx, "send_campaign_email", emailAsk)).rejects.toThrow(/no campaign board/);
    expect(made).toBe(0);
  });

  it("the postcard card pins the cards the send mails and the size, over the model's count", async () => {
    const { pinnedInput } = await import("../src/services/assistantChat");
    const db = memoryDb({
      assistant_projects: [{ id: PROJECT, company_id: COMPANY, user_id: USER, kind: "campaign", title: "Spring push" }],
      assistant_project_files: [{ project_id: PROJECT, path: "pieces/postcard.html", kind: "file", content: "<html><body>card</body></html>", version: 4, deleted: false }],
    });
    db.rpc.postcard_audience = () => [{ client_id: "c3", display_name: "Sam", address: null, left_out: "no_address" }];
    db.rpc.postcard_audience_summary = () => ({ count: 2, left_out: { no_address: 1 } });
    const pinned = await pinnedInput(toolCtx(db), "send_campaign_postcards", { piece_path: "pieces/postcard.html", name: "Spring cards", message: "Hi", audience: {}, expected_count: 7 });
    expect(pinned).toMatchObject({ project_id: PROJECT, piece_version: 4, expected_count: 2, size: "6x9" });
  });
});
