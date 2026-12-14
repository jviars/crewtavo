import { describe, expect, it } from "vitest";
import { bugReportUrl, deviceName, translationReportUrl } from "../src/lib/problemReport";

const CHROME_WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const SAFARI_IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";

const fields = (url: string) => Object.fromEntries(new URL(url).searchParams);

describe("reporting a problem on GitHub", () => {
  it("names the browser and the device in a few words", () => {
    expect(deviceName(CHROME_WINDOWS)).toBe("Chrome on Windows");
    expect(deviceName(SAFARI_IPHONE)).toBe("Safari on iPhone");
    expect(deviceName("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0")).toBe("Edge on Mac");
    expect(deviceName("curl/8.0")).toBe("");
  });

  it("from Help, fills in the version and the device", () => {
    const url = bugReportUrl({ version: "0.5.75" }, CHROME_WINDOWS);
    expect(url.startsWith("https://github.com/jviars/crewtavo/issues/new?")).toBe(true);
    expect(fields(url)).toEqual({ template: "bug_report.yml", version: "0.5.75", device: "Chrome on Windows" });
  });

  it("from the error screen, fills in what it said, with the screen's ids and personal details taken out", () => {
    const url = bugReportUrl(
      {
        version: "0.5.75",
        pathname: "/clients/8b3e6c1d-2f4a-4b5c-9d6e-7f8a9b0c1d2e",
        error: "TypeError: can't read 'name' of undefined (helen@example.com, 540-555-0199, /hub/eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc)",
        at: new Date("2026-12-10T15:04:05Z"),
      },
      SAFARI_IPHONE,
    );
    const f = fields(url);
    expect(f.title).toBe("Something went wrong on /clients/:id");
    expect(f.what).toContain('Crewtavo showed "Something went wrong" on the /clients/:id screen.');
    expect(f.logs).toContain("Screen: /clients/:id");
    expect(f.logs).toContain("Time: 2026-12-10T15:04:05.000Z");
    expect(f.logs).toContain("TypeError: can't read 'name' of undefined");
    for (const secret of ["helen@example.com", "540-555-0199", "eyJhbGci", "8b3e6c1d"]) expect(url).not.toContain(encodeURIComponent(secret).slice(0, 8));
    expect(f.device).toBe("Safari on iPhone");
  });

  it("keeps a long error short enough for GitHub's address", () => {
    const url = bugReportUrl({ pathname: "/jobs", error: "x".repeat(10_000) }, CHROME_WINDOWS);
    expect(fields(url).logs!.length).toBeLessThanOrEqual(3010);
    expect(url.length).toBeLessThan(8000);
  });
});

describe("reporting a Spanish translation problem", () => {
  it("opens GitHub's Spanish translation form with the screen filled in and its ids taken out", () => {
    const url = new URL(translationReportUrl("/quotes/3f2a9c1e-1111-4222-8333-444455556666", "0.5.80"));
    expect(`${url.origin}${url.pathname}`).toBe("https://github.com/jviars/crewtavo/issues/new");
    expect(url.searchParams.get("template")).toBe("translation.yml");
    expect(url.searchParams.get("screen")).toBe("/quotes/:id");
    expect(url.searchParams.get("title")).toBe("Spanish: /quotes/:id");
    expect(url.searchParams.get("version")).toBe("0.5.80");
    expect(new URL(translationReportUrl()).searchParams.get("title")).toBe("Spanish: a screen");
  });
});
