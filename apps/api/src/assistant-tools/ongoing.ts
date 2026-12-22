/**
 * Ongoing work (core ongoing.ts): what Tavo keeps up by itself between chats, and the bots that keep
 * it up (services/assistantBots.ts). There is no screen for either: a person tells Tavo, and
 * list_ongoing_work, save_ongoing_work, remove_ongoing_work and save_bot are how it does what it's
 * told. In a bot's own conversation, setting work up and changing it runs as it's asked for; anywhere
 * else it waits for their OK, and so does removing it, or letting it search the web (core
 * ongoingRunsFreely). Whatever a check would change always waits. answer_card settles a card still
 * open in a bot's conversation for what they wrote about it. finish_check ends each check: the notes
 * the next one starts from, a line on what came of it, and whether its person needs to hear.
 *
 * None is offered in Team chat, to a helper, or to an assistant connected from outside (mcp.ts serves
 * only assistant-tools/index.ts), and a check can't set up more work by itself.
 */
import { ONGOING_AREA, chatTitle } from "@crewtavo/core/assistantChat";
import { msg, translator } from "@crewtavo/core/i18n";
import { BOT_ABOUT_CHARS, BOT_NAME_CHARS, botPath, CHECK_RESULT_CHARS, firstCheck, ONGOING_ASK_CHARS, ONGOING_EVERY, ONGOING_NOTES_CHARS, ONGOING_TITLE_CHARS, rhythmWords, timesOf, type OngoingTimes } from "@crewtavo/core/ongoing";
import { formatter } from "@crewtavo/core/format";
import { z } from "zod";
import { mustWrite } from "../lib/dbWrite";
import { adminClient } from "../lib/supabase";
import { botById, firstBot, newBot } from "../services/assistantBots";
import { changed, one, rows, tool, type ToolContext } from "./tool";

const ONLY_OWN_CHAT = "Ongoing work is set up in the person's own chat with Tavo, when they ask for it.";
const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] as const;

const COLUMNS = "id, title, prompt, every_unit, time_of_day, fire_at, timezone, active, web, notes, last_fired_at, last_chat_id, bot_id, user_id";
interface OngoingRow {
  id: string;
  title: string;
  prompt: string;
  every_unit: string | null;
  time_of_day: string;
  fire_at: string;
  timezone: string;
  active: boolean;
  web: boolean;
  notes: string;
  last_fired_at: string | null;
  last_chat_id: string | null;
  bot_id: string | null;
  user_id: string;
}

/** Whether what's being saved is the person's own work, or new: an owner may pause anyone's, which always asks. */
export async function isOwnWork(ctx: Pick<ToolContext, "db" | "companyId" | "userId">, input: unknown): Promise<boolean> {
  const id = (input as { id?: unknown } | null)?.id;
  if (id === undefined) return true;
  const { data } = await ctx.db.from("assistant_scheduled_prompts").select("user_id").eq("company_id", ctx.companyId).eq("id", String(id)).maybeSingle();
  return data?.user_id === ctx.userId;
}

/** What was just saved without a card, in a line under the answer: its name, and when it's checked. */
export async function ongoingReceipt(ctx: Pick<ToolContext, "db" | "userId">, id: string, locale: string | null | undefined): Promise<string | null> {
  const { data } = await ctx.db.from("assistant_scheduled_prompts").select(COLUMNS).eq("user_id", ctx.userId).eq("id", id).maybeSingle();
  if (!data) return null;
  const row = data as unknown as OngoingRow;
  const t = translator(locale);
  return `${ongoingName(row)} · ${row.active ? rhythmWords(timesOf(row), t) : t(msg("Paused"))}`;
}

/** What it's called: its name, or the start of what it's asked where it was scheduled without one. */
export const ongoingName = (row: { title?: string | null; prompt: string }) => row.title?.trim() || chatTitle(row.prompt).slice(0, ONGOING_TITLE_CHARS);

const saveInput = z.object({
  id: z.uuid().optional().describe("Only to change work already set up: its id, from list_ongoing_work or a check's note. Leave out what stays as it is."),
  name: z.string().trim().min(1).max(ONGOING_TITLE_CHARS).optional().describe("A few words it's known by: Overdue invoices, Morning briefing."),
  what: z.string().trim().min(1).max(ONGOING_ASK_CHARS).optional().describe("What to do at each check, as they'd say it to you (\"Tell me who is late\"), making sense on its own months from now: what to look at, what counts as worth telling them, what to propose, and every wish of theirs about it (\"leave Birch Lane alone until the 15th\", \"only over $500\"). If they want a report every time, say so. To change it, send the whole of it with your change made: your note has it as it is now."),
  every: z.enum(ONGOING_EVERY).optional().describe("How often. weekday is Monday to Friday; day is the weekend too. Never more than once a day."),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional().describe("HH:MM, where the business is. 07:00 if they don't say."),
  weekday: z.enum(DAYS).optional().describe("For every week: which day."),
  month_day: z.number().int().min(1).max(28).optional().describe("For every month: which day of it."),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("For once: its day."),
  web: z.boolean().optional().describe("Whether a check may search the web. Off unless the work needs it."),
  on: z.boolean().optional().describe("false pauses it, true starts it again."),
  bot: z.uuid().optional().describe("Which of their bots keeps it up, by its id. Leave out for the one you're talking as, or their first one from an ordinary chat."),
});
type SaveInput = z.infer<typeof saveInput>;

/** Whose work a tool may reach: the person's own, and for an owner or admin anyone's, to pause or remove it. */
const seesAll = (ctx: Pick<ToolContext, "role">) => ctx.role === "owner" || ctx.role === "admin";
type Asker = Pick<ToolContext, "db" | "companyId" | "userId" | "role">;

async function mine(ctx: Asker, id: string): Promise<OngoingRow> {
  const found = (await rows<OngoingRow>(ctx.db.from("assistant_scheduled_prompts").select(COLUMNS).eq("company_id", ctx.companyId).eq("id", id))).find((row) => row.user_id === ctx.userId || seesAll(ctx));
  if (!found) throw new Error("There's no ongoing work of theirs by that id. Look it up with list_ongoing_work.");
  return found;
}

/** What a save would leave: worked out once for the card, and again as it's made. */
async function planned(ctx: Asker & Pick<ToolContext, "timezone">, a: SaveInput) {
  const now = a.id ? await mine(ctx, a.id) : null;
  if (now && now.user_id !== ctx.userId && Object.entries(a).some(([key, value]) => value !== undefined && key !== "id" && !(key === "on" && value === false))) throw new Error("That's someone else's ongoing work, which runs as them: it can be paused or removed for them, not changed.");
  if (!now && (!a.what || !a.every)) throw new Error("New ongoing work needs what to do at each check (what) and how often (every).");
  const was = now ? timesOf(now) : null;
  const when: OngoingTimes = {
    every: a.every ?? was!.every,
    time: a.time ?? was?.time ?? "07:00",
    weekday: a.weekday ? DAYS.indexOf(a.weekday) : (was?.weekday ?? 1),
    monthDay: a.month_day ?? was?.monthDay ?? 1,
    date: a.date ?? was?.date,
  };
  const timesChange = !now || [a.every, a.time, a.weekday, a.month_day, a.date].some((v) => v !== undefined);
  const active = a.on ?? now?.active ?? true;
  // One started again picks up at its next time: the one it had may have passed while it was off.
  const next = timesChange || (active && !now?.active) ? firstCheck(when, ctx.timezone) : new Date(now!.fire_at);
  if (!next) throw new Error("That time has passed. Give a day and time still ahead.");
  const prompt = a.what ?? now!.prompt;
  const title = a.name ?? (now ? now.title : chatTitle(prompt).slice(0, ONGOING_TITLE_CHARS));
  return { now, when, next, timesChange, active, prompt, title, web: a.web ?? now?.web ?? false };
}

/** What the card that asks to save it says: all of new work, and only what changes of work already there. */
export async function ongoingDetails(ctx: Asker & Pick<ToolContext, "timezone">, tool: string, given: unknown, locale: string | null | undefined): Promise<Array<[string, string]>> {
  if (tool === "save_bot") {
    const parsed = botInput.safeParse(given);
    return parsed.success ? [...(parsed.data.name ? [["Name", parsed.data.name] as [string, string]] : []), ...(parsed.data.about ? [["What it looks after", parsed.data.about] as [string, string]] : []), ...(parsed.data.auto ? [["Auto", translator(locale)(AUTO_MEANS)] as [string, string]] : [])] : [];
  }
  if (tool === "remove_ongoing_work") {
    const parsed = removeInput.safeParse(given);
    if (!parsed.success) return [];
    const row = await mine(ctx, parsed.data.id);
    return [["Name", ongoingName(row)], ["When", rhythmWords(timesOf(row), translator(locale))]];
  }
  const parsed = saveInput.safeParse(given);
  if (!parsed.success) return [];
  const a = parsed.data;
  const plan = await planned(ctx, a);
  const out: Array<[string, string]> = [["Name", ongoingName({ title: plan.title, prompt: plan.prompt })]];
  if (a.what) out.push(["What it does", a.what]);
  if (plan.timesChange) out.push(["When", rhythmWords(plan.when, translator(locale))]);
  if (plan.active && (plan.timesChange || (plan.now && !plan.now.active))) out.push(["Next check", formatter(translator(locale).locale).dateTime(plan.next, ctx.timezone)]);
  if (a.web !== undefined) out.push(["Searches the web", a.web ? "Yes" : "No"]);
  if (a.on !== undefined && plan.now) out.push(["Active", a.on ? "Yes" : "No"]);
  return out;
}

/** What turning Auto on is, on its card, in Crewtavo's words whatever the AI says of it. */
const AUTO_MEANS = msg("Makes the changes you plainly ask for, without an Approve. Campaigns, public posts, people's access, rules and settings still ask, and so does anything that doesn't match what you wrote.");
const ROLE_ASKS_FIRST = "Their role has the AI ask before every change, so this bot can't be on Auto. An owner or admin can change that in Crewtavo, under Settings → AI assistants.";

const removeInput = z.object({ id: z.uuid().describe("Its id, from list_ongoing_work or your note.") });
const botInput = z.object({
  bot: z.union([z.literal("new"), z.uuid()]).optional().describe("\"new\" to make another bot, or the id of the one to change. Leave out for the one you're talking as."),
  name: z.string().trim().min(1).max(BOT_NAME_CHARS).optional().describe("What it's called: a word or three, for what it does (Invoices, Lead desk, Morning crew)."),
  about: z.string().trim().max(BOT_ABOUT_CHARS).optional().describe("What it looks after and how they like it done, in a sentence or two. Replaces what was there."),
  auto: z.boolean().optional().describe("Auto, for the bot you're talking as only: true has the changes they plainly ask for made without an Approve, false goes back to asking first. Only when they ask for it themselves; never suggest it."),
});

/** A bot named by its id, once it's known to be this person's. */
async function botFor(ctx: Pick<ToolContext, "env" | "companyId" | "userId">, id: string | undefined): Promise<string | undefined> {
  if (id && !(await botById(adminClient(ctx.env), ctx, id))) throw new Error("There's no bot of theirs by that id. Look it up with list_ongoing_work.");
  return id;
}

export const ongoingTools = {
  list_ongoing_work: tool({
    description: "Lists the ongoing work Tavo keeps up for this person between chats: its name, what it does, how often, when it's next checked, the notes it left itself, what came of the last check, and which of their bots keeps it up. Lists their bots too.",
    input: z.object({ everyone: z.boolean().default(false).describe("For an owner or admin: the rest of the team's too, which they may pause or remove.") }),
    beta: true,
    run: async (ctx, a) => {
      if (!ctx.chatOngoing) throw new Error(ONLY_OWN_CHAT);
      const everyone = a.everyone && seesAll(ctx);
      const query = ctx.db.from("assistant_scheduled_prompts").select(COLUMNS).eq("company_id", ctx.companyId).order("created_at", { ascending: false });
      const [all, bots] = await Promise.all([
        rows<OngoingRow>(everyone ? query : query.eq("user_id", ctx.userId)),
        rows<{ id: string; title: string; bot_about: string }>(ctx.db.from("assistant_chats").select("id, title, bot_about").eq("company_id", ctx.companyId).eq("user_id", ctx.userId).not("bot_look", "is", null).order("created_at")),
      ]);
      const last = all.map((row) => row.last_chat_id).filter((id): id is string => Boolean(id));
      const others = [...new Set(all.map((row) => row.user_id).filter((id) => id !== ctx.userId))];
      const [chats, people] = await Promise.all([
        last.length ? rows<{ id: string; check_result: string }>(ctx.db.from("assistant_chats").select("id, check_result").in("id", last)) : [],
        others.length ? rows<{ user_id: string; full_name: string | null }>(ctx.db.from("profiles").select("user_id, full_name").in("user_id", others)) : [],
      ]);
      const f = formatter("en");
      return {
        ongoing_work: all.map((row) => {
          const bot = bots.find((b) => b.id === row.bot_id);
          const theirs = row.user_id === ctx.userId;
          return {
            id: row.id,
            name: ongoingName(row),
            what: row.prompt,
            when: rhythmWords(timesOf(row), translator("en")),
            on: row.active,
            ...(row.active ? { next_check: f.dateTime(row.fire_at, ctx.timezone) } : {}),
            searches_the_web: row.web,
            ...(theirs ? (row.notes ? { notes: row.notes } : {}) : { person: people.find((p) => p.user_id === row.user_id)?.full_name ?? "someone on the team" }),
            ...(row.last_fired_at ? { last_check: { when: f.dateTime(row.last_fired_at, ctx.timezone), result: chats.find((c) => c.id === row.last_chat_id)?.check_result || null } } : {}),
            ...(bot ? { bot: bot.title, page: botPath(bot.id) } : {}),
          };
        }),
        bots: bots.map((b) => ({ id: b.id, name: b.title, ...(b.bot_about ? { looks_after: b.bot_about } : {}), page: botPath(b.id) })),
      };
    },
  }),

  save_ongoing_work: tool({
    description:
      "Sets up work Tavo keeps up by itself between chats, or changes, pauses or restarts it. Use it when the person wants something watched, chased or done regularly (\"every morning\", \"keep after unpaid invoices\", \"let me know if a quote goes quiet\"), or a reminder at a time (every once: it arrives on that minute). At each check Tavo works alone with the notes it left itself, tells the person only when something needs them, and holds every change for their OK. What it has to say arrives as a message in Tavo Bot, from the bot that keeps it up. In a bot's own conversation this is done as soon as they ask; in any other chat they OK it first, and searching the web always asks. Something they want remembered about work already there goes in its what. Each check is a full answer on the company's AI, so pick the least often that does the job. Not for something that should start when a record changes (a request coming in, a quote approved): that's watch_for.",
    input: saveInput,
    area: ONGOING_AREA,
    beta: true,
    // Worked out before the card, so one that can't be saved tells the model why instead of asking for an OK.
    pin: async (ctx, a) => {
      await planned(ctx, a);
      await botFor(ctx, a.bot);
      return {};
    },
    run: async (ctx, a) => {
      if (!ctx.chatOngoing) throw new Error(ONLY_OWN_CHAT);
      const plan = await planned(ctx, a);
      const when = { on: plan.active, ...(plan.active ? { next_check: formatter("en").dateTime(plan.next, ctx.timezone) } : {}) };
      const now = new Date().toISOString();
      if (plan.now && plan.now.user_id !== ctx.userId) {
        await changed(ctx.db.from("assistant_scheduled_prompts").update({ active: false, updated_at: now }).eq("id", plan.now.id).select("id"), "That ongoing work");
        return { id: plan.now.id, name: ongoingName(plan.now), ...when };
      }
      const given = await botFor(ctx, a.bot);
      const bot = given ?? plan.now?.bot_id ?? ctx.chatOngoing.bot ?? (await firstBot(adminClient(ctx.env), ctx));
      const row = {
        title: plan.title,
        prompt: plan.prompt,
        every_unit: plan.when.every === "once" ? null : plan.when.every,
        time_of_day: `${plan.when.time}:00`,
        fire_at: plan.next.toISOString(),
        timezone: plan.now && !plan.timesChange ? plan.now.timezone : ctx.timezone,
        active: plan.active,
        web: plan.web,
        bot_id: bot,
      };
      let id = a.id;
      if (id) await changed(ctx.db.from("assistant_scheduled_prompts").update({ ...row, updated_at: now }).eq("user_id", ctx.userId).eq("id", id).select("id"), "That ongoing work");
      else id = (await one(ctx.db.from("assistant_scheduled_prompts").insert({ company_id: ctx.companyId, user_id: ctx.userId, ...row }).select("id").single(), "The ongoing work")).id;
      return { id, name: ongoingName(row), when: rhythmWords(plan.when, translator("en")), ...when, ...(bot === ctx.chatOngoing.bot ? {} : { page: botPath(bot) }) };
    },
  }),

  remove_ongoing_work: tool({
    description: "Stops ongoing work for good and forgets its notes. What it already told them stays in the conversation. To stop it for a while, pause it with save_ongoing_work instead.",
    input: removeInput,
    area: ONGOING_AREA,
    beta: true,
    destructive: true,
    pin: async (ctx, a) => {
      await mine(ctx, a.id);
      return {};
    },
    run: async (ctx, a) => {
      if (!ctx.chatOngoing) throw new Error(ONLY_OWN_CHAT);
      const row = await mine(ctx, a.id);
      await changed(ctx.db.from("assistant_scheduled_prompts").delete().eq("id", row.id).select("id"), "That ongoing work");
      return { removed: ongoingName(row) };
    },
  }),

  save_bot: tool({
    description:
      "Names one of the person's bots on the Tavo Bot page, says what it looks after, or makes a new one. Each bot is one lasting conversation they text like a coworker, with its own ongoing work. Make a new one when they ask for a bot, or when what they want kept up is a job of its own; otherwise the bot they have takes it. Deleting a bot is theirs to do, from the menu by its name. Also turns Auto on or off for the bot you're talking as (\"stop asking me every time\", \"ask me first again\").",
    input: botInput,
    area: ONGOING_AREA,
    beta: true,
    pin: async (ctx, a) => {
      if (a.auto && !ctx.chatOngoing?.mayAuto) throw new Error(ROLE_ASKS_FIRST);
      return {};
    },
    run: async (ctx, a) => {
      if (!ctx.chatOngoing) throw new Error(ONLY_OWN_CHAT);
      const admin = adminClient(ctx.env);
      if (a.auto !== undefined && (!ctx.chatOngoing.bot || (a.bot ?? ctx.chatOngoing.bot) !== ctx.chatOngoing.bot)) throw new Error("Auto is turned on or off in that bot's own conversation, or from the menu by its name there.");
      if (a.bot === "new") {
        if (!a.name) throw new Error("Give the new bot a name.");
        const id = await newBot(admin, ctx, { name: a.name, about: a.about });
        return { id, name: a.name, page: botPath(id) };
      }
      const id = (await botFor(ctx, a.bot)) ?? ctx.chatOngoing.bot;
      if (!id) throw new Error("Say which bot: its id from list_ongoing_work, or \"new\" to make one.");
      if (!a.name && a.about === undefined && a.auto === undefined) throw new Error("Give its name, or what it looks after.");
      await mustWrite(admin.from("assistant_chats").update({ ...(a.name ? { title: a.name } : {}), ...(a.about !== undefined ? { bot_about: a.about } : {}), ...(a.auto !== undefined ? { bot_auto: a.auto } : {}) }).eq("id", id).eq("user_id", ctx.userId));
      return { id, ...(a.name ? { name: a.name } : {}), ...(a.auto !== undefined ? { auto: a.auto } : {}), saved: true, ...(id === ctx.chatOngoing.bot ? {} : { page: botPath(id) }) };
    },
  }),

  answer_card: tool({
    description:
      "Settles a card still open in this conversation, for what the person just wrote about it. Your note lists the open cards with their ids. ok true makes that change exactly as its card shows it, and only works when their message is a plain yes to it (\"yes\", \"go ahead\", \"send it\"); ok false takes the card back, when they say no to it or want something different, in which case propose the new version too.",
    input: z.object({
      id: z.string().trim().min(1).max(200).describe("The card's id, from your note."),
      ok: z.boolean().describe("true: they said yes, make the change. false: take the card back, nothing is changed."),
    }),
    beta: true,
    run: async (ctx, a) => {
      if (!ctx.chatCards) throw new Error("Cards are answered in the person's own conversation with their bot.");
      return ctx.chatCards(a.id, a.ok);
    },
  }),

  finish_check: tool({
    description:
      "Ends a check of ongoing work. Call it once, when you've looked at everything, and in the same step make the changes you propose. The notes replace the old ones, so carry over what still matters.",
    input: z.object({
      notes: z.string().trim().max(ONGOING_NOTES_CHARS).describe("For your next check, in short plain lines, under 1,500 characters: what you found with its figures and dates, so the next check can tell what changed; what you've already told them or proposed; what they said no to. Nothing they'd be surprised to read: they can ask to see these notes."),
      result: z.string().trim().min(1).max(CHECK_RESULT_CHARS).describe("What came of this check, in one short line in their language, as it reads on their phone or in a list: \"3 invoices over 30 days, $4,210 in all\", \"Nothing new since Monday\"."),
      tell: z.boolean().describe("true when there's something they'd want to know or decide, and always when they asked for a report each time (a briefing, a summary). false when nothing has changed since the last check or nothing needs them: they aren't told, and your answer isn't shown."),
    }),
    beta: true,
    run: async (ctx, a) => {
      const check = ctx.chatCheck;
      if (!check) throw new Error("This chat isn't a check of ongoing work.");
      const admin = adminClient(ctx.env);
      await mustWrite(admin.from("assistant_scheduled_prompts").update({ notes: a.notes, updated_at: new Date().toISOString() }).eq("id", check.promptId).eq("user_id", ctx.userId));
      // Quiet only while nobody is there: a check its person has answered stays in the conversation.
      const quiet = check.unattended && !a.tell;
      await mustWrite(admin.from("assistant_chats").update({ check_result: a.result.replace(/\s+/g, " "), quiet }).eq("id", check.chatId).eq("user_id", ctx.userId));
      return { saved: true, now: quiet ? "They won't be told. Close with one short sentence." : "Make any change you propose now, with its tool, if you haven't yet: its card goes under your message. Then write them your message, whole, what matters first." };
    },
  }),
};
