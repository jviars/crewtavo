/**
 * Metrics → Sales, "By salesperson" (features/metrics/MetricsPage.tsx): a salesperson's name comes
 * from the team list, which loads beside the figures. Until it has, the tab shows its loading state
 * and names nobody; "Former team member" is only for someone who isn't on the team any more.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { MetricsPage } from "../src/features/metrics/MetricsPage";

vi.mock("../src/lib/session", async (original) => ({
  ...(await original<typeof import("../src/lib/session")>()),
  useSession: () => ({ role: "owner", permissions: [], userId: "u-me", company: { id: "c1", name: "Radford Lawn Care", timezone: "America/New_York", currency: "USD", country: "US", settings: {} }, config: { features: {} } }),
}));

const quote = (salesperson_id: string, status = "approved") => ({ id: `q-${salesperson_id}-${status}`, status, total: 500, sent_at: "2026-12-02T15:00:00Z", approved_at: "2026-12-03T15:00:00Z", salesperson_id, created_by: null, lost_reason: null, client: null });
const TEAM = [{ user_id: "u-sam", role: "office", profile: { full_name: "Sam Rivera" } }];
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

/** The Sales tab with its figures in, and the team list loaded or still on its way. */
function sales(team: unknown[] | undefined) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  const page = () => renderToStaticMarkup(h(QueryClientProvider, { client }, h(MemoryRouter, { initialEntries: ["/metrics?tab=sales"] }, h(MetricsPage))));
  // The first draw says which figures the tab asks for (its range is this month, whenever this runs).
  page();
  const figures = client.getQueryCache().getAll().find((q) => q.queryKey[0] === "metrics" && q.queryKey[2] === "sales")!;
  client.setQueryData(figures.queryKey, { quotes: [quote("u-sam"), quote("u-gone")], clients: [] });
  if (team) client.setQueryData(["team", "c1", "with-subs"], team);
  return text(page());
}

describe("By salesperson, on Metrics", () => {
  it("names nobody while the team list is still loading", () => {
    const words = sales(undefined);
    expect(words).not.toContain("Former team member");
    expect(words).not.toContain("By salesperson");
    expect(words).toContain("Loading figures");
  });

  it("names each salesperson once it has, and says Former team member only of someone who isn't on the team", () => {
    const words = sales(TEAM);
    expect(words).toContain("By salesperson");
    expect(words).toContain("Sam Rivera");
    expect(words.match(/Former team member/g)).toHaveLength(1);
  });
});
