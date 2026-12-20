/**
 * A business's invite to share calendars (/calendar-invite/:code; API routes/calendarShares.ts): the
 * schedule they share, to add to any calendar app, and, while the invite is open, a box for the
 * link to your own calendar, which they then see as busy times only. No account needed.
 */
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState, type FormEvent } from "react";
import { useParams } from "react-router-dom";
import { Button, cx } from "@/components/ui/Button";
import { Field, FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { copyText } from "@/lib/clipboard";
import { formatDate } from "@/lib/format";
import { clientLocale, msg, t, type Locale, useClientLocale } from "@/lib/i18n";
import { publicFetch } from "@/lib/publicApi";
import { Broken, ClientBody, ClientHeader, ClientPage, ClientSkeleton, Done, kit as k } from "./ClientKit";

interface InviteView {
  /** The business's own language, which its invite speaks. */
  locale?: Locale | null;
  company: { name: string; logo: string | null; color: string | null };
  /** Who it's for, as the business named them. */
  name: string;
  shows: "none" | "busy" | "work";
  feed_url: string | null;
  /** Whether it asks for their calendar, and whether it still takes one. */
  ask: boolean;
  open: boolean;
  sent: boolean;
  until: string;
}

/** Where each calendar app keeps the link to a calendar. */
const WHERE: Array<{ app: string; how: string }> = [
  { app: msg("Google Calendar"), how: msg("On a computer, open Settings, click the calendar, and under Integrate calendar copy the Secret address in iCal format.") },
  { app: "Outlook", how: msg("In Outlook on the web, open Settings, Calendar, Shared calendars. Under Publish a calendar, pick the calendar and Can view when I'm busy, publish it and copy the ICS link.") },
  { app: msg("Apple Calendar"), how: msg("On iPhone, open Calendar, tap Calendars, tap ⓘ next to the calendar, turn on Public Calendar and copy its link.") },
  { app: "Crewtavo", how: msg("Open Settings, Calendars, choose Share with a business, then copy its calendar link.") },
];

export function CalendarInvitePage() {
  const { code = "" } = useParams();
  const view = useQuery({ queryKey: ["calendar-invite", code], retry: false, queryFn: () => publicFetch<InviteView>(`/public/calendar-invites/${code}`) });
  const [link, setLink] = useState("");
  const send = useMutation({ mutationFn: () => publicFetch<{ ok: true }>(`/public/calendar-invites/${code}`, { url: link.trim() }) });
  const v = view.data;
  useClientLocale(v ? clientLocale(v.locale, null) : undefined);
  useEffect(() => {
    if (v) document.title = t("Calendar from {company}", { company: v.company.name });
  });
  const webcal = v?.feed_url?.replace(/^https?:/, "webcal:");

  return (
    <ClientPage color={v?.company.color}>
      {v && <ClientHeader name={v.company.name} logo={v.company.logo} sub={t("Shared calendar")} />}
      <ClientBody width="narrow">
        {view.isPending && <ClientSkeleton lines={2} />}
        {view.error && <Broken title={t("This link isn't working")}>{(view.error as Error).message}</Broken>}
        {v && (
          <>
            {v.feed_url ? (
              <section className={k.card} aria-labelledby="theirs-title">
                <p className={k.kick}><Icon name="calendar" size={14} />{t("Their schedule")}</p>
                <h1 id="theirs-title" className={cx(k.title, k.long)}>
                  {v.shows === "work" ? t("{company} shares their schedule with you", { company: v.company.name }) : t("{company} shares when they're busy with you", { company: v.company.name })}
                </h1>
                <p className={k.note}>
                  {v.shows === "work"
                    ? t("When they're busy, with each job's title and its town.")
                    : t("Only when they're busy, never what the work is.")}{" "}
                  {t("Add it to your calendar and it keeps up to date on its own.")}
                </p>
                <div className={k.actions}>
                  <a className={cx(k.cta, k.auto)} href={`https://calendar.google.com/calendar/r?cid=${encodeURIComponent(webcal!)}`} target="_blank" rel="noreferrer"><Icon name="calendar" size={18} />{t("Add to Google Calendar")}</a>
                  <a className={k.link} href={webcal}><Icon name="calendar" size={16} />{t("Apple or Outlook")}</a>
                  <button type="button" className={k.link} onClick={() => copyText(v.feed_url!, t("Calendar link copied"))}><Icon name="copy" size={16} />{t("Copy link")}</button>
                </div>
                <p className={k.note}>{t("Use Crewtavo? Open Settings, then Calendars, choose Any calendar link and paste it. Calendar apps check for changes on their own schedule, from about an hour to a day.")}</p>
              </section>
            ) : (
              <section className={k.card} aria-labelledby="ask-title">
                <p className={k.kick}><Icon name="calendar" size={14} />{t("Shared calendar")}</p>
                <h1 id="ask-title" className={cx(k.title, k.long)}>{t("{company} would like to see when you're busy", { company: v.company.name })}</h1>
                <p className={k.note}>{t("So you can plan around each other.")}</p>
              </section>
            )}

            {v.ask && (send.isSuccess || v.sent ? (
              <Done title={t("Your calendar is on {company}'s schedule", { company: v.company.name })} headingLevel={2} role={send.isSuccess ? "status" : undefined}>
                <p className={k.doneText}>{t("They see only when you're busy, and it updates on its own every 15 minutes. To stop sharing, make a new secret link in your calendar app, or ask {company} to remove it.", { company: v.company.name })}</p>
              </Done>
            ) : v.open ? (
              <form className={cx(k.card, k.form)} aria-labelledby="yours-title" onSubmit={(e: FormEvent) => { e.preventDefault(); send.mutate(); }}>
                <section className={k.part}>
                  <h2 id="yours-title" className={k.legend}>{t("Show {company} when you're busy", { company: v.company.name })}</h2>
                  <p className={k.note}>{t("Paste your calendar's private link. They'll see only when you're busy, never what's on your calendar. Any calendar app works.")}</p>
                  <Field label={t("Your calendar's link")} requiredMessage={t("Paste your calendar's link.")}>
                    <input className="input" value={link} onChange={(e) => setLink(e.target.value)} required minLength={8} maxLength={2000} inputMode="url" autoComplete="off" spellCheck={false} placeholder={t("https://… or webcal://…")} />
                  </Field>
                  <details className={k.where}>
                    <summary>{t("Where to find your calendar's link")}</summary>
                    {WHERE.map((w) => (
                      <p key={w.app} className={k.whereApp}>
                        <strong>{t(w.app)}</strong> {t(w.how)}
                      </p>
                    ))}
                  </details>
                </section>
                <div className={k.bar}>
                  <FormError error={send.error} />
                  <Button type="submit" variant="primary" size="lg" className={k.cta} icon="calendar" loading={send.isPending}>{t("Share my calendar")}</Button>
                  <p className={k.note}>{t("You can share it until {date}.", { date: formatDate(v.until) })}</p>
                </div>
              </form>
            ) : (
              <Done title={t("This invite has run out")} icon="calendar" tone="quiet" headingLevel={2}>
                <p className={k.doneText}>{t("Ask {company} for a new one to share your calendar.", { company: v.company.name })}</p>
              </Done>
            ))}
          </>
        )}
      </ClientBody>
    </ClientPage>
  );
}
