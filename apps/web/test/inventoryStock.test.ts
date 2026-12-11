/**
 * Inventory on the phone and in its pickers: My truck with no signal (features/field/MyTruckPage),
 * where a part logged on a job comes off when it's saved before the trucks have loaded
 * (inventoryData materialSource), and a part hidden on the price list that still has stock
 * (StockDialogs partGroups, inventoryData stockLines).
 */
import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MyTruckPage } from "../src/features/field/MyTruckPage";
import { inventoryKey, materialSource, partsKey, stockLines, type OnHand, type Part, type StockLocation } from "../src/features/inventory/inventoryData";
import { partGroups } from "../src/features/inventory/StockDialogs";

vi.mock("../src/lib/session", async (original) => ({
  ...(await original<typeof import("../src/lib/session")>()),
  useSession: () => ({ role: "field_crew", permissions: [], userId: "u-tech", company: { id: "co", name: "India Plumbing", settings: { inventory_app: { enabled: true } } } }),
}));

const VAN = "0d4f6c3e-2b1a-4c5d-9e8f-7a6b5c4d3e2f";
const van: StockLocation = { id: VAN, name: "Van 1", equipment_id: "e1", active: true, notes: null, equipment: { id: "e1", kind: "truck", crew_id: "c1", crew: { id: "c1", name: "Crew one", color: null } } };
const part = (id: string, name: string, more: Partial<Part> = {}): Part => ({ id, name, unit: "ea", category: null, barcode: null, active: true, ...more });
const capacitor = part("p-cap", "Capacitor 45/5");
const valve = part("p-valve", "Ball valve", { active: false });
const onHand: OnHand[] = [
  { location_id: VAN, service_id: "p-cap", quantity: 3, last_moved_at: "2026-12-01T12:00:00Z" },
  { location_id: VAN, service_id: "p-valve", quantity: 2, last_moved_at: "2026-12-01T12:00:00Z" },
];

/** My truck as the phone draws it, with what the app has loaded so far (`known`). */
function myTruck(known: (client: QueryClient) => void = () => undefined) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  known(client);
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(MyTruckPage))));
}
const loaded = (client: QueryClient) => {
  const key = inventoryKey("co");
  client.setQueryData([...key, "mine"], VAN);
  client.setQueryData([...key, "locations"], [van]);
  client.setQueryData([...key, "on-hand", VAN], onHand);
  client.setQueryData([...key, "targets", VAN], []);
  client.setQueryData([...key, "last-counts"], new Map());
  client.setQueryData(partsKey("co"), [capacitor, valve]);
};

describe("My truck with no signal", () => {
  afterEach(() => onlineManager.setOnline(true));

  it("says it needs signal when nothing was loaded, rather than loading forever", () => {
    onlineManager.setOnline(false);
    const page = myTruck();
    expect(page).toContain("No signal");
    expect(page).toContain("once this phone has signal again");
    expect(page).not.toContain("skeleton");
  });

  it("shows what it last loaded", () => {
    onlineManager.setOnline(false);
    const page = myTruck(loaded);
    expect(page).toContain("Van 1");
    expect(page).toContain("Capacitor 45/5");
    expect(page).not.toContain("once this phone has signal again");
  });

  it("loads as before with signal", () => {
    const page = myTruck();
    expect(page).toContain("skeleton");
    expect(page).not.toContain("No signal");
  });
});

describe("where a part logged on a job comes off", () => {
  const here = <T,>(data: T) => ({ data, isFetching: false, refetch: async () => ({ data }) });
  /** Still loading: nothing yet, and `data` once it's waited for. */
  const coming = <T,>(data: T) => ({ data: undefined, isFetching: true, refetch: async () => ({ data }) });
  /** Stopped for no signal: nothing, and waiting on it would never end. */
  const stopped = { data: undefined, isFetching: false, refetch: () => new Promise<{ data: undefined }>(() => undefined) };

  it("is the person's own truck, or the place they picked", async () => {
    expect(await materialSource(null, here([van]), here<string | null>(VAN))).toBe(VAN);
    expect(await materialSource("shop", here([van]), here<string | null>(VAN))).toBe("shop");
  });

  it("waits for the trucks when it's saved before they've loaded", async () => {
    expect(await materialSource(null, coming([van]), coming<string | null>(VAN))).toBe(VAN);
    expect(await materialSource(null, here([van]), coming<string | null>(VAN))).toBe(VAN);
  });

  it("is nowhere when they said not from stock, have no truck, or there are no places", async () => {
    expect(await materialSource("", here([van]), here<string | null>(VAN))).toBeNull();
    expect(await materialSource(null, here([van]), here<string | null>(null))).toBeNull();
    expect(await materialSource(null, here([]), here<string | null>(null))).toBeNull();
  });

  it("doesn't wait on what no signal has stopped", async () => {
    expect(await materialSource(null, stopped, stopped)).toBeNull();
  });
});

describe("a part hidden on the price list that still has stock", () => {
  const gasket = part("p-gasket", "Old gasket", { active: false, category: "Parts" });
  const tape = part("p-tape", "Teflon tape", { category: "Parts" });

  it("keeps its name on the truck's list", () => {
    expect(stockLines(VAN, onHand, [], [capacitor, valve]).map((l) => [l.name, l.quantity])).toEqual([["Ball valve", 2], ["Capacitor 45/5", 3]]);
  });

  it("is offered where some of it is, and never with the rest of the price list", () => {
    const groups = partGroups([capacitor, valve, gasket, tape], { label: "On Van 1", ids: ["p-cap", "p-valve"] }, ["p-cap", "p-valve"]);
    expect(groups.map((g) => [g.label, g.parts.map((p) => p.name)])).toEqual([
      ["On Van 1", ["Capacitor 45/5", "Ball valve"]],
      ["Parts", ["Teflon tape"]],
    ]);
    // In stock somewhere else: still offered, to bring it over or count it here.
    expect(partGroups([valve, tape], undefined, ["p-valve"]).map((g) => g.parts.map((p) => p.name))).toEqual([["Ball valve"], ["Teflon tape"]]);
  });
});
