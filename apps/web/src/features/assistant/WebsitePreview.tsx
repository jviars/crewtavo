/**
 * The website workspace's live preview: one server-rendered page at a time, with Crewtavo's records
 * already inside the fixed slots. Its browser chrome is deliberately small — address, draft/live state
 * and a desktop/phone width switch — so the page itself is what is being designed.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { ErrorState } from "@/components/ui/States";
import { Icon } from "@/components/ui/Icon";
import { Spinner } from "@/components/ui/Button";
import { msg, t } from "@/lib/i18n";
import { useWebsitePreview, type WebsiteState, livePublish } from "./websiteData";
import styles from "./board.module.css";

const WIDTHS = {
  desktop: { width: 1440, height: 1000, icon: "monitor" as const, label: msg("Desktop") },
  phone: { width: 390, height: 844, icon: "smartphone" as const, label: msg("Phone") },
};

function pageTitle(path: string) {
  if (path === "index.html") return "/";
  return `/${path.replace(/\.html?$/, "")}`;
}

/** `opened`: the page a card in the chat opened, by its path; a new object each time, so the same card opens it again. */
export function WebsitePreviewPane({ projectId, state, designName, filesStamp, opened }: { projectId: string; state: WebsiteState | undefined; designName: string | null; filesStamp: string; opened?: { path: string } | null }) {
  const [page, setPage] = useState<string | null>(opened?.path ?? null);
  useEffect(() => {
    if (opened) setPage(opened.path);
  }, [opened]);
  const [width, setWidth] = useState<keyof typeof WIDTHS>("desktop");
  const preview = useWebsitePreview(projectId, page, true, filesStamp);
  useEffect(() => {
    if (preview.data && page !== preview.data.page) setPage(preview.data.page);
  }, [preview.data, page]);
  const chosen = WIDTHS[width];
  const live = livePublish(state);
  const domain = state?.site?.custom_domain_status === "done" && state.site.custom_domain ? state.site.custom_domain : state?.site?.railway_domain;
  const address = domain ? `${domain}${pageTitle(preview.data?.page ?? "index.html")}` : pageTitle(preview.data?.page ?? "index.html");
  // The page is scaled to the canvas as it really is, never a guessed width: on a phone the desktop
  // page shrinks into the same few hundred pixels instead of spilling past them.
  const canvasRef = useRef<HTMLDivElement>(null);
  const [canvasWidth, setCanvasWidth] = useState(920);
  useEffect(() => {
    const element = canvasRef.current;
    if (!element) return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) if (entry.contentRect.width > 0) setCanvasWidth(entry.contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const scale = Math.min(1, canvasWidth / chosen.width);
  const pages = preview.data?.pages ?? [];
  const html = preview.data?.html ?? "";
  const frameKey = `${preview.data?.page ?? "none"}-${width}`;
  const [measuredHeight, setMeasuredHeight] = useState<number | null>(null);
  useEffect(() => setMeasuredHeight(null), [frameKey]);
  const innerHeight = Math.max(chosen.height, Math.min(5000, measuredHeight ?? chosen.height));
  const shell = useMemo(() => ({ width: chosen.width * scale, height: innerHeight * scale }), [chosen.width, innerHeight, scale]);

  if (preview.error) return <div className={styles.websiteState}><ErrorState error={preview.error} onRetry={() => void preview.refetch()} /></div>;
  return (
    <div className={styles.websitePreviewPane}>
      <div className={styles.browserBar}>
        <div className={styles.pageMenu}>
          {pages.map((path) => (
            <button key={path} type="button" data-current={path === preview.data?.page || undefined} onClick={() => setPage(path)}>{pageTitle(path)}</button>
          ))}
        </div>
        <div className={styles.addressBox} title={address}>
          <Icon name="lock" size={12} />
          <span>{address}</span>
          <em>{live ? t("Live") : t("Draft")}</em>
        </div>
        <div className={styles.widthButtons} role="group" aria-label={t("Preview width")}>
          {(Object.keys(WIDTHS) as Array<keyof typeof WIDTHS>).map((key) => (
            <button key={key} type="button" data-current={key === width || undefined} onClick={() => setWidth(key)} aria-label={t(WIDTHS[key].label)} title={t(WIDTHS[key].label)}>
              <Icon name={WIDTHS[key].icon} size={16} />
            </button>
          ))}
        </div>
        {designName && state?.design.matches === true && <div className={styles.matchPill}><Icon name="check" size={13} bold />{t("Matches {name}", { name: designName })}</div>}
      </div>

      <div className={styles.browserCanvas} ref={canvasRef} data-phone={width === "phone" || undefined}>
        {!preview.data ? (
          <div className={styles.websiteLoading}><Spinner size={22} /><span>{t("Filling the pages…")}</span></div>
        ) : (
          <div className={styles.browserPage} style={shell}>
            <div className={styles.browserScale} style={{ width: chosen.width, height: innerHeight, transform: `scale(${scale})` }}>
              <iframe
                key={frameKey}
                title={t("Website preview")}
                width={chosen.width}
                height={innerHeight}
                sandbox="allow-same-origin"
                srcDoc={html}
                onLoad={(event) => {
                  try {
                    const height = event.currentTarget.contentDocument?.documentElement?.scrollHeight;
                    if (height) setMeasuredHeight(Math.ceil(height));
                  } catch {
                    // A locked preview still has its chosen height.
                  }
                }}
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
