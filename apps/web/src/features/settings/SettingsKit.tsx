/**
 * The parts every Settings section is built from (Page-Settings.dc.html), so each one reads the same:
 *
 * - SettingsActions: a section's one main action ("Invite someone", "New role"), drawn beside its
 *   title on a desktop and as the floating green pill on a phone. SettingsPage holds the place.
 * - SwitchRow: a switch with its words and a quiet line under them.
 * - SaveBar: the button that saves a form, on a hairline under it, with what's waiting to be saved;
 *   pinned over the tab bar on a phone.
 * - Suffix: a field with its unit inside it ("days", "%").
 * - PageSaveProvider and usePagePart: the page's one save bar, for every part of it that saves
 *   together (Company, Quotes and invoices, …), dark at the bottom while something's changed.
 * - SideRow and ChangedDot: a setting's name on the left and its control on the right.
 *
 * The groups of a section are <Section level={3}> (components/ui/Section), with their fields in a
 * .set-grid (two across, .set-full for a whole row). The look is in features.css under "Settings".
 */
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useBlocker } from "react-router-dom";
import { Button, cx } from "@/components/ui/Button";
import { confirm } from "@/components/ui/Confirm";
import { SHEET_QUERY } from "@/components/ui/menuModel";
import { t } from "@/lib/i18n";

/** Where a section's main action goes: the header's actions, once SettingsPage has drawn them. */
export const SettingsActionsSlot = createContext<{ el: HTMLElement | null } | null>(null);

/** A section's main action, in the page header (outside Settings, where it was put). */
export function SettingsActions({ children }: { children: ReactNode }) {
  const slot = useContext(SettingsActionsSlot);
  if (!slot) return <div className="set-actions">{children}</div>;
  return slot.el ? createPortal(children, slot.el) : null;
}

const subscribe = (change: () => void) => {
  const query = window.matchMedia?.(SHEET_QUERY);
  query?.addEventListener("change", change);
  return () => query?.removeEventListener("change", change);
};

/** A phone's layout (900px or narrower, as the shell's): Settings is a list there, each section a screen of its own. */
export function usePhoneLayout(): boolean {
  return useSyncExternalStore(subscribe, () => Boolean(window.matchMedia?.(SHEET_QUERY).matches), () => false);
}

/**
 * A switch and what it does: its words in ink, a quiet line under them. The switch is the words'
 * control (they're its label); the quiet line describes it. `children` go under, for what the
 * switch brings with it (a field that only matters while it's on).
 */
export function SwitchRow({ label, hint, checked, onChange, disabled, end, children, className }: {
  label: ReactNode;
  hint?: ReactNode;
  checked: boolean;
  onChange: (on: boolean) => void;
  disabled?: boolean;
  /** On the right: a quiet link ("Edit the message"). */
  end?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  const id = useId();
  return (
    <div className={cx("set-row", className)}>
      <input id={id} type="checkbox" className="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} aria-describedby={hint ? `${id}-hint` : undefined} />
      <div className="set-row-text">
        <label htmlFor={id} className="set-row-label">{label}</label>
        {hint && <span id={`${id}-hint`} className="set-row-hint">{hint}</span>}
        {children}
      </div>
      {end && <div className="set-row-end">{end}</div>}
    </div>
  );
}

/** Under a form: its one save button, and a quiet word on what's waiting ("2 unsaved changes"). */
export function SaveBar({ children, note }: { children: ReactNode; note?: ReactNode }) {
  return (
    <div className="set-save">
      {children}
      {note && <span className="set-save-note" aria-live="polite">{note}</span>}
    </div>
  );
}

/** What's waiting to be saved, in a quiet word beside the save button: "1 unsaved change", "2 unsaved changes"; nothing for none. */
export const unsavedNote = (count: number) => (count ? t.plural(count, { one: "{count} unsaved change", other: "{count} unsaved changes" }) : null);

/** A field's unit inside it, on the right: <Suffix unit="days"><input …/></Suffix>. */
export function Suffix({ unit, children }: { unit: string; children: ReactNode }) {
  return (
    <span className="set-suffix">
      {children}
      <span aria-hidden="true">{unit}</span>
    </span>
  );
}

/** How many of a form's values differ from what was loaded: "2 unsaved changes". */
export function unsavedCount<T extends object>(now: T | null, loaded: T | null): number {
  if (!now || !loaded) return 0;
  return (Object.keys(now) as Array<keyof T>).filter((k) => JSON.stringify(now[k]) !== JSON.stringify(loaded[k])).length;
}

/**
 * A part of a page saved with the page's one save bar (PageSaveBar): how many of its values changed,
 * how it saves them (rejecting when it couldn't, its own FormError saying why) and how it goes back
 * to what's saved. `form`: checked before it saves, its fields saying what's wrong as a submit does.
 */
export interface PagePart {
  count: number;
  save: () => Promise<unknown>;
  discard: () => void;
  form?: RefObject<HTMLFormElement | null>;
}
type Parts = { put: (id: string, part: PagePart | null) => void };
const PageParts = createContext<Parts | null>(null);

/**
 * Puts a part's changes on the page's save bar while it has some. True when the page has the bar,
 * so the part draws no save button of its own (outside Settings it keeps its own).
 */
export function usePagePart(part: PagePart): boolean {
  const parts = useContext(PageParts);
  const id = useId();
  const latest = useRef(part);
  latest.current = part;
  const count = part.count;
  useEffect(() => {
    if (!parts) return;
    parts.put(id, count > 0 ? { count, save: () => latest.current.save(), discard: () => latest.current.discard(), form: latest.current.form } : null);
  }, [parts, id, count]);
  useEffect(() => () => parts?.put(id, null), [parts, id]);
  return Boolean(parts);
}

/**
 * The page's one save bar (Settings-redesign canvas, A · Company): dark, at the bottom of the screen,
 * only while something on the page is changed. "2 unsaved changes · Discard · Save changes". Save
 * goes part by part; a part that's refused keeps its changes and says why where it is. Leaving the
 * page (another section, another screen, closing the tab) with changes asks first.
 */
export function PageSaveProvider({ children }: { children: ReactNode }) {
  const [parts, setParts] = useState<Record<string, PagePart>>({});
  const put = useCallback((id: string, part: PagePart | null) => {
    setParts((was) => {
      if (!part && !(id in was)) return was;
      const next = { ...was };
      if (part) next[id] = part;
      else delete next[id];
      return next;
    });
  }, []);
  const value = useMemo(() => ({ put }), [put]);
  return (
    <PageParts.Provider value={value}>
      {children}
      <PageSaveBar parts={Object.values(parts)} />
    </PageParts.Provider>
  );
}

function PageSaveBar({ parts }: { parts: PagePart[] }) {
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const count = parts.reduce((sum, p) => sum + p.count, 0);
  const dirty = count > 0;
  // Another section or screen (not a #part of this one): asked first while there are changes.
  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty && !saving && (currentLocation.pathname !== nextLocation.pathname || currentLocation.search !== nextLocation.search));
  useEffect(() => {
    if (blocker.state !== "blocked") return;
    void confirm({ title: t("Leave without saving?"), body: t("Your changes on this page will be lost."), confirmLabel: t("Leave"), cancelLabel: t("Stay"), danger: true }).then((ok) => (ok ? blocker.proceed() : blocker.reset()));
  }, [blocker]);
  useEffect(() => {
    if (!dirty) return;
    const onUnload = (ev: BeforeUnloadEvent) => ev.preventDefault();
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, [dirty]);
  useEffect(() => {
    if (!dirty) setFailed(false);
  }, [dirty]);
  if (!dirty) return null;
  const save = async () => {
    setSaving(true);
    setFailed(false);
    let ok = true;
    for (const part of parts) {
      const form = part.form?.current;
      // Its fields say what's wrong, as pressing a form's own button would.
      if (form && !form.reportValidity()) {
        ok = false;
        continue;
      }
      try {
        await part.save();
      } catch {
        ok = false;
      }
    }
    setSaving(false);
    setFailed(!ok);
  };
  return (
    <div className="set-pagebar" role="region" aria-label={t("Unsaved changes")}>
      <span className="set-pagebar-dot" aria-hidden="true" />
      <span className="set-pagebar-text" aria-live="polite">{failed ? t("Some changes weren't saved. See above.") : unsavedNote(count)}</span>
      <button type="button" className="set-pagebar-discard" disabled={saving} onClick={() => parts.forEach((p) => p.discard())}>{t("Discard")}</button>
      <Button variant="primary" size="sm" loading={saving} onClick={() => void save()}>{t("Save changes")}</Button>
    </div>
  );
}

/**
 * A setting as a row (Settings-redesign canvas, A · Company): its name and a quiet line on the left,
 * its control on the right; a dot beside the name while it's changed. For a control a Field can't
 * hold (an address, colors, a logo); a Field in a .set-form is drawn the same way by itself.
 */
export function SideRow({ label, hint, changed, children, id }: { label: ReactNode; hint?: ReactNode; changed?: boolean; children: ReactNode; id?: string }) {
  const labelId = useId();
  return (
    <div className="set-side" id={id} role="group" aria-labelledby={labelId}>
      <div className="set-side-text">
        <span className="set-side-label" id={labelId}>{label}{changed && <ChangedDot />}</span>
        {hint && <span className="hint">{hint}</span>}
      </div>
      <div className="set-side-control">{children}</div>
    </div>
  );
}

/** Beside a field's name while it's changed and not saved yet. */
export function ChangedDot() {
  return <span className="set-changed" role="img" aria-label={t("Changed")} />;
}
