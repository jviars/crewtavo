/** Types for scripts/i18n-upkeep.mjs, for the tests that use it. */
export type CatalogEntry = {
  key: string;
  english: string;
  context: string | null;
  spanish: string;
  form: string;
  file: string;
  filePath: string;
  line: number;
};
export type GlossaryRow = { english: string; spanish: string; note: string };
export function norm(text: string): string;
export function visibleText(text: string): string;
export function catalogEntries(): CatalogEntry[];
export function clientLine(entry: CatalogEntry): boolean;
export function toneProblemsIn(entries: CatalogEntry[]): string[];
export function toneProblems(): string[];
export function styleProblemsIn(entries: CatalogEntry[]): string[];
export function styleProblems(): string[];
export function glossaryRows(glossaryPath?: string): GlossaryRow[];
export function glossaryProblemsIn(entries: CatalogEntry[], rows?: GlossaryRow[]): string[];
export function glossaryProblems(): string[];
export function compactUses(): Map<string, string[]>;
export function lengthProblemsIn(
  entries: CatalogEntry[],
  uses?: Map<string, string[]>,
  reviewed?: Set<string>,
  catalogLines?: Map<string, unknown>,
): string[];
export function lengthProblems(): string[];
export function upkeepProblems(): string[];
