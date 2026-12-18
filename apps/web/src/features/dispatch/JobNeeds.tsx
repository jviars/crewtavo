/**
 * A job's Skills needed, among its details: its own and its services', and Change for whoever sells
 * (job_skills). Shown only once the business has skills. Office screen: English.
 */
import { useState } from "react";
import { Fact } from "@/components/ui/Section";
import { useSession } from "@/lib/session";
import { NeedsDialog } from "./NeedsDialog";
import { skillNames, useDispatchSetup, useJobNeeds } from "./dispatchData";
import { t } from "@/lib/i18n";

export function JobNeedsFact({ jobId, canEdit }: { jobId: string; canEdit: boolean }) {
  const session = useSession();
  const setup = useDispatchSetup(session.company.id);
  const needs = useJobNeeds(jobId);
  const [open, setOpen] = useState(false);
  const skills = setup.data?.skills ?? [];
  if (!skills.length || !needs.data) return null;
  const own = needs.data.filter((n) => n.source === "job").map((n) => n.skill_id);
  const all = [...new Set(needs.data.map((n) => n.skill_id))];
  if (!all.length && !canEdit) return null;
  return (
    <Fact label={t("Skills needed")}>
      {all.length ? skillNames(all, skills) : <span className="muted">{t("None", { context: "skills" })}</span>}
      {canEdit && (
        <>
          {" "}
          <button type="button" className="link-btn" onClick={() => setOpen(true)}>{t("Change")}</button>
          {open && (
            <NeedsDialog
              title={t("Skills this job needs")}
              target={{ table: "job_skills", column: "job_id", id: jobId }}
              skills={skills}
              had={own}
              fromServices={needs.data.filter((n) => n.source === "service").map((n) => n.skill_id)}
              onClose={() => setOpen(false)}
            />
          )}
        </>
      )}
    </Fact>
  );
}
