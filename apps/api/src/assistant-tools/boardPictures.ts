/**
 * Putting a logo or a picture the business has into a design: its saved logo, one the person attached
 * in the chat, or one from a website. A design shows only pictures kept among its board's own files,
 * so each is copied there and gets a crewtavo:file reference. A website is opened only where the
 * reader would open it (web.ts): a link the person typed or a search found, or the business's own.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import { settingsAs } from "../lib/companySettings";
import { allowStrict } from "../lib/limit";
import type { FoundIn } from "../lib/pageLogos";
import { NotAPicture } from "../lib/pictureDraw";
import { adminClient } from "../lib/supabase";
import { aiMade } from "../lib/aiMade";
import { designPicture, type DesignPicture } from "../services/designPicture";
import { logoOf } from "../services/logo";
import { storeProjectPicture } from "../services/projectPictures";
import { NoLogo, siteLogo } from "../services/siteLogo";
import { PageProblem } from "../services/webReader";
import { designBoard } from "./boards";
import { friendly, one, tool, type ToolContext } from "./tool";
import { linkKey, pageProblemWords } from "./web";

/** Websites one person may have a logo taken from in an hour. */
const PER_PERSON = 40;
const TAKES_MS = 40_000;

const slugOf = (name: string) => name.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50).replace(/-+$/, "") || "picture";
const ATTACH = "They can attach it here instead (a PNG or an SVG is best).";
/** For one with words in a font: attached as it is, it would have the same trouble. */
const ATTACH_SHAPES = "They can attach it here instead: a PNG, or an SVG with its text turned into shapes.";

/** What's wrong with a picture, in words. */
function pictureWords(error: NotAPicture): string {
  switch (error.message) {
    case "words":
      return `It's written in a font only its own site or app has, so it can't be drawn right here. ${ATTACH_SHAPES}`;
    case "empty":
      return "There's nothing to see in that picture.";
    case "too_big":
    case "too_slow":
      return "That picture is too large or too detailed to go in a design, or it's damaged. They can attach a smaller PNG of it.";
    case "entities":
    case "elsewhere":
      return "That SVG is saved in a way that can't be drawn on its own. They can save it again as a plain SVG, or as a PNG, and attach that.";
    default:
      return "That isn't a picture that can go in a design: a PNG, JPEG, SVG, WebP or GIF can.";
  }
}

/** A name as it's read: a Mac's screenshots have a space in theirs that isn't the space bar's, and an accent can be written two ways. */
const asRead = (name: string) => name.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();

/** A picture in this chat by its name: one the person attached, or one Tavo made here. Only from their own chat folder. */
async function fromChat(ctx: ToolContext, name: string | undefined): Promise<{ bytes: Uint8Array; name: string }> {
  const own = `${ctx.companyId}/ai-chat/${ctx.userId}/`;
  const theirs = (ctx.chatFiles ?? []).filter((f) => f.type.startsWith("image/") && f.path.startsWith(own));
  const made = (ctx.chatPictures?.() ?? []).filter((f) => f.path.startsWith(own));
  const here: Array<{ path: string; name: string }> = [...theirs, ...made];
  if (!here.length) throw new Error("No picture has been attached in this chat.");
  let found = [theirs.at(-1) ?? made.at(-1)!].map((f): { path: string; name: string } => f);
  if (name) {
    found = here.filter((f) => f.name === name);
    if (!found.length) found = here.filter((f) => asRead(f.name) === asRead(name));
    // Pasted pictures are all called image.png: "image.png (2)" is the second of them.
    const nth = found.length ? null : /^(.*\S)\s*\((\d{1,3})\)$/.exec(name.trim());
    if (nth) found = here.filter((f) => asRead(f.name) === asRead(nth[1]!)).slice(Math.max(0, Number(nth[2]) - 1), Number(nth[2]));
    if (!found.length) throw new Error(`There's no picture called ${name} in this chat. Here: ${[...new Set(here.map((f) => f.name))].join(", ")}.`);
    if (found.length > 1) throw new Error(`${found.length} pictures here are called ${found[0]!.name}. Give the one they mean by its place, oldest first: ${found.map((f, n) => `${f.name} (${n + 1})`).join(", ")}. If it isn't plain which, ask them.`);
  }
  const file = found[0]!;
  const got = await adminClient(ctx.env).storage.from("files").download(file.path);
  if (got.error || !got.data) throw new Error(`${file.name} couldn't be opened. Ask them to attach it again.`);
  return { bytes: new Uint8Array(await got.data.arrayBuffer()), name: file.name };
}

const hostOf = (link: string) => {
  try {
    return new URL(link).host.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
};

/** The link to open, when it's one the reader may: the person's or a search's own link, the front page of the same site, or the business's own website. */
function linkToOpen(ctx: ToolContext, asked: string | undefined, site: string | null): string {
  const web = ctx.chatWeb;
  if (!web) throw new Error(`Using the web isn't on in this chat, so nothing can be fetched from a website. They can turn it on with the globe by the message box. ${ATTACH}`);
  const given = asked ?? site;
  if (!given) throw new Error("Say which website: there's none on file for the business. The person can type its link.");
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(given) ? given : `https://${given}`);
  } catch {
    throw new Error("That isn't a web address.");
  }
  if (url.username || url.password) throw new Error("Links with a password in them are never opened. Take the password out of the link.");
  // Only https is ever asked; a site typed or saved the old way answers there too, and is the same site.
  url.protocol = "https:";
  const secure = (link: string) => linkKey(link.replace(/^http:/i, "https:"));
  const front = url.pathname === "/" && !url.search;
  const known = [...web.urls, ...(site ? [/^https?:\/\//i.test(site) ? site : `https://${site}`] : [])];
  if (!known.some((link) => secure(link) === secure(url.href)) && !(front && known.some((link) => hostOf(link) === hostOf(url.href)))) {
    throw new Error("That link didn't come from the person or a search result, so it isn't opened. Give the site's front page if they named the site, search for the business first, or ask them for the link.");
  }
  return url.href;
}

/** What goes wrong with a website, in words. */
function siteWords(error: unknown): string {
  if (error instanceof NotAPicture) return pictureWords(error);
  if (error instanceof NoLogo) {
    if (error.why === "words") return `That site's logo is written in a font only the site has, so it can't be drawn right here. ${ATTACH_SHAPES}`;
    return error.why === "lost"
      ? `The site has a logo, but it couldn't be taken: the site wouldn't hand it over, or it's too large or of a kind that can't be used here. ${ATTACH}`
      : `No logo could be found on that page: it may be put there by the page's own scripts, or be part of a bigger picture. ${ATTACH} Or they can right-click the logo on the site, copy the image's address and paste that.`;
  }
  if (error instanceof PageProblem && error.kind === "unreachable" && /answered (?:401|403|406|429|503)/.test(error.message)) return `That site doesn't let anything but a person's browser open it. ${ATTACH}`;
  if (error instanceof PageProblem) return `${pageProblemWords(error)} ${ATTACH}`;
  return `That website couldn't be reached just now. Try once more, or ${ATTACH.charAt(0).toLowerCase()}${ATTACH.slice(1)}`;
}

/** What whoever draws with it has to know and can't see. */
function howToUse({ look, see_through, width, height }: DesignPicture, logo: boolean, colorless?: true): string[] {
  const light = look?.light ?? 0;
  const dark = look?.dark ?? 0;
  const longer = Math.max(width, height);
  // Clear only at its corners, it's a box all the same.
  const bare = see_through && !look?.tile;
  return [
    ...(bare && !look ? ["Nothing is behind it, and its colors couldn't be checked: ask the person whether it shows well where you put it."] : []),
    ...(bare && light > 0.2 && dark > 0.2 ? ["Nothing is behind it, and it has both light and dark parts: put it on a ground where both show, neither white nor near black."] : []),
    ...(bare && light > 0.2 && dark <= 0.2 ? [`Nothing is behind it, and ${light > 0.7 ? "it's" : "part of it is"} light: put it on a dark or strong color, or that won't show.`] : []),
    ...(bare && dark > 0.2 && light <= 0.2 ? [`Nothing is behind it, and ${dark > 0.7 ? "it" : "part of it"} would be lost on a dark color: put it on a light ground.`] : []),
    ...(!bare && logo ? [`It has a background of its own, so on any other color it shows as a box: match the ground to it${look?.colors[0] ? ` (mostly ${look.colors[0]})` : ""}, and mention that a version with nothing behind it would look better.`] : []),
    ...(colorless ? ["Its colors are given in a way that can't be read here, so all or part of it came out black and it may be missing its detail: say so, and ask for the real file."] : []),
    ...(longer < 1200 ? [`Printed, it's sharp up to about ${Math.max(0.5, Math.round(longer / 100) / 2)} inches on its longer side: for anything bigger, say a larger file would print better.`] : []),
  ];
}

const FOUND: Record<FoundIn, string> = {
  link: "the picture at that link",
  header: "the logo at the top of the page",
  said: "the logo the page gives search engines",
  icon: "the site's icon, since its logo couldn't be found or taken: it may be only their mark, so ask if it's the right one",
};

export const boardPictureTools = {
  add_board_picture: tool({
    description:
      "Put a real logo or picture among a board's files and get its crewtavo:file reference, for an img in a design or on a website page: our_logo is the logo saved in Crewtavo, chat a picture the person attached (or one you made) here, web the logo on a website or the picture at a link. It says how big it is, its colors, and whether it has a background. Show a logo exactly as it is, whole and in its own proportions (object-fit: contain): never redraw, recolor, crop or retype it.",
    input: z.object({
      from: z.enum(["our_logo", "chat", "web"]),
      file_name: z.string().trim().max(200).optional().describe("With chat, the picture's name; left out, the newest one they attached."),
      url: z.string().trim().max(2000).optional().describe("With web, the website or picture's link: one the person typed or a search returned, or the front page of that site. Left out, the business's own website."),
      project_id: z.uuid().optional().describe("Which board, when the chat isn't beside it."),
    }),
    beta: true,
    run: async (ctx, a) => {
      if (!ctx.chatProject) throw new Error("Boards are only in Crewtavo's own chat.");
      const board = await designBoard(ctx, a.project_id).catch((error: Error) => {
        throw a.project_id ? error : new Error("This chat isn't beside a board yet. Make one with create_board first.");
      });
      let picture: DesignPicture;
      let path: string;
      let about: Record<string, unknown> = {};
      let colorless: true | undefined;
      let logo = a.from === "our_logo";
      if (a.from === "chat") {
        const file = await fromChat(ctx, a.file_name);
        picture = await designPicture(file.bytes, file.name).catch((error) => {
          throw error instanceof NotAPicture ? new Error(`${file.name}: ${pictureWords(error)}`) : error;
        });
        const ai = aiMade(file.bytes, file.name);
        path = nameFor(`${slugOf(file.name.replace(/\.\w+$/, "").replace(/\s*\(AI\)$/i, ""))}${ai ? "-ai" : ""}`, picture);
        logo = /logo/i.test(file.name);
        about = { file: file.name, ...(ai ? { made_with_ai: true } : {}) };
      } else {
        const company = await one(ctx.db.from("companies").select("website").eq("id", ctx.companyId).maybeSingle(), "The company");
        const site = company.website?.trim() || null;
        if (a.from === "our_logo") {
          const saved = logoOf(await settingsAs(ctx.db, ctx.companyId), ctx.companyId);
          if (!saved) throw new Error(`No logo is saved for the business.${site && ctx.chatWeb ? ` Its website on file is ${site}: call this again with from web and no url to get it from there.` : ""} Otherwise set the business's name in type, say so, and tell them an owner or admin can add the logo in Settings → Company, or they can attach it here.`);
          const got = await adminClient(ctx.env).storage.from("files").download(saved);
          if (got.error || !got.data) throw new Error("The saved logo couldn't be opened. Try again.");
          picture = await designPicture(new Uint8Array(await got.data.arrayBuffer()));
          path = nameFor("our-logo", picture);
        } else {
          const link = linkToOpen(ctx, a.url, site);
          if (!(await allowStrict(ctx.env, `tavologo:person:${ctx.userId}`, PER_PERSON, 3600))) throw new Error("That's as many pictures as can be fetched from websites in an hour. More can be later.");
          ctx.chatWeb!.read = true;
          const found = await siteLogo(link, AbortSignal.timeout(TAKES_MS)).catch((error) => {
            throw new Error(siteWords(error));
          });
          ({ picture, colorless } = found);
          path = nameFor(`${slugOf(found.host.replace(/^www\./, ""))}${found.found === "link" ? "" : "-logo"}`, picture);
          // A picture's own link can be a photo's as well as a logo's.
          logo = found.found !== "link" || /logo/i.test(link);
          about = { website: found.host, found: FOUND[found.found] };
        }
      }
      // The same picture again is the one already there, not another copy.
      const { data: there, error } = await ctx.db.from("assistant_project_files").select("id").eq("project_id", board.id).eq("path", path).eq("kind", "picture").eq("deleted", false).limit(1).maybeSingle();
      if (error) throw new Error(friendly(error.message));
      const id = there?.id ?? (await storeProjectPicture(ctx, board.id, { path, name: path.split("/").at(-1)!, extension: picture.extension, bytes: picture.bytes }));
      const use = howToUse(picture, logo, colorless);
      return {
        picture_ref: `crewtavo:file/${id}`,
        project_id: board.id,
        path,
        ...about,
        width: picture.width,
        height: picture.height,
        see_through: picture.see_through,
        ...(picture.look ? { colors: picture.look.colors } : {}),
        ...(use.length ? { use } : {}),
      };
    },
  }),
};

/** Its path on the board, by what's in it: the same picture has the same one every time. */
const nameFor = (slug: string, picture: DesignPicture) => `pictures/${slug}-${createHash("sha256").update(picture.bytes).digest("hex").slice(0, 10)}.${picture.extension}`;
