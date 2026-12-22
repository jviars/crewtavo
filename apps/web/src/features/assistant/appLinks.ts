/** A link to a screen in Crewtavo opens it here, without reloading the app; ⌘-click still opens a tab. */
import type { MouseEvent } from "react";
import { isAppPath } from "@/lib/html";
import { useOpenScreen } from "./boardLinks";

export function useAppLinks() {
  const open = useOpenScreen();
  return (e: MouseEvent) => {
    const href = (e.target as Element).closest("a")?.getAttribute("href");
    if (!href || !isAppPath(href) || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    open(href);
  };
}
