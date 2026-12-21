/** Checklist templates crews fill in on a visit: inspections, safety steps, sign-offs, each step able to open the guide for how it's done. */
import { checklistItemKey as slug, MAX_CHECKLIST_ITEMS, normalizeChecklist } from "@crewtavo/core/forms";
import { isPavingWork, PAVING_WORK, PAVING_WORK_IDS, pavingWorkLabel, type PavingWork } from "@crewtavo/core/paving";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { featureOn } from "@/components/shell/nav";
import { Button, useJustDone } from "@/components/ui/Button";
import { confirm } from "@/components/ui/Confirm";
import { Field, FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { Menu } from "@/components/ui/Menu";
import { Section } from "@/components/ui/Section";
import { Loading, SectionSkeleton } from "@/components/ui/Skeleton";
import { EmptyState, ErrorState } from "@/components/ui/States";
import { supabase, unwrap } from "@/lib/api";
import { useListAnimation } from "@/lib/motion";
import { useSession } from "@/lib/session";
import { undoable } from "@/lib/undo";
import { useSopIndex } from "../kb/kbData";
import { SaveBar, SettingsActions, SwitchRow, unsavedCount, usePagePart } from "./SettingsKit";
import styles from "./settings.module.css";
import { Select } from "@/components/ui/Select";
import { msg, t } from "@/lib/i18n";

interface Item {
  key: string;
  label: string;
  type: "check" | "number" | "text" | "choice" | "photo" | "signature";
  required: boolean;
  options?: string[];
  /** The guide crews open from the item on the visit. */
  sop_page_id?: string;
}
interface Template {
  id: string;
  name: string;
  items: Item[];
  active: boolean;
  /** Its finished answers show on the client's past visit and print on the job's invoice. */
  show_to_client: boolean;
  /** The price list items it goes with: it comes up by itself on jobs with any of them. None: any job. */
  service_ids: string[];
  /** It comes up by itself on every job. */
  every_job: boolean;
  /** The kinds of paving calculator work it goes with (PAVING_WORK): jobs priced there have no price list item. */
  work: string[];
}
interface Service { id: string; name: string; category: string | null; active: boolean }

const TYPES: Array<[Item["type"], string]> = [["check", msg("Checkbox")], ["text", msg("Text")], ["number", msg("Number")], ["choice", msg("Choice")], ["photo", msg("Photo")], ["signature", msg("Signature")]];

export function ChecklistSettings() {
  const session = useSession();
  const queryClient = useQueryClient();
  const [selected, setSelected] = useState<string | null>(null);
  // Whether the checklist open has changes not saved: another one (or a new one) asks first.
  const editing = useRef(false);
  const onDirty = useCallback((dirty: boolean) => {
    editing.current = dirty;
  }, []);
  const leaveEditor = async () =>
    !editing.current || confirm({ title: t("Leave without saving?"), body: t("Your changes to this checklist will be lost."), confirmLabel: t("Leave"), cancelLabel: t("Stay"), danger: true });
  const open = async (id: string) => {
    if (id !== selected && (await leaveEditor())) setSelected(id);
  };
  const startNew = async () => {
    if (await leaveEditor()) create.mutate();
  };
  const listRef = useListAnimation<HTMLUListElement>();
  const key = ["checklist-templates", session.company.id];
  const templates = useQuery({
    queryKey: key,
    queryFn: async () =>
      unwrap(await supabase().from("checklist_templates").select("id, name, items, active, show_to_client, every_job, work, services:checklist_template_services(service_id)").eq("company_id", session.company.id).order("name")).map(
        ({ services, ...row }) => ({ ...row, service_ids: services.map((s) => s.service_id) }) as unknown as Template,
      ),
  });
  const services = useQuery({
    queryKey: ["services", session.company.id, "checklists"],
    queryFn: async () => unwrap(await supabase().from("services").select("id, name, category, active").eq("company_id", session.company.id).order("sort").order("name")) as Service[],
  });
  useEffect(() => {
    if (!selected && templates.data?.length) setSelected(templates.data[0].id);
  }, [templates.data, selected]);
  const create = useMutation({
    meta: { success: t("Checklist created") },
    mutationFn: async () => unwrap(await supabase().from("checklist_templates").insert({ company_id: session.company.id, name: t("New checklist"), items: [{ key: "done", label: t("Work completed as described"), type: "check", required: true }] as never }).select("id").single()),
    onSuccess: (row) => {
      queryClient.invalidateQueries({ queryKey: key });
      setSelected(row.id);
    },
  });
  const remove = useMutation({
    meta: { inline: true },
    mutationFn: async (id: string) => unwrap(await supabase().from("checklist_templates").delete().eq("id", id)),
    onSettled: () => queryClient.invalidateQueries({ queryKey: key }),
  });
  // Gone at once, with Undo; deleted for real once the toast leaves. Checklists filled in on visits are kept either way.
  const deleteTemplate = (template: Template) =>
    undoable({
      title: t("Checklist deleted"),
      hide: () => {
        void queryClient.cancelQueries({ queryKey: key });
        queryClient.setQueryData<Template[]>(key, (rows) => rows?.filter((r) => r.id !== template.id));
        setSelected(null);
      },
      restore: () => {
        queryClient.setQueryData<Template[]>(key, (rows) => (rows && !rows.some((r) => r.id === template.id) ? [...rows, template].sort((a, b) => a.name.localeCompare(b.name)) : rows));
        setSelected(template.id);
      },
      commit: () => remove.mutateAsync(template.id),
    });

  if (templates.isPending) return <Loading><div className={styles.checklists}><SectionSkeleton rows={3} /><SectionSkeleton rows={6} /></div></Loading>;
  if (templates.error) return <ErrorState error={templates.error} onRetry={() => templates.refetch()} />;
  const current = templates.data?.find((row) => row.id === selected) ?? null;

  return (
    <>
      <SettingsActions><Button icon="plus" loading={create.isPending} onClick={() => void startNew()}>{t("New checklist")}</Button></SettingsActions>
      {!templates.data?.length ? (
        <EmptyState inline title={t("No checklists yet")} action={<Button onClick={() => create.mutate()}>{t("Make your first checklist")}</Button>} />
      ) : (
        <div className={styles.checklists}>
          <nav className={styles.templates} aria-label={t("Checklists")}>
            <ul role="list" ref={listRef}>
              {templates.data.map((tpl) => (
                <li key={tpl.id}>
                  <button type="button" className={styles.template} aria-current={tpl.id === selected ? "true" : undefined} onClick={() => void open(tpl.id)}>
                    <span className={styles.templateName}>{tpl.name}</span>
                    <span className={styles.templateMeta}>{[
                      t.plural(tpl.items.length, { one: "{count} item", other: "{count} items" }, { context: "checklist" }),
                      !tpl.active && t("hidden", { context: "checklist" }),
                      tpl.every_job && t("every job"),
                    ].filter(Boolean).join(" · ")}</span>
                    {/* On a phone the one being edited is ticked, as a phone's list of choices has it. */}
                    {tpl.id === selected && <span className={styles.templateCheck} aria-hidden="true"><Icon name="check" size={18} /></span>}
                  </button>
                </li>
              ))}
            </ul>
          </nav>
          <div className={styles.editor}>{current ? <TemplateEditor key={current.id} template={current} services={services.data ?? []} onDelete={() => deleteTemplate(current)} onDirty={onDirty} /> : null}</div>
        </div>
      )}
    </>
  );
}

function TemplateEditor({ template, services, onDelete, onDirty }: { template: Template; services: Service[]; onDelete: () => void; onDirty: (dirty: boolean) => void }) {
  const session = useSession();
  const queryClient = useQueryClient();
  const [tpl, setTpl] = useState(template);
  // What's saved: the checklist as it opened, then as each save tidied it (names and options trimmed),
  // so the page's save bar goes away once it's saved.
  const [was, setWas] = useState(template);
  const itemsRef = useListAnimation<HTMLOListElement>();
  const count = unsavedCount(tpl, was);
  const dirty = count > 0;
  useEffect(() => {
    onDirty(dirty);
  }, [dirty, onDirty]);
  useEffect(() => () => onDirty(false), [onDirty]);
  const save = useMutation({
    meta: { inline: true },
    mutationFn: async () => {
      // Checked and tidied the way an AI assistant's are too (packages/core/src/forms.ts).
      const clean = normalizeChecklist(tpl);
      unwrap(await supabase().from("checklist_templates").update({ ...clean, items: clean.items as never, active: tpl.active, show_to_client: tpl.show_to_client, every_job: tpl.every_job, work: tpl.work }).eq("id", tpl.id));
      unwrap(await supabase().rpc("set_checklist_services", { p_template: tpl.id, p_services: tpl.service_ids }));
      return { ...tpl, ...clean } as Template;
    },
    onSuccess: (kept) => {
      setTpl(kept);
      setWas(kept);
      void queryClient.invalidateQueries({ queryKey: ["checklist-templates", session.company.id] });
    },
  });
  const saved = useJustDone(save);
  const bar = usePagePart({
    count,
    save: () => save.mutateAsync(),
    discard: () => {
      setTpl(was);
      save.reset();
    },
  });
  const guides = useSopIndex();
  const setItem = (i: number, patch: Partial<Item>) => setTpl({ ...tpl, items: tpl.items.map((item, j) => (j === i ? { ...item, ...patch } : item)) });
  const move = (i: number, dir: -1 | 1) => {
    const items = [...tpl.items];
    [items[i], items[i + dir]] = [items[i + dir], items[i]];
    setTpl({ ...tpl, items });
  };

  return (
    <div className="settings-body">
      <div className={styles.nameRow}>
        <Field label={t("Checklist name")}><input className="input" value={tpl.name} maxLength={120} onChange={(e) => setTpl({ ...tpl, name: e.target.value })} /></Field>
        <Menu label={t("More for {name}", { name: template.name })} title={template.name} items={[{ label: t("Delete checklist"), icon: "trash", danger: true, onSelect: onDelete }]} />
      </div>
      <Section level={3} title={t("When it comes up")}>
        <div className="set-rows">
          <SwitchRow label={t("Use on every job")} hint={t("It comes up by itself on every visit, whatever the job has on it.")} checked={tpl.every_job} onChange={(on) => setTpl({ ...tpl, every_job: on })} />
        </div>
        {!tpl.every_job && (
          <div className={styles.services}>
            <ServicesPicker
              value={tpl.service_ids}
              services={services}
              onChange={(service_ids) => setTpl({ ...tpl, service_ids })}
              work={tpl.work.filter(isPavingWork)}
              calculator={featureOn(session.company.settings, "paving_app")}
              onWork={(work) => setTpl({ ...tpl, work })}
            />
          </div>
        )}
      </Section>
      <Section level={3} title={t("Who sees it")}>
        <div className="set-rows">
          <SwitchRow label={t("Crews can use this checklist")} checked={tpl.active} onChange={(on) => setTpl({ ...tpl, active: on })} />
          <SwitchRow label={t("Show to client")} hint={t("Finished answers show on their past visit in the Client Hub and print on the invoice. Photos aren't included.")} checked={tpl.show_to_client} onChange={(on) => setTpl({ ...tpl, show_to_client: on })} />
        </div>
      </Section>
      <Section level={3} title={t("Items")} count={tpl.items.length} action={<button type="button" disabled={tpl.items.length >= MAX_CHECKLIST_ITEMS} onClick={() => setTpl({ ...tpl, items: [...tpl.items, { key: slug(`item ${tpl.items.length + 1}`, tpl.items.map((x) => x.key)), label: "", type: "check", required: false }] })}><Icon name="plus" size={14} />{t("Add item")}</button>}>
        <ol className={styles.items} ref={itemsRef}>
          {tpl.items.map((item, i) => (
            <li key={item.key} className={styles.item}>
              <span className={styles.itemNumber} aria-hidden="true">{i + 1}</span>
              <div className={styles.itemMain}>
                <input className="input input-sm" value={item.label} maxLength={200} placeholder={t("What should the crew check or record?")} onChange={(e) => setItem(i, { label: e.target.value })} aria-label={t("Item {number}", { number: i + 1 })} />
                <Select className="select input-sm" value={item.type} onChange={(e) => setItem(i, { type: e.target.value as Item["type"], options: e.target.value === "choice" ? item.options ?? [t("Yes"), t("No")] : undefined })} aria-label={t("Item type")}>
                  {TYPES.map(([v, l]) => <option key={v} value={v}>{t(l)}</option>)}
                </Select>
              </div>
              <div className={styles.itemMore}>
                <label className="checkbox small"><input type="checkbox" checked={item.required} onChange={(e) => setItem(i, { required: e.target.checked })} />{t("Required", { context: "item" })}</label>
                {item.type === "choice" && <input className="input input-sm grow" value={(item.options ?? []).join(", ")} placeholder={t("Options, separated by commas")} onChange={(e) => setItem(i, { options: e.target.value.split(",").map((o) => o.trim()) })} aria-label={t("Options")} />}
                <Select className={`select input-sm ${styles.guide}`} value={item.sop_page_id ?? ""} onChange={(e) => setItem(i, { sop_page_id: e.target.value || undefined })} aria-label={t("Guide for this item")} title={t("Crews open this guide from the item on their visit")}>
                  <option value="">{t("No guide")}</option>
                  {(guides.data?.pages ?? []).map((g) => <option key={g.id} value={g.id}>{g.status === "draft" ? t("{title} (draft: crews can't see it)", { title: g.title }) : g.title}</option>)}
                  {item.sop_page_id && guides.data && !guides.data.pages.some((g) => g.id === item.sop_page_id) && <option value={item.sop_page_id}>{t("A deleted guide")}</option>}
                </Select>
                <span className="grow" />
                <Button size="sm" variant="ghost" icon="chevronUp" aria-label={t("Move up")} disabled={i === 0} onClick={() => move(i, -1)} />
                <Button size="sm" variant="ghost" icon="chevronDown" aria-label={t("Move down")} disabled={i === tpl.items.length - 1} onClick={() => move(i, 1)} />
                <Button size="sm" variant="ghost" icon="trash" aria-label={t("Remove item")} onClick={() => setTpl({ ...tpl, items: tpl.items.filter((_, j) => j !== i) })} />
              </div>
            </li>
          ))}
        </ol>
        {!tpl.items.length && <EmptyState inline title={t("No items yet")} />}
      </Section>
      <FormError error={save.error} />
      {!bar && (
        <SaveBar note={dirty ? t("Unsaved changes") : null}>
          <Button variant="primary" loading={save.isPending} done={saved} disabled={!dirty && !saved} onClick={() => save.mutate()}>{t("Save checklist")}</Button>
          {dirty && <Button variant="ghost" onClick={() => setTpl(was)}>{t("Discard changes")}</Button>}
        </SaveBar>
      )}
    </div>
  );
}

/** A kind of paving calculator work as the list's value, told apart from a price list item's id. */
const KIND = "calculator:";

/**
 * "Use on jobs with": the price list items a checklist goes with, each removable, and a list to add
 * more. With Paving installed the list also has the kinds of work on jobs priced with the paving
 * calculator (`work`), which have no price list item to go by.
 */
function ServicesPicker({ value, services, onChange, work, calculator, onWork }: { value: string[]; services: Service[]; onChange: (ids: string[]) => void; work: PavingWork[]; calculator: boolean; onWork: (work: PavingWork[]) => void }) {
  const chosen = value.map((id) => services.find((s) => s.id === id)).filter((s): s is Service => Boolean(s));
  const addable = services.filter((s) => s.active && !value.includes(s.id));
  const categories = [...new Set(addable.map((s) => s.category?.trim() || t("Other")))];
  const kinds = calculator || work.length ? PAVING_WORK_IDS.filter((w) => !work.includes(w)) : [];
  const add = (picked: string) => {
    const kind = picked.startsWith(KIND) ? picked.slice(KIND.length) : null;
    if (isPavingWork(kind)) onWork([...work, kind]);
    else if (picked) onChange([...value, picked]);
  };
  return (
    <Field label={t("Use on jobs with")} optional hint={value.length || work.length ? t("It comes up by itself on visits for jobs with any of these.") : t("With none, crews can pick it on any job.")}>
      {chosen.length + work.length > 0 && (
        <div className={`row wrap ${styles.tags}`}>
          {chosen.map((s) => (
            <span key={s.id} className="tag">
              {s.name}
              <button type="button" aria-label={t("Remove {name}", { name: s.name, context: "service" })} onClick={() => onChange(value.filter((id) => id !== s.id))}><Icon name="x" size={12} bold /></button>
            </span>
          ))}
          {work.map((w) => (
            <span key={w} className="tag">
              {t(pavingWorkLabel(w))}
              <button type="button" aria-label={t("Remove {name}", { name: t(pavingWorkLabel(w)), context: "service" })} onClick={() => onWork(work.filter((x) => x !== w))}><Icon name="x" size={12} bold /></button>
            </span>
          ))}
        </div>
      )}
      <Select className="select" value="" disabled={!addable.length && !kinds.length} onChange={(e) => add(e.target.value)}>
        <option value="">{services.length ? t("Add from your price list…") : t("Your price list is empty")}</option>
        {kinds.length > 0 && (
          <optgroup label={t("Priced with the paving calculator")}>
            {kinds.map((w) => <option key={w} value={`${KIND}${w}`}>{t(PAVING_WORK[w])}</option>)}
          </optgroup>
        )}
        {categories.map((c) => (
          <optgroup key={c} label={c}>
            {addable.filter((s) => (s.category?.trim() || t("Other")) === c).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </optgroup>
        ))}
      </Select>
    </Field>
  );
}
