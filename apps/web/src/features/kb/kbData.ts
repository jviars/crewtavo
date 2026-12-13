/**
 * Shared knowledge base data: categories, the page index, each role's training, what the current
 * person still has to read (and the last version they read of each), the team, who on it has read
 * which guides, and a guide's quiz and length.
 */
import { ROLE_LABELS as LEVEL_LABELS, STAFF } from "@crewtavo/core/roles";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { api, supabase, unwrap } from "@/lib/api";
import { everyRow } from "@/lib/paging";
import { can, hasRole, useSession } from "@/lib/session";
import { useCompanyRoles } from "../settings/roles";

export interface SopIndexRow {
  id: string;
  title: string;
  category_id: string | null;
  required: boolean;
  status: string;
  revision: number;
  updated_at: string;
  /** When its title or body last changed: what "Updated" shows (pinning or a review doesn't move it). */
  revised_at: string;
  audience: string[] | null;
  audience_roles: string[] | null;
  tags: string[];
  cover_path: string | null;
  owner_id: string | null;
  review_months: number | null;
  reviewed_at: string | null;
  /** Pinned above the categories on the knowledge base home; null when it isn't. */
  pinned_at: string | null;
  /** Who wrote the version it's on now. */
  updated_by: string | null;
}

/** Who a guide is for: the team's levels (a sub never reads guides). */
export const ROLE_LABELS: Record<string, string> = Object.fromEntries(STAFF.map((r) => [r, LEVEL_LABELS[r]]));

/**
 * Whether a required guide is this person's to read: their access level or their team role
 * (Settings → Roles) is listed, or neither list has anything (everyone).
 */
export function mustRead(page: { audience: string[] | null; audience_roles: string[] | null }, person: { role: string; role_id?: string | null }): boolean {
  const levels = page.audience ?? [];
  const roles = page.audience_roles ?? [];
  if (!levels.length && !roles.length) return true;
  return levels.includes(person.role) || (person.role_id != null && roles.includes(person.role_id));
}

/** The guides a guide links to (/kb/…), first link first, each once. Takes the saved, sanitized HTML. */
export function guideLinks(html: string): string[] {
  return [...new Set([...html.matchAll(/href="\/kb\/([0-9a-f-]{36})/g)].map((m) => m[1]))];
}

/**
 * When a guide on a review schedule is next due, as the database counts it (emit_guide_reviews):
 * that many months after its last review, on the month's last day when it's shorter. Null: not on one.
 */
export function reviewDueAt(page: { review_months: number | null; reviewed_at: string | null }): Date | null {
  if (!page.review_months || !page.reviewed_at) return null;
  const due = new Date(page.reviewed_at);
  const day = due.getDate();
  due.setMonth(due.getMonth() + page.review_months);
  if (due.getDate() < day) due.setDate(0);
  return due;
}

export function useIsEditor() {
  const session = useSession();
  return hasRole(session, "admin", "office") && can(session, "kb_edit");
}

/**
 * The guides people outside the team can read by link, for the people who edit guides: "anyone"
 * with the link, or how many people each is shared with. A guide nobody was added to isn't here.
 * Empty for everyone else (they see nothing of who guides are shared with).
 */
export function useSharedGuides(): Map<string, "anyone" | number> {
  const { company } = useSession();
  const editor = useIsEditor();
  const shared = useQuery({
    queryKey: ["kb", company.id, "shared"],
    enabled: editor,
    queryFn: async () => {
      const [shares, people] = await Promise.all([
        everyRow(() => supabase().from("sop_shares").select("page_id, access").eq("company_id", company.id), { key: "page_id" }),
        everyRow(() => supabase().from("sop_share_people").select("id, page_id").eq("company_id", company.id)),
      ]);
      const by = new Map<string, "anyone" | number>();
      for (const p of people) by.set(p.page_id, ((by.get(p.page_id) as number | undefined) ?? 0) + 1);
      for (const s of shares) if (s.access === "anyone") by.set(s.page_id, "anyone");
      return by;
    },
  });
  return useMemo(() => shared.data ?? new Map<string, "anyone" | number>(), [shared.data]);
}

export function useCategories() {
  const { company } = useSession();
  return useQuery({
    queryKey: ["kb", company.id, "categories"],
    queryFn: async () => unwrap(await supabase().from("sop_categories").select("id, name, icon, sort, cover_path").eq("company_id", company.id).order("sort").order("name")),
  });
}

/** One guide to read. A visit's checklist fetches its guides ahead with this too, so crews have them with no signal (lib/offline.ts keeps them). */
export const guideQuery = (companyId: string, pageId: string) => ({
  queryKey: ["kb", companyId, "page", pageId],
  queryFn: async () =>
    unwrap(
      await supabase()
        .from("sop_pages")
        .select("id, title, body_html, cover_path, updated_at, revised_at, updated_by, revision, tags, required, status, audience, audience_roles, owner_id, review_months, reviewed_at, pinned_at, category:sop_categories(id, name)")
        .eq("id", pageId)
        .maybeSingle(),
    ),
});

/** Every page the person can see, by title (crews only get published ones, via RLS). */
export const loadSopPages = async (companyId: string) =>
  (await everyRow(
    () => supabase().from("sop_pages").select("id, title, category_id, required, status, revision, updated_at, revised_at, audience, audience_roles, tags, cover_path, owner_id, review_months, reviewed_at, pinned_at, updated_by").eq("company_id", companyId),
    { order: "title" },
  )) as SopIndexRow[];

/** Everything people said about pages, newest first: Insights counts it and lists what's unanswered. */
export const loadSopFeedback = (companyId: string) =>
  everyRow(() => supabase().from("sop_feedback").select("id, page_id, revision, user_id, helpful, message, created_at, resolved_at").eq("company_id", companyId), { order: { column: "created_at", ascending: false } });

/** Every search since `since` that found nothing, newest first. */
export const loadSearchMisses = (companyId: string, since: string) =>
  everyRow(() => supabase().from("sop_search_misses").select("query, created_at").eq("company_id", companyId).gte("created_at", since), { order: { column: "created_at", ascending: false } });

/** Every page the person can see plus their read receipts: whether they've read the version a page is on, and the last version they read. */
export function useSopIndex() {
  const { company, userId, role, roleId } = useSession();
  return useQuery({
    queryKey: ["kb", company.id, "index"],
    queryFn: async () => {
      const [rows, acks] = await Promise.all([
        loadSopPages(company.id),
        everyRow(() => supabase().from("sop_acknowledgements").select("page_id, revision").eq("company_id", company.id).eq("user_id", userId), { key: ["page_id", "revision"] }),
      ]);
      const read = new Set(acks.map((a) => `${a.page_id}:${a.revision}`));
      const last = new Map<string, number>();
      for (const a of acks) last.set(a.page_id, Math.max(a.revision, last.get(a.page_id) ?? 0));
      const isRead = (p: SopIndexRow) => read.has(`${p.id}:${p.revision}`);
      const lastRead = (p: SopIndexRow) => last.get(p.id) ?? null;
      const toRead = rows.filter((p) => p.required && p.status === "published" && mustRead(p, { role, role_id: roleId }) && !isRead(p));
      return { pages: rows, isRead, lastRead, toRead };
    },
  });
}

export interface TeamMember { user_id: string; role: string; role_id: string | null; active: boolean; profile: { full_name: string; color: string | null; avatar_url?: string | null } | null }

/** The team (not subs), as a guide's page reads it: who has to read what, and their names. */
export function useTeam(enabled = true) {
  const { company } = useSession();
  return useQuery({ queryKey: ["team", company.id], staleTime: 5 * 60_000, enabled, queryFn: () => api.get<TeamMember[]>("/team") });
}

/** Everyone's reads of some guides, any version: who has read the version each is on now. */
export function useTeamReads(pageIds: string[], enabled = true) {
  const { company } = useSession();
  const ids = [...new Set(pageIds)].sort();
  return useQuery({
    queryKey: ["kb", company.id, "team-reads", ids],
    enabled: enabled && ids.length > 0,
    queryFn: async () => {
      const rows = [];
      // A few hundred ids at a time, so the address stays short.
      for (let i = 0; i < ids.length; i += 150) {
        const part = ids.slice(i, i + 150);
        rows.push(...(await everyRow(() => supabase().from("sop_acknowledgements").select("user_id, page_id, revision").eq("company_id", company.id).in("page_id", part), { key: ["page_id", "user_id", "revision"] })));
      }
      return rows;
    },
  });
}

/** Each guide's words as plain text, for how long it takes to read: only the guides asked for. */
export function useGuideWords(pageIds: string[]) {
  const { company } = useSession();
  const ids = [...new Set(pageIds)].sort();
  return useQuery({
    queryKey: ["kb", company.id, "words", ids],
    enabled: ids.length > 0,
    queryFn: async () => new Map(unwrap(await supabase().from("sop_pages").select("id, body_text").in("id", ids)).map((p) => [p.id, p.body_text])),
  });
}

/** A guide's quiz as readers get it (questions and options, no answers): null when it has none. */
export const quizQuery = <Q>(companyId: string, pageId: string) => ({
  queryKey: ["kb", companyId, "quiz", pageId],
  queryFn: async () => (unwrap(await supabase().rpc("guide_quiz", { p_page: pageId })) as unknown as Q[] | null) ?? null,
});

/**
 * Each team role's training, by role id: its job description (Settings → Roles), then the published
 * guides the description links to, in its order. The people with the role have to read all of it.
 * Undefined while loading.
 */
export function useTraining(): Map<string, string[]> | undefined {
  const { company } = useSession();
  const roles = useCompanyRoles();
  const index = useSopIndex();
  const jobIds = [...new Set((roles.data ?? []).flatMap((r) => (r.guide_id ? [r.guide_id] : [])))].sort();
  const bodies = useQuery({
    queryKey: ["kb", company.id, "job-descriptions", jobIds],
    enabled: jobIds.length > 0,
    queryFn: async () => unwrap(await supabase().from("sop_pages").select("id, body_html").in("id", jobIds)),
  });
  return useMemo(() => {
    if (!roles.data || !index.data || (jobIds.length > 0 && !bodies.data)) return undefined;
    const published = new Set(index.data.pages.filter((p) => p.status === "published").map((p) => p.id));
    const html = new Map((bodies.data ?? []).map((b) => [b.id, b.body_html]));
    const byRole = new Map<string, string[]>();
    for (const r of roles.data) {
      if (!r.guide_id || !published.has(r.guide_id)) continue;
      byRole.set(r.id, [r.guide_id, ...guideLinks(html.get(r.guide_id) ?? "").filter((id) => id !== r.guide_id && published.has(id))]);
    }
    return byRole;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roles.data, index.data, bodies.data]);
}
