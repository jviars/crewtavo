/**
 * What shows while setting up waits on something (the owner's account loading, a step's code
 * downloading, the page reloading after Railway's sign-in): the setup's own frame, empty, in place
 * of the app's skeleton, which has Home's shape and flashed between the steps. It comes with every
 * page (lib/session.tsx), so it borrows nothing from the setup's own styles (Onboard.module.css),
 * only the frame's measurements: the brand where SetupFrame puts it, the dotted stage beside.
 */
import { BrandLockup } from "@/components/shell/BrandMark";
import { t } from "@/lib/i18n";
import s from "./SetupWait.module.css";

export function SetupWait() {
  return (
    <div className={s.frame} role="status" aria-busy="true">
      <div className={s.left}>
        <span className={s.brand}><BrandLockup size={22} /></span>
        <span className="sr-only">{t("Loading Crewtavo…")}</span>
      </div>
      <div className={s.stage} aria-hidden="true" />
    </div>
  );
}
