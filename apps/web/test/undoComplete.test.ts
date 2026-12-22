/**
 * @vitest-environment jsdom
 *
 * Undo on Complete visit (undoComplete.ts): the request waits while the toast offers Undo. It goes
 * when the toast leaves, the phone is put away, something else is tapped or 30 seconds pass; undone,
 * nothing is ever sent and the screens go back.
 */
import { onlineManager, QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mayGo, sendHeld, sendWithUndo } from "../src/features/field/undoComplete";
import { FIELD_SCOPE } from "../src/lib/offline";
import { dismissToast, getToasts } from "../src/lib/toast";

const listToasts = () => getToasts().filter((toast) => !toast.leaving);
let qc: QueryClient;
let sent: string[];
let restored: number;

/** Complete visit, as a screen's useMutation makes it. */
function complete(visitId = "v1") {
  const variables = { visitId, status: "completed" };
  sendWithUndo(qc, variables, () => void tap("visit-status", variables), { title: "Visit completed", restore: () => void restored++ });
  return variables;
}
const tap = (key: string, variables: object) => qc.getMutationCache().build(qc, { mutationKey: [key], scope: FIELD_SCOPE }).execute(variables as never).catch(() => undefined);
const waiting = () => qc.getMutationCache().findAll({ status: "pending" }).length;
const seconds = (n: number) => vi.advanceTimersByTimeAsync(n * 1000);

beforeEach(() => {
  vi.useFakeTimers();
  qc = new QueryClient();
  qc.mount();
  sent = [];
  restored = 0;
  qc.setMutationDefaults(["visit-status"], { mutationFn: async (v: { visitId: string; status: string }) => void ((await mayGo(v)) && sent.push(`${v.visitId} ${v.status}`)) });
  qc.setMutationDefaults(["visit-notes"], { mutationFn: async () => void sent.push("notes") });
  onlineManager.setOnline(true);
});
afterEach(async () => {
  sendHeld();
  await seconds(1);
  listToasts().forEach((toast) => dismissToast(toast.id));
  qc.unmount();
  vi.useRealTimers();
});

it("waits while Undo is offered, and goes by itself when the toast leaves", async () => {
  complete();
  await seconds(1);
  expect(sent).toEqual([]);
  expect(waiting()).toBe(1);
  dismissToast(listToasts()[0]!.id);
  await seconds(1);
  expect(sent).toEqual(["v1 completed"]);
});

it("undone, is never sent, and the screens go back", async () => {
  complete();
  await seconds(2);
  listToasts()[0]!.action!.onClick();
  await seconds(60);
  expect(sent).toEqual([]);
  expect(restored).toBe(1);
  expect(waiting()).toBe(0);
});

it("goes first when something else is tapped, which then follows it", async () => {
  complete();
  await seconds(1);
  void tap("visit-notes", { visitId: "v1", notes: "Gate shut" });
  await seconds(1);
  expect(sent).toEqual(["v1 completed", "notes"]);
  expect(listToasts().filter((toast) => toast.action)).toEqual([]);
});

it("goes when the phone is put away, when they sign out, and after 30 seconds with the toast held open", async () => {
  complete("v1");
  await seconds(1);
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  window.dispatchEvent(new Event("visibilitychange"));
  await seconds(1);
  expect(sent).toEqual(["v1 completed"]);
  vi.restoreAllMocks();
  complete("v2");
  sendHeld();
  await seconds(1);
  expect(sent).toEqual(["v1 completed", "v2 completed"]);
  complete("v3");
  await seconds(29);
  expect(sent).toHaveLength(2);
  await seconds(2);
  expect(sent.at(-1)).toBe("v3 completed");
});

it("with no signal, is taken off the queue by Undo, and stays on it otherwise", async () => {
  onlineManager.setOnline(false);
  complete("v1");
  await seconds(1);
  listToasts()[0]!.action!.onClick();
  await seconds(1);
  expect(waiting()).toBe(0);
  complete("v2");
  await seconds(40);
  expect(waiting()).toBe(1);
  onlineManager.setOnline(true);
  await seconds(5);
  expect(sent).toEqual(["v2 completed"]);
});
