/** Small pieces chat screens share: role colors, avatars, names and time labels. */
import { dateLocale } from "@/lib/format";
import { browserOrSpanish, t } from "@/lib/i18n";

/** Spanish where chat is in Spanish (browserOrSpanish), otherwise dates and times as the business's country writes them. */
const chatLocale = () => browserOrSpanish() ?? dateLocale();
import type { CSSProperties } from "react";
import { TAVO_NAME, type ChatColor, type ChatTavo } from "@crewtavo/core/chat";
import { starterWords } from "@crewtavo/core/starterWords";
import { Icon } from "@/components/ui/Icon";
import { Face } from "@/components/ui/Avatar";
import type { ChatChannel } from "./data";
import s from "./chat.module.css";

/** A role's name color and its tint (tokens.css), for names, badges and @mentions. */
export const roleColor = (color: ChatColor | string | null | undefined) => `var(--chat-${color || "default"})`;
export const roleTint = (color: ChatColor | string | null | undefined) => `var(--chat-${color || "default"}-tint)`;
export const badgeStyle = (color: ChatColor | string | null | undefined): CSSProperties => ({ background: roleTint(color), color: roleColor(color) });

/** Initials at about a third of the face, on the type scale: 11 on the small faces up to 24 on a profile. */
const initialsSize = (size: number) => (size >= 56 ? 24 : size >= 40 ? 14 : size >= 34 ? 12 : 11);

export function Avatar({ name, color, photo, size = 40, className }: { name: string; color?: string | null; photo?: string | null; size?: number; className?: string }) {
  return (
    <span className={className ?? s.memberAvatar} style={{ width: size, height: size, fontSize: initialsSize(size), background: color || "var(--avatar)" }} aria-hidden="true">
      <Face name={name} photo={photo} />
    </span>
  );
}

/** The channel's icon: # for a text channel, a megaphone for announcements, a person for a direct conversation. */
export function ChannelIcon({ channel, size = 20 }: { channel: Pick<ChatChannel, "kind">; size?: number }) {
  return <Icon name={channel.kind === "announcement" ? "megaphone" : channel.kind === "direct" ? "user" : "hash"} size={size} />;
}

/** "#north-crew", "Announcements", or a direct conversation's people ("Marcus, Tyler and Sam"). */
export const channelLabel = (channel: Pick<ChatChannel, "kind" | "name">) =>
  channel.kind === "text" ? `#${channel.name}` : channel.kind === "announcement" ? starterWords(channel.name, t) : channel.name;

/** A channel's name as a list shows it, without the #: a starter announcement channel's in the reader's language (core starterWords.ts). */
export const channelName = (channel: Pick<ChatChannel, "kind" | "name">) => (channel.kind === "announcement" ? starterWords(channel.name, t) : channel.name);

const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/** "Today", "Yesterday", "Monday, October 19" (with the year when it isn't this one). */
export function dayLabel(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (sameDay(d, now)) return t("Today");
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(d, yesterday)) return t("Yesterday");
  return d.toLocaleDateString(chatLocale(), { weekday: "long", month: "long", day: "numeric", ...(d.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
}

export const timeLabel = (iso: string) => new Date(iso).toLocaleTimeString(chatLocale(), { hour: "numeric", minute: "2-digit" });

/** When a channel last spoke, as a phone's list says it: "1:52 PM" today, "Yesterday", "Mon" this week, then "Nov 3". */
export function listTime(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (sameDay(d, now)) return timeLabel(iso);
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(d, yesterday)) return t("Yesterday");
  const days = (now.getTime() - d.getTime()) / 86_400_000;
  if (days < 6) return d.toLocaleDateString(chatLocale(), { weekday: "short" });
  return d.toLocaleDateString(chatLocale(), { month: "short", day: "numeric", ...(d.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
}
export const shortTime = (iso: string) => timeLabel(iso).replace(/\s?([AP]M|[ap]\.\s?m\.)$/i, "");

/** Who sent a message, by name: a person, Tavo (TavoReply.tsx), or Crewtavo itself. */
export const senderName = (message: { author: { name: string } | null; tavo?: ChatTavo | null }) => message.author?.name ?? (message.tavo ? TAVO_NAME : "Crewtavo");

/** When a message shows its sender again: a new person, a new day, or five minutes later. Each of Tavo's replies answers someone of its own, so shows its name. */
export function startsGroup(prev: { author_id: string | null; created_at: string; tavo?: unknown } | undefined, next: { author_id: string | null; created_at: string; tavo?: unknown }): boolean {
  if (!prev) return true;
  if (prev.author_id !== next.author_id || prev.tavo || next.tavo) return true;
  if (!sameDay(new Date(prev.created_at), new Date(next.created_at))) return true;
  return Date.parse(next.created_at) - Date.parse(prev.created_at) > 5 * 60_000;
}

export const isNewDay = (prev: { created_at: string } | undefined, next: { created_at: string }) => !prev || !sameDay(new Date(prev.created_at), new Date(next.created_at));
