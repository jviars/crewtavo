/**
 * Pictures Tavo makes with AI, for a flyer, a post, an email or a website, on the business's own
 * OpenAI key (Apps → ChatGPT) and counted in what AI costs it. One is never taken for a photo of the
 * business's work: its name ends in "(AI)", its card says it was made with AI, the file itself says so
 * (lib/aiMade.ts), and it can't be saved among a record's photos (assistant-tools/chatFiles.ts).
 */
import { randomUUID } from "node:crypto";
import { pictureCost } from "@crewtavo/core/aiSpend";
import type { ChatPartFile } from "@crewtavo/core/assistantChat";
import { z } from "zod";
import { OpenAiProblem, pictureWithKey, type PictureAsk } from "../integrations/openai";
import { loadSecret } from "../integrations/tokens";
import { markAiMade } from "../lib/aiMade";
import { allowStrict } from "../lib/limit";
import { reserveStorage, snapshotsFrom } from "../lib/storageLimits";
import { adminClient } from "../lib/supabase";
import { holdToBudget, recordAiUse } from "../services/aiSpend";
import { removeStored } from "../services/planFiles";
import { boardProject } from "./boards";
import { MADE_FILE, storeMade } from "./files";
import { friendly, tool, type ToolContext } from "./tool";

/** Pictures one person may have made in an hour, and everyone at one company between them. */
const PER_PERSON = 30;
const PER_COMPANY = 100;
/** OpenAI says a hard one takes up to two minutes. */
const TAKES_MS = 170_000;

const SHAPES = { square: { width: 1024, height: 1024 }, wide: { width: 1536, height: 1024 }, tall: { width: 1024, height: 1536 } } as const;
const QUALITY = { draft: "low", standard: "medium", fine: "high" } as const;

/** What went wrong, for the model to tell the person. */
function pictureProblem(error: OpenAiProblem): string {
  if (error.kind === "declined") return "OpenAI wouldn't make that picture under its rules. Tell the person, and offer a different picture.";
  if (error.kind === "timeout") return "The picture took too long to make. Try once more, or a simpler one.";
  if (error.kind === "key") return "The OpenAI key on the Apps page can't make pictures. An owner or admin can check at platform.openai.com that the key works, and whether OpenAI wants the organization verified first.";
  if (error.kind === "usage_limit") return "The OpenAI key on the Apps page is out of credit or at its spending limit. An owner or admin can add credit at platform.openai.com.";
  if (error.kind === "model" || error.kind === "unsupported") return "The OpenAI key on the Apps page isn't let use OpenAI's picture models. An owner or admin can check what it's allowed to use at platform.openai.com.";
  if (error.kind === "busy") return "OpenAI is busy right now. Try again in a minute.";
  return "OpenAI couldn't make the picture just now. Try again in a minute.";
}

/** The picture's name without an ending, or the "(AI)" it's given. */
const plainName = (name: string) => name.replace(/\.(jpe?g|png|webp)$/i, "").replace(/\s*\(AI\)$/i, "").trim();

/** The picture a change starts from: one Tavo made in this chat, by the server's own record. */
async function pictureToChange(ctx: ToolContext, name: string): Promise<Uint8Array> {
  const made = [...(ctx.chatPictures?.() ?? [])].reverse();
  const file = made.find((f) => f.name === name) ?? made.find((f) => plainName(f.name).toLowerCase() === plainName(name).toLowerCase());
  if (!file) throw new Error(`There's no picture called ${name} that you made in this chat. ${made.length ? `Made here: ${made.map((f) => f.name).join(", ")}.` : "None has been made here yet."} A photo the person sent can't be changed: only pictures you made.`);
  const got = await adminClient(ctx.env).storage.from("files").download(file.path);
  if (got.error || !got.data) throw new Error(`${file.name} couldn't be opened. Make it afresh instead.`);
  return new Uint8Array(await got.data.arrayBuffer());
}

/** The picture among a board's files, where a design's picture slot can use it. */
async function putOnBoard(ctx: ToolContext, projectId: string, name: string, bytes: Uint8Array): Promise<string> {
  const admin = adminClient(ctx.env);
  const store = admin.storage.from("files");
  const id = randomUUID();
  const storagePath = `${ctx.companyId}/assistant-projects/${projectId}/${id}.jpg`;
  const slug = name.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "picture";
  const held = await reserveStorage(snapshotsFrom(() => admin), { company: ctx.companyId, user: ctx.userId, folder: "assistant-projects", bytes: bytes.byteLength, contentType: "image/jpeg", name });
  if (!held.ok) throw new Error(held.message);
  const stored = await store.upload(storagePath, bytes, { contentType: "image/jpeg", upsert: false });
  if (stored.error) {
    held.release();
    throw new Error("The picture couldn't be put on the board. Try again.");
  }
  const { data, error } = await ctx.db.rpc("assistant_project_picture_change", {
    p_project_id: projectId,
    p_path: `pictures/${slug}-ai-${id.slice(0, 4)}.jpg`,
    p_storage_path: storagePath,
    p_size_bytes: bytes.byteLength,
    ...(ctx.chatProject?.answerId ? { p_answer_id: ctx.chatProject.answerId } : {}),
    ...(ctx.chatProject?.runId ? { p_run_id: ctx.chatProject.runId } : {}),
    ...(ctx.chatProject?.callId ? { p_call_id: ctx.chatProject.callId } : {}),
    p_actor_kind: "assistant",
  });
  if (error) {
    held.release();
    await removeStored(store, [storagePath]);
    throw new Error(friendly(error.message));
  }
  held.stored();
  return (data as unknown as { file_id: string }).file_id;
}

export const pictureTools = {
  make_picture: tool({
    description:
      "Make a picture with AI from a description, for a flyer, postcard, post, email or website. It shows in the chat, marked as made with AI, and costs the business a few cents on its own OpenAI key, so make one at a time unless they ask for choices. Never use one as the business's own work: no finished job, before-and-after, client's property, crew member, truck with their name, or award. For those ask for their real photos. Describe the scene, the light, the angle and the style, and leave out words, logos, prices and phone numbers: those go in the design's own HTML.",
    input: z.object({
      description: z.string().trim().min(10).max(4000).describe("What the picture shows. With change, only what should be different."),
      name: z.string().trim().min(1).max(80).describe("A short name for the file, such as Spring lawn."),
      shape: z.enum(["square", "wide", "tall"]).default("square"),
      quality: z.enum(["draft", "standard", "fine"]).default("standard").describe("fine is for print, and costs more."),
      change: z.string().trim().max(120).optional().describe("The name of a picture you made in this chat, to change it and keep the rest as it is."),
      for_board: z.boolean().default(false).describe("Also put it among the board's files and get its crewtavo:file reference, for an img in a design."),
      project_id: z.uuid().optional().describe("With for_board, which board, when the chat isn't beside it."),
    }),
    beta: true,
    run: async (ctx, a) => {
      if (!ctx.chatPictures) throw new Error("Only Crewtavo's own AI chat can make pictures.");
      const admin = adminClient(ctx.env);
      const key = (await loadSecret(ctx.env, admin, ctx.companyId, "chatgpt").catch(() => null))?.api_key;
      if (!key) throw new Error("Making pictures needs the business's own OpenAI key. An owner or admin can add one under Apps → ChatGPT.");
      // Found before anything is paid for.
      const board = a.for_board || a.project_id
        ? await boardProject(ctx, a.project_id).catch((error: Error) => {
            throw a.project_id ? error : new Error("This chat isn't beside a board yet. Make one with create_board, then ask for the picture again with its project_id.");
          })
        : null;
      const from = a.change ? await pictureToChange(ctx, a.change) : undefined;
      await holdToBudget(admin, ctx.companyId, ctx.userId);
      if (!(await allowStrict(ctx.env, `tavopicture:person:${ctx.userId}`, PER_PERSON, 3600)) || !(await allowStrict(ctx.env, `tavopicture:company:${ctx.companyId}`, PER_COMPANY, 3600))) {
        throw new Error("That's as many pictures as can be made in an hour. More can be made later.");
      }
      const size = SHAPES[a.shape];
      const quality = QUALITY[a.quality];
      const ask: PictureAsk = { prompt: a.description, size: `${size.width}x${size.height}`, quality, ...(from ? { from } : {}) };
      const made = await pictureWithKey(ctx.env, key, ask, TAKES_MS).catch((error) => {
        throw error instanceof OpenAiProblem ? new Error(pictureProblem(error)) : error;
      });
      const cost = pictureCost(quality, size, made.usage);
      await recordAiUse(admin, { companyId: ctx.companyId, userId: ctx.userId }, made.model, { input: made.usage?.input_tokens ?? 0, cached: 0, cacheWrite: 0, output: made.usage?.output_tokens ?? 0 }, cost);
      await ctx.chatCost?.(cost);
      const bytes = markAiMade(made.bytes);
      const name = `${plainName(a.name) || "Picture"} (AI).jpg`;
      const path = await storeMade(ctx, bytes, "jpg");
      const file: ChatPartFile = { path, name, kind: "picture", meta: { bytes: bytes.byteLength, width: size.width, height: size.height } };
      let picture_ref: string | undefined;
      let board_problem: string | undefined;
      if (board) {
        // It's made and paid for: a board that won't take it is said, and the picture still shows.
        try {
          picture_ref = `crewtavo:file/${await putOnBoard(ctx, board.id, plainName(a.name), bytes)}`;
        } catch (error) {
          board_problem = error instanceof Error ? error.message : "It couldn't be put on the board.";
        }
      }
      return { file: name, shape: a.shape, made_with_ai: true, ...(picture_ref ? { picture_ref } : {}), ...(board_problem ? { not_on_the_board: board_problem } : {}), [MADE_FILE]: file };
    },
  }),
};
