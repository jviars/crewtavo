import { useEffect, type RefObject } from "react";

// Fields that don't bring up the phone's keyboard (or a picker in its place).
const NO_KEYBOARD = new Set(["button", "checkbox", "radio", "range", "color", "file", "submit", "reset", "image", "hidden"]);
const opensKeyboard =(el: Element | null) =>
  el instanceof HTMLInputElement ? !NO_KEYBOARD.has(el.type) && !el.readOnly : el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || (el instanceof HTMLElement && el.isContentEditable);

/** How tall the screen is with nothing typed into, taken again whenever that's so (it changes when the phone turns). */
let full = 0;

/**
 * Whether the phone's keyboard is up: something you type in has focus (inside `within`, when given)
 * and what's showing is well short of how tall the screen was before you started. That height is
 * remembered rather than read again: an iPhone app on the home screen (iOS 26) shrinks the page itself
 * along with the keyboard, so comparing the page with what's showing found no keyboard at all. Focus
 * alone isn't enough either: iOS can put the keyboard away and leave the box focused (iOS 27 on the
 * home screen), and anything kept out of the keyboard's way then left a blank band in its place.
 */
export function keyboardUp(within?: HTMLElement | null): boolean {
  const vv = window.visualViewport;
  if (!vv) return false;
  const at = document.activeElement;
  if (!opensKeyboard(at) || !full) full = Math.max(vv.height, window.innerHeight);
  if (!opensKeyboard(at) || (within && !within.contains(at))) return false;
  // Zoomed in with two fingers is a smaller view too, but not a keyboard.
  return vv.scale < 1.05 && Math.max(full, window.innerHeight) - vv.height > 120;
}

/**
 * With the phone's keyboard up, the chat fits the part of the screen still showing, so the box you
 * type in sits on the keyboard with the conversation above it. iOS doesn't shrink the page for the
 * keyboard (nor do Android's browsers by default): it slides the page up under it, which left the
 * chat sized for the whole screen with a blank band between the box and the keyboard, where the
 * hidden tab bar had been. The size and place of what's showing come from visualViewport.
 */
export function useKeyboardFit(ref: RefObject<HTMLElement>) {
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv || !window.matchMedia("(pointer: coarse)").matches) return;
    const fit = () => {
      const el = ref.current;
      if (!el) return;
      if (keyboardUp(el)) {
        el.dataset.keyboard = "";
        el.style.setProperty("--keyboard-top", `${Math.round(vv.offsetTop)}px`);
        el.style.setProperty("--keyboard-height", `${Math.round(vv.height)}px`);
      } else if ("keyboard" in el.dataset) {
        delete el.dataset.keyboard;
        el.style.removeProperty("--keyboard-top");
        el.style.removeProperty("--keyboard-height");
      }
    };
    fit();
    vv.addEventListener("resize", fit);
    vv.addEventListener("scroll", fit);
    // Typing starts and stops: the keyboard's own resize can come before or after the focus moves.
    const later = () => requestAnimationFrame(fit);
    document.addEventListener("focusin", later);
    document.addEventListener("focusout", later);
    return () => {
      vv.removeEventListener("resize", fit);
      vv.removeEventListener("scroll", fit);
      document.removeEventListener("focusin", later);
      document.removeEventListener("focusout", later);
    };
  }, [ref]);
}
