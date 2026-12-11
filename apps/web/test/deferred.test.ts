/**
 * Code that downloads when first wanted (lib/deferred.tsx): the app's frame, Home and the screens
 * before the app. Downloaded once; shown straight away once it's in, with no fallback in between; a
 * failed download goes to the error screen, and shown again, it downloads again.
 */
import { createElement, Suspense } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { deferred, loadable } from "../src/lib/deferred";

const Greeting = ({ name }: { name: string }) => createElement("p", null, `Hello, ${name}`);
const shown = (component: unknown, props: object) => renderToStaticMarkup(createElement(Suspense, { fallback: createElement("i", null, "skeleton") }, createElement(component as never, props)));
// What the component throws to Suspense while it waits, to wait on it here too.
const waitedOn = (component: unknown, props: object): unknown => {
  try {
    (component as (props: object) => unknown)(props);
  } catch (thrown) {
    return thrown;
  }
  throw new Error("Didn't wait");
};

describe("a module downloaded when first wanted", () => {
  it("downloads once, however often it's asked for, and keeps what it got", async () => {
    const load = vi.fn(async () => ({ Greeting }));
    const module = loadable(load);
    expect(module.loaded).toBeUndefined();
    const [a, b] = await Promise.all([module(), module()]);
    await module();
    expect(load).toHaveBeenCalledTimes(1);
    expect(a).toBe(b);
    expect(module.loaded).toBe(a);
  });

  it("tries again after a download that failed", async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue({ Greeting });
    const module = loadable(load);
    await expect(module()).rejects.toThrow("offline");
    expect(module.loaded).toBeUndefined();
    await expect(module()).resolves.toEqual({ Greeting });
    expect(load).toHaveBeenCalledTimes(2);
  });
});

describe("a component whose code downloads when first wanted", () => {
  it("shows the fallback until its code is in, then itself, with what it was given", async () => {
    const module = loadable(async () => ({ Greeting }));
    const Deferred = deferred(module, "Greeting");
    expect(shown(Deferred, { name: "Ana" })).toBe("<i>skeleton</i>");
    await waitedOn(Deferred, { name: "Ana" });
    expect(shown(Deferred, { name: "Ana" })).toBe("<p>Hello, Ana</p>");
  });

  it("shows straight away when its code was fetched ahead", async () => {
    const module = loadable(async () => ({ Greeting }));
    await module();
    expect(shown(deferred(module, "Greeting"), { name: "Ana" })).toBe("<p>Hello, Ana</p>");
  });

  it("goes to the error screen when its code can't download, and downloads again when shown again", async () => {
    const load = vi.fn<() => Promise<{ Greeting: typeof Greeting }>>().mockRejectedValueOnce(new Error("Failed to fetch dynamically imported module")).mockResolvedValue({ Greeting });
    const module = loadable(load);
    const Deferred = deferred(module, "Greeting");
    await waitedOn(Deferred, { name: "Ana" });
    expect(() => (Deferred as (props: object) => unknown)({ name: "Ana" })).toThrow("Failed to fetch dynamically imported module");
    await waitedOn(Deferred, { name: "Ana" });
    expect(shown(Deferred, { name: "Ana" })).toBe("<p>Hello, Ana</p>");
    expect(load).toHaveBeenCalledTimes(2);
  });
});
