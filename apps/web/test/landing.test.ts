/** Where the app opens (lib/landing.ts): a crew's on My day, once; after that the Home tab is Home. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { noteOpened, opensOnMyDay } from "../src/lib/landing";

const kept = new Map<string, string>();
const as = (role: string, userId = "luis") => ({ role, userId }) as never;

beforeEach(() => {
  kept.clear();
  vi.stubGlobal("sessionStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) });
  noteOpened(null);
});
afterEach(() => vi.unstubAllGlobals());

it("opens a crew's app on My day, and Home once a screen has been up", () => {
  for (const role of ["field_crew", "crew_lead"]) {
    noteOpened(null);
    expect(opensOnMyDay(as(role))).toBe(true);
    noteOpened("luis");
    expect(opensOnMyDay(as(role))).toBe(false);
  }
});

it("leaves everyone else on Home", () => {
  for (const role of ["owner", "admin", "office", "estimator", "accountant"]) expect(opensOnMyDay(as(role)), role).toBe(false);
});

it("starts over for the next person to sign in, and for the same one after signing out", () => {
  noteOpened("luis");
  expect(opensOnMyDay(as("field_crew", "marcus"))).toBe(true);
  noteOpened(null);
  expect(opensOnMyDay(as("field_crew"))).toBe(true);
});

it("never sends anyone round in circles on a phone that keeps nothing", () => {
  vi.stubGlobal("sessionStorage", { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); }, removeItem: () => { throw new Error("denied"); } });
  expect(opensOnMyDay(as("field_crew"))).toBe(true);
  noteOpened("luis");
  expect(opensOnMyDay(as("field_crew"))).toBe(false);
});
