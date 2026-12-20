/**
 * Someone's booking link (/meet/:company/:link; API routes/meetings.ts): pick an open time with them,
 * say who you are, and it's booked. Then the page of that time (/meeting/:code), from the
 * confirmation email: when and where, a calendar file, and Cancel. No account needed.
 */
import { slotLabel, slotTime, timeZoneLabel, type OpenSlot } from "@crewtavo/core/slots";
import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { Button, cx } from "@/components/ui/Button";
import { useEmailTypo } from "@/components/ui/EmailTypo";
import { Field, FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { Skeleton } from "@/components/ui/Skeleton";
import { companyCountry, dateLocale } from "@/lib/format";
import { clientLocale, getLocale, T, t, type Locale, useClientLocale } from "@/lib/i18n";
import { publicFetch, useTurnstile } from "@/lib/publicApi";
import { formatPhoneTyping } from "@/lib/validate";
import { weekWords } from "../booking/BookingFormPage";
import { Broken, ClientBody, ClientHeader, ClientPage, ClientSkeleton, Done, kit as k } from "./ClientKit";

interface Times { timezone: string; minutes: number; first: string; last: string }
interface LinkView {
  /** The business's own language, which the page speaks. */
  locale?: Locale | null;
  company: { name: string; logo: string | null; color: string | null };
  /** Whose time it books, as their profile names them. */
  host: string;
  link: { title: string; minutes: number; place: string | null; note: string | null };
  booking: Times;
}
interface Week { from: string; to: string; first: string; last: string; slots: OpenSlot[] }
interface Booked { starts_at: string; ends_at: string; page: string; emailed: boolean }
interface MeetingView {
  locale?: Locale | null;
  company: { name: string; logo: string | null; color: string | null; phone: string | null };
  host: string;
  title: string;
  place: string | null;
  starts_at: string;
  ends_at: string;
  timezone: string;
  status: "booked" | "cancelled";
  cancelled_by: "guest" | "business" | null;
  can_cancel: boolean;
}

const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const dateWords = (date: string, options: Intl.DateTimeFormatOptions) => new Date(`${date}T12:00:00Z`).toLocaleDateString(dateLocale(), { ...options, timeZone: "UTC" });
const localDay = (iso: string, timeZone: string) => new Date(iso).toLocaleDateString("en-CA", { timeZone });
/** "Tue, Dec 22, 10:00 AM", where the business is. */
const when = (startsAt: string, timeZone: string) => slotLabel({ date: localDay(startsAt, timeZone), starts_at: startsAt }, timeZone, 0, companyCountry(), getLocale());
const zone = (timeZone: string) => timeZoneLabel(timeZone, new Date(), getLocale());
const length = (minutes: number) =>
  minutes < 60
    ? t.plural(minutes, { one: "{count} minute", other: "{count} minutes" })
    : minutes % 60
      ? t("{hours} hr {minutes} min", { hours: Math.floor(minutes / 60), minutes: minutes % 60 })
      : t.plural(minutes / 60, { one: "{count} hour", other: "{count} hours" });

function Part({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className={k.part} aria-labelledby={id}>
      <h2 id={id} className={k.legend}>{title}</h2>
      {children}
    </section>
  );
}

export function MeetPage() {
  const { company = "", link = "" } = useParams();
  const path = `/public/meet/${encodeURIComponent(company)}/${encodeURIComponent(link)}`;
  const view = useQuery({ queryKey: ["meet", path], retry: false, queryFn: () => publicFetch<LinkView>(path) });
  const v = view.data;
  useClientLocale(v ? clientLocale(v.locale, null) : undefined);
  useEffect(() => {
    if (v) document.title = t("Book a time with {name}", { name: v.host });
  });
  const turnstile = useTurnstile(Boolean(v));
  const [picked, setPicked] = useState<OpenSlot | null>(null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [note, setNote] = useState("");
  const [missingTime, setMissingTime] = useState(false);
  // A time taken since the page showed it: the openings are read again.
  const [refreshed, setRefreshed] = useState(0);
  const typo = useEmailTypo(email, setEmail);
  const book = useMutation({
    mutationFn: () =>
      publicFetch<Booked>(path, {
        starts_at: picked!.starts_at,
        name: name.trim(),
        email: email.trim(),
        ...(phone.trim() && { phone: phone.trim() }),
        ...(note.trim() && { note: note.trim() }),
        turnstile_token: turnstile.token || undefined,
      }),
    onError: (error) => {
      // Its Turnstile answer was used up on this send: the next one needs a new one.
      turnstile.reset();
      if ((error as { status?: number }).status === 409) {
        setPicked(null);
        setRefreshed((n) => n + 1);
      }
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!picked) return setMissingTime(true);
    book.mutate();
  };
  const done = book.data;

  return (
    <ClientPage color={v?.company.color}>
      {v && <ClientHeader name={v.company.name} logo={v.company.logo} sub={v.host} />}
      <ClientBody width="narrow">
        {view.isPending && <ClientSkeleton lines={3} />}
        {view.error && <Broken title={t("This link isn't working")}>{(view.error as Error).message}</Broken>}
        {v && done && (
          <Done title={t("You're booked")} role="status">
            <p className={k.doneText}>{done.emailed ? t("We've emailed you the details, with a link to cancel if you need to.") : t("{name} will see you then.", { name: v.host })}</p>
            <dl className={k.facts}>
              <div><dt>{t("When")}</dt><dd>{when(done.starts_at, v.booking.timezone)}<small>{zone(v.booking.timezone)}</small></dd></div>
              <div><dt>{t("With")}</dt><dd>{v.host}<small>{v.company.name}</small></dd></div>
              {v.link.place && <div><dt>{t("Where")}</dt><dd>{v.link.place}</dd></div>}
            </dl>
            <a className={k.cta} href={`/api${new URL(done.page).pathname.replace(/^\/meeting\//, "/public/meetings/")}/calendar`} download="booking.ics"><Icon name="calendar" size={18} />{t("Add to calendar")}</a>
            <Link className={k.link} to={new URL(done.page).pathname}>{t("Open your booking")}</Link>
          </Done>
        )}
        {v && !done && (
          <>
            <section className={k.card} aria-labelledby="meet-title">
              <p className={k.kick}><Icon name="clock" size={14} />{length(v.link.minutes)}</p>
              <h1 id="meet-title" className={cx(k.title, k.long)}>{t("{title} with {name}", { title: v.link.title, name: v.host })}</h1>
              {v.link.note && <p className={k.note} style={{ whiteSpace: "pre-line" }}>{v.link.note}</p>}
              {v.link.place && <span className={k.place}><Icon name="pin" size={14} />{v.link.place}</span>}
            </section>
            <form className={cx(k.card, k.form)} onSubmit={submit}>
              <MeetingTimes path={path} times={v.booking} picked={picked} onPick={(s) => { setPicked(s); setMissingTime(false); }} invalid={missingTime} refreshed={refreshed} />
              <Part title={t("Your details", { context: "client" })}>
                <Field label={t("Name")} requiredMessage={t("Enter your name.", { context: "client" })}>
                  <input className="input" value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} autoComplete="name" />
                </Field>
                <Field label={t("Email")} hint={typo.hint} requiredMessage={t("Enter your email.")}>
                  <input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} onBlur={typo.onBlur} required maxLength={254} autoComplete="email" inputMode="email" spellCheck={false} />
                </Field>
                <Field label={t("Phone")} optional>
                  <input className="input" type="tel" value={phone} onChange={(e) => setPhone(formatPhoneTyping(e.target.value))} maxLength={40} autoComplete="tel" inputMode="tel" />
                </Field>
                <Field label={t("Anything {name} should know?", { name: v.host })} optional>
                  <textarea className="textarea" value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} rows={3} />
                </Field>
              </Part>
              <div className={k.bar}>
                <div ref={turnstile.ref} className={k.check} />
                <FormError error={book.error} />
                <Button type="submit" variant="primary" size="lg" className={k.cta} icon="calendar" loading={book.isPending} disabled={turnstile.required && !turnstile.token}>
                  {picked ? t("Book {when}", { when: when(picked.starts_at!, v.booking.timezone) }) : t("Book this time")}
                </Button>
              </div>
            </form>
          </>
        )}
      </ClientBody>
    </ClientPage>
  );
}

/**
 * The link's open times, a week at a time: a day, then a time on it. `refreshed` changes when a
 * time was taken since, and brings the openings as they are now.
 */
function MeetingTimes({ path, times, picked, onPick, invalid, refreshed }: { path: string; times: Times; picked: OpenSlot | null; onPick: (slot: OpenSlot | null) => void; invalid: boolean; refreshed: number }) {
  const [from, setFrom] = useState<string | null>(null);
  const [day, setDay] = useState<string | null>(null);
  const week = useQuery({
    queryKey: ["meet-openings", path, from, refreshed],
    retry: false,
    placeholderData: keepPreviousData,
    queryFn: () => publicFetch<Week>(`${path}/openings${from ? `?from=${from}` : ""}`),
  });
  const w = week.data;
  const slots = w?.slots ?? [];
  const days = [...new Set(slots.map((s) => s.date))];
  const shownDay = day && days.includes(day) ? day : (days[0] ?? null);
  const none = week.isSuccess && !slots.length && w!.from <= w!.first && w!.to >= w!.last;
  const dayName = (date: string) => slotLabel({ date, starts_at: null }, times.timezone, 0, companyCountry(), getLocale());
  return (
    <fieldset className="field" data-invalid={invalid || undefined} style={{ border: 0, padding: 0, margin: 0, display: "grid", gap: 10 }}>
      <legend className={k.legend}>{t("Pick a time", { context: "client" })}</legend>
      <p className={k.note}>{t("Times are in {timezone}.", { timezone: zone(times.timezone) })}</p>
      {week.isPending ? (
        <Skeleton height={140} radius={14} />
      ) : week.isError ? (
        <p className={k.note}>{t("We couldn't show the open times just now. Try again in a moment.")}</p>
      ) : none || !w ? (
        <p className={k.note}>{t("There's no time open right now. Try again another day.")}</p>
      ) : (
        <>
          <div className={k.week}>
            <button type="button" className={k.round} aria-label={t("Earlier", { context: "week" })} disabled={w.from <= w.first || week.isFetching} onClick={() => { setDay(null); setFrom(addDays(w.from, -7) <= w.first ? w.first : addDays(w.from, -7)); }}><Icon name="chevronLeft" size={20} /></button>
            <span aria-live="polite"><span className="sr-only">{t("{from} to {to}", { from: dayName(w.from), to: dayName(w.to) })}</span><span aria-hidden="true">{weekWords(w.from, w.to)}</span></span>
            <button type="button" className={k.round} aria-label={t("Later", { context: "week" })} disabled={w.to >= w.last || week.isFetching} onClick={() => { setDay(null); setFrom(addDays(w.to, 1)); }}><Icon name="chevronRight" size={20} /></button>
          </div>
          {days.length === 0 ? (
            <p className={k.note}>{w.to >= w.last ? t("Nothing open these days. Try earlier.") : t("Nothing open these days. Try later.")}</p>
          ) : (
            <>
              <div className={k.days} role="group" aria-label={t("Day")} style={{ ["--cols" as string]: Math.min(Math.max(days.length, 5), 7) }}>
                {days.map((d) => (
                  <button key={d} type="button" className={k.day} aria-pressed={d === shownDay} onClick={() => setDay(d)}>
                    {dateWords(d, { weekday: "short" })} <b>{Number(d.slice(8))}</b><span className="sr-only">, {dateWords(d, { month: "long" })}</span>
                  </button>
                ))}
              </div>
              <div className={k.slots} role="group" aria-label={t("Time")}>
                {slots.filter((s) => s.date === shownDay).map((s) => (
                  <button key={s.starts_at!} type="button" className={k.slot} aria-pressed={picked?.starts_at === s.starts_at} onClick={() => onPick(picked?.starts_at === s.starts_at ? null : s)}>
                    {slotTime(s.starts_at!, times.timezone, 0, companyCountry(), getLocale())}
                  </button>
                ))}
              </div>
            </>
          )}
          {picked && (
            <p className={k.picked} role="status">
              <T text="You picked <time>{when}</time>." time={(s) => <b>{s}</b>} when={slotLabel(picked, times.timezone, 0, companyCountry(), getLocale())} />
            </p>
          )}
        </>
      )}
      {invalid && <span className="field-error" role="alert">{t("Pick a time first.")}</span>}
    </fieldset>
  );
}

export function MeetingPage() {
  const { code = "" } = useParams();
  const path = `/public/meetings/${encodeURIComponent(code)}`;
  const view = useQuery({ queryKey: ["meeting", code], retry: false, queryFn: () => publicFetch<MeetingView>(path) });
  const [asking, setAsking] = useState(false);
  const cancel = useMutation({ mutationFn: () => publicFetch<{ ok: true }>(`${path}/cancel`, {}), onSuccess: () => view.refetch() });
  const v = view.data;
  useClientLocale(v ? clientLocale(v.locale, null) : undefined);
  useEffect(() => {
    if (v) document.title = t("{title} with {name}", { title: v.title, name: v.host });
  });
  const cancelled = v?.status === "cancelled";

  return (
    <ClientPage color={v?.company.color}>
      {v && <ClientHeader name={v.company.name} logo={v.company.logo} phone={v.company.phone} />}
      <ClientBody width="narrow">
        {view.isPending && <ClientSkeleton lines={2} />}
        {view.error && <Broken title={t("This link isn't working")}>{(view.error as Error).message}</Broken>}
        {v && (
          <section className={k.card} aria-labelledby="meeting-title">
            <p className={k.kick}><Icon name={cancelled ? "x" : "calendar"} size={14} />{cancelled ? t("Cancelled") : t("Booked")}</p>
            <h1 id="meeting-title" className={cx(k.title, k.long)}>{t("{title} with {name}", { title: v.title, name: v.host })}</h1>
            {cancelled && (
              <p className={k.note} role={cancel.isSuccess ? "status" : undefined}>
                {v.cancelled_by === "guest" ? t("You cancelled this time.") : t("{company} cancelled this time.", { company: v.company.name })}
              </p>
            )}
            <dl className={k.facts}>
              <div><dt>{t("When")}</dt><dd>{when(v.starts_at, v.timezone)}<small>{zone(v.timezone)}</small></dd></div>
              <div><dt>{t("With")}</dt><dd>{v.host}<small>{v.company.name}</small></dd></div>
              {v.place && <div><dt>{t("Where")}</dt><dd>{v.place}</dd></div>}
            </dl>
            {!cancelled && (
              <div className={k.actions}>
                <a className={cx(k.cta, k.auto)} href={`/api${path}/calendar`} download="booking.ics"><Icon name="calendar" size={18} />{t("Add to calendar")}</a>
                {v.can_cancel && !asking && <button type="button" className={k.link} onClick={() => setAsking(true)}>{t("Cancel this time")}</button>}
              </div>
            )}
            {!cancelled && asking && (
              <div className={k.msg} role="group" aria-label={t("Cancel this time")}>
                <p className={k.text}>{t("Cancel your time with {name}? They'll be told.", { name: v.host })}</p>
                <div className={k.actions}>
                  <Button variant="danger" loading={cancel.isPending} onClick={() => cancel.mutate()}>{t("Yes, cancel it")}</Button>
                  <button type="button" className={k.link} onClick={() => setAsking(false)}>{t("Keep it", { context: "client" })}</button>
                </div>
                <FormError error={cancel.error} />
              </div>
            )}
            {v.company.phone && <p className={k.note}><T text="Questions? Call <phone>{number}</phone>" phone={(s) => <a className={k.link} href={`tel:${v.company.phone}`}>{s}</a>} number={v.company.phone} /></p>}
          </section>
        )}
      </ClientBody>
    </ClientPage>
  );
}
