/**
 * The deterministic finish check for a website project, shared by Tavo's check_website tool and
 * the workspace's "Matches …" state. It compares what is on the board, never what a model says
 * about it: the picked design's colors/type/section shape, shared chrome, links, titles, slots
 * and responsive rules.
 */
import type { DesignMemory } from "@crewtavo/core/assistantBoard";
import { WEBSITE_SLOT_TAGS, WEBSITE_SLOT_TAG_LIST, websiteLinkTarget } from "@crewtavo/core/assistantWebsite";
import type { Db } from "../lib/supabase";

export interface WebsiteCheckFile {
  path: string;
  kind: string;
  content: string | null;
  deleted?: boolean;
}

export interface WebsiteCheckFrame {
  id: string;
  path: string;
  kind: string;
  x: number;
  y: number;
  width: number;
  height: number;
  picked: boolean;
}

function normalizeMarkup(html: string) {
  return html.replace(/<script\b[\s\S]*?<\/script>/gi, "").replace(/\s+/g, " ").trim();
}

function colorsIn(text: string) {
  return new Set([...text.matchAll(/#[0-9a-f]{6}\b/gi)].map((match) => match[0].toLowerCase()));
}

function sectionSignature(html: string, tag: "header" | "footer") {
  const match = new RegExp(`<${tag}\\b[\\s\\S]*?<\\/${tag}>`, "i").exec(html);
  return match ? normalizeMarkup(match[0]).slice(0, 4000) : null;
}

/** The links on a page that stay on the site: not another website, mailto: or a #part of the page. */
function linksIn(html: string) {
  const links: string[] = [];
  for (const match of html.matchAll(/<a\b[^>]*\bhref=(["'])(.*?)\1/gi)) {
    const href = match[2]!.trim();
    if (!href || href.startsWith("#") || /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith("//")) continue;
    links.push(href);
  }
  return links;
}

function slotKindsIn(html: string) {
  return WEBSITE_SLOT_TAG_LIST.filter((tag) => new RegExp(`<${tag}[\\s>]`, "i").test(html));
}

function memoryColorHexes(memory: DesignMemory) {
  return new Set(memory.colors.map((color) => color.hex.toLowerCase()));
}

function finishComparison(memory: DesignMemory, pickHtml: string | null, pageHtml: string, css: string) {
  const memoryColors = memoryColorHexes(memory);
  const pickColors = pickHtml ? colorsIn(pickHtml) : new Set<string>();
  const pageColors = new Set([...colorsIn(pageHtml), ...colorsIn(css)]);
  const memoryUsed = [...memoryColors].filter((color) => pageColors.has(color));
  const carried = [...pickColors].filter((color) => pageColors.has(color));
  const type = [memory.typography.heading?.family, memory.typography.body?.family].filter(Boolean) as string[];
  const typeUsed = type.filter((family) => `${pageHtml}\n${css}`.toLowerCase().includes(family.toLowerCase()));
  const pickSections = pickHtml ? (pickHtml.match(/<(section|header|footer|main)\b/gi) ?? []).length : 0;
  const pageSections = (pageHtml.match(/<(section|header|footer|main)\b/gi) ?? []).length;
  return {
    method: "colors_layout",
    memory_colors: memoryUsed,
    carried_colors: carried,
    typefaces: typeUsed,
    sections: { picked: pickSections, page: pageSections },
    close: memoryUsed.length > 0 && (typeUsed.length > 0 || carried.length > 0) && pageSections >= Math.max(2, Math.floor(pickSections / 2)),
  };
}

/**
 * The picked design's HTML, for a website that is a project of its own: the pick is on the board it
 * was designed on. Null when the website holds its own designs, or that board or design is gone (or
 * isn't the reader's to see): the pages are then compared with the saved design alone.
 */
export async function pickedDesignHtml(db: Db, project: { design_project_id?: string | null }, memory: DesignMemory): Promise<string | null> {
  const path = memory.source?.path;
  if (!project.design_project_id || !path) return null;
  const { data } = await db.from("assistant_project_files").select("content").eq("project_id", project.design_project_id).eq("path", path).eq("deleted", false).limit(1).maybeSingle();
  return data?.content ?? null;
}

/** Every problem the finish check can see, plus the deterministic design comparison itself. `pick`: the picked design's HTML when it's on another project (pickedDesignHtml). */
export function checkWebsiteFiles(input: { memory: DesignMemory; files: WebsiteCheckFile[]; frames: WebsiteCheckFrame[]; pick?: string | null }) {
  const memory = input.memory;
  const files = input.files.filter((file) => !file.deleted);
  const frames = input.frames;
  const byPath = new Map(files.map((file) => [file.path, file]));
  const pages = frames.filter((frame) => frame.kind === "website" && byPath.get(frame.path)?.content);
  const pagePaths = new Set(files.filter((file) => /\.html?$/i.test(file.path)).map((file) => file.path));
  const problems: string[] = [];
  const notes: string[] = [];
  if (!pages.some((frame) => frame.path === "index.html")) problems.push("Make index.html the home page.");
  if (!pages.length) problems.push("Build at least one website page.");
  const css = files.filter((file) => file.path.toLowerCase().endsWith(".css")).map((file) => file.content ?? "").join("\n");
  if (!css.trim() && pages.length > 1) problems.push("Put the shared design in a stylesheet project file rather than copying it into every page.");
  const signatures = new Map<string, string[]>();
  for (const frame of pages) {
    const html = byPath.get(frame.path)?.content ?? "";
    if (!/<meta\b[^>]*name=(["'])viewport\1/i.test(html)) problems.push(`${frame.path} has no viewport meta tag.`);
    if (!/<title>[^<]{3,160}<\/title>/i.test(html)) problems.push(`${frame.path} has no real page title.`);
    if (/lorem ipsum|placeholder text|coming soon/i.test(html)) problems.push(`${frame.path} still has placeholder words.`);
    if (!/<header\b/i.test(html)) problems.push(`${frame.path} has no shared header.`);
    if (!/<footer\b/i.test(html)) problems.push(`${frame.path} has no shared footer.`);
    for (const tag of ["header", "footer"] as const) {
      const signature = sectionSignature(html, tag);
      if (signature) signatures.set(tag, [...(signatures.get(tag) ?? []), signature]);
    }
    // Read the way publishing reads them (websiteLinkTarget): from the page's own folder, clean addresses included.
    for (const href of linksIn(html)) {
      if (!websiteLinkTarget(href, frame.path, pagePaths)) problems.push(`${frame.path} links to ${href.split(/[?#]/, 1)[0] || "/"}, which isn't a page in the project.`);
    }
    const unknownSlots = [...html.matchAll(/<(crewtavo-[a-z-]+)[\s>]/gi)].map((match) => match[1]!.toLowerCase()).filter((tag) => !WEBSITE_SLOT_TAG_LIST.includes(tag as never));
    // A menu made without scripts uses a checkbox; anything to type in or choose from would send nothing.
    if (/<(?:textarea|select)\b/i.test(html) || [...html.matchAll(/<input\b[^>]*>/gi)].some(([tag]) => !/\btype\s*=\s*["']?(?:checkbox|radio|hidden)\b/i.test(tag))) {
      problems.push(`${frame.path} has a handwritten form, which sends nothing. Use <crewtavo-quote-form>, <crewtavo-book> or <crewtavo-careers> instead.`);
    }
    if (unknownSlots.length) problems.push(`${frame.path} uses unknown live slot ${unknownSlots[0]}.`);
  }
  for (const [tag, list] of signatures) {
    if (list.length > 1 && new Set(list).size > 1) problems.push(`The shared ${tag} is not the same on every page.`);
  }
  const allText = `${css}\n${pages.map((frame) => byPath.get(frame.path)?.content ?? "").join("\n")}`;
  const memoryColors = memoryColorHexes(memory);
  const colorsUsed = [...memoryColors].filter((color) => colorsIn(allText).has(color));
  if (memoryColors.size && !colorsUsed.length) problems.push("None of the picked design's colors is used.");
  const typefaces = [memory.typography.heading?.family, memory.typography.body?.family].filter(Boolean) as string[];
  if (typefaces.length && !typefaces.some((family) => allText.toLowerCase().includes(family.toLowerCase()))) problems.push("The picked design's type isn't used.");
  if (!/@media\b|clamp\(|flex|grid/i.test(allText)) problems.push("The pages have no responsive layout rules for phone widths.");

  const pickPath = memory.source?.path;
  const pickFrame = frames.find((frame) => frame.id === memory.source?.frame_id || frame.path === pickPath);
  const first = [...pages].sort((a, b) => a.x - b.x || a.y - b.y)[0];
  if (pickFrame && first) {
    const beside = first.x >= pickFrame.x + pickFrame.width - 1 && Math.abs(first.y - pickFrame.y) < 120;
    if (!beside) notes.push("The first built page is not beside the pick on the board, so the visual comparison is harder to see.");
  }
  const pickHtml = input.pick ?? (pickFrame ? (byPath.get(pickFrame.path)?.content ?? null) : null);
  const comparison = first ? finishComparison(memory, pickHtml, byPath.get(first.path)?.content ?? "", css) : null;
  if (comparison && !comparison.close) problems.push("The first page doesn't yet read as the picked design: its colors, type or section shape are too far away.");
  const slots = [...new Set(pages.flatMap((frame) => slotKindsIn(byPath.get(frame.path)?.content ?? "")))];
  if (!slots.length) notes.push("No live slots are used; prices, reviews or forms written as fixed text won't update themselves.");
  return {
    ok: !problems.length,
    problems,
    notes,
    pages: pages.map((frame) => frame.path),
    live_slots: slots.map((tag) => Object.entries(WEBSITE_SLOT_TAGS).find(([, value]) => value === tag)?.[0] ?? tag),
    finish: comparison,
  };
}
