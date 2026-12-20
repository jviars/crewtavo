/**
 * The service worker (public/sw.js) and push notifications on this device. Push works in Chrome,
 * Edge, Firefox and Safari; on an iPhone, only after Crewtavo is added to the Home Screen.
 */
import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { api } from "./api";
import { isIos, isStandalone } from "./install";
import { msg, t } from "@/lib/i18n";

const fromBase64Url = (text: string) => {
  const b64 = text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4);
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
};

/** Register the worker. Production builds also keep the app on the phone for when there's no signal. */
export function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  const offline = import.meta.env.PROD;
  navigator.serviceWorker
    .register(offline ? "/sw.js?cache=1" : "/sw.js")
    .then(async (registration) => {
      if (!offline) return;
      await navigator.serviceWorker.ready;
      // Save every app file loaded so far, now and again once the other screens have downloaded.
      const send = () => {
        const urls = performance.getEntriesByType("resource").map((e) => e.name).filter((u) => new URL(u).pathname.startsWith("/assets/"));
        (registration.active ?? navigator.serviceWorker.controller)?.postMessage({ type: "cache-assets", urls });
      };
      send();
      setTimeout(send, 15_000);
    })
    .catch(() => undefined);
}

export type PushState = "unsupported" | "needs-install" | "blocked" | "off" | "on";

const canPush = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

export async function pushState(): Promise<PushState> {
  if (!canPush()) return isIos() && !isStandalone() ? "needs-install" : "unsupported";
  if (Notification.permission === "denied") return "blocked";
  const registration = await navigator.serviceWorker.getRegistration();
  const subscription = await registration?.pushManager.getSubscription();
  return subscription ? "on" : "off";
}

/**
 * Push is on by default, as an app's notifications are. A person who turns it off on this phone is
 * remembered here, so it isn't turned back on for them; someone else signing in here isn't bound by it.
 */
const offKey = (userId: string) => `crewtavo.push.off.${userId}`;
/** The card that asks to turn notifications on (TurnOnPushCard), put away for good on this device. */
const CARD_DISMISSED = "crewtavo.push-card.dismissed";

function remembered(key: string) {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

function remember(key: string, on: boolean) {
  try {
    if (on) localStorage.setItem(key, "1");
    else localStorage.removeItem(key);
  } catch {
    // Storage turned off: the choice isn't kept, and nothing breaks.
  }
}

/** Said when the browser won't sign this device up for notifications (saveThisDevice). */
export const PUSH_REFUSED = msg("This browser couldn't turn on notifications. Its privacy settings may be blocking them.");

let saving: Promise<void> | null = null;

/**
 * Subscribe this device, or keep the subscription it has, and save it to the server for whoever is
 * signed in. The server hands a device saved by someone else over to them (routes/push.ts). One at a
 * time: the card's tap and the browser saying notifications are now allowed can both ask at once.
 */
function saveThisDevice(): Promise<void> {
  saving ??= (async () => {
    const registration = (await navigator.serviceWorker.getRegistration()) ?? (await navigator.serviceWorker.register("/sw.js"));
    await navigator.serviceWorker.ready;
    let subscription = await registration.pushManager.getSubscription();
    if (!subscription) {
      const { publicKey } = await api.get<{ publicKey: string }>("/push/key");
      // A browser can allow notifications and still refuse to sign this device up for them, when a
      // privacy setting turns off the push service it uses. Its own error ("Registration failed -
      // push service error") says nothing a person can act on, so this says where to look instead.
      subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: fromBase64Url(publicKey) }).catch((cause: unknown) => {
        throw new Error(t(PUSH_REFUSED), { cause });
      });
    }
    const json = subscription.toJSON() as { endpoint: string; keys: { p256dh: string; auth: string } };
    await api.post("/push/subscriptions", { endpoint: json.endpoint, keys: json.keys, device: deviceName() });
  })().finally(() => {
    saving = null;
  });
  return saving;
}

/** Ask permission, subscribe, and tell the server about this device. Call from a tap: an iPhone asks only then. */
export async function enablePush(userId: string): Promise<void> {
  const permission = await Notification.requestPermission();
  if (permission !== "granted") throw new Error(permission === "denied" ? t("Notifications are blocked for Crewtavo in this browser's settings.") : t("Notifications weren't allowed."));
  remember(offKey(userId), false);
  await saveThisDevice();
}

export async function disablePush(userId: string): Promise<void> {
  remember(offKey(userId), true);
  const registration = await navigator.serviceWorker.getRegistration();
  const subscription = await registration?.pushManager.getSubscription();
  if (!subscription) return;
  await api.post("/push/unsubscribe", { endpoint: subscription.endpoint }).catch(() => undefined);
  await subscription.unsubscribe();
}

/**
 * Each time Crewtavo opens signed in, and when notifications are allowed from the browser's own
 * settings while it's open: push stays on for this person on this phone. A device that has it is
 * saved to the server again, since the browser may have replaced its address (sw.js
 * pushsubscriptionchange) or someone signed in here before took it over, which would leave the
 * screen saying "On" with nothing arriving. Where notifications are already allowed for Crewtavo,
 * push is turned on unless this person turned it off here. Allowing them takes a tap
 * (TurnOnPushCard, Settings): no browser lets a page do that by itself.
 */
export async function keepPushOn(userId: string): Promise<void> {
  if (!canPush() || Notification.permission !== "granted") return;
  if (remembered(offKey(userId))) {
    // Turned off by this person, and on for someone signed in here before: theirs don't show to this one.
    const registration = await navigator.serviceWorker.getRegistration();
    await (await registration?.pushManager.getSubscription())?.unsubscribe();
    return;
  }
  await saveThisDevice();
}

/**
 * Signing out on purpose: this phone stops showing that person's notifications (it may be shared).
 * Signed out, the server can't be told, so it forgets the device the next time a push to it is
 * turned away as gone (services/delivery.ts); none shows here in the meantime.
 */
export async function stopPushHere(): Promise<void> {
  if (!("serviceWorker" in navigator)) return;
  const registration = await navigator.serviceWorker.getRegistration();
  await (await registration?.pushManager?.getSubscription())?.unsubscribe();
}

/** Whether to ask this person to turn notifications on here: the browser can, hasn't been asked yet, and they haven't said no. */
export function pushOffered(userId: string): boolean {
  return canPush() && Notification.permission === "default" && !remembered(offKey(userId)) && !remembered(CARD_DISMISSED);
}

export function dismissPushCard() {
  remember(CARD_DISMISSED, true);
}

/** Push kept on for whoever is signed in (keepPushOn): as the app opens, and when notifications are allowed while it's open. */
export function useKeepPushOn(userId: string) {
  const queryClient = useQueryClient();
  useEffect(() => {
    let stopped = false;
    const keep = () =>
      void keepPushOn(userId)
        .catch(() => undefined)
        .finally(() => !stopped && void queryClient.invalidateQueries({ queryKey: ["push-state"] }));
    keep();
    // Chrome on Android lets people allow notifications from its own controls after the first ask.
    let status: PermissionStatus | undefined;
    navigator.permissions
      ?.query({ name: "notifications" })
      .then((s) => {
        if (stopped) return;
        status = s;
        s.onchange = () => s.state === "granted" && keep();
      })
      .catch(() => undefined);
    return () => {
      stopped = true;
      if (status) status.onchange = null;
    };
  }, [userId, queryClient]);
}

function deviceName(): string {
  const ua = navigator.userAgent;
  // i18n-ignore: the device's name as it's kept with its subscription
  const os = /iPhone|iPad/.test(ua) ? "iPhone" : /Android/.test(ua) ? "Android" : /Mac/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : "Device";
  const browser = /Edg\//.test(ua) ? "Edge" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "browser";
  return `${os} · ${browser}`;
}
