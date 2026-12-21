/**
 * Pictures Tavo makes with AI (assistant-tools/pictures.ts): on the company's own OpenAI key and
 * counted, always marked as made with AI, never let among a record's photos, and only ever changed
 * from one Tavo made in the same chat.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { chatFileTools } from "../src/assistant-tools/chatFiles";
import { MADE_FILE } from "../src/assistant-tools/files";
import { pictureTools } from "../src/assistant-tools/pictures";
import type { ToolContext } from "../src/assistant-tools/tool";
import { markAiMade, saysAiMade } from "../src/lib/aiMade";

const CO = "11111111-1111-1111-1111-111111111111";
const ME = "22222222-2222-2222-2222-222222222222";
const BOARD = "33333333-3333-4333-8333-333333333333";
const FILE = "44444444-4444-4444-8444-444444444444";
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, 0xff, 0xdb, 0, 3, 9, 0xff, 0xd9]);

const world = vi.hoisted(() => ({ key: "a-key" as string | null, files: {} as Record<string, Uint8Array>, used: [] as unknown[][], room: true, budget: null as string | null }));
vi.mock("../src/integrations/tokens", async (original) => ({ ...(await original<object>()), loadSecret: async () => (world.key ? { api_key: world.key } : null) }));
vi.mock("../src/lib/limit", async (original) => ({ ...(await original<object>()), allowStrict: async () => world.room }));
vi.mock("../src/lib/storageLimits", async (original) => ({ ...(await original<object>()), reserveStorage: async () => ({ ok: true, stored() {}, release() {} }) }));
vi.mock("../src/services/aiSpend", async (original) => ({
  ...(await original<object>()),
  recordAiUse: async (...args: unknown[]) => void world.used.push(args.slice(1)),
  holdToBudget: async () => {
    if (world.budget) throw new Error(world.budget);
  },
}));
const bucket = {
  download: async (path: string) => (world.files[path] ? { data: new Blob([world.files[path] as never]), error: null } : { data: null, error: { message: "not found" } }),
  upload: async (path: string, bytes: Uint8Array) => ((world.files[path] = bytes), { data: { path }, error: null }),
  remove: async () => ({ data: [], error: null }),
};
vi.mock("../src/lib/supabase", async (original) => ({ ...(await original<object>()), adminClient: () => ({ storage: { from: () => bucket } }) }));

const asked: Array<{ url: string; body: Record<string, unknown> }> = [];
let answer: (body: Record<string, unknown>) => { status: number; json: unknown };
const rpc = vi.fn(async (_name: string, _args: Record<string, unknown>) => ({ data: { file_id: FILE }, error: null as null | { message: string } }));

function ctx(over: Partial<ToolContext> = {}): ToolContext {
  const project = { select: () => project, eq: () => project, maybeSingle: async () => ({ data: { id: BOARD, title: "Spring", kind: "board" }, error: null }) } as Record<string, unknown>;
  return { db: { storage: { from: () => bucket }, from: () => project, rpc }, env: {}, companyId: CO, userId: ME, timezone: "UTC", chatPictures: () => [], ...over } as never;
}
const make = (c: ToolContext, input: Record<string, unknown> = {}) =>
  pictureTools.make_picture.run(c, pictureTools.make_picture.input.parse({ description: "A mowed lawn in spring light", name: "Spring lawn", ...input })) as Promise<Record<string | symbol, unknown>>;

beforeEach(() => {
  Object.assign(world, { key: "a-key", files: {}, used: [], room: true, budget: null });
  asked.length = 0;
  rpc.mockClear();
  answer = () => ({ status: 200, json: { data: [{ b64_json: JPEG.toString("base64") }], usage: { input_tokens: 40, output_tokens: 1449 } } });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    asked.push({ url: String(url), body });
    const { status, json } = answer(body);
    return new Response(JSON.stringify(json), { status, headers: { "content-type": "application/json" } });
  });
});

describe("the mark inside the file", () => {
  it("goes in once, after the JFIF header, and leaves the picture's own bytes as they were", () => {
    const marked = markAiMade(JPEG);
    expect(saysAiMade(JPEG)).toBe(false);
    expect(saysAiMade(marked)).toBe(true);
    expect([...marked.subarray(0, 10)]).toEqual([...JPEG.subarray(0, 8), 0xff, 0xe1]);
    const length = (marked[10]! << 8) | marked[11]!;
    expect([...marked.subarray(10 + length)]).toEqual([...JPEG.subarray(8)]);
    expect(markAiMade(marked)).toBe(marked);
  });
});

describe("make_picture", () => {
  it("makes one on the company's key, says it's AI's in its name and its bytes, and counts what it cost", async () => {
    const result = await make(ctx());
    expect(asked).toHaveLength(1);
    expect(asked[0]!.url).toBe("https://api.openai.com/v1/images/generations");
    expect(asked[0]!.body).toMatchObject({ model: "gpt-image-2.6-flare", size: "1024x1024", quality: "medium", output_format: "jpeg" });
    const file = result[MADE_FILE] as { path: string; name: string; kind: string };
    expect(file).toMatchObject({ name: "Spring lawn (AI).jpg", kind: "picture", meta: { width: 1024, height: 1024 } });
    expect(file.path.startsWith(`${CO}/ai-chat/${ME}/`)).toBe(true);
    expect(saysAiMade(world.files[file.path]!)).toBe(true);
    expect(result).toMatchObject({ made_with_ai: true });
    const [who, model, , cost] = world.used[0]!;
    expect([who, model]).toEqual([{ companyId: CO, userId: ME }, "gpt-image-2.6-flare"]);
    expect(cost).toBeCloseTo(0.0437, 3);
  });

  it("asks for an older model when the key can't use the new one", async () => {
    answer = (body) => (body.model === "gpt-image-2" ? { status: 200, json: { data: [{ b64_json: JPEG.toString("base64") }] } } : { status: 404, json: { error: { code: "model_not_found" } } });
    await make(ctx(), { shape: "wide", quality: "fine" });
    expect(asked.map((a) => a.body.model)).toEqual(["gpt-image-2.6-flare", "gpt-image-2.5-flare", "gpt-image-2"]);
    // Nothing said about what it used: OpenAI's own estimate for the quality and size.
    expect(world.used[0]![3]).toBeCloseTo((1756 * 1.5 * 30) / 1_000_000, 4);
  });

  it("pays for nothing without a key, a budget or room in the hour, or outside the person's own chat", async () => {
    await expect(make(ctx({ chatPictures: undefined }))).rejects.toThrow(/own AI chat/);
    world.room = false;
    await expect(make(ctx())).rejects.toThrow(/in an hour/);
    world.budget = "Over the month's budget";
    await expect(make(ctx())).rejects.toThrow("Over the month's budget");
    world.key = null;
    await expect(make(ctx())).rejects.toThrow(/Apps → ChatGPT/);
    expect(asked).toHaveLength(0);
  });

  it("says plainly when OpenAI won't make it, and doesn't ask another model", async () => {
    answer = () => ({ status: 400, json: { error: { code: "moderation_blocked" } } });
    await expect(make(ctx())).rejects.toThrow(/wouldn't make that picture/);
    expect(asked).toHaveLength(1);
    expect(world.used).toHaveLength(0);
  });

  it("changes only a picture it made in this chat, never a photo the person sent", async () => {
    const path = `${CO}/ai-chat/${ME}/55555555-5555-4555-8555-555555555555.jpg`;
    world.files[path] = JPEG;
    const c = ctx({ chatPictures: () => [{ path, name: "Spring lawn (AI).jpg" }], chatFiles: [{ path: "x", name: "truck.jpg", type: "image/jpeg", size: 9 }] });
    await expect(make(c, { change: "truck.jpg" })).rejects.toThrow(/only pictures you made/);
    expect(asked).toHaveLength(0);
    const result = await make(c, { description: "Warm evening light", name: "Spring lawn (AI)", change: "spring lawn" });
    expect(asked[0]!.url).toBe("https://api.openai.com/v1/images/edits");
    expect(asked[0]!.body).toMatchObject({ model: "gpt-image-2.6-sunburst", images: [{ image_url: `data:image/jpeg;base64,${JPEG.toString("base64")}` }], store: false });
    expect((result[MADE_FILE] as { name: string }).name).toBe("Spring lawn (AI).jpg");
  });

  it("goes on the board with a reference for a design, and still shows when the board won't take it", async () => {
    const result = await make(ctx(), { for_board: true, project_id: BOARD, name: "Césped de primavera" });
    expect(result.picture_ref).toBe(`crewtavo:file/${FILE}`);
    const args = rpc.mock.calls[0]![1];
    expect(args.p_path).toMatch(/^pictures\/cesped-de-primavera-ai-[0-9a-f]{4}\.jpg$/);
    expect(saysAiMade(world.files[args.p_storage_path as string]!)).toBe(true);
    rpc.mockResolvedValueOnce({ data: null as never, error: { message: "That project is not there to change." } });
    const other = await make(ctx(), { project_id: BOARD });
    expect(other.picture_ref).toBeUndefined();
    expect(other.not_on_the_board).toBeTruthy();
    expect(other[MADE_FILE]).toBeTruthy();
  });
});

describe("a record's photos", () => {
  it("never take a picture made with AI, by its bytes or by its name", async () => {
    const own = (id: string) => `${CO}/ai-chat/${ME}/${id}.jpg`;
    world.files[own("a")] = markAiMade(JPEG);
    world.files[own("b")] = JPEG;
    const c = ctx({ chatFiles: [{ path: own("a"), name: "yard.jpg", type: "image/jpeg", size: 9 }, { path: own("b"), name: "Spring lawn (AI).jpg", type: "image/jpeg", size: 9 }] });
    for (const file_name of ["yard.jpg", "Spring lawn (AI).jpg"]) {
      await expect(chatFileTools.attach_chat_photo.run(c, { file_name, kind: "job", id: BOARD })).rejects.toThrow(/made with AI/);
    }
  });
});
