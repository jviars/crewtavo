/**
 * A map in an answer (core answerMap.ts): the visits and properties it names, as numbered pins on the
 * schedule's street map, with the list under it. Where each is comes from the records, read as the
 * person looking; one that's gone, or that they may not see, is left off the map and said so.
 */
import { parseAnswerMap, type AnswerMapSpec, type AnswerPlace } from "@crewtavo/core/answerMap";
import { useQuery } from "@tanstack/react-query";
import { lazy, Suspense, useMemo } from "react";
import { Link, useNavigate } from "react-router-dom";
import { MapsLink, RouteMapsLink } from "@/components/ui/MapsLink";
import { Skeleton } from "@/components/ui/Skeleton";
import { api } from "@/lib/api";
import { t } from "@/lib/i18n";
import { placeText, shopPlace } from "@/lib/maps";
import { useSession } from "@/lib/session";
import styles from "./assistant.module.css";
import { CodeFrame } from "./CodeFrame";

const ScheduleMap = lazy(() => import("@/features/schedule/ScheduleMap").then((m) => ({ default: m.ScheduleMap })));

export default function AnswerMap({ code }: { code: string }) {
  const spec = useMemo(() => parseAnswerMap(code), [code]);
  return spec ? <MapBlock spec={spec} /> : <CodeFrame language="map" code={code} />;
}

function MapBlock({ spec }: { spec: AnswerMapSpec }) {
  const session = useSession();
  const navigate = useNavigate();
  const ids = (kind: "visit" | "property") => [...new Set(spec.stops.filter((s) => s.kind === kind).map((s) => s.id))].join(",");
  const query = `visits=${ids("visit")}&properties=${ids("property")}`;
  const { data, isPending, isError } = useQuery({
    queryKey: ["assistant", "places", session.company?.id, query],
    queryFn: () => api.get<{ places: AnswerPlace[] }>(`/assistant/places?${query}`),
    staleTime: 60_000,
  });
  const places = new Map((data?.places ?? []).map((place) => [place.id, place]));
  const stops = spec.stops.map((stop, i) => ({ ...stop, number: String(i + 1), place: places.get(stop.id) ?? null }));
  // Two stops at one property stand on the same spot, so they share a pin: "2, 5".
  const spots = new Map<string, { id: string; lat: number; lng: number; label: string; title: string; href: string }>();
  for (const { place, number, label } of stops) {
    if (place?.lat == null || place.lng == null) continue;
    const at = `${place.lat},${place.lng}`;
    const there = spots.get(at);
    if (there) {
      there.label += `, ${number}`;
      there.title += ` · ${label}`;
    } else spots.set(at, { id: at, lat: place.lat, lng: place.lng, label: number, title: label, href: place.href });
  }
  const pins = [...spots.values()];
  const route = stops.flatMap(({ place }) => (place && (placeText(place) || place.lat != null) ? [place] : []));
  const title = spec.title ?? t("Map");
  return (
    <section className={styles.chartBlock} aria-label={title}>
      <header className={styles.visualHead}>
        <span>{title}</span>
        {spec.route && route.length > 1 && session.company && (
          <span className={styles.visualActions}>
            <RouteMapsLink className={styles.visualAction} route={{ start: shopPlace(session.company), stops: route, end: null }}>{t("Route in maps")}</RouteMapsLink>
          </span>
        )}
      </header>
      <div className={styles.mapDraw}>
        {isPending ? (
          <Skeleton height={300} radius={0} />
        ) : isError ? (
          <p className={styles.mapNothing}>{t("The map couldn't be loaded. Check your connection and open the chat again.")}</p>
        ) : pins.length ? (
          <Suspense fallback={<Skeleton height={300} radius={0} />}>
            <ScheduleMap inline pins={pins} label={title} onOpen={(at) => { const spot = spots.get(at); if (spot) navigate(spot.href); }} />
          </Suspense>
        ) : (
          <p className={styles.mapNothing}>{t("None of these has a map location yet.")}</p>
        )}
      </div>
      <ul className={styles.mapStops}>
        {stops.map(({ number, label, place }) => (
          <li key={number}>
            <span className="sched-pin" data-off={place?.lat == null || undefined}>{number}</span>
            <span className={styles.mapStop}>
              {place ? <Link to={place.href}>{label}</Link> : <span>{label}</span>}
              {place && placeText(place) ? <MapsLink place={place}>{placeText(place)}</MapsLink> : data && !place ? <small>{t("No longer there, or not yours to see")}</small> : null}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
