/**
 * Promise-based confirmation for destructive or irreversible actions:
 *   if (await confirm({ title: "Delete this quote?", danger: true })) remove.mutate();
 * A question whose two buttons are both answers ("Change them too" / "Only new jobs") uses choose():
 * closing it without one (Escape, the X) backs out, as closing a confirm does.
 *
 * A confirm has no close button: Cancel and Escape already back out. Its cost can be said as short
 * lists (what's deleted with it, what's kept) rather than a paragraph, and `permanent` puts "Can't be
 * undone" by the buttons. A choose() shows its two answers as two equal choices, picked with 1 and 2
 * too, and keeps its close button, since neither of its buttons means "never mind".
 */
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { Button } from "./Button";
import { Dialog } from "./Dialog";
import { Icon } from "./Icon";
import { msg, t, T } from "@/lib/i18n";

/** The words a type-to-confirm question can ask for, with their Spanish (the person types what they see). */
export const TYPE_DELETE = msg("delete", "type-to-confirm");
export const TYPE_EMPTY = msg("empty", "type-to-confirm");

/** A short list under the question: what goes with it, or (kept) what stays. */
export interface ConfirmList {
  heading: string;
  items: string[];
  /** What stays: a check beside each line rather than a cross. */
  kept?: boolean;
}

interface ConfirmOptions {
  title: string;
  body?: ReactNode;
  /** The cost as lists ("Deleted with it": 1 visit, 2 line items; "Kept": logged time), under the body. */
  lists?: ConfirmList[];
  /** Says "Can't be undone" beside the buttons. */
  permanent?: boolean;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  /** Ask the person to type this word to confirm (for deleting a lot of data). */
  typeToConfirm?: string;
}

/** The confirm button, the cancel button, or closed without either (Escape, the X, another question). */
export type Answer = "confirm" | "cancel" | "dismiss";

interface Pending extends ConfirmOptions {
  /** Asked with choose(): two answers, and closing it is the way to back out. */
  choice?: boolean;
  resolve: (answer: Answer) => void;
}

let pending: Pending | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

function ask(options: ConfirmOptions & { choice?: boolean }): Promise<Answer> {
  pending?.resolve("dismiss");
  return new Promise((resolve) => {
    pending = { ...options, resolve };
    emit();
  });
}

export function confirm(options: ConfirmOptions): Promise<boolean> {
  return ask(options).then((result) => result === "confirm");
}

/** True for the confirm button, false for the cancel button, null when it's closed without either. */
export function choose(options: ConfirmOptions): Promise<boolean | null> {
  return ask({ ...options, choice: true }).then((result) => (result === "dismiss" ? null : result === "confirm"));
}

/** Answers the question showing (what ConfirmHost's buttons and closing it do). */
export function answer(result: Answer) {
  const current = pending;
  if (!current) return;
  pending = null;
  current.resolve(result);
  emit();
}

export function ConfirmHost() {
  const current = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => pending,
  );
  const [typed, setTyped] = useState("");
  // The answered question stays on screen, closed, while the dialog animates out.
  const [shown, setShown] = useState(current);
  if (current && current !== shown) {
    setShown(current);
    setTyped("");
  }
  // A choice's answers by their number, as their key hints say. Listened for on the page, since the
  // dialog itself has the focus as it opens. Not while typing in a field, or with a modifier held.
  useEffect(() => {
    if (!current?.choice) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || (e.target as HTMLElement | null)?.closest?.("input, textarea, [contenteditable]")) return;
      if (e.key !== "1" && e.key !== "2") return;
      e.preventDefault();
      answer(e.key === "1" ? "confirm" : "cancel");
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [current]);
  const view = current ?? shown;
  if (!view) return null;
  // The word they type is the one they see: their language's for it. English keeps the caller's word.
  const word = view.typeToConfirm ? t(view.typeToConfirm) : "";
  const blocked = Boolean(view.typeToConfirm) && typed.trim().toLowerCase() !== word.toLowerCase();
  const confirmLabel = view.confirmLabel ?? t("Confirm");
  const cancelLabel = view.cancelLabel ?? t("Cancel");
  return (
    <Dialog open={Boolean(current)} onClose={() => answer("dismiss")} onExited={() => setShown(null)} title={view.title} size="sm" className="confirm" closeButton={Boolean(view.choice)}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!blocked) answer("confirm");
        }}
      >
        {view.body && <div className="muted" style={{ marginTop: -6 }}>{view.body}</div>}
        {view.lists?.some((l) => l.items.length) && (
          <div className="confirm-lists">
            {view.lists.filter((l) => l.items.length).map((l) => (
              <div key={l.heading} className="confirm-list" data-kept={l.kept || undefined}>
                <p className="confirm-list-head">{l.heading}</p>
                <ul>
                  {l.items.map((item) => (
                    <li key={item}>
                      <Icon name={l.kept ? "check" : "x"} size={14} />
                      {item}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}
        {view.typeToConfirm && (
          <label className="field">
            <span><T text="Type <word>{typed}</word> to confirm" word={(s) => <strong className="confirm-word">{s}</strong>} typed={word} /></span>
            <input className="input" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" autoCapitalize="off" spellCheck={false} />
          </label>
        )}
        {view.choice ? (
          <div className="confirm-answers">
            <button type="submit" className="confirm-answer" data-first="">
              <span>{confirmLabel}</span>
              <kbd className="kbd" aria-hidden="true">1</kbd>
            </button>
            <button type="button" className="confirm-answer" onClick={() => answer("cancel")}>
              <span>{cancelLabel}</span>
              <kbd className="kbd" aria-hidden="true">2</kbd>
            </button>
          </div>
        ) : (
          <div className="form-actions">
            {view.permanent && <span className="confirm-note">{t("Can't be undone")}</span>}
            <Button onClick={() => answer("cancel")}>
              {cancelLabel}
              <kbd className="kbd" aria-hidden="true">{t("Esc")}</kbd>
            </Button>
            <Button type="submit" variant={view.danger ? "danger-solid" : "primary"} disabled={blocked}>{confirmLabel}</Button>
          </div>
        )}
      </form>
    </Dialog>
  );
}
