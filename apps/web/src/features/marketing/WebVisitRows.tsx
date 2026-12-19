import { CHANNEL_LABELS } from "@crewtavo/core/analytics";
import { Fact } from "@/components/ui/Section";
import type { WebVisit } from "./website";
import { getLocale, t } from "@/lib/i18n";

/** Where the visit came from, in words: "Google (search), campaign spring". */
const cameFrom = (visit: WebVisit) => {
  const label = visit.channel !== "direct" && CHANNEL_LABELS[visit.channel] ? t(CHANNEL_LABELS[visit.channel]) : null;
  const lowered = label ? (getLocale() === "en" ? label.toLowerCase() : label.charAt(0).toLowerCase() + label.slice(1)) : null;
  const source = lowered ? t("{source} ({channel})", { source: visit.source, channel: lowered }) : visit.source;
  return visit.campaign ? t("{source}, campaign {campaign}", { source, campaign: visit.campaign }) : source;
};
/** The page it started on, and the one they did it from when that's another. */
const firstPage = (visit: WebVisit, did: string) => {
  if (visit.page === visit.landing_page) return visit.landing_page;
  const action = did === "applied" ? t("then applied from {page}", { page: visit.page }) : t("then booked from {page}", { page: visit.page });
  return t("{landing}, {action}", { landing: visit.landing_page, action });
};

/** The website visit that brought in a booking-form request or an application (Website Analytics), as rows of a .kv list. */
export function WebVisitRows({ visit, did = "booked" }: { visit: WebVisit; /** What they did on the last page: booked, applied. */ did?: string }) {
  return (
    <>
      <dt>{t("Came from")}</dt>
      <dd>{cameFrom(visit)}</dd>
      <dt>{t("First page")}</dt>
      <dd style={{ overflowWrap: "anywhere" }}>{firstPage(visit, did)}</dd>
    </>
  );
}

/** The same two rows as Fact rows, for a page that shows its facts with Section's Facts (hairline rows). */
export function WebVisitFacts({ visit, did = "booked" }: { visit: WebVisit; did?: string }) {
  return (
    <>
      <Fact label={t("Came from")}>{cameFrom(visit)}</Fact>
      <Fact label={t("First page")} wide>{firstPage(visit, did)}</Fact>
    </>
  );
}
