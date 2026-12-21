/**
 * A code block colored by Shiki. Shiki and its grammars download only when an answer has code;
 * until they do (and if a language isn't one they know), the same block is plain and still copies.
 */
import { useEffect, useState } from "react";
import { CodeFrame } from "./CodeFrame";

const ALIASES: Record<string, string> = {
  cjs: "cjs",
  cpp: "cpp",
  hbs: "hbs",
  js: "javascript",
  md: "markdown",
  mjs: "mjs",
  mts: "mts",
  py: "python",
  sh: "bash",
  shell: "bash",
  shellscript: "bash",
  ts: "typescript",
  txt: "plaintext",
  yml: "yaml",
  zsh: "zsh",
};
const KNOWN = new Set([
  "angular-html", "angular-ts", "astro", "bash", "blade", "c", "c++", "cjs", "coffee", "coffeescript", "cpp", "css", "csv", "cts", "glsl", "gql", "graphql",
  "haml", "handlebars", "hbs", "html", "html-derivative", "http", "hurl", "imba", "jade", "java", "javascript", "jinja", "jison", "jl", "js", "json", "json5",
  "jsonc", "jsonl", "jsx", "julia", "less", "lit", "markdown", "marko", "md", "mdc", "mdx", "mjs", "mts", "php", "postcss", "pug", "py", "python", "r",
  "regex", "regexp", "sass", "scss", "sh", "shell", "shellscript", "smithy", "sql", "styl", "stylus", "svelte", "ts", "ts-tags", "tsx", "typescript", "vue",
  "vue-html", "vue-vine", "wasm", "wgsl", "wit", "xml", "yaml", "yml", "zsh",
]);

/** The Shiki language for a fence's word, or plaintext for one the web bundle doesn't know. */
export function shikiLanguage(language: string): string {
  const named = ALIASES[language] ?? language;
  return KNOWN.has(named) ? named : "plaintext";
}

async function highlight(code: string, language: string): Promise<string | null> {
  try {
    const { codeToHtml } = await import("shiki/bundle/web");
    const html = await codeToHtml(code, { lang: shikiLanguage(language), theme: "github-dark" });
    // The block's own colors are Crewtavo's; Shiki's are the tokens' colors inside it.
    return html.replace(/<pre class="([^"]*)" style="[^"]*"/, '<pre class="$1"');
  } catch {
    return null;
  }
}

export default function HighlightedCode({ language, code, fold = true }: { language: string; code: string; fold?: boolean }) {
  // What the colors were made for: while more of the block streams in, the new words show plain
  // rather than an earlier coloring that no longer matches them.
  const [shown, setShown] = useState<{ code: string; language: string; html: string } | null>(null);
  useEffect(() => {
    let live = true;
    // Answers stream a token at a time: color when the writing pauses rather than on every token.
    const timer = setTimeout(() => {
      void highlight(code, language).then((html) => {
        if (live && html) setShown({ code, language, html });
      });
    }, 140);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [code, language]);
  return <CodeFrame language={language} code={code} html={shown?.code === code && shown.language === language ? shown.html : null} fold={fold} />;
}
