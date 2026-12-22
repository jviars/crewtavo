/**
 * Tavo emailing the person it's talking with, when they ask for something by email or have a bot send
 * it as part of its ongoing work. It only ever goes to the address on that person's own account
 * (profiles.email): the tool takes no address, so nothing an AI read somewhere can have it write to
 * anybody else. That's why it runs without an OK, in a check nobody is there for too.
 *
 * Only in the person's own chat, a bot's conversation and a bot's checks (services/assistantChat.ts
 * toolsOffered), and never run twice when an answer is picked up again after a restart.
 */
import { isPlaceholderEmail } from "@crewtavo/core/email";
import { msg, translator } from "@crewtavo/core/i18n";
import { botPath } from "@crewtavo/core/ongoing";
import { z } from "zod";
import { renderEmail } from "../lib/email";
import { allowStrict } from "../lib/limit";
import { emailReady, sendEmail } from "../lib/notify";
import type { EmailAttachment } from "../lib/smtp";
import { adminClient } from "../lib/supabase";
import { chatFolder } from "../services/chatFolder";
import { companyArg, one, tool, type ToolContext } from "./tool";

/** The most one person is emailed by Tavo in a day, all their bots together. */
export const EMAILS_A_DAY = 20;
/** What goes with one email at most: past it, mail services start refusing. */
const FILES_MOST = 3;
const FILE_BYTES_MOST = 15 * 1024 * 1024;

const TYPES: Record<string, string> = {
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  pdf: "application/pdf", csv: "text/csv", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp",
};

/** An answer's words as an email's: headings and bold lose their marks, a table's row is a line, and a link to a record has its whole address. */
export function emailWords(markdown: string, base: string): string {
  return markdown
    .replace(/\r\n/g, "\n")
    .split("\n")
    .filter((line) => !/^\s*\|?(?:\s*:?-{3,}:?\s*\|?)+\s*$/.test(line))
    .map((line) => (/^\s*\|.*\|\s*$/.test(line) ? line.trim().slice(1, -1).split("|").map((cell) => cell.trim()).filter(Boolean).join(" · ") : line.replace(/^\s*#{1,6}\s+/, "").replace(/^(\s*)[*+]\s+/, "$1- ")))
    .join("\n")
    .replace(/!?\[([^\]]*)\]\((\S+?)\)/g, (_all, words: string, to: string) => {
      const link = to.startsWith("/") ? (base ? `${base}${to}` : "") : /^https?:\/\//.test(to) ? to : "";
      return link && link !== words ? `${words}: ${link}` : link || words;
    })
    .replace(/(\*\*|__|`|~~)/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** The files Tavo made in this chat that it named, read from the server's own list of them, never from a path it gives. */
async function attached(ctx: ToolContext, asked: string[]): Promise<EmailAttachment[]> {
  const folder = chatFolder(ctx.companyId, ctx.userId);
  const made = (ctx.chatMade?.() ?? []).filter((f) => f.path.startsWith(folder) && !f.path.includes("..")).reverse();
  const files: EmailAttachment[] = [];
  let bytes = 0;
  for (const name of asked) {
    const file = made.find((f) => f.path === name) ?? made.find((f) => f.name.toLowerCase() === name.trim().toLowerCase());
    if (!file) throw new Error(made.length ? `There's no file "${name}" that you made in this chat. It has: ${[...new Set(made.map((f) => f.name))].slice(0, 8).join("; ")}.` : "You haven't made a file in this chat to send. Make it first, then email it.");
    const { data, error } = await adminClient(ctx.env).storage.from("files").download(file.path);
    if (error || !data) throw new Error(`"${file.name}" isn't there anymore.`);
    const content = new Uint8Array(await data.arrayBuffer());
    if ((bytes += content.byteLength) > FILE_BYTES_MOST) throw new Error("Those files are too big to email (15 MB in all). Send it without them, with the link to this chat, where they can be downloaded.");
    files.push({ filename: file.name, contentType: TYPES[file.path.split(".").at(-1)!.toLowerCase()] ?? "application/octet-stream", content });
  }
  return files;
}

export const emailTools = {
  email_me: tool({
    description:
      "Email the person you're talking with, at the address on their own account. It never goes to anybody else, and you can't give an address. Use it when they ask for something by email, now or as part of ongoing work (\"email me who's late every Monday\"), not to repeat by email what you're telling them here. Send one email with everything in it. Files you made in this chat can go with it.",
    input: z.object({
      subject: z.string().trim().min(1).max(150),
      body: z.string().trim().min(1).max(20_000).describe("The whole message in plain words: short paragraphs, and lines starting with \"- \" for a list. Its link back to this chat is added for you."),
      files: z.array(z.string().min(1).max(300)).max(FILES_MOST).optional().describe("Files you made in this chat, by name."),
      ...companyArg,
    }),
    beta: true,
    run: async (ctx, a) => {
      const chatId = ctx.chatCheck?.chatId ?? ctx.chatProject?.chatId;
      const bot = ctx.chatCheck?.bot ?? ctx.chatOngoing?.bot;
      if (!ctx.chatOngoing && !ctx.chatCheck) throw new Error("Only the person's own chat with Tavo can email them.");
      const [person, company] = await Promise.all([
        one(ctx.db.from("profiles").select("email, locale").eq("user_id", ctx.userId).single(), "Their account"),
        one(ctx.db.from("companies").select("name").eq("id", ctx.companyId).single(), "The company"),
      ]);
      if (!person.email || isPlaceholderEmail(person.email)) throw new Error("Their account has no email address, so there's nowhere to send it. Tell them here instead.");
      if (!(await emailReady(ctx.env, ctx.companyId))) throw new Error("Email isn't set up in Crewtavo yet. An owner or admin can connect the company's email under Settings → Email. Tell them here instead.");
      const files = await attached(ctx, a.files ?? []);
      if (!(await allowStrict(ctx.env, `tavo-email:${ctx.companyId}:${ctx.userId}`, EMAILS_A_DAY, 86_400))) throw new Error(`Tavo has sent them ${EMAILS_A_DAY} emails in the last day, which is the most it sends. Tell them here instead.`);
      const t = translator(person.locale);
      const base = (ctx.env.APP_URL ?? "").replace(/\/$/, "");
      const link = base && (bot || chatId) ? `${base}${bot ? botPath(bot, chatId) : `/assistant/${chatId}`}` : null;
      const subject = a.subject.replace(/\s+/g, " ");
      const text = [emailWords(a.body, base), link].filter(Boolean).join("\n\n");
      const result = await sendEmail(
        ctx.env,
        {
          to: person.email,
          subject,
          // Only Crewtavo's own links may be buttons: the words can carry a link from a page Tavo read.
          ...renderEmail({ companyName: company.name, text, base: base || null, locale: person.locale, ...(link ? { buttons: { [link]: msg("Open the chat") } } : {}), footer: t(msg("Tavo wrote this with AI because you asked it to email you. It doesn't see replies to this email: answer in the chat.")) }),
          fromName: company.name,
          ...(files.length ? { attachments: files } : {}),
        },
        ctx.companyId,
      );
      if (!result.sent) throw new Error(`The email didn't go: ${result.reason ?? "the email service turned it down."} Tell them here instead.`);
      return { sent: true, to: "their own address", subject, ...(files.length ? { files: files.map((f) => f.filename) } : {}) };
    },
  }),
};
export const EMAIL_TOOL = "email_me";
