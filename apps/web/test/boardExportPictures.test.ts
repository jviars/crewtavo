/**
 * Exporting a board frame waits for its pictures, but never forever: drawn off-screen, a lazy
 * picture would wait for a scroll that never comes, and a broken one may never answer at all.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { settlePictures } from "../src/features/assistant/boardExportRunner";

afterEach(() => vi.useRealTimers());

/** A picture that never loads and never decodes. */
const stuck = () => ({ loading: "lazy", complete: false, addEventListener: () => undefined, decode: () => new Promise(() => undefined) });

describe("an export's pictures", () => {
  it("are loaded at once, not lazily, and given up on after a while", async () => {
    vi.useFakeTimers();
    const pictures = [stuck(), stuck()];
    let settled = false;
    void settlePictures(pictures as unknown as HTMLImageElement[], 1000).then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(999);
    expect(pictures.every((picture) => picture.loading === "eager")).toBe(true);
    await vi.advanceTimersByTimeAsync(2000);
    expect(settled).toBe(true);
  });

  it("go on as soon as they're loaded and decoded", async () => {
    const ready = { loading: "auto", complete: true, addEventListener: () => undefined, decode: () => Promise.resolve() };
    const broken = { loading: "auto", complete: true, addEventListener: () => undefined, decode: () => Promise.reject(new Error("unreadable")) };
    await expect(settlePictures([ready, broken] as unknown as HTMLImageElement[], 60_000)).resolves.toBeUndefined();
  });
});
