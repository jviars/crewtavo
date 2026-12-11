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
import { formatMoneyCents } from "@/lib/format";
import { useSession } from "@/lib/session";
import styles from "./Timesheets.module.css";

const signed = (n: number) => (n < 0 ? `−${formatMoneyCents(-n)}` : formatMoneyCents(n));

/** A person's commission for the period: what earned it, how it was worked out, and the total. */
export function CommissionStatement({ name, from, to, range, entries, onClose }: { name: string; from: string; to: string; range: string; entries: readonly CommissionEntry[]; onClose: () => void }) {
  const s = commissionStatement(entries);
  const download = () => downloadCsv(`commission-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${from}-to-${to}.csv`, commissionStatementCsv(s, name));
  const parts = [s.sold && `${signed(s.sold)} sold work`, s.paid && `${signed(s.paid)} paid work`, s.taken_back && `${signed(s.taken_back)} taken back`].filter(Boolean).join(" · ");
  return (
    <Dialog open onClose={onClose} size="lg" title={`${name}'s commission`} description={`${range}. ${parts || "Nothing earned yet."}`}>
      <div className="dialog-body stack">
        {s.lines.length ? (
          <RelatedList label="Commission">
            {s.lines.map((l) => (
              <RelatedRow
                key={l.id}
                title={l.label || commissionBasisLabel(l.basis)}
                detail={commissionEventLabel(l.event)}
                sub={[shortDay(l.earned_on), [commissionBasisLabel(l.basis), l.category].filter(Boolean).join(", "), entryMath(l, signed)]}
                end={<b className={l.amount < 0 ? styles.minus : undefined}>{signed(l.amount)}</b>}
              />
            ))}
          </RelatedList>
        ) : (
          <EmptyState inline title="No commission in this period" />
        )}
        <div className={styles.statementTotal}>
          <span>Total for the period</span>
          <b>{signed(s.total)}</b>
        </div>
        <p className={styles.note}>
          Earned at the rates of the day. A refund takes back what it returns, and a write-off takes back the sale&apos;s commission on what&apos;s written off. Earned on a day already paid, it&apos;s in the next period.
        </p>
      </div>
      <div className="form-actions">
        <Button icon="download" onClick={download} disabled={!s.lines.length}>Download</Button>
        <Button variant="primary" onClick={onClose}>Done</Button>
      </div>
    </Dialog>
  );
}

const shortDay = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });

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

const nameOf = (m: Member | undefined) => m?.profile?.full_name?.trim() || "Former team member";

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
    meta: { success: "Saved. Quotes won from now on go by it." },
    mutationFn: async (value: SoldEarned) => unwrap(await supabase().from("commission_settings").upsert({ company_id: cid, sold_earned: value }, { onConflict: "company_id" })),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["commission-settings", cid] }),
  });
  const remove = useMutation({
    meta: { success: "Rate deleted" },
    mutationFn: async (id: string) => unwrap(await supabase().from("commission_rules").delete().eq("id", id)),
    onSuccess: refresh,
  });
  const members = (team.data ?? []).filter((m) => !m.sub && m.role !== "subcontractor");
  const who = (r: Rule) => (r.user_id ? nameOf(members.find((m) => m.user_id === r.user_id)) : `Every ${ROLE_LABELS[r.role as Role]?.toLowerCase() ?? r.role}`);
  const list = rules.data ?? [];
  const earning = members.filter((m) => m.active).map((m) => ({ m, text: ratesText(list, { user_id: m.user_id, role: m.role }) })).filter((x) => x.text);

  return (
    <Dialog open onClose={onClose} size="lg" title="Commission" description="A percent of sold work, paid work or both, paid with each pay period next to hourly and piece pay. Subs are paid by the job, never commission.">
      <div className="dialog-body stack-lg">
        <Field label="Commission on sold work is earned" hint={SOLD_EARNED.find((o) => o.key === (settings.data ?? "sold"))?.hint}>
          <Select className="select" value={settings.data ?? "sold"} disabled={settings.isPending || earned.isPending} onChange={(e) => earned.mutate(e.target.value as SoldEarned)}>
            {SOLD_EARNED.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
          </Select>
        </Field>

        <Section title="Rates" count={list.length || undefined} action={<Button size="sm" icon="plus" onClick={() => setEditing("new")}>Add a rate</Button>}>
          {rules.isPending ? (
            <Skeleton width="60%" />
          ) : rules.error ? (
            <ErrorState compact error={rules.error} onRetry={() => rules.refetch()} />
          ) : list.length === 0 ? (
            <EmptyState inline title="No rates yet">Give a person, or everyone with an access level, a percent of the work they sell or the work they do.</EmptyState>
          ) : (
            <RelatedList label="Rates">
              {list.map((r) => (
                <RelatedRow
                  key={r.id}
                  lead={r.user_id ? <RowPerson name={who(r)} /> : undefined}
                  title={who(r)}
                  sub={[commissionBasisLabel(r.basis), r.category ? `On ${r.category}` : "Every category"]}
                  end={<b>{percentText(r.percent)}</b>}
                  actions={
                    <Menu
                      triggerClassName="btn btn-sm btn-ghost btn-icon"
                      label={`Actions for ${who(r)}'s rate`}
                      title={who(r)}
                      items={[
                        { label: "Edit", icon: "edit", onSelect: () => setEditing(r) },
                        { separator: true },
                        { label: "Delete", icon: "trash", danger: true, onSelect: async () => (await confirm({ title: "Delete this rate?", body: "Commission already earned stays as it is.", confirmLabel: "Delete", danger: true })) && remove.mutate(r.id) },
                      ]}
                    />
                  }
                />
              ))}
            </RelatedList>
          )}
        </Section>

        {earning.length > 0 && (
          <Section title="Who earns what">
            <RelatedList label="Who earns what">
              {earning.map(({ m, text }) => (
                <RelatedRow key={m.user_id} lead={<RowPerson name={nameOf(m)} />} title={nameOf(m)} detail={ROLE_LABELS[m.role]} sub={text} />
              ))}
            </RelatedList>
            <p className={styles.note}>The most particular rate wins: a person&apos;s own for a category, their own, their level&apos;s for the category, then their level&apos;s.</p>
          </Section>
        )}
      </div>
      <div className="form-actions">
        <Button variant="primary" onClick={onClose}>Done</Button>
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
    meta: { inline: true, success: rule ? "Rate saved" : "Rate added" },
    mutationFn: async () => {
      const value = Number(percent);
      if (!percent.trim() || !Number.isFinite(value) || value < 0 || value > 100) throw new Error("Enter the rate: a percent from 0 to 100.");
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
    <Dialog open onClose={onClose} title={rule ? "Edit rate" : "Add a rate"} size="sm">
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
        <Field label="For">
          <Select className="select" value={who} onChange={(e) => setWho(e.target.value)}>
            <optgroup label="Everyone with a level">
              {levels.map((r) => <option key={r} value={`level:${r}`}>{ROLE_LABELS[r]}</option>)}
            </optgroup>
            <optgroup label="One person">
              {members.filter((m) => m.active || `user:${m.user_id}` === who).map((m) => <option key={m.user_id} value={`user:${m.user_id}`}>{nameOf(m)}</option>)}
            </optgroup>
          </Select>
        </Field>
        <Field label="Of" hint={COMMISSION_BASES.find((b) => b.key === basis)?.hint}>
          <Select className="select" value={basis} onChange={(e) => setBasis(e.target.value as CommissionBasis)}>
            {COMMISSION_BASES.map((b) => <option key={b.key} value={b.key}>{b.label}</option>)}
          </Select>
        </Field>
        <Field label="Category" hint="Your price list's service categories. A rate for one category comes before one for every category.">
          <Select className="select" value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="">Every category</option>
            {choices.map((c) => <option key={c} value={c}>{c}</option>)}
          </Select>
        </Field>
        <Field label="Rate">
          <span className="input-group">
            <DecimalInput className="input" inputMode="decimal" value={percent} onChange={(e) => setPercent(e.target.value.replace(/[^0-9.]/g, ""))} required aria-label="Rate in percent" />
            <span className="addon addon-right">%</span>
          </span>
        </Field>
        <FormError error={save.error} />
        <div className="form-actions">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" loading={save.isPending}>{rule ? "Save" : "Add rate"}</Button>
        </div>
      </form>
    </Dialog>
  );
}
