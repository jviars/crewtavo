/**
 * Push on this phone (lib/push.ts): on by default for whoever is signed in once notifications are
 * allowed, saved to the server again each time the app opens, kept off for someone who turned it
 * off here, and stopped when someone signs out on purpose. The browser and the server are stand-ins.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const post = vi.fn(async (_path: string, _body?: unknown) => ({}));
const get = vi.fn(async (_path: string) => ({ publicKey: "BPublicKey" }));
vi.mock("../src/lib/api", () => ({ api: { get: (path: string) => get(path), post: (path: string, body?: unknown) => post(path, body) } }));

interface FakeSubscription {
  endpoint: string;
  toJSON: () => { endpoint: string; keys: { p256dh: string; auth: string } };
  unsubscribe: ReturnType<typeof vi.fn>;
}

/** A browser that can push, with notifications in the state given and maybe a subscription already. */
function browser({ permission = "granted", subscribed = null as string | null } = {}) {
  let current: FakeSubscription | null = null;
  const make = (endpoint: string): FakeSubscription => {
    const subscription: FakeSubscription = {
      endpoint,
      toJSON: () => ({ endpoint, keys: { p256dh: "p256dh-key", auth: "auth-key" } }),
      unsubscribe: vi.fn(async () => {
        if (current === subscription) current = null;
        return true;
      }),
    };
    return subscription;
  };
  if (subscribed) current = make(subscribed);
  const pushManager = {
    getSubscription: vi.fn(async () => current),
    subscribe: vi.fn(async () => (current ??= make("https://push.example/new"))),
  };
  const registration = { pushManager };
  const notification = { permission, requestPermission: vi.fn(async () => notification.permission) };
  const saved = new Map<string, string>();
  vi.stubGlobal("Notification", notification);
  vi.stubGlobal("window", { PushManager: class {}, Notification: notification, matchMedia: () => ({ matches: true }) });
  vi.stubGlobal("navigator", {
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 27_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Mobile/15E148 Safari/604.1",
    platform: "iPhone",
    maxTouchPoints: 5,
    serviceWorker: { getRegistration: vi.fn(async () => registration), register: vi.fn(async () => registration), ready: Promise.resolve(registration) },
  });
  vi.stubGlobal("localStorage", { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => void saved.set(k, v), removeItem: (k: string) => void saved.delete(k) });
  return { pushManager, notification, current: () => current };
}

const savedEndpoints = () => post.mock.calls.filter(([path]) => path === "/push/subscriptions").map(([, body]) => (body as { endpoint: string }).endpoint);

async function fresh() {
  vi.resetModules();
  return import("../src/lib/push");
}

beforeEach(() => {
  post.mockClear();
  get.mockClear();
});
afterEach(() => vi.unstubAllGlobals());

describe("push on this phone", () => {
  it("with notifications allowed, is turned on for whoever is signed in, with nothing to tap", async () => {
    const phone = browser({ permission: "granted" });
    const push = await fresh();
    await push.keepPushOn("cal");
    expect(phone.pushManager.subscribe).toHaveBeenCalledWith({ userVisibleOnly: true, applicationServerKey: expect.any(Uint8Array) });
    expect(savedEndpoints()).toEqual(["https://push.example/new"]);
    expect(await push.pushState()).toBe("on");
  });

  it("is saved to the server again each time the app opens, so a device someone else took over, or the browser replaced, comes back", async () => {
    const phone = browser({ subscribed: "https://push.example/phone" });
    const push = await fresh();
    await push.keepPushOn("cal");
    await push.keepPushOn("cal");
    expect(savedEndpoints()).toEqual(["https://push.example/phone", "https://push.example/phone"]);
    expect(phone.pushManager.subscribe).not.toHaveBeenCalled();
  });

  it("stays off for someone who turned it off on this phone, and someone else's stop showing to them; another person isn't bound by it", async () => {
    const phone = browser({ subscribed: "https://push.example/phone" });
    const push = await fresh();
    await push.disablePush("cal");
    expect(post).toHaveBeenCalledWith("/push/unsubscribe", { endpoint: "https://push.example/phone" });
    expect(phone.current()).toBeNull();

    // Dee had it on here, and Cal signs in after her without her signing out.
    await push.keepPushOn("dee");
    expect(savedEndpoints()).toEqual(["https://push.example/new"]);
    post.mockClear();
    await push.keepPushOn("cal");
    expect(savedEndpoints()).toEqual([]);
    expect(phone.current()).toBeNull();
    expect(push.pushOffered("cal")).toBe(false);

    // Turned on again from Settings, it's on by default for Cal again.
    await push.enablePush("cal");
    post.mockClear();
    await push.keepPushOn("cal");
    expect(savedEndpoints()).toEqual(["https://push.example/new"]);
  });

  it("asks nothing by itself before notifications are allowed: the card asks, until it's put away", async () => {
    const phone = browser({ permission: "default" });
    const push = await fresh();
    await push.keepPushOn("cal");
    expect(phone.pushManager.subscribe).not.toHaveBeenCalled();
    expect(phone.notification.requestPermission).not.toHaveBeenCalled();
    expect(push.pushOffered("cal")).toBe(true);
    push.dismissPushCard();
    expect(push.pushOffered("cal")).toBe(false);
  });

  it("isn't offered where notifications are blocked, or in Safari on an iPhone (only the Home Screen app can have them)", async () => {
    browser({ permission: "denied" });
    let push = await fresh();
    expect(push.pushOffered("cal")).toBe(false);

    browser();
    vi.stubGlobal("window", { matchMedia: () => ({ matches: false }), navigator });
    push = await fresh();
    expect(push.pushOffered("cal")).toBe(false);
    expect(await push.pushState()).toBe("needs-install");
  });

  it("the card's tap allows notifications and turns push on", async () => {
    const phone = browser({ permission: "default" });
    phone.notification.requestPermission.mockImplementation(async () => (phone.notification.permission = "granted"));
    const push = await fresh();
    await push.enablePush("cal");
    expect(savedEndpoints()).toEqual(["https://push.example/new"]);
    expect(push.pushOffered("cal")).toBe(false);
  });

  it("says where to look when the browser allows notifications but won't sign the device up, in place of its own error", async () => {
    const mac = browser({ permission: "default" });
    mac.notification.requestPermission.mockImplementation(async () => (mac.notification.permission = "granted"));
    const refusal = new DOMException("Registration failed - push service error", "AbortError");
    mac.pushManager.subscribe.mockRejectedValue(refusal);
    const push = await fresh();
    const failed = await push.enablePush("cal").catch((e: unknown) => e as Error);
    expect(failed).toBeInstanceOf(Error);
    expect(failed?.message).toBe("This browser couldn't turn on notifications. Its privacy settings may be blocking them.");
    expect(failed?.cause).toBe(refusal);
    const { errorMessage } = await import("../src/lib/errors");
    expect(errorMessage(failed)).toBe(failed?.message);
    expect(savedEndpoints()).toEqual([]);
  });

  it("stops on this phone when someone signs out on purpose, with no signal needed", async () => {
    const phone = browser({ subscribed: "https://push.example/phone" });
    post.mockRejectedValue(new TypeError("Failed to fetch"));
    const push = await fresh();
    await push.stopPushHere();
    expect(phone.current()).toBeNull();
    post.mockReset();
    post.mockResolvedValue({});
  });
});
