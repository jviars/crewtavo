/**
 * Where the app opens. A crew's day is My day, so opening the app (or signing in) lands them there
 * instead of Home; the Home tab still opens Home. Once per opening: kept in sessionStorage, which
 * lasts through a reload and goes when the app is closed.
 */
import type { Session } from "./session";

const KEY = "crewtavo.opened";
/** For a phone that keeps nothing (private browsing): as long as the page lasts. */
let openedFor: string | null = null;

const opened = () => {
  try {
    return sessionStorage.getItem(KEY) ?? openedFor;
  } catch {
    return openedFor;
  }
};

/** The app has a screen up for this person: from here on, "/" is Home. Null: signed out, so the next sign-in opens it afresh. */
export function noteOpened(userId: string | null) {
  openedFor = userId;
  try {
    if (userId) sessionStorage.setItem(KEY, userId);
    else sessionStorage.removeItem(KEY);
  } catch {
    // Kept above.
  }
}

/** Whether "/" should go to My day now: the app is just opening, for someone whose work is out on visits. Subs only ever have My day. */
export const opensOnMyDay = (session: Pick<Session, "role" | "userId">): boolean => (session.role === "field_crew" || session.role === "crew_lead") && opened() !== session.userId;
