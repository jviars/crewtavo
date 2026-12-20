/**
 * A Mermaid block drawn as a diagram. Mermaid downloads only for an answer that has one; while it
 * does, and if the diagram can't be drawn, the block stays readable as its source. Strict security:
 * nothing in one runs, and links a diagram names are dropped with its other HTML.
 */
import DOMPurify from "dompurify";
import { useEffect, useId, useState } from "react";
import { Icon } from "@/components/ui/Icon";
import { t } from "@/lib/i18n";
import styles from "./assistant.module.css";
import { CodeFrame, useCopied } from "./CodeFrame";

let serial = 0;

/**
 * Whether a diagram's source names anything from elsewhere: a picture shape (A@{ img: … }), a web
 * address with or without its slashes, or CSS that loads something. Mermaid fetches pictures while it
 * draws, before what it drew can be cleaned, so such a diagram is never drawn: it stays as its source.
 * A model can be talked into writing one by what it reads (a booking request, a web page), with the
 * business's details in the address.
 */
export function namesOutside(code: string): boolean {
  return /\b(?:img|image)\s*:|\b(?:https?|ftp|wss?|data|blob|javascript|file)\s*:|\/\/|\burl\s*\(|@import|\bhref\b/i.test(code);
}

/** A color as plain sRGB rgb()/rgba(), which Mermaid can read: a wide-gamut screen gives display-p3 or oklch colors it can't. */
function plainColor(): (css: string) => string {
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const ctx = canvas.getContext?.("2d", { willReadFrequently: true, colorSpace: "srgb" }) ?? null;
  return (css) => {
    if (!ctx || !css) return css;
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = css;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
    return a === 255 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${(a! / 255).toFixed(3)})`;
  };
}

function cleanSvg(svg: string): string {
  return DOMPurify.sanitize(svg, { USE_PROFILES: { svg: true, svgFilters: true }, FORBID_TAGS: ["foreignObject", "iframe", "object", "embed", "a"] });
}

export default function MermaidDiagram({ code }: { code: string }) {
  const [svg, setSvg] = useState<string | null>(null);
  const id = useId().replace(/:/g, "");
  const { copied, copy } = useCopied(code);

  useEffect(() => {
    let live = true;
    setSvg(null);
    if (namesOutside(code)) return;
    const timer = setTimeout(() => {
      void (async () => {
        let renderId = "";
        try {
          const mermaid = (await import("mermaid")).default;
          // Mermaid can't calculate with CSS variables themselves, so the tokens are read as the
          // browser's rgb colors. A hidden probe carries one at a time; color-mix comes out resolved too.
          const probe = document.createElement("span");
          probe.style.position = "absolute";
          probe.style.visibility = "hidden";
          document.body.append(probe);
          const plain = plainColor();
          const token = (name: string) => {
            probe.style.color = `var(${name})`;
            return plain(getComputedStyle(probe).color);
          };
          const colors = { fill: token("--fill-2"), tint: token("--green-tint"), surface: token("--surface"), line: token("--text-3"), ink: token("--ink"), border: token("--border-strong"), cluster: token("--fill"), clusterBorder: token("--border") };
          probe.remove();
          mermaid.initialize({
            startOnLoad: false,
            securityLevel: "strict",
            // What a diagram's own %%{init}%% may not change: its look (CSS can load pictures) and its safety.
            secure: ["secure", "securityLevel", "startOnLoad", "maxTextSize", "maxEdges", "suppressErrorRendering", "theme", "themeCSS", "themeVariables", "fontFamily", "htmlLabels"],
            htmlLabels: false,
            fontFamily: "Figtree Variable, Figtree, ui-sans-serif, system-ui, sans-serif", // i18n-ignore: font names for the diagram, not words on screen
            theme: "base",
            themeVariables: {
              primaryColor: colors.fill,
              primaryTextColor: colors.ink,
              primaryBorderColor: colors.border,
              secondaryColor: colors.tint,
              tertiaryColor: colors.surface,
              mainBkg: colors.fill,
              nodeBorder: colors.border,
              clusterBkg: colors.cluster,
              clusterBorder: colors.clusterBorder,
              edgeLabelBackground: colors.surface,
              lineColor: colors.line,
              textColor: colors.ink,
            },
          });
          renderId = `tavo-diagram-${id}-${++serial}`;
          const drawn = await mermaid.render(renderId, code);
          if (live) setSvg(cleanSvg(drawn.svg));
        } catch {
          // Mermaid leaves its failed drawing in the document; a diagram that can't be drawn stays
          // as its readable source.
          for (const node of [document.getElementById(renderId), document.getElementById(`d${renderId}`)]) node?.remove();
        }
      })();
    }, 160);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [code, id]);

  if (!svg) return <CodeFrame language="mermaid" code={code} />;
  return (
    <section className={styles.diagramBlock} aria-label={t("Diagram")}>
      <header className={styles.visualHead}>
        <span>{t("Diagram")}</span>
        <button type="button" className={styles.visualAction} onClick={copy} aria-label={copied ? t("Copied") : t("Copy diagram code")} title={copied ? t("Copied") : t("Copy diagram code")}>
          <Icon name={copied ? "check" : "copy"} size={15} />
          <span>{copied ? t("Copied") : t("Copy")}</span>
        </button>
      </header>
      <div className={styles.diagram}>
        <div role="img" aria-label={t("Diagram")} aria-describedby={`${id}-source`}>
          <div aria-hidden="true" dangerouslySetInnerHTML={{ __html: svg }} />
        </div>
        <span id={`${id}-source`} className="sr-only">{code}</span>
      </div>
    </section>
  );
}
