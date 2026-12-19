/** Requests from no-account pages (Client Hub, booking forms, unsubscribe, referrals). */
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { translateError } from "@crewtavo/core/i18n/patterns";
import { ApiError, loadConfig } from "./api";
import { getLocale, languageChoice, t } from "./i18n";

export async function publicFetch<T>(path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    const headers = { ...(languageChoice() ? { "X-Crewtavo-Locale": getLocale() } : {}), ...(body === undefined ? {} : { "Content-Type": "application/json" }) };
    res = await fetch(`/api${path}`, body === undefined ? { headers } : { method: "POST", headers, body: JSON.stringify(body) });
  } catch {
    throw new ApiError(t("No internet connection. Check your Wi-Fi or signal and try again.", { context: "client" }), 0);
  }
  const json = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new ApiError(translateError(getLocale(), json.error ?? t("Something went wrong. Try again.", { context: "client" }), !path.startsWith("/public/report-stop/")), res.status);
  return json as T;
}

declare global {
  interface Window {
    turnstile?: {
      render: (el: HTMLElement, opts: { sitekey: string; callback: (token: string) => void; "expired-callback"?: () => void; "error-callback"?: (code: string) => boolean }) => string | undefined;
      reset: (widgetId?: string) => void;
    };
  }
}

/**
 * Cloudflare Turnstile, only when the deployment configures it. Returns the widget ref and the token,
 * and `reset` for after a send the server turned away: a token counts once, so the next try needs a
 * new one, which the widget fetches by itself.
 */
export function useTurnstile(ready: boolean) {
  const config = useQuery({ queryKey: ["config"], queryFn: loadConfig, staleTime: Infinity });
  const siteKey = config.data?.turnstileSiteKey;
  const ref = useRef<HTMLDivElement>(null);
  const widget = useRef<string | undefined>(undefined);
  const [token, setToken] = useState("");
  useEffect(() => {
    if (!siteKey || !ready || !ref.current) return;
    const render = () => {
      widget.current = window.turnstile?.render(ref.current!, {
        sitekey: siteKey,
        callback: setToken,
        "expired-callback": () => setToken(""),
        // Without this, Cloudflare throws on a failed check (a timed-out one is 110600). The box says
        // so itself and tries again by itself; the page only forgets the old answer. True: handled.
        "error-callback": () => (setToken(""), true),
      });
    };
    if (window.turnstile) return render();
    const script = document.createElement("script");
    script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js";
    script.async = true;
    script.onload = render;
    document.head.appendChild(script);
  }, [siteKey, ready]);
  const reset = useCallback(() => {
    setToken("");
    if (widget.current !== undefined) window.turnstile?.reset(widget.current);
  }, []);
  return { ref, token, required: Boolean(siteKey), reset };
}
