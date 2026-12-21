/**
 * Online booking: public request forms, their questions and service area, links to share or embed,
 * and for an estimate or booking form, letting clients pick a time from the schedule's openings.
 */
import { measuredUnit, repeatWords, type DepositKind } from "@crewtavo/core/bookOnline";
import { businessCountry } from "@crewtavo/core/countries";
import { formSlug as slugify, isPostalCode, normalizeIntakeForm } from "@crewtavo/core/forms";
import { privacyUrl } from "@crewtavo/core/privacyPolicy";
import { slotLabel, type OpenSlot } from "@crewtavo/core/slots";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Field, FormChecks, FormError } from "@/components/ui/Field";
import { Icon, type IconName } from "@/components/ui/Icon";
import { InboxGroup, InboxList, InboxRow, ListFoot } from "@/components/ui/InboxList";
import { Menu, type MenuEntry } from "@/components/ui/Menu";
import { BackLink, PageHeader } from "@/components/ui/PageHeader";
import { Section } from "@/components/ui/Section";
import { InboxSkeleton } from "@/components/ui/Skeleton";
import { EmptyState, ErrorState } from "@/components/ui/States";
import { StatusPill } from "@/components/ui/StatusPill";
import { api, supabase, unwrap } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import { companyCountry, formatMoneyCents } from "@/lib/format";
import { can, hasRole, useSession } from "@/lib/session";
import { undoable } from "@/lib/undo";
import { useAutopayStatus } from "../settings/PaymentSettings";
import { areaWords } from "../settings/salesAreas";
import { EmbedDialog } from "./EmbedDialog";
import ui from "./BookingAdmin.module.css";
import { Select } from "@/components/ui/Select";
import { msg, T, t } from "@/lib/i18n";

const KIND: Record<string, string> = { request: msg("Request form"), assessment: msg("Book an estimate"), booking: msg("Book a service") };
/** What each kind of form looks like in the list: a request, or a time on the calendar. */
const KIND_ICON: Record<string, IconName> = { request: "requests", assessment: "calendarCheck", booking: "calendar" };
type QType = "text" | "long_text" | "number" | "yes_no" | "choice" | "multi_choice" | "files" | "photos";
interface Question { key: string; label: string; type: QType | "address"; required: boolean; options?: string[] }
interface FormRow {
  id: string; slug: string; name: string; kind: string; active: boolean; questions: Question[]; service_area_zips: string[];
  // Picking a time: whether clients can, how long a visit is, how soon and how many a day, whose time it books, and whether the office confirms first.
  pick_time: boolean; slot_minutes: number | null; lead_time_days: number; max_per_day: number | null; crew_id: string | null; requires_approval: boolean;
  // Booking priced services: whether clients pick price list items (all marked Book online, or only service_ids), and the deposit to book.
  offers_services: boolean; service_ids: string[]; deposit_kind: DepositKind; deposit_value: number | string;
}
/** The business's money sign, from how an amount is written: "$", "£", "€". */
const currencySymbol = () => formatMoneyCents(0).replace(/[\d.,\s]/g, "") || "$";

/**
 * A Book online item as a form's setup lists it: its price and unit, how often it repeats, and, for
 * one priced by a measure, that clients book one of its unit (the form asks for no quantity).
 */
export function offeredWords(b: { unit: string | null; unit_price: number | string; book_every_weeks: number | null }): string {
  const one = measuredUnit(b.unit);
  return [
    b.unit && !["ea", "each"].includes(b.unit) ? t("{price} / {unit}", { price: formatMoneyCents(Number(b.unit_price)), unit: b.unit }) : formatMoneyCents(Number(b.unit_price)),
    b.book_every_weeks ? repeatWords(b.book_every_weeks)!.toLowerCase() : null,
    one ? t("booked as 1 {unit}", { unit: one }) : null,
  ].filter(Boolean).join(", ");
}
/** How long a visit booked online can be, as the form offers them. */
const LENGTHS: Array<[number, string]> = [[30, msg("30 minutes")], [45, msg("45 minutes")], [60, msg("1 hour")], [90, msg("1 hour 30 minutes")], [120, msg("2 hours")], [180, msg("3 hours")], [240, msg("4 hours")]];
// Files and Photos: what people send go in Plans and files on the request (and on to its quote and job).
const QTYPES: Array<[QType, string]> = [["text", msg("Short answer")], ["long_text", msg("Paragraph")], ["number", msg("Number")], ["yes_no", msg("Yes / no")], ["choice", msg("Pick one")], ["multi_choice", msg("Pick any")], ["files", msg("Files (plans, PDFs)")], ["photos", msg("Photos")]];

export function BookingAdminPage() {
  const session = useSession();
  const { company } = session;
  const queryClient = useQueryClient();
  // The form open in its dialog, kept in the address (?form=<id>, or "new"), so each row is a link and Back closes it.
  const [params, setParams] = useSearchParams();
  const opened = params.get("form");
  const openForm = (id: string) => setParams((p) => { p.set("form", id); return p; });
  const closeForm = () => setParams((p) => { p.delete("form"); return p; }, { replace: true });
  const [embedding, setEmbedding] = useState<FormRow | null>(null);
  const canEdit = hasRole(session, "admin", "office") && can(session, "settings");
  const forms = useQuery({
    queryKey: ["intake-forms", company.id],
    queryFn: async () => unwrap(await supabase().from("intake_forms").select("id, slug, name, kind, active, questions, service_area_zips, pick_time, slot_minutes, lead_time_days, max_per_day, crew_id, requires_approval, offers_services, service_ids, deposit_kind, deposit_value").eq("company_id", company.id).order("name")) as unknown as FormRow[],
  });
  const counts = useQuery({
    queryKey: ["intake-forms", company.id, "counts"],
    meta: { silent: true },
    queryFn: async () => {
      const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
      const rows = unwrap(await supabase().from("requests").select("intake_form_id").eq("company_id", company.id).not("intake_form_id", "is", null).gte("created_at", since));
      return rows.reduce<Record<string, number>>((m, r) => ({ ...m, [r.intake_form_id!]: (m[r.intake_form_id!] ?? 0) + 1 }), {});
    },
  });
  const toggle = useMutation({
    meta: { success: (_: unknown, v: { active: boolean }) => (v.active ? t("Form is live") : t("Form turned off")) },
    mutationFn: async ({ id, active }: { id: string; active: boolean }) => unwrap(await supabase().from("intake_forms").update({ active }).eq("id", id)),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["intake-forms", company.id] }),
  });
  const remove = useMutation({
    meta: { inline: true },
    mutationFn: async (id: string) => unwrap(await supabase().from("intake_forms").delete().eq("id", id)),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["intake-forms", company.id] }),
  });
  // Gone at once, with Undo; its link keeps working until it's deleted for real. Requests it brought in are kept.
  const deleteForm = (form: FormRow) => {
    const key = ["intake-forms", company.id];
    undoable({
      title: t("Form deleted"),
      hide: () => {
        void queryClient.cancelQueries({ queryKey: key, exact: true });
        queryClient.setQueryData<FormRow[]>(key, (old) => old?.filter((f) => f.id !== form.id));
      },
      restore: () => queryClient.setQueryData<FormRow[]>(key, (old) => (old && !old.some((f) => f.id === form.id) ? [...old, form].sort((a, b) => a.name.localeCompare(b.name)) : old)),
      commit: () => remove.mutateAsync(form.id),
    });
  };
  const link = (slug: string) => `${window.location.origin}/book/${company.slug}/${slug}`;
  const rows = forms.data ?? [];
  const open = opened && opened !== "new" ? rows.find((f) => f.id === opened) ?? null : null;
  const total = rows.reduce((n, f) => n + (counts.data?.[f.id] ?? 0), 0);

  /** A form's links: copy, open, or the code for a website. Grouped under Share in its More menu. */
  const share = (f: FormRow): MenuEntry[] => [
    { label: t("Copy link"), icon: "copy", kbd: "C", onSelect: () => copyText(link(f.slug), t("Link copied")) },
    { label: t("Open the form"), icon: "external", kbd: "O", onSelect: () => window.open(link(f.slug), "_blank", "noopener,noreferrer") },
    { label: t("Put it on your website"), icon: "code", kbd: "W", onSelect: () => setEmbedding(f) },
  ];
  const more = (f: FormRow): MenuEntry[] =>
    canEdit
      ? [
          { label: t("Edit form"), icon: "edit", kbd: "E", onSelect: () => openForm(f.id) },
          { label: t("Share"), icon: "share", items: share(f) },
          { label: f.active ? t("Turn off") : t("Turn on"), icon: f.active ? "pause" : "play", onSelect: () => toggle.mutate({ id: f.id, active: !f.active }) },
          { separator: true },
          { label: t("Delete form"), icon: "trash", danger: true, onSelect: () => deleteForm(f) },
        ]
      : share(f);

  return (
    <>
      <BackLink to="/settings">{t("Settings")}</BackLink>
      <PageHeader
        title={t("Online booking")}
        lede={t("Forms clients use to ask for work or book a time. Share a form's link, or put the form on your website.")}
        actions={canEdit && <Button variant="primary" icon="plus" onClick={() => openForm("new")}>{t("New form")}</Button>}
      />
      {/* For the people who can add it (Settings → Company is the owners' and admins'), while there's none. */}
      {hasRole(session, "admin") && !privacyUrl(company.settings) && (
        <div className="callout callout-info">
          <Icon name="info" size={16} />
          <div className="grow" style={{ fontWeight: 400 }}><T text="Forms that collect personal details should link your privacy policy. <link>Add the link in Settings → Company</link> and it shows under every form." link={(x) => <Link to="/settings?tab=company">{x}</Link>} />
          </div>
        </div>
      )}
      {forms.isPending ? (
        <InboxSkeleton rows={3} />
      ) : forms.error ? (
        <ErrorState error={forms.error} onRetry={() => forms.refetch()} />
      ) : !rows.length ? (
        <EmptyState icon="globe" title={t("No booking forms yet")} action={canEdit && <Button icon="plus" onClick={() => openForm("new")}>{t("Create a form")}</Button>}>
          {t("A form gets its own link to share, and code to put it on your website. What people send comes in under Requests.")}
        </EmptyState>
      ) : (
        <InboxList
          label={t("Booking forms")}
          className={ui.list}
          foot={<ListFoot end={counts.data ? <><b>{total}</b> {t.plural(total, { one: "request in the last 30 days", other: "requests in the last 30 days" })}</> : undefined}>{t.plural(rows.length, { one: "{count} form", other: "{count} forms" }, { count: rows.length })}</ListFoot>}
        >
          <InboxGroup>
            {rows.map((f) => {
              const asked = f.questions.filter((q) => q.type !== "address").length;
              const count = counts.data ? counts.data[f.id] ?? 0 : undefined;
              return (
                <InboxRow
                  key={f.id}
                  // Editing for the people who can; for the rest, the form's links and code to share.
                  to={`?form=${f.id}`}
                  title={f.name}
                  avatar={<Icon name={KIND_ICON[f.kind] ?? "globe"} size={16} />}
                  square
                  subject={<span className={ui.link}>{link(f.slug).replace(/^https?:\/\//, "")}</span>}
                  meta={[
                    <StatusPill key="status" label={f.active ? t("Live") : t("Off")} tone={f.active ? "good" : "muted"} />,
                    KIND[f.kind] ? t(KIND[f.kind]!) : f.kind,
                    t.plural(asked, { one: "{count} question", other: "{count} questions" }, { count: asked }),
                    // Where it takes requests from and how times are set: a line of its own on a phone.
                    <span key="where" className="meta-break">
                      {f.service_area_zips.length ? t.plural(f.service_area_zips.length, { one: "{count} service area", other: "{count} service areas" }, { count: f.service_area_zips.length }) : t("Any area")}
                      {f.pick_time && f.kind !== "request" && <><span className="meta-dot" aria-hidden="true"> · </span>{f.requires_approval ? t("Clients ask for a time") : t("Clients book a time")}</>}
                      {f.pick_time && f.kind !== "request" && f.offers_services && <><span className="meta-dot" aria-hidden="true"> · </span>{f.deposit_kind === "none" ? t("Priced services") : t("Priced services, deposit")}</>}
                    </span>,
                  ]}
                  aside={count !== undefined && <><span className="il-money">{count}</span><span className="il-sub">{t.plural(count, { one: "request", other: "requests" })}<span className="hide-mobile"> · {t.plural(30, { one: "{count} day", other: "{count} days" })}</span></span></>}
                  actions={
                    <>
                      <Button size="sm" icon="copy" onClick={() => copyText(link(f.slug), t("Link copied"))}>{t("Copy link")}</Button>
                      <Menu label={t("More actions for {name}", { name: f.name })} title={f.name} triggerClassName="btn btn-sm btn-icon" items={more(f)} />
                    </>
                  }
                />
              );
            })}
          </InboxGroup>
        </InboxList>
      )}
      {embedding && <EmbedDialog name={embedding.name} url={link(embedding.slug)} onClose={() => setEmbedding(null)} />}
      {/* Someone who can't edit gets the form's links and code: what they came here to share. */}
      {open && !canEdit && <EmbedDialog name={open.name} url={link(open.slug)} onClose={closeForm} />}
      {canEdit && (opened === "new" || open) && (
        <FormEditor
          key={opened}
          form={open}
          taken={rows.map((f) => f.slug)}
          link={open ? link(open.slug) : null}
          onEmbed={open ? () => { closeForm(); setEmbedding(open); } : undefined}
          onDelete={open ? () => { closeForm(); deleteForm(open); } : undefined}
          onClose={closeForm}
        />
      )}
    </>
  );
}

function FormEditor({ form, taken, link, onEmbed, onDelete, onClose }: { form: FormRow | null; taken: string[]; link: string | null; onEmbed?: () => void; onDelete?: () => void; onClose: () => void }) {
  const { company } = useSession();
  const words = areaWords(businessCountry(company));
  const queryClient = useQueryClient();
  const [name, setName] = useState(form?.name ?? "Request a quote"); // i18n-ignore: starter words for the business's clients, as a rule's starter message is;
  const [slug, setSlug] = useState(form?.slug ?? "");
  const [kind, setKind] = useState(form?.kind ?? "request");
  const [zips, setZips] = useState((form?.service_area_zips ?? []).join(", "));
  const [active, setActive] = useState(form?.active ?? true);
  // Picking a time. A new form starts with it off, as every form made before it existed is.
  const [pickTime, setPickTime] = useState(form?.pick_time ?? false);
  const [minutes, setMinutes] = useState(form?.slot_minutes ?? 60);
  const [leadDays, setLeadDays] = useState(String(form?.lead_time_days ?? 1));
  const [mostADay, setMostADay] = useState(form?.max_per_day ? String(form.max_per_day) : "");
  const [crewId, setCrewId] = useState(form?.crew_id ?? "");
  const [needsOk, setNeedsOk] = useState(form?.requires_approval ?? false);
  const books = kind !== "request";
  // Booking priced services, and the deposit taken to book them on Stripe's page.
  const [offers, setOffers] = useState(form?.offers_services ?? false);
  const [serviceIds, setServiceIds] = useState<string[]>(form?.service_ids ?? []);
  const [depositKind, setDepositKind] = useState<DepositKind>(form?.deposit_kind ?? "none");
  const [depositValue, setDepositValue] = useState(form && Number(form.deposit_value) > 0 ? String(Number(form.deposit_value)) : "");
  // Only a "Book a service" form books the job itself; an estimate's visit has no price yet.
  const priced = kind === "booking" && pickTime && offers;
  const bookable = useQuery({
    queryKey: ["services", company.id, "book-online"],
    enabled: priced,
    queryFn: async () => unwrap(await supabase().from("services").select("id, name, unit, unit_price, book_every_weeks").eq("company_id", company.id).eq("book_online", true).eq("active", true).is("formula", null).order("sort").order("name")),
  });
  const stripe = useAutopayStatus(priced);
  const canDeposit = Boolean(stripe.data?.connected);
  const depositAmount = Number(depositValue);
  const badDeposit = priced && canDeposit && depositKind !== "none" && !(depositAmount > 0 && (depositKind !== "percent" || depositAmount <= 100));
  const lead = Math.min(Math.max(Math.round(Number(leadDays)) || 0, 0), 30);
  const most = mostADay.trim() ? Math.min(Math.max(Math.round(Number(mostADay)) || 1, 1), 50) : null;
  const crews = useQuery({
    queryKey: ["crews", company.id, "booking"],
    enabled: books,
    queryFn: async () => unwrap(await supabase().from("crews").select("id, name").eq("company_id", company.id).eq("active", true).order("name").limit(200)),
  });
  const [questions, setQuestions] = useState<Question[]>(form?.questions.filter((q) => q.type !== "address") ?? [{ key: "details", label: "What do you need done?", type: "long_text", required: true }]); // i18n-ignore: starter words for the business's clients
  const finalSlug = slug.trim() ? slugify(slug) : slugify(name);
  const clash = taken.filter((s) => s !== form?.slug).includes(finalSlug);
  // Not split on spaces, which postal codes like "SW1A 1AA" have.
  const zipList = zips.split(/[,;\n]+/).map((z) => z.trim()).filter(Boolean);
  const badZips = zipList.filter((z) => !isPostalCode(z));
  const setQ = (i: number, patch: Partial<Question>) => setQuestions(questions.map((q, j) => (j === i ? { ...q, ...patch } : q)));
  const move = (i: number, by: -1 | 1) => {
    const next = [...questions];
    [next[i], next[i + by]] = [next[i + by]!, next[i]!];
    setQuestions(next);
  };

  const save = useMutation({
    meta: { inline: true, success: form ? t("Form saved") : t("Form created") },
    mutationFn: async () => {
      // Checked and tidied the way an AI assistant's are too (packages/core/src/forms.ts).
      const clean = normalizeIntakeForm({ name, slug, zips: zipList, questions }, taken.filter((s) => s !== form?.slug));
      // A request form never offers times; its other booking settings are left as they were.
      const timing = books ? { pick_time: pickTime, slot_minutes: minutes, lead_time_days: lead, max_per_day: most, crew_id: crewId || null, requires_approval: needsOk } : { pick_time: false };
      // The services and the deposit. Without Stripe the deposit stays as it was set: the form takes none until Stripe is connected.
      const pricing = priced
        ? { offers_services: true, service_ids: serviceIds.filter((id) => !bookable.data || bookable.data.some((b) => b.id === id)), ...(canDeposit && { deposit_kind: depositKind, deposit_value: depositKind === "none" ? 0 : Math.round(depositAmount * 100) / 100 }) }
        : books ? { offers_services: false } : {};
      const row = { ...clean, kind, questions: clean.questions as never, ...timing, ...pricing };
      if (form) unwrap(await supabase().from("intake_forms").update({ ...row, active }).eq("id", form.id));
      else unwrap(await supabase().from("intake_forms").insert({ ...row, company_id: company.id }));
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["intake-forms", company.id] });
      onClose();
    },
  });

  return (
    <Dialog open onClose={onClose} title={form ? t("Edit booking form") : t("New booking form")} size="lg">
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
        <div className="form-grid">
          <Field label={t("Form name")}><input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} required /></Field>
          <Field label={t("Type")}>
            <Select className="select" value={kind} onChange={(e) => setKind(e.target.value)}>
              {Object.entries(KIND).map(([k, l]) => <option key={k} value={k}>{t(l)}</option>)}
            </Select>
          </Field>
        </div>
        <Field label={t("Link")} error={clash ? t("Another form uses this link") : null} hint={`${window.location.origin}/book/${company.slug}/${finalSlug}`} /* i18n-ignore: a web address, not words */>
          <input className="input" value={slug} onChange={(e) => setSlug(e.target.value)} placeholder={slugify(name)} maxLength={50} />
        </Field>
        <Field label={t(words.serviceLabel)} optional error={badZips.length ? t("Not a {code}: {codes}", { code: t(words.code), codes: badZips.slice(0, 3).join(", ") }) : null} hint={t("Separate them with commas. A code covers every one that starts with it, {example}. Leave empty to accept any area.", { example: t(words.serviceExample) })}>
          <textarea className="textarea" style={{ minHeight: 60 }} value={zips} onChange={(e) => setZips(e.target.value)} placeholder={t(words.servicePlaceholder)} />
        </Field>
        {form && (
          <label className={ui.switchRow}>
            <input type="checkbox" className="switch" checked={active} onChange={(e) => setActive(e.target.checked)} />
            <span className="grow">
              <strong>{t("Live")}</strong>
              <span>{active ? t("Its link and the form on your website take requests.") : t("Off, its link and the form on your website say it isn't available.")}</span>
            </span>
          </label>
        )}
        {books && (
          <Section level={3} title={t("Booking a time")}>
            <div className={ui.stack}>
              <label className={ui.switchRow}>
                <input type="checkbox" className="switch" checked={pickTime} onChange={(e) => setPickTime(e.target.checked)} />
                <span className="grow">
                  <strong>{t("Let clients pick a time")}</strong>
                  <span>{t("After the questions they choose a day and a time your schedule has open. Off, the form sends a request and you set the time.")}</span>
                </span>
              </label>
              {pickTime && (
                <>
                  <div className={ui.grid2}>
                    <Field label={t("Visit length")} hint={t("How much time each booking takes on the schedule.")}>
                      <Select className="select" value={minutes} onChange={(e) => setMinutes(Number(e.target.value))}>
                        {(LENGTHS.some(([m]) => m === minutes) ? LENGTHS : [...LENGTHS, [minutes, ""] as [number, string]]).map(([m, l]) => <option key={m} value={m}>{l ? t(l) : t.plural(m, { one: "{count} minute", other: "{count} minutes" })}</option>)}
                      </Select>
                    </Field>
                    <Field label={t("Earliest booking, in days")} hint={t("How many days ahead the first time offered is. 0 lets people book today.")}>
                      <input className="input" inputMode="numeric" value={leadDays} onChange={(e) => setLeadDays(e.target.value.replace(/\D/g, "").slice(0, 2))} />
                    </Field>
                    <Field label={t("Most a day")} optional hint={t("The most bookings this form takes for one day. Empty is no limit.")}>
                      <input className="input" inputMode="numeric" value={mostADay} onChange={(e) => setMostADay(e.target.value.replace(/\D/g, "").slice(0, 2))} />
                    </Field>
                    <Field label={t("Who it books")} hint={crewId ? t("Times are offered when this crew is free.") : t("A time is offered only when nothing else on the schedule has it, so nobody is double-booked.")}>
                      <Select className="select" value={crewId} onChange={(e) => setCrewId(e.target.value)}>
                        <option value="">{t("No crew: the whole schedule")}</option>
                        {(crews.data ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                      </Select>
                    </Field>
                  </div>
                  <label className={ui.switchRow}>
                    <input type="checkbox" className="switch" checked={needsOk} onChange={(e) => setNeedsOk(e.target.checked)} />
                    <span className="grow">
                      <strong>{t("Needs our OK before it's booked")}</strong>
                      <span>{needsOk ? t("The time is held and shows on the request, where you book it with one press. The client is told it isn't confirmed yet.") : t("The visit goes straight onto the schedule, and the client is told it's booked.")}</span>
                    </span>
                  </label>
                  <NextOpenings formId={form?.id} minutes={minutes} leadDays={lead} mostADay={most} crewId={crewId || null} />
                </>
              )}
            </div>
          </Section>
        )}
        {kind === "booking" && pickTime && (
          <Section level={3} title={t("Priced services")}>
            <div className={ui.stack}>
              <label className={ui.switchRow}>
                <input type="checkbox" className="switch" checked={offers} onChange={(e) => setOffers(e.target.checked)} />
                <span className="grow">
                  <strong>{t("Clients pick services and see the price")}</strong>
                  <span>{needsOk
                      ? t("They choose from your price list's Book online items, see what it comes to with tax, and book the time at that price. It makes the job and its first visit once you OK it.")
                      : t("They choose from your price list's Book online items, see what it comes to with tax, and book the time at that price. It makes the job and its first visit.")}</span>
                </span>
              </label>
              {offers && (
                <>
                  <fieldset className={ui.picks}>
                    <legend className="field-label">{t("Services offered")}</legend>
                    {bookable.isPending ? (
                      <span className="muted small">{t("Reading your price list…")}</span>
                    ) : !bookable.data?.length ? (
                      <p className={ui.note}><T text="Nothing in your price list is marked Book online yet. In <link>Settings → Price list</link>, open an item's menu and turn on Book online." link={(x) => <Link to="/settings?tab=prices">{x}</Link>} /></p>
                    ) : (
                      <>
                        <span className={ui.note}>{serviceIds.length ? t("Only the ones ticked.") : t("None ticked offers every one.")} {t("Prices come from your price list.")}</span>
                        {bookable.data.map((b) => (
                          <label key={b.id} className="checkbox">
                            <input type="checkbox" checked={serviceIds.includes(b.id)} onChange={(e) => setServiceIds(e.target.checked ? [...serviceIds, b.id] : serviceIds.filter((id) => id !== b.id))} />
                            <span className="grow">{b.name}</span>
                            <span className={ui.pickMeta}>{offeredWords(b)}</span>
                          </label>
                        ))}
                      </>
                    )}
                  </fieldset>
                  <div className={ui.grid2}>
                    <Field label={t("Deposit to book")} hint={canDeposit ? t("Paid by card on Stripe's page before the time is booked. It's taken off the first visit's invoice.") : undefined}>
                      <Select className="select" value={canDeposit ? depositKind : "none"} disabled={!canDeposit} onChange={(e) => setDepositKind(e.target.value as DepositKind)}>
                        <option value="none">{t("No deposit")}</option>
                        <option value="fixed">{t("A set amount")}</option>
                        <option value="percent">{t("A percent of the first visit")}</option>
                      </Select>
                    </Field>
                    {canDeposit && depositKind !== "none" && (
                      <Field label={depositKind === "percent" ? t("Percent") : t("Amount")} error={badDeposit && depositValue !== "" ? (depositKind === "percent" ? t("Between 1 and 100.") : t("More than 0.")) : null}>
                        <div className={ui.affix}>
                          {depositKind === "fixed" && <span aria-hidden="true">{currencySymbol()}</span>}
                          <input className="input" inputMode="decimal" value={depositValue} onChange={(e) => setDepositValue(e.target.value.replace(/[^0-9.]/g, "").slice(0, 9))} aria-invalid={(badDeposit && depositValue !== "") || undefined} />
                          {depositKind === "percent" && <span aria-hidden="true">%</span>}
                        </div>
                      </Field>
                    )}
                  </div>
                  {!canDeposit && !stripe.isPending && (
                    <p className={ui.note}><T text="To take a deposit, connect Stripe in <link>Settings → Payments</link>. Until then, times are booked with nothing to pay." link={(x) => <Link to="/settings?tab=payments">{x}</Link>} /></p>
                  )}
                </>
              )}
            </div>
          </Section>
        )}
        <Section
          level={3}
          title={t("Questions")}
          count={questions.length}
          action={<button type="button" disabled={questions.length >= 30} onClick={() => setQuestions([...questions, { key: "", label: "", type: "text", required: false }])}><Icon name="plus" size={14} />{t("Add question")}</button>}
        >
          <p className={ui.note}>{t("Name, email, phone and address are always asked. Files people send (plans, photos) show on the request under Plans and files.")}</p>
          {questions.length > 0 && (
            <ol className={ui.questions}>
              {questions.map((q, i) => (
                <li key={i} className={ui.question}>
                  <span className={ui.num} aria-hidden="true">{i + 1}</span>
                  <input className="input" value={q.label} onChange={(e) => setQ(i, { label: e.target.value })} placeholder={t("Question")} maxLength={200} aria-label={t("Question {number}", { number: i + 1 })} />
                  <Select className={`select ${ui.qType}`} value={q.type} onChange={(e) => setQ(i, { type: e.target.value as QType, options: ["choice", "multi_choice"].includes(e.target.value) ? q.options ?? ["Option 1"] : undefined })} aria-label={t("Answer type for question {number}", { number: i + 1 })}>
                    {QTYPES.map(([v, l]) => <option key={v} value={v}>{t(l)}</option>)}
                  </Select>
                  <span className={ui.qMore}>
                    <Menu
                      label={t("More actions for question {number}", { number: i + 1 })}
                      title={q.label.trim() || t("Question {number}", { number: i + 1 })}
                      triggerClassName="btn btn-icon btn-ghost"
                      items={[
                        { label: t("Move up"), icon: "chevronUp", disabled: i === 0, onSelect: () => move(i, -1) },
                        { label: t("Move down"), icon: "chevronDown", disabled: i === questions.length - 1, onSelect: () => move(i, 1) },
                        { separator: true },
                        { label: t("Remove question"), icon: "trash", danger: true, onSelect: () => setQuestions(questions.filter((_, j) => j !== i)) },
                      ]}
                    />
                  </span>
                  <div className={ui.qSub}>
                    <label className="checkbox small"><input type="checkbox" checked={q.required} onChange={(e) => setQ(i, { required: e.target.checked })} />{t("Required")}</label>
                    {(q.type === "choice" || q.type === "multi_choice") && <input className="input input-sm grow" value={(q.options ?? []).join(", ")} onChange={(e) => setQ(i, { options: e.target.value.split(",") })} placeholder={t("Options, separated by commas")} aria-label={t("Options for question {number}", { number: i + 1 })} />}
                  </div>
                </li>
              ))}
            </ol>
          )}
        </Section>
        {form && link && (
          <Section level={3} title={t("Share")}>
            <div className={ui.share}>
              <code className="code-pill grow">{link}</code>
              <Button size="sm" icon="copy" onClick={() => copyText(link, t("Link copied"))}>{t("Copy link")}</Button>
              <a className="btn btn-sm" href={link} target="_blank" rel="noreferrer"><Icon name="external" size={14} />{t("Open")}</a>
              {onEmbed && <Button size="sm" icon="code" onClick={onEmbed}>{t("Put it on your website")}</Button>}
            </div>
          </Section>
        )}
        <FormError error={save.error} />
        <div className="form-actions">
          {onDelete && <Button variant="danger" icon="trash" className={`btn-ghost ${ui.delete}`} onClick={onDelete}>{t("Delete form")}</Button>}
          <FormChecks />
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" variant="primary" loading={save.isPending} disabled={clash || badZips.length > 0 || badDeposit}>{form ? t("Save form") : t("Create form")}</Button>
        </div>
      </form>
    </Dialog>
  );
}

/** The next few times a client would be offered with these settings, as a check before saving. */
function NextOpenings({ formId, minutes, leadDays, mostADay, crewId }: { formId?: string; minutes: number; leadDays: number; mostADay: number | null; crewId: string | null }) {
  const { company } = useSession();
  const typed = { form_id: formId, slot_minutes: minutes, lead_time_days: leadDays, max_per_day: mostADay, crew_id: crewId };
  // Asked for once the typing stops.
  const [asked, setAsked] = useState(typed);
  const key = JSON.stringify(typed);
  useEffect(() => {
    const timer = setTimeout(() => setAsked(JSON.parse(key)), 500);
    return () => clearTimeout(timer);
  }, [key]);
  const next = useQuery({
    queryKey: ["booking-next-openings", company.id, asked],
    meta: { silent: true },
    placeholderData: keepPreviousData,
    queryFn: () => api.post<{ timezone: string; timezone_label: string; window_min: number; slots: OpenSlot[] }>("/booking-forms/openings", asked),
  });
  return (
    <div className={ui.openings} aria-live="polite">
      <strong>{t("The next times a client would see")}</strong>
      {next.isPending ? (
        <span className="muted small">{t("Looking at your schedule…")}</span>
      ) : next.error || !next.data ? (
        <span className="muted small">{t("The open times couldn't be read just now. They'll show here once they can.")}</span>
      ) : next.data.slots.length === 0 ? (
        <span className="muted small">{t("Nothing is open in the next 60 days with these settings. Check your working days and hours in Settings → Workday and time clock, and what's on the schedule.")}</span>
      ) : (
        <>
          <div className={ui.chips}>{next.data.slots.map((slot) => <span key={slot.starts_at} className="chip">{slotLabel(slot, next.data.timezone, next.data.window_min, companyCountry())}</span>)}</div>
          <span className="muted small">{t("In {zone}, from your working hours and what's already on the schedule.", { zone: next.data.timezone_label })}</span>
        </>
      )}
    </div>
  );
}
