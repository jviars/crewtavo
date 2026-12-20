/**
 * The ? beside the bell. Crewtavo has no support desk, so this is where people help themselves:
 * ask Claude or ChatGPT with the docs page for this screen attached (the same prompt as the Ask
 * buttons on crewtavo.com/docs), open the docs, the company's own guides, or connect an assistant.
 * Owners and admins, who run the server, also get a bug report on GitHub with the version filled in.
 */
import { useQuery } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Link, useLocation } from "react-router-dom";
import { bugReportUrl } from "@/lib/problemReport";
import { hasRole, isSub, useSession, type Session } from "@/lib/session";
import { Button } from "../ui/Button";
import { Icon, type IconName } from "../ui/Icon";
import { SHEET_QUERY } from "../ui/menuModel";
import { t } from "@/lib/i18n";

const DOCS = "https://crewtavo.com/docs/";

/**
 * Support Crewtavo, in the account menu (AppShell): crewtavo.com's sponsor page, in Spanish when the
 * app is. Only owners and admins, who chose Crewtavo and run it, are shown it: never the crew, the
 * office or a sub, who didn't pick the software and shouldn't be asked to pay for it.
 */
export const sponsorPage = (locale: string): string => (locale === "es" ? "https://crewtavo.com/es/patrocinar/" : "https://crewtavo.com/sponsor/");
export const offersSponsor = (session: Pick<Session, "role">): boolean => hasRole(session, "admin");

// The docs page for each screen, by the first part of its address.
const PAGES: Record<string, string> = {
  "": "getting-started/home-screen",
  schedule: "jobs/schedule-and-routes",
  clients: "clients/clients-and-properties",
  requests: "sales/requests",
  quotes: "sales/quotes",
  pipeline: "sales/sales-board",
  measure: "measuring/measure-yards-and-roofs",
  paving: "measuring/paving-takeoffs",
  roofing: "measuring/roofing-estimates",
  jobs: "jobs/jobs-and-recurring-service",
  invoices: "billing/invoices",
  payouts: "billing/invoices",
  finance: "billing/finance-and-metrics",
  metrics: "billing/finance-and-metrics",
  reports: "billing/finance-and-metrics",
  marketing: "clients/marketing",
  messages: "clients/messages",
  automations: "clients/automations",
  booking: "sales/booking-form-on-your-website",
  timesheets: "team/timesheets-and-pay",
  equipment: "jobs/equipment",
  kb: "team/knowledge-base",
  subs: "team/subcontractors",
  apps: "connections/apps",
  chat: "connections/team-chat",
  drive: "connections/drive",
  applicants: "connections/careers",
  website: "connections/sveltia-cms",
  field: "field/your-day-in-the-field",
};

// Settings, by tab.
const SETTINGS: Record<string, string> = {
  profile: "team/your-profile-and-phone",
  company: "getting-started/company-settings",
  hosting: "hosting/settings",
  storage: "hosting/storage",
  team: "getting-started/invite-your-team",
  roles: "team/roles-and-permissions",
  crews: "jobs/crews-and-checklists",
  checklists: "jobs/crews-and-checklists",
  prices: "sales/price-list",
  templates: "sales/estimate-templates",
  contracts: "sales/contract-terms",
  email: "connections/email",
  calendars: "connections/google-calendar",
  assistants: "connections/claude-and-chatgpt",
  payments: "connections/stripe",
};

/** The docs page about this screen ("billing/invoices"), or null when there isn't one. */
export function docsPage(pathname: string, search: string, sub = false): string | null {
  const first = pathname.split("/")[1] ?? "";
  if (first === "field" && sub) return "field/subcontractor-guide";
  if (first === "settings") return SETTINGS[new URLSearchParams(search).get("tab") ?? ""] ?? null;
  return PAGES[first] ?? null;
}

/** What Ask Claude and Ask ChatGPT send: the docs page (or the index of them all) and the question. */
export function askUrl(ai: "claude" | "chatgpt", page: string | null, question: string): string {
  const docs = page ? `${DOCS}${page}.md` : "https://crewtavo.com/llms.txt";
  const q = encodeURIComponent(`Read ${docs} and help me with this question about Crewtavo: ${question}`);
  return ai === "claude" ? `https://claude.ai/new?q=${q}` : `https://chatgpt.com/?q=${q}`;
}

/** Opens Help from elsewhere (the phone's More sheet, where the team finds it). */
let opener: (() => void) | null = null;
export const openHelp = () => opener?.();

/** Whether the shell's popovers are the phone's sheets rather than dropping from their buttons: the same width a menu turns into a sheet at. */
export const phoneLayout = () => window.matchMedia(SHEET_QUERY).matches;

export function HelpButton({ buttonClassName = "icon-btn" }: { buttonClassName?: string }) {
  const session = useSession();
  const location = useLocation();
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const sub = isSub(session);
  const admin = hasRole(session, "admin");
  const page = docsPage(location.pathname, location.search, sub);

  // The release this server runs, for the bug report (GitHub asks for it).
  const health = useQuery({
    queryKey: ["health"],
    enabled: open && admin,
    staleTime: Infinity,
    meta: { silent: true },
    queryFn: async () => ((await (await fetch("/api/health")).json()) as { version?: string }).version ?? "",
  });
  const report = bugReportUrl({ version: health.data || undefined });

  useEffect(() => {
    const p = panel.current;
    if (!p) return;
    opener = () => {
      try {
        p.showPopover();
      } catch {
        // Already open.
      }
    };
    const onToggle = (e: Event) => {
      const isOpen = (e as Event & { newState: string }).newState === "open";
      setOpen(isOpen);
      if (!isOpen) return;
      // A phone's sheet sits at the bottom (base.css); a computer's drops from the ?.
      const r = button.current?.getBoundingClientRect();
      if (phoneLayout() || !r?.width) {
        p.style.top = p.style.left = "";
        return;
      }
      p.style.top = `${r.bottom + 8}px`;
      p.style.left = `${Math.max(12, Math.min(window.innerWidth - p.offsetWidth - 12, r.right - p.offsetWidth))}px`;
    };
    p.addEventListener("toggle", onToggle);
    return () => {
      opener = null;
      p.removeEventListener("toggle", onToggle);
    };
  }, []);

  const close = () => panel.current?.hidePopover();
  const ask = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const question = new FormData(e.currentTarget).get("question")!.toString().trim();
    const ai = (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "chatgpt" ? "chatgpt" : "claude";
    window.open(askUrl(ai, page, question), "_blank", "noopener");
    close();
  };

  return (
    <>
      <button ref={button} type="button" className={buttonClassName} aria-label={t("Help")} title={t("Help")} popovertarget={id} aria-expanded={open}>
        <Icon name="help" size={20} />
      </button>
      <div ref={panel} id={id} className="panel help-panel" popover="auto" role="dialog" aria-label={t("Help")}>
        <span className="sheet-grab" aria-hidden="true" />
        <h2 className="sheet-title">{t("Help")}</h2>
        <form className="help-ask" onSubmit={ask}>
          <input id={`${id}-q`} name="question" className="input" required pattern=".*\S.*" aria-label={t("Ask AI about Crewtavo")} placeholder={t("Ask AI about Crewtavo")} autoComplete="off" />
          <div className="help-ask-buttons">
            <Button type="submit" value="claude" size="sm" className="grow">{t("Ask Claude")}</Button>
            <Button type="submit" value="chatgpt" size="sm" className="grow">{t("Ask ChatGPT")}</Button>
          </div>
          <span className="help-note">{t("It reads Crewtavo's docs to answer. Leave out client names.")}</span>
        </form>
        <div className="help-list">
          <HelpRow icon="book" title={page ? t("Docs for this screen") : t("Crewtavo docs")} href={`${DOCS}${page ? `${page}/` : ""}`} onClick={close} />
          {!sub && <HelpRow icon="clipboard" title={t("Your company's guides")} to="/kb" onClick={close} />}
          {!sub && <HelpRow icon="sparkle" title={t("Connect Claude or ChatGPT")} to="/settings?tab=assistants" onClick={close} />}
          {admin && <HelpRow icon="alert" title={t("Report a problem")} body={t("Public on GitHub, with no promise of a reply. Leave out client details.")} href={report} onClick={close} />}
        </div>
        {!admin && <p className="help-foot">{t("Stuck on something else? Ask someone at {company}.", { company: session.company.name })}</p>}
      </div>
    </>
  );
}

/** A row of Help: a menu's look (a 15px icon, 13px words), and an arrow out for what opens in a new tab. */
function HelpRow({ icon, title, body, href, to, onClick }: { icon: IconName; title: string; body?: string; href?: string; to?: string; onClick: () => void }) {
  const inside = (
    <>
      <Icon name={icon} size={16} />
      <span className="help-row-text">
        {title}
        {body && <span className="help-row-desc">{body}</span>}
      </span>
      {href && <span className="help-row-out"><Icon name="arrowUpRight" size={14} /></span>}
    </>
  );
  return to ? (
    <Link className="help-row" to={to} onClick={onClick}>{inside}</Link>
  ) : (
    <a className="help-row" href={href} target="_blank" rel="noopener noreferrer" onClick={onClick}>{inside}</a>
  );
}
