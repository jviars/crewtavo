/**
 * The knowledge base's landing, worked out (KB-Landing, KB-Phone.dc.html): how long a guide takes
 * to read, why a required guide is on someone's list, who has to read a guide and how many of them
 * have read the version it's on now, each category's first few guides, the reviews coming due and
 * the searches that found nothing, each once.
 */
import { dateLocale } from "@/lib/format";
import { mustRead, reviewDueAt, type SopIndexRow } from "./kbData";

/** About how fast someone reads a guide. */
export const WORDS_A_MINUTE = 200;

/** Minutes to read words at about 200 a minute, never under one. */
export function readingMinutes(text: string): number {
  const words = text.split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.round(words / WORDS_A_MINUTE));
}

/**
 * Why a required guide is on someone's list: it's new (they've read no version and it's on its
 * first), it changed since the version they read (the one before it, or an earlier one), or it
 * changed and they've read none of it.
 */
export type ToReadWhy = { kind: "new" } | { kind: "changed"; read: number | null; last: boolean };

export function whyToRead(page: { revision: number }, lastRead: number | null): ToReadWhy {
  if (lastRead === null) return page.revision <= 1 ? { kind: "new" } : { kind: "changed", read: null, last: false };
  return { kind: "changed", read: lastRead, last: lastRead === page.revision - 1 };
}

export interface Member { user_id: string; role: string; role_id: string | null; active: boolean }
export interface Ack { user_id: string; page_id: string; revision: number }

/**
 * Who has to read a guide, as its own page counts them (SopPage): the active people its required
 * reading is for (mustRead), and the people whose job's training includes it. `training` is each
 * team role's training guides, by role id (useTraining).
 */
export function readersOf(page: SopIndexRow, members: Member[], training: Map<string, string[]> | undefined): Member[] {
  const trainedBy = new Set([...(training ?? new Map<string, string[]>()).entries()].filter(([, ids]) => ids.includes(page.id)).map(([role]) => role));
  return members.filter((m) => m.active && ((page.required && mustRead(page, m)) || (m.role_id != null && trainedBy.has(m.role_id))));
}

export interface GuideReads { page: SopIndexRow; read: number; of: number; missing: string[] }

/** Reads as "page:revision:user", to look one up. */
export const readSet = (acks: Ack[]) => new Set(acks.map((a) => `${a.page_id}:${a.revision}:${a.user_id}`));

/** How many of the people a guide is for have read the version it's on now, and who hasn't. */
export function readsOf(page: SopIndexRow, members: Member[], done: Set<string>, training: Map<string, string[]> | undefined): GuideReads {
  const audience = readersOf(page, members, training);
  const missing = audience.filter((m) => !done.has(`${page.id}:${page.revision}:${m.user_id}`)).map((m) => m.user_id);
  return { page, read: audience.length - missing.length, of: audience.length, missing };
}

/**
 * Required reading across the team: for each published required guide that applies to someone,
 * how many of the people it's for have read the version it's on now, most read first; and the
 * reads done and owed over all of them. A read of an earlier version doesn't count.
 */
export function teamReads(pages: SopIndexRow[], members: Member[], acks: Ack[], training: Map<string, string[]> | undefined): { guides: GuideReads[]; read: number; of: number } {
  const done = readSet(acks);
  const guides = pages
    .filter((p) => p.required && p.status === "published")
    .map((page) => readsOf(page, members, done, training))
    .filter((g) => g.of > 0)
    .sort((a, b) => b.read / b.of - a.read / a.of || b.of - a.of || a.page.title.localeCompare(b.page.title));
  return { guides, read: guides.reduce((n, g) => n + g.read, 0), of: guides.reduce((n, g) => n + g.of, 0) };
}

/** The share of reads done, as a whole percent that only says 100 once every read is in. */
export const readShare = (read: number, of: number) => (of <= 0 ? 0 : read >= of ? 100 : Math.floor((read / of) * 100));

/** A category's first few guides: the pinned ones first (first pinned first), then the most recently changed, drafts last. */
export function topGuides(pages: SopIndexRow[], categoryId: string | null, count = 3): SopIndexRow[] {
  return pages
    .filter((p) => p.category_id === categoryId)
    .sort((a, b) => {
      if (a.pinned_at || b.pinned_at) return !a.pinned_at ? 1 : !b.pinned_at ? -1 : a.pinned_at.localeCompare(b.pinned_at);
      return Number(a.status === "draft") - Number(b.status === "draft") || b.revised_at.localeCompare(a.revised_at);
    })
    .slice(0, count);
}

/** Published guides on a review schedule that are due, or come due within `days`: soonest first, `due` once the day has come. */
export function reviewsComing(pages: SopIndexRow[], now: Date, days = 14): Array<{ page: SopIndexRow; at: Date; due: boolean }> {
  const until = new Date(now.getTime() + days * 86_400_000);
  return pages
    .flatMap((page) => {
      const at = page.status === "published" ? reviewDueAt(page) : null;
      return at && at <= until ? [{ page, at, due: at <= now }] : [];
    })
    .sort((a, b) => a.at.getTime() - b.at.getTime());
}

export interface Search { said: string; spellings: Set<string>; times: number; last: string }

/** Searches that found nothing, each once however it was typed: most searched first, then the latest; the words as last typed. */
export function groupSearches(misses: Array<{ query: string; created_at: string }>): Search[] {
  const by = new Map<string, Search>();
  for (const m of [...misses].sort((a, b) => b.created_at.localeCompare(a.created_at))) {
    const key = m.query.trim().toLowerCase();
    const seen = by.get(key);
    if (seen) {
      seen.times++;
      seen.spellings.add(m.query);
    } else by.set(key, { said: m.query.trim(), spellings: new Set([m.query]), times: 1, last: m.created_at });
  }
  return [...by.values()].sort((a, b) => b.times - a.times || b.last.localeCompare(a.last));
}

/** A day as "Dec 4", with its year when it isn't this year's ("Dec 4, 2025"). */
export function shortDate(at: string | Date, now = new Date()): string {
  const day = new Date(at);
  return day.toLocaleDateString(dateLocale(), day.getFullYear() === now.getFullYear() ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" });
}

/** The first word of someone's name, for a short line ("Version 4 by Dana"). */
export const firstName = (name: string | null | undefined) => name?.trim().split(/\s+/)[0] || null;
