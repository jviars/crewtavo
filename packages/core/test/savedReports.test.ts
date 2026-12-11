import { describe, expect, it } from "vitest";
import { fileSlug, mayReceiveReport, memberPermissions, periodWords, reportCsv, reportPeriod, scheduleWords } from "../src";

const member = (role: "owner" | "admin" | "office" | "estimator" | "field_crew", custom?: string[]) => ({ role, permissions: memberPermissions(role, custom ?? null) });

describe("saved reports", () => {
  it("cover the 7 days before a weekly send, and the month before a monthly one", () => {
    expect(reportPeriod("weekly", "2026-12-14")).toEqual({ from: "2026-12-07", to: "2026-12-13" });
    expect(reportPeriod("weekly", "2027-01-03")).toEqual({ from: "2026-12-27", to: "2027-01-02" });
    expect(reportPeriod("monthly", "2027-01-01")).toEqual({ from: "2026-12-01", to: "2026-12-31" });
    expect(reportPeriod("monthly", "2028-03-15")).toEqual({ from: "2028-02-01", to: "2028-02-29" });
    expect(periodWords("weekly")).toBe("the 7 days before it's sent");
    expect(periodWords("none")).toBeNull();
  });

  it("say when they're sent", () => {
    expect(scheduleWords("weekly", 1)).toBe("Every Monday at 7am");
    expect(scheduleWords("weekly", 7)).toBe("Every Sunday at 7am");
    expect(scheduleWords("monthly", 1)).toBe("On the 1st of each month at 7am");
    expect(scheduleWords("monthly", 22)).toBe("On the 22nd of each month at 7am");
    expect(scheduleWords("monthly", 13)).toBe("On the 13th of each month at 7am");
    expect(scheduleWords("none", 1)).toBeNull();
  });

  it("go only to people who can open Metrics, and the whole team's scorecards only to owners and admins", () => {
    expect(mayReceiveReport(member("owner"), "scorecards")).toEqual({ ok: true });
    expect(mayReceiveReport(member("office"), "sales")).toEqual({ ok: true });
    expect(mayReceiveReport(member("office"), "scorecards")).toEqual({ ok: false, reason: "Only owners and admins compare the whole team's scorecards." });
    expect(mayReceiveReport(member("office"), "scorecards", { person: "u1" })).toEqual({ ok: true });
    expect(mayReceiveReport(member("office", ["sales", "invoices"]), "sales")).toEqual({ ok: false, reason: "They can't open Metrics." });
    expect(mayReceiveReport(member("estimator"), "sales")).toEqual({ ok: false, reason: "They can't open Metrics." });
    expect(mayReceiveReport(member("field_crew"), "work")).toEqual({ ok: false, reason: "They can't open Metrics." });
    expect(mayReceiveReport({ ...member("owner"), active: false }, "work")).toEqual({ ok: false, reason: "They're no longer on the team." });
  });

  it("write CSV a spreadsheet reads safely", () => {
    const csv = reportCsv([{ name: 'Ann "A" Lee', note: "=HYPERLINK(1)", n: -250.5, empty: null }, { name: "Ben, Jr.", note: "-x", n: 3, empty: undefined }], [
      { key: "name", label: "Name" },
      { key: "note", label: "Note" },
      { key: "n", label: "Amount" },
      { key: "empty", label: "Empty" },
    ]);
    expect(csv).toBe('Name,Note,Amount,Empty\r\n"Ann ""A"" Lee",\'=HYPERLINK(1),-250.5,\r\n"Ben, Jr.",\'-x,3,');
  });

  it("name files plainly", () => {
    expect(fileSlug("Weekly sales")).toBe("weekly-sales");
    expect(fileSlug("  Équipe / Été 2026! ")).toBe("equipe-ete-2026");
    expect(fileSlug("***")).toBe("report");
  });
});
