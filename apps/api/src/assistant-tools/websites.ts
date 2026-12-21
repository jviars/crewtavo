/**
 * Tavo's website-project tools. A website is a board with publishing, so these tools build on the
 * frame/file machinery rather than making a second kind of file: start_website turns the board with
 * the picked direction into the website project, put_website_page writes a real page beside that
 * pick, and check_website is the deterministic finish check (colors, layout shape, shared chrome,
 * links and slots; a seeing model can judge pictures itself before calling it done).
 */
import { designMemoryFrom, hasDesignMemory } from "@crewtavo/core/assistantBoard";
import { z } from "zod";
import { adminClient } from "../lib/supabase";
import { loadWebsiteLiveData } from "../services/assistantWebsiteData";
import { checkWebsiteFiles } from "../services/assistantWebsiteCheck";
import { sanitizeBoardHtml } from "../services/boardHtml";
import { boardPathInput, boardProject, writeFrameFile } from "./boards";
import { PROJECT_FILE_EDIT, type ProjectFileEdit } from "./projectFiles";
import { friendly, requireRole, rows, tool, type ToolContext } from "./tool";

const projectInput = z.uuid().optional().describe("The website project. Leave it out when this chat is already beside its board.");
const pageInput = z.string().trim().min(1).max(160);
const htmlInput = z.string().min(20).max(200_000);

async function websiteProject(ctx: ToolContext, explicit?: string) {
  const project = await boardProject(ctx, explicit);
  if (project.kind !== "website") throw new Error("This board isn't a website project yet. Call start_website after the design is picked.");
  return project;
}

/** The deterministic part of the finish check, written for Tavo to act on. */
export async function checkWebsiteProject(ctx: ToolContext, projectId: string) {
  const project = await websiteProject(ctx, projectId);
  if (!hasDesignMemory(project.design_memory)) throw new Error("No design has been picked on this board yet.");
  const memory = designMemoryFrom(project.design_memory)!;
  const [files, frames] = await Promise.all([
    rows(ctx.db.from("assistant_project_files").select("path, kind, content, version, deleted").eq("project_id", project.id).eq("deleted", false).order("path").limit(300)),
    rows(ctx.db.from("assistant_board_frames").select("id, path, title, kind, x, y, width, height, picked").eq("project_id", project.id).limit(300)),
  ]);
  return checkWebsiteFiles({ memory, files, frames });
}

export const websiteTools = {
  start_website: tool({
    description:
      "Turn the board with a picked design into its website project. Use this when the person asks to build the website. The same board keeps the directions and gains publishing; the first real page is then placed beside the pick.",
    input: z.object({ project_id: projectInput }),
    beta: true,
    run: async (ctx, a) => {
      const project = await boardProject(ctx, a.project_id);
      if (!hasDesignMemory(project.design_memory)) throw new Error("Pick one design direction first, then build the website from it.");
      if (project.kind === "board") {
        const { error } = await ctx.db.from("assistant_projects").update({ kind: "website" } as never).eq("id", project.id).eq("kind", "board");
        if (error) throw new Error(friendly(error.message));
      } else if (project.kind !== "website") throw new Error("That project isn't a design board.");
      return { project: { ...project, kind: "website" }, url: `/assistant/boards/${project.id}` };
    },
  }),

  website_live_slots: tool({
    description: "See which live slots this business can fill right now: services, reviews, areas, showcases, quote form, booking and careers, with counts and names. Use before deciding which slots belong in the pages.",
    input: z.object({}),
    beta: true,
    run: async (ctx) => {
      requireRole(ctx, undefined, "marketing");
      const data = await loadWebsiteLiveData(adminClient(ctx.env), ctx.companyId, ctx.origin);
      return {
        // Only what the public booking forms offer goes on the website: items marked "Book online", at a price of their own.
        services: { count: data.services.length, names: data.services.slice(0, 12).map((service) => service.name), shows: "price list items marked Book online, without a formula" },
        reviews: data.reviews ? { count: data.reviews.count, rating: data.reviews.rating, examples: data.reviews.items.length } : null,
        areas: { count: data.areas.length, names: data.areas.slice(0, 12).map((area) => area.name) },
        showcases: { count: data.showcases.length, titles: data.showcases.slice(0, 8).map((showcase) => showcase.title) },
        quote_form: data.quote_form ? { name: data.quote_form.name } : null,
        careers: data.careers_form ? { name: data.careers_form.name } : null,
        booking: data.booking ? { name: data.booking.name } : null,
      };
    },
  }),

  put_website_page: tool({
    description:
      "Create or replace one real website page from the picked design memory. Write complete plain HTML with a shared header/footer and fixed live slots such as <crewtavo-services> where records belong. Link the shared stylesheet project file with <link rel=\"stylesheet\" href=\"site.css\">; publishing folds it in. Pictures and fonts use crewtavo:file/<file id>, never signed or outside addresses. The first page is placed beside the picked direction automatically when x and y are left out.",
    input: z.object({
      project_id: projectInput,
      path: boardPathInput.regex(/\.html?$/i, "Website pages end in .html."),
      title: pageInput,
      html: htmlInput,
      expected_version: z.number().int().min(1).optional(),
      x: z.number().min(-100_000).max(100_000).optional(),
      y: z.number().min(-100_000).max(100_000).optional(),
      width: z.number().int().min(320).max(2000).default(1440),
      height: z.number().int().min(500).max(5000).default(1000),
    }),
    beta: true,
    run: async (ctx, a) => {
      const project = await websiteProject(ctx, a.project_id);
      if ((a.x == null) !== (a.y == null)) throw new Error("Give both x and y, or leave both out.");
      const frames = await rows(ctx.db.from("assistant_board_frames").select("id, path, kind, x, y, width, height, picked").eq("project_id", project.id).limit(300));
      let x = a.x;
      let y = a.y;
      if (x == null) {
        const pick = frames.find((frame) => frame.picked) ?? frames.find((frame) => frame.kind === "design");
        const own = frames.filter((frame) => frame.kind === "website");
        const anchor = own.length ? own.sort((left, right) => right.x - left.x)[0]! : pick;
        x = anchor ? Math.min(100_000, anchor.x + anchor.width + 80) : 0;
        y = anchor ? anchor.y : 0;
      }
      const html = sanitizeBoardHtml(a.html);
      const written = await writeFrameFile(ctx, {
        project: project.id,
        path: a.path,
        title: a.title,
        kind: "website",
        page: "Website",
        html,
        x,
        y: y ?? 0,
        width: a.width,
        height: a.height,
        expectedVersion: a.expected_version,
      });
      const file = written.file;
      const edit: ProjectFileEdit = { file_id: file.file_id, path: file.path, previous_path: file.previous_path, action: file.change, version: file.version, added: file.added, removed: file.removed };
      return { frame: written.frame, file: { path: file.path, version: file.version }, [PROJECT_FILE_EDIT]: edit };
    },
  }),

  check_website: tool({
    description:
      "The finish check for a website project. Compares the first real page with the picked design's colors/type/section shape, checks shared header/footer, links, titles, viewport and responsive rules, and whether live slots will fill. Fix every problem it returns before saying the website is done.",
    input: z.object({ project_id: projectInput }),
    beta: true,
    run: async (ctx, a) => checkWebsiteProject(ctx, (await websiteProject(ctx, a.project_id)).id),
  }),
};
