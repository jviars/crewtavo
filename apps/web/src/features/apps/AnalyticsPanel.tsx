/**
 * Crewtavo - Website Analytics on its Apps page. Install turns it on and shows the line to paste
 * into the website, with where it goes on the usual site builders, and Check looks for it there.
 * Uninstall stops counting and keeps every number. The numbers are in Marketing → Website.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/Button";
import { confirm } from "@/components/ui/Confirm";
import { Field } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { Section } from "@/components/ui/Section";
import { SectionSkeleton } from "@/components/ui/Skeleton";
import { ErrorState } from "@/components/ui/States";
import { StatusPill } from "@/components/ui/StatusPill";
import { api } from "@/lib/api";
import { dateLocale, timeAgo } from "@/lib/format";
import { useSession } from "@/lib/session";
import styles from "./AnalyticsPanel.module.css";
import { CodeBlock, CodeRow, kit, Step, Steps } from "./PanelKit";
import { Select } from "@/components/ui/Select";
import { msg, T, t } from "@/lib/i18n";

/** What Check found on the website (routes/analytics.ts). */
export interface WebsiteCheck {
  at: string;
  found: boolean;
  url: string;
  problem?: string;
}

export interface AnalyticsSetup {
  enabled: boolean;
  /** The line to paste. */
  snippet: string;
  /** The website's address: last checked, or the business's own. */
  site: string | null;
  /** Once Check found the line: the website whose pages count. */
  counting: string | null;
  check: WebsiteCheck | null;
  /** The latest page view in the last two days, or the latest day with any before that. */
  last_visit_at: string | null;
  last_visit_day: string | null;
}

export function useAnalyticsSwitch() {
  const session = useSession();
  const queryClient = useQueryClient();
  const toggle = useMutation({
    mutationFn: (enabled: boolean) => api.post<{ enabled: boolean }>("/analytics/enabled", { enabled }),
    onSuccess: async (res) => {
      // Marketing's Website tab comes and goes with it (the company's settings).
      await session.refresh();
      await queryClient.invalidateQueries({ queryKey: ["apps"] });
      queryClient.invalidateQueries({ queryKey: ["analytics-setup"] });
      return res;
    },
    meta: { success: (res: { enabled: boolean }) => (res.enabled ? null : t("Website Analytics uninstalled")) },
  });
  const turnOff = async () => {
    const ok = await confirm({
      title: t("Uninstall Website Analytics?"),
      body: t("Crewtavo stops counting visits to your website right away. Everything counted so far is kept, and shows in Marketing again if you install it again. The line on your website does nothing until then."),
      confirmLabel: t("Uninstall"),
      danger: true,
    });
    if (ok) toggle.mutate(false);
  };
  return { toggle, turnOff };
}

const bold = (s: ReactNode) => <strong>{s}</strong>;
/** Code a developer reads as it is, in every language. */
const HEAD_TAG = <code className={kit.code}>{"<head>"}</code>; // i18n-ignore
const ROUTER_TAG = <code className={kit.code}>{"<ClientRouter />"}</code>; // i18n-ignore

/** A website builder and where the line goes in it. A site built by a developer gets DeveloperSteps. */
interface Builder { id: string; label: string; steps?: ReactNode[]; note?: ReactNode }

/** The line for GoDaddy: it names its page, since GoDaddy runs it in a frame of its own (services/analytics.ts). */
export const pageLine = (line: string, path = "/") => line.replace(" src=", ` data-page="${path}" src=`);

// From each builder's help pages (October 2026). Keep in step with the website-analytics page in the website docs.
const BUILDERS: Builder[] = [
  {
    id: "wix",
    label: msg("Wix"),
    steps: [
      <T key="1" text="In your site's dashboard, go to <strong>Settings</strong>, then <strong>Custom Code</strong> (under Development & integrations)." strong={bold} />,
      <T key="2" text="Click <strong>+ Add Custom Code</strong> at the top right and paste the line. Name it Crewtavo." strong={bold} />,
      <T key="3" text="Under <strong>Add Code to Pages</strong>, choose <strong>All pages</strong> and <strong>Load code once</strong>. Under <strong>Place Code in</strong>, choose <strong>Head</strong>." strong={bold} />,
      <T key="4" text="Click <strong>Apply</strong>." strong={bold} />,
    ],
    note: <T text="Wix only allows this on a paid plan with your own domain connected." />,
  },
  {
    id: "squarespace",
    label: msg("Squarespace"),
    steps: [
      <T key="1" text="Open <strong>Code Injection</strong>: in the <strong>Pages</strong> panel, scroll down to <strong>Website Tools</strong> and click <strong>Code Injection</strong>. (On some accounts it's under <strong>Settings</strong>, then <strong>Developer Tools</strong>.)" strong={bold} />,
      <T key="2" text="Paste the line into <strong>Header</strong>, after anything already there." strong={bold} />,
      <T key="3" text="Click <strong>Save</strong>." strong={bold} />,
    ],
    note: <T text="Needs the Core, Plus or Advanced plan (or Business or Commerce on older plans)." />,
  },
  {
    id: "wordpress",
    label: msg("WordPress"),
    steps: [
      <T key="1" text="In WordPress, go to <strong>Plugins</strong>, then <strong>Add New</strong>. Search for <strong>WPCode</strong> and install and activate <strong>WPCode – Insert Headers and Footers</strong>." strong={bold} />,
      <T key="2" text="Go to <strong>Code Snippets</strong>, then <strong>Header & Footer</strong>." strong={bold} />,
      <T key="3" text="Paste the line into <strong>Header</strong> and click <strong>Save Changes</strong>." strong={bold} />,
    ],
    note: <T text="On WordPress.com, plugins need a Business (Creator) plan or higher. WordPress sites hosted anywhere else work as they are." />,
  },
  {
    id: "godaddy",
    label: msg("GoDaddy"),
    steps: [
      <T key="1" text="GoDaddy's website builder has no place for code on every page, so add it to each page you want counted, starting with your home page." />,
      <T key="2" text="In the editor, add a section near the bottom of the page, search for <strong>HTML</strong> and add it. Set its height to 1 so it doesn't show." strong={bold} />,
      <T
        key="3"
        text={'Paste the line for GoDaddy below into <strong>Custom Code</strong>. On each other page, change {home} to that page\'s address, like {services}.'}
        strong={bold}
        home={<code className={kit.code}>data-page="/"</code>}
        services={<code className={kit.code}>"/services"</code>}
      />,
      <T key="4" text="Publish." />,
    ],
    note: <T text="GoDaddy runs custom code in a box of its own, so Crewtavo can't see where these visitors came from. Pages and visitors still count." />,
  },
  { id: "developer", label: msg("Built by a developer") },
  {
    id: "google-sites",
    label: msg("Google Sites"),
    note: <T text="Google Sites doesn't let a website add its own code to its pages, so Crewtavo can't count its visits. The booking form still works on it." />,
  },
  {
    id: "other",
    label: msg("Something else"),
    steps: [
      <T key="1" text="Look in your website's settings for <strong>Code injection</strong>, <strong>Custom code</strong>, <strong>Tracking code</strong> or <strong>Head HTML</strong>: a place for code on every page." strong={bold} />,
      <T key="2" text="Paste the line there (in the <strong>head</strong>, if it asks) and publish." strong={bold} />,
    ],
    note: <T text="A box for code on one page usually shows it in a frame of its own, and the line doesn't count visits from there. Ask whoever made your website to put it in the head of every page." />,
  },
];

type Framework = "astro" | "next" | "other";

/** For a site in code: the line in the layout every page uses. */
function DeveloperSteps({ line }: { line: string }) {
  const [framework, setFramework] = useState<Framework>("astro");
  const src = /src="([^"]+)"/.exec(line)?.[1] ?? "";
  const site = /data-site="([^"]+)"/.exec(line)?.[1];
  const component = `import Script from "next/script";\n\n// In app/layout.tsx (or pages/_app.tsx), inside <body>:\n<Script src="${src}"${site ? ` data-site="${site}"` : ""} strategy="afterInteractive" />`;
  const pick = (value: Framework, label: string) => <button type="button" aria-pressed={framework === value} onClick={() => setFramework(value)}>{label}</button>;
  return (
    <div className={styles.dev}>
      <div className="segmented" role="group" aria-label={t("Built with")}>
        {pick("astro", "Astro")}
        {pick("next", "Next.js")}
        {pick("other", t("Other"))}
      </div>
      {framework === "astro" ? (
        <Steps label={t("Steps for Astro")}>
          <Step><T text="Paste the line into the {head} of the layout every page uses, like {file}. Astro leaves it as it is." head={HEAD_TAG} file={<code className={kit.code}>src/layouts/Layout.astro</code>} /></Step>
          <Step><T text="With view transitions ({router}), each page people move to still counts." router={ROUTER_TAG} /></Step>
        </Steps>
      ) : framework === "next" ? (
        <Steps label={t("Steps for Next.js")}>
          <Step>
            <span>{t("Add it with Next.js's Script component in the root layout, so it loads once and counts every page people move to:")}</span>
            <CodeBlock code={component} what={t("Next.js Script component")} />
          </Step>
        </Steps>
      ) : (
        <Steps label={t("Steps for other sites")}>
          <Step><T text="Paste the line into the {head} of the template every page uses (Hugo, Eleventy, Jekyll, plain HTML), or of the app's {index} (React, Vue, Svelte)." head={HEAD_TAG} index={<code className={kit.code}>index.html</code>} /></Step>
          <Step>{t("Apps that change pages without reloading count each page too.")}</Step>
        </Steps>
      )}
    </div>
  );
}

/** Installed: the line, where it goes, and Check. */
export function AnalyticsPanel() {
  const session = useSession();
  const queryClient = useQueryClient();
  const setup = useQuery({
    queryKey: ["analytics-setup", session.company.id],
    queryFn: () => api.get<AnalyticsSetup>("/analytics/setup"),
    // Until the first visit arrives, look again every few seconds, so pasting the line shows here.
    refetchInterval: (q) => (q.state.data && !q.state.data.last_visit_at && !q.state.data.last_visit_day ? 10_000 : false),
  });
  const [builderId, setBuilderId] = useState(BUILDERS[0]!.id);
  // What's typed, once someone types; until then the website Crewtavo already knows.
  const [typed, setSite] = useState<string | null>(null);
  const site = typed ?? setup.data?.site ?? "";
  const check = useMutation({
    meta: { inline: true },
    mutationFn: () => api.post<{ site: string; check: WebsiteCheck; counting: string | null }>("/analytics/check", site.trim() ? { site: site.trim() } : {}),
    onSuccess: (res) => {
      setSite(res.site);
      queryClient.invalidateQueries({ queryKey: ["analytics-setup"] });
    },
  });

  if (setup.error) return <ErrorState error={setup.error} onRetry={() => setup.refetch()} />;
  if (!setup.data) return <div aria-busy="true" aria-label={t("Loading")}><SectionSkeleton rows={3} /></div>;
  const data = setup.data;
  const builder = BUILDERS.find((b) => b.id === builderId) ?? BUILDERS[0]!;
  const line = builder.id === "godaddy" ? pageLine(data.snippet) : data.snippet;
  const visited = data.last_visit_at ? timeAgo(data.last_visit_at) : data.last_visit_day ? t("on {date}", { date: new Date(`${data.last_visit_day}T12:00:00Z`).toLocaleDateString(dateLocale(), { month: "short", day: "numeric", timeZone: "UTC" }) }) : null;
  const result = check.data?.check ?? data.check;
  const working = Boolean(result?.found || visited);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    check.mutate();
  };

  return (
    <>
      <Section
        title={working ? t("Counting your website's visits") : t("Waiting for your website")}
        className={kit.panel}
        action={working && <Link to="/marketing?tab=website"><Icon name="marketing" size={14} />{t("See visits in Marketing")}</Link>}
      >
        <div className={styles.status} role="status">
          <StatusPill label={working ? t("Installed") : t("Not on your website yet")} tone={working ? "good" : "pending"} />
          <span className={kit.note}>
            {visited
              ? data.counting
                ? <T text="Last visit {visited} to <strong>{site}</strong>. Each visit shows in Marketing within a minute." strong={bold} visited={visited} site={data.counting} />
                : <T text="Last visit {visited}. Each visit shows in Marketing within a minute." visited={visited} />
              : <>{t("Once the line below is on your website, visits show up in Marketing within a minute of someone opening it.")}</>}
          </span>
        </div>
      </Section>

      <Section id="app-setup" title={t("Put this line on your website")} className={kit.panel}>
        <p className={kit.text}>{t("It goes on every page, in the part of the page called the head. It loads from your own Crewtavo, uses no cookies and keeps nothing that tells who a visitor is.")}</p>
        <CodeRow value={line} name={builder.id === "godaddy" ? t("The line for GoDaddy") : t("The line to paste")} done={t("Line copied")} />
        <Field label={t("Your website is on")} className={styles.builder}>
          <Select className="select" value={builder.id} onChange={(e) => setBuilderId(e.target.value)}>
            {BUILDERS.map((b) => <option key={b.id} value={b.id}>{t(b.label)}</option>)}
          </Select>
        </Field>
        {builder.id === "developer" ? (
          <DeveloperSteps line={data.snippet} />
        ) : builder.steps ? (
          <Steps label={t("Steps for {builder}", { builder: t(builder.label) })}>{builder.steps.map((step, i) => <Step key={`${builder.id}-${i}`}>{step}</Step>)}</Steps>
        ) : null}
        {builder.note && <p className={kit.note}>{builder.note}</p>}
      </Section>

      <Section title={t("Check your website")} className={kit.panel}>
        <p className={kit.note}>{t("After you publish, Crewtavo opens your home page and looks for the line. Once it finds it, only that website's pages count, so a copy of your site somewhere else doesn't add to your numbers.")}</p>
        <form className={styles.check} onSubmit={submit}>
          <input className="input" type="text" inputMode="url" autoComplete="url" spellCheck={false} placeholder="greenlawn.com" aria-label={t("Your website's address")} value={site} onChange={(e) => { setSite(e.target.value); check.reset(); }} />
          <Button type="submit" variant={working ? "secondary" : "primary"} icon="refresh" loading={check.isPending}>{t("Check", { context: "website" })}</Button>
        </form>
        {check.error && <span className="field-error" role="alert">{(check.error as Error).message}</span>}
        {result && !check.isPending && <CheckResult check={result} />}
      </Section>
    </>
  );
}

function CheckResult({ check }: { check: WebsiteCheck }) {
  const host = new URL(check.url).hostname.replace(/^www\./, "");
  // Found: a quiet status, as at the top. Only a line that's missing, which someone must fix, gets a callout.
  if (check.found) {
    return (
      <div className={styles.status} role="status">
        <StatusPill label={t("Installed on {host}", { host })} tone="good" />
        <span className={kit.note}>{t("Checked {when}", { when: timeAgo(check.at) })}</span>
      </div>
    );
  }
  return (
    <div className="callout callout-warning" role="status">
      <Icon name="alert" size={16} />
      <div className="grow">
        <div>{check.problem ?? t("The line isn't on {host} yet. Paste it, publish your website, and check again.", { host })}</div>
        {t("Checked {when}", { when: timeAgo(check.at) })}
      </div>
    </div>
  );
}
