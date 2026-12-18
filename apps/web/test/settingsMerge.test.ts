/**
 * Every screen that changes the company's settings saves only its own, merged into the ones saved
 * (public.merge_company_settings, tested in supabase/tests/company_settings_merge_test.sql), so a
 * page open since before a newer change (a weather rule, an app turned on), or someone else saving
 * another setting at the same moment, doesn't undo it.
 */
import { chatAliases, chatModelsAllowed } from "@crewtavo/core/assistantChat";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { dismissBucketTip, saveFileSettings } from "../src/features/settings/storage";
import { mergeSettings } from "../src/lib/companySettings";

const source = (file: string) => readFileSync(fileURLToPath(new URL(`../src/features/settings/${file}`, import.meta.url)), "utf8");

/**
 * The company's row, saved the way merge_company_settings saves (as last defined, in
 * 20261123100100_prices_and_settings_for_the_office.sql): each key given replaces the one saved,
 * except an object given for an object saved, whose keys are merged in. Writing the companies table
 * any other way fails the test.
 */
const db = vi.hoisted(() => ({ settings: {} as Record<string, unknown>, calls: [] as Array<{ fn: string; args: Record<string, unknown> }> }));
vi.mock("../src/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/api")>()),
  supabase: () => ({
    rpc: async (fn: string, args: Record<string, unknown>) => {
      db.calls.push({ fn, args });
      if (fn === "company_settings") return { data: structuredClone(db.settings), error: null };
      if (fn !== "merge_company_settings") throw new Error(`Not expected here: ${fn}`);
      const isObject = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
      const given = args.p_settings as Record<string, unknown>;
      for (const [key, value] of Object.entries(JSON.parse(JSON.stringify(given)) as Record<string, unknown>)) {
        db.settings[key] = isObject(value) && isObject(db.settings[key]) ? { ...db.settings[key], ...value } : value;
      }
      return { data: null, error: null };
    },
    from: (table: string) => {
      throw new Error(`Wrote ${table} directly`);
    },
  }),
}));

beforeEach(() => {
  db.calls.length = 0;
});

describe("saving company settings", () => {
  it("merges the screen's own keys instead of writing back the whole settings it loaded", () => {
    for (const file of ["CompanySettings.tsx", "ScheduleSettings.tsx"]) {
      const code = source(file);
      expect(code, file).toContain(`rpc("merge_company_settings", { p_company: company.id, p_settings:`);
      expect(code, file).not.toMatch(/\.\.\.previous\b/);
      expect(code, file).not.toMatch(/from\("companies"\)\s*\.update\(\{[^}]*settings:/);
    }
  });

  it("is done nowhere by writing back the whole of the settings a screen loaded", () => {
    const src = fileURLToPath(new URL("../src", import.meta.url));
    const files: string[] = [];
    const walk = (dir: string) => readdirSync(dir).forEach((name) => (statSync(join(dir, name)).isDirectory() ? walk(join(dir, name)) : /\.tsx?$/.test(name) && files.push(join(dir, name))));
    walk(src);
    const writers = files.filter((file) => /from\("companies"\)\s*\.update\(\{[^}]*\bsettings\b/.test(readFileSync(file, "utf8")));
    expect(writers.map((file) => file.slice(src.length + 1))).toEqual([]);
  });

  it("sends only what was given", async () => {
    await mergeSettings("co-1", { maps: { default_imagery: "esri" } });
    expect(db.calls).toEqual([{ fn: "merge_company_settings", args: { p_company: "co-1", p_settings: { maps: { default_imagery: "esri" } } } }]);
  });

  it("keeps a change to how photos are kept and a bucket suggestion put aside at the same time, and every other setting", async () => {
    db.settings = { files: { videos: "office" }, maps: { esri_key: "key" }, weather_rules: [{ id: "rain" }] };
    // Two people, each on a page loaded before the other saved.
    await Promise.all([saveFileSettings("co-1", { shrinkPhotos: false }), dismissBucketTip({ company: { id: "co-1" } as never, userId: "u-owner" })]);
    expect(db.calls.map((c) => c.args.p_settings)).toEqual([{ files: { shrink_photos: false } }, { bucket_tip: { dismissed_at: expect.any(String), dismissed_by: "u-owner" } }]);
    expect(db.settings).toEqual({
      files: { videos: "office", shrink_photos: false },
      maps: { esri_key: "key" },
      weather_rules: [{ id: "rain" }],
      bucket_tip: { dismissed_at: expect.any(String), dismissed_by: "u-owner" },
    });
  });

  it("clears the team's model list or names as null, which reads as none, since a merge can't take a key away", () => {
    expect(chatModelsAllowed({ models: null })).toBeNull();
    expect(chatModelsAllowed({})).toBeNull();
    expect(chatAliases({ aliases: null })).toEqual([]);
    expect(chatAliases({})).toEqual([]);
  });

  it("saves whether a one-off job is marked complete when its last visit is finished, under the name the database reads", () => {
    const code = source("CompanySettings.tsx");
    expect(code).toContain('jobs: { complete_when_visits_done: v.complete_jobs === "1" }');
    expect(code).toContain('complete_jobs: completesWhenVisitsDone(s) ? "1" : ""');
    const sql = readFileSync(fileURLToPath(new URL("../../../supabase/migrations/20261113000101_finished_jobs_ask_for_their_invoice.sql", import.meta.url)), "utf8");
    expect(sql).toContain("c.settings -> 'jobs' -> 'complete_when_visits_done'");
    // The job's page says when the database marked it, with the way back beside it.
    const page = readFileSync(fileURLToPath(new URL("../src/features/jobs/JobPage.tsx", import.meta.url)), "utf8");
    expect(page).toContain("Marked complete when its last visit was finished");
    expect(page).toContain('j.finished_by_visits_at && ["requires_invoicing", "completed"].includes(j.status)');
  });

  it("saves how the clock works beside the other clock settings, under the name the database reads", () => {
    const code = source("CompanySettings.tsx");
    expect(code).toContain('clock: { record_location: v.record_location === "1", breaks: v.breaks, mode: v.clock_mode, geofence: { mode: v.geofence_mode, radius: geofenceRadius(v.geofence_radius) } }');
    // The clock at the property beside it, off unless chosen, read back the way the phone reads it (core geofence).
    expect(code).toContain("geofence_mode: geofence(s).mode");
    expect(code).toContain("clock_mode: clockMode(s)");
    // Both choices are offered, each with its one line.
    expect(code).toContain("(Object.keys(CLOCK_MODE_LABELS) as ClockMode[]).map");
    expect(code).toContain("hint={t(CLOCK_MODE_HINTS[f.clock_mode as ClockMode])}");
    const sql = readFileSync(fileURLToPath(new URL("../../../supabase/migrations/20261113000610_whole_day_clock.sql", import.meta.url)), "utf8");
    expect(sql).toContain("c.settings -> 'clock' ->> 'mode'");
  });

  it("says under Breaks what each choice does, from the one text the tests hold to the federal rule's own words", () => {
    const code = source("CompanySettings.tsx");
    expect(code).toContain("hint={t(BREAK_PAY_HINTS[f.breaks as BreakPay])}");
    // The claim that the 20-minute cutoff "follows federal rules" is gone from the screen.
    expect(code).not.toMatch(/follows federal rules/i);
  });

  it("says by the tips switch that tips belong to the crew", () => {
    expect(source("CompanySettings.tsx")).toContain("Off: no tip choice anywhere, and no tip is charged.\")} {t(TIPS_LAW_NOTE)}");
  });

  it("says under each pay period that state daily overtime isn't worked out", () => {
    const pay = readFileSync(fileURLToPath(new URL("../src/features/timesheets/PayPeriods.tsx", import.meta.url)), "utf8");
    expect(pay).toContain("{t(STATE_OVERTIME_NOTE)}");
  });

  it("saves the workdays with the workday hours", () => {
    expect(source("CompanySettings.tsx")).toContain(`working_hours: { start: v.hours_start, end: v.hours_end, days: v.workdays.split(",").map(Number) }`);
  });
});
