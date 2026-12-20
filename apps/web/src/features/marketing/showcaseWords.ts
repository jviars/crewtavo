/**
 * What's said about showcases outside the Showcases tab, kept apart from the screens so it can be
 * tested: on a client's page (that they have one, and what turning off photos does to it), and on
 * a showcase that came down by itself (why).
 */
import { t } from "@/lib/i18n";

export interface ClientShowcase {
  id: string;
  title: string;
  status: string;
  unpublished_reason: string | null;
}

/** "1 showcase, published", "3 showcases, 2 published", "2 showcases, none published"; "" with none. */
export function clientShowcaseWords(showcases: readonly Pick<ClientShowcase, "status">[]): string {
  if (!showcases.length) return "";
  const live = showcases.filter((s) => s.status === "published").length;
  if (showcases.length === 1) return live ? t("1 showcase, published") : t("1 showcase, not published");
  return live
    ? t("{count} showcases, {live} published", { count: showcases.length, live })
    : t("{count} showcases, none published", { count: showcases.length });
}

/**
 * Under a client's "Can be posted on social pages" switch: what the switch does to the showcases of
 * their jobs. On: turning it off takes the published ones down. Off already: they've been taken
 * down, and can't go back up while it's off.
 */
export function photoSwitchNote(showcases: readonly Pick<ClientShowcase, "status">[], optedOut: boolean): string | null {
  if (!showcases.length) return null;
  const live = showcases.filter((s) => s.status === "published").length;
  if (optedOut) return t.plural(showcases.length, { one: "Their showcase is down and can't be published while this is off.", other: "Their showcases are down and can't be published while this is off." });
  if (!live) return null;
  return t("Turning this off takes down {showcases}, pages anyone with the link can see.", { showcases: t.plural(live, { one: "their published showcase", other: "their {count} published showcases" }, { count: live }) });
}

/** "Taken down: the client asked that photos of their property not be posted", for a showcase that came down by itself; null otherwise. */
export function takenDownWords(s: Pick<ClientShowcase, "status" | "unpublished_reason">): string | null {
  return s.status === "unpublished" && s.unpublished_reason ? t("Taken down: {reason}", { reason: s.unpublished_reason }) : null;
}
