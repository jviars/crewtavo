/**
 * How much each role, and over it one person, may spend on AI a month, in US dollars, and what each
 * person has spent this month: for owners and admins under Settings → AI assistants (core
 * aiSpend.ts). Each budget saves as it's left. Once someone has spent theirs, the API asks nothing
 * more on the company's key for them until the month turns (apps/api/src/services/aiSpend.ts).
 */
import { AI_LIMITED_ROLES } from "@crewtavo/core/assistants";
import { usd, type AiBudgets as Budgets } from "@crewtavo/core/aiSpend";
import { ROLE_LABELS, type Role } from "@crewtavo/core/roles";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { readAmount } from "@/components/ui/MoneyInput";
import type { Member } from "@/features/settings/TeamSettings";
import { api, supabase, unwrap } from "@/lib/api";
import { loadSettings, mergeSettings } from "@/lib/companySettings";
import { useSession } from "@/lib/session";
import { dotted, Fold, kit, Row, RowsSkeleton } from "./PanelKit";
import { t } from "@/lib/i18n";

type Assistants = { budgets?: Budgets };

/** Leaves out what was cleared (null), so an empty budget is no budget. */
const kept = (o: Record<string, number | null | undefined>) => Object.fromEntries(Object.entries(o).filter(([, v]) => typeof v === "number"));

export function AiBudgets() {
  const session = useSession();
  const { company } = session;
  const budgets = (((company.settings ?? {}) as { assistants?: Assistants }).assistants ?? {}).budgets ?? {};
  const team = useQuery({ queryKey: ["team", company.id], queryFn: () => api.get<Member[]>("/team") });
  const spend = useQuery({
    queryKey: ["ai-spend", company.id],
    queryFn: async () => new Map(unwrap(await supabase().rpc("ai_spend_this_month", { p_company: company.id })).map((r) => [r.user_id, Number(r.spent)])),
  });
  const save = useMutation({
    // One at a time with the other saves of these settings: each merges into what the last one left.
    scope: { id: `settings:${company.id}` },
    mutationFn: async (change: { roles?: Partial<Record<Role, number | null>>; people?: Record<string, number | null> }) => {
      const was = ((await loadSettings(company.id)).assistants ?? {}) as Assistants;
      const next = { roles: kept({ ...was.budgets?.roles, ...change.roles }), people: kept({ ...was.budgets?.people, ...change.people }) };
      // The budgets whole; the rest of settings stays as it's saved then.
      await mergeSettings(company.id, { assistants: { budgets: next } });
    },
    onSuccess: () => session.refresh(),
  });

  const people = (team.data ?? []).filter((m) => m.active && m.role !== "subcontractor");
  const spent = (userId: string) => spend.data?.get(userId) ?? 0;
  const total = [...(spend.data?.values() ?? [])].reduce((a, b) => a + b, 0);

  return (
    <>
      <div className={kit.rows}>
        {AI_LIMITED_ROLES.map((role) => {
          const theirs = people.filter((m) => m.role === role);
          return (
            <Row
              key={role}
              title={t(ROLE_LABELS[role])}
              sub={theirs.length ? dotted(t.plural(theirs.length, { one: "{count} person", other: "{count} people" }), t("{amount} this month", { amount: usd(theirs.reduce((a, m) => a + spent(m.user_id), 0)) })) : t("Nobody yet")}
              end={<BudgetInput value={budgets.roles?.[role] ?? null} label={t("Monthly AI budget for each {role}", { role: t(ROLE_LABELS[role]) })} onSave={(v) => save.mutateAsync({ roles: { [role]: v } })} />}
            />
          );
        })}
      </div>
      <p className={kit.note}>
        {t("For each person in the role, in US dollars: what Claude or ChatGPT charge for each answer on your key. Once someone has spent theirs, AI waits until next month, or until you raise it. Owners are never limited, and what someone asks on their own ChatGPT plan costs you nothing and isn't counted.")}
      </p>
      <Fold summary={t("Each person this month")} note={spend.data ? t("{amount} in all", { amount: usd(total) }) : undefined}>
        {team.isPending || spend.isPending ? (
          <RowsSkeleton rows={3} />
        ) : (
          <div className={kit.rows}>
            {people.map((m) => {
              const role = m.role as Role;
              const roleBudget = budgets.roles?.[role] ?? null;
              const own = budgets.people?.[m.user_id] ?? null;
              const budget = role === "owner" ? null : (own ?? roleBudget);
              const used = spent(m.user_id);
              return (
                <Row
                  key={m.user_id}
                  title={m.profile?.full_name || t("Someone")}
                  sub={dotted(t(ROLE_LABELS[role]), budget === null ? (role === "owner" ? t("{amount}, never limited", { amount: usd(used) }) : t("{amount}, no limit", { amount: usd(used) })) : t("{used} of {budget}", { used: usd(used), budget: usd(budget) }), own !== null && role !== "owner" && t("their own budget"))}
                  problem={budget !== null && used >= budget ? t("Used up this month") : null}
                  end={
                    role === "owner" ? null : (
                      <BudgetInput
                        value={own}
                        placeholder={roleBudget === null ? t("No limit") : roleBudget.toFixed(2)}
                        label={t("Monthly AI budget for {name}", { name: m.profile?.full_name || t("this person") })}
                        onSave={(v) => save.mutateAsync({ people: { [m.user_id]: v } })}
                      />
                    )
                  }
                />
              );
            })}
          </div>
        )}
        <p className={kit.note}>{t("A budget here is theirs instead of their role's. Leave it empty to follow the role.")}</p>
      </Fold>
    </>
  );
}

/** Dollars a month, saved as it's left: empty is no budget of its own. One that didn't save goes back to what's saved. */
function BudgetInput({ value, placeholder = t("No limit"), label, onSave }: { value: number | null; placeholder?: string; label: string; onSave: (v: number | null) => Promise<unknown> }) {
  const shown = value === null ? "" : value.toFixed(2);
  const [draft, setDraft] = useState(shown);
  useEffect(() => setDraft(shown), [shown]);
  const commit = () => {
    const next = draft.trim() === "" ? null : readAmount(draft);
    if (draft.trim() !== "" && next === null) return setDraft(shown);
    if (next !== value) onSave(next).catch(() => setDraft(shown));
  };
  return (
    <span className="input-group" style={{ width: 120 }}>
      <span className="addon">$</span>
      <input
        className="input input-sm"
        style={{ textAlign: "right" }}
        inputMode="decimal"
        placeholder={placeholder}
        aria-label={label}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onFocus={(e) => e.target.select()}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
        }}
      />
    </span>
  );
}
