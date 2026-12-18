/**
 * Commission in Timesheets → Pay: a person's statement for the period (each entry the database wrote
 * as quotes were won and payments, refunds and write-offs came in: 20261211140000_commissions.sql),
 * and the rates (commission_rules) with when sold work is earned (commission_settings). The office
 * with Job costs and profit, as the rest of pay; only an owner sets a rate that covers themselves
 * (the database holds to it). packages/core/src/commissions.ts has the words and the rules.
 */
import {
  COMMISSION_BASES,
  commissionBasisLabel,
  commissionEventLabel,
  commissionStatement,
  commissionStatementCsv,
  entryMath,
  percentText,
  ratesText,
  SOLD_EARNED,
  type CommissionBasis,
  type CommissionEntry,
  type CommissionRule,
  type SoldEarned,
} from "@crewtavo/core/commissions";
import { ROLE_LABELS, STAFF, type Role } from "@crewtavo/core/roles";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { confirm } from "@/components/ui/Confirm";
import { DecimalInput } from "@/components/ui/DecimalInput";
import { Dialog } from "@/components/ui/Dialog";
import { Field, FormError } from "@/components/ui/Field";
import { RowPerson } from "@/components/ui/InboxList";
import { Menu } from "@/components/ui/Menu";
import { RelatedList, RelatedRow, Section } from "@/components/ui/Section";
import { Select } from "@/components/ui/Select";
import { Skeleton } from "@/components/ui/Skeleton";
import { EmptyState, ErrorState } from "@/components/ui/States";
import { api, supabase, unwrap } from "@/lib/api";
import { downloadCsv } from "@/lib/csv";
import { everyRow } from "@/lib/paging";
import { formatDate, formatMoneyCents } from "@/lib/format";
import { useSession } from "@/lib/session";
import styles from "./Timesheets.module.css";
import { t } from "@/lib/i18n";

const signed = (n: number) => (n < 0 ? `−${formatMoneyCents(-n)}` : formatMoneyCents(n));

/** A person's commission for the period: what earned it, how it was worked out, and the total. */
export function CommissionStatement({ name, from, to, range, entries, onClose }: { name: string; from: string; to: string; range: string; entries: readonly CommissionEntry[]; onClose: () => void }) {
  const s = commissionStatement(entries);
  const download = () => downloadCsv(`commission-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${from}-to-${to}.csv`, commissionStatementCsv(s, name));
  const parts = [s.sold && t("{amount} sold work", { amount: signed(s.sold) }), s.paid && t("{amount} paid work", { amount: signed(s.paid) }), s.taken_back && t("{amount} taken back", { amount: signed(s.taken_back) })].filter(Boolean).join(" · ");
  return (
    <Dialog open onClose={onClose} size="lg" title={t("{name}'s commission", { name })} description={parts ? t("{range}. {parts}", { range, parts }) : t("{range}. Nothing earned yet.", { range })}>
      <div className="dialog-body stack">
        {s.lines.length ? (
          <RelatedList label={t("Commission")}>
            {s.lines.map((l) => (
              <RelatedRow
                key={l.id}
                title={l.label || t(commissionBasisLabel(l.basis))}
                detail={t(commissionEventLabel(l.event))}
                sub={[shortDay(l.earned_on), [t(commissionBasisLabel(l.basis)), l.category].filter(Boolean).join(", "), entryMath(l, signed)]}
                end={<b className={l.amount < 0 ? styles.minus : undefined}>{signed(l.amount)}</b>}
              />
            ))}
          </RelatedList>
        ) : (
          <EmptyState inline title={t("No commission in this period")} />
        )}
        <div className={styles.statementTotal}>
          <span>{t("Total for the period")}</span>
          <b>{signed(s.total)}</b>
        </div>
        <p className={styles.note}>
          {t("Earned at the rates of the day. A refund takes back what it returns, and a write-off takes back the sale's commission on what's written off. Earned on a day already paid, it's in the next period.")}
        </p>
      </div>
      <div className="form-actions">
        <Button icon="download" onClick={download} disabled={!s.lines.length}>{t("Download")}</Button>
        <Button variant="primary" onClick={onClose}>{t("Done")}</Button>
      </div>
    </Dialog>
  );
}

const shortDay = (d: string) => formatDate(`${d}T12:00:00Z`, { year: undefined, timeZone: "UTC" });

interface Rule extends CommissionRule {
  id: string;
}
interface Member {
  user_id: string;
  role: Role;
  active: boolean;
  profile: { full_name: string | null } | null;
  sub?: unknown;
}

const nameOf = (m: Member | undefined) => m?.profile?.full_name?.trim() || t("Former team member");

/** The rates, who they cover, and when sold work is earned. */
export function CommissionRates({ onClose }: { onClose: () => void }) {
  const session = useSession();
  const cid = session.company.id;
  const queryClient = useQueryClient();
  const key = ["commission-rules", cid];
  const rules = useQuery({ queryKey: key, queryFn: async () => unwrap(await supabase().from("commission_rules").select("id, basis, user_id, role, category, percent").eq("company_id", cid).order("created_at")) as Rule[] });
  const settings = useQuery({
    queryKey: ["commission-settings", cid],
    queryFn: async () => (unwrap(await supabase().from("commission_settings").select("sold_earned").eq("company_id", cid).maybeSingle())?.sold_earned ?? "sold") as SoldEarned,
  });
  const team = useQuery({ queryKey: ["team", cid], staleTime: 5 * 60_000, queryFn: () => api.get<Member[]>("/team") });
  const [editing, setEditing] = useState<Rule | "new" | null>(null);
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: key });
    queryClient.invalidateQueries({ queryKey: ["pay", cid] });
  };
  const earned = useMutation({
    meta: { success: t("Saved. Quotes won from now on go by it.") },
    mutationFn: async (value: SoldEarned) => unwrap(await supabase().from("commission_settings").upsert({ company_id: cid, sold_earned: value }, { onConflict: "company_id" })),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["commission-settings", cid] }),
  });
  const remove = useMutation({
    meta: { success: t("Rate deleted") },
    mutationFn: async (id: string) => unwrap(await supabase().from("commission_rules").delete().eq("id", id)),
    onSuccess: refresh,
  });
  const members = (team.data ?? []).filter((m) => !m.sub && m.role !== "subcontractor");
  const who = (r: Rule) => (r.user_id ? nameOf(members.find((m) => m.user_id === r.user_id)) : t("Every {role}", { role: r.role && r.role in ROLE_LABELS ? t(ROLE_LABELS[r.role as Role]).toLowerCase() : r.role ?? "" }));
  const list = rules.data ?? [];
  const earning = members.filter((m) => m.active).map((m) => ({ m, text: ratesText(list, { user_id: m.user_id, role: m.role }) })).filter((x) => x.text);

  return (
    <Dialog open onClose={onClose} size="lg" title={t("Commission")} description={t("A percent of sold work, paid work or both, paid with each pay period next to hourly and piece pay. Subs are paid by the job, never commission.")}>
      <div className="dialog-body stack-lg">
        <Field label={t("Commission on sold work is earned")} hint={(() => { const hit = SOLD_EARNED.find((o) => o.key === (settings.data ?? "sold")); return hit ? t(hit.hint) : undefined; })()}>
          <Select className="select" value={settings.data ?? "sold"} disabled={settings.isPending || earned.isPending} onChange={(e) => earned.mutate(e.target.value as SoldEarned)}>
            {SOLD_EARNED.map((o) => <option key={o.key} value={o.key}>{t(o.label)}</option>)}
          </Select>
        </Field>

        <Section title={t("Rates")} count={list.length || undefined} action={<Button size="sm" icon="plus" onClick={() => setEditing("new")}>{t("Add a rate")}</Button>}>
          {rules.isPending ? (
            <Skeleton width="60%" />
          ) : rules.error ? (
            <ErrorState compact error={rules.error} onRetry={() => rules.refetch()} />
          ) : list.length === 0 ? (
            <EmptyState inline title={t("No rates yet")}>{t("Give a person, or everyone with an access level, a percent of the work they sell or the work they do.")}</EmptyState>
          ) : (
            <RelatedList label={t("Rates")}>
              {list.map((r) => (
                <RelatedRow
                  key={r.id}
                  lead={r.user_id ? <RowPerson name={who(r)} /> : undefined}
                  title={who(r)}
                  sub={[t(commissionBasisLabel(r.basis)), r.category ? t("On {category}", { category: r.category }) : t("Every category")]}
                  end={<b>{percentText(r.percent)}</b>}
                  actions={
                    <Menu
                      triggerClassName="btn btn-sm btn-ghost btn-icon"
                      label={t("Actions for {name}'s rate", { name: who(r) })}
                      title={who(r)}
                      items={[
                        { label: t("Edit"), icon: "edit", onSelect: () => setEditing(r) },
                        { separator: true },
                        { label: t("Delete"), icon: "trash", danger: true, onSelect: async () => (await confirm({ title: t("Delete this rate?"), body: t("Commission already earned stays as it is."), confirmLabel: t("Delete"), danger: true })) && remove.mutate(r.id) },
                      ]}
                    />
                  }
                />
              ))}
            </RelatedList>
          )}
        </Section>

        {earning.length > 0 && (
          <Section title={t("Who earns what")}>
            <RelatedList label={t("Who earns what")}>
              {earning.map(({ m, text }) => (
                <RelatedRow key={m.user_id} lead={<RowPerson name={nameOf(m)} />} title={nameOf(m)} detail={t(ROLE_LABELS[m.role])} sub={text} />
              ))}
            </RelatedList>
            <p className={styles.note}>{t("The most particular rate wins: a person's own for a category, their own, their level's for the category, then their level's.")}</p>
          </Section>
        )}
      </div>
      <div className="form-actions">
        <Button variant="primary" onClick={onClose}>{t("Done")}</Button>
      </div>
      {editing && <RateDialog rule={editing === "new" ? null : editing} members={members} onClose={() => setEditing(null)} onSaved={refresh} />}
    </Dialog>
  );
}

function RateDialog({ rule, members, onClose, onSaved }: { rule: Rule | null; members: readonly Member[]; onClose: () => void; onSaved: () => void }) {
  const session = useSession();
  const cid = session.company.id;
  const [who, setWho] = useState(rule ? (rule.user_id ? `user:${rule.user_id}` : `level:${rule.role}`) : "level:estimator");
  const [basis, setBasis] = useState<CommissionBasis>((rule?.basis as CommissionBasis) ?? "sold");
  const [category, setCategory] = useState(rule?.category ?? "");
  const [percent, setPercent] = useState(rule ? String(Number(rule.percent)) : "");
  const categories = useQuery({
    queryKey: ["service-categories", cid],
    queryFn: async () => {
      const rows = await everyRow(() => supabase().from("services").select("id, category").eq("company_id", cid).not("category", "is", null));
      const seen = new Map<string, string>();
      for (const r of rows) if (r.category?.trim() && !seen.has(r.category.trim().toLowerCase())) seen.set(r.category.trim().toLowerCase(), r.category.trim());
      return [...seen.values()].sort((a, b) => a.localeCompare(b));
    },
  });
  const save = useMutation({
    meta: { inline: true, success: rule ? t("Rate saved") : t("Rate added") },
    mutationFn: async () => {
      const value = Number(percent);
      if (!percent.trim() || !Number.isFinite(value) || value < 0 || value > 100) throw new Error(t("Enter the rate: a percent from 0 to 100."));
      const [kind, id] = who.split(":") as ["user" | "level", string];
      const row = { basis, user_id: kind === "user" ? id : null, role: kind === "level" ? (id as Role) : null, category: category.trim() || null, percent: Math.round(value * 1000) / 1000 };
      if (rule) return unwrap(await supabase().from("commission_rules").update(row).eq("id", rule.id));
      return unwrap(await supabase().from("commission_rules").insert({ ...row, company_id: cid }));
    },
    onSuccess: () => {
      onSaved();
      onClose();
    },
  });
  const levels = STAFF.filter((r) => r !== "subcontractor");
  const choices = [...new Set([...(categories.data ?? []), ...(rule?.category ? [rule.category] : [])])];
  return (
    <Dialog open onClose={onClose} title={rule ? t("Edit rate") : t("Add a rate")} size="sm">
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
        <Field label={t("For")}>
          <Select className="select" value={who} onChange={(e) => setWho(e.target.value)}>
            <optgroup label={t("Everyone with a level")}>
              {levels.map((r) => <option key={r} value={`level:${r}`}>{t(ROLE_LABELS[r])}</option>)}
            </optgroup>
            <optgroup label={t("One person")}>
              {members.filter((m) => m.active || `user:${m.user_id}` === who).map((m) => <option key={m.user_id} value={`user:${m.user_id}`}>{nameOf(m)}</option>)}
            </optgroup>
          </Select>
        </Field>
        <Field label={t("Of")} hint={(() => { const hit = COMMISSION_BASES.find((b) => b.key === basis); return hit ? t(hit.hint) : undefined; })()}>
          <Select className="select" value={basis} onChange={(e) => setBasis(e.target.value as CommissionBasis)}>
            {COMMISSION_BASES.map((b) => <option key={b.key} value={b.key}>{t(b.label)}</option>)}
          </Select>
        </Field>
        <Field label={t("Category")} hint={t("Your price list's service categories. A rate for one category comes before one for every category.")}>
          <Select className="select" value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="">{t("Every category")}</option>
            {choices.map((c) => <option key={c} value={c}>{c}</option>)}
          </Select>
        </Field>
        <Field label={t("Rate")}>
          <span className="input-group">
            <DecimalInput className="input" inputMode="decimal" value={percent} onChange={(e) => setPercent(e.target.value.replace(/[^0-9.]/g, ""))} required aria-label={t("Rate in percent")} />
            <span className="addon addon-right">%</span>
          </span>
        </Field>
        <FormError error={save.error} />
        <div className="form-actions">
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" variant="primary" loading={save.isPending}>{rule ? t("Save") : t("Add rate")}</Button>
        </div>
      </form>
    </Dialog>
  );
}
