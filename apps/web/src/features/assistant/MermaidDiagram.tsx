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
          const token = (name: string) => {
            probe.style.color = `var(${name})`;
            return getComputedStyle(probe).color;
          };
          const colors = { fill: token("--fill-2"), tint: token("--green-tint"), surface: token("--surface"), line: token("--text-3"), ink: token("--ink"), border: token("--border-strong"), cluster: token("--fill"), clusterBorder: token("--border") };
          probe.remove();
          mermaid.initialize({
            startOnLoad: false,
            securityLevel: "strict",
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
