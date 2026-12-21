/**
 * Settings → AI assistants: Tavo's skills, slash commands, scheduled prompts and memory. Skills are open SKILL.md text — the
 * five Crewtavo ships with, company ones owners and admins write or import, and each person's own —
 * and commands are short prompt templates with a plan/helper switch. Both are material Tavo may read,
 * never permissions, as the database policies enforce.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { addDays, localDate, zonedTimeToUtc } from "@crewtavo/core/time";
import { useRef, useState, type FormEvent } from "react";
import { BUILT_IN_SKILLS } from "@crewtavo/core/assistantSkills";
import { MEMORY_CHARS, memoryOn } from "@crewtavo/core/assistantChat";
import { Button, cx } from "@/components/ui/Button";
import { confirm } from "@/components/ui/Confirm";
import { Dialog } from "@/components/ui/Dialog";
import { Field, FormError } from "@/components/ui/Field";
import { Icon, type IconName } from "@/components/ui/Icon";
import { Section } from "@/components/ui/Section";
import { EmptyState } from "@/components/ui/States";
import { api, supabase, unwrap } from "@/lib/api";
import { errorMessage } from "@/lib/errors";
import { mergeSettings } from "@/lib/companySettings";
import { can, hasRole, useSession } from "@/lib/session";
import { toast } from "@/lib/toast";
import { t } from "@/lib/i18n";
import { SwitchRow } from "./SettingsKit";
import styles from "./settings.module.css";

interface SkillRow {
  id: string;
  key: string;
  name: string;
  description: string;
  body: string;
  personal: boolean;
  enabled: boolean;
  only_when_asked: boolean;
  source?: { kind?: string; url?: string; check_url?: string; sha256?: string } | null;
}

interface CommandRow {
  id: string;
  name: string;
  description: string;
  template: string;
  personal: boolean;
  enabled: boolean;
  plan: boolean;
  helper: boolean;
}

const SKILL_ICONS: Record<string, IconName> = { website: "globe", print: "printer", "social-email": "megaphone", spreadsheet: "fileXls", brand: "palette" };
const skillKey = (raw: string) => raw.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);

function useSkillRows() {
  const { company } = useSession();
  return useQuery({
    queryKey: ["assistant", company.id, "skill-rows"],
    queryFn: async () =>
      unwrap(
        await supabase()
          .from("assistant_skills")
          .select("id, key, name, description, body, personal, enabled, only_when_asked, source")
          .eq("company_id", company.id)
          .order("personal")
          .order("name"),
      ) as SkillRow[],
  });
}

function useCommandRows() {
  const { company } = useSession();
  return useQuery({
    queryKey: ["assistant", company.id, "command-rows"],
    queryFn: async () =>
      unwrap(
        await supabase()
          .from("assistant_commands")
          .select("id, name, description, template, personal, enabled, plan, helper")
          .eq("company_id", company.id)
          .order("personal")
          .order("name"),
      ) as CommandRow[],
  });
}

/** The skills list: built-ins first like the handoff, then company and personal rows. */
export function AssistantSkillsSettings() {
  const session = useSession();
  const queryClient = useQueryClient();
  const rows = useSkillRows();
  const admin = hasRole(session, "admin");
  const [editing, setEditing] = useState<SkillRow | "new" | null>(null);
  const [importing, setImporting] = useState<true | string | null>(null);
  const skillsSettings = (((session.company.settings ?? {}) as { assistants?: { skills?: Record<string, { enabled?: boolean; only_when_asked?: boolean }> } }).assistants?.skills ?? {});
  const invalidate = async () => {
    await queryClient.invalidateQueries({ queryKey: ["assistant", session.company.id] });
  };
  const builtIn = useMutation({
    mutationFn: async ({ key, patch }: { key: string; patch: { enabled?: boolean; only_when_asked?: boolean } }) => {
      const next = { ...skillsSettings, [key]: { ...skillsSettings[key], ...patch } };
      await mergeSettings(session.company.id, { assistants: { skills: next } });
    },
    onSuccess: async () => {
      await session.refresh();
      await invalidate();
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const saveRow = useMutation({
    mutationFn: async ({ id, patch }: { id: string; patch: Partial<Pick<SkillRow, "enabled" | "only_when_asked">> }) => {
      const result = await supabase().from("assistant_skills").update(patch).eq("id", id);
      if (result.error) throw result.error;
    },
    onSuccess: invalidate,
    onError: (error: Error) => toast.error(error.message),
  });
  const remove = useMutation({
    mutationFn: async (row: SkillRow) => {
      const result = await supabase().from("assistant_skills").delete().eq("id", row.id);
      if (result.error) throw result.error;
    },
    onSuccess: async (_data, row) => {
      toast.success(t("{name} was removed", { name: row.name }));
      await invalidate();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  if (!session.config?.features?.tavoBeta) return null;
  const companyRows = (rows.data ?? []).filter((row) => !row.personal);
  const personalRows = (rows.data ?? []).filter((row) => row.personal);
  const rowEnd = (row: SkillRow) => {
    const canChange = row.personal || admin;
    return (
      <>
        {row.only_when_asked && <span className={styles.onlyAsked}>{t("Only when asked")}</span>}
        <input
          type="checkbox"
          className="switch"
          checked={row.enabled}
          disabled={!canChange || saveRow.isPending}
          aria-label={t("Use {name}", { name: row.name })}
          onChange={(e) => saveRow.mutate({ id: row.id, patch: { enabled: e.target.checked } })}
        />
        {row.source?.kind === "github" && row.source.check_url && (
          <Button
            variant="ghost"
            size="sm"
            icon="refresh"
            disabled={!canChange}
            aria-label={t("Check {name} for updates", { name: row.name })}
            onClick={() => setImporting(row.source?.check_url ?? true)}
          />
        )}
        <Button
          variant="ghost"
          size="sm"
          icon="trash"
          disabled={!canChange || remove.isPending}
          aria-label={t("Remove {name}", { name: row.name })}
          onClick={async () => {
            if (await confirm({ title: t("Remove {name}?", { name: row.name }), body: t("The skill goes away for everyone it was shared with. Chats that already read it stay as they are."), confirmLabel: t("Remove") })) remove.mutate(row);
          }}
        />
      </>
    );
  };
  return (
    <Section
      level={3}
      title={t("Skills")}
      action={<Button size="sm" icon="plus" onClick={() => setEditing("new")}>{t("New skill", { context: "tavo" })}</Button>}
    >
      <div className="set-stack">
        <p className="set-note">{t("Know-how Tavo loads only when the work calls for it. A skill never gives it permission to change more.")}</p>
        <div className={styles.toolActions}>
          <Button size="sm" variant="ghost" icon="link" onClick={() => setImporting(true)}>{t("Import from GitHub")}</Button>
        </div>
        <div className={styles.skillList}>
          {BUILT_IN_SKILLS.map((skill) => {
            const choice = skillsSettings[skill.key] ?? {};
            const enabled = choice.enabled !== false;
            const only = choice.only_when_asked === true;
            return (
              <div className="set-row" key={skill.key}>
                <span className={styles.skillIcon}><Icon name={SKILL_ICONS[skill.key] ?? "sparkle"} size={17} /></span>
                <div className="set-row-text">
                  <span className="set-row-label">{t(skill.name)}</span>
                  <span className="set-row-hint">{t(skill.description)}</span>
                </div>
                {only && <span className={styles.onlyAsked}>{t("Only when asked")}</span>}
                <input
                  type="checkbox"
                  className="switch"
                  checked={enabled}
                  disabled={!admin || builtIn.isPending}
                  aria-label={t("Use {name}", { name: skill.name })}
                  onChange={(e) => builtIn.mutate({ key: skill.key, patch: { enabled: e.target.checked } })}
                />
              </div>
            );
          })}
          {[...companyRows, ...personalRows].map((row) => (
            <div className="set-row" key={row.id}>
              <span className={styles.skillIcon}><Icon name={row.personal ? "user" : "users"} size={17} /></span>
              <button type="button" className={styles.toolRowText} onClick={() => setEditing(row)}>
                <span className="set-row-label">{row.name}</span>
                <span className="set-row-hint">{row.description}</span>
              </button>
              {rowEnd(row)}
            </div>
          ))}
          {rows.isSuccess && !companyRows.length && !personalRows.length && <p className={styles.toolEmpty}>{t("No company or personal skills yet.")}</p>}
        </div>
      </div>
      {editing && <SkillDialog row={editing === "new" ? null : editing} admin={admin} onClose={() => setEditing(null)} onSaved={invalidate} />}
      {importing && <ImportSkillDialog admin={admin} initialSource={typeof importing === "string" ? importing : ""} onClose={() => setImporting(null)} onSaved={invalidate} />}
    </Section>
  );
}

function SkillDialog({ row, admin, onClose, onSaved }: { row: SkillRow | null; admin: boolean; onClose: () => void; onSaved: () => Promise<void> }) {
  const { company, userId } = useSession();
  const [personal, setPersonal] = useState(row?.personal ?? !admin);
  const save = useMutation({
    mutationFn: async (form: { name: string; description: string; body: string; onlyWhenAsked: boolean }) => {
      const markdown = form.body.trim().startsWith("---") ? form.body.trim() : `---\nname: ${skillKey(form.name)}\ndescription: ${form.description}\n---\n\n${form.body.trim()}\n`;
      const values = {
        key: skillKey(form.name),
        name: form.name,
        description: form.description,
        body: markdown,
        only_when_asked: form.onlyWhenAsked,
      };
      const result = row
        ? await supabase().from("assistant_skills").update(values).eq("id", row.id)
        : await supabase().from("assistant_skills").insert({ ...values, company_id: company.id, user_id: userId, personal } as never);
      if (result.error) throw result.error;
    },
    onSuccess: async () => {
      toast.success(row ? t("Skill saved") : t("Skill added"));
      await onSaved();
      onClose();
    },
  });
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    save.mutate({
      name: String(data.get("name") ?? "").trim(),
      description: String(data.get("description") ?? "").trim(),
      body: String(data.get("body") ?? "").trim(),
      onlyWhenAsked: data.get("only_when_asked") === "on",
    });
  };
  return (
    <Dialog open onClose={onClose} title={row ? t("Edit skill") : t("New skill")} size="lg">
      <form className="dialog-body" onSubmit={submit}>
        {admin && (
          <Field label={t("Who uses it")}>
            <div className="radio-row">
              <label className="radio"><input type="radio" name="scope" checked={!personal} onChange={() => setPersonal(false)} />{t("Everyone at the company")}</label>
              <label className="radio"><input type="radio" name="scope" checked={personal} onChange={() => setPersonal(true)} />{t("Only me")}</label>
            </div>
          </Field>
        )}
        <Field label={t("Name")} requiredMessage={t("Name the skill.") }>
          <input className="input" name="name" required maxLength={80} defaultValue={row?.name ?? ""} placeholder={t("Riverbend voice")} />
        </Field>
        <Field label={t("When Tavo uses it")} hint={t("One plain line. Tavo matches this to the work before loading the skill.")} requiredMessage={t("Say when Tavo uses it.") }>
          <input className="input" name="description" required maxLength={400} defaultValue={row?.description ?? ""} placeholder={t("Writing in the company's voice")} />
        </Field>
        <Field label={t("SKILL.md")} hint={t("Markdown in the open skill format. Plain markdown is given a frontmatter name and description for you.")} requiredMessage={t("Write what the skill teaches.") }>
          <textarea className="input" name="body" required rows={12} defaultValue={row?.body ?? ""} placeholder={t("# Voice\n\nWrite plainly, locally and never overpromise…")} />
        </Field>
        <label className="switch-row"><input type="checkbox" className="switch" name="only_when_asked" defaultChecked={row?.only_when_asked ?? false} />{t("Only load it when someone asks for it by name")}</label>
        <FormError error={save.error instanceof Error ? save.error.message : null} />
        <div className="dialog-actions">
          <Button variant="ghost" type="button" onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" loading={save.isPending}>{row ? t("Save") : t("Add skill")}</Button>
        </div>
      </form>
    </Dialog>
  );
}

interface SkillPreview {
  skill: { key: string; name: string; description: string; body: string; source_url: string | null; hash: string };
  existing: { id: string; body: string; enabled: boolean } | null;
  changed: boolean;
}

/** Picking a folder in the browser gives its files with relative paths; the SKILL.md nearest its root is the skill. */
async function folderMarkdown(files: FileList | null): Promise<{ markdown: string; name: string } | null> {
  const list = [...(files ?? [])];
  const skillFiles = list.filter((file) => file.name.toLowerCase() === "skill.md");
  if (!skillFiles.length) return null;
  skillFiles.sort((a, b) => (a.webkitRelativePath || a.name).split("/").length - (b.webkitRelativePath || b.name).split("/").length);
  const file = skillFiles[0]!;
  if (file.size > 110_000) throw new Error(t("That SKILL.md is too large. Skills can be up to 100 KB."));
  return { markdown: await file.text(), name: file.webkitRelativePath || file.name };
}

function ImportSkillDialog({ admin, initialSource = "", onClose, onSaved }: { admin: boolean; initialSource?: string; onClose: () => void; onSaved: () => Promise<void> }) {
  const [personal, setPersonal] = useState(!admin);
  const [source, setSource] = useState(initialSource);
  const [markdown, setMarkdown] = useState("");
  const [preview, setPreview] = useState<SkillPreview | null>(null);
  const folder = useRef<HTMLInputElement>(null);
  const read = useMutation({
    mutationFn: async (input: { source?: string; markdown?: string }) => {
      const result = await api.post<SkillPreview>("/assistant/skills/import/preview", { ...input, personal });
      return result;
    },
    onSuccess: setPreview,
  });
  const save = useMutation({
    mutationFn: async () => {
      if (!preview) throw new Error(t("Read the skill first."));
      return api.post<{ skill: { name: string } }>("/assistant/skills/import", {
        ...(markdown ? { markdown } : { source }),
        personal,
        expected_body: preview.skill.body,
      });
    },
    onSuccess: async ({ skill }) => {
      toast.success(preview?.existing ? t("{name} was updated", { name: skill.name }) : t("{name} was added", { name: skill.name }));
      await onSaved();
      onClose();
    },
  });
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!source.trim() && !markdown) return;
    read.mutate({ ...(markdown ? { markdown } : { source: source.trim() }) });
  };
  const pickedFolder = async (files: FileList | null) => {
    try {
      const found = await folderMarkdown(files);
      if (!found) {
        toast.error(t("That folder has no SKILL.md."));
        return;
      }
      setSource("");
      setMarkdown(found.markdown);
      setPreview(null);
      read.mutate({ markdown: found.markdown });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("That folder couldn't be read."));
    }
  };
  return (
    <Dialog open onClose={onClose} title={preview ? t("Review the skill") : t("Import a skill")} description={preview ? t("Read the whole text before turning it on. It is material to Tavo, never permission.") : t("Paste a GitHub link to a SKILL.md file or the folder it's in, or choose a skill folder.")} size="lg">
      {preview ? (
        <div className="dialog-body">
          <div className={styles.importFacts}>
            <strong>{preview.skill.name}</strong>
            <span>{preview.skill.description}</span>
            {preview.existing ? <em>{preview.changed ? t("This replaces the version already imported.") : t("This is the version already imported.")}</em> : <em>{t("This will be a new skill.")}</em>}
          </div>
          <pre className={styles.skillPreview}>{preview.skill.body}</pre>
          <FormError error={save.error instanceof Error ? save.error.message : null} />
          <div className="dialog-actions">
            <Button variant="ghost" type="button" onClick={() => setPreview(null)}>{t("Back")}</Button>
            <Button type="button" loading={save.isPending} disabled={Boolean(preview.existing && !preview.changed)} onClick={() => save.mutate()}>
              {preview.existing ? t("Update skill") : t("Turn on skill")}
            </Button>
          </div>
        </div>
      ) : (
        <form className="dialog-body" onSubmit={submit}>
          {admin && (
            <Field label={t("Who uses it")}>
              <div className="radio-row">
                <label className="radio"><input type="radio" name="scope" checked={!personal} onChange={() => setPersonal(false)} />{t("Everyone at the company")}</label>
                <label className="radio"><input type="radio" name="scope" checked={personal} onChange={() => setPersonal(true)} />{t("Only me")}</label>
              </div>
            </Field>
          )}
          <Field label={t("GitHub link")} optional>
            <input className="input" name="source" type="url" maxLength={500} value={source} onChange={(e) => { setSource(e.target.value); setMarkdown(""); }} placeholder="https://github.com/pbakaus/impeccable" />
          </Field>
          <div className={styles.importOr}>{t("or")}</div>
          <input
            ref={folder}
            type="file"
            multiple
            className={styles.folderInput}
            {...({ webkitdirectory: "" } as Record<string, string>)}
            onChange={(e) => void pickedFolder(e.target.files)}
          />
          <Button type="button" variant="ghost" icon="upload" onClick={() => folder.current?.click()}>{t("Choose a skill folder")}</Button>
          <FormError error={read.error instanceof Error ? read.error.message : null} />
          <div className="dialog-actions">
            <Button variant="ghost" type="button" onClick={onClose}>{t("Cancel")}</Button>
            <Button type="submit" loading={read.isPending} disabled={!source.trim() && !markdown}>{t("Read skill")}</Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

/** Company and personal slash commands, with a dialog for the template's arguments and switches. */
export function AssistantCommandsSettings() {
  const session = useSession();
  const queryClient = useQueryClient();
  const rows = useCommandRows();
  const admin = hasRole(session, "admin");
  const [editing, setEditing] = useState<CommandRow | "new" | null>(null);
  const invalidate = async () => {
    await queryClient.invalidateQueries({ queryKey: ["assistant", session.company.id] });
  };
  const saveRow = useMutation({
    mutationFn: async ({ id, patch }: { id: string; patch: Partial<Pick<CommandRow, "enabled">> }) => {
      const result = await supabase().from("assistant_commands").update(patch).eq("id", id);
      if (result.error) throw result.error;
    },
    onSuccess: invalidate,
    onError: (error: Error) => toast.error(error.message),
  });
  const remove = useMutation({
    mutationFn: async (row: CommandRow) => {
      const result = await supabase().from("assistant_commands").delete().eq("id", row.id);
      if (result.error) throw result.error;
    },
    onSuccess: async (_data, row) => {
      toast.success(t("/{name} was removed", { name: row.name }));
      await invalidate();
    },
    onError: (error: Error) => toast.error(error.message),
  });
  if (!session.config?.features?.tavoBeta) return null;
  const groups: Array<[string, CommandRow[]]> = [
    [t("Company"), (rows.data ?? []).filter((row) => !row.personal)],
    [t("Yours"), (rows.data ?? []).filter((row) => row.personal)],
  ];
  return (
    <Section level={3} title={t("Slash commands")} action={<Button size="sm" icon="plus" onClick={() => setEditing("new")}>{t("New command")}</Button>}>
      <div className="set-stack">
        <p className="set-note">{t("Commands expand into instructions when someone sends them. They never give Tavo permission to change more.")}</p>
        {rows.isSuccess && rows.data.length === 0 && <EmptyState inline title={t("No commands yet")} action={<Button onClick={() => setEditing("new")}>{t("Write your first command")}</Button>} />}
        {groups.map(([label, group]) => group.length > 0 && (
          <div key={label} className={styles.commandGroup}>
            <h4>{label}</h4>
            {group.map((row) => {
              const canChange = row.personal || admin;
              return (
                <div className="set-row" key={row.id}>
                  <span className={styles.skillIcon}><Icon name="command" size={17} /></span>
                  <button type="button" className={styles.toolRowText} onClick={() => setEditing(row)}>
                    <span className="set-row-label">/{row.name}</span>
                    <span className="set-row-hint">{row.description || row.template.split("\n")[0]}</span>
                  </button>
                  <div className={styles.commandFlags}>
                    {row.plan && <span>{t("Plan")}</span>}
                    {row.helper && <span>{t("Helper")}</span>}
                  </div>
                  <input
                    type="checkbox"
                    className="switch"
                    checked={row.enabled}
                    disabled={!canChange || saveRow.isPending}
                    aria-label={t("Use /{name}", { name: row.name })}
                    onChange={(e) => saveRow.mutate({ id: row.id, patch: { enabled: e.target.checked } })}
                  />
                  <Button
                    variant="ghost"
                    size="sm"
                    icon="trash"
                    disabled={!canChange || remove.isPending}
                    aria-label={t("Remove /{name}", { name: row.name })}
                    onClick={async () => {
                      if (await confirm({ title: t("Remove /{name}?", { name: row.name }), body: t("The command goes away for everyone it was shared with. Chats that used it stay as they are."), confirmLabel: t("Remove") })) remove.mutate(row);
                    }}
                  />
                </div>
              );
            })}
          </div>
        ))}
      </div>
      {editing && <CommandDialog row={editing === "new" ? null : editing} admin={admin} onClose={() => setEditing(null)} onSaved={invalidate} />}
    </Section>
  );
}

function CommandDialog({ row, admin, onClose, onSaved }: { row: CommandRow | null; admin: boolean; onClose: () => void; onSaved: () => Promise<void> }) {
  const { company, userId } = useSession();
  const [personal, setPersonal] = useState(row?.personal ?? !admin);
  const save = useMutation({
    mutationFn: async (form: { name: string; description: string; template: string; plan: boolean; helper: boolean }) => {
      const values = {
        name: form.name.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, ""),
        description: form.description,
        template: form.template,
        plan: form.plan,
        helper: form.helper,
      };
      const result = row
        ? await supabase().from("assistant_commands").update(values).eq("id", row.id)
        : await supabase().from("assistant_commands").insert({ ...values, company_id: company.id, user_id: userId, personal } as never);
      if (result.error) throw result.error;
    },
    onSuccess: async () => {
      toast.success(row ? t("Command saved") : t("Command added"));
      await onSaved();
      onClose();
    },
  });
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    save.mutate({
      name: String(data.get("name") ?? "").trim(),
      description: String(data.get("description") ?? "").trim(),
      template: String(data.get("template") ?? "").trim(),
      plan: data.get("plan") === "on",
      helper: data.get("helper") === "on",
    });
  };
  return (
    <Dialog open onClose={onClose} title={row ? t("Edit command") : t("New command")} size="lg">
      <form className="dialog-body" onSubmit={submit}>
        {admin && (
          <Field label={t("Who uses it")}>
            <div className="radio-row">
              <label className="radio"><input type="radio" name="scope" checked={!personal} onChange={() => setPersonal(false)} />{t("Everyone at the company")}</label>
              <label className="radio"><input type="radio" name="scope" checked={personal} onChange={() => setPersonal(true)} />{t("Only me")}</label>
            </div>
          </Field>
        )}
        <Field label={t("Command")} hint={t("Short lowercase words or hyphens. Someone types this after the slash.")} requiredMessage={t("Name the command.") }>
          <input className="input" name="name" required maxLength={40} pattern="[A-Za-z0-9-]+" defaultValue={row?.name ?? ""} placeholder={t("follow-up")} />
        </Field>
        <Field label={t("What it does")} requiredMessage={t("Say what the command does.") }>
          <input className="input" name="description" required maxLength={200} defaultValue={row?.description ?? ""} placeholder={t("Write the follow-up after a quote")} />
        </Field>
        <Field label={t("Instructions")} hint={t("Write $ARGUMENTS where the words after the command belong.")} requiredMessage={t("Write the instructions.") }>
          <textarea className="input" name="template" required rows={9} maxLength={8000} defaultValue={row?.template ?? ""} placeholder={t("Write a short follow-up for this quote:\n\n$ARGUMENTS")} />
        </Field>
        <label className="switch-row"><input type="checkbox" className="switch" name="plan" defaultChecked={row?.plan ?? false} />{t("Run it as a plan first")}</label>
        <label className="switch-row"><input type="checkbox" className="switch" name="helper" defaultChecked={row?.helper ?? false} />{t("Use a helper for the looking-up part")}</label>
        <FormError error={save.error instanceof Error ? save.error.message : null} />
        <div className="dialog-actions">
          <Button variant="ghost" type="button" onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" loading={save.isPending}>{row ? t("Save") : t("Add command")}</Button>
        </div>
      </form>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------------------------
// Scheduled prompts
// ---------------------------------------------------------------------------------------------

interface PromptRow {
  id: string;
  user_id: string;
  prompt: string;
  timezone: string;
  fire_at: string;
  every_unit: "day" | "week" | "month" | null;
  time_of_day: string;
  active: boolean;
  last_fired_at: string | null;
  last_chat_id: string | null;
}

function usePromptRows() {
  const session = useSession();
  return useQuery({
    queryKey: ["assistant-prompts", session.company.id],
    queryFn: async () =>
      unwrap(
        await supabase()
          .from("assistant_scheduled_prompts")
          .select("id, user_id, prompt, timezone, fire_at, every_unit, time_of_day, active, last_fired_at, last_chat_id")
          .eq("company_id", session.company.id)
          .order("created_at", { ascending: false })
          .limit(100),
      ) as PromptRow[],
  });
}

/** When a prompt goes off, in words: "every week at 8:00 AM", or "once, Tue Apr 7, 8:00 AM". */
function promptSchedule(row: PromptRow): string {
  const time = row.time_of_day.slice(0, 5);
  if (row.every_unit === "day") return t("Every day at {time}", { time });
  if (row.every_unit === "week") return t("Every week at {time}", { time });
  if (row.every_unit === "month") return t("Every month at {time}", { time });
  return t("Once, {when}", { when: new Date(row.fire_at).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) });
}

/**
 * Whether this person may move a prompt's switch. A prompt runs with its own person's access, so an
 * owner or admin (who sees everyone's, to stop one left running) only turns someone else's off; the
 * database holds the same rule.
 */
export function promptSwitch(row: Pick<PromptRow, "user_id" | "active">, me: string, admin: boolean): boolean {
  return row.user_id === me || (admin && row.active);
}

export function AssistantPromptsSettings() {
  const session = useSession();
  const queryClient = useQueryClient();
  const rows = usePromptRows();
  const admin = hasRole(session, "admin");
  const [editing, setEditing] = useState<PromptRow | "new" | null>(null);
  const invalidate = async () => {
    await queryClient.invalidateQueries({ queryKey: ["assistant-prompts", session.company.id] });
  };
  const saveRow = useMutation({
    mutationFn: async ({ id, patch }: { id: string; patch: Partial<Pick<PromptRow, "active">> }) => {
      unwrap(await supabase().from("assistant_scheduled_prompts").update(patch).eq("id", id));
    },
    onSuccess: invalidate,
    onError: (error: Error) => toast.error(errorMessage(error)),
  });
  const remove = useMutation({
    mutationFn: async (row: PromptRow) => {
      unwrap(await supabase().from("assistant_scheduled_prompts").delete().eq("id", row.id));
    },
    onSuccess: async () => {
      toast.success(t("The scheduled prompt was removed"));
      await invalidate();
    },
    onError: (error: Error) => toast.error(errorMessage(error)),
  });
  if (!session.config?.features?.tavoBeta) return null;
  return (
    <Section level={3} title={t("Scheduled prompts")} action={<Button size="sm" icon="plus" onClick={() => setEditing("new")}>{t("New scheduled prompt")}</Button>}>
      <div className="set-stack">
        <p className="set-note">{t("A scheduled prompt asks Tavo on its own, in a chat of its own. It runs unattended, so everything it would change waits for your OK.")}</p>
        {can(session, "automations") && hasRole(session, "admin", "office") && (
          <p className="set-note">{t("To have Tavo start when something happens, like a request coming in, add Ask Tavo to a rule.")} <Link to="/automations/new">{t("New rule")}</Link></p>
        )}
        {rows.isSuccess && rows.data.length === 0 && <EmptyState inline title={t("No scheduled prompts")} action={<Button onClick={() => setEditing("new")}>{t("Schedule your first prompt")}</Button>} />}
        {(rows.data ?? []).map((row) => {
          const canChange = row.user_id === session.userId || admin;
          return (
            <div className="set-row" key={row.id}>
              <span className={styles.skillIcon}><Icon name="clock" size={17} /></span>
              <div className={styles.toolRowText}>
                <span className="set-row-label">{row.prompt.length > 90 ? `${row.prompt.slice(0, 90)}…` : row.prompt}</span>
                <span className="set-row-hint">
                  {promptSchedule(row)}
                  {row.last_chat_id && <> · <Link to={`/assistant/${row.last_chat_id}`}>{t("Last chat")}</Link></>}
                </span>
              </div>
              <input
                type="checkbox"
                className="switch"
                checked={row.active}
                disabled={!promptSwitch(row, session.userId, admin) || saveRow.isPending}
                aria-label={t("This prompt runs")}
                onChange={(e) => saveRow.mutate({ id: row.id, patch: { active: e.target.checked } })}
              />
              <Button
                variant="ghost"
                size="sm"
                icon="trash"
                disabled={!canChange || remove.isPending}
                aria-label={t("Remove this prompt")}
                onClick={async () => {
                  if (await confirm({ title: t("Remove this scheduled prompt?"), body: t("It won't run again. Chats it already made stay as they are."), confirmLabel: t("Remove") })) remove.mutate(row);
                }}
              />
            </div>
          );
        })}
      </div>
      {editing === "new" && <PromptDialog onClose={() => setEditing(null)} onSaved={invalidate} />}
    </Section>
  );
}

function PromptDialog({ onClose, onSaved }: { onClose: () => void; onSaved: () => Promise<void> }) {
  const { company, userId } = useSession();
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: async (input: { prompt: string; every_unit: "day" | "week" | "month" | null; time: string; date: string }) => {
      const timezone = company.timezone || "America/Chicago";
      // The first fire: a repeating prompt at its next clock time; a one-time one on its day.
      let fireAt: Date;
      if (input.every_unit) {
        const today = localDate(new Date(), timezone);
        let at = zonedTimeToUtc(today, input.time, timezone);
        if (at.getTime() <= Date.now() + 60_000) {
          const next = input.every_unit === "day" ? addDays(today, 1) : input.every_unit === "week" ? addDays(today, 7) : addDays(today, 30);
          at = zonedTimeToUtc(next, input.time, timezone);
        }
        fireAt = at;
      } else {
        fireAt = zonedTimeToUtc(input.date, input.time, timezone);
        if (fireAt.getTime() <= Date.now()) throw new Error(t("Pick a time in the future."));
      }
      unwrap(await supabase().from("assistant_scheduled_prompts").insert({
        company_id: company.id,
        user_id: userId,
        prompt: input.prompt,
        timezone,
        fire_at: fireAt.toISOString(),
        every_unit: input.every_unit,
        time_of_day: `${input.time}:00`,
      }));
    },
    onSuccess: async () => {
      toast.success(t("The prompt is scheduled"));
      await queryClient.invalidateQueries({ queryKey: ["assistant-prompts", company.id] });
      await onSaved();
      onClose();
    },
    onError: (error: Error) => setError(error.message),
  });
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    const data = new FormData(e.currentTarget);
    const prompt = String(data.get("prompt") ?? "").trim();
    const repeat = String(data.get("repeat") ?? "once");
    const time = String(data.get("time") ?? "08:00");
    const date = String(data.get("date") ?? "");
    if (!prompt) return setError(t("Write what Tavo should do."));
    if (repeat === "once" && !date) return setError(t("Pick its day."));
    save.mutate({ prompt, every_unit: repeat === "once" ? null : (repeat as "day" | "week" | "month"), time, date });
  };
  const tomorrow = addDays(localDate(new Date(), company.timezone || "America/Chicago"), 1);
  return (
    <Dialog open title={t("New scheduled prompt")} onClose={onClose}>
      <form className="dialog-stack" onSubmit={submit}>
        <Field label={t("What should Tavo do?")} hint={t("Written the way you'd ask it in chat. It runs unattended, so changes wait for your OK.")}>
          <textarea name="prompt" rows={3} maxLength={4000} required autoFocus placeholder={t("Draft this week's spring-aeration push on the campaign board")} />
        </Field>
        <Field label={t("How often")}>
          <select name="repeat" defaultValue="week">
            <option value="once">{t("Just once")}</option>
            <option value="day">{t("Every day")}</option>
            <option value="week">{t("Every week")}</option>
            <option value="month">{t("Every month")}</option>
          </select>
        </Field>
        <Field label={t("At what time")}>
          <input name="time" type="time" defaultValue="08:00" required />
        </Field>
        <Field label={t("On which day")} hint={t("Only for one that runs once.")}>
          <input name="date" type="date" min={tomorrow} defaultValue={tomorrow} />
        </Field>
        <FormError error={error} />
        <div className="dialog-actions">
          <Button type="button" variant="ghost" onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" variant="primary" disabled={save.isPending}>{save.isPending ? t("Scheduling…") : t("Schedule it")}</Button>
        </div>
      </form>
    </Dialog>
  );
}

interface MemoryRow {
  id: string;
  text: string;
  personal: boolean;
  user_id: string;
  created_at: string;
}

/** The memories the person may read: the business's and their own (row-level security keeps the rest out). */
function useMemoryRows() {
  const { company } = useSession();
  return useQuery({
    queryKey: ["assistant", company.id, "memory-rows"],
    queryFn: async () =>
      unwrap(await supabase().from("assistant_memories").select("id, text, personal, user_id, created_at").eq("company_id", company.id).order("created_at", { ascending: false })) as MemoryRow[],
  });
}

/** A memory as it's kept: one line, whatever was typed. */
const memoryText = (text: string) => text.replace(/\s+/g, " ").trim();

/**
 * Tavo's memory: short facts and preferences it reads before each answer in a person's own chat
 * (public.assistant_memories). The business's are read by everyone there, whatever their role, and
 * owners and admins add, change and delete them; each person's own are theirs alone. Owners and
 * admins turn it on or off for everyone (companies.settings.assistants.memory), saved at once like
 * the page's other switches. The chat's "Manage memory" link opens it here (#memory).
 */
export function AssistantMemorySettings() {
  const session = useSession();
  const queryClient = useQueryClient();
  const rows = useMemoryRows();
  const admin = hasRole(session, "admin");
  const [editing, setEditing] = useState<MemoryRow | "new" | null>(null);
  const on = memoryOn(((session.company.settings ?? {}) as { assistants?: { memory?: unknown } }).assistants);
  const invalidate = async () => {
    await queryClient.invalidateQueries({ queryKey: ["assistant", session.company.id, "memory-rows"] });
  };
  const switchMemory = useMutation({
    scope: { id: `settings:${session.company.id}` },
    mutationFn: async (memory: boolean) => {
      await mergeSettings(session.company.id, { assistants: { memory } } as never);
    },
    onSuccess: async () => {
      await session.refresh();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
  const remove = useMutation({
    mutationFn: async (row: MemoryRow) => {
      const gone = unwrap(await supabase().from("assistant_memories").delete().eq("id", row.id).select("id"));
      if (!gone.length) throw new Error(t("That memory isn't there anymore."));
    },
    onSuccess: async () => {
      toast.success(t("Memory deleted"));
      await invalidate();
    },
    onError: async (error) => {
      toast.error(errorMessage(error));
      await invalidate();
    },
  });
  const removeAll = useMutation({
    mutationFn: async () => {
      unwrap(await supabase().from("assistant_memories").delete().eq("company_id", session.company.id).eq("user_id", session.userId).eq("personal", true).select("id"));
    },
    onSuccess: async () => {
      toast.success(t("Your memories were deleted"));
      await invalidate();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  // Subcontractors aren't members the memory reaches (private.is_member), so there's nothing for them here.
  if (!session.config?.features?.tavoBeta || session.role === "subcontractor") return null;
  const shownOn = switchMemory.isPending && switchMemory.variables !== undefined ? switchMemory.variables : on;
  const companyRows = (rows.data ?? []).filter((row) => !row.personal);
  const ownRows = (rows.data ?? []).filter((row) => row.personal);
  const memoryRow = (row: MemoryRow) => {
    const canChange = row.personal || admin;
    return (
      <div className="set-row" key={row.id}>
        <span className={styles.skillIcon}><Icon name={row.personal ? "user" : "users"} size={17} /></span>
        {canChange ? (
          <button type="button" className={cx(styles.toolRowText, styles.memoryText)} onClick={() => setEditing(row)}>
            <span className="set-row-label">{row.text}</span>
          </button>
        ) : (
          <div className={cx("set-row-text", styles.memoryText)}>
            <span className="set-row-label">{row.text}</span>
          </div>
        )}
        {canChange && (
          <Button
            variant="ghost"
            size="sm"
            icon="trash"
            disabled={remove.isPending}
            aria-label={t("Delete this memory")}
            onClick={async () => {
              const body = row.personal ? t("Tavo stops reading it in your chats.") : t("Tavo stops reading it for everyone at the business.");
              if (await confirm({ title: t("Delete this memory?"), body, confirmLabel: t("Delete"), danger: true })) remove.mutate(row);
            }}
          />
        )}
      </div>
    );
  };
  return (
    <Section level={3} id="memory" title={t("Memory")} action={<Button size="sm" icon="plus" onClick={() => setEditing("new")}>{t("New memory")}</Button>}>
      <div className="set-stack">
        <p className="set-note">{t("Short facts and preferences Tavo keeps between chats and reads before each answer in your own chat. Ask Tavo to remember or forget something, or add one here. What you ask in the moment wins over a memory.")}</p>
        {admin ? (
          <SwitchRow
            label={t("Use Tavo's memory")}
            hint={shownOn ? t("On for everyone at {company}.", { company: session.company.name }) : t("Off: Tavo doesn't read or save memories. The saved ones are kept.")}
            checked={shownOn}
            disabled={switchMemory.isPending}
            onChange={(memory) => switchMemory.mutate(memory)}
          />
        ) : (
          !on && <p className="set-note">{t("An owner or admin turned Tavo's memory off, so it doesn't read or save memories. Yours are kept.")}</p>
        )}
        <div className={styles.commandGroup} data-testid="company-memories">
          <h4>{t("For everyone at {company}", { company: session.company.name })}</h4>
          <p className={styles.memoryHint}>
            {admin ? t("Everyone at the business reads these, whatever their role, so keep out anything only some people should see.") : t("Everyone at the business reads these. Owners and admins add and change them.")}
          </p>
          {companyRows.map(memoryRow)}
          {rows.isSuccess && !companyRows.length && <p className={styles.toolEmpty}>{t("None yet.")}</p>}
        </div>
        <div className={styles.commandGroup} data-testid="own-memories">
          <h4>{t("Only you")}</h4>
          {ownRows.map(memoryRow)}
          {rows.isSuccess && !ownRows.length && <p className={styles.toolEmpty}>{t("None yet. Tell Tavo to remember something in a chat, or add one here.")}</p>}
          {ownRows.length > 0 && (
            <div className={styles.toolActions}>
              <Button
                size="sm"
                variant="ghost"
                icon="trash"
                loading={removeAll.isPending}
                onClick={async () => {
                  if (
                    await confirm({
                      title: t("Delete all your memories?"),
                      body: t("Tavo forgets everything it keeps for you alone. The business's memories stay."),
                      confirmLabel: t("Delete all"),
                      danger: true,
                      permanent: true,
                    })
                  )
                    removeAll.mutate();
                }}
              >
                {t("Delete all")}
              </Button>
            </div>
          )}
        </div>
      </div>
      {editing && <MemoryDialog row={editing === "new" ? null : editing} admin={admin} onClose={() => setEditing(null)} onSaved={invalidate} />}
    </Section>
  );
}

function MemoryDialog({ row, admin, onClose, onSaved }: { row: MemoryRow | null; admin: boolean; onClose: () => void; onSaved: () => Promise<void> }) {
  const { company, userId } = useSession();
  const [personal, setPersonal] = useState(row?.personal ?? true);
  const save = useMutation({
    mutationFn: async (text: string) => {
      const saved = row
        ? unwrap(await supabase().from("assistant_memories").update({ text }).eq("id", row.id).select("id"))
        : unwrap(await supabase().from("assistant_memories").insert({ company_id: company.id, user_id: userId, personal, text }).select("id"));
      if (!saved.length) throw new Error(t("That memory isn't there anymore."));
    },
    onSuccess: async () => {
      toast.success(row ? t("Memory saved") : t("Memory added"));
      await onSaved();
      onClose();
    },
  });
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    save.mutate(memoryText(String(new FormData(e.currentTarget).get("text") ?? "")));
  };
  return (
    <Dialog open onClose={onClose} title={row ? t("Edit memory") : t("New memory")}>
      <form className="dialog-body" onSubmit={submit}>
        {!row && admin && (
          <Field label={t("Who reads it")}>
            <div className="radio-row">
              <label className="radio"><input type="radio" name="scope" checked={personal} onChange={() => setPersonal(true)} />{t("Only you")}</label>
              <label className="radio"><input type="radio" name="scope" checked={!personal} onChange={() => setPersonal(false)} />{t("Everyone at the business")}</label>
            </div>
          </Field>
        )}
        <Field
          label={t("Memory")}
          hint={personal ? t("Only you, in your own chats with Tavo.") : t("Everyone at the business reads it, whatever their role.")}
          requiredMessage={t("Write what Tavo should remember.")}
        >
          <textarea className="input" name="text" required rows={3} maxLength={MEMORY_CHARS} defaultValue={row?.text ?? ""} placeholder={t("Give times in 24-hour format.")} />
        </Field>
        <FormError error={save.error ? errorMessage(save.error) : null} />
        <div className="dialog-actions">
          <Button variant="ghost" type="button" onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" loading={save.isPending}>{row ? t("Save") : t("Add memory")}</Button>
        </div>
      </form>
    </Dialog>
  );
}
