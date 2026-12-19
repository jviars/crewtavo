/** New guide: pick how to start it (a blank page, or one of the templates), then write it in the guide editor. */
import { useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Icon, type IconName } from "@/components/ui/Icon";
import { t } from "@/lib/i18n";
import s from "./kbWrite.module.css";
import { guideTemplates } from "./templates";

/** The New guide button, and the dialog it opens. `category`: filed there to start with. */
export function NewGuideButton({ category, label, primary = true, className }: { category?: string | null; label?: string; primary?: boolean; className?: string }) {
  const [open, setOpen] = useState(false);
  const to = (template: string | null) => `/kb/new?${new URLSearchParams({ ...(template && { template }), ...(category && { category }) })}`;
  const start = (key: string | null, icon: IconName, name: string, description: string) => (
    <Link key={key ?? "blank"} to={to(key)} className={s.start}>
      <span className={s.startIcon} aria-hidden="true"><Icon name={icon} size={17} /></span>
      <span>
        <span className={s.startName}>{name}</span>
        <span className={s.startDesc}>{description}</span>
      </span>
      <Icon name="chevronRight" size={16} />
    </Link>
  );
  return (
    <>
      <Button variant={primary ? "primary" : "secondary"} icon="plus" className={className} onClick={() => setOpen(true)}>{label ?? t("New guide")}</Button>
      {open && (
        <Dialog open onClose={() => setOpen(false)} title={t("New guide")} description={t("Start from a template, with its headings in place, or from a blank page.")}>
          <nav className={s.starts} aria-label={t("How to start it")}>
            {start(null, "plus", t("Blank page"), t("Start with an empty page."))}
            <div className={s.startHead} aria-hidden="true">{t("Templates")}</div>
            {guideTemplates().map((template) => start(template.key, template.icon, template.name, template.description))}
          </nav>
        </Dialog>
      )}
    </>
  );
}
