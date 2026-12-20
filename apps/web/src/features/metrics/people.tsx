/**
 * The team as Metrics shows it: each person's name, the color their face takes, their photo and
 * their role, from the team list (GET /team?with_subs=1, finance/shared useTeam), and the way a lead
 * source shows its real logo (Marketing's SourceMark) and its own color.
 */
import { ROLE_LABELS, type Role } from "@crewtavo/core/roles";
import { sourceMark, SourceMark } from "../marketing/SourceMark";
import { memberName, type TeamMember } from "../finance/shared";
import type { Who } from "./Parts";
import s from "./Metrics.module.css";
import { t } from "@/lib/i18n";

/** A team member as the list sends them: the role and photo come too. */
export type Member = TeamMember & { role?: Role; profile: (TeamMember["profile"] & { avatar_url?: string | null }) | null };

export interface Person extends Who { id: string; role: string | null }

/** Who someone is, by their id: their name, color, photo and role ("Crew lead", a sub's business). */
export function personOf(members: readonly Member[], id: string): Person {
  const m = members.find((x) => x.user_id === id);
  return {
    id,
    name: memberName(m),
    color: m?.profile?.color ?? null,
    photo: m?.profile?.avatar_url ?? null,
    role: m ? (m.sub ? m.sub.name : m.role && ROLE_LABELS[m.role] ? t(ROLE_LABELS[m.role]!) : null) : null,
  };
}

// As Marketing's lead sources color them (LeadSources.tsx): the networks in their brand's color, the
// usual ways in their own, anything else one of three more, and what's not recorded gray.
const COLORS: Array<[RegExp, string]> = [
  [/^(everything else|not recorded)$/i, "var(--src-other)"],
  [/google/i, "var(--src-google)"],
  [/facebook|\bfb\b/i, "var(--src-facebook)"],
  [/instagram/i, "var(--src-instagram)"],
  [/referr|word of mouth/i, "var(--mk-referral)"],
  [/postcard|mailer|flyer|direct mail/i, "var(--src-mail)"],
  [/\b(yard )?signs?\b/i, "var(--src-sign)"],
  [/\bbids?\b/i, "var(--src-bid)"],
  [/phone|\bcall/i, "var(--src-phone)"],
  [/e-?mail|newsletter/i, "var(--mk-email)"],
];
const SPARE = ["var(--src-x1)", "var(--src-x2)", "var(--src-x3)"];

/**
 * Each lead source's color, in the order they're listed. A website form is the website's pink,
 * lighter when nobody knows where the visit came from ("Website form · Google" is the form's, not Google's).
 */
export function sourceColorList(names: readonly string[]): string[] {
  let spare = 0;
  return names.map((n) => {
    if (n === "Website form") return "var(--mk-web-2)";
    if (n.startsWith("Website form") || /website|web form|\bform\b/i.test(n)) return "var(--src-web)";
    return COLORS.find(([pattern]) => pattern.test(n))?.[1] ?? SPARE[spare++] ?? "var(--src-other)";
  });
}

/** The fixed part of a generated lead source in the reader's language; a source the business typed stays exactly as typed. */
export function leadSourceText(name: string): string {
  if (name === "Not recorded") return t("Not recorded");
  if (name === "Website form") return t("Website form");
  if (name.startsWith("Website form · ")) return t("Website form · {source}", { source: name.slice("Website form · ".length) });
  return name;
}

/** A lead source's mark: the network's real logo, or a plain icon on a quiet tile; a website form keeps the globe. */
export function SourceName({ name }: { name: string }) {
  // i18n-ignore: canonical generated English lead-source names, translated for display by leadSourceText
  const markName = name.startsWith("Website form") ? "Website form" : name;
  const mark = sourceMark(markName);
  return (
    <>
      <span className={s.mark} data-icon={mark && "icon" in mark ? "" : undefined} aria-hidden="true">
        {mark && <SourceMark name={markName} size={mark && "icon" in mark ? 14 : 20} />}
      </span>
      <span>{leadSourceText(name)}</span>
    </>
  );
}
