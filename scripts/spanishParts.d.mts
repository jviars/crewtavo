/** Types for scripts/spanishParts.mjs, for the web app's build and test configs and the web's tests. */
import type { Plugin } from "vite";

export const PATTERN_FILES: string[];
export const FIRST_BUDGET: number;
export const SHARED_BY: number;
export function areaOf(file: string): string;
export interface Found {
  /** The keys downloaded before the first screen: core's, and those SHARED_BY areas or more show. */
  first: Set<string>;
  /** Each area's keys beyond first. */
  areas: Map<string, string[]>;
  areaOfScreen: Map<string, string>;
  /** Every key the app's first file can show. */
  core: Set<string>;
  /** Each screen's source files and their keys beyond core. */
  screens: Map<string, Map<string, string[]>>;
  /** Each screen's own file. */
  screenFiles: Map<string, string>;
  lines: Map<string, { value: unknown; file: string; line: number }>;
  /** Every source file followed, from main.tsx and from each screen. */
  reached: Set<string>;
  keysOf(file: string): string[];
}
export function analyse(): Found;
export function linesFor(lines: Found["lines"], keys: Iterable<string>): Record<string, unknown>;
export function firstSize(found: Pick<Found, "first" | "lines">): { lines: number; patterns: number };
export function isSpanishChunk(moduleIds: readonly string[]): boolean;
export function spanishParts(): Plugin;
