/**
 * Settings → Custom fields: the business's own fields on clients, properties, jobs, quotes and
 * invoices, like a gate code or a permit number, in the order they show. A quote's and an invoice's
 * can print on the PDF and show on the Client Hub. A field that's no longer wanted is archived: its
 * values stay on each record, out of sight, until it's restored. Values are filled in on each record
 * (features/customFields); core customFields.ts has the rules.
 */
import { CUSTOM_FIELD_LIMITS, customFieldKey, type CustomFieldRecord, type CustomFieldType } from "@crewtavo/core/customFields";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Field, FormChecks, FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { Menu } from "@/components/ui/Menu";
import { FilterTabs } from "@/components/ui/Toolbar";
import { RelatedRow, Section } from "@/components/ui/Section";
import { Loading, SectionSkeleton } from "@/components/ui/Skeleton";
import { EmptyState, ErrorState } from "@/components/ui/States";
import { supabase, unwrap } from "@/lib/api";
import { can, hasRole, useSession } from "@/lib/session";
import { customFieldsKey, customFieldsQuery, type CustomFieldRow } from "../customFields/CustomFields";
import { moveSection, nextSort } from "./ContractSettings";
import { SettingsActions } from "./SettingsKit";
import { Select } from "@/components/ui/Select";
import { msg, t } from "@/lib/i18n";

const RECORDS: Array<[CustomFieldRecord, string]> = [["client", msg("Clients")], ["property", msg("Properties")], ["job", msg("Jobs")], ["quote", msg("Quotes")], ["invoice", msg("Invoices")]];
const TYPES: Array<[CustomFieldType, string]> = [["text", msg("Text")], ["number", msg("Number")], ["date", msg("Date")], ["choice", msg("Choice")], ["yes_no", msg("Yes or no")]];
const typeLabel = (type: string) => TYPES.find(([t]) => t === type)?.[1] ?? type;
/** Only quotes and invoices have a PDF and a Client Hub page. */
const sentToClients = (record: string) => record === "quote" || record === "invoice";

export function CustomFieldSettings() {
  const session = useSession();
  const canEdit = hasRole(session, "admin", "office") && can(session, "settings");
  const queryClient = useQueryClient();
  const [record, setRecord] = useState<CustomFieldRecord>("client");
  const [editing, setEditing] = useState<CustomFieldRow | "new" | null>(null);
  const fields = useQuery(customFieldsQuery(session.company.id));
  const refresh = () => queryClient.invalidateQueries({ queryKey: customFieldsKey(session.company.id) });
  const move = useMutation({
    meta: { inline: true },
    mutationFn: async (changes: Array<{ id: string; sort: number }>) =>
      Promise.all(changes.map(async (c) => unwrap(await supabase().from("custom_field_definitions").update({ sort: c.sort }).eq("id", c.id)))),
    onSettled: refresh,
  });
  const archive = useMutation({
    meta: { success: (_: unknown, v: { archived: boolean }) => (v.archived ? t("Field archived") : t("Field restored")) },
    mutationFn: async ({ id, archived }: { id: string; archived: boolean }) =>
      unwrap(await supabase().from("custom_field_definitions").update({ archived_at: archived ? new Date().toISOString() : null }).eq("id", id)),
    onSettled: refresh,
  });

  if (fields.isPending) return <Loading label={t("Loading your custom fields")}><SectionSkeleton rows={4} /></Loading>;
  if (fields.error) return <ErrorState error={fields.error} onRetry={() => fields.refetch()} />;
  const rows = fields.data.filter((f) => f.record_type === record);
  const active = rows.filter((f) => !f.archived_at);
  const archived = rows.filter((f) => f.archived_at);
  const noun = t(RECORDS.find(([r]) => r === record)![1]).toLowerCase();
  const moveRow = (id: string, by: -1 | 1) => {
    const changes = moveSection(active, id, by);
    if (changes.length && !move.isPending) move.mutate(changes);
  };

  const counts = Object.fromEntries(RECORDS.map(([r]) => [r, fields.data.filter((f) => f.record_type === r && !f.archived_at).length]));

  return (
    <>
      {canEdit && <SettingsActions><Button variant="primary" icon="plus" onClick={() => setEditing("new")}>{t("Add a field")}</Button></SettingsActions>}
      {!canEdit && (
        <div className="callout callout-info">
          <Icon name="lock" size={16} />
          <div className="grow">{t("Only people in the office who manage Settings can change these.")}</div>
        </div>
      )}
      <FilterTabs label={t("Fields on")} value={record} onChange={setRecord} options={RECORDS.map(([r, label]) => ({ value: r, label: t(label), count: counts[r] || undefined }))} />
      <Section level={3} title={t("Fields on {records}", { records: noun })} count={active.length || undefined}>
        {active.length ? (
          <ul className="rel" role="list">
            {active.map((f, i) => (
              <RelatedRow
                key={f.id}
                onClick={canEdit ? () => setEditing(f) : undefined}
                title={f.label}
                sub={[
                  f.type === "choice" ? t("{type}: {choices}", { type: t(typeLabel(f.type)), choices: f.choices.join(", ") }) : t(typeLabel(f.type)),
                  f.show_on_pdf && t("On the PDF"),
                  f.show_in_portal && t("On the Client Hub"),
                ]}
                actions={canEdit && (
                  <>
                    <Button size="sm" variant="ghost" icon="chevronUp" aria-label={t("Move {label} up", { label: f.label })} disabled={i === 0 || move.isPending} onClick={() => moveRow(f.id, -1)} />
                    <Button size="sm" variant="ghost" icon="chevronDown" aria-label={t("Move {label} down", { label: f.label })} disabled={i === active.length - 1 || move.isPending} onClick={() => moveRow(f.id, 1)} />
                    <Menu
                      label={t("More for {name}", { name: f.label })}
                      title={f.label}
                      triggerClassName="btn btn-sm btn-ghost btn-icon"
                      items={[
                        { label: t("Edit field"), icon: "edit", kbd: "E", onSelect: () => setEditing(f) },
                        { separator: true },
                        { label: t("Archive field"), icon: "archive", onSelect: () => archive.mutate({ id: f.id, archived: true }) },
                      ]}
                    />
                  </>
                )}
              />
            ))}
          </ul>
        ) : (
          <EmptyState inline title={t("No fields on {records} yet", { records: noun })} action={canEdit ? <Button onClick={() => setEditing("new")}>{t("Add a field")}</Button> : undefined} />
        )}
      </Section>
      {archived.length > 0 && (
        <Section level={3} title={t("Archived")} count={archived.length}>
          <p className="set-note">{t("Their values stay on each record, hidden. Restore one to show them again.")}</p>
          <ul className="rel" role="list">
            {archived.map((f) => (
              <RelatedRow
                key={f.id}
                title={f.label}
                sub={t(typeLabel(f.type))}
                actions={canEdit && <Button size="sm" icon="undo" loading={archive.isPending && archive.variables?.id === f.id} onClick={() => archive.mutate({ id: f.id, archived: false })}>{t("Restore")}</Button>}
              />
            ))}
          </ul>
        </Section>
      )}
      {editing && <FieldDialog record={record} field={editing === "new" ? null : editing} others={rows} onClose={() => setEditing(null)} onSaved={refresh} />}
    </>
  );
}

/** Add a field to a kind of record, or change one. Its key comes from its first label and never changes, so its values stay put. */
function FieldDialog({ record, field, others, onClose, onSaved }: { record: CustomFieldRecord; field: CustomFieldRow | null; others: readonly CustomFieldRow[]; onClose: () => void; onSaved: () => void }) {
  const { company } = useSession();
  const [f, setF] = useState({
    label: field?.label ?? "",
    type: (field?.type ?? "text") as CustomFieldType,
    choices: field?.choices.join(", ") ?? "",
    show_on_pdf: field?.show_on_pdf ?? false,
    show_in_portal: field?.show_in_portal ?? false,
  });
  const sent = sentToClients(record);
  const save = useMutation({
    meta: { inline: true, success: field ? t("Field saved") : t("Field added") },
    mutationFn: async () => {
      const label = f.label.trim();
      // Two with one name would be confusing, and an import fills the first.
      if (others.some((o) => o.id !== field?.id && !o.archived_at && o.label.trim().toLowerCase() === label.toLowerCase())) throw new Error(t("There's already a field with that name."));
      const choices = [...new Set(f.choices.split(",").map((c) => c.trim().slice(0, CUSTOM_FIELD_LIMITS.choice)).filter(Boolean))].slice(0, CUSTOM_FIELD_LIMITS.choices);
      if (f.type === "choice" && !choices.length) throw new Error(t("Add the choices, separated by commas."));
      const row = { label, type: f.type, choices: f.type === "choice" ? choices : [], show_on_pdf: sent && f.show_on_pdf, show_in_portal: sent && f.show_in_portal };
      if (field) unwrap(await supabase().from("custom_field_definitions").update(row).eq("id", field.id));
      else unwrap(await supabase().from("custom_field_definitions").insert({ ...row, company_id: company.id, record_type: record, key: customFieldKey(label, others.map((o) => o.key)), sort: nextSort(others) }));
    },
    onSuccess: () => {
      onSaved();
      onClose();
    },
  });
  return (
    <Dialog open onClose={onClose} title={field ? t("Edit field") : t("Add a field")}>
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
        <Field label={t("Name")}><input className="input" value={f.label} onChange={(e) => setF({ ...f, label: e.target.value.trimStart() })} required maxLength={CUSTOM_FIELD_LIMITS.label} placeholder={t("Gate code")} /></Field>
        <Field label={t("Type")} hint={field && f.type !== field.type ? t("Values already filled in keep what was typed.") : undefined}>
          <Select className="select" value={f.type} onChange={(e) => setF({ ...f, type: e.target.value as CustomFieldType })}>
            {TYPES.map(([type, label]) => <option key={type} value={type}>{t(label)}</option>)}
          </Select>
        </Field>
        {f.type === "choice" && <Field label={t("Choices")} hint={t("Separated by commas.")}><input className="input" value={f.choices} onChange={(e) => setF({ ...f, choices: e.target.value })} placeholder={t("Heat pump, Furnace, Boiler")} required /></Field>}
        {sent && (
          <>
            <label className="switch-row"><input type="checkbox" className="switch" checked={f.show_on_pdf} onChange={(e) => setF({ ...f, show_on_pdf: e.target.checked })} />{t("Print it on the PDF")}</label>
            <label className="switch-row"><input type="checkbox" className="switch" checked={f.show_in_portal} onChange={(e) => setF({ ...f, show_in_portal: e.target.checked })} />{t("Show it on the Client Hub")}</label>
          </>
        )}
        <FormError error={save.error} />
        <div className="form-actions">
          <FormChecks />
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" variant="primary" loading={save.isPending}>{field ? t("Save field") : t("Add field")}</Button>
        </div>
      </form>
    </Dialog>
  );
}
