/**
 * A rate card: what a sub, or someone on the team on piece pay, is paid per square (or other unit) of
 * a price-list service, per job or per day. Pay on a job is filled in from it (job_pay_suggest), and
 * can still be changed there. For a rate per square, which squares it counts: the job's, or the
 * roof's without waste.
 */
import { isSquareUnit, SQUARES_BASES, type PayBasis, type SquaresBasis } from "@crewtavo/core/jobPay";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { confirm } from "@/components/ui/Confirm";
import { DecimalInput } from "@/components/ui/DecimalInput";
import { Dialog } from "@/components/ui/Dialog";
import { Field, FormChecks, FormError } from "@/components/ui/Field";
import { Menu } from "@/components/ui/Menu";
import { RelatedList, RelatedRow, Section } from "@/components/ui/Section";
import { Skeleton } from "@/components/ui/Skeleton";
import { EmptyState, ErrorState } from "@/components/ui/States";
import { supabase, unwrap } from "@/lib/api";
import { currencySymbol } from "@/lib/format";
import { useListAnimation } from "@/lib/motion";
import { useSession } from "@/lib/session";
import { perUnit, rateText, readRate, squaresText } from "./pay";
import { refreshPay, usePayRates, useServices, type PayeeRef, type PayRate } from "./payData";
import styles from "./Subs.module.css";
import { Select } from "@/components/ui/Select";
import { msg, t } from "@/lib/i18n";

export function RatesCard({ payee, bare }: { payee: PayeeRef; bare?: boolean }) {
  const session = useSession();
  const queryClient = useQueryClient();
  const rates = usePayRates(session.company.id, payee);
  const [editing, setEditing] = useState<PayRate | "new" | null>(null);
  const listRef = useListAnimation<HTMLDivElement>();
  const setActive = useMutation({
    meta: { success: (_: unknown, v: { active: boolean }) => (v.active ? t("Rate turned back on") : t("Rate turned off")) },
    mutationFn: async ({ id, active }: { id: string; active: boolean }) => unwrap(await supabase().from("pay_rates").update({ active }).eq("id", id)),
    onSuccess: () => refreshPay(queryClient),
  });
  const remove = useMutation({
    meta: { success: t("Rate deleted") },
    mutationFn: async (id: string) => unwrap(await supabase().from("pay_rates").delete().eq("id", id)),
    onSuccess: () => refreshPay(queryClient),
  });
  const list = rates.data ?? [];
  const team = !payee.subcontractor_id;

  const rows = (
    <RelatedList label={team ? t("Their rates") : t("Rates")}>
      {list.map((r) => (
        <RelatedRow
          key={r.id}
          title={<span className={r.active ? undefined : styles.off}>{r.description || rateText(r)}</span>}
          sub={[r.description ? rateText(r) : null, squaresText(r), r.active ? null : t("Turned off")]}
          actions={
            <Menu
              triggerClassName="btn btn-sm btn-ghost btn-icon"
              label={t("Actions for {rate}", { rate: rateText(r) })}
              title={r.description || rateText(r)}
              items={[
                { label: t("Edit"), icon: "edit", onSelect: () => setEditing(r) },
                { label: r.active ? t("Turn off") : t("Turn back on"), icon: r.active ? "archive" : "restore", onSelect: () => setActive.mutate({ id: r.id, active: !r.active }) },
                { separator: true },
                {
                  label: t("Delete"),
                  icon: "trash",
                  danger: true,
                  onSelect: async () => (await confirm({ title: t("Delete this rate?"), body: t("Pay already on jobs stays as it is."), confirmLabel: t("Delete"), danger: true })) && remove.mutate(r.id),
                },
              ]}
            />
          }
        />
      ))}
    </RelatedList>
  );
  const body = rates.isPending ? (
    <Skeleton width="60%" />
  ) : rates.error ? (
    <ErrorState compact error={rates.error} onRetry={() => rates.refetch()} />
  ) : list.length === 0 ? (
    <EmptyState inline title={t("No rates yet")} action={bare ? <Button size="sm" icon="plus" onClick={() => setEditing("new")}>{t("Add a rate")}</Button> : undefined}>
      {team
        ? t("What they earn per square, per job or per day. Pay on a job is filled in from these.")
        : t("What you pay them per square, per job or per day. Pay on a job is filled in from these, and you can still change it there.")}
    </EmptyState>
  ) : (
    <div ref={listRef}>{rows}</div>
  );
  // Outside the list, so the rows' animation never touches the dialog.
  const dialog = editing && <RateDialog payee={payee} rate={editing === "new" ? null : editing} onClose={() => setEditing(null)} />;

  if (bare) {
    return (
      <div className="stack-sm">
        {body}
        {list.length > 0 && <span><Button size="sm" icon="plus" onClick={() => setEditing("new")}>{t("Add a rate")}</Button></span>}
        {dialog}
      </div>
    );
  }
  return (
    <Section title={t("Rates")} count={list.length || undefined} action={<Button icon="plus" onClick={() => setEditing("new")}>{t("Add a rate")}</Button>}>
      {body}
      {dialog}
    </Section>
  );
}

const BASES: ReadonlyArray<{ key: PayBasis; label: string }> = [
  { key: "per_unit", label: msg("Per square or unit") },
  { key: "per_job", label: msg("Per job") },
  { key: "per_day", label: msg("Per day") },
];

function RateDialog({ payee, rate, onClose }: { payee: PayeeRef; rate: PayRate | null; onClose: () => void }) {
  const session = useSession();
  const queryClient = useQueryClient();
  const services = useServices(session.company.id);
  const [basis, setBasis] = useState<PayBasis>(rate?.basis ?? "per_unit");
  const [serviceId, setServiceId] = useState(rate?.service_id ?? "");
  const [squares, setSquares] = useState<SquaresBasis>(rate?.squares_basis ?? "job");
  const [amount, setAmount] = useState(rate ? String(Number(rate.rate)) : "");
  const [description, setDescription] = useState(rate?.description ?? "");
  const choices = (services.data ?? []).filter((s) => s.active || s.id === serviceId);
  const service = choices.find((s) => s.id === serviceId);
  const square = basis === "per_unit" && isSquareUnit(service?.unit);

  const save = useMutation({
    meta: { inline: true, success: rate ? t("Rate saved") : t("Rate added") },
    mutationFn: async () => {
      const value = readRate(amount);
      if (value === null) throw new Error(t("Enter the rate: a dollar amount, up to 4 decimal places."));
      if (basis === "per_unit" && !serviceId) throw new Error(t("Choose the service it's counted on."));
      const row = {
        basis,
        service_id: basis === "per_unit" ? serviceId : null,
        squares_basis: square ? squares : ("job" as const),
        rate: value,
        description: description.trim() || null,
      };
      if (rate) unwrap(await supabase().from("pay_rates").update(row).eq("id", rate.id));
      else unwrap(await supabase().from("pay_rates").insert({ ...row, company_id: session.company.id, subcontractor_id: payee.subcontractor_id ?? null, user_id: payee.user_id ?? null }));
    },
    onSuccess: () => {
      void refreshPay(queryClient);
      onClose();
    },
  });

  const per = basis === "per_unit" ? (service ? perUnit(service.unit) : t("per unit")) : basis === "per_day" ? t("per day") : t("per job");
  return (
    <Dialog open onClose={onClose} title={rate ? t("Edit rate") : t("Add a rate")}>
      <form
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <Field label={t("Paid")}>
          <div className="segmented" role="group" aria-label={t("Paid")} style={{ justifySelf: "start", flexWrap: "wrap" }}>
            {BASES.map((b) => <button key={b.key} type="button" aria-pressed={basis === b.key} onClick={() => setBasis(b.key)}>{b.label}</button>)}
          </div>
        </Field>
        {basis === "per_unit" && (
          <Field label={t("Counted on")} hint={t("Its quantity on the job's line items, change orders included.")}>
            {services.isPending ? (
              <Skeleton height={38} />
            ) : (
              <Select className="select" value={serviceId} onChange={(e) => setServiceId(e.target.value)} required>
                <option value="">{t("Choose a service from your price list")}</option>
                {choices.map((s) => <option key={s.id} value={s.id}>{s.name}{s.unit ? ` (${s.unit})` : ""}</option>)}
              </Select>
            )}
          </Field>
        )}
        {square && (
          <Field label={t("Which squares")}>
            <div className="stack-sm">
              {SQUARES_BASES.map((b) => (
                <label key={b.key} className="checkbox" style={{ alignItems: "flex-start" }}>
                  <input type="radio" name="squares" checked={squares === b.key} onChange={() => setSquares(b.key)} />
                  <span>
                    {b.key === "job" ? t("The job's squares (what the client pays for)") : t(b.label)}
                    <span className="muted small" style={{ display: "block" }}>{t(b.hint)}</span>
                  </span>
                </label>
              ))}
            </div>
          </Field>
        )}
        <Field label={t("Rate")}>
          <span className="row" style={{ gap: 8 }}>
            <span className="input-group" style={{ width: 160 }}>
              <span className="addon">{currencySymbol()}</span>
              <DecimalInput className="input" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))} required style={{ paddingLeft: 24, textAlign: "right" }} aria-label={t("Rate")} />
            </span>
            <span className="muted">{per}</span>
          </span>
        </Field>
        <Field label={t("Description")} optional hint={t("How it reads on their pay. Leave blank to use the service's name.")}>
          <input className="input" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={200} placeholder={basis === "per_day" ? t("Day rate") : basis === "per_job" ? t("Price for the job") : service?.name ?? ""} />
        </Field>
        <FormError error={save.error} />
        <div className="form-actions">
          <FormChecks />
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" variant="primary" loading={save.isPending}>{rate ? t("Save") : t("Add rate")}</Button>
        </div>
      </form>
    </Dialog>
  );
}
