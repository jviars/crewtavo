/**
 * Undo on Complete visit. Completing one can charge the client's card, text them, end the crew's
 * clocks and close the job within a second or two, and none of that can be taken back. So the tap
 * shows at once and goes in the queue at once (kept on the phone, dated when it was tapped, in its
 * place in line), but its request waits while a toast offers Undo.
 *
 * It goes when the toast leaves, and sooner when the phone is put away or another field action is
 * made. Put back from the phone's storage it has no toast, so it goes like any other.
 */
import type { QueryClient } from "@tanstack/react-query";
import { OFFLINE_MUTATIONS } from "@/lib/offline";
import { toast } from "@/lib/toast";
import { focusUndo } from "@/lib/undo";
import { t } from "@/lib/i18n";

/** Undo's seconds, and the longest a request waits on a toast that's held open (a finger or the pointer on it). */
const UNDO_MS = 6_000;
const LONGEST_MS = 30_000;

const holds = new WeakMap<object, Promise<boolean>>();
const waiting = new Set<() => void>();

/** Waits until the action with these variables may go. False: it was undone, and nothing is sent. */
export const mayGo = (variables: object): Promise<boolean> => holds.get(variables) ?? Promise.resolve(true);

/** Everything still offering Undo goes now (signing out). */
export const sendHeld = () => [...waiting].forEach((send) => send());

/**
 * Makes a field action with `send` (its mutate) and offers Undo for it. Undone, it's taken off the
 * queue and `restore` puts the screens back.
 */
export function sendWithUndo(queryClient: QueryClient, variables: object, send: () => void, { title, description, restore }: { title: string; description?: string; restore: () => void }) {
  const cache = queryClient.getMutationCache();
  const trigger = document.activeElement;
  let settle!: (goes: boolean) => void;
  holds.set(variables, new Promise((resolve) => (settle = resolve)));
  send();
  let over = false;
  let id = -1;
  const end = (goes: boolean) => {
    if (over) return;
    over = true;
    waiting.delete(go);
    clearTimeout(limit);
    unsubscribe();
    window.removeEventListener("visibilitychange", hidden, true);
    window.removeEventListener("pagehide", go);
    if (goes) toast.dismiss(id);
    else {
      const queued = cache.getAll().find((m) => m.state.variables === variables);
      if (queued) cache.remove(queued);
      restore();
    }
    settle(goes);
  };
  const go = () => end(true);
  const hidden = () => document.visibilityState === "hidden" && go();
  const limit = setTimeout(go, LONGEST_MS);
  // Whatever is done next was done on the strength of this one: it goes first, and stays.
  const unsubscribe = cache.subscribe((event) => {
    if (event.type === "added" && OFFLINE_MUTATIONS.has(String(event.mutation.options.mutationKey?.[0]))) go();
  });
  window.addEventListener("visibilitychange", hidden, true);
  window.addEventListener("pagehide", go);
  waiting.add(go);
  id = toast.success(title, {
    description,
    countdown: true,
    duration: UNDO_MS,
    action: { label: t("Undo"), onClick: () => end(false) },
    onClose: (reason) => reason !== "action" && go(),
  });
  focusUndo(trigger, id);
}
