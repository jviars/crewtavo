/**
 * Parts used on a job, told to Tavo (assistant-tools/inventory.ts change_stock with kind used): they
 * go on the job's materials and come off the right truck once, by the database's own trigger; and
 * adding and taking off, as before, still goes through the stock function.
 */
import { LEVEL_PERMISSIONS, type Role } from "@crewtavo/core";
import { beforeEach, describe, expect, it } from "vitest";
import { inventoryTools } from "../src/assistant-tools/inventory";
import { cappedClient } from "./fixtures/cappedDb";
import { memoryDb, type MemoryDb, type Row } from "./fixtures/memoryDb";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [JOB, VAN, SHOP, MULCH, SEED, ME] = [1, 2, 3, 4, 5, 6].map(id) as [string, string, string, string, string, string];
let db: MemoryDb;
const ctx = (role: Role = "owner", over: Row = {}) => ({ db: cappedClient(() => db), env: {}, userId: ME, companyId: "co1", timezone: "America/New_York", role, permissions: LEVEL_PERMISSIONS[role], access: null, ...over }) as never;
const change = async (args: Row, c = ctx()) => (await inventoryTools.change_stock.run(c, inventoryTools.change_stock.input.parse(args))) as Row;
const pin = (args: Row, c = ctx()) => inventoryTools.change_stock.pin!(c, inventoryTools.change_stock.input.parse(args));
const logged = () => db.tables.job_materials!;
const LEE = { kind: "used", job_id: JOB, parts: [{ part: "mulch", quantity: 3 }, { part: "Grass seed", quantity: 2 }] };

beforeEach(() => {
  db = memoryDb({ jobs: [{ id: JOB, company_id: "co1", number: 12, title: "Lee yard" }], stock_locations: [{ id: VAN, company_id: "co1", name: "Van 1", active: true }, { id: SHOP, company_id: "co1", name: "Shop", active: true }], job_materials: [] });
  db.rpc.material_choices = () => [{ id: MULCH, name: "Brown mulch", unit: "yd³" }, { id: SEED, name: "Grass seed", unit: "bag" }];
  db.rpc.my_stock_location = () => VAN;
  db.rpc.change_stock = () => 1;
});

describe("change_stock with a job", () => {
  it("logs them on the job from the person's own truck, and never takes them off a second time", async () => {
    db.tables.job_materials = [{ id: "m0", company_id: "co1", job_id: JOB, name: "Brown mulch", quantity: 1.5, unit: "CY" }];
    expect(await pin(LEE)).toEqual({ location: "Van 1" });
    const done = await change(LEE, ctx("field_crew"));
    expect(done).toMatchObject({ logged_on_job: { number: 12 }, taken_off: "Van 1", parts: [{ name: "Brown mulch", quantity: 3, unit: "yd³", from_stock: true, used_on_job_so_far: 4.5 }, { name: "Grass seed", used_on_job_so_far: 2 }] });
    expect(logged().slice(1)).toEqual([
      expect.objectContaining({ company_id: "co1", job_id: JOB, service_id: MULCH, from_location_id: VAN, name: "Brown mulch", quantity: 3, unit: "yd³", logged_by: ME }),
      expect.objectContaining({ service_id: SEED, from_location_id: VAN, quantity: 2, unit: "bag" }),
    ]);
    expect(db.rpcs.some((r) => r.fn === "change_stock")).toBe(false);
  });

  it("takes them off the place named, or none where there's no truck of theirs, and says so", async () => {
    expect(await change({ ...LEE, location: "shop" })).toMatchObject({ taken_off: "Shop" });
    db.rpc.my_stock_location = () => null;
    expect(await change(LEE)).toMatchObject({ taken_off: null, note: expect.stringContaining("came off no truck") });
    // A business with no trucks or shop keeps no stock: nothing to say about one.
    db.tables.stock_locations = [];
    expect(await change(LEE)).not.toHaveProperty("note");
    expect(logged().map((m) => m.from_location_id)).toEqual([SHOP, SHOP, null, null, null, null]);
  });

  it("logs something off the price list by its name when its unit is said, and holds a part to its own unit", async () => {
    const parts = [{ part: "River rock", quantity: 2, unit: "ton" }, { part: "Brown mulch", quantity: 1, unit: "cubic yards" }];
    expect(await change({ ...LEE, parts })).toMatchObject({ parts: [{ name: "River rock", from_stock: false }, { name: "Brown mulch", from_stock: true }] });
    expect(logged()[0]).toMatchObject({ service_id: null, from_location_id: null, unit: "ton" });
    await expect(change({ ...LEE, parts: [{ part: "River rock", quantity: 2 }] })).rejects.toThrow(/Give its unit/);
    await expect(change({ ...LEE, parts: [{ part: "Brown mulch", quantity: 2, unit: "bag" }] })).rejects.toThrow(/counted in yd³, not bag/);
    expect(logged()).toHaveLength(2);
  });

  it("the same call run again logs nothing more", async () => {
    const c = ctx("owner", { chatProject: { chatId: "c", answerId: "a", callId: "c1" } });
    await change(LEE, c);
    expect(await change(LEE, c)).toMatchObject({ parts: [{ used_on_job_so_far: 3 }, { used_on_job_so_far: 2 }] });
    expect(logged()).toHaveLength(2);
  });

  it("asks for what's missing, plainly, and changes nothing", async () => {
    await expect(change({ ...LEE, job_id: undefined })).rejects.toThrow(/which job/);
    await expect(change({ ...LEE, job_id: id(77) })).rejects.toThrow(/That job not found/);
    await expect(change({ ...LEE, kind: "removed", location: "Shop" })).rejects.toThrow(/kind used/);
    await expect(change({ kind: "received", parts: LEE.parts })).rejects.toThrow(/which truck/);
    expect(logged()).toEqual([]);
    expect(db.rpcs.some((r) => r.fn === "change_stock")).toBe(false);
  });

  it("an old call, with a place and no job, does what it did", async () => {
    const old = { location: "Van 1", kind: "removed", parts: [{ part: "Grass seed", quantity: 1 }], note: "Torn" };
    expect(await pin(old)).toEqual({});
    expect(await change(old)).toEqual({ removed: 1, location: "Van 1", parts: [{ name: "Grass seed", quantity: 1, unit: "bag" }] });
    expect(db.rpcs.at(-1)).toEqual({ fn: "change_stock", args: { p_location: VAN, p_kind: "removed", p_items: [{ service_id: SEED, quantity: 1 }], p_note: "Torn" } });
    expect(logged()).toEqual([]);
  });

  it("list_stock says what a job has used, with no costs", async () => {
    await change(LEE);
    await change({ ...LEE, parts: [{ part: "Grass seed", quantity: 1 }] });
    expect(await inventoryTools.list_stock.run(ctx("field_crew"), inventoryTools.list_stock.input.parse({ job_id: JOB }))).toEqual({
      job: { id: JOB, company_id: "co1", number: 12, title: "Lee yard" },
      used: [{ name: "Brown mulch", quantity: 3, unit: "yd³", times_logged: 1 }, { name: "Grass seed", quantity: 3, unit: "bag", times_logged: 2 }],
    });
  });
});
