/**
 * Settings → Memberships: the plans the business sells, docs/memberships.md. A plan has a price a
 * month or a term, a term (a year, most often), whether it renews, the work it includes (price-list
 * items and how many of each a term) and what members pay for other work: a percent off, or a
 * member's price for an item. A change shapes who joins next; members already on a plan keep the
 * price they joined at. A plan no longer sold is archived; its members keep it.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Field, FormChecks, FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { Menu } from "@/components/ui/Menu";
import { RelatedRow, Section } from "@/components/ui/Section";
import { Select } from "@/components/ui/Select";
import { Loading, SectionSkeleton } from "@/components/ui/Skeleton";
import { EmptyState, ErrorState } from "@/components/ui/States";
import { supabase, unwrap } from "@/lib/api";
import { formatMoneyCents } from "@/lib/format";
import { can, hasRole, useSession } from "@/lib/session";
import { SettingsActions, Suffix } from "../settings/SettingsKit";
import { includedCount, planPriceWords, plansKey, plansQuery, planTermWords, type Plan } from "./plans";
import styles from "./memberships.module.css";
import { t } from "@/lib/i18n";

interface Service { id: string; name: string; unit_price: number; active: boolean }

const servicesKey = (companyId: string) => ["membership-plans", companyId, "services"];
const useServices = (companyId: string) =>
  useQuery({
    queryKey: servicesKey(companyId),
    queryFn: async () => (unwrap(await supabase().from("services").select("id, name, unit_price, active").eq("company_id", companyId).order("sort").order("name")) as Service[]).map((s) => ({ ...s, unit_price: Number(s.unit_price) })),
  });

export function PlanSettings() {
  const session = useSession();
  const canEdit = hasRole(session, "admin", "office") && can(session, "settings");
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<Plan | "new" | null>(null);
  const plans = useQuery(plansQuery(session.company.id));
  const services = useServices(session.company.id);
  const members = useQuery({
    queryKey: [...plansKey(session.company.id), "members"],
    queryFn: async () => {
      const rows = unwrap(await supabase().from("client_memberships").select("plan_id").eq("company_id", session.company.id).eq("status", "active"));
      return rows.reduce<Record<string, number>>((m, r) => ({ ...m, [r.plan_id]: (m[r.plan_id] ?? 0) + 1 }), {});
    },
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: plansKey(session.company.id) });
  const archive = useMutation({
    meta: { success: (_: unknown, v: { archived: boolean }) => (v.archived ? t("Plan archived") : t("Plan restored")) },
    mutationFn: async ({ id, archived }: { id: string; archived: boolean }) =>
      unwrap(await supabase().from("membership_plans").update({ archived_at: archived ? new Date().toISOString() : null }).eq("id", id)),
    onSettled: refresh,
  });

  if (plans.isPending || services.isPending) return <Loading label={t("Loading your plans")}><SectionSkeleton rows={3} /></Loading>;
  if (plans.error || services.error) return <ErrorState error={plans.error ?? services.error} onRetry={() => { void plans.refetch(); void services.refetch(); }} />;
  const nameOf = (id: string) => services.data.find((s) => s.id === id)?.name ?? t("An item");
  const active = plans.data.filter((p) => !p.archived_at);
  const archived = plans.data.filter((p) => p.archived_at);
  const perks = (p: Plan) => {
    const included = p.items.filter((i) => i.included > 0);
    const count = includedCount(included);
    return [
      count > 0 && (included.length === 1 ? t("{service} × {count}", { service: nameOf(included[0]!.service_id), count: included[0]!.included }) : t.plural(count, { one: "{count} visit included", other: "{count} visits included" })),
      p.discount_percent && t("{percent}% off other work", { percent: p.discount_percent }),
      ...p.items.filter((i) => i.member_price !== null).map((i) => t("{service} at {price}", { service: nameOf(i.service_id), price: formatMoneyCents(i.member_price) })),
    ];
  };
  const memberCount = (id: string) => members.data?.[id] ?? 0;

  return (
    <>
      {canEdit && <SettingsActions><Button variant="primary" icon="plus" onClick={() => setEditing("new")}>{t("Add a plan")}</Button></SettingsActions>}
      {!canEdit && (
        <div className="callout callout-info">
          <Icon name="lock" size={16} />
          <div className="grow">{t("Only people in the office who manage Settings can change these.")}</div>
        </div>
      )}
      <Section level={3} title={t("Plans", { context: "membership" })} count={active.length || undefined}>
        {active.length ? (
          <ul className="rel" role="list">
            {active.map((p) => (
              <RelatedRow
                key={p.id}
                onClick={canEdit ? () => setEditing(p) : undefined}
                title={p.name}
                detail={planPriceWords(p.price, p.billing, p.term_months)}
                sub={[planTermWords(p), ...perks(p)]}
                end={<span className={styles.members}>{t.plural(memberCount(p.id), { one: "{count} member", other: "{count} members" })}</span>}
                actions={canEdit && (
                  <Menu
                    label={t("More for {plan}", { plan: p.name })}
                    title={p.name}
                    triggerClassName="btn btn-sm btn-ghost btn-icon"
                    items={[
                      { label: t("Edit plan"), icon: "edit", onSelect: () => setEditing(p) },
                      { separator: true },
                      { label: t("Archive plan"), icon: "archive", danger: true, onSelect: () => archive.mutate({ id: p.id, archived: true }) },
                    ]}
                  />
                )}
              />
            ))}
          </ul>
        ) : (
          <EmptyState
            inline
            title={t("No plans yet")}
            action={canEdit ? <Button onClick={() => setEditing("new")}>{t("Add a plan")}</Button> : undefined}
          >
            {t("A plan is work sold by the month or the year, like a 6-step lawn program or a yearly tune-up, with a member's price on other work")}
          </EmptyState>
        )}
      </Section>
      {archived.length > 0 && (
        <Section level={3} title={t("Archived")} count={archived.length}>
          <p className="set-note">{t("Not offered to new members. Members already on one keep it until it ends.")}</p>
          <ul className="rel" role="list">
            {archived.map((p) => (
              <RelatedRow
                key={p.id}
                title={p.name}
                sub={[planPriceWords(p.price, p.billing, p.term_months), memberCount(p.id) ? t.plural(memberCount(p.id), { one: "{count} still on it", other: "{count} still on it" }) : null]}
                actions={canEdit && <Button size="sm" icon="undo" loading={archive.isPending && archive.variables?.id === p.id} onClick={() => archive.mutate({ id: p.id, archived: false })}>{t("Restore")}</Button>}
              />
            ))}
          </ul>
        </Section>
      )}
      {editing && <PlanDialog plan={editing === "new" ? null : editing} services={services.data} others={plans.data} members={editing === "new" ? 0 : memberCount(editing.id)} onClose={() => setEditing(null)} onSaved={refresh} />}
    </>
  );
}

type Row = { key: number; service_id: string; included: string; member_price: string };
const money = (text: string) => (text.trim() === "" ? null : Math.round(Number(text) * 100) / 100);

/** Add a plan or change one: its price and term, what's included, and members' prices. */
function PlanDialog({ plan, services, others, members, onClose, onSaved }: { plan: Plan | null; services: Service[]; others: Plan[]; members: number; onClose: () => void; onSaved: () => void }) {
  const { company } = useSession();
  const [f, setF] = useState({
    name: plan?.name ?? "",
    description: plan?.description ?? "",
    price: plan ? String(plan.price) : "",
    billing: plan?.billing ?? "monthly",
    term_months: String(plan?.term_months ?? 12),
    renewal: plan?.renewal ?? "auto",
    remind_days: String(plan?.remind_days ?? 30),
    discount_percent: plan?.discount_percent ? String(plan.discount_percent) : "",
    client_can_cancel: plan?.client_can_cancel ?? true,
    taxable: plan?.taxable ?? false,
  });
  const [rows, setRows] = useState<Row[]>(
    plan?.items.map((i, n) => ({ key: n, service_id: i.service_id, included: i.included ? String(i.included) : "", member_price: i.member_price === null ? "" : String(i.member_price) })) ?? [],
  );
  const [nextKey, setNextKey] = useState(rows.length);
  const setRow = (key: number, patch: Partial<Row>) => setRows(rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const addRow = () => {
    setRows([...rows, { key: nextKey, service_id: "", included: "1", member_price: "" }]);
    setNextKey(nextKey + 1);
  };
  const offered = services.filter((s) => s.active || rows.some((r) => r.service_id === s.id));

  const save = useMutation({
    meta: { inline: true, success: plan ? t("Plan saved") : t("Plan added") },
    mutationFn: async () => {
      const name = f.name.trim();
      if (others.some((o) => o.id !== plan?.id && !o.archived_at && o.name.trim().toLowerCase() === name.toLowerCase())) throw new Error(t("There's already a plan with that name."));
      const price = money(f.price);
      if (!price || price <= 0) throw new Error(t("Put in what the plan costs."));
      const pct = f.discount_percent.trim() === "" ? null : Number(f.discount_percent);
      if (pct !== null && !(pct > 0 && pct < 100)) throw new Error(t("A member's discount is between 1% and 99%, or left empty."));
      const items = rows.filter((r) => r.service_id).map((r, sort) => ({ service_id: r.service_id, included: Math.max(0, Math.round(Number(r.included || 0))), member_price: money(r.member_price), sort }));
      if (new Set(items.map((i) => i.service_id)).size !== items.length) throw new Error(t("Each item goes on the plan once."));
      const empty = items.find((i) => i.included === 0 && i.member_price === null);
      if (empty) {
        const service = services.find((s) => s.id === empty.service_id)?.name;
        throw new Error(service ? t("Say how many times {service} is included, or a member's price for it.", { service }) : t("Say how many times each item is included, or a member's price for it."));
      }
      const row = {
        name,
        description: f.description.trim() || null,
        price,
        billing: f.billing,
        term_months: Math.round(Number(f.term_months)),
        renewal: f.renewal,
        remind_days: Math.round(Number(f.remind_days || 0)),
        discount_percent: pct,
        client_can_cancel: f.client_can_cancel,
        taxable: f.taxable,
      };
      const db = supabase();
      let id = plan?.id;
      if (id) unwrap(await db.from("membership_plans").update(row).eq("id", id));
      else id = unwrap(await db.from("membership_plans").insert({ ...row, company_id: company.id, sort: others.length + 1 }).select("id").single()).id;
      unwrap(await db.from("membership_plan_services").delete().eq("plan_id", id!));
      if (items.length) unwrap(await db.from("membership_plan_services").insert(items.map((i) => ({ ...i, plan_id: id!, company_id: company.id }))));
    },
    onSuccess: () => {
      onSaved();
      onClose();
    },
  });

  return (
    <Dialog open onClose={onClose} title={plan ? t("Edit plan") : t("Add a plan")} size="lg">
      <form className={styles.form} onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
        <Field label={t("Name")}><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value.trimStart() })} required maxLength={80} placeholder={t("6-Step Lawn Program")} autoFocus={!plan} /></Field>
        <Field label={t("What the client reads")} hint={t("On their Client Hub, under the plan.")} optional>
          <textarea className="textarea" rows={2} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} maxLength={2000} placeholder={t("Fertilizer and weed control six times a year, timed to the season.")} />
        </Field>

        <div className={styles.pair}>
          <Field label={t("Price")} hint={members ? t.plural(members, { one: "The member on it now keep the price they joined at.", other: "The {count} members on it now keep the price they joined at." }) : undefined}>
            <span className={styles.priceInput}>
              <input className="input" inputMode="decimal" value={f.price} onChange={(e) => setF({ ...f, price: e.target.value.replace(/[^\d.]/g, "") })} required placeholder="45.00" />
              <Select className="select" aria-label={t("Billed")} value={f.billing} onChange={(e) => setF({ ...f, billing: e.target.value as Plan["billing"] })}>
                <option value="monthly">{t("a month")}</option>
                <option value="term">{t("each term")}</option>
              </Select>
            </span>
          </Field>
          <Field label={t("Term")} hint={f.billing === "monthly" ? t("Charged monthly with autopay, for the whole term.") : t("One invoice at the start of each term.")}>
            <Suffix unit={t("months", { context: "unit" })}><input className={`input ${styles.unit}`} type="number" min={1} max={36} value={f.term_months} onChange={(e) => setF({ ...f, term_months: e.target.value })} required /></Suffix>
          </Field>
        </div>

        <div className={styles.pair}>
          <Field label={t("At the end of a term")}>
            <Select className="select" value={f.renewal} onChange={(e) => setF({ ...f, renewal: e.target.value as Plan["renewal"] })}>
              <option value="auto">{t("It renews for another term")}</option>
              <option value="lapse">{t("It ends")}</option>
            </Select>
          </Field>
          <Field label={t("Remind the office before it ends")} hint={t("On the bell, and as an automation's trigger.")}>
            <Suffix unit={t("days", { context: "unit" })}><input className={`input ${styles.unit}`} type="number" min={0} max={90} value={f.remind_days} onChange={(e) => setF({ ...f, remind_days: e.target.value })} /></Suffix>
          </Field>
        </div>

        <fieldset className={styles.items}>
          <legend>{t("What's included")}</legend>
          <p className="set-note">{t("Items from your price list: how many times a term, and a member's price when they pay less for it than others do.")}</p>
          {rows.length > 0 && (
            <div className={styles.itemHead} aria-hidden><span>{t("Item")}</span><span>{t("Times a term")}</span><span>{t("Member's price")}</span><span /></div>
          )}
          {rows.map((r) => {
            const service = services.find((s) => s.id === r.service_id);
            return (
              <div key={r.key} className={styles.item}>
                <Select className="select" aria-label={t("Item")} value={r.service_id} onChange={(e) => setRow(r.key, { service_id: e.target.value })} required>
                  <option value="">{t("Pick an item")}</option>
                  {offered.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </Select>
                <input className="input" aria-label={t("Times a term")} type="number" min={0} max={365} value={r.included} onChange={(e) => setRow(r.key, { included: e.target.value })} placeholder="0" />
                <input className="input" aria-label={t("Member's price")} inputMode="decimal" value={r.member_price} onChange={(e) => setRow(r.key, { member_price: e.target.value.replace(/[^\d.]/g, "") })} placeholder={service ? formatMoneyCents(service.unit_price) : t("Regular")} />
                <Button size="sm" variant="ghost" icon="x" aria-label={t("Take it off the plan")} onClick={() => setRows(rows.filter((x) => x.key !== r.key))} />
              </div>
            );
          })}
          <Button size="sm" icon="plus" className={styles.addItem} onClick={addRow} disabled={!offered.length}>{offered.length ? t("Add an item") : t("Add items to your price list first")}</Button>
        </fieldset>

        <Field label={t("Members' discount on other work")} hint={t("Off price-list items that have no member's price of their own, on quotes, jobs and invoices.")} optional>
          <Suffix unit={t("% off", { context: "unit" })}><input className={`input ${styles.unit}`} type="number" min={1} max={99} step="any" value={f.discount_percent} onChange={(e) => setF({ ...f, discount_percent: e.target.value })} placeholder="10" /></Suffix>
        </Field>

        <label className="switch-row"><input type="checkbox" className="switch" checked={f.client_can_cancel} onChange={(e) => setF({ ...f, client_can_cancel: e.target.checked })} />{t("Clients can cancel it from their Client Hub (it ends with the term)")}</label>
        <label className="switch-row"><input type="checkbox" className="switch" checked={f.taxable} onChange={(e) => setF({ ...f, taxable: e.target.checked })} />{t("Charge sales tax on the plan")}</label>

        <FormError error={save.error} />
        <div className="form-actions">
          <FormChecks />
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" variant="primary" loading={save.isPending}>{plan ? t("Save plan") : t("Add plan")}</Button>
        </div>
      </form>
    </Dialog>
  );
}
