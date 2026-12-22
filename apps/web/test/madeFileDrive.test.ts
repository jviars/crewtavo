/**
 * Saving a file Tavo made (features/assistant/madeFile.ts): the database refuses a Drive file that's on
 * no record and in no folder, so Save to Drive names Company files, and only the office sees it there.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const saved = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[], asked: [] as unknown[] }));
vi.mock("@/lib/api", async (original) => ({
  ...(await original<object>()),
  supabase: () => ({ rpc: async (...args: unknown[]) => (saved.asked.push(args), { data: "root-folder", error: null }) }),
}));
vi.mock("@/lib/files", async (original) => ({ ...(await original<object>()), signedUrls: async (paths: string[]) => Object.fromEntries(paths.map((p) => [p, "data:text/plain,hello"])) }));
vi.mock("@/features/plans/plans", async (original) => ({
  ...(await original<object>()),
  uploadPlanFile: () => ({ promise: Promise.resolve("co/plans/new.pptx") }),
  recordPlanFile: async (row: Record<string, unknown>) => (saved.rows.push(row), { data: row, error: null }),
}));
const { copyIntoDrive, savesToDrive } = await import("../src/features/assistant/madeFile");

const file = { path: "co/ai-chat/me/a.pptx", name: "Season review.pptx", type: "", size: 5, kind: "slides" as const };

describe("a file Tavo made, saved to Drive", () => {
  beforeEach(() => {
    saved.rows = [];
    saved.asked = [];
  });

  it("goes in Company files, where only the office sees it", async () => {
    await copyIntoDrive("co", file, {});
    expect(saved.asked).toEqual([["drive_root", { p_company: "co" }]]);
    expect(saved.rows[0]).toMatchObject({ folder_id: "root-folder", crew_visible: false, title: "Season review", job_id: null });
  });

  it("goes on the record picked, and in no folder", async () => {
    await copyIntoDrive("co", file, { job_id: "job-1" });
    expect(saved.asked).toEqual([]);
    expect(saved.rows[0]).toMatchObject({ job_id: "job-1", folder_id: null, crew_visible: true });
  });

  it("is offered only with Drive installed, to someone who can open it", () => {
    const session = (role: string, enabled: boolean) => ({ role, company: { settings: { drive: { enabled } } } }) as never;
    expect(savesToDrive(session("owner", true))).toBe(true);
    expect(savesToDrive(session("owner", false))).toBe(false);
    expect(savesToDrive(session("crew", true))).toBe(false);
  });
});
