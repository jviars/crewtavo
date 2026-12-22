/**
 * Guides (the knowledge base's SOPs). An assistant writes them in Markdown, which becomes the HTML
 * the guide editor makes (markdownToGuide in packages/core). Every saved change is kept as a
 * revision, as when someone edits one in Crewtavo.
 */
import { markdownToGuide, STAFF, type Role } from "@crewtavo/core";
import { z } from "zod";
import { changed, companyArg, one, rows, tool, type ToolContext } from "./tool";

/** The category with this name (any case), made if there's none yet. */
async function categoryId(ctx: ToolContext, name: string): Promise<string> {
  const categories = await rows(ctx.db.from("sop_categories").select("id, name, sort").eq("company_id", ctx.companyId).order("sort"));
  const found = categories.find((c) => c.name.trim().toLowerCase() === name.trim().toLowerCase());
  if (found) return found.id;
  const made = await one(
    ctx.db.from("sop_categories").insert({ company_id: ctx.companyId, name: name.trim(), sort: (categories.at(-1)?.sort ?? 0) + 1 }).select("id").single(),
    "The category",
  );
  return made.id;
}

/** Whether a guide says or shows anything, as the editor asks before one is required reading. */
const hasContent = (guide: { html: string; text: string }) => Boolean(guide.text.trim()) || /<(?:iframe|img)\b/i.test(guide.html);

/** A picture written in Markdown, outside code: a guide's body has no form for one, so it would come out as a stray "!" and a link. */
const writesPicture = (markdown: string) => /!\[[^\]]*\]\([^)]*\)/.test(markdown.replace(/```[\s\S]*?```|`[^`\n]*`/g, ""));

export const guideTools = {
  list_guide_categories: tool({
    description: "The categories guides are filed under.",
    input: z.object({ ...companyArg }),
    run: (ctx) => rows(ctx.db.from("sop_categories").select("id, name").eq("company_id", ctx.companyId).order("sort").order("name")),
  }),
  get_guide: tool({
    description: "A guide in full (find it with search_sops): its text and HTML, category, whether it's published or required reading, and updated_at, which save_guide needs to change it.",
    input: z.object({ guide_id: z.uuid(), ...companyArg }),
    run: async (ctx, a) => {
      const guide = await one(
        ctx.db
          .from("sop_pages")
          .select("id, title, status, required, audience, audience_roles, tags, body_text, body_html, updated_at, revision, category:sop_categories(name)")
          .eq("id", a.guide_id)
          .eq("company_id", ctx.companyId)
          .maybeSingle(),
        "That guide",
      );
      return guide;
    },
  }),
  save_guide: tool({
    description:
      "Write a new guide (no guide_id: title and body_markdown needed) or change one (with guide_id and the updated_at get_guide gave, so a newer save by someone else isn't lost): send only what changes. To publish, file, tag or require one, leave body_markdown out, since it replaces the whole body. The body is Markdown: headings, numbered steps, lists, checklists (- [ ] Step), bold, italics, links, quotes, callouts (a quote whose first line is [!TIP], [!IMPORTANT] or [!WARNING]) and code; a YouTube or Vimeo link alone on its own line shows as the video. Pictures are only added in Crewtavo. New guides are drafts unless status is published.",
    input: z.object({
      guide_id: z.uuid().optional(),
      updated_at: z.string().optional().describe("From get_guide; needed with guide_id."),
      title: z.string().trim().min(1).max(200).optional(),
      body_markdown: z.string().max(100_000).optional(),
      drop_pictures: z.boolean().optional().describe("True only when the person has said the guide's pictures may go: a new body leaves them out."),
      category: z.string().trim().max(80).nullable().optional().describe("A category's name; made if it doesn't exist yet."),
      status: z.enum(["draft", "published"]).optional(),
      required: z.boolean().optional().describe("Required reading: people are asked to read and acknowledge it."),
      audience: z.array(z.enum(STAFF as [Role, ...Role[]])).optional().describe("Who must read it when it's required: these levels and no one else, [] for everyone. Left out, it stays as it is (a new guide: everyone)."),
      tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
      ...companyArg,
    }),
    area: "guides",
    run: async (ctx, a) => {
      if (a.guide_id && !a.updated_at) throw new Error("Read the guide with get_guide first, and send its updated_at.");
      if (!a.guide_id && (a.title === undefined || a.body_markdown === undefined)) throw new Error("A new guide needs a title and body_markdown. To change one that's there, give its guide_id.");
      if (a.body_markdown !== undefined && writesPicture(a.body_markdown)) throw new Error("Pictures can't be written into a guide here: take the ![...](...) out, and tell the person they can add the picture to the guide in Crewtavo.");
      const now = a.guide_id
        ? await one(ctx.db.from("sop_pages").select("status, required, audience_roles, body_html, body_text").eq("id", a.guide_id).eq("company_id", ctx.companyId).maybeSingle(), "That guide")
        : null;
      const pictures = now?.body_html?.match(/<img\b/gi)?.length ?? 0;
      if (a.body_markdown !== undefined && pictures && !a.drop_pictures) {
        throw new Error(
          `This guide has ${pictures === 1 ? "a picture" : `${pictures} pictures`}, which a body written here can't keep, so nothing was saved. To change anything but its text, leave body_markdown out. For its text, the person can edit it in Crewtavo and keep them; or, if they say the pictures may go, send it again with drop_pictures true (its history keeps the version with them).`,
        );
      }
      const body = a.body_markdown === undefined ? null : markdownToGuide(a.body_markdown);
      const status = a.status ?? (a.guide_id ? undefined : "draft");
      // As the editor holds it: required reading, once it's published, has something to read.
      if ((body || a.required || a.status) && (a.required ?? now?.required) && (status ?? now?.status) === "published" && !hasContent(body ?? { html: now?.body_html ?? "", text: now?.body_text ?? "" })) {
        throw new Error("Add some content before making this required reading.");
      }
      const row = {
        ...(a.title !== undefined && { title: a.title }),
        ...(body && { body: { type: "html", html: body.html }, body_html: body.html, body_text: body.text }),
        ...(a.category !== undefined && { category_id: a.category ? await categoryId(ctx, a.category) : null }),
        ...(status && { status }),
        ...(a.required !== undefined && { required: a.required }),
        // The levels given are the whole list, so the team roles it was for (audience_roles, set in Crewtavo) go.
        ...(a.audience !== undefined && { audience: a.audience.length ? a.audience : null, audience_roles: null }),
        ...(a.tags && { tags: a.tags }),
      };
      if (!Object.keys(row).length) throw new Error("Say what to change: the title, body_markdown, category, status, required, audience or tags.");
      if (a.guide_id) {
        // Don't overwrite someone else's save made since it was read.
        const saved = await rows(ctx.db.from("sop_pages").update(row).eq("id", a.guide_id).eq("company_id", ctx.companyId).eq("updated_at", a.updated_at!).select("id, updated_at"));
        if (!saved.length) throw new Error("Someone else saved this guide since you read it (or it's gone). Read it again with get_guide and make the change on that.");
        return {
          guide_id: a.guide_id,
          updated_at: saved[0].updated_at,
          ...(a.audience !== undefined && now?.audience_roles?.length && { note: `It was for people with certain team roles; now it's for ${a.audience.length ? "the levels given instead" : "everyone"}. Tell the person: team roles are chosen in Crewtavo, where the guide is edited.` }),
        };
      }
      const made = await one(ctx.db.from("sop_pages").insert({ ...row, title: a.title!, company_id: ctx.companyId }).select("id, status").single(), "The guide");
      return { guide_id: made.id, status: made.status };
    },
  }),
  delete_guide: tool({
    description: "Delete a guide and its history. To take it down but keep it, save it as a draft instead.",
    input: z.object({ guide_id: z.uuid(), ...companyArg }),
    area: "guides",
    destructive: true,
    run: async (ctx, a) => {
      await changed(ctx.db.from("sop_pages").delete().eq("id", a.guide_id).eq("company_id", ctx.companyId).select("id"), "That guide");
      return { deleted: true };
    },
  }),
};
