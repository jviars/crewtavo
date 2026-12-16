/**
 * A snow customer at a glance, in a popup over the Snow page, the way the Schedule opens a visit
 * (VisitDetails.tsx): where it is (the address opens the person's maps app), who to call, how it's
 * served and by whom, the notes its crew reads on a visit, its photos, and its files, which are
 * added here. Edit opens how it's served (SnowSiteDialog), for the roles snow_sites lets write. A
 * sheet on phones.
 */
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Icon } from "@/components/ui/Icon";
import { MetaLine } from "@/components/ui/InboxList";
import { MapsLink } from "@/components/ui/MapsLink";
import { Note } from "@/components/ui/Note";
import { Skeleton } from "@/components/ui/Skeleton";
import { ErrorState } from "@/components/ui/States";
import { StatusPill } from "@/components/ui/StatusPill";
import { supabase, unwrapOne } from "@/lib/api";
import { companyCountry } from "@/lib/format";
import { placeText } from "@/lib/maps";
import { hasRole, useSession } from "@/lib/session";
import { PhotosCard } from "../files/PhotosCard";
import { PlansCard } from "../plans/PlansCard";
import { customer, located, nameOf, rulesOf, snowClockText, type Member, type Site } from "./snowData";
import { triggersText } from "./storm";
import { t } from "@/lib/i18n";

export function SnowSiteDetails({ site, team, onEdit, onWeather, onClose }: { site: Site; team: Member[]; onEdit: () => void; onWeather: () => void; onClose: () => void }) {
  const session = useSession();
  const more = useQuery({
    queryKey: ["snow", session.company.id, "details", site.job_id],
    queryFn: async () =>
      unwrapOne(await supabase().from("jobs").select("client:clients(id, phone), property:properties(id, line1, line2, city, region, postal_code, lat, lng, notes)").eq("id", site.job_id).maybeSingle(), t("This job")),
  });
  const { client, property } = more.data ?? {};
  const address = property ? placeText(property) : "";
  const members = new Map(team.map((m) => [m.user_id, m]));
  const people = site.people.map((p) => nameOf(members.get(p.user_id)));
  const service = [site.clear_by && t("Clear by {time}", { time: snowClockText(site.clear_by, companyCountry()) }), site.priority === 1 && t("First priority"), site.priority === 3 && t("After the others")].filter(Boolean).join(" · ");
  return (
    <Dialog open onClose={onClose} title={customer(site)} description={<>{t("Job #{number}", { number: site.job.number })} · {site.job.title}</>} size="lg" focusField={false} className="visit-sheet">
      <div className="dialog-body">
        {/* What sets it apart, quietly; what keeps its forecast from being checked in red. */}
        <MetaLine
          className="visit-status"
          parts={[
            site.job.paused_at ? <StatusPill key="paused" label={t("Paused")} tone="muted" /> : !located(site) && <StatusPill key="where" label={t("No map location")} tone="danger" />,
            site.tell_client && <span key="told"><Icon name="mail" size={13} />{t("Customer is told")}</span>,
            site.job.paused_at && t("Not checked while the job is paused"),
          ]}
        />
        <div className="visit-facts">
          <Icon name="pin" size={16} />
          <div>
            {more.isPending ? (
              <Skeleton width="70%" />
            ) : more.error ? (
              <ErrorState compact error={more.error} onRetry={() => more.refetch()} />
            ) : address ? (
              <MapsLink className="address-link" place={property!}>{address}</MapsLink>
            ) : (
              <span className="muted">{t("No address on the job")}</span>
            )}
            {property?.notes && <span className="visit-sub pre-wrap">{property.notes}</span>}
          </div>

          {client && (
            <>
              <Icon name="user" size={16} />
              <div>
                <Link to={`/clients/${client.id}`}>{site.job.client?.display_name ?? t("Client")}</Link>
                {client.phone && <> · <a href={`tel:${client.phone}`}>{client.phone}</a></>}
              </div>
            </>
          )}

          <Icon name="snow" size={16} />
          <div>
            {triggersText(rulesOf(site), true)}
            {service && <span className="visit-sub">{service}</span>}
          </div>

          <Icon name="users" size={16} />
          <div>
            {site.job.crew || people.length ? (
              <>
                {site.job.crew ? <span className="visit-crew">{site.job.crew.name}</span> : people.join(", ")}
                {site.job.crew && people.length > 0 && <span className="visit-sub">{people.join(", ")}</span>}
              </>
            ) : (
              <span className="text-danger">{t("No one assigned")}</span>
            )}
          </div>

          <Icon name="note" size={16} />
          <div>{site.job.instructions ? <Note text={site.job.instructions} /> : <span className="muted">{t("No instructions for the crew yet.")}</span>}</div>
        </div>

        {/* Ways to reach it as quiet buttons (tiles on a phone), Edit the one green button. */}
        <div className="visit-actions">
          {address && <MapsLink className="btn" place={property!}><Icon name="navigation" size={16} />{t("Directions")}</MapsLink>}
          {client?.phone && <a className="btn" href={`tel:${client.phone}`}><Icon name="phone" size={16} />{t("Call")}</a>}
          {located(site) && <Button icon="cloudSnow" onClick={onWeather}>{t("Weather")}</Button>}
          <Link className="btn" to={`/jobs/${site.job_id}`}><Icon name="job" size={16} />{t("Open job")}</Link>
          {hasRole(session, "admin", "office") && <Button variant="primary" icon="edit" onClick={onEdit}>{t("Edit")}</Button>}
        </div>

        <PhotosCard jobId={site.job_id} />
        {/* Once the property is known, so its files from earlier work load with the job's. */}
        {more.data && <PlansCard scope={{ kind: "job", id: site.job_id, propertyId: property?.id ?? null }} />}
      </div>
    </Dialog>
  );
}
