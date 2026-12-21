/**
 * Where the places on an answer's map are (GET /assistant/places): the visits' and properties' own
 * addresses, read as the person looking and only at their business, with the beta on.
 */
import { describe, expect, it, vi } from "vitest";
import { app } from "../src/app";
import type { Env } from "../src/env";
import { memoryClient, memoryDb } from "./fixtures/memoryDb";

const current = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("../src/lib/supabase", async (original) => ({
  ...(await original<typeof import("../src/lib/supabase")>()),
  adminClient: () => current.db,
  userClient: () => current.db,
}));

const id = (n: number) => `8c000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [COMPANY, OTHER, OWNER, LOT, VISIT, TASK, THEIRS] = [1, 2, 3, 10, 20, 21, 22].map(id) as [string, string, string, string, string, string, string];
const env: Env = {
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
  SUPABASE_SECRET_KEY: "sb_secret_test",
  APP_URL: "https://ops.example.com",
  CREWTAVO_SINGLE_COMPANY: "1",
  CREWTAVO_TAVO_BETA: "1",
};
const lot = { line1: "9 Hillcrest Ct", line2: null, city: "Boones Mill", region: "VA", postal_code: "24065", lat: 37.1, lng: -79.9 };
current.db = memoryClient(
  memoryDb({
    memberships: [{ company_id: COMPANY, user_id: OWNER, role: "owner", active: true }],
    properties: [{ id: LOT, company_id: COMPANY, client_id: id(30), ...lot }],
    visits: [
      { id: VISIT, company_id: COMPANY, scheduled_on: "2026-12-21", address: null, property: lot },
      { id: TASK, company_id: COMPANY, scheduled_on: null, address: "Supply yard, Route 40", property: null },
      { id: THEIRS, company_id: OTHER, scheduled_on: "2026-12-21", address: "1 Elsewhere", property: null },
    ],
  }),
  { sub: OWNER, role: "authenticated" },
);
const get = (query: string, on: Env = env) => app.request(`/api/assistant/places?${query}`, { headers: { Authorization: "Bearer token", "X-Company-Id": COMPANY } }, on);

describe("the places on an answer's map", () => {
  it("are the records' own addresses, with what each opens, and nobody else's", async () => {
    const res = await get(`visits=${VISIT},${TASK},${THEIRS}&properties=${LOT}`);
    expect(res.status).toBe(200);
    const { places } = (await res.json()) as { places: Array<Record<string, unknown>> };
    expect(places).toHaveLength(3);
    expect(places.find((p) => p.id === VISIT)).toMatchObject({ ...lot, text: null, href: `/schedule?date=2026-12-21&visit=${VISIT}` });
    expect(places.find((p) => p.id === TASK)).toMatchObject({ line1: null, lat: null, text: "Supply yard, Route 40", href: `/schedule?visit=${TASK}` });
    expect(places.find((p) => p.id === LOT)).toMatchObject({ ...lot, href: `/clients/${id(30)}` });
  });

  it("takes ids only, and isn't there with the beta off", async () => {
    expect((await get("visits=nonsense")).status).toBe(404);
    expect(((await (await get("visits=&properties=")).json()) as { places: unknown[] }).places).toEqual([]);
    expect((await get(`visits=${VISIT}`, { ...env, CREWTAVO_TAVO_BETA: undefined })).status).toBe(404);
  });
});
