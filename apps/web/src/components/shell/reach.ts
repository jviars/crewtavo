/**
 * Where a person's navigation can take them: the sidebar and the phone's tabs, the screens that open
 * from another one (search lists them too), the Create menu, and Settings' own links (Online booking,
 * Automations, Packages). Each as its path without a query (/settings?tab=profile is /settings). The
 * screens downloaded ahead after sign-in are the ones these lead to (routes.tsx prefetchScreens).
 */
import { settingsGroups } from "@/features/settings/sections";
import type { Session } from "@/lib/session";
import { createItems, mobileTabs, NAV_GROUPS, navVisible, OTHER_SCREENS, settingsItem } from "./nav";

export function reachablePaths(session: Session): string[] {
  const links = [
    ...[...NAV_GROUPS.flat(), ...OTHER_SCREENS].filter((item) => navVisible(session, item)).map((item) => item.to),
    ...mobileTabs(session).map((item) => item.to),
    settingsItem(session).to,
    ...createItems(session).map((item) => item.to),
    ...settingsGroups(session).flatMap((group) => group.items.flatMap((item) => ("to" in item ? [item.to] : []))),
  ];
  return [...new Set(links.map((link) => link.split(/[?#]/)[0]!))];
}
