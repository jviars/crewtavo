/**
 * The skills a service or a job needs (service_skills, job_skills): picked from the business's skills
 * (Settings → Zones and skills), saved as what changed. A job also needs its services' skills, shown
 * here and changed on the service.
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { FormChecks, FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { supabase, unwrap } from "@/lib/api";
import { useSession } from "@/lib/session";
import { refreshDispatch, skillNames, type Skill } from "./dispatchData";
import styles from "./dispatch.module.css";
import { t, T } from "@/lib/i18n";

type Target = { table: "service_skills"; column: "service_id"; id: string } | { table: "job_skills"; column: "job_id"; id: string };

export function NeedsDialog({ title, target, skills, had, fromServices = [], onClose, onSaved }: {
  title: string;
  target: Target;
  skills: Skill[];
  /** The skills it needs of its own. */
  had: string[];
  /** A job's: what its services need. */
  fromServices?: string[];
  onClose: () => void;
  onSaved?: () => void;
}) {
  const session = useSession();
  const queryClient = useQueryClient();
  const [picked, setPicked] = useState(had);
  const save = useMutation({
    meta: { inline: true, success: t("Skills saved") },
    mutationFn: async () => {
      const db = supabase();
      const gone = had.filter((s) => !picked.includes(s));
      const added = picked.filter((s) => !had.includes(s));
      if (gone.length) unwrap(await db.from(target.table).delete().eq(target.column as "skill_id", target.id).in("skill_id", gone));
      if (added.length) unwrap(await db.from(target.table).insert(added.map((skill_id) => ({ company_id: session.company.id, [target.column]: target.id, skill_id })) as never));
    },
    onSuccess: () => {
      refreshDispatch(queryClient, session.company.id);
      void queryClient.invalidateQueries({ queryKey: ["service-skills", session.company.id] });
      onSaved?.();
      onClose();
    },
  });
  const inherited = fromServices.filter((s) => !picked.includes(s));
  return (
    <Dialog open onClose={onClose} title={title} description={t("The schedule warns when neither a visit's crew nor anyone on it has one of these, and suggests crews that do.")}>
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
        {skills.length ? (
          <div className={styles.chips} role="group" aria-label={t("Skills it needs")}>
            {skills.map((k) => {
              const on = picked.includes(k.id);
              return <button key={k.id} type="button" className="tab" aria-pressed={on} onClick={() => setPicked(on ? picked.filter((x) => x !== k.id) : [...picked, k.id])}>{k.name}{on && <Icon name="check" size={12} bold />}</button>;
            })}
          </div>
        ) : (
          <p className="muted"><T text="No skills yet. Add them in <link>Settings → Zones and skills</link>." link={(part) => <Link to="/settings?tab=zones">{part}</Link>} /></p>
        )}
        {inherited.length > 0 && <p className="muted small">{t("Its services also need {skills}.", { skills: skillNames(inherited, skills) })}</p>}
        <FormError error={save.error} />
        <div className="form-actions">
          <FormChecks />
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" variant="primary" loading={save.isPending} disabled={!skills.length}>{t("Save")}</Button>
        </div>
      </form>
    </Dialog>
  );
}
