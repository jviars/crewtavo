/**
 * My truck (Inventory): the parts on the truck of my crew, low ones and those below zero first, and
 * one tap to get parts from another truck or the shop, give some to another, or count it, and Scan to
 * find a part by its code. Parts used on a visit come off it as they're logged there. TruckStockCard
 * is its line on My day.
 */
import { useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { Menu } from "@/components/ui/Menu";
import { useDocumentTitle } from "@/components/ui/PageHeader";
import { RelatedList, RelatedRow, Section } from "@/components/ui/Section";
import { SectionSkeleton } from "@/components/ui/Skeleton";
import { EmptyState, ErrorState, NoAccess } from "@/components/ui/States";
import { StatusPill } from "@/components/ui/StatusPill";
import { timeAgo } from "@/lib/format";
import { t } from "@/lib/i18n";
import { isSub, useSession } from "@/lib/session";
import { inventoryOn, qty, stockLines, useLastCounts, useLocations, useMyLocation, useOnHand, useParts, useTargets } from "../inventory/inventoryData";
import styles from "../inventory/Inventory.module.css";
import { FindByScan } from "../inventory/Scanner";
import { ChangeDialog, CountDialog, MoveDialog } from "../inventory/StockDialogs";
import { FieldHeader } from "./fieldUi";

type Open = null | "count" | "get" | "give" | "add" | "remove" | "scan";

export function MyTruckPage() {
  const session = useSession();
  const on = inventoryOn(session) && !isSub(session);
  const mine = useMyLocation(session.company.id, on);
  const locations = useLocations(session.company.id, on);
  const onHand = useOnHand(session.company.id, mine.data ?? undefined, Boolean(mine.data));
  const targets = useTargets(session.company.id, mine.data ?? undefined, Boolean(mine.data));
  const parts = useParts(session.company.id);
  const counts = useLastCounts(session.company.id);
  const [open, setOpen] = useState<Open>(null);
  useDocumentTitle(t("My truck"));

  if (!on) return <NoAccess title={t("My truck")} />;
  // No signal, and not loaded since the app was opened: what's on the truck isn't kept on the phone
  // (lib/offline.ts), so it can't come until there's signal. Said, rather than loading forever.
  if ([mine, locations, onHand, targets, parts].some((q) => q.isPending && q.isPaused)) {
    return (
      <>
        <FieldHeader title={t("My truck")} />
        <EmptyState icon="wifiOff" title={t("No signal")}>{t("What's on your truck shows here once this phone has signal again.")}</EmptyState>
      </>
    );
  }
  if (mine.isPending || locations.isPending) return <SectionSkeleton />;
  if (mine.error) return <ErrorState error={mine.error} onRetry={() => mine.refetch()} />;
  const truck = locations.data?.find((l) => l.id === mine.data);
  // Parts come from the shop: when there's one, Get parts starts there.
  const shops = locations.data?.filter((l) => l.active && !l.equipment_id) ?? [];
  const shop = shops.length === 1 ? shops[0] : undefined;
  if (!truck) {
    return (
      <>
        <FieldHeader title={t("My truck")} />
        <EmptyState icon="truck" title={t("No truck for your crew yet")} action={<Link className="btn" to="/inventory">{t("See every truck")}</Link>}>
          {t("Once the office puts a truck on your crew in Equipment and adds it in Inventory, its parts show here.")}
        </EmptyState>
      </>
    );
  }

  const lines = onHand.data && targets.data && parts.data ? stockLines(truck.id, onHand.data, targets.data, parts.data) : null;
  const attention = lines?.filter((l) => l.quantity < 0 || l.low) ?? [];
  const rest = lines?.filter((l) => !(l.quantity < 0 || l.low)) ?? [];
  const counted = counts.data?.get(truck.id)?.counted_at;
  const row = (l: NonNullable<typeof lines>[number]) => (
    <RelatedRow
      key={l.service_id}
      title={l.name}
      sub={l.quantity < 0 ? t("More used than it had. Count it.") : l.low && l.target ? t("Keep at least {count}", { count: qty(l.target.min_quantity) }) : undefined}
      end={<span className={styles.count} data-tone={l.quantity < 0 ? "danger" : l.low ? "warning" : undefined}>{qty(l.quantity)}<small>{l.unit}</small></span>}
    />
  );

  return (
    <>
      <FieldHeader kicker={truck.equipment?.crew?.name} title={<h1 className={`page-title ${styles.headTitle}`}>{truck.name}</h1>}>
        <div className="page-actions">
        <Button variant="primary" icon="arrowLeft" onClick={() => setOpen("get")}>{t("Get parts")}</Button>
        <Button icon="clipboard" onClick={() => setOpen("count")}>{t("Count")}</Button>
        <Button icon="barcode" aria-label={t("Scan a part")} title={t("Scan a part")} onClick={() => setOpen("scan")} />
        <Menu
          triggerClassName="btn btn-icon"
          label={t("More")}
          title={truck.name}
          items={[
            { label: t("Give parts to another truck"), icon: "arrowRight", onSelect: () => setOpen("give") },
            { label: t("Add parts"), description: t("Bought at the counter, or brought back"), icon: "plus", onSelect: () => setOpen("add") },
            { label: t("Take parts off"), description: t("Returned, damaged or lost"), icon: "minus", onSelect: () => setOpen("remove") },
          ]}
        />
        </div>
        <p className="page-lede">{counted ? t("Counted {when}", { when: timeAgo(counted) }) : t("Not counted yet")}</p>
      </FieldHeader>

      {!lines ? <SectionSkeleton /> : lines.length === 0 ? (
        <EmptyState icon="package" title={t("Nothing on it yet")}>{t("Count what's on it, or get parts from the shop.")}</EmptyState>
      ) : (
        <>
          {attention.length > 0 && (
            <Section title={t("Running low")} count={attention.length}>
              <RelatedList>{attention.map(row)}</RelatedList>
            </Section>
          )}
          {rest.length > 0 && (
            <Section title={t("On the truck")} count={rest.length}>
              <RelatedList>{rest.map(row)}</RelatedList>
            </Section>
          )}
        </>
      )}
      <p className={styles.foot}>
        <Icon name="info" size={14} />
        <span>{t("Parts you log on a visit come off this truck. If you took one from another truck, say so there and it comes off that one.")}</span>
      </p>

      {open === "count" && <CountDialog location={truck} onClose={() => setOpen(null)} />}
      {open === "scan" && <FindByScan onClose={() => setOpen(null)} />}
      {open === "get" && <MoveDialog from={shop?.id} to={truck.id} onClose={() => setOpen(null)} />}
      {open === "give" && <MoveDialog from={truck.id} onClose={() => setOpen(null)} />}
      {(open === "add" || open === "remove") && <ChangeDialog location={truck} kind={open === "add" ? "received" : "removed"} onClose={() => setOpen(null)} />}
    </>
  );
}

/** On My day: my truck, how many parts are low, and the way to it. Nothing when I have no truck. */
export function TruckStockCard() {
  const session = useSession();
  const mine = useMyLocation(session.company.id);
  const locations = useLocations(session.company.id);
  const onHand = useOnHand(session.company.id, mine.data ?? undefined, Boolean(mine.data));
  const targets = useTargets(session.company.id, mine.data ?? undefined, Boolean(mine.data));
  const parts = useParts(session.company.id);
  const truck = locations.data?.find((l) => l.id === mine.data);
  if (!truck) return null;
  const lines = onHand.data && targets.data && parts.data ? stockLines(truck.id, onHand.data, targets.data, parts.data) : [];
  const low = lines.filter((l) => l.low && l.quantity >= 0).length;
  const negative = lines.filter((l) => l.quantity < 0).length;
  return (
    <Section title={t("Your truck")}>
      <RelatedList>
        <RelatedRow
          to="/field/truck"
          title={truck.name}
          sub={t.plural(lines.filter((l) => l.quantity > 0).length, { one: "{count} part on it", other: "{count} parts on it" })}
          end={negative ? <StatusPill label={t("{count} below zero", { count: negative })} tone="danger" /> : low ? <StatusPill label={t("{count} low", { count: low })} tone="warning" /> : undefined}
        />
      </RelatedList>
    </Section>
  );
}
