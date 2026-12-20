/**
 * "Reset this client's links" on a client's page (features/clients/resetLinks.ts): the office sees
 * it, it says what it does in one sentence before it does it, and it asks the server.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";
import { describe, expect, it } from "vitest";
import { RESET_LINKS_BODY, RESET_LINKS_LABEL, RESET_LINKS_NOTE, resetLinksPath } from "../src/features/clients/resetLinks";

const page = readFileSync(fileURLToPath(new URL("../src/features/clients/ClientPage.tsx", import.meta.url)), "utf8");

describe("resetting a client's links from their page", () => {
  it("is in the client's menu for the office only, with the risky ones before Delete, saying what it breaks", () => {
    expect(RESET_LINKS_LABEL).toBe("Reset this client's links");
    expect(RESET_LINKS_NOTE).toBe("Links already sent stop working");
    const merge = page.indexOf('label: t("Merge into another client")');
    const reset = page.indexOf("{ label: t(RESET_LINKS_LABEL), description: t(RESET_LINKS_NOTE), icon: \"refresh\", onSelect: resetClientLinks, hidden: !isOffice }");
    expect(merge).toBeGreaterThan(-1);
    expect(reset).toBeGreaterThan(merge);
    expect(page.indexOf('label: t("Delete client")')).toBeGreaterThan(reset);
    expect(page).toContain('const isOffice = hasRole(session, "admin", "office");');
  });

  it("says what it does in one sentence, and waits for a yes", () => {
    expect(RESET_LINKS_BODY.match(/[.!?](\s|$)/g)).toHaveLength(1);
    expect(RESET_LINKS_BODY).toMatch(/quote, invoice and Client Hub link/);
    expect(RESET_LINKS_BODY).toMatch(/stops opening/);
    expect(page).toContain("if (await confirm({ title: t(\"Reset {name}'s links?\", { name: c.display_name }), body: t(RESET_LINKS_BODY), confirmLabel: t(\"Reset links\"), danger: true })) resetLinks.mutate();");
  });

  it("asks the server, which ends the links and notes it on the timeline", () => {
    expect(resetLinksPath("c1")).toBe("/clients/c1/links/reset");
    expect(page).toContain("api.post<{ reset_at: string }>(resetLinksPath(id))");
    expect(page).toContain('queryClient.invalidateQueries({ queryKey: ["client", id, "messages"] })');
  });
});
