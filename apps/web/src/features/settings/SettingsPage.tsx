/**
 * Settings, a screen of its own (Settings-redesign canvas, A): on a computer there's no app sidebar
 * or top bar here (AppShell), only Settings' own list of sections on the left, with "Back to <the
 * business>" and a search over it, and the open section on a white panel beside it.
 *
 * - /settings, no section: every section and what it's set to, four across, under what's still to
 *   set up and a search (SettingsHome).
 * - /settings?tab=…: the section, under its group's name, its title and a line on what it's for. Its
 *   parts that save together save with one dark save bar at the bottom (SettingsKit PageSaveProvider).
 * - A phone: a grouped list with your profile at the top, what's still to set up, a search, and each
 *   section's value at the end of its row; each section a screen of its own with a way back.
 *
 * Sections are grouped the way people look for them (sections.ts). An old link to a part that moved
 * (?tab=company#numbering) opens its new page at it.
 */
import { starterWords } from "@crewtavo/core/starterWords";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { Face } from "@/components/ui/Avatar";
import { Icon } from "@/components/ui/Icon";
import { Crumb, PageHeader, useDocumentTitle } from "@/components/ui/PageHeader";
import { slashIsFree } from "@/components/ui/Toolbar";
import { api } from "@/lib/api";
import { clockText } from "@/lib/format";
import { msg, t } from "@/lib/i18n";
import { lastScreen } from "@/lib/lastScreen";
import { hasRole, isSub, useSession, type Session } from "@/lib/session";
import { useSetup, type SetupStep } from "../home/SetupCard";
import { ApiSettings } from "./ApiSettings";
import { AssistantSettings } from "./AssistantSettings";
import { CalendarSettings } from "./CalendarSettings";
import { ChecklistSettings } from "./ChecklistSettings";
import { ClientNotificationSettings } from "./ClientNotificationSettings";
import { useCompanyDetails } from "./companyDetails";
import { CompanySettings, JobsSettings, QuotesInvoicesSettings, WorkdaySettings } from "./CompanySettings";
import { ContractSettings } from "./ContractSettings";
import { CrewSettings } from "./CrewSettings";
import { CustomFieldSettings } from "./CustomFieldSettings";
import { DataSettings } from "./DataSettings";
import { EmailSettings } from "./EmailSettings";
import { HostingSettings } from "./HostingSettings";
import { LicenseSettings } from "./LicenseSettings";
import { MapsSettings } from "./MapsSettings";
import { NotificationSettings } from "./NotificationSettings";
import { PaymentSettings, useAutopayStatus } from "./PaymentSettings";
import { PriceList } from "./PriceList";
import { ProfileSettings } from "./ProfileSettings";
import { BookingLinkSettings } from "./BookingLinkSettings";
import { RolesSettings } from "./RolesSettings";
import { SalesAreaSettings } from "./SalesAreaSettings";
import { ZoneSettings } from "../dispatch/ZoneSettings";
import { ScheduleSettings } from "./ScheduleSettings";
import { PlanSettings } from "../memberships/PlanSettings";
import { movedTab, searchSettings, settingsGroups, type SettingsField, type SettingsGroup, type SettingsItem, type SettingsTab } from "./sections";
import { PageSaveProvider, SettingsActionsSlot, usePhoneLayout } from "./SettingsKit";
import { StorageSettings } from "./StorageSettings";
import { TeamSettings } from "./TeamSettings";
import { TemplateSettings } from "./TemplateSettings";
import { WebAddressSettings } from "./WebAddressSettings";
import { WeatherSettings } from "./WeatherSettings";

/** One line under a section's title: what it's for. Sections with their own words at the top have none. */
const LEDES: Partial<Record<SettingsTab, string>> = {
  profile: msg("Your name, photo and password, and how Crewtavo looks for you."),
  notifications: msg("What reaches you, and how: on this device, by email and by text, and when team chat stays quiet."),
  company: msg("Your business details, shown on quotes, invoices and the Client Hub."),
  "quotes-invoices": msg("Tax, due dates and numbering for your quotes and invoices, and the email an invoice is sent with."),
  jobs: msg("When a job counts as done, and how its profit is watched."),
  workday: msg("Your hours and days, the arrival window clients are told, and how the time clock works."),
  schedule: msg("How the schedule snaps, and how each crew's stops are put in order."),
  memberships: msg("Plans clients join for a month or a year at a time: what each includes, what it costs, whether it renews, and what members pay for other work."),
  templates: msg("How your estimates, proposals and invoices look. Change anything below and the page follows."),
  contracts: msg("Your contract's wording, a section at a time: payment, changes to the work, your warranty, the right to cancel. Each one prints above the signatures or on the terms pages after the estimate."),
  email: msg("Quotes, invoices, reminders, team invites and notifications go out from your business address, so clients see your name and replies land in your inbox."),
  weather: msg("The work that needs good weather, and how good. Visits in the next few days for jobs with that work get a weather warning on the schedule, on Home and on the crew's visit. Nothing is moved by itself."),
  "custom-fields": msg("Your own fields, like a gate code, a permit number or a unit's model. They're filled in where each record is edited, and show on it once they have a value. Crews see a visit's job and property fields."),
  maps: msg("The imagery Measure draws on, and where address suggestions come from."),
  data: msg("Bring work over from Jobber, download everything you keep here, the nightly backups, and the anonymous usage and error reports."),
  "client-notifications": msg("What Crewtavo tells your clients by itself. Each message is a rule in Automations, where you can change its words."),
  team: msg("Who can sign in, what they can do, and what an hour of their time costs."),
  roles: msg("What each kind of person on your team can see and change."),
  crews: msg("The people on a crew are on its visits: they see them on My day, get them in their calendar and hear when one changes. Pick people on a visit to send only them."),
  zones: msg("Where each crew works and what your people can do. The schedule warns when a visit is outside its crew's zones, needs a skill nobody on it has, or fills the crew's day, and suggests crews that fit."),
  "sales-areas": msg("New requests go to the salesperson who covers the property's zip code, from your forms, the phone or anywhere else, and a quote made from one goes to the same person. They get a notification."),
  checklists: msg("What crews fill in on a visit: inspections, safety steps and sign-offs, each step able to open the guide for how it's done."),
  calendars: msg("Other calendars on your schedule, and your visits in your own calendar."),
  "booking-link": msg("Your own link for anyone to pick a time with you."),
  assistants: msg("Add Crewtavo to Claude or ChatGPT, and choose what each assistant may change."),
  api: msg("Connect Zapier, Make, n8n or your own tools: keys that read and add records, and webhooks that tell them when something happens."),
  license: msg("The Crewtavo Terms, the license, and who agreed to them."),
};

/** Sections whose lists or previews need more room than a form; the price list and people tables fill the panel. */
const WIDE = new Set<SettingsTab>(["templates", "contracts", "checklists", "storage", "hosting"]);
const FILL = new Set<SettingsTab>(["prices", "team"]);

function SettingsBody({ tab }: { tab: SettingsTab }) {
  const session = useSession();
  switch (tab) {
    case "profile": return <ProfileSettings />;
    case "notifications": return <NotificationSettings phone={session.profile.phone} />;
    case "booking-link": return <BookingLinkSettings />;
    case "company": return <CompanySettings />;
    case "payments": return <PaymentSettings />;
    case "quotes-invoices": return <QuotesInvoicesSettings />;
    case "jobs": return <JobsSettings />;
    case "workday": return <WorkdaySettings />;
    case "schedule": return <ScheduleSettings />;
    case "address": return <WebAddressSettings />;
    case "hosting": return <HostingSettings />;
    case "storage": return <StorageSettings />;
    case "team": return <TeamSettings />;
    case "roles": return <RolesSettings />;
    case "crews": return <CrewSettings />;
    case "zones": return <ZoneSettings />;
    case "sales-areas": return <SalesAreaSettings />;
    case "prices": return <PriceList />;
    case "memberships": return <PlanSettings />;
    case "templates": return <TemplateSettings />;
    case "contracts": return <ContractSettings />;
    case "custom-fields": return <CustomFieldSettings />;
    case "checklists": return <ChecklistSettings />;
    case "weather": return <WeatherSettings />;
    case "client-notifications": return <ClientNotificationSettings />;
    case "email": return <EmailSettings />;
    case "calendars": return <CalendarSettings />;
    case "assistants": return <AssistantSettings />;
    case "api": return <ApiSettings />;
    case "maps": return <MapsSettings />;
    case "data": return <DataSettings />;
    case "license": return <LicenseSettings />;
  }
}

const itemKey = (item: SettingsItem) => ("tab" in item ? item.tab : item.to);
const itemLink = (item: SettingsItem) => ("tab" in item ? `/settings?tab=${item.tab}` : item.to);

export function SettingsPage() {
  const session = useSession();
  const [params] = useSearchParams();
  const location = useLocation();
  const phone = usePhoneLayout();
  const groups = settingsGroups(session);
  // A sub has only their profile here.
  const sub = isSub(session);
  const items = groups.flatMap((g) => g.items);
  const requested = params.get("tab");
  const chosen = requested && items.some((i) => "tab" in i && i.tab === requested) ? (requested as SettingsTab) : null;
  const tab: SettingsTab = sub ? "profile" : (chosen ?? "profile");
  const group = groups.find((g) => g.items.some((i) => "tab" in i && i.tab === tab));
  const item = group?.items.find((i) => "tab" in i && i.tab === tab);
  const label = item ? t(item.label) : t("Settings");
  const lede = LEDES[tab];
  useHashScroll(chosen, location.hash);
  // The header's actions, where a section puts its main one (SettingsActions).
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const actions = useMemo(() => ({ el: slot }), [slot]);

  // A part that moved to a page of its own (sections.ts MOVED): its new page, at it.
  const moved = movedTab(requested, location.hash);
  if (moved && !sub) return <Navigate to={{ search: `?tab=${moved}`, hash: location.hash }} replace />;

  const body = (
    <SettingsActionsSlot.Provider value={actions}>
      <div className="settings-body">
        <SettingsBody tab={tab} />
      </div>
    </SettingsActionsSlot.Provider>
  );

  if (sub) {
    return (
      <PageSaveProvider>
        <div className={phone ? "settings-page m-grouped" : "settings-page"}>
          <div className="page-header">
            <h1 className="page-title">{t("Profile")}</h1>
            <div className="page-actions" ref={setSlot} />
          </div>
          <ProfileTitle />
          <div className="settings-main">{body}</div>
        </div>
      </PageSaveProvider>
    );
  }

  // A phone: the list of sections, or one of them with the way back.
  if (phone && !chosen) return <SettingsIndex session={session} groups={groups} />;
  if (phone) {
    return (
      <PageSaveProvider key={tab}>
        <div className="settings-page m-grouped">
          <SectionTitle title={label} />
          <div className="page-header detail-head settings-phone-head">
            <div className="detail-crumb"><Crumb to="/settings">{t("Settings")}</Crumb></div>
            <h1 className="page-title">{label}</h1>
            <div className="page-actions" ref={setSlot} />
            {lede && <p className="page-lede">{t(lede)}</p>}
          </div>
          {body}
        </div>
      </PageSaveProvider>
    );
  }

  return (
    <div className="settings-screen">
      <SettingsRail session={session} groups={groups} tab={chosen} />
      <div className="settings-panel" data-wide={chosen ? (FILL.has(tab) ? "fill" : WIDE.has(tab) || undefined) : "fill"}>
        {chosen ? (
          <PageSaveProvider key={tab}>
            <SectionTitle title={label} />
            <div className="settings-panel-inner">
              <div className="settings-head">
                <div className="settings-head-text">
                  {group && <p className="settings-crumb">{t(group.title)}</p>}
                  <h1 className="settings-title">{label}</h1>
                  {lede && <p className="settings-lede">{t(lede)}</p>}
                </div>
                <div className="settings-head-actions page-actions" ref={setSlot} />
              </div>
              {body}
            </div>
          </PageSaveProvider>
        ) : (
          <SettingsHome session={session} groups={groups} />
        )}
      </div>
    </div>
  );
}

/**
 * Opening a section starts at its top; opening it at a part (#numbering, from a search or an old
 * link) scrolls there once the part is drawn, and marks it for a moment.
 */
function useHashScroll(tab: string | null, hash: string) {
  useEffect(() => {
    const id = decodeURIComponent(hash.replace(/^#/, ""));
    if (!id) return void window.scrollTo({ top: 0, behavior: "instant" });
    let tries = 0;
    let timer = 0;
    const find = () => {
      const el = document.getElementById(id);
      if (el) {
        el.scrollIntoView({ block: "start", behavior: "instant" });
        el.setAttribute("data-flash", "");
        timer = window.setTimeout(() => el.removeAttribute("data-flash"), 1600);
        return;
      }
      // Its section may still be loading.
      if (tries++ < 40) timer = window.setTimeout(find, 75);
    };
    find();
    return () => window.clearTimeout(timer);
  }, [tab, hash]);
}

/** The tab's title: the section, then Settings. */
function SectionTitle({ title }: { title: string }) {
  useDocumentTitle(`${title} · ${t("Settings")}`);
  return null;
}

function ProfileTitle() {
  useDocumentTitle(t("Profile"));
  return null;
}

/** "Back to Acme Paving": where you were before Settings, or Home. */
function BackLink({ session, className }: { session: Session; className: string }) {
  return (
    <Link to={lastScreen()} className={className}>
      <Icon name="chevronLeft" size={16} />
      <span>{t("Back to {name}", { name: session.company.name })}</span>
    </Link>
  );
}

/**
 * The list of sections on a computer: the way back, the search, All settings, then each group's
 * sections, the open one raised with its icon in green. It stays in view as the section scrolls,
 * and scrolls by itself when it's taller than the window.
 */
function SettingsRail({ session, groups, tab }: { session: Session; groups: SettingsGroup[]; tab: SettingsTab | null }) {
  const current = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    current.current?.scrollIntoView({ block: "nearest" });
  }, [tab]);
  return (
    <aside className="settings-rail" aria-label={t("Settings")}>
      <BackLink session={session} className="settings-back" />
      <SettingsSearch session={session} groups={groups} variant="rail" />
      <nav className="settings-nav" aria-label={t("Settings sections")}>
        <Link to="/settings" className="settings-link" aria-current={tab ? undefined : "page"}>
          <Icon name="apps" size={15} />
          {t("All settings")}
        </Link>
        {groups.map((g) => (
          <div key={g.title} className="settings-group" role="group" aria-label={t(g.title)}>
            <span className="settings-group-title" aria-hidden="true">{t(g.title)}</span>
            {g.items.map((it) =>
              "tab" in it ? (
                <Link key={it.tab} ref={tab === it.tab ? current : undefined} to={`?tab=${it.tab}`} className="settings-link" aria-current={tab === it.tab ? "page" : undefined}>
                  <Icon name={it.icon} size={15} />
                  {t(it.label)}
                </Link>
              ) : (
                <Link key={it.to} to={it.to} className="settings-link">
                  <Icon name={it.icon} size={15} />
                  {t(it.label)}
                  <Icon name="arrowUpRight" size={12} className="settings-link-out" />
                  <span className="sr-only">{t("Opens its own screen")}</span>
                </Link>
              ),
            )}
          </div>
        ))}
      </nav>
    </aside>
  );
}

/**
 * Settings' search: the sections, and the single settings inside them (sections.ts), as you type.
 * On the rail its results drop down under it; on the home they take the place of the list.
 * ↑ ↓ to move, ↵ to open (a setting opens its page at it), esc to clear. "/" comes here.
 */
function SettingsSearch({ session, groups, variant, onQuery }: { session: Session; groups: SettingsGroup[]; variant: "rail" | "home"; onQuery?: (query: string) => void }) {
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const found = searchSettings(groups, session, query, t);
  const results: Array<{ key: string; to: string; item?: SettingsItem; field?: SettingsField }> = [
    ...found.pages.map((item) => ({ key: itemKey(item), to: itemLink(item), item })),
    ...found.fields.map((field) => ({ key: `${field.tab}#${field.label}`, to: `/settings?tab=${field.tab}#${field.id}`, field })),
  ];
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (!slashIsFree(e) || !input.current?.isConnected) return;
      e.preventDefault();
      e.stopPropagation();
      input.current.focus();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
  const change = (next: string) => {
    setQuery(next);
    setActive(0);
    onQuery?.(next);
  };
  const open = (to: string) => {
    change("");
    input.current?.blur();
    navigate(to);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape" && query) {
      e.preventDefault();
      change("");
    } else if (e.key === "ArrowDown" && results.length) {
      e.preventDefault();
      setActive((a) => (a + 1) % results.length);
    } else if (e.key === "ArrowUp" && results.length) {
      e.preventDefault();
      setActive((a) => (a - 1 + results.length) % results.length);
    } else if (e.key === "Enter" && results[active]) {
      e.preventDefault();
      open(results[active]!.to);
    }
  };
  const showing = query.trim().length > 0;
  return (
    <div className={`settings-search settings-search-${variant}`}>
      <label className="settings-search-field">
        <Icon name="search" size={variant === "home" ? 18 : 15} />
        <input
          ref={input}
          type="search"
          value={query}
          onChange={(e) => change(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder={variant === "home" ? t("Search settings, like “tax” or “time clock”") : t("Search settings")}
          aria-label={t("Search settings")}
          aria-keyshortcuts="/"
          role="combobox"
          aria-expanded={showing}
          aria-controls={listId}
          aria-activedescendant={showing && results[active] ? `${listId}-${active}` : undefined}
          autoComplete="off"
          enterKeyHint="search"
        />
        <kbd className="kbd" aria-hidden="true">{query ? t("esc") : "/"}</kbd>
      </label>
      {showing && (
        <div className="settings-results" id={listId} role="listbox" aria-label={t("Search results")}>
          {results.length === 0 && <p className="settings-results-none">{t("No settings match “{query}”.", { query: query.trim() })}</p>}
          {found.pages.length > 0 && <p className="settings-results-title" aria-hidden="true">{t("Pages")}</p>}
          {results.map((r, i) =>
            r.item ? (
              <Link key={r.key} id={`${listId}-${i}`} role="option" aria-selected={i === active} to={r.to} className="settings-result" onClick={() => change("")} onMouseMove={() => setActive(i)}>
                <Icon name={r.item.icon} size={15} />
                <span className="settings-result-label">{t(r.item.label)}</span>
                {"to" in r.item && <Icon name="arrowUpRight" size={12} className="settings-link-out" />}
              </Link>
            ) : (
              <SearchField key={r.key} first={i === found.pages.length} id={`${listId}-${i}`} active={i === active} field={r.field!} to={r.to} query={query} onOpen={() => change("")} onHover={() => setActive(i)} />
            ),
          )}
        </div>
      )}
    </div>
  );
}

/** A single setting found by the search: its page › its part, its name with the words found marked. */
function SearchField({ field, to, query, id, active, first, onOpen, onHover }: { field: SettingsField; to: string; query: string; id: string; active: boolean; first: boolean; onOpen: () => void; onHover: () => void }) {
  return (
    <>
      {first && <p className="settings-results-title" aria-hidden="true">{t("Settings")}</p>}
      <Link id={id} role="option" aria-selected={active} to={to} className="settings-result settings-result-field" onClick={onOpen} onMouseMove={onHover}>
        <span className="settings-result-label"><Marked text={t(field.label)} query={query} /></span>
        <span className="settings-result-where">{t(field.part)}</span>
      </Link>
    </>
  );
}

/** The words searched for, marked where they are in the text. */
function Marked({ text, query }: { text: string; query: string }) {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const lower = text.toLowerCase();
  const word = words.find((w) => lower.includes(w));
  if (!word) return <>{text}</>;
  const at = lower.indexOf(word);
  return <>{text.slice(0, at)}<mark>{text.slice(at, at + word.length)}</mark>{text.slice(at + word.length)}</>;
}

/** What each section is set to, where it can be said without loading the section: a few words, orange when it needs doing. */
type Status = { text: string; warn?: boolean };
function useStatuses(session: Session, groups: SettingsGroup[]): Partial<Record<string, Status>> {
  const tabs = new Set(groups.flatMap((g) => g.items.flatMap((i) => ("tab" in i ? [i.tab] : []))));
  // How many people have access, beside People (the same list People and Roles load).
  const team = useQuery({ queryKey: ["team", session.company.id], queryFn: () => api.get<Array<{ active: boolean }>>("/team"), enabled: tabs.has("team"), meta: { silent: true } });
  const payments = useAutopayStatus(tabs.has("payments"));
  // The settings themselves, read as the pages read them: only the sections an admin sees need them.
  const details = useCompanyDetails(tabs.has("company"));
  const s = (details.data?.settings ?? {}) as Record<string, any>;
  const out: Partial<Record<string, Status>> = {};
  out.profile = { text: session.profile.full_name || session.profile.email || "" };
  if (tabs.has("company") && details.data) out.company = s.branding?.logo ? { text: details.data.name } : { text: t("No logo"), warn: true };
  if (tabs.has("payments") && payments.data) out.payments = payments.data.connected ? { text: t("Connected") } : { text: t("Not connected"), warn: true };
  if (tabs.has("email")) out.email = session.config.features.email ? { text: t("Connected") } : { text: t("Not connected"), warn: true };
  if (tabs.has("quotes-invoices") && details.data) {
    const days = Math.max(0, Math.round(Number(s.payment_terms_days ?? 30)) || 0);
    out["quotes-invoices"] = { text: days === 0 ? t("Due on receipt") : t.plural(days, { one: "Due in {count} day", other: "Due in {count} days" }) };
  }
  if (tabs.has("workday") && details.data) {
    const hm = (text: unknown, fallback: string) => (typeof text === "string" && /^\d{1,2}:\d{2}/.test(text) ? text : fallback).split(":").map(Number) as [number, number];
    const [sh, sm] = hm(s.working_hours?.start, "07:00");
    const [eh, em] = hm(s.working_hours?.end, "18:00");
    out.workday = { text: `${clockText(sh, sm, { minutes: true })} – ${clockText(eh, em, { minutes: true })}` };
  }
  if (team.data) out.team = { text: String(team.data.filter((m) => m.active).length) };
  return out;
}

/** The steps of the setup checklist that are done in Settings or Apps and aren't done yet (home/SetupCard). */
function useToSetUp(): { steps: SetupStep[]; hide: () => void } | null {
  const setup = useSetup();
  if (setup.state !== "ready") return null;
  const steps = setup.steps.filter((s) => !s.done && /^\/(settings|apps)\b/.test(s.to));
  return steps.length ? { steps, hide: setup.hide } : null;
}

/** "Still to set up": each step with what it's for and its button; Hide puts the checklist away, here and on Home. */
function StillToSetUp({ todo, phone }: { todo: { steps: SetupStep[]; hide: () => void }; phone?: boolean }) {
  return (
    <section className={phone ? "settings-todo settings-todo-phone" : "settings-todo"} aria-labelledby="settings-todo-title">
      <div className="settings-home-head">
        <h2 id="settings-todo-title">{t("Still to set up")}</h2>
        <span className="settings-home-count">{t.plural(todo.steps.length, { one: "{count} left", other: "{count} left" })}</span>
        <button type="button" className="link-btn settings-home-hide" onClick={todo.hide}>{t("Hide")}</button>
      </div>
      <ul role="list">
        {todo.steps.map((step) => (
          <li key={step.key} className="settings-todo-row">
            <div className="settings-todo-text">
              <strong>{step.title}</strong>
              <span>{step.detail}</span>
            </div>
            <Link to={step.to} className="btn btn-sm">{step.action}</Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * Settings' home on a computer (Settings-redesign canvas, A · Home): the way back, Settings and who
 * you are here, the search, what's still to set up, then every section and what it's set to.
 */
function SettingsHome({ session, groups }: { session: Session; groups: SettingsGroup[] }) {
  const [query, setQuery] = useState("");
  const statuses = useStatuses(session, groups);
  const todo = useToSetUp();
  useDocumentTitle(t("Settings"));
  const owner = session.role === "owner";
  return (
    <div className="settings-panel-inner settings-home">
      <h1 className="settings-home-title">{t("Settings")}</h1>
      <p className="settings-lede">
        {owner
          ? t("{name} · you're the owner, so you see every section.", { name: session.company.name })
          : t("{name} · the sections your role can change.", { name: session.company.name })}
      </p>
      <SettingsSearch session={session} groups={groups} variant="home" onQuery={setQuery} />
      {!query.trim() && (
        <>
          {todo && <StillToSetUp todo={todo} />}
          <section className="settings-every" aria-labelledby="settings-every-title">
            <div className="settings-home-head settings-home-head-flat">
              <h2 id="settings-every-title">{t("Every section")}</h2>
              <span className="settings-home-count">{t("and what it's set to")}</span>
            </div>
            <div className="settings-cols">
              {groups.map((g) => (
                <section key={g.title} className="settings-col" aria-label={t(g.title)}>
                  <h3>{t(g.title)}</h3>
                  <ul role="list">
                    {g.items.map((it) => {
                      const status = "tab" in it ? statuses[it.tab] : undefined;
                      return (
                        <li key={itemKey(it)}>
                          <Link to={itemLink(it)} className="settings-col-link">
                            <Icon name={it.icon} size={15} />
                            <span className="settings-col-label">{t(it.label)}</span>
                            {"to" in it && <><Icon name="arrowUpRight" size={12} className="settings-link-out" /><span className="sr-only">{t("Opens its own screen")}</span></>}
                            {status && <span className="settings-status" data-warn={status.warn || undefined}>{status.text}</span>}
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              ))}
            </div>
          </section>
        </>
      )}
    </div>
  );
}

/**
 * A phone's Settings: you at the top (your profile), what's still to set up, a search, then each
 * group of sections as an inset list, with what each is set to at the end of its row. Every row opens
 * its section, or its own screen (Packages, Online booking, Automations).
 */
function SettingsIndex({ session, groups }: { session: Session; groups: SettingsGroup[] }) {
  const [search, setSearch] = useState("");
  const statuses = useStatuses(session, groups);
  const todo = useToSetUp();
  const found = searchSettings(groups, session, search, t);
  const words = search.trim();
  const profile = session.profile;

  return (
    <div className="settings-page settings-index m-grouped">
      <PageHeader title={t("Settings")} />
      <PhoneSearch value={search} onChange={setSearch} />
      {words ? (
        found.pages.length || found.fields.length ? (
          <>
            {found.pages.length > 0 && <IndexList label={t("Search results")}>{found.pages.map((i) => <IndexRow key={itemKey(i)} item={i} status={"tab" in i ? statuses[i.tab] : undefined} />)}</IndexList>}
            {found.fields.length > 0 && (
              <section className="settings-index-group" aria-label={t("Settings")}>
                <h2 className="settings-index-title">{t("Settings")}</h2>
                <IndexList>
                  {found.fields.map((f) => (
                    <li key={`${f.tab}#${f.label}`}>
                      <Link to={`/settings?tab=${f.tab}#${f.id}`} className="settings-index-link">
                        <span className="settings-index-label">{t(f.label)}</span>
                        <span className="settings-index-count">{t(f.part)}</span>
                        <Icon name="chevronRight" size={16} />
                      </Link>
                    </li>
                  ))}
                </IndexList>
              </section>
            )}
          </>
        ) : (
          <p className="settings-index-none">{t("No settings match “{query}”.", { query: words })}</p>
        )
      ) : (
        <>
          <Link to="?tab=profile" className="settings-me">
            <span className="avatar" style={{ background: profile.color || "var(--avatar)" }}><Face name={profile.full_name || profile.email} photo={profile.avatar_url} /></span>
            <span className="settings-me-text">
              <span className="settings-me-name">{profile.full_name || profile.email}</span>
              <span className="settings-me-sub">{starterWords(session.roleName, t)} · {t("Your profile")}</span>
            </span>
            <Icon name="chevronRight" size={16} />
          </Link>
          {todo && <StillToSetUp todo={todo} phone />}
          {groups.map((g) => {
            const rows = g.items.filter((i) => !("tab" in i && i.tab === "profile"));
            if (!rows.length) return null;
            // A crew lead's few sections read as one list, without group names.
            const named = hasRole(session, "admin", "office", "estimator");
            return (
              <section key={g.title} className="settings-index-group" aria-label={t(g.title)}>
                {named && <h2 className="settings-index-title">{t(g.title)}</h2>}
                <IndexList>{rows.map((i) => <IndexRow key={itemKey(i)} item={i} status={"tab" in i ? statuses[i.tab] : undefined} />)}</IndexList>
              </section>
            );
          })}
        </>
      )}
    </div>
  );
}

/** The phone list's search: no "/" there. */
function PhoneSearch({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <label className="search-field">
      <Icon name="search" size={15} />
      <input type="search" value={value} onChange={(e) => onChange(e.target.value)} placeholder={t("Search settings")} aria-label={t("Search settings")} enterKeyHint="search" autoComplete="off" />
    </label>
  );
}

function IndexList({ children, label }: { children: ReactNode; label?: string }) {
  return <ul className="settings-index-list" role="list" aria-label={label}>{children}</ul>;
}

function IndexRow({ item, status }: { item: SettingsItem; status?: Status }) {
  return (
    <li>
      <Link to={"tab" in item ? `?tab=${item.tab}` : item.to} className="settings-index-link">
        <span className="settings-index-icon" aria-hidden="true"><Icon name={item.icon} size={17} /></span>
        <span className="settings-index-label">{t(item.label)}</span>
        {status && <span className="settings-index-count settings-status" data-warn={status.warn || undefined}>{status.text}</span>}
        <Icon name={"to" in item ? "arrowUpRight" : "chevronRight"} size={16} />
      </Link>
    </li>
  );
}
