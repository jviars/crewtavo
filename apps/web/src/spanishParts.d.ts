/** The Spanish lines, a part at a time (scripts/spanishParts.mjs, which makes this module in the build). */
declare module "virtual:spanish-parts" {
  import type { Catalog } from "@crewtavo/core/i18n";
  /** The lines downloaded before the first screen. */
  export const first: () => Promise<{ default: Catalog }>;
  /** The part of each screen's area, by its spanishLoad key: none where it's all first (the development server, the tests). */
  export const screens: Record<string, () => Promise<{ default: Catalog }>>;
}
