/**
 * Tavo's campaign tools. A campaign is a board whose pieces go out: start_campaign turns the board
 * with the picked design into the campaign project, put_campaign_piece writes a piece at its exact
 * marketing size, and check_campaign is the deterministic finish check before the sends are
 * presented. The send tools make the real artifacts (the post, the postcard campaign, the email
 * campaign) through the same services as the marketing pages; each always waits for the person's
 * OK, so nothing is sent or posted until they say so.
 */
import { ADMINS, OFFICE } from "@crewtavo/core";
import { BOARD_SIZES, hasDesignMemory, type BoardSizeKey } from "@crewtavo/core/assistantBoard";
import { postcardSizeForFrame } from "@crewtavo/core/assistantCampaign";
import type { CampaignAudience } from "@crewtavo/core/campaigns";
import { z } from "zod";
import { adminClient } from "../lib/supabase";
import { checkCampaignPieces, emailFacts, executeCampaignEmail, executeCampaignPost, executeCampaignPostcards, loadCampaignPieces, postcardFacts } from "../services/assistantCampaigns";
import { sanitizeBoardHtml } from "../services/boardHtml";
import { missingPictures, withDesignPictures } from "../services/projectPictures";
import { companyLob } from "../services/postcards";
import { emailReady } from "../lib/notify";
import { boardPathInput, boardProject, designBoard, frameEdit, writeFrameFile } from "./boards";
import { PROJECT_FILE_EDIT } from "./projectFiles";
import { friendly, requireRole, rows, tool, type ToolContext } from "./tool";

const projectInput = z.uuid().optional().describe("The campaign project. Leave it out when this chat is already beside its board.");
const audienceInput = z
  .object({
    statuses: z.array(z.enum(["lead", "active", "archived"])).optional().describe("Client statuses; any status when left out."),
    tags_any: z.array(z.string().max(60)).max(20).optional().describe("Clients with any of these tags."),
    tags_none: z.array(z.string().max(60)).max(20).optional().describe("Leaves out clients with any of these tags."),
    no_visit_days: z.number().int().min(1).max(3650).nullable().optional().describe("Only clients with no visit in this many days."),
    cities: z.array(z.string().max(100)).max(50).optional(),
    services: z.array(z.string().max(120)).max(50).optional().describe("Services on their past jobs, as named on the price list."),
    recurring: z.enum(["yes", "no"]).optional().describe("Has an active recurring job, or doesn't."),
    recurring_ending: z.boolean().optional().describe("An active recurring job ends in the next 30 days."),
  })
  .describe("Who gets it. Clients who unsubscribed, have no email address, or have no complete mailing address (for postcards) never do.");

const pieceVersionInput = z
  .number()
  .int()
  .optional()
  .describe("Filled in by Crewtavo when the send is presented: the piece's version the person saw. Leave it out.");

/**
 * The campaign project a send's card is about, found without making one: the one named, or the
 * board this chat works in. Making a project just to show a card would leave one behind.
 */
async function cardProject(ctx: ToolContext, explicit?: string): Promise<string> {
  const id = explicit ?? (ctx.chatProject?.existing ? await ctx.chatProject.existing() : null);
  if (!id) throw new Error("This chat has no campaign board. Build the campaign with start_campaign first.");
  const { data, error } = await ctx.db.from("assistant_projects").select("id, kind").eq("id", id).eq("company_id", ctx.companyId).maybeSingle();
  if (error) throw new Error(friendly(error.message));
  if (!data) throw new Error("That campaign board isn't there anymore.");
  if (data.kind === "campaign") return data.id;
  const newest = explicit ? null : await ctx.chatProject?.latest?.("campaign");
  if (!newest) throw new Error("This board isn't a campaign project yet. Call start_campaign after the design is picked.");
  return newest;
}

/** The piece's version as the card shows it. */
async function cardPieceVersion(ctx: ToolContext, projectId: string, path: string): Promise<number> {
  const { data, error } = await ctx.db.from("assistant_project_files").select("version").eq("project_id", projectId).eq("path", path).eq("deleted", false).maybeSingle();
  if (error) throw new Error(friendly(error.message));
  if (!data) throw new Error(`${path} isn't on the board. Write it with put_campaign_piece, then present the send.`);
  return data.version;
}

/**
 * In Tavo, every send runs from a card that pinned it. One that wasn't (its arguments never went
 * through a card) doesn't run: what goes out must be what the person saw.
 */
function requirePinned(ctx: ToolContext, a: { project_id?: string; piece_version?: number }) {
  if (ctx.chatProject && (a.piece_version === undefined || !a.project_id)) {
    throw new Error("This send wasn't checked when it was presented, so it can't run. It has to be presented again.");
  }
}

async function campaignProjectOf(ctx: ToolContext, explicit?: string) {
  const project = await boardProject(ctx, explicit);
  if (project.kind === "campaign") return project;
  // Something else was drawn since: the campaign is still the one the chat made.
  const newest = explicit ? null : await ctx.chatProject?.latest?.("campaign");
  if (!newest) throw new Error("This board isn't a campaign project yet. Call start_campaign after the design is picked.");
  return boardProject(ctx, newest);
}

const PIECE_SIZES: Record<string, BoardSizeKey> = {
  post: "square_post",
  postcard: "postcard_6x9",
  email: "email",
  flyer: "letter_flyer",
};

export const campaignTools = {
  start_campaign: tool({
    description:
      "Turn the board with a picked design into its campaign project. Use this when the person asks to build the campaign. The same board keeps the directions and gains the campaign workspace; the pieces are then placed beside the pick.",
    input: z.object({ project_id: projectInput }),
    beta: true,
    run: async (ctx, a) => {
      requireRole(ctx, OFFICE, "marketing");
      const project = await designBoard(ctx, a.project_id);
      if (!hasDesignMemory(project.design_memory)) throw new Error("Pick one design direction first, then build the campaign from it.");
      if (project.kind === "board") {
        const { error } = await ctx.db.from("assistant_projects").update({ kind: "campaign" } as never).eq("id", project.id).eq("kind", "board");
        if (error) throw new Error(friendly(error.message));
      } else if (project.kind !== "campaign") throw new Error("That project isn't a design board.");
      ctx.chatProject?.workIn?.(project.id);
      return { project: { ...project, kind: "campaign" }, url: `/assistant/boards/${project.id}` };
    },
  }),

  put_campaign_piece: tool({
    description:
      "Create or replace one campaign piece: the post picture (square_post), the postcard front (postcard_6x9 or postcard_4x6), the email (email) or the flyer (letter_flyer), at its exact marketing size unless the person asked for another. Write complete HTML with ids on every meaningful element, in the picked design's colors and type. For the email, write it the way mail apps read: one column, tables or simple blocks, its styles in a style tag or inline, and its links as full https addresses. Pictures use crewtavo:file/<file id>, never outside addresses. The caption for the post is words only: pass it to send_campaign_post, and place it on the board as a piece frame so the person can read it there.",
    input: z.object({
      project_id: projectInput,
      path: boardPathInput.describe("The piece's project path, such as pieces/post.html."),
      title: z.string().trim().min(1).max(160),
      kind: z.enum(["post", "postcard", "email", "flyer", "caption"]).describe("What the piece is. The caption is a small words-only frame; the others are sized to their marketing use."),
      html: z.string().min(1).max(200_000),
      expected_version: z.number().int().min(1).optional(),
      size: z.enum(["square_post", "portrait_post", "postcard_4x6", "postcard_6x9", "email", "letter_flyer"]).optional().describe("Only when the piece isn't its kind's usual size."),
      x: z.number().min(-100_000).max(100_000).optional(),
      y: z.number().min(-100_000).max(100_000).optional(),
      width: z.number().int().min(40).max(5000).optional(),
      height: z.number().int().min(40).max(5000).optional(),
    }),
    beta: true,
    run: async (ctx, a) => {
      // A campaign's pieces are marketing's, as the campaign itself is (start_campaign).
      requireRole(ctx, OFFICE, "marketing");
      const project = await campaignProjectOf(ctx, a.project_id);
      const sizeKey = a.size ?? PIECE_SIZES[a.kind];
      const size = a.kind === "caption" ? null : BOARD_SIZES[sizeKey as BoardSizeKey];
      const width = a.width ?? size?.width ?? 320;
      const height = a.height ?? size?.height ?? 120;
      if ((a.x == null) !== (a.y == null)) throw new Error("Give both x and y, or leave both out.");
      let x = a.x;
      let y = a.y;
      if (x == null) {
        const frames = await rows(ctx.db.from("assistant_board_frames").select("id, kind, x, y, width, height, picked").eq("project_id", project.id).limit(300));
        const pick = frames.find((frame) => frame.picked) ?? frames.find((frame) => frame.kind === "design");
        const pieces = frames.filter((frame) => ["post", "postcard", "email", "flyer", "caption"].includes(frame.kind));
        const anchor = pieces.length ? pieces.sort((left, right) => right.x - left.x)[0]! : pick;
        x = anchor ? Math.min(100_000, anchor.x + anchor.width + 80) : 0;
        y = anchor ? anchor.y : 0;
      }
      const { html, missing } = await withDesignPictures(ctx, project, sanitizeBoardHtml(a.html, { links: a.kind === "email" }));
      const written = await writeFrameFile(ctx, {
        project: project.id,
        path: a.path,
        title: a.title,
        kind: a.kind === "caption" ? "piece" : a.kind,
        page: "Campaign",
        html,
        x,
        y: y ?? 0,
        width,
        height,
        expectedVersion: a.expected_version,
        named: a.project_id,
      });
      const file = written.file;
      return { frame: written.frame, file: { path: file.path, version: file.version }, ...missingPictures(missing), [PROJECT_FILE_EDIT]: frameEdit(project.id, written) };
    },
  }),

  check_campaign: tool({
    description:
      "The deterministic finish check before the sends are presented: every piece filled in, the pictures of the post and postcard current (the browser draws them while the board is open), and the campaign's connections read. Call this before presenting what would go out; never say the campaign is ready without it.",
    input: z.object({ project_id: projectInput }),
    beta: true,
    run: async (ctx, a) => {
      requireRole(ctx, OFFICE, "marketing");
      const project = await campaignProjectOf(ctx, a.project_id);
      const pieces = await loadCampaignPieces(ctx.db, project.id);
      const { problems, ready } = checkCampaignPieces(pieces);
      const connections = await campaignConnections(ctx);
      const piecesOut = pieces.map((piece) => ({
        path: piece.frame.path,
        kind: piece.frame.kind,
        title: piece.frame.title,
        ready: !piece.problem,
        ...(piece.problem ? { problem: pieceProblemWords(piece.problem) } : {}),
        ...(piece.frame.kind === "postcard" ? { size: postcardSizeForFrame(piece.frame) } : {}),
      }));
      return {
        pieces: piecesOut,
        problems,
        ready,
        connections,
        note: pieces.length ? undefined : "No pieces yet: write them with put_campaign_piece.",
      };
    },
  }),

  campaign_send_facts: tool({
    description:
      "What the send card will say, before it's presented: how many clients each audience reaches now, who in a postcard audience has no mailing address, and how many opted out. Read this right before presenting the sends so the numbers are now, and put them in what you tell the person. Lob's price for a card is never read: it is in the business's Lob account, and the card says so.",
    input: z.object({
      postcard_audience: audienceInput.optional(),
      email_audience: audienceInput.optional(),
    }),
    beta: true,
    run: async (ctx, a) => {
      requireRole(ctx, OFFICE, "marketing");
      const out: Record<string, unknown> = {};
      if (a.postcard_audience) out.postcards = await postcardFacts(ctx.db, ctx.companyId, a.postcard_audience as CampaignAudience);
      if (a.email_audience) out.email = await emailFacts(ctx.db, adminClient(ctx.env), ctx.companyId, a.email_audience as CampaignAudience);
      return out;
    },
  }),

  send_campaign_post: tool({
    description:
      "Post the campaign's post piece, with its caption, to the connected networks — now or at scheduled_at. The picture is the piece's rendition exactly as the board shows it. This posts outside the business, so it always waits for the person's OK.",
    input: z.object({
      project_id: projectInput,
      piece_path: boardPathInput.describe("The post piece, such as pieces/post.html."),
      caption: z.string().max(2200).describe("The post's words, as reviewed on the board."),
      networks: z.array(z.enum(["facebook", "instagram", "google"])).min(1).max(3),
      scheduled_at: z.iso.datetime({ offset: true }).optional().describe("When it posts. Leave out to post now (it goes out within a minute)."),
      piece_version: pieceVersionInput,
    }),
    area: "marketing",
    beta: true,
    pin: async (ctx, a) => {
      const project = await cardProject(ctx, a.project_id);
      return { project_id: project, piece_version: await cardPieceVersion(ctx, project, a.piece_path) };
    },
    run: async (ctx, a) => {
      requireRole(ctx, OFFICE, "marketing");
      requirePinned(ctx, a);
      return executeCampaignPost(ctx.env, ctx.db, ctx.companyId, ctx.userId, {
        project_id: a.project_id ?? "",
        piece_path: a.piece_path,
        caption: a.caption,
        networks: a.networks,
        ...(a.scheduled_at ? { scheduled_at: a.scheduled_at } : {}),
        ...(a.piece_version !== undefined ? { piece_version: a.piece_version } : {}),
      });
    },
  }),

  send_campaign_postcards: tool({
    description:
      "Mail the campaign's postcard piece to its audience through the business's Lob account. The front is the piece's rendition at print sharpness; the back is the message. Say how many cards that is before calling this (campaign_send_facts). Crewtavo counts the cards again as the send is presented and that count is what the person approves: with a live Lob key, a count that has changed by the time of the OK refuses the send rather than mailing a different number. This mails real cards, so it always waits for the person's OK.",
    input: z.object({
      project_id: projectInput,
      piece_path: boardPathInput.describe("The postcard piece, such as pieces/postcard.html."),
      size: z.enum(["4x6", "6x9", "6x11"]).default("6x9"),
      name: z.string().trim().min(1).max(120).describe("The campaign's name in Crewtavo, such as Spring push."),
      message: z.string().max(2000).describe("The back of the card: the words, with the merge fields the postcards page uses."),
      audience: audienceInput,
      expected_count: z.number().int().min(0).max(10000).optional().describe("Filled in by Crewtavo when the send is presented: the cards the person approves. Leave it out."),
      piece_version: pieceVersionInput,
    }),
    area: "marketing",
    beta: true,
    pin: async (ctx, a) => {
      const project = await cardProject(ctx, a.project_id);
      const [version, facts] = await Promise.all([cardPieceVersion(ctx, project, a.piece_path), postcardFacts(ctx.db, ctx.companyId, a.audience as CampaignAudience)]);
      return { project_id: project, piece_version: version, size: a.size, expected_count: facts.count };
    },
    run: async (ctx, a) => {
      requireRole(ctx, OFFICE, "marketing");
      requirePinned(ctx, a);
      return executeCampaignPostcards(ctx.env, ctx.db, ctx.companyId, ctx.userId, {
        project_id: a.project_id ?? "",
        piece_path: a.piece_path,
        size: a.size,
        name: a.name,
        message: a.message,
        audience: a.audience as CampaignAudience,
        ...(a.expected_count !== undefined ? { expected_count: a.expected_count } : {}),
        ...(a.piece_version !== undefined ? { piece_version: a.piece_version } : {}),
        // A live Lob key spends the business's money: an owner's or admin's OK on Tavo's card, as on
        // the postcards page. An assistant from outside Crewtavo has no card to OK, so it never does.
        sendLive: ADMINS.includes(ctx.role) && Boolean(ctx.chatProject),
      });
    },
  }),

  send_campaign_email: tool({
    description:
      "Send the campaign's email piece to its audience, now or at scheduled_at. The piece's HTML is the email, its styles inlined and its links tracked as it goes, with the unsubscribe link and the company's postal address added to every one. Clients who unsubscribed or whose email an AI assistant put on file are never sent it. This emails many clients at once, so it always waits for the person's OK.",
    input: z.object({
      project_id: projectInput,
      piece_path: boardPathInput.describe("The email piece, such as pieces/email.html."),
      name: z.string().trim().min(1).max(120),
      subject: z.string().trim().min(1).max(200),
      audience: audienceInput,
      scheduled_at: z.iso.datetime({ offset: true }).optional(),
      expected_count: z.number().int().min(0).optional().describe("Filled in by Crewtavo when the send is presented: the clients it reaches. Leave it out."),
      piece_version: pieceVersionInput,
    }),
    area: "marketing",
    beta: true,
    pin: async (ctx, a) => {
      const project = await cardProject(ctx, a.project_id);
      const [version, facts] = await Promise.all([cardPieceVersion(ctx, project, a.piece_path), emailFacts(ctx.db, adminClient(ctx.env), ctx.companyId, a.audience as CampaignAudience)]);
      return { project_id: project, piece_version: version, expected_count: facts.count };
    },
    run: async (ctx, a) => {
      requireRole(ctx, OFFICE, "marketing");
      requirePinned(ctx, a);
      return executeCampaignEmail(ctx.env, ctx.db, ctx.companyId, ctx.userId, {
        project_id: a.project_id ?? "",
        piece_path: a.piece_path,
        name: a.name,
        subject: a.subject,
        audience: a.audience as CampaignAudience,
        ...(a.scheduled_at ? { scheduled_at: a.scheduled_at } : {}),
        ...(a.piece_version !== undefined ? { piece_version: a.piece_version } : {}),
      });
    },
  }),
};

/** Whether each send could go out now, connection-wise: the same reads the sends themselves make. */
export async function campaignConnections(ctx: ToolContext): Promise<{ meta: boolean; lob: boolean; email: boolean }> {
  const admin = adminClient(ctx.env);
  const [metaRow, lob, email] = await Promise.all([
    admin.from("integrations").select("status").match({ company_id: ctx.companyId, provider: "meta" }).maybeSingle(),
    companyLob(ctx.env, admin, ctx.companyId).catch(() => null),
    emailReady(ctx.env, ctx.companyId),
  ]);
  return { meta: metaRow.data?.status === "connected", lob: Boolean(lob), email };
}

function pieceProblemWords(problem: string): string {
  switch (problem) {
    case "empty": return "The piece is empty.";
    case "no_rendition": return "Its picture hasn't been drawn yet. It is drawn while the board is open.";
    case "stale_rendition": return "The piece changed after its picture was drawn. Open the board so it can be drawn again.";
    case "low_rendition": return "Its picture isn't sharp enough to print or post.";
    case "outside_pictures": return "It uses pictures from outside addresses, which mail apps can't be sure to draw. Use the project's own pictures.";
    default: return problem;
  }
}
