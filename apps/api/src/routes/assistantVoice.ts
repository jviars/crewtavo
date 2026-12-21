/**
 * Talking to Tavo: a recording written out into words, for the message box (voice typing) and for a
 * site walk, which comes a couple of minutes at a time (apps/web features/assistant/talk.ts). It's
 * done by OpenAI on the company's own key (Apps → ChatGPT) and counted in what AI costs them. The
 * recording is passed on and never stored: only its words go back, to the person who made it.
 */
import { transcribeCost } from "@crewtavo/core/aiSpend";
import { WALK_PIECE_BYTES } from "@crewtavo/core/siteWalk";
import { msg } from "@crewtavo/core/i18n";
import { Hono } from "hono";
import { tavoBeta, type AppEnv } from "../env";
import { OpenAiProblem, transcribe } from "../integrations/openai";
import { loadSecret } from "../integrations/tokens";
import { requireCompany, requireUser } from "../lib/auth";
import { HttpError } from "../lib/http";
import { allowStrict } from "../lib/limit";
import { adminClient } from "../lib/supabase";
import { holdToBudget, recordAiUse } from "../services/aiSpend";
import { keyProblem } from "../services/ai";
import { companyOf } from "../services/assistantShared";
import { OFF, ROLE_OFF } from "./assistant";

export const assistantVoice = new Hono<AppEnv>();

/** Pieces one person may have written out in an hour, and everyone at one company between them: a walk is about 25 an hour. */
const PER_PERSON = 150;
const PER_COMPANY = 600;
const KINDS = /^audio\/(webm|mp4|m4a|x-m4a|ogg|aac|mpeg|wav)$/;

assistantVoice.post("/assistant/voice", requireUser, requireCompany(), async (c) => {
  if (!tavoBeta(c.env)) throw new HttpError(404, msg("Not found"));
  const admin = adminClient(c.env);
  const company = await companyOf(admin, c.var.companyId);
  if (!company.enabled) throw new HttpError(403, OFF);
  if (company.limitFor(c.var.role) === "off") throw new HttpError(403, ROLE_OFF);
  const file = (await c.req.parseBody()).audio;
  if (!(file instanceof File) || !file.size || !KINDS.test(file.type.split(";")[0]!.toLowerCase())) throw new HttpError(400, msg("That recording couldn't be read."));
  if (file.size > WALK_PIECE_BYTES) throw new HttpError(413, msg("That recording is too long to write out in one go."));
  const key = (await loadSecret(c.env, admin, c.var.companyId, "chatgpt").catch(() => null))?.api_key;
  if (!key) throw new HttpError(501, msg("Writing out a recording needs an OpenAI key. An owner or admin can add one under Apps → ChatGPT."));
  await holdToBudget(admin, c.var.companyId, c.var.userId);
  // Counted before it's sent, and turned away when it can't be: each one is paid for.
  if (!(await allowStrict(c.env, `tavovoice:person:${c.var.userId}`, PER_PERSON, 3600)) || !(await allowStrict(c.env, `tavovoice:company:${c.var.companyId}`, PER_COMPANY, 3600))) {
    throw new HttpError(429, msg("That's a lot of recording for one hour. Wait a while and try again."));
  }
  try {
    const { words, model } = await transcribe(c.env, key, { body: file, fileName: file.name || "recording.webm" }, 90_000);
    await recordAiUse(admin, { companyId: c.var.companyId, userId: c.var.userId }, model, { input: 0, cached: 0, cacheWrite: 0, output: 0 }, transcribeCost(Number(c.req.query("seconds")), file.size));
    return c.json({ words });
  } catch (error) {
    if (!(error instanceof OpenAiProblem)) throw error;
    // 400 for what only a person can put right; anything else may pass, and the recorder tries it again.
    if (error.kind === "model" || error.kind === "unsupported") throw new HttpError(400, msg("The OpenAI key on the Apps page can't write out recordings. Check what it's allowed to use at platform.openai.com."));
    if (error.kind === "timeout") throw new HttpError(504, msg("Writing it out took too long. Try again."));
    const problem = keyProblem(error, {}, "");
    throw error.kind === "key" || error.kind === "usage_limit" ? new HttpError(400, problem.message) : problem;
  }
});
