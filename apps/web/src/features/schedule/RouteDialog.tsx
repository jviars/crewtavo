/**
 * Organize route: a crew's day in the shortest order, starting (and ending) at the shop, with each
 * stop's time once mowing and driving are counted. Fixed times stay put. The person scheduling can
 * move stops up and down to set the order by hand, then save it to the calendar, with Undo. The
 * API plans it (apps/api/src/services/routes.ts); nothing changes until Save.
 */
import { translateError } from "@crewtavo/core/i18n/patterns";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { Skeleton } from "@/components/ui/Skeleton";
import { ErrorState } from "@/components/ui/States";
import { statusText } from "@/components/ui/StatusPill";
import { api } from "@/lib/api";
import { englishDateLocale, formatTime } from "@/lib/format";
import { useSession } from "@/lib/session";
import { toast } from "@/lib/toast";
import { T, t } from "@/lib/i18n";
import { visitTitleText } from "@/lib/visitText";

interface RouteStopRow {
  id: string;
  title: string;
  status: string;
  client: string | null;
  address: string | null;
  lat: number | null;
  lng: number | null;
  order: number | null;
  starts_at: string | null;
  ends_at: string | null;
  was_order: number | null;
  was_starts_at: string | null;
  minutes?: number;
  drive_min?: number;
  drive_miles?: number;
  fixed?: boolean;
  late?: boolean;
  located?: boolean;
}
interface RoutePreview {
  times: boolean;
  shop: { lat: number; lng: number } | null;
  return_to_shop: boolean;
  by_hand: boolean;
  organized_at: string | null;
  miles_before: number;
  miles_after: number;
  finish: string | null;
  late_finish: boolean;
  changes: number;
  warnings: string[];
  started: RouteStopRow[];
  stops: RouteStopRow[];
}
type Previous = Array<{ id: string; route_order: number | null; starts_at: string | null; ends_at: string | null }>;

const day = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString(englishDateLocale(), { weekday: "long", month: "short", day: "numeric", timeZone: "UTC" });

export function RouteDialog({ date, crewId, crewName, onClose }: { date: string; crewId: string; crewName: string; onClose: () => void }) {
  const session = useSession();
  const tz = session.company.timezone;
  const queryClient = useQueryClient();
  // null: the shortest order. A list: the order someone set by hand.
  const [order, setOrder] = useState<string[] | null>(null);
  const crew = crewId || null;
  const preview = useQuery({
    queryKey: ["route-preview", session.company.id, date, crewId, order?.join(",") ?? "shortest"],
    placeholderData: keepPreviousData,
    queryFn: () => api.post<RoutePreview>("/schedule/route/preview", { date, crew_id: crew, ...(order && { order }) }),
  });
  const p = preview.data;

  const undo = useMutation({
    meta: { success: t("Route put back"), tone: "job" },
    mutationFn: (previous: Previous) => api.post("/schedule/route/undo", { date, crew_id: crew, visits: previous }),
    onSettled: () => refresh(),
  });
  const refresh = () => {
    for (const key of ["schedule", "field", "dashboard", "visit-details"]) queryClient.invalidateQueries({ queryKey: [key] });
  };
  const save = useMutation({
    meta: { inline: true },
    mutationFn: async () => {
      // Saved while a new order is still being planned: wait for that plan, so the order saved is the one shown next.
      const plan = preview.isFetching ? (await preview.refetch({ cancelRefetch: false })).data : p;
      if (!plan) throw new Error(t("The route didn't load. Try again."));
      return api.post<{ saved: number; previous: Previous }>("/schedule/route", { date, crew_id: crew, order: plan.stops.map((s) => s.id), by_hand: order !== null });
    },
    onSuccess: (r) => {
      refresh();
      toast.success(r.saved ? t.plural(r.saved, { one: "Route saved: {count} visit changed", other: "Route saved: {count} visits changed" }) : t("Route saved: no visits changed"), { tone: "job", ...(r.saved > 0 && { action: { label: t("Undo"), onClick: () => undo.mutate(r.previous) } }) });
      onClose();
    },
  });
  // Nothing to save on a day with no open stops, or when the plan couldn't load.
  const canSave = p ? p.stops.length > 0 : !preview.error;

  const move = (index: number, by: -1 | 1) => {
    if (!p) return;
    const ids = p.stops.map((s) => s.id);
    const [id] = ids.splice(index, 1);
    ids.splice(index + by, 0, id!);
    setOrder(ids);
  };

  const timeOf = (s: RouteStopRow) => (s.starts_at ? formatTime(s.starts_at, tz) : p?.times ? t("After midnight") : t("Anytime"));
  const saved = p && !p.changes && p.organized_at;

  return (
    <Dialog open onClose={onClose} title={t("Route · {crew}", { crew: crewName })} description={day(date)} size="lg">
      <div className="dialog-body">
        {preview.error && !p && <ErrorState error={preview.error} onRetry={() => preview.refetch()} />}
        {preview.isPending && <><Skeleton height={170} radius={12} /><Skeleton width="70%" /><Skeleton width="50%" /></>}
        {p && (
          <>
            <div className="route-summary" aria-live="polite">
              {p.stops.length ? (
                <>
                  <span>
                    <Icon name="navigation" size={15} />
                    <span>{p.miles_before > p.miles_after + 0.05 ? <T text="About <strong>{miles} miles</strong> of driving (now {before})" strong={(s) => <strong>{s}</strong>} miles={p.miles_after} before={p.miles_before} /> : <T text="About <strong>{miles} miles</strong> of driving" strong={(s) => <strong>{s}</strong>} miles={p.miles_after} />}</span>
                  </span>
                  {p.times && p.finish && <span className={p.late_finish ? "route-late" : undefined}><Icon name="clock" size={15} /><span><T text="Done around <strong>{time}</strong>" strong={(s) => <strong>{s}</strong>} time={p.finish} /></span></span>}
                  <span className="pill" data-tone={saved ? "good" : undefined}>{saved ? t("This is the saved route.") : order ? t("Your order") : t("Shortest order")}</span>
                </>
              ) : (
                <span>{t("No open stops on this day.")}</span>
              )}
              {preview.isFetching && <span className="spinner" aria-label={t("Updating")} />}
            </div>

            {p.stops.some((s) => s.located) && <RouteSketch shop={p.shop} back={p.return_to_shop} stops={p.stops} />}

            {p.warnings.length > 0 && (
              <div className="callout callout-warning">
                <Icon name="alert" size={16} />
                <div className="grow">{p.warnings.map((w) => <div key={w}>{translateError(t.locale, w)}</div>)}</div>
              </div>
            )}
            {!p.times && <p className="route-note">{t("Stops are numbered and left as anytime that day, as Settings → Schedule says. Fixed times stay.")}</p>}

            <ol className="route-list" aria-label={t("Stops in order")}>
              {p.started.map((s) => (
                <li key={s.id} className="route-stop" data-started>
                  <span className="route-num"><Icon name="check" size={12} bold /></span>
                  <span style={{ minWidth: 0 }}>
                    <strong>{visitTitleText(s.title)}</strong>
                    <span className="route-sub">{statusText("visit", s.status)}{s.address ? ` · ${s.address}` : ""}</span>
                  </span>
                  <span />
                </li>
              ))}
              {p.stops.map((s, i) => (
                <li key={s.id} className="route-stop" data-fixed={s.fixed || undefined} data-late={s.late || undefined}>
                  {(s.drive_min ?? 0) > 0 && (
                    <span className="route-drive"><Icon name="truck" size={13} />{t("{min} min drive · {miles} mi", { min: s.drive_min, miles: s.drive_miles })}</span>
                  )}
                  <span className="route-num">{s.order}</span>
                  <span style={{ minWidth: 0 }}>
                    <strong>{timeOf(s)}</strong> · {visitTitleText(s.title)}
                    <span className="route-sub">
                      {[s.client, s.address].filter(Boolean).join(" · ") || t("No address")}
                      {s.fixed && t(" · fixed time")}
                      {s.located === false && t(" · no map location")}
                      {s.was_starts_at && s.starts_at !== s.was_starts_at && !s.fixed && t(" · was {time}", { time: formatTime(s.was_starts_at, tz) })}
                    </span>
                  </span>
                  <span className="route-moves">
                    <Button size="sm" variant="ghost" icon="chevronUp" aria-label={t("Move {title} earlier", { title: visitTitleText(s.title) })} disabled={i === 0} onClick={() => move(i, -1)} />
                    <Button size="sm" variant="ghost" icon="chevronDown" aria-label={t("Move {title} later", { title: visitTitleText(s.title) })} disabled={i === p.stops.length - 1} onClick={() => move(i, 1)} />
                  </span>
                </li>
              ))}
            </ol>
            <p className="route-note">
              {p.return_to_shop ? t("Times count each visit's length and the drive between stops (starting and ending at the shop). Use the arrows to set the order by hand.") : t("Times count each visit's length and the drive between stops (starting at the shop). Use the arrows to set the order by hand.")}
            </p>
          </>
        )}
        <FormError error={save.error} />
        <div className="form-actions">
          {order && <Button variant="ghost" icon="refresh" onClick={() => setOrder(null)}>{t("Use shortest route")}</Button>}
          <span className="spacer" />
          <Button onClick={onClose}>{canSave ? t("Cancel") : t("Close")}</Button>
          {canSave && <Button variant="primary" icon="navigation" loading={save.isPending} onClick={() => save.mutate()}>{t("Save route")}</Button>}
        </div>
      </div>
    </Dialog>
  );
}

/** A small drawing of the route: the shop (square), numbered stops and the way between them. */
function RouteSketch({ shop, back, stops }: { shop: { lat: number; lng: number } | null; back: boolean; stops: RouteStopRow[] }) {
  const located = stops.filter((s) => s.lat != null && s.lng != null) as Array<RouteStopRow & { lat: number; lng: number }>;
  const points = [...(shop ? [shop] : []), ...located];
  const W = 600;
  const H = 170;
  const pad = 18;
  const lat0 = (points.reduce((sum, q) => sum + q.lat, 0) / points.length) * (Math.PI / 180);
  const xs = points.map((q) => q.lng * Math.cos(lat0));
  const ys = points.map((q) => -q.lat);
  const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const scale = Math.min((W - 2 * pad) / (maxX - minX || 1e-9), (H - 2 * pad) / (maxY - minY || 1e-9));
  const offX = (W - (maxX - minX) * scale) / 2;
  const offY = (H - (maxY - minY) * scale) / 2;
  const at = (q: { lat: number; lng: number }) => [offX + (q.lng * Math.cos(lat0) - minX) * scale, offY + (-q.lat - minY) * scale] as const;
  const line = (list: Array<{ lat: number; lng: number }>) => list.map((q, i) => `${i ? "L" : "M"}${at(q).join(" ")}`).join(" ");
  return (
    <svg className="route-sketch" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid meet" role="img" aria-label={t.plural(located.length, { one: "Map sketch of {count} stop", other: "Map sketch of {count} stops" })}>
      <path d={line([...(shop ? [shop] : []), ...located])} />
      {shop && back && located.length > 0 && <path data-back d={line([located.at(-1)!, shop])} />}
      {shop && (() => {
        const [x, y] = at(shop);
        return <rect x={x - 6} y={y - 6} width={12} height={12} rx={2}><title>{t("Shop")}</title></rect>;
      })()}
      {located.map((s) => {
        const [x, y] = at(s);
        return (
          <g key={s.id}>
            <circle cx={x} cy={y} r={9}><title>{visitTitleText(s.title)}</title></circle>
            <text x={x} y={y}>{s.order}</text>
          </g>
        );
      })}
    </svg>
  );
}
