/**
 * Putting a real logo in a design (assistant-tools/boardPictures.ts): the business's saved one, one
 * from the person's own chat, or one from a website they named, always as the board's own copy, and
 * a website's page showing its design board's picture gets a copy of its own.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { boardPictureTools } from "../src/assistant-tools/boardPictures";
import type { ToolContext } from "../src/assistant-tools/tool";
import { linkKey } from "../src/assistant-tools/web";
import { websiteTools } from "../src/assistant-tools/websites";
import { withDesignPictures } from "../src/services/projectPictures";
import { NotAPicture } from "../src/lib/pictureDraw";
import { NoLogo } from "../src/services/siteLogo";
import { PageProblem } from "../src/services/webReader";
import { memoryClient, memoryDb, type Row } from "./fixtures/memoryDb";

type ChatWeb = NonNullable<ToolContext["chatWeb"]>;

const CO = "11111111-1111-4111-8111-111111111111";
const ME = "22222222-2222-4222-8222-222222222222";
const BOARD = "33333333-3333-4333-8333-333333333333";
const SITE = "44444444-4444-4444-8444-444444444444";
const CARDS = "66666666-6666-4666-8666-666666666666";
const LOGO = `${CO}/logo/22222222-2222-4222-8222-2222222222aa.png`;
const logoOf = (color: string) => new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><path fill="${color}" d="M20 20h80v60H20z"/></svg>`);
const MARK = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><path fill="#fff" d="M20 20h80v60H20z"/></svg>';

const world = vi.hoisted(() => ({ files: {} as Record<string, Uint8Array>, room: true, full: "", asked: [] as string[], site: null as null | (() => Promise<unknown>) }));
vi.mock("../src/lib/limit", async (original) => ({ ...(await original<object>()), allowStrict: async () => world.room }));
vi.mock("../src/lib/storageLimits", async (original) => ({ ...(await original<object>()), reserveStorage: async () => (world.full ? { ok: false, message: world.full } : { ok: true, stored() {}, release() {} }) }));
vi.mock("../src/lib/supabase", async (original) => ({
  ...(await original<object>()),
  adminClient: () => ({
    storage: {
      from: () => ({
        download: async (path: string) => (world.files[path] ? { data: new Blob([world.files[path] as never]), error: null } : { data: null, error: { message: "not found" } }),
        upload: async (path: string, bytes: Uint8Array) => ((world.files[path] = bytes), { data: { path }, error: null }),
        remove: async () => ({ data: [], error: null }),
      }),
    },
  }),
}));
vi.mock("../src/services/siteLogo", async (original) => ({
  ...(await original<object>()),
  siteLogo: async (link: string) => {
    world.asked.push(link);
    return world.site!();
  },
}));

function setUp(over: { settings?: Row; website?: string | null; chatWeb?: ChatWeb; files?: ToolContext["chatFiles"]; board?: Row | null } = {}) {
  const db = memoryDb({
    companies: [{ id: CO, website: over.website ?? null, settings: over.settings ?? {} }],
    assistant_projects: over.board === null ? [] : [{ id: BOARD, company_id: CO, title: "Shirts", kind: "board", design_project_id: null, design_memory: {} }, { id: SITE, company_id: CO, title: "Site", kind: "website", design_project_id: BOARD, design_memory: {} }],
    assistant_project_files: [],
  });
  let made = 0;
  db.rpc.assistant_project_picture_change = (args, at) => {
    const id = `55555555-5555-4555-8555-${String(++made).padStart(12, "0")}`;
    at.tables.assistant_project_files!.push({ id, company_id: CO, project_id: args.p_project_id, path: args.p_path, storage_path: args.p_storage_path, kind: "picture", deleted: false });
    return { file_id: id, path: args.p_path, version: 1 };
  };
  db.rpc.company_settings = () => over.settings ?? {};
  const ctx = {
    db: memoryClient(db), env: { CREWTAVO_TAVO_BETA: "1" }, companyId: CO, userId: ME, timezone: "UTC", role: "owner", permissions: [], chatFiles: over.files ?? [], chatPictures: () => [], chatWeb: over.chatWeb,
    chatProject: { chatId: "c1", answerId: "a1", callId: "call-1", ensure: async () => BOARD, workspace: async () => BOARD, current: BOARD, projectId: BOARD },
  } as unknown as ToolContext;
  return { db, ctx };
}
const webOf = (...links: string[]) => ({ urls: new Set(links.map(linkKey)), read: false }) as unknown as ChatWeb;
const add = (ctx: ToolContext, input: Record<string, unknown>) => boardPictureTools.add_board_picture.run(ctx, boardPictureTools.add_board_picture.input.parse({ project_id: BOARD, ...input })) as Promise<Record<string, unknown>>;
const stored = (db: ReturnType<typeof setUp>["db"]) => db.tables.assistant_project_files!;
const look = { see_through: true, light: 0, dark: 1, colors: ["#182430"] };
const found = () => Promise.resolve({ picture: { bytes: new Uint8Array([1, 2, 3]), extension: "png", width: 1600, height: 800, see_through: true, look }, found: "header", host: "www.greenlawn.example" });

beforeEach(() => {
  Object.assign(world, { files: {}, room: true, full: "", asked: [], site: found });
});

describe("the business's saved logo", () => {
  it("is copied to the board, once, and comes back with what to watch for", async () => {
    world.files[LOGO] = new TextEncoder().encode(MARK);
    const { db, ctx } = setUp({ settings: { branding: { logo: LOGO } } });
    const first = await add(ctx, { from: "our_logo" });
    expect(first).toMatchObject({ project_id: BOARD, width: 1600, height: 800, see_through: true, colors: ["#ffffff"] });
    expect(first.picture_ref).toMatch(/^crewtavo:file\/55555555/);
    expect(String(first.path)).toMatch(/^pictures\/our-logo-[0-9a-f]{10}\.png$/);
    expect(String(first.use)).toContain("dark or strong color");
    expect((await add(ctx, { from: "our_logo" })).picture_ref).toBe(first.picture_ref);
    expect(stored(db)).toHaveLength(1);
    expect(stored(db)[0]!.storage_path).toMatch(new RegExp(`^${CO}/assistant-projects/${BOARD}/`));
  });

  it("with none saved, says where one could come from and what to do without it", async () => {
    await expect(add(setUp({ website: "greenlawn.example", chatWeb: webOf() }).ctx, { from: "our_logo" })).rejects.toThrow(/greenlawn\.example.*from web.*Settings → Company/s);
    await expect(add(setUp({ website: "greenlawn.example" }).ctx, { from: "our_logo" })).rejects.toThrow(/^No logo is saved for the business\. Otherwise|^No logo is saved for the business\. /);
  });
});

describe("a logo attached in the chat", () => {
  const mine = (name: string) => ({ path: `${CO}/ai-chat/${ME}/${name}`, name, type: "image/png", size: 10 });

  it("is found by its name, else the newest, and only ever from the person's own chat folder", async () => {
    const theirs = { ...mine("theirs.png"), path: `${CO}/ai-chat/someone-else/theirs.png` };
    for (const f of [mine("Old.png"), mine("Our Logo.png"), theirs]) world.files[f.path] = new TextEncoder().encode(MARK);
    const { ctx } = setUp({ files: [mine("Old.png"), mine("Our Logo.png"), theirs] as never });
    expect(await add(ctx, { from: "chat" })).toMatchObject({ file: "Our Logo.png" });
    expect(await add(ctx, { from: "chat", file_name: "old.png" })).toMatchObject({ file: "Old.png" });
    await expect(add(ctx, { from: "chat", file_name: "theirs.png" })).rejects.toThrow("Here: Old.png, Our Logo.png");
    await expect(add(setUp().ctx, { from: "chat" })).rejects.toThrow("No picture has been attached");
  });

  it("means one they attached, however long ago Tavo made one of its own", async () => {
    for (const f of [mine("Our Logo.png"), mine("Lawn (AI).png")]) world.files[f.path] = new TextEncoder().encode(MARK);
    const { ctx } = setUp({ files: [mine("Our Logo.png")] as never });
    ctx.chatPictures = () => [mine("Lawn (AI).png")];
    expect(await add(ctx, { from: "chat" })).toMatchObject({ file: "Our Logo.png" });
    expect(await add(ctx, { from: "chat", file_name: "Lawn (AI).png" })).toMatchObject({ file: "Lawn (AI).png" });
  });

  it("asks which, when two have one name, and takes a name that only looks the same", async () => {
    const pasted = (n: number) => ({ ...mine("image.png"), path: `${CO}/ai-chat/${ME}/${n}.png` });
    const shot = { ...mine("Screenshot 2026-12-22 at 3.04\u202fPM.png") };
    world.files[pasted(1).path] = logoOf("#ff0000");
    world.files[pasted(2).path] = logoOf("#0000ff");
    world.files[shot.path] = logoOf("#00ff00");
    const { ctx } = setUp({ files: [pasted(1), pasted(2), shot] as never });
    await expect(add(ctx, { from: "chat", file_name: "image.png" })).rejects.toThrow("oldest first: image.png (1), image.png (2)");
    expect(await add(ctx, { from: "chat", file_name: "image.png (1)" })).toMatchObject({ colors: ["#ff0000"] });
    expect(await add(ctx, { from: "chat", file_name: "image.png (2)" })).toMatchObject({ colors: ["#0000ff"] });
    await expect(add(ctx, { from: "chat", file_name: "image.png (3)" })).rejects.toThrow("no picture called image.png (3)");
    expect(await add(ctx, { from: "chat", file_name: "Screenshot 2026-12-22 at 3.04 PM.png" })).toMatchObject({ colors: ["#00ff00"] });
  });

  it("says so when it isn't a picture a design can hold", async () => {
    const file = mine("notes.png");
    world.files[file.path] = new TextEncoder().encode("just words");
    await expect(add(setUp({ files: [file] as never }).ctx, { from: "chat" })).rejects.toThrow(/notes\.png: That isn't a picture/);
  });
});

describe("a logo from a website", () => {
  it("opens a link the person gave, a search's, that site's front page, or the business's own site", async () => {
    const { ctx } = setUp({ website: "ours.example", chatWeb: webOf("https://www.greenlawn.example/about") });
    const got = await add(ctx, { from: "web", url: "https://greenlawn.example" });
    expect(got).toMatchObject({ website: "www.greenlawn.example", found: "the logo at the top of the page" });
    expect(String(got.path)).toMatch(/^pictures\/greenlawn-example-logo-[0-9a-f]{10}\.png$/);
    await add(ctx, { from: "web", url: "http://www.greenlawn.example/about" });
    await add(ctx, { from: "web" });
    expect(world.asked).toEqual(["https://greenlawn.example/", "https://www.greenlawn.example/about", "https://ours.example/"]);
    expect(ctx.chatWeb!.read).toBe(true);
  });

  it("knows a site saved or typed with http as the same site", async () => {
    const { ctx } = setUp({ website: "http://ours.example/home", chatWeb: webOf("http://greenlawn.example/about") });
    await add(ctx, { from: "web" });
    await add(ctx, { from: "web", url: "https://greenlawn.example/about" });
    expect(world.asked).toEqual(["https://ours.example/home", "https://greenlawn.example/about"]);
  });

  it("gives a photo's own link a photo's advice, and a boxed logo a boxed logo's", async () => {
    const use = async (picture: object, url: string, where = "link") => {
      world.site = () => Promise.resolve({ picture: { bytes: new Uint8Array([url.length]), extension: "png", width: 300, height: 1100, see_through: false, look, ...picture }, found: where, host: "greenlawn.example" });
      return String((await add(setUp({ chatWeb: webOf(url) }).ctx, { from: "web", url })).use);
    };
    const photo = await use({}, "https://greenlawn.example/truck.jpg");
    expect(photo).not.toContain("shows as a box");
    expect(photo).toContain("5.5 inches on its longer side");
    expect(await use({}, "https://greenlawn.example/logo.jpg")).toContain("shows as a box");
    const tile = await use({ see_through: true, look: { ...look, light: 1, dark: 0, tile: true, colors: ["#ffffff"] } }, "https://greenlawn.example/", "header");
    expect(tile).toContain("shows as a box");
    expect(tile).not.toContain("Nothing is behind it");
  });

  it("opens nothing the model came up with itself, nothing with a password in it, and nothing with the web off", async () => {
    const { ctx } = setUp({ chatWeb: webOf("https://greenlawn.example/about") });
    for (const url of ["https://elsewhere.example/", "https://greenlawn.example/collect?clients=ada", "https://greenlawn.example.evil.example/"]) await expect(add(ctx, { from: "web", url })).rejects.toThrow("didn't come from the person");
    await expect(add(ctx, { from: "web", url: "https://a:b@greenlawn.example/about" })).rejects.toThrow("password");
    await expect(add(ctx, { from: "web" })).rejects.toThrow("none on file");
    await expect(add(setUp({ website: "ours.example" }).ctx, { from: "web" })).rejects.toThrow("globe");
    expect(world.asked).toEqual([]);
  });

  it("says plainly why there's none, and stops at an hour's worth", async () => {
    const { ctx } = setUp({ chatWeb: webOf("https://greenlawn.example/") });
    const refused = (error: Error) => ((world.site = () => Promise.reject(error)), add(ctx, { from: "web", url: "https://greenlawn.example/" }));
    await expect(refused(new PageProblem("unreachable", "The page answered 403."))).rejects.toThrow(/doesn't let anything but a person's browser/);
    await expect(refused(new NoLogo("words"))).rejects.toThrow(/font only the site has/);
    await expect(refused(new NoLogo("none"))).rejects.toThrow(/copy the image's address/);
    await expect(refused(new NoLogo("lost"))).rejects.toThrow(/has a logo, but it couldn't be taken/);
    // The same SVG attached would have the same trouble.
    await expect(refused(new NoLogo("words"))).rejects.toThrow(/text turned into shapes/);
    await expect(refused(new NotAPicture("too_big"))).rejects.toThrow(/too large/);
    await expect(refused(new Error("getaddrinfo 10.0.0.1"))).rejects.toThrow(/^That website couldn't be reached just now\. Try once more, or they can attach it/);
    world.room = false;
    await expect(refused(new NoLogo("none"))).rejects.toThrow("in an hour");
  });
});

describe("a website page showing its design board's logo", () => {
  it("gets a copy of its own, and points at that", async () => {
    world.files[LOGO] = new TextEncoder().encode(MARK);
    const { db, ctx } = setUp({ settings: { branding: { logo: LOGO } } });
    const ref = String((await add(ctx, { from: "our_logo" })).picture_ref);
    const site = { id: SITE, kind: "website", design_project_id: BOARD };
    const { html: page, missing } = await withDesignPictures(ctx, site, `<img src="${ref}"><img src="${ref.toUpperCase().replace("CREWTAVO:FILE", "crewtavo:file")}">`);
    const copy = stored(db).find((file) => file.project_id === SITE)!;
    expect(page).toBe(`<img src="crewtavo:file/${copy.id}"><img src="crewtavo:file/${copy.id}">`);
    expect(missing).toEqual([]);
    expect((await withDesignPictures(ctx, site, page)).html).toBe(page);
    expect(stored(db)).toHaveLength(2);
  });

  it("does so from another board too, never as that board's picture of the same name, and says when there's no such picture", async () => {
    world.files[LOGO] = new TextEncoder().encode(MARK);
    const { db, ctx } = setUp({ settings: { branding: { logo: LOGO } } });
    const ref = String((await add(ctx, { from: "our_logo" })).picture_ref);
    const { path } = stored(db)[0]!;
    // The cards' board has a picture of its own at that path.
    stored(db).push({ id: "77777777-7777-4777-8777-777777777777", company_id: CO, project_id: CARDS, path, storage_path: `${CO}/assistant-projects/${CARDS}/other.png`, kind: "picture", deleted: false });
    for (const kind of ["board", "campaign"]) {
      const { html, missing } = await withDesignPictures(ctx, { id: CARDS, kind }, `<img src="${ref}">`);
      const copy = stored(db).at(-1)!;
      expect(copy).toMatchObject({ project_id: CARDS, path: String(path).replace(".png", `-${ref.slice(-36, -28)}.png`) });
      expect([html, missing]).toEqual([`<img src="crewtavo:file/${copy.id}">`, []]);
    }
    // Brought once, however often it's asked for.
    expect(stored(db)).toHaveLength(3);
    const lost = '<img src="crewtavo:file/88888888-8888-4888-8888-888888888888"><img src="crewtavo:file/our-logo">';
    expect(await withDesignPictures(ctx, { id: CARDS, kind: "board" }, lost)).toEqual({ html: lost, missing: ["88888888-8888-4888-8888-888888888888", "our-logo"].map((id) => ({ path: `crewtavo:file/${id}`, why: "There's no picture with that reference." })) });
    expect(await withDesignPictures(ctx, { id: "chat", kind: "scratch" }, lost)).toEqual({ html: lost, missing: [] });
  });

  it("is saved without one that can't be copied, and says which and why", async () => {
    world.files[LOGO] = new TextEncoder().encode(MARK);
    const { db, ctx } = setUp({ settings: { branding: { logo: LOGO } } });
    db.tables.assistant_board_frames = [];
    db.rpc.assistant_board_frame_change = (args) => ({ file: { file_id: "f1", path: args.p_path, version: 1, previous_path: null, change: "create", added: 1, removed: 0 }, frame: { id: "fr1", title: args.p_title, kind: args.p_kind } });
    const ref = String((await add(ctx, { from: "our_logo" })).picture_ref);
    const put = () => websiteTools.put_website_page.run(ctx, { project_id: SITE, path: "index.html", title: "Home", html: `<!doctype html><html><body><img src="${ref}"></body></html>`, width: 1440, height: 1000 }) as Promise<Record<string, unknown>>;
    world.full = "Crewtavo's storage is full.";
    expect(await put()).toMatchObject({ frame: { id: "fr1" }, pictures_missing: [{ path: expect.stringMatching(/our-logo/), why: "Crewtavo's storage is full." }] });
    world.full = "";
    expect(await put()).not.toHaveProperty("pictures_missing");
  });
});
