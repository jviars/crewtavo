/**
 * Starting points for a new guide (New guide → pick one). Each is the guide editor's own HTML
 * (headings, steps, checklists, callouts), with short prompts to write over. They are written in the
 * language of whoever starts the guide (a function, so the language is read when it is asked for); what
 * is then saved in the guide is that person's own text and is never translated.
 */
import type { IconName } from "@/components/ui/Icon";
import { t } from "@/lib/i18n";

export interface GuideTemplate {
  key: string;
  name: string;
  /** What it's for, on its card. */
  description: string;
  icon: IconName;
  /** The title box's example. */
  titleHint: string;
  html: string;
}

const checklist = (items: string[]) => `<ul data-type="taskList">${items.map((i) => `<li data-type="taskItem" data-checked="false"><p>${i}</p></li>`).join("")}</ul>`;
const steps = (items: string[]) => `<ol>${items.map((i) => `<li><p>${i}</p></li>`).join("")}</ol>`;
const bullets = (items: string[]) => `<ul>${items.map((i) => `<li><p>${i}</p></li>`).join("")}</ul>`;

export const guideTemplates = (): readonly GuideTemplate[] => [
  {
    key: "task",
    name: t("Step-by-step task"),
    description: t("How to do one job, start to finish."),
    icon: "listOrdered",
    titleHint: t("e.g. Request a certificate of insurance"),
    html:
      `<h2>${t("When to use this guide")}</h2><p>${t("The job or situation this is for.")}</p>` +
      `<h2>${t("Before you start")}</h2>${bullets([t("Tools, materials or paperwork you'll need")])}` +
      `<h2>${t("Steps")}</h2>${steps([t("First step"), t("Next step"), t("Last step")])}` +
      `<h2>${t("Done when")}</h2>${checklist([t("What a finished job looks like")])}` +
      `<h2>${t("If something goes wrong")}</h2><div data-callout="warning"><p>${t("Who to call, and what not to do.")}</p></div>`,
  },
  {
    key: "job",
    name: t("Job description"),
    description: t("What a role does, each duty linked to its how-to."),
    icon: "users",
    titleHint: t("e.g. Office administrator"),
    html:
      `<p>${t("A sentence or two on what this job is for.")}</p>` +
      `<h2>${t("What you'll do")}</h2>${bullets([t("A duty. Select it and press ⌘K to link the guide for how it's done."), t("Another duty")])}` +
      `<h2>${t("What we're looking for")}</h2>${bullets([t("Experience, skills or licenses the job needs")])}` +
      `<h2>${t("Who they work with")}</h2><p>${t("Who they report to, and who they hand work to.")}</p>`,
  },
  {
    key: "safety",
    name: t("Safety procedure"),
    description: t("Hazards, gear and steps. Add a quiz and make it required."),
    icon: "alert",
    titleHint: t("e.g. Working near traffic"),
    html:
      `<div data-callout="important"><p>${t("Stop and ask if anything here doesn't match the job in front of you.")}</p></div>` +
      `<h2>${t("Hazards")}</h2>${bullets([t("What can hurt someone on this job")])}` +
      `<h2>${t("Protective gear")}</h2>${checklist([t("Gear everyone wears")])}` +
      `<h2>${t("Steps")}</h2>${steps([t("First step"), t("Next step")])}` +
      `<h2>${t("In an emergency")}</h2><p>${t("Who to call, and where the first-aid kit and fire extinguisher are.")}</p>`,
  },
  {
    key: "equipment",
    name: t("Equipment"),
    description: t("Daily checks, running it, and shutting it down."),
    icon: "wrench",
    titleHint: t("e.g. Sealcoat sprayer"),
    html:
      `<h2>${t("Before you start it")}</h2>${checklist([t("Fluids topped up"), t("Guards and hoses in place")])}` +
      `<h2>${t("Running it")}</h2>${steps([t("Start-up"), t("Use", { context: "step" })])}` +
      `<h2>${t("Shutting down and cleaning")}</h2>${steps([t("Shut-down"), t("Cleaning")])}` +
      `<h2>${t("Who to call")}</h2><p>${t("For repairs, parts or a breakdown on a job.")}</p>`,
  },
];

/** The same list, as an array that is read when it is used, so a place that holds it still reads it in the screen's language. */
export const GUIDE_TEMPLATES: readonly GuideTemplate[] = new Proxy([] as GuideTemplate[], {
  get: (_target, key) => {
    const list = guideTemplates();
    const value: unknown = Reflect.get(list, key);
    return typeof value === "function" ? value.bind(list) : value;
  },
});

export const templateFor = (key: string | null) => guideTemplates().find((template) => template.key === key) ?? null;
