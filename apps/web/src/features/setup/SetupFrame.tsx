/**
 * The one frame every setup step uses (Onboard-* boards): the brand and "About 4 min left", the
 * steps in their groups, the step's own form, and Sign out and Setup help under it. Beside it, on a
 * dotted ground, the stage: a live preview of what the owner is making, which carries through the
 * steps so the screen never jumps. A phone shows the form alone, its main button at the bottom.
 */
import type { ReactNode, Ref } from "react";
import { BrandLockup } from "@/components/shell/BrandMark";
import { Icon } from "@/components/ui/Icon";
import { minutesLeft, setupGroups, useSetupSteps, type SetupStep } from "./SetupProgress";
import s from "./Onboard.module.css";
import { t } from "@/lib/i18n";

/** Crewtavo's guide to these steps (crewtavo.com/docs), one heading for each. */
export const SETUP_HELP = "https://crewtavo.com/docs/getting-started/first-sign-in/";

export function SetupFrame({ at, made, finished, alone, step, back, onSignOut, stage, live, caption, children }: {
  /** The step on screen. */
  at: SetupStep;
  /** Asked on its own, long after setup (connecting Railway again): no steps or time left. */
  alone?: boolean;
  /** The business is being made: every step through `at` shows done. */
  made?: boolean;
  /** Setup is over (the last screen): every step shows done, and no time is left. */
  finished?: boolean;
  /** Changes when the form does (a new question), so it rises in. */
  step?: string;
  back?: () => void;
  onSignOut?: () => void;
  /** The preview beside the form; none makes it one column. */
  stage?: ReactNode;
  /** What the preview shows, after "Live preview · ": "a quote, as your clients see it". */
  live?: string;
  caption?: ReactNode;
  children: ReactNode;
}) {
  const steps = useSetupSteps();
  const at_ = steps.indexOf(at);
  // On the making screen every step through this one is done; otherwise this one is under way.
  const done = finished ? steps.length : made ? at_ + 1 : at_;
  const left = minutesLeft(steps, made ? (steps[at_ + 1] ?? null) : at);
  const groups = setupGroups(steps);
  return (
    <div className={s.frame} data-one={stage ? undefined : ""}>
      <div className={s.left}>
        <header className={s.top}>
          <span className={s.brand}><BrandLockup size={22} /></span>
          {!alone && (finished
            ? <span className={s.eta} data-done=""><Icon name="check" size={14} />{t("All set")}</span>
            : <span className={s.eta}><Icon name="clock" size={14} />{t("About {left} min left", { left })}</span>)}
        </header>
        {!alone && <div className={s.steps}>
          <span className="sr-only">{t("Step {step} of {total}", { step: at_ + 1, total: steps.length })}</span>
          {groups.map((g) => {
            const first = steps.indexOf(g.steps[0]!);
            const last = steps.indexOf(g.steps.at(-1)!);
            const state = finished ? "past" : first <= at_ && at_ <= last ? "on" : last < at_ ? "past" : undefined;
            return (
              <div key={g.label} className={s.grp} data-state={state} style={{ flex: g.steps.length }} aria-hidden="true">
                <span className={s.bars}>
                  {g.steps.map((x) => {
                    const i = steps.indexOf(x);
                    return <i key={x} data-state={i < done ? "done" : i === done && !made && !finished ? "now" : undefined} />;
                  })}
                </span>
                <span className={s.gl}>{t(g.label)}</span>
              </div>
            );
          })}
        </div>}
        <main key={step ?? at} className={s.body} data-enter="">
          {back && (
            <button type="button" className={s.back} onClick={back}>
              <Icon name="chevronLeft" size={16} />{t("Back")}
            </button>
          )}
          {children}
        </main>
        <footer className={s.foot}>
          {onSignOut ? <button type="button" onClick={onSignOut}><Icon name="logout" size={14} />{t("Sign out")}</button> : <span />}
          <a href={SETUP_HELP} target="_blank" rel="noopener noreferrer">{t("Setup help")}<Icon name="external" size={12} /></a>
        </footer>
      </div>
      {stage && (
        <aside className={s.stage} aria-hidden="true">
          {live && <span className={s.live}><i className={s.pulse} /><b>{t("Live preview")}</b>{live ? ` · ${live}` : ""}</span>}
          {stage}
          {caption && <p className={s.cap}>{caption}</p>}
        </aside>
      )}
    </div>
  );
}

/** The screen's title, which takes focus when the step changes so it's read out. */
export function SetupTitle({ children, focusRef }: { children: ReactNode; focusRef?: Ref<HTMLHeadingElement> }) {
  return <h1 ref={focusRef} tabIndex={-1} className={s.title}>{children}</h1>;
}
