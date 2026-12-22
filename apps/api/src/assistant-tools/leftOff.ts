/**
 * A roof estimate an assistant is about to send: what its packages left off and who's to see that, and
 * the roof's sections too low for shingles. The office is asked about both when it sends one itself
 * (the web app's SendEstimateDialog.tsx, over services/sendCheck.ts). Here the change's card shows
 * them. Where a change runs without a card, the send stops and says what to ask the person.
 */
import { andList } from "@crewtavo/core/andList";
import { translator, type Translate } from "@crewtavo/core/i18n";
import { leftOutReasonText } from "@crewtavo/core/leftOut";
import { localizedMeasuredLabel } from "@crewtavo/core/measuredLabels";
import { createHash } from "node:crypto";
import { z } from "zod";
import { checkEstimate, saveLeftOut, type LeftOutItem } from "../services/sendCheck";
import type { ToolContext } from "./tool";

const FILLED_IN = "Leave out: Crewtavo fills it in.";
/** What send_quote takes for it: the person's choice, and what its card says. */
export const leftOffInput = {
  not_included: z
    .array(z.string().trim().min(1).max(300))
    .max(200)
    .optional()
    .describe("Only for a roof estimate this tool said leaves something off, once the person has said what the homeowner should see as Not included: those lines, named as it named them. [] keeps them all to the office."),
  left_off: z.array(z.string()).optional().describe(FILLED_IN),
  warnings: z.array(z.string()).optional().describe(FILLED_IN),
  as_shown: z.array(z.object({ version: z.string() })).optional().describe(FILLED_IN),
  asked: z.string().max(100).optional().describe("Only after this tool stopped to have the person asked: the code it gave, once they've answered."),
};

const UNSIGNED = ["draft", "sent", "changes_requested"];
const nameOf = (i: LeftOutItem) => (i.option ? `${i.name} (${i.option})` : i.name);
const isNamed = (name: string, i: LeftOutItem) => [nameOf(i), i.name].some((n) => n.trim().toLowerCase() === name.trim().toLowerCase());

/** One line left off, why, and who sees that it is; with what the option's card promises, when the homeowner wouldn't. */
function lineOf(i: LeftOutItem, shown: boolean, t: Translate): string {
  const promise = !shown && i.promised
    ? ` ${i.option ? t("The {option} card says “{promised}”, so the homeowner should see it isn't included.", { option: i.option, promised: i.promised }) : t("The card says “{promised}”, so the homeowner should see it isn't included.", { promised: i.promised })}`
    : "";
  return `${nameOf(i)}: ${leftOutReasonText(i.reason, t)}. ${shown ? t("Shown to the homeowner as not included.") : t("Office only.")}${promise}`;
}

/** The sections too low for shingles, as the send dialog says it. */
function lowSlopes(sections: Awaited<ReturnType<typeof checkEstimate>>["lowSlope"], t: Translate): string[] {
  const named = (tooLow: boolean) => sections.filter((s) => s.tooLow === tooLow).map((s) => `${localizedMeasuredLabel(s.label, t)} (${s.pitch === "flat" ? t("flat", { context: "roof-in-sentence" }) : s.pitch})`);
  const [tooLow, low] = [named(true), named(false)];
  return [
    ...(tooLow.length === 1 ? [t("Too low for shingles: {names}. Price it as another system, like modified bitumen or TPO. ", { names: tooLow[0]! }).trim()] : []),
    ...(tooLow.length > 1 ? [t("Too low for shingles: {names}. Price them as another system, like modified bitumen or TPO. ", { names: andList(tooLow, t) }).trim()] : []),
    ...(low.length ? [t("Low slope: {names}. Shingles there need low-slope underlayment.", { names: andList(low, t) })] : []),
  ];
}

/**
 * What there is to say before this quote goes out, or null: it isn't a roof estimate, nothing's left
 * off, or it's been agreed to, and what it says stays as it was signed. `named` is what the person
 * wants the homeowner to see; without it, each line goes by what was chosen the last time, else by
 * whether the option's card promises it.
 */
export async function leftOff(ctx: ToolContext, quoteId: string, named?: readonly string[]) {
  const { quote, items, lowSlope } = await checkEstimate(ctx.db, ctx.companyId, quoteId);
  if (quote.status === "approved" && named?.length) throw new Error("This estimate is signed, so what it says isn't included stays as it was signed. Nothing was sent. To send it as it is, leave out not_included.");
  if (!UNSIGNED.includes(quote.status)) return null;
  const strange = named?.filter((name) => !items.some((i) => isNamed(name, i))) ?? [];
  if (strange.length) throw new Error(`${strange.join(", ")}: not left off this estimate, so nothing was sent. ${items.length ? `Left off: ${items.map(nameOf).join("; ")}.` : "Nothing is."}`);
  if (!items.length && !lowSlope.length) return null;
  const shown = items.filter((i) => (named ? named.some((name) => isNamed(name, i)) : i.shown));
  const lines = (t: Translate, of = items) => of.map((i) => lineOf(i, shown.includes(i), t));
  const [open, chosen] = [items.filter((i) => !i.decided), items.filter((i) => i.decided)];
  const english = translator("en");
  const low = lowSlopes(lowSlope, english);
  // The roof and its packages as they are now: what a card is OK'd for.
  const version = createHash("sha256").update(JSON.stringify([items.map((i) => [i.service_id, i.option_id, i.reason, i.promised ?? null]), lowSlope])).digest("hex").slice(0, 24);
  return {
    version,
    /**
     * What to ask the person first, when nobody has chosen for one of these lines yet or a section is
     * too low. It hands out the version, and the send wants it back: an answer that comes with the
     * first call, or was given for another roof, is nobody's.
     */
    toAsk:
      low.length || open.length
        ? [
            "Not sent yet: this roof estimate needs the person first.",
            ...(open.length ? [`Its packages left these off: ${lines(english, open).join(" ")} Ask whether the homeowner should see any of them as Not included. To price one instead, they mark the roof's edges on its map in Crewtavo, then press Update from the roof on the estimate: check with get_quote that the line is on it before you send.`] : []),
            ...low,
            ...(open.length && chosen.length ? [`Chosen before: ${lines(english, chosen).join(" ")}`] : []),
            open.length
              ? `Once they've answered, send it again with asked "${version}" and not_included: every line the homeowner should see${chosen.length ? ", the ones chosen before too" : ""}, or [] for none.`
              : `Once they've said to go ahead, send it again with asked "${version}".`,
          ].join(" ")
        : null,
    card: (t: Translate) => {
      const warnings = lowSlopes(lowSlope, t);
      return { not_included: shown.map(nameOf), ...(items.length && { left_off: lines(t) }), ...(warnings.length && { warnings }), as_shown: [{ version }], asked: undefined };
    },
    /** Keeps who sees what on the quote, with a note in its thread, as sending it from the dialog does. */
    save: async () => {
      if (items.length) await saveLeftOut(ctx.db, ctx.companyId, ctx.userId, quoteId, shown);
    },
    /** For the answer, once it's sent. */
    said: { ...(items.length && { left_off: lines(english) }), ...(low.length && { warnings: low }) },
  };
}
