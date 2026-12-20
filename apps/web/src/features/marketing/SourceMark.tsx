/**
 * A network's or a lead source's mark, so Marketing's lists read at a glance (Buffer and Later badge
 * each post with its network). Google, Facebook, Instagram and the other networks show their real,
 * current logo (assets/social, sources in its README). The usual ways work comes in (a referral, a
 * call, a postcard, a yard sign, a bid, the website, an email) show as a plain icon. Anything else
 * has none.
 */
import { Icon, type IconName } from "@/components/ui/Icon";
import googleBusiness from "@/assets/apps/google-business.svg";
import bluesky from "@/assets/social/bluesky.svg";
import facebook from "@/assets/social/facebook.svg";
import google from "@/assets/social/google.svg";
import instagram from "@/assets/social/instagram.svg";
import linkedin from "@/assets/social/linkedin.svg";
import nextdoor from "@/assets/social/nextdoor.svg";
import pinterest from "@/assets/social/pinterest.svg";
import quora from "@/assets/social/quora.svg";
import reddit from "@/assets/social/reddit.svg";
import snapchat from "@/assets/social/snapchat.svg";
import threadsDark from "@/assets/social/threads-dark.svg";
import threads from "@/assets/social/threads.svg";
import tiktokDark from "@/assets/social/tiktok-dark.svg";
import tiktok from "@/assets/social/tiktok.svg";
import xDark from "@/assets/social/x-dark.svg";
import x from "@/assets/social/x.svg";
import youtube from "@/assets/social/youtube.svg";
import styles from "./Presence.module.css";

/** A logo, with the brand's own version for a dark screen where it has one (X, Threads and TikTok). */
export type Mark = { logo: string; dark?: string } | { icon: IconName };

// First match wins, so "Website form · Google" is Google's, and Google Business Profile (where posts
// go: Social passes its name for the "google" network) is its storefront rather than the G.
const MARKS: Array<[RegExp, Mark]> = [
  [/google business|business profile/i, { logo: googleBusiness }],
  [/google/i, { logo: google }],
  [/facebook|\bfb\b/i, { logo: facebook }],
  [/instagram/i, { logo: instagram }],
  [/youtube/i, { logo: youtube }],
  [/tiktok/i, { logo: tiktok, dark: tiktokDark }],
  [/^x$|^x \(twitter\)$|twitter|\bx\.com\b/i, { logo: x, dark: xDark }],
  [/linkedin/i, { logo: linkedin }],
  [/pinterest/i, { logo: pinterest }],
  [/reddit/i, { logo: reddit }],
  [/nextdoor/i, { logo: nextdoor }],
  [/threads/i, { logo: threads, dark: threadsDark }],
  [/bluesky/i, { logo: bluesky }],
  [/snapchat/i, { logo: snapchat }],
  [/quora/i, { logo: quora }],
  [/referr|referid|word of mouth/i, { icon: "handshake" }],
  [/postcard|mailer|flyer|direct mail/i, { icon: "mailbox" }],
  [/\b(yard )?signs?\b/i, { icon: "signpost" }],
  [/\bbids?\b/i, { icon: "gavel" }],
  [/phone|\bcall/i, { icon: "phone" }],
  // Not "Campaign": a tagged link may be a flyer's QR code as much as an email.
  [/e-?mail|newsletter/i, { icon: "mail" }],
  [/website|web form|\bform\b/i, { icon: "globe" }],
];

/** The mark for a network ("facebook") or a lead source as it's written ("Yard sign"), or null. */
export function sourceMark(name: string | null | undefined): Mark | null {
  return name ? (MARKS.find(([pattern]) => pattern.test(name))?.[1] ?? null) : null;
}

/** Decorative: the name it marks is always written beside it. */
export function SourceMark({ name, size = 14 }: { name: string | null | undefined; size?: number }) {
  const mark = sourceMark(name);
  if (!mark) return null;
  if ("icon" in mark) {
    return (
      <span aria-hidden="true" style={{ display: "inline-grid", placeItems: "center", flex: "none", color: "var(--text-3)" }}>
        <Icon name={mark.icon} size={size} />
      </span>
    );
  }
  const box = { width: size, height: size };
  return (
    <span aria-hidden="true" className={styles.logoMark} style={box}>
      <img src={mark.logo} alt="" style={box} data-light={mark.dark ? "" : undefined} />
      {mark.dark && <img src={mark.dark} alt="" style={box} data-dark="" />}
    </span>
  );
}
