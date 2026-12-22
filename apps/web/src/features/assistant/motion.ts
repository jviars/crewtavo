/**
 * How Tavo's screens move. A board, a website or a spreadsheet slides in beside the chat it was opened
 * from while the chat narrows to its column, and back out as it closes; what arrives while someone
 * watches (a message, a card, a design) eases in. What was already there when the screen opened doesn't.
 *
 * The movement itself is in the stylesheets: styles/base.css for a screen beside a chat, and each
 * screen's own for what arrives in it, which it marks with `data-live`.
 */
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useViewTransitionState } from "react-router-dom";

/** Whether a screen beside a chat is opening or closing now (React Router's viewTransition): a screen's chat and pane are named for it only then. */
export function useOpening(): true | undefined {
  const board = useViewTransitionState("/assistant/boards/:projectId");
  const sheet = useViewTransitionState("/assistant/sheet");
  return board || sheet || undefined;
}

/**
 * Whether what's added from now on should ease in: a moment after `ready` (what was there has been
 * drawn), and not while `held` (earlier messages being put back above).
 */
export function useLive(ready: boolean, held = false): true | undefined {
  const [live, setLive] = useState(false);
  const on = ready && !held;
  useEffect(() => {
    if (!on) return setLive(false);
    const later = setTimeout(() => setLive(true), 250);
    return () => clearTimeout(later);
  }, [on]);
  return (on && live) || undefined;
}

/**
 * Rows that change places glide to where they go, and a new one eases in: a list's own, each marked
 * with `data-row`. `order` is their ids as they stand.
 */
export function useGlide(list: RefObject<HTMLElement>, order: string): void {
  const tops = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const before = tops.current;
    const still = !before.size || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    tops.current = new Map();
    for (const row of list.current?.querySelectorAll<HTMLElement>("[data-row]") ?? []) {
      const was = before.get(row.dataset.row!);
      const now = row.offsetTop;
      tops.current.set(row.dataset.row!, now);
      if (still || was === now) continue;
      const from: Keyframe = was === undefined ? { opacity: 0, transform: "translateY(-8px)" } : { transform: `translateY(${was - now}px)` };
      row.animate([from, { transform: "none" }], { duration: 340, easing: "cubic-bezier(0.23, 1, 0.32, 1)" });
    }
  }, [list, order]);
}
