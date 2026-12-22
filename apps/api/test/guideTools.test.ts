/**
 * save_guide (assistant-tools/guides.ts) changes only what it's sent: publishing or tagging a guide
 * never needs its text again, a guide's pictures aren't lost without the person's say, and the team
 * roles it's for are only cleared when who it's for is.
 */
import { describe, expect, it } from "vitest";
import { guideTools } from "../src/assistant-tools/guides";
import type { ToolContext } from "../src/assistant-tools/tool";
import { memoryClient, memoryDb, type Row } from "./fixtures/memoryDb";

const GUIDE = "11111111-1111-4111-8111-111111111111";
const READ = "2026-12-01T00:00:00Z";

function guides(fields: Row = {}) {
  const world = memoryDb(
    { sop_pages: [{ id: GUIDE, company_id: "co1", title: "Mower care", body: { type: "html", html: "<p>Check the oil.</p>" }, body_html: "<p>Check the oil.</p>", body_text: "Check the oil.", status: "draft", required: false, audience: null, audience_roles: null, tags: ["mowers"], updated_at: READ, ...fields }], sop_categories: [] },
    {},
    { sop_pages: { id: "made" } },
  );
  const ctx = { db: memoryClient(world), companyId: "co1", timezone: "America/Chicago", role: "owner", permissions: [], access: null } as unknown as ToolContext;
  const save = (input: Row) => guideTools.save_guide.run(ctx, guideTools.save_guide.input.parse(input)) as Promise<Row>;
  return { guide: world.tables.sop_pages![0]!, all: world.tables.sop_pages!, save, change: (input: Row) => save({ guide_id: GUIDE, updated_at: READ, ...input }) };
}
const PICTURES = '<p>Look here:</p><img src="/a.jpg"><p>and</p><IMG src="/b.jpg">';

describe("saving a guide", () => {
  it("changes only what's sent, so publishing or tagging one doesn't need its text", async () => {
    const g = guides({ body_html: PICTURES });
    const before = { ...g.guide };
    await g.change({ status: "published" });
    await g.change({ tags: ["mowers", "spring"] });
    expect(g.guide).toEqual({ ...before, status: "published", tags: ["mowers", "spring"] });
    await expect(g.change({})).rejects.toThrow("Say what to change");
    await expect(guides().save({ guide_id: GUIDE, status: "published" })).rejects.toThrow("get_guide");
  });

  it("still needs a title and a body for a new one, which starts as a draft", async () => {
    const g = guides();
    await expect(g.save({ title: "Trailers" })).rejects.toThrow("needs a title and body_markdown");
    await expect(g.save({ body_markdown: "Hitch it." })).rejects.toThrow("needs a title and body_markdown");
    expect(g.all).toHaveLength(1);
    expect(await g.save({ title: "Trailers", body_markdown: "Hitch it." })).toEqual({ guide_id: "made", status: "draft" });
    expect(g.all[1]).toMatchObject({ title: "Trailers", body_text: "Hitch it.", company_id: "co1" });
  });

  it("doesn't drop a guide's pictures until it's told to", async () => {
    const g = guides({ body_html: PICTURES });
    await expect(g.change({ title: "New", body_markdown: "Check the oil weekly." })).rejects.toThrow("has 2 pictures");
    expect(g.guide).toMatchObject({ title: "Mower care", body_html: PICTURES });
    await g.change({ body_markdown: "Check the oil weekly.", drop_pictures: true });
    expect(g.guide.body_text).toBe("Check the oil weekly.");
  });

  it("refuses a picture written in Markdown, which would come out as a stray link, but not one shown in code", async () => {
    const g = guides();
    await expect(g.change({ body_markdown: "See ![the dipstick](https://example.com/a.jpg)" })).rejects.toThrow("Pictures can't be written");
    expect(g.guide.body_text).toBe("Check the oil.");
    await g.change({ body_markdown: "Write `![alt](url)` for a picture." });
    expect(g.guide.body_text).toContain("for a picture");
  });

  it("leaves who it's for alone unless that's sent, and says when team roles are cleared", async () => {
    const g = guides({ required: true, audience: ["field_crew"], audience_roles: ["role-1"], status: "published" });
    expect(await g.change({ required: true })).not.toHaveProperty("note");
    expect(g.guide).toMatchObject({ required: true, audience: ["field_crew"], audience_roles: ["role-1"] });
    expect((await g.change({ audience: ["office"] })).note).toContain("team roles");
    expect(g.guide).toMatchObject({ audience: ["office"], audience_roles: null });
    expect(await g.change({ audience: [] })).not.toHaveProperty("note");
    expect(g.guide.audience).toBeNull();
  });

  it("doesn't make an empty guide required reading, going by the text it has when none is sent", async () => {
    const empty = guides({ body_html: "", body_text: "", status: "published" });
    await expect(empty.change({ required: true })).rejects.toThrow("Add some content");
    const draft = guides({ body_html: "", body_text: "", required: true });
    await expect(draft.change({ status: "published" })).rejects.toThrow("Add some content");
    const picture = guides({ body_html: '<img src="/a.jpg">', body_text: "", status: "published" });
    await picture.change({ required: true });
    expect(picture.guide.required).toBe(true);
  });
});
