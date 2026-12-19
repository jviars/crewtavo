/**
 * Setting Crewtavo up, as one count from its first screen to its last: the steps in their groups
 * (You, Your business, Your server) across each screen's top, "About 4 min left", and the road ahead
 * on the owner's first screen. While people may choose a language, setup starts by asking theirs
 * (LanguageStep), so everything after it is in it. A new instance (one business) then has its owner's
 * account and key file; on Railway it ends with connecting Railway and, if they like, a web address
 * (features/setup/RailwaySetupPage.tsx). A Crewtavo that crewtavo.com's guided setup deployed is
 * connected to Railway already (railwayHanded), so it has no Connect Railway step.
 */
import { useQuery } from "@tanstack/react-query";
import { loadConfig, type AppConfig } from "@/lib/api";
import { languageChoice, msg, t } from "@/lib/i18n";

export type SetupStep = "language" | "owner" | "keys" | "name" | "trade" | "terms" | "railway" | "address";

export const SETUP_STEPS: Record<SetupStep, { title: string; text: string }> = {
  language: { title: msg("Your language"), text: msg("Every screen, and the emails Crewtavo sends you.") },
  owner: { title: msg("Your owner account"), text: msg("You can do everything, and invite others.") },
  keys: { title: msg("Save a spare key"), text: msg("Gets you back in if you forget your password.") },
  name: { title: msg("Name your business"), text: msg("It goes on your quotes, invoices and client page.") },
  trade: { title: msg("Pick your trade"), text: msg("Services, checklists and forms to start from.") },
  terms: { title: msg("Agree to the terms"), text: msg("The short version, the full terms a click away.") },
  railway: { title: msg("Connect Railway"), text: msg("So Crewtavo shows what it costs and warns you in time.") },
  address: { title: msg("Your web address"), text: msg("If you'd like one now. It can wait.") },
};

/** The steps in the groups the bars are drawn in, each with what it's for on the owner's first screen. */
export const SETUP_GROUPS: { label: string; steps: SetupStep[]; text: string }[] = [
  { label: msg("You"), steps: ["language", "owner", "keys"], text: msg("Your account, then a spare key in case you ever forget your password.") },
  { label: msg("Your business"), steps: ["name", "trade", "terms"], text: msg("Its name, your trade and the terms. Crewtavo fills in services, prices and forms to start from.") },
  { label: msg("Your server"), steps: ["railway", "address"], text: msg("Connect Railway so Crewtavo can warn you before it stops. Your own web address can wait.") },
];

/** "Your server" when Railway was connected while Crewtavo deployed: there's only the address left. */
const SERVER_CONNECTED = msg("Railway is already connected, so Crewtavo can warn you before it stops. Pick your web address and save your link.");

/** This setup's groups with the steps it has; a group none of whose steps are here is left out. */
export function setupGroups(steps: SetupStep[]) {
  return SETUP_GROUPS.map((g) => ({ ...g, steps: g.steps.filter((x) => steps.includes(x)) }))
    .filter((g) => g.steps.length)
    .map((g) => (g.steps.includes("address") && !g.steps.includes("railway") ? { ...g, text: SERVER_CONNECTED } : g));
}

/** About how long each step takes, in minutes, for "About 4 min left". */
const MINUTES: Record<SetupStep, number> = { language: 0.25, owner: 0.5, keys: 0.5, name: 0.5, trade: 0.25, terms: 0.25, railway: 1, address: 1 };

/** Whole minutes left, from `from` (included) to the end; at least 1. */
export function minutesLeft(steps: SetupStep[], from: SetupStep | null): number {
  const start = from ? steps.indexOf(from) : steps.length;
  const left = steps.slice(Math.max(start, 0)).reduce((sum, s) => sum + MINUTES[s], 0);
  return Math.max(1, Math.ceil(left));
}

/** About how long a group takes, for the road ahead: "1 min". */
export const groupMinutes = (steps: SetupStep[]) => Math.max(1, Math.round(steps.reduce((sum, s) => sum + MINUTES[s], 0)));

/**
 * GET /api/setup: whether this Crewtavo has started, and what setting it up still takes. Anyone can
 * ask, so it only says whether each piece is in place.
 */
export interface SetupStatus {
  ready: boolean;
  platform: "railway" | "compose" | "server";
  database: "ok" | "starting" | "not_connected" | "wrong_keys" | "unreachable" | "empty" | "migration_failed";
  migration: { problem?: "wrong_password" | "unreachable" | "bad_url" | "services_not_ready" | "busy" | "newer_database" | "migration_failed"; detail?: string } | null;
  needsOwner: boolean;
  /**
   * On Railway, the project token crewtavo.com's guided setup hands over while it deploys: `wanted`
   * while this Crewtavo would take one, `held` while one waits for the business, `used` once the
   * business was connected with it. Absent from a Crewtavo older than the hand-over.
   */
  railwayToken?: "wanted" | "held" | "used" | null;
}

export async function loadSetup(): Promise<SetupStatus> {
  const res = await fetch("/api/setup", { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(t("setup"));
  return (await res.json()) as SetupStatus;
}

/** crewtavo.com's guided setup connected Railway while it deployed: the owner isn't asked to. */
export const railwayHanded = (status: Pick<SetupStatus, "railwayToken"> | undefined) => status?.railwayToken === "held" || status?.railwayToken === "used";

/**
 * This deployment's steps, in order. `handed`: Railway is connected already (railwayHanded). The
 * language comes first while people may choose one.
 */
export function setupSteps(config: Pick<AppConfig, "singleCompany" | "platform"> | undefined, handed = false): SetupStep[] {
  return [
    ...(languageChoice() ? (["language"] as const) : []),
    ...(config?.singleCompany ? (["owner", "keys"] as const) : []),
    "name", "trade", "terms",
    ...(config?.platform === "railway" ? (handed ? (["address"] as const) : (["railway", "address"] as const)) : []),
  ];
}

/** The step after the business is made, if setup goes on: on Railway, connecting it or the web address. */
export const stepAfterTerms = (steps: SetupStep[]): SetupStep | null => steps[steps.indexOf("terms") + 1] ?? null;

/**
 * Whether Railway was connected while this Crewtavo deployed. It's the answer the owner's first
 * screen waited for (SetupPage's useSetupStatus keeps it under the same key), so nothing new is
 * asked there, and it's the same from the first screen to the last: `held` becomes `used`. It's
 * asked once more when the business is made (OnboardingPage), in case the token couldn't be used.
 */
export function useRailwayHanded(): boolean {
  const config = useQuery({ queryKey: ["config"], queryFn: loadConfig, staleTime: Infinity, meta: { silent: true } });
  const status = useQuery({ queryKey: ["setup"], queryFn: loadSetup, enabled: config.data?.platform === "railway", staleTime: Infinity, retry: 1, meta: { silent: true } });
  return railwayHanded(status.data);
}

export function useSetupSteps(): SetupStep[] {
  const config = useQuery({ queryKey: ["config"], queryFn: loadConfig, staleTime: Infinity, meta: { silent: true } });
  return setupSteps(config.data, useRailwayHanded());
}
