/**
 * Tavo's website-project tools. A website is a project of its own, made from a board's picked design
 * and linked back to it, so the board stays a place to design anything. Its pages are frames and
 * files as a board's are, rather than a second kind of file: start_website makes the project (or
 * finds the one this board already has), put_website_page writes a real page, and check_website is the deterministic finish check (colors, layout shape, shared chrome,
 * links and slots; a seeing model can judge pictures itself before calling it done).
 */
import { designMemoryFrom, hasDesignMemory } from "@crewtavo/core/assistantBoard";
import { z } from "zod";
import { adminClient } from "../lib/supabase";
import { loadWebsiteLiveData } from "../services/assistantWebsiteData";
import { checkWebsiteFiles, pickedDesignHtml } from "../services/assistantWebsiteCheck";
import { sanitizeBoardHtml } from "../services/boardHtml";
import { bringPictures, missingPictures, withDesignPictures } from "../services/projectPictures";
import { boardPathInput, boardProject, frameEdit, writeFrameFile, type DesignProject } from "./boards";
import { PROJECT_FILE_EDIT, websiteFrom } from "./projectFiles";
import { friendly, requireRole, rows, tool, type ToolContext } from "./tool";

const projectInput = z.uuid().optional().describe("The website project. Leave it out when this chat is beside the website or its board.");
const pageInput = z.string().trim().min(1).max(160);
const htmlInput = z.string().min(20).max(200_000);

/** How a website is put together. It comes with start_website's answer, when it's wanted, not in what every turn is told. */
const HOW_IT_IS_BUILT = [
  "Check website_live_slots, then write the shared stylesheet as a project file (site.css) and each page with put_website_page. Rebuild the look from design_memory: never copy the design's HTML wholesale. One shared header and footer, plain HTML and CSS, no framework, no build step. A typeface from design_guide only has to be named in font-family: its file is published with the site.",
  "Live records go in with these exact elements: <crewtavo-services>, <crewtavo-reviews>, <crewtavo-areas>, <crewtavo-showcases>, <crewtavo-quote-form>, <crewtavo-book> and <crewtavo-careers>. Crewtavo fills them when it's published and keeps them current. Forms are never handwritten: use the quote or careers slot; booking is the book slot.",
  "After the pages are written call check_website and fix every problem it names. A page is done only when it uses the design's colors and type, works at phone width, has real titles and links that exist, and says nothing invented.",
  "Then link the website's own address (url here), not the board's, and tell the person to use the Publish button there when they're happy with it. You can't publish it.",
];

/** The website named or beside the chat; beside its board, the website built from it. With neither, the newest the chat made, whatever it has drawn since. */
async function websiteProject(ctx: ToolContext, explicit?: string): Promise<DesignProject> {
  const project = await boardProject(ctx, explicit);
  if (project.kind === "website") return project;
  const site = (await websiteFrom(ctx, project.id)) ?? (explicit ? null : await ctx.chatProject?.latest?.("website"));
  if (!site) throw new Error("This board has no website yet. Call start_website after the design is picked.");
  return boardProject(ctx, site);
}

/** A website project made from the board, linked to this chat when the chat has no other website. */
async function makeWebsite(ctx: ToolContext, board: DesignProject, title: string): Promise<string> {
  const { data, error } = await ctx.db
    .from("assistant_projects")
    .insert({
      company_id: ctx.companyId,
      user_id: ctx.userId,
      ...(ctx.chatProject ? { chat_id: ctx.chatProject.chatId } : {}),
      kind: "website",
      personal: board.personal,
      title,
      design_memory: board.design_memory as never,
      design_project_id: board.id,
    } as never)
    .select("id")
    .single();
  if (error) throw new Error(friendly(error.message));
  if (!data) throw new Error("The website couldn't be made.");
  return data.id;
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
  return checkWebsiteFiles({ memory, files, frames, pick: await pickedDesignHtml(ctx.db, project, memory) });
}

export const websiteTools = {
  start_website: tool({
    description:
      "Start the website from a board's picked design, only when the person asks for a website to be built, never for a card, a shirt, a sign or other design work. The website is a project of its own with its own screen, where it's previewed and published; the board stays as it is, for anything else. Returns the website's id and address, the design to follow, how a website here is built, and the design's pictures as this website's own references. Every page and file you write after it goes to the website.",
    input: z.object({
      project_id: z.uuid().optional().describe("The board with the picked design. Leave it out when this chat is beside it."),
      title: z.string().trim().min(1).max(160).optional().describe("The website's name, such as Riverbend Lawn website. Left out, it's named after the board."),
    }),
    beta: true,
    run: async (ctx, a) => {
      const asked = await boardProject(ctx, a.project_id);
      if (!hasDesignMemory(asked.design_memory)) throw new Error("Pick one design first, then build the website from it.");
      if (asked.kind === "website") {
        ctx.chatProject?.workIn?.(asked.id);
        return { project: { id: asked.id, title: asked.title, kind: "website" }, url: `/assistant/boards/${asked.id}`, design_memory: asked.design_memory, how: HOW_IT_IS_BUILT };
      }
      const memory = designMemoryFrom(asked.design_memory)!;
      let id = await websiteFrom(ctx, asked.id);
      if (id) {
        // Built from this board before: it follows the design picked there now.
        const { error } = await ctx.db.from("assistant_projects").update({ design_memory: asked.design_memory as never } as never).eq("id", id);
        if (error) throw new Error(friendly(error.message));
      } else id = await makeWebsite(ctx, asked, (a.title ?? (/web\s?site|sitio web/i.test(asked.title) ? asked.title : `${asked.title} website`)).slice(0, 160));
      ctx.chatProject?.workIn?.(id);
      const site = await boardProject(ctx, id);
      const pictures = await bringPictures(ctx, asked.id, id, { html: await pickedDesignHtml(ctx.db, site, memory), paths: [memory.assets?.logo, ...(memory.assets?.photos ?? []), ...(memory.assets?.fonts ?? [])].filter((path): path is string => Boolean(path)) });
      return {
        project: { id, title: site.title, kind: "website" },
        url: `/assistant/boards/${id}`,
        design_memory: memory,
        design: { project_id: asked.id, path: memory.source?.path, title: memory.source?.title },
        ...(pictures.length ? { pictures: pictures.map(({ path, picture_ref }) => ({ path, picture_ref })) } : {}),
        how: HOW_IT_IS_BUILT,
      };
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
      "Create or replace one real website page from the picked design memory. Write complete plain HTML with a shared header/footer and, where records belong, the live slots Crewtavo fills: <crewtavo-services>, <crewtavo-reviews>, <crewtavo-areas>, <crewtavo-showcases>, <crewtavo-quote-form>, <crewtavo-book> and <crewtavo-careers>. Never handwrite a form, it would send nothing: use the quote form, book or careers slot. Link the shared stylesheet project file with <link rel=\"stylesheet\" href=\"site.css\">; publishing folds it in. Pictures and fonts use crewtavo:file/<file id>, never signed or outside addresses. Pages sit side by side; leave x and y out. Run check_website when the pages are written; the person publishes with the button on the website's own screen.",
    input: z.object({
      project_id: projectInput,
      path: boardPathInput.regex(/\.html?$/i, "Website pages end in .html."),
      title: pageInput.describe("The page's short name on the board and in its card, such as Home or Services. The longer one for search engines goes in the HTML's own title element."),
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
      const { html, missing } = await withDesignPictures(ctx, project, sanitizeBoardHtml(a.html));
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
        named: a.project_id,
      });
      const file = written.file;
      return { frame: written.frame, file: { path: file.path, version: file.version }, ...missingPictures(missing), [PROJECT_FILE_EDIT]: frameEdit(project.id, written) };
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
