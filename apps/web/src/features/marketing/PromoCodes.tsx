/**
 * Promo codes: a percent or dollar amount off, for quotes, invoices, booking forms and the Client Hub.
 * Laid out as the design canvas's Marketing-Promos.dc.html: what codes have taken off so far across
 * the top, then each code as a ticket on a tinted row (what it takes off, its limits as chips, what
 * it's been used for), in use first, then paused, then ended. A row opens the code; its menu does
 * the rest, and an ended one says Run it again.
 */
import type { Tables } from "@crewtavo/core/database";
import { repeatChoices } from "@crewtavo/core/promos";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Button, cx } from "@/components/ui/Button";
import { choose } from "@/components/ui/Confirm";
import { DecimalInput } from "@/components/ui/DecimalInput";
import { Dialog } from "@/components/ui/Dialog";
import { Field, FormChecks, FormError } from "@/components/ui/Field";
import { DetailColumns } from "@/components/ui/DetailPage";
import { Icon } from "@/components/ui/Icon";
import { Menu } from "@/components/ui/Menu";
import { Section } from "@/components/ui/Section";
import { SectionSkeleton } from "@/components/ui/Skeleton";
import { EmptyState, ErrorState } from "@/components/ui/States";
import type { Tone } from "@/components/ui/StatusPill";
import { supabase, unwrap } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import { currencySymbol, formatDate, formatMoney, formatMoneyCents, todayIn } from "@/lib/format";
import { useSession } from "@/lib/session";
import { undoable } from "@/lib/undo";
import tabs from "./Tabs.module.css";
import { NumberInput } from "@/components/ui/NumberInput";
import { t } from "@/lib/i18n";

type Promo = Tables<"promo_codes">;

export function offerLabel(p: { kind: string; value: number | string }) {
  return p.kind === "percent" ? `${Number(p.value)}% off` : `${formatMoneyCents(Number(p.value))} off`;
}

function promoStatus(p: Promo, uses: number, today: string): { label: string; tone: Tone } {
  if (!p.active) return { label: t("Paused"), tone: "muted" };
  if (p.ends_on && p.ends_on < today) return { label: t("Ended"), tone: "muted" };
  if (p.max_uses && uses >= p.max_uses) return { label: t("Used up"), tone: "muted" };
  if (p.starts_on && p.starts_on > today) return { label: t("Starts later"), tone: "info" };
  return { label: t("Active"), tone: "good" };
}

export function PromoCodes() {
  const session = useSession();
  const queryClient = useQueryClient();
  const today = todayIn(session.company.timezone);
  const [editing, setEditing] = useState<Promo | "new" | null>(null);
  const codes = useQuery({
    queryKey: ["promo-codes", session.company.id],
    queryFn: async () => {
      const [rows, usage, forms] = await Promise.all([
        supabase().from("promo_codes").select("*").eq("company_id", session.company.id).order("created_at", { ascending: false }),
        supabase().rpc("promo_code_usage", { p_company: session.company.id }),
        supabase().from("intake_forms").select("slug, name").eq("company_id", session.company.id).eq("active", true).order("created_at").limit(1),
      ]);
      const used = new Map((unwrap(usage) ?? []).map((u) => [u.promo_code_id, u]));
      return { rows: unwrap(rows), used, form: unwrap(forms)[0] ?? null };
    },
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["promo-codes", session.company.id] });
  const update = useMutation({
    meta: { success: (_: unknown, v: { active?: boolean }) => (v.active === false ? t("Code paused") : v.active ? t("Code turned back on") : null) },
    mutationFn: async ({ id, ...patch }: { id: string; active?: boolean }) => unwrap(await supabase().from("promo_codes").update(patch).eq("id", id)),
    onSuccess: refresh,
  });
  const remove = useMutation({
    meta: { inline: true },
    mutationFn: async (id: string) => unwrap(await supabase().from("promo_codes").delete().eq("id", id)),
    onSettled: refresh,
  });
  type Codes = NonNullable<typeof codes.data>;
  const key = ["promo-codes", session.company.id];
  // Gone at once, with Undo. Quotes and invoices that used it keep their discount either way, and a
  // quote that becomes a job later still takes it off as the code said (once, or every visit).
  const deleteCode = (promo: Promo) =>
    undoable({
      title: t("Promo code deleted"),
      description: t("Quotes and invoices that used it keep their discount."),
      hide: () => {
        void queryClient.cancelQueries({ queryKey: key });
        queryClient.setQueryData<Codes>(key, (old) => old && { ...old, rows: old.rows.filter((r) => r.id !== promo.id) });
      },
      restore: () =>
        queryClient.setQueryData<Codes>(key, (old) => (old && !old.rows.some((r) => r.id === promo.id) ? { ...old, rows: [...old.rows, promo].sort((a, b) => b.created_at.localeCompare(a.created_at)) } : old)),
      commit: () => remove.mutateAsync(promo.id),
    });
  const form = codes.data?.form;
  const bookingLink = (code: string) => (form ? `${window.location.origin}/book/${session.company.slug}/${form.slug}?promo=${encodeURIComponent(code)}` : null);

  const rows = codes.data?.rows ?? [];
  const usage = (p: Promo) => codes.data?.used.get(p.id);
  const statusOf = (p: Promo) => promoStatus(p, usage(p)?.uses ?? 0, today);
  // In use first (on now, or starting later), then paused, then ended or used up.
  const inUse = rows.filter((p) => ["Active", "Starts later"].includes(statusOf(p).label));
  const paused = rows.filter((p) => statusOf(p).label === "Paused");
  const ended = rows.filter((p) => ["Ended", "Used up"].includes(statusOf(p).label));
  const uses = rows.reduce((sum, p) => sum + (usage(p)?.uses ?? 0), 0);
  const off = rows.reduce((sum, p) => sum + Number(usage(p)?.discounted ?? 0), 0);
  const usable = rows.filter((p) => statusOf(p).label === "Active").length;
  const newCode = <Button icon="plus" onClick={() => setEditing("new")}>{t("New promo code")}</Button>;

  const card = (p: Promo) => {
    const used = usage(p);
    const n = used?.uses ?? 0;
    const status = statusOf(p);
    const done = status.label === "Ended" || status.label === "Used up";
    const rules = [
      status.label === "Paused" && { text: "Paused", tone: "warning" },
      Number(p.min_subtotal) > 0 && t("Orders over {amount}", { amount: formatMoney(p.min_subtotal) }),
      p.new_clients_only ? t("New customers only") : p.once_per_client && t("Once per client"),
      p.every_visit && t("Every visit"),
      p.starts_on && p.starts_on > today && { text: t("Starts {when}", { when: formatDate(p.starts_on) }), tone: "info" },
      p.ends_on ? (p.ends_on < today ? t("Ended {when}", { when: formatDate(p.ends_on) }) : t("Ends {when}", { when: formatDate(p.ends_on) })) : !done && t("No end date"),
      status.label === "Used up" && t("Used up"),
    ].filter(Boolean) as Array<string | { text: string; tone: string }>;
    const link = bookingLink(p.code);
    return (
      <div key={p.id} className={tabs.code} data-ended={done || undefined}>
        <button type="button" className={tabs.cover} aria-label={t("Edit {code}", { code: p.code })} onClick={() => setEditing(p)} />
        <div className={tabs.ticket}><code>{p.code}</code><span>{offerLabel(p)}</span></div>
        <div className={tabs.what}>
          <b>{p.description || offerLabel(p)}</b>
          <div className={tabs.chips}>{rules.map((r) => (typeof r === "string" ? <span key={r} className={tabs.chip}>{r}</span> : <span key={r.text} className={tabs.chip} data-tone={r.tone}>{r.text}</span>))}</div>
        </div>
        <div className={tabs.used}>
          {Number(used?.discounted ?? 0) > 0 ? (
            <>
              <b>{formatMoneyCents(Number(used!.discounted))}</b>
              <span>{p.max_uses
                ? t("off in {count} of {max} uses", { count: n, max: p.max_uses })
                : t.plural(n, { one: "off in {count} use", other: "off in {count} uses" }, { count: n })}</span>
            </>
          ) : (
            <>
              <b>{done ? t("Never used") : n ? t.plural(n, { one: "{count} use", other: "{count} uses" }, { count: n }) : t("Not used yet")}</b>
              {p.max_uses && !done && <span>{t("{count} allowed", { count: p.max_uses })}</span>}
            </>
          )}
          {/* An ended code runs again from its dialog (a new end date, more uses); a paused one turns back on here. */}
          {done && <button type="button" className={cx(tabs.link, tabs.above)} onClick={() => setEditing(p)}>{t("Run it again")}</button>}
          {status.label === "Paused" && <button type="button" className={cx(tabs.link, tabs.above)} onClick={() => update.mutate({ id: p.id, active: true })}>{t("Turn back on")}</button>}
        </div>
        <span className={tabs.above}>
          <Menu
            triggerClassName="btn btn-sm btn-ghost btn-icon"
            label={t("Actions for {code}", { code: p.code })}
            title={p.code}
            items={[
              { label: t("Edit"), icon: "edit", kbd: "E", onSelect: () => setEditing(p) },
              link
                ? { label: t("Copy"), icon: "copy", items: [
                    { label: t("Code"), icon: "copy", kbd: "C", onSelect: () => copyText(p.code, t("Code copied")) },
                    { label: t("Booking link with this code"), icon: "link", kbd: "L", onSelect: () => copyText(link, t("Booking link copied")) },
                  ] }
                : { label: t("Copy code"), icon: "copy", kbd: "C", onSelect: () => copyText(p.code, t("Code copied")) },
              { label: p.active ? t("Pause") : t("Turn back on"), icon: p.active ? "pause" : "play", onSelect: () => update.mutate({ id: p.id, active: !p.active }) },
              { separator: true },
              { label: t("Delete"), icon: "trash", danger: true, onSelect: () => deleteCode(p) },
            ]}
          />
        </span>
      </div>
    );
  };

  return (
    <DetailColumns grouped>
      {codes.isPending ? <SectionSkeleton rows={3} /> : codes.error ? (
        <ErrorState compact error={codes.error} onRetry={() => codes.refetch()} />
      ) : !rows.length ? (
        <Section title={t("Promo codes")} action={newCode}>
          <EmptyState inline title={t("No promo codes yet")} action={<Button onClick={() => setEditing("new")}>{t("Create a promo code")}</Button>}>
            {t("Offer a percent or dollar amount off, like SPRING10 for 10% off spring cleanups")}
          </EmptyState>
        </Section>
      ) : (
        <>
          <div className={tabs.figs} role="group" aria-label={t("Promo codes so far")}>
            <div className={tabs.fig}><span className={tabs.figLabel}>{t("Times a code was used")}</span><span className={tabs.figValue}>{uses.toLocaleString()}</span></div>
            <div className={tabs.fig}><span className={tabs.figLabel}>{t("Taken off clients' bills")}</span><span className={tabs.figValue}>{formatMoneyCents(off)}</span></div>
            <div className={tabs.fig}><span className={tabs.figLabel}>{t("Codes clients can use now")}</span><span className={tabs.figValue}>{t("{usable} of {total}", { usable, total: rows.length })}</span></div>
          </div>
          <Section title={t("In use")} count={inUse.length || undefined} action={newCode}>
            {inUse.length ? <div className={tabs.codes}>{inUse.map(card)}</div> : <p className={tabs.note}>{t("No code is on right now.")}</p>}
          </Section>
          {paused.length > 0 && <Section title={t("Paused")} count={paused.length}><div className={tabs.codes}>{paused.map(card)}</div></Section>}
          {ended.length > 0 && <Section title={t("Ended")} count={ended.length}><div className={tabs.codes}>{ended.map(card)}</div></Section>}
        </>
      )}
      <Section title={t("Where clients enter a code")}>
        <div className={tabs.where}>
          <div><Icon name="fileText" size={20} /><span><b>{t("Your booking form")}</b>{t("As they ask for work online.")}</span></div>
          <div><Icon name="quote" size={20} /><span><b>{t("A quote")}</b>{t("When they open it to approve.")}</span></div>
          <div><Icon name="invoice" size={20} /><span><b>{t("An invoice")}</b>{t("Before they pay. You can also add one for them.")}</span></div>
        </div>
      </Section>
      {editing && <PromoDialog promo={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={refresh} />}
    </DetailColumns>
  );
}

function PromoDialog({ promo, onClose, onSaved }: { promo: Promo | null; onClose: () => void; onSaved: () => void }) {
  const session = useSession();
  const queryClient = useQueryClient();
  const [f, setF] = useState({
    code: promo?.code ?? "",
    kind: (promo?.kind ?? "percent") as "percent" | "amount",
    value: promo ? String(Number(promo.value)) : "",
    description: promo?.description ?? "",
    min_subtotal: promo && Number(promo.min_subtotal) > 0 ? String(Number(promo.min_subtotal)) : "",
    starts_on: promo?.starts_on ?? "",
    ends_on: promo?.ends_on ?? "",
    max_uses: promo?.max_uses ? String(promo.max_uses) : "",
    once_per_client: promo?.once_per_client ?? true,
    new_clients_only: promo?.new_clients_only ?? false,
    every_visit: promo?.every_visit ?? false,
  });
  const value = Number(f.value);
  const choices = repeatChoices(f.kind, f.value, session.company.currency);
  const codeOk = /^[A-Z0-9-]{3,24}$/.test(f.code);
  const valueError = f.value && (!(value > 0) || (f.kind === "percent" && value > 100)) ? (f.kind === "percent" ? t("Enter a percent between 1 and 100.") : t("Enter an amount more than $0.")) : null;
  const datesError = f.starts_on && f.ends_on && f.ends_on < f.starts_on ? t("The end date is before the start date.") : null;
  const save = useMutation({
    // Null: the question about jobs using it was closed without an answer, so nothing was saved.
    meta: { inline: true, success: (jobs: number | null) => (jobs === null ? null : jobs ? t("Promo code saved, and {jobs} changed too", { jobs: t.plural(jobs, { one: "{count} job", other: "{count} jobs" }, { count: jobs }) }) : promo ? t("Promo code saved") : t("Promo code created")) },
    mutationFn: async () => {
      if (!codeOk) throw new Error(t("Use 3 to 24 letters, numbers or dashes for the code."));
      if (!(value > 0) || valueError) throw new Error(f.kind === "percent" ? t("Enter a percent between 1 and 100.") : t("Enter an amount more than $0."));
      if (datesError) throw new Error(t("The end date is before the start date."));
      const row = {
        code: f.code,
        kind: f.kind,
        value: Math.round(value * 100) / 100,
        description: f.description.trim() || null,
        min_subtotal: Math.max(Number(f.min_subtotal) || 0, 0),
        starts_on: f.starts_on || null,
        ends_on: f.ends_on || null,
        max_uses: Number(f.max_uses) > 0 ? Math.round(Number(f.max_uses)) : null,
        once_per_client: f.new_clients_only || f.once_per_client,
        new_clients_only: f.new_clients_only,
        every_visit: f.every_visit,
      };
      // Jobs already using the code keep the rule they started with, unless the office says otherwise.
      // Both buttons save; closing the question (Escape, the X) saves nothing, as closing a confirm does.
      let alsoJobs = false;
      if (promo && f.every_visit !== promo.every_visit) {
        const using = unwrap(await supabase().rpc("promo_code_jobs", { p_promo: promo.id, p_every_visit: f.every_visit }));
        if (using > 0) {
          const one = using === 1;
          const choice = await choose({
            title: one ? t("Change the job already using {code} too?", { code: promo.code }) : t("Change the {count} jobs already using {code} too?", { count: using, code: promo.code }),
            body: f.every_visit
              ? one
                ? t("On that job it comes off the first invoice only. Change it too, and it comes off every visit from its next invoice.")
                : t("On those jobs it comes off the first invoice only. Change them too, and it comes off every visit from their next invoice.")
              : one
                ? t("On that job it comes off every visit. Change it too, and it comes off once: on its next invoice, unless an invoice has it already.")
                : t("On those jobs it comes off every visit. Change them too, and it comes off once: on their next invoice, unless an invoice has it already."),
            confirmLabel: one ? t("Change it too") : t("Change them too"),
            cancelLabel: t("Only new jobs"),
          });
          if (choice === null) return null;
          alsoJobs = choice;
        }
      }
      const result = promo
        ? await supabase().from("promo_codes").update(row).eq("id", promo.id)
        : await supabase().from("promo_codes").insert({ ...row, company_id: session.company.id });
      if (result.error?.code === "23505") throw new Error(t("You already have a code called {code}.", { code: f.code }));
      unwrap(result);
      return alsoJobs && promo ? unwrap(await supabase().rpc("set_promo_code_jobs", { p_promo: promo.id, p_every_visit: f.every_visit })) : 0;
    },
    onSuccess: (jobs) => {
      if (jobs === null) return;
      // Jobs changed too: their pages (the discount's note, the Contract's) and the Jobs list's price for a visit.
      if (jobs) {
        queryClient.invalidateQueries({ queryKey: ["job"] });
        queryClient.invalidateQueries({ queryKey: ["jobs", session.company.id] });
      }
      onSaved();
      onClose();
    },
  });
  return (
    <Dialog open onClose={onClose} title={promo ? t("Edit {code}", { code: promo.code }) : t("New promo code")}>
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
        <Field label={t("Code")} hint={t("What clients type in. Letters, numbers and dashes.")} error={f.code && !codeOk ? t("Use 3 to 24 letters, numbers or dashes.") : null}>
          <input className="input mono" value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, "") })} maxLength={24} placeholder={t("SPRING10")} required autoFocus />
        </Field>
        <div className="form-grid">
          <Field label={t("Discount")}>
            <div className="segmented" role="group" aria-label={t("Discount type")}>
              <button type="button" aria-pressed={f.kind === "percent"} onClick={() => setF({ ...f, kind: "percent" })}>{t("Percent off")}</button>
              <button type="button" aria-pressed={f.kind === "amount"} onClick={() => setF({ ...f, kind: "amount" })}>{t("Dollars off")}</button>
            </div>
          </Field>
          <Field label={f.kind === "percent" ? t("Percent") : t("Amount")} error={valueError}>
            <span className="input-group">
              {f.kind === "amount" && <span className="addon">{currencySymbol()}</span>}
              <DecimalInput className="input" style={f.kind === "amount" ? { paddingLeft: 22 } : undefined} inputMode="decimal" value={f.value} onChange={(e) => setF({ ...f, value: e.target.value.replace(/[^0-9.]/g, "") })} placeholder={f.kind === "percent" ? "10" : "50.00"} required />
              {f.kind === "percent" && <span className="addon addon-right">%</span>}
            </span>
          </Field>
        </div>
        <Field label={t("What clients see")} optional hint={t("Shown next to the discount, like “Spring cleanup special”.")}>
          <input className="input" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} maxLength={120} />
        </Field>
        <div className="form-grid">
          <Field label={t("Starts")} optional><input className="input" type="date" value={f.starts_on} onChange={(e) => setF({ ...f, starts_on: e.target.value })} /></Field>
          <Field label={t("Ends")} optional error={datesError}><input className="input" type="date" value={f.ends_on} min={f.starts_on || undefined} onChange={(e) => setF({ ...f, ends_on: e.target.value })} /></Field>
          <Field label={t("Minimum order")} optional>
            <span className="input-group"><span className="addon">{currencySymbol()}</span><DecimalInput className="input" style={{ paddingLeft: 22 }} inputMode="decimal" value={f.min_subtotal} onChange={(e) => setF({ ...f, min_subtotal: e.target.value.replace(/[^0-9.]/g, "") })} placeholder="0" /></span>
          </Field>
          <Field label={t("Total uses allowed")} optional hint={t("Leave empty for no limit.")}>
            <NumberInput className="input" min={1} value={f.max_uses} onChange={(e) => setF({ ...f, max_uses: e.target.value })} />
          </Field>
        </div>
        <div className="stack-sm">
          <label className="switch-row">
            <input type="checkbox" className="switch" checked={f.once_per_client || f.new_clients_only} disabled={f.new_clients_only} onChange={(e) => setF({ ...f, once_per_client: e.target.checked })} />
            {t("Each client can use it once")}
          </label>
          <label className="switch-row">
            <input type="checkbox" className="switch" checked={f.new_clients_only} onChange={(e) => setF({ ...f, new_clients_only: e.target.checked })} />
            {t("New customers only")}
          </label>
          <label className="switch-row">
            <input type="checkbox" className="switch" checked={f.every_visit} aria-describedby="promo-every-visit" onChange={(e) => setF({ ...f, every_visit: e.target.checked })} />
            {t("Take it off every visit of recurring work")}
          </label>
          {/* Both choices, whichever way the switch is, with the code's own value. */}
          <span id="promo-every-visit" className="muted small" style={{ display: "grid", gap: 2 }}>
            <span><strong>{t("Off:")}</strong> {choices.once}</span>
            <span><strong>{t("On:")}</strong> {choices.everyVisit}</span>
            {promo && <span>{t("If jobs already use the code, saving a change asks whether to change them too.")}</span>}
          </span>
        </div>
        <FormError error={save.error} />
        <div className="form-actions">
          <FormChecks />
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" variant="primary" loading={save.isPending}>{promo ? t("Save") : t("Create code")}</Button>
        </div>
      </form>
    </Dialog>
  );
}
