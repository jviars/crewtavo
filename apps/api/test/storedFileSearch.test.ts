/** search_files a page at a time (assistant-tools/storedFiles.ts): it says how many match and where the rest start, as far as the database's search goes. */
import { describe, expect, it } from "vitest";
import type { Env } from "../src/env";
import { storedFileTools } from "../src/assistant-tools/storedFiles";
import type { ToolContext } from "../src/assistant-tools/tool";
import { memoryClient, memoryDb, type Row } from "./fixtures/memoryDb";

/** Stored files that match, best first; the database gives 25 of them at most, as public.search_files does. */
function drive(matching: number) {
  const world = memoryDb({ companies: [{ id: "co1", settings: { drive: { enabled: true } } }] });
  const hits = Array.from({ length: matching }, (_, i) => ({ id: `f${i + 1}`, title: `Permit ${i + 1}`, file_name: `permit-${i + 1}.pdf`, content_type: "application/pdf", size_bytes: 1000, updated_at: "2026-12-02T15:00:00Z", read: true, snippet: null }));
  world.rpc.search_files = (args) => hits.slice(0, Math.min(args.p_limit, 25));
  const ctx = { db: memoryClient(world), env: { CREWTAVO_TAVO_BETA: "1" } as Env, userId: "u1", companyId: "co1", timezone: "America/Chicago", role: "owner", permissions: [], access: null, origin: "http://localhost" } as unknown as ToolContext;
  const search = async (input: Row = {}) => (await storedFileTools.search_files.run(ctx, storedFileTools.search_files.input.parse({ query: "permit", ...input }))) as Row;
  return { world, search };
}

describe("searching stored files a page at a time", () => {
  it("says how many match and gives each of them once", async () => {
    const { search, world } = drive(19);
    const seen: string[] = [];
    for (let offset: number | undefined = 0; offset !== undefined; ) {
      const page: Row = await search({ offset });
      expect(page.total).toBe(19);
      seen.push(...page.files.map((f: Row) => f.id));
      offset = page.next_offset;
    }
    expect(seen).toEqual(Array.from({ length: 19 }, (_, i) => `f${i + 1}`));
    // Counted only when there may be more than were asked for.
    expect(world.rpcs.map((r) => r.args.p_limit)).toEqual([8, 25, 16, 25, 24]);
  });

  it("says there may be more where the search stops, instead of looking complete", async () => {
    const { search } = drive(60);
    expect(await search()).toMatchObject({ total: "25 or more", next_offset: 8 });
    const last = await search({ offset: 16, limit: 10 });
    expect(last.files.map((f: Row) => f.id)).toEqual(["f17", "f18", "f19", "f20", "f21", "f22", "f23", "f24", "f25"]);
    expect(last).not.toHaveProperty("next_offset");
    expect(last.note).toContain("only the first 25");
  });

  it("says nothing of more when there's none, or when it's asked past the end", async () => {
    const { search } = drive(3);
    const all = await search();
    expect(all).toMatchObject({ total: 3 });
    expect(all).not.toHaveProperty("next_offset");
    expect(all).not.toHaveProperty("note");
    expect(await search({ offset: 10 })).toMatchObject({ files: [], total: 3, note: "There's nothing after file 3." });
  });
});
