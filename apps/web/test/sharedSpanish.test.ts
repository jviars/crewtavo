/**
 * Chunk 2e, the web side: the sentences these helpers hand the office's screens, in Spanish when
 * someone uses it and exactly as before in English.
 */
import { setLanguageChoice, setLocale } from "@crewtavo/core/i18n";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { afterEach, describe, expect, it } from "vitest";
import { groupPhotos, markedWords } from "../src/features/files/PhotosCard";
import { payStatusLine } from "../src/features/subs/pay";
import { timeZoneLabel } from "../src/lib/format";

afterEach(() => {
  setLanguageChoice(false);
  setLocale("en");
});
installSpanish();

const base = { status: "paid", subcontractor_id: "s1", earned_on: "2026-10-20", paid_at: "2026-10-25T15:00:00Z", paid_amount: 1500, method: "ach", reference: "1234", pay_period_id: null };

describe("English", () => {
  it("is as it was", () => {
    expect(markedWords(1, 0)).toBe("1 photo marked OK to share");
    expect(markedWords(3, 2)).toBe("3 photos marked OK to share. 2 photos can't be posted, so they were left as they are");
    expect(timeZoneLabel("America/New_York")).toBe("America/New York");
    expect(payStatusLine({ ...base, status: "offered" }, "America/Chicago")).toBe("Waiting for their answer.");
    expect(payStatusLine({ ...base, status: "done" }, "America/Chicago")).toBe("Work done Oct 20, 2026. Owed.");
    expect(payStatusLine({ ...base, status: "cancelled" }, "America/Chicago")).toBe("Cancelled.");
    expect(payStatusLine({ ...base, status: "paid" }, "America/Chicago")).toBe("Paid $1,500.00 on Oct 25, 2026 (Bank transfer · 1234).");
  });
});

describe("Spanish", () => {
  it("says the pay line, the photo counts and the time zones whole", () => {
    setLanguageChoice(true);
    setLocale("es");
    expect(payStatusLine({ ...base, status: "offered" }, "America/Chicago")).toBe("Esperando su respuesta.");
    expect(payStatusLine({ ...base, status: "cancelled" }, "America/Chicago")).toBe("Cancelado.");
    expect(payStatusLine({ ...base, status: "paid" }, "America/Chicago")).toContain("Transferencia bancaria · 1234");
    expect(markedWords(1, 0)).toBe("1 foto marcada como lista para compartir");
    expect(markedWords(3, 1)).toBe("3 fotos marcadas como listas para compartir. 1 foto no se puede publicar, así que se dejó como estaba");
    expect(groupPhotos([{ id: "p", visit_id: null, owner_type: "quote", job_id: null, job_number: null, visit_on: null } as never])[0]!.title).toBe("De la cotización");
    expect(timeZoneLabel("America/New_York", "es")).toMatch(/^America\/New York \(.+\)$/);
  });
});
