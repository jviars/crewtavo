/**
 * An event from another calendar (Zoho, Outlook, Google...), opened from the schedule: when and
 * where, its notes, and which calendar it's from. It's changed in its own calendar; people who
 * schedule can turn it into a visit.
 */
import type { CSSProperties } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Icon } from "@/components/ui/Icon";
import { MapsLink } from "@/components/ui/MapsLink";
import { englishDateLocale, formatTime } from "@/lib/format";
import type { VisitInput } from "./VisitDialog";
import { t } from "@/lib/i18n";

export interface CalendarEvent {
  id: string;
  title: string;
  location: string | null;
  description: string | null;
  url: string | null;
  all_day: boolean;
  starts_at: string | null;
  ends_at: string | null;
  starts_on: string;
  ends_on: string;
  busy: boolean;
  /** user_id: the person whose own calendar it is, if it's one person's. */
  source: { id: string; name: string; color: string | null; crew_id: string | null; user_id?: string | null; blocks_time: boolean } | null;
}

const dayLabel = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString(englishDateLocale(), { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });

/** "Tue, Oct 20 · 9:00 AM – 10:30 AM", "Thu, Nov 26 (all day)", "Mon, Oct 5 – Wed, Oct 7". */
export function eventWhen(e: CalendarEvent, tz: string): string {
  if (e.all_day || !e.starts_at || !e.ends_at) {
    return e.starts_on === e.ends_on ? t("{day} (all day)", { day: dayLabel(e.starts_on) }) : `${dayLabel(e.starts_on)} – ${dayLabel(e.ends_on)}`;
  }
  const time = (iso: string) => new Date(iso).toLocaleTimeString(englishDateLocale(), { hour: "numeric", minute: "2-digit", timeZone: tz });
  if (e.starts_on === e.ends_on) return `${dayLabel(e.starts_on)} · ${time(e.starts_at)} – ${time(e.ends_at)}`;
  return `${dayLabel(e.starts_on)} ${time(e.starts_at)} – ${dayLabel(e.ends_on)} ${time(e.ends_at)}`;
}

/** "9:00 AM Supplier call" for the month view, in the company's zone like the visits beside it (the time only on the day it starts). */
/** Whether an event starts at a time on `date` (not all day, nor carried over from the day before). */
export const timedOn = (e: CalendarEvent, date: string) => !e.all_day && Boolean(e.starts_at) && e.starts_on === date;

/**
 * An event's title as the schedule shows it. Crewtavo saves "Busy" for an event whose details aren't
 * shared (a calendar with details off, a connected business's free/busy): that one is said in the
 * reader's language, while a title someone wrote stays as written.
 */
export const eventTitle = (e: Pick<CalendarEvent, "title">) => (e.title === "Busy" ? t("Busy") : e.title);

export const monthLabel = (e: CalendarEvent, date: string, tz: string) => `${timedOn(e, date) ? `${formatTime(e.starts_at!, tz)} ` : ""}${eventTitle(e)}`;

export function CalendarEventDialog({ event, tz, onClose, onAddVisit }: { event: CalendarEvent; tz: string; onClose: () => void; onAddVisit?: (visit: VisitInput) => void }) {
  const calendar = event.source?.name ?? t("Another calendar");
  const timed = !event.all_day && Boolean(event.starts_at && event.ends_at) && event.starts_on === event.ends_on;
  const add = () =>
    onAddVisit?.({
      title: event.title === "Busy" ? "" : event.title,
      scheduled_on: event.starts_on,
      starts_at: timed ? event.starts_at : null,
      ends_at: timed ? event.ends_at : null,
      anytime: !timed,
      crew_id: event.source?.crew_id ?? null,
      ...(event.source?.user_id && { assignee_ids: [event.source.user_id] }),
      notes: [event.location, event.description].filter(Boolean).join("\n\n") || null,
    });
  const multiDay = event.ends_on > event.starts_on;
  return (
    <Dialog
      open
      onClose={onClose}
      title={eventTitle(event)}
      description={
        <span className="row" style={{ gap: 6 }}>
          <span className="cal-swatch" style={{ "--c": event.source?.color ?? "var(--text-4)" } as CSSProperties} aria-hidden="true" />
          {calendar}
        </span>
      }
    >
      <div className="dialog-body">
        <div className="visit-facts">
          <Icon name="clock" size={16} />
          <div>{eventWhen(event, tz)}</div>
          {event.location && (
            <>
              <Icon name="pin" size={16} />
              <div><MapsLink className="address-link" place={{ text: event.location }}><span style={{ whiteSpace: "pre-line", textAlign: "left" }}>{event.location}</span></MapsLink></div>
            </>
          )}
          {event.description && (
            <>
              <Icon name="note" size={16} />
              <p className="cal-event-notes">{event.description}</p>
            </>
          )}
        </div>
        <span className="visit-sub">
          {event.busy ? "" : t("Marked free in its calendar, so it doesn't count as busy. ")}
          {multiDay ? t("Spans several days. ") : ""}
          {t("From {calendar}: change it there, and the schedule catches up within 15 minutes.", { calendar })}
        </span>
        <div className="form-actions">
          {event.url && <a className="btn" href={event.url} target="_blank" rel="noreferrer"><Icon name="external" size={16} />{t("Open in its calendar")}</a>}
          {onAddVisit && <Button variant="primary" icon="plus" onClick={add}>{t("Add to schedule")}</Button>}
          {!onAddVisit && !event.url && <Button onClick={onClose}>{t("Close")}</Button>}
        </div>
      </div>
    </Dialog>
  );
}
