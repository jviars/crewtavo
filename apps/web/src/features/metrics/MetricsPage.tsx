/**
 * Metrics (Metrics-*.dc.html): how the business is running beyond the money over one date range,
 * each tab leading with its main figure and its change on the same length of time before: Sales
 * (quotes won and where the work came from, Sales.tsx), Work (visits done a day at a time and
 * requests, Work.tsx), Team (paid hours by kind of work, Team.tsx), Scorecards (each person's
 * visits, arrivals, callbacks and reviews, Scorecards.tsx), Clients (new and lapsed, Clients.tsx),
 * and the views saved from it, to open again or email on a schedule (SavedReports.tsx). Money lives
 * on Finance. Owners and office staff with "Finance and metrics". Every tab's reads page through
 * all the rows (everyRow), however many there are.
 */
import { NoAccess } from "@/components/ui/States";
import { can, hasRole, useSession } from "@/lib/session";
import { PANEL_ID, RangeHeader, tabId, useRangeParams } from "../finance/shared";
import { Clients } from "./Clients";
import { Sales } from "./Sales";
import { SavedReports, SaveViewButton } from "./SavedReports";
import { Scorecards } from "./Scorecards";
import { Team } from "./Team";
import { Work } from "./Work";
import s from "./Metrics.module.css";
import { msg, t } from "@/lib/i18n";

const TABS = [
  { key: "sales", label: msg("Sales") },
  { key: "work", label: msg("Work") },
  { key: "team", label: msg("Team") },
  { key: "scorecards", label: msg("Scorecards") },
  { key: "clients", label: msg("Clients") },
  { key: "saved", label: msg("Saved") },
] as const;
type TabKey = (typeof TABS)[number]["key"];

export function MetricsPage() {
  const session = useSession();
  const state = useRangeParams();
  const tab = (TABS.find((t) => t.key === state.params.get("tab"))?.key ?? "sales") as TabKey;
  if (!hasRole(session, "admin", "office") || !can(session, "reports")) return <NoAccess title={t("Metrics")} />;
  const { range } = state;
  return (
    <>
      <RangeHeader
        title={t("Metrics")}
        state={state}
        tabs={TABS}
        tab={tab}
        compared={tab !== "scorecards"}
        extra={tab !== "saved" && <SaveViewButton view={tab} state={state} />}
        undated={tab === "saved" ? t("Views kept with their dates and filters, to open again or email every week or month.") : undefined}
      />
      <div key={tab} id={PANEL_ID} role="tabpanel" aria-labelledby={tabId(tab)} className={s.page}>
        {tab === "sales" && <Sales range={range} />}
        {tab === "work" && <Work range={range} />}
        {tab === "team" && <Team range={range} />}
        {tab === "scorecards" && <Scorecards range={range} state={state} />}
        {tab === "clients" && <Clients range={range} />}
        {tab === "saved" && <SavedReports />}
      </div>
    </>
  );
}
