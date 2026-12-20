/**
 * Crewtavo - Website Forms on its Apps page, the way Formspree works. Install makes a form with its
 * own address: put the address in the action of the form on your website (or paste a form that's
 * ready to go), and each message lands in Requests and the inboxes listed here. Uninstall stops
 * taking messages and keeps every form, its address and its requests (routes/websiteForms.ts).
 *
 * Crewtavo - Careers uses the same page for its careers forms (kind "careers"): each application
 * lands in Applicants, résumé and all, instead of Requests.
 *
 * Keep bots out, on each form: the hidden field and the limits every form has, and on top of them
 * Crewtavo's own check (one line on the website) or Cloudflare Turnstile (the business's own keys,
 * whose secret key is tested before they're saved). A check that's on only watches: the card says
 * when a message last came through with it and how many came without, and it's the owner's or
 * admin's own button that makes the form start refusing those, once a test has come through.
 */
import { exampleApplicationForm } from "@crewtavo/core/careers";
import { botCheckLines, exampleForm, type BotCheck } from "@crewtavo/core/websiteForms";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Button, cx, Spinner, useJustDone } from "@/components/ui/Button";
import { confirm } from "@/components/ui/Confirm";
import { Field } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { Menu, type MenuEntry } from "@/components/ui/Menu";
import { Section } from "@/components/ui/Section";
import { SectionSkeleton } from "@/components/ui/Skeleton";
import { ErrorState } from "@/components/ui/States";
import { StatusPill } from "@/components/ui/StatusPill";
import { api } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import { formatDate, timeAgo } from "@/lib/format";
import { useSession } from "@/lib/session";
import { toast } from "@/lib/toast";
import { CodeBlock, CodeRow, Fold, kit, Step, Steps } from "./PanelKit";
import styles from "./WebsiteFormsPanel.module.css";
import { msg, T, t } from "@/lib/i18n";

/** A name or value as a developer reads it, the same in every language. */
const code = (text: string) => <code className={kit.code}>{text}</code>;
/** The same, as the function a <T> sentence draws <code>…</code> with. */
const asCode = (text: ReactNode) => <code className={kit.code}>{text}</code>;
const asStrong = (text: ReactNode) => <strong>{text}</strong>;

export interface WebsiteForm {
  id: string;
  key: string;
  name: string;
  email_to: string[];
  redirect_url: string | null;
  allowed_sites: string[];
  /** What keeps bots out beyond the hidden field. Older servers leave these seven out. */
  bot_check?: BotCheck;
  /** When a message last came through with the check. */
  bot_check_passed_at?: string | null;
  /** Messages kept while the check was on that came without it, and when the last one was. */
  bot_check_missed?: number;
  bot_check_missed_at?: string | null;
  /** Refusing messages without the check since then; null while it only watches. */
  bot_check_armed_at?: string | null;
  bots_blocked?: number;
  last_blocked_at?: string | null;
  created_at: string;
  /** Where the form sends: https://<this Crewtavo>/f/<key>. */
  url: string;
  last_message_at: string | null;
}

export type FormKind = "contact" | "careers";

export interface WebsiteFormsSetup {
  enabled: boolean;
  /** Whether this Crewtavo can send email: without it, messages only show in Requests. */
  email_ready: boolean;
  /** The business has a promo code turned on, so the form to paste has a box for one. Older servers leave it out. */
  promo_codes?: boolean;
  /** The business's Turnstile site key, once it saved its keys (for all its forms). */
  turnstile_site_key?: string | null;
  /** The keys are saved, but this Crewtavo can't read the secret one any more: nothing is checked until they're entered again. */
  turnstile_keys_unreadable?: boolean;
  forms: WebsiteForm[];
}

export function useWebsiteFormsSwitch(kind: FormKind = "contact") {
  const session = useSession();
  const queryClient = useQueryClient();
  const careers = kind === "careers";
  const toggle = useMutation({
    mutationFn: (enabled: boolean) => api.post<{ enabled: boolean }>("/website-forms/enabled", { enabled, kind }),
    onSuccess: async (res) => {
      // Careers adds Applicants to the sidebar, from the company's settings.
      if (careers) await session.refresh();
      await queryClient.invalidateQueries({ queryKey: ["apps"] });
      queryClient.invalidateQueries({ queryKey: ["website-forms"] });
      return res;
    },
    meta: { success: (res: { enabled: boolean }) => (res.enabled ? null : careers ? t("Careers uninstalled") : t("Website Forms uninstalled")) },
  });
  const turnOff = async () => {
    const ok = await confirm({
      title: careers ? t("Uninstall Careers?") : t("Uninstall Website Forms?"),
      body: careers
        ? t("Your website's Apply form stops sending to Crewtavo right away, and people who fill it in are told it wasn't sent. Applicants leaves the sidebar, but every applicant and résumé is kept and every form keeps its address, so installing it again picks up where you left off.")
        : t("Forms on your website stop sending to Crewtavo right away, and people who fill one in are told it wasn't sent. Every form keeps its address and its messages stay in Requests, so installing it again picks up where you left off."),
      confirmLabel: t("Uninstall"),
      danger: true,
    });
    if (ok) toggle.mutate(false);
  };
  return { toggle, turnOff };
}

const list = (text: string) => text.split(/[,\s;]+/).map((s) => s.trim()).filter(Boolean);

/** Installed: each form's address, who gets its email, and the rest of its settings. */
export function WebsiteFormsPanel({ kind = "contact" }: { kind?: FormKind }) {
  const session = useSession();
  const queryClient = useQueryClient();
  const careers = kind === "careers";
  const setup = useQuery({
    queryKey: ["website-forms", session.company.id, kind],
    queryFn: () => api.get<WebsiteFormsSetup>(careers ? "/website-forms?kind=careers" : "/website-forms"),
    // Until the first message arrives, look again every few seconds, so a test from the website shows here.
    // The same while a form's bot check waits for a test to come through with it.
    refetchInterval: (q) => {
      const forms = q.state.data?.forms ?? [];
      const waiting = forms.some((f) => (f.bot_check ?? "off") !== "off" && !f.bot_check_passed_at);
      return forms.length && (waiting || !forms.some((f) => f.last_message_at)) ? 10_000 : false;
    },
  });
  const [adding, setAdding] = useState<string | null>(null);
  const add = useMutation({
    mutationFn: (name: string) => api.post<WebsiteForm>("/website-forms", { name, kind }),
    onSuccess: () => {
      setAdding(null);
      queryClient.invalidateQueries({ queryKey: ["website-forms"] });
    },
    meta: { success: t("Form added") },
  });

  if (setup.error) return <ErrorState error={setup.error} onRetry={() => setup.refetch()} />;
  if (!setup.data) return <div aria-busy="true" aria-label={t("Loading")}><SectionSkeleton rows={3} /></div>;
  const { forms, email_ready, promo_codes = false, turnstile_site_key: siteKey = null, turnstile_keys_unreadable: keysUnreadable = false } = setup.data;
  const submitAdd = (e: FormEvent) => {
    e.preventDefault();
    if (adding?.trim()) add.mutate(adding.trim());
  };

  return (
    <>
      {!email_ready && (
        <div className="callout callout-warning" role="status">
          <Icon name="mail" size={16} />
          <div className="grow">
            {careers
              ? <T text="Email isn't set up in Crewtavo yet, so applications only show in Applicants. <link>Connect your email</link> to get each one in your inbox too." link={(s) => <Link to="/settings?tab=email" className="strong">{s}</Link>} />
              : <T text="Email isn't set up in Crewtavo yet, so messages only show in Requests. <link>Connect your email</link> to get each one in your inbox too." link={(s) => <Link to="/settings?tab=email" className="strong">{s}</Link>} />}
          </div>
        </div>
      )}
      {forms.map((form, i) => <FormCard key={form.id} form={form} first={i === 0} kind={kind} promoBox={promo_codes} siteKey={siteKey} keysUnreadable={keysUnreadable} />)}
      <Section id="website-forms-add" title={forms.length ? t("Another form") : t("Add a form")} className={kit.panel}>
        <p className={kit.note}>
          {careers
            ? t("One for each website, or a separate one for seasonal hiring: each gets its own address and its own people to email.")
            : t("A quote form and a contact form, or one for each website: each gets its own address, and its name on each request.")}
        </p>
        {adding === null ? (
          <div className={kit.actions}><Button icon="plus" onClick={() => setAdding("")}>{t("Add a form")}</Button></div>
        ) : (
          <form className={styles.addForm} onSubmit={submitAdd}>
            <input className="input" autoFocus maxLength={80} placeholder={careers ? t("Seasonal crew") : t("Quote form")} aria-label={t("The new form's name")} value={adding} onChange={(e) => setAdding(e.target.value)} />
            <Button type="submit" variant="primary" loading={add.isPending} disabled={!adding.trim()}>{t("Add")}</Button>
            <Button variant="ghost" onClick={() => setAdding(null)}>{t("Cancel")}</Button>
          </form>
        )}
      </Section>
    </>
  );
}

/**
 * One form, as a section of its own: whether messages are coming, how to point a website's form at
 * it (in steps, each value with Copy), a form to paste, who gets its email, keeping bots out and the
 * rest of its settings. Copying, a new address and deleting it are in its menu.
 */
function FormCard({ form, first, kind, promoBox, siteKey, keysUnreadable }: { form: WebsiteForm; first: boolean; kind: FormKind; promoBox: boolean; siteKey: string | null; keysUnreadable: boolean }) {
  const careers = kind === "careers";
  const queryClient = useQueryClient();
  const [name, setName] = useState(form.name);
  const [emails, setEmails] = useState(form.email_to.join(", "));
  const [ownPage, setOwnPage] = useState(Boolean(form.redirect_url));
  const [redirect, setRedirect] = useState(form.redirect_url ?? "");
  const [sites, setSites] = useState(form.allowed_sites.join(", "));
  const savedCheck: BotCheck = form.bot_check ?? "off";
  const [check, setCheck] = useState<BotCheck>(savedCheck);
  // Removing the Turnstile keys turns the check off on the server, for every form that used it.
  useEffect(() => setCheck(savedCheck), [savedCheck]);
  // Turnstile can't be saved for a form until the business's keys are (saving the keys saves it, below).
  const checkReady = check !== "turnstile" || (Boolean(siteKey) && !keysUnreadable);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["website-forms"] });

  const changes = {
    ...(name.trim() !== form.name ? { name: name.trim() } : {}),
    ...(list(emails).join(",") !== form.email_to.join(",") ? { email_to: list(emails) } : {}),
    ...((ownPage ? redirect.trim() : "") !== (form.redirect_url ?? "") ? { redirect_url: ownPage ? redirect.trim() || null : null } : {}),
    ...(list(sites).join(",") !== form.allowed_sites.join(",") ? { allowed_sites: list(sites) } : {}),
    ...(check !== savedCheck && checkReady ? { bot_check: check } : {}),
  };
  const dirty = Object.keys(changes).length > 0;
  const save = useMutation({
    mutationFn: () => api.patch<WebsiteForm>(`/website-forms/${form.id}`, changes),
    onSuccess: (saved) => {
      // In one spelling, as it was saved: greenlawn.com for https://www.greenlawn.com/contact.
      setEmails(saved.email_to.join(", "));
      setSites(saved.allowed_sites.join(", "));
      setRedirect(saved.redirect_url ?? "");
      setOwnPage(Boolean(saved.redirect_url));
      void refresh();
    },
  });
  const newAddress = useMutation({
    mutationFn: () => api.post<WebsiteForm>(`/website-forms/${form.id}/address`),
    onSuccess: () => {
      toast.success(t("New address made"), {
        description: savedCheck === "script" ? t("Put it in your form's action, and swap the check's line for the new one: it has the address in it.") : savedCheck === "turnstile" ? t("Put it in your form's action. The check refuses nothing until you say so again.") : t("Put it in your form's action."),
      });
      void refresh();
    },
  });
  const remove = useMutation({
    mutationFn: () => api.delete(`/website-forms/${form.id}`),
    onSuccess: refresh,
    meta: { success: t("{name} deleted", { name: form.name }) },
  });
  const justSaved = useJustDone(save);

  // A careers form sends its résumé along: multipart, or the file never leaves the browser.
  const opening = careers ? `<form action="${form.url}" method="POST" enctype="multipart/form-data">` : `<form action="${form.url}" method="POST">`;
  // The form to paste comes with the check that's chosen, once it can be used.
  const exampleCheck = { botCheck: checkReady ? check : "off", siteKey } as const;
  const example = careers ? exampleApplicationForm(form.url, exampleCheck) : exampleForm(form.url, { promo: promoBox, ...exampleCheck });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (dirty) save.mutate();
  };
  const askNewAddress = async () => {
    const ok = await confirm({
      title: t("Get a new address for {name}?", { name: form.name }),
      body: [
        t("The address on your website stops taking messages right away. Put the new one in your form's action straight after. Use this when bots have found your form."),
        savedCheck === "script" ? t("The check's line on your website has the address in it too, so swap that for the new line. Until a test comes through with it and you say so again, nothing is refused.") : savedCheck === "turnstile" ? t("The check starts over with it: nothing is refused until a test comes through and you say so again.") : "",
      ].filter(Boolean).join(" "),
      confirmLabel: t("Get a new address"),
    });
    if (ok) newAddress.mutate();
  };
  const askDelete = async () => {
    const ok = await confirm({
      title: t("Delete {name}?", { name: form.name }),
      body: careers ? t("Its address stops taking applications right away. The applicants it brought in stay in Applicants.") : t("Its address stops taking messages right away. The messages it already sent stay in Requests."),
      confirmLabel: t("Delete"),
      danger: true,
    });
    if (ok) remove.mutate();
  };
  const more: MenuEntry[] = [
    { label: t("Copy the address"), icon: "copy", kbd: "C", onSelect: () => copyText(form.url, t("Address copied")) },
    { label: t("Copy a form to paste"), icon: "code", onSelect: () => copyText(example, t("Form copied")) },
    { separator: true },
    { label: t("Get a new address"), icon: "refresh", description: t("When bots have found your form"), disabled: newAddress.isPending, onSelect: askNewAddress },
    { separator: true },
    { label: t("Delete form"), icon: "trash", danger: true, disabled: remove.isPending, onSelect: askDelete },
  ];

  return (
    <Section id={first ? "app-setup" : undefined} title={form.name} className={kit.panel} action={<Menu items={more} label={t("More for {name}", { name: form.name })} title={form.name} />}>
      <div className={styles.status} role="status">
        <StatusPill label={form.last_message_at ? (careers ? t("Taking applications") : t("Taking messages")) : careers ? t("Waiting for an application") : t("Waiting for a message")} tone={form.last_message_at ? "good" : "pending"} />
        <span className={kit.note}>
          {form.last_message_at
            ? careers
              ? <T text="Last application {when}. <link>See them in Applicants</link>" when={timeAgo(form.last_message_at)} link={(s) => <Link to="/applicants">{s}</Link>} />
              : <T text="Last message {when}. <link>See them in Requests</link>" when={timeAgo(form.last_message_at)} link={(s) => <Link to="/requests?from=website">{s}</Link>} />
            : <T text="Send a test from your website once the address is in your form. It shows up here and in {where} within seconds." where={careers ? t("Applicants") : t("Requests")} />}
        </span>
        {(newAddress.isPending || remove.isPending) && <Spinner size={14} label={remove.isPending ? t("Deleting") : t("Making a new address")} />}
      </div>

      <Steps label={t("Point your website's form here")}>
        <Step>
          <span>{t("Point your form at this address.")}</span>
          <CodeRow label={t("Address")} value={form.url} name={t("The form's address")} done={t("Address copied")} />
        </Step>
        <Step>
          <span>
            {careers
              ? <T text="In your website's form, set the {action} to it and the {method} to POST, with {enctype} so résumés come along:" action={code("action")} method={code("method")} enctype={code('enctype="multipart/form-data"')} />
              : <T text="In your website's form, set the {action} to it and the {method} to POST:" action={code("action")} method={code("method")} />}
          </span>
          <CodeRow label={t("First line")} value={opening} name={t("Your form's first line")} />
          {careers ? (
            <p className={kit.note}>
              <T
                text="Fields named <strong>name</strong>, <strong>email</strong>, <strong>phone</strong>, <strong>position</strong>, <strong>start_date</strong>, <strong>availability</strong>, <strong>pay</strong>, <strong>experience</strong>, <strong>drivers_license</strong>, <strong>location</strong> and <strong>message</strong> fill in the applicant, in the usual spellings of each. Anything else your form asks comes along too. A file field named <strong>resume</strong> is their résumé: up to 3 files of 10 MB each, PDF, Word or a photo. <code>_gotcha</code>, <code>_subject</code> and <code>_next</code> work as they do with Formspree. <code>_next</code> only goes to your own website: the one in Settings → Company, your thank-you page's, or one you only take messages from."
                strong={asStrong}
                code={asCode}
              />
            </p>
          ) : (
            <p className={kit.note}>
              <T
                text="Fields named <strong>name</strong>, <strong>email</strong>, <strong>phone</strong>, <strong>address</strong> and <strong>message</strong> fill in the client and the request. A field named <strong>promo</strong>, <strong>promo_code</strong>, <strong>promocode</strong>, <strong>coupon</strong>, <strong>coupon_code</strong> or <strong>discount_code</strong> (in any case, with spaces or dashes too) is checked as a promo code. A valid one is ready to apply on the quote. Anything else your form asks comes along with the message. Moving from Formspree? Change the action to this address: <code>_gotcha</code>, <code>_subject</code>, <code>_next</code> and <code>_replyto</code> work the same. <code>_next</code> only goes to your own website: the one in Settings → Company, your thank-you page's, or one you only take messages from."
                strong={asStrong}
                code={asCode}
              />
            </p>
          )}
        </Step>
      </Steps>

      <Fold summary={t("Need a form? Copy one that's ready to paste")}>
        <CodeBlock code={example} what={t("A form to paste")} done={t("Form copied")} />
        <p className={kit.note}>{t("Paste it where the form should go, in your site builder's HTML or Code block. It takes your website's own fonts and colors.")}</p>
      </Fold>

      <form className={kit.form} onSubmit={submit}>
        <Field
          label={careers ? t("Email each application to") : t("Email each message to")}
          hint={careers
            ? t("Up to 5 addresses, separated by commas. Reply to the email to answer the applicant; their résumé stays in Crewtavo. Leave it empty to only see applications in Applicants.")
            : t("Up to 5 addresses, separated by commas. Reply to the email to answer whoever sent it. Leave it empty to only see messages in Requests.")}
        >
          <input className="input" type="text" inputMode="email" autoComplete="off" spellCheck={false} placeholder="office@greenlawn.com" value={emails} onChange={(e) => setEmails(e.target.value)} />
        </Field>

        <div className={styles.folds}>
          <BotCheckSettings form={form} careers={careers} check={check} onCheck={setCheck} siteKey={siteKey} keysUnreadable={keysUnreadable} />

          <Fold summary={t("More settings")}>
            <Field label={t("Form name")} hint={careers ? t("Shown on each applicant it brings in, for the people who set up apps.") : t("Each request from it is called this, unless the form sends a _subject.")}>
              <input className="input" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
            <Field label={t("After someone sends it")}>
              <div className={styles.after}>
                <div className="segmented" role="group" aria-label={t("After someone sends it")}>
                  <button type="button" aria-pressed={!ownPage} onClick={() => setOwnPage(false)}>{t("A thank-you page from Crewtavo")}</button>
                  <button type="button" aria-pressed={ownPage} onClick={() => setOwnPage(true)}>{t("My own page")}</button>
                </div>
                {ownPage && (
                  <input className="input" type="text" inputMode="url" spellCheck={false} placeholder="https://greenlawn.com/thanks" aria-label={t("Your thank-you page's address")} value={redirect} onChange={(e) => setRedirect(e.target.value)} />
                )}
              </div>
            </Field>
            <Field label={t("Only take messages from")} optional hint={t("Your website, like greenlawn.com, so a copy of your form somewhere else can't send to Crewtavo. Leave it empty to take messages from any website.")}>
              <input className="input" type="text" inputMode="url" autoComplete="off" spellCheck={false} placeholder="greenlawn.com" value={sites} onChange={(e) => setSites(e.target.value)} />
            </Field>
          </Fold>
        </div>

        <div className={kit.save}>
          <Button type="submit" loading={save.isPending} done={justSaved} disabled={!dirty && !justSaved}>{t("Save changes")}</Button>
          {dirty && !save.isPending && <span className={kit.saveNote}>{t("Unsaved changes")}</span>}
        </div>
      </form>
    </Section>
  );
}

const CHECK_NAMES: Record<BotCheck, string> = { off: msg("Hidden field only"), script: msg("Crewtavo's check"), turnstile: msg("Cloudflare Turnstile") };

/** What each choice stops and what it needs, said plainly. */
const CHECK_NOTES: Record<BotCheck, string> = {
  off: msg("Nothing to add to your website. A bot that leaves the hidden field empty and stays under the limits still gets through."),
  script: msg("One line added to your website, and no account. It stops bots that don't run a real browser, which is most of them. Visitors see nothing. A bot that does run a browser can still get through."),
  turnstile: msg("Cloudflare's check: a small box above the button that most visitors never have to click. It stops most bots, including many that run a real browser. It needs a free Cloudflare account."),
};

/**
 * Keep bots out: what every form already does, the form's own check, the lines the website needs
 * for it, and what the check has seen: nothing yet, messages with it and without it, or that it's
 * refusing the ones without. The choice is saved with the rest of the card (Save changes); the
 * Turnstile keys, and starting or stopping refusing, save by themselves.
 */
function BotCheckSettings({ form, careers, check, onCheck, siteKey, keysUnreadable }: { form: WebsiteForm; careers: boolean; check: BotCheck; onCheck: (check: BotCheck) => void; siteKey: string | null; keysUnreadable: boolean }) {
  const queryClient = useQueryClient();
  const saved: BotCheck = form.bot_check ?? "off";
  const passedAt = form.bot_check_passed_at ?? null;
  const armedAt = form.bot_check_armed_at ?? null;
  const missed = form.bot_check_missed ?? 0;
  const blocked = form.bots_blocked ?? 0;
  // "1 application", "3 messages": the number as people read it, with what was counted.
  const count = (n: number) => careers
    ? t.plural(n, { one: "{count} application", other: "{count} applications" }, { count: n === 1 ? 1 : n.toLocaleString() })
    : t.plural(n, { one: "{count} message", other: "{count} messages" }, { count: n === 1 ? 1 : n.toLocaleString() });
  const keysReady = Boolean(siteKey) && !keysUnreadable;
  const checkName = t(CHECK_NAMES[saved]);
  const state = saved === "off" ? t(CHECK_NAMES.off)
    : saved === "turnstile" && keysUnreadable ? t("{check}, not checking", { check: checkName })
    : armedAt ? (careers ? t("{check}, refusing applications without it", { check: checkName }) : t("{check}, refusing messages without it", { check: checkName }))
    : passedAt ? t("{check}, watching", { check: checkName })
    : t("{check}, waiting for a test", { check: checkName });
  const lines = check === "turnstile" && !siteKey ? [] : botCheckLines(form.url, check, siteKey);
  const theLine = t.plural(lines.length, { one: "the line", other: "the lines" });
  const refuses = useMutation({
    mutationFn: (on: boolean) => api.patch<WebsiteForm>(`/website-forms/${form.id}`, { bot_check_refuses: on }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["website-forms"] }),
    meta: {
      success: (_: unknown, on: boolean) => on
        ? (careers ? t("Refusing applications without the check") : t("Refusing messages without the check"))
        : (careers ? t("No longer refusing: applications without the check come in again") : t("No longer refusing: messages without the check come in again")),
    },
  });
  const startRefusing = async () => {
    const ok = await confirm({
      title: careers ? t("Start refusing applications without the check?") : t("Start refusing messages without the check?"),
      body: [
        careers
          ? t.plural(lines.length, {
            one: "Every page that has this form needs {line} first. Someone who sends from a page without it will be told their application wasn't sent, and to call you instead.",
            other: "Every page that has this form needs {line} first. Someone who sends from a page without them will be told their application wasn't sent, and to call you instead.",
          }, { line: theLine })
          : t.plural(lines.length, {
            one: "Every page that has this form needs {line} first. Someone who sends from a page without it will be told their message wasn't sent, and to call you instead.",
            other: "Every page that has this form needs {line} first. Someone who sends from a page without them will be told their message wasn't sent, and to call you instead.",
          }, { line: theLine }),
        missed > 0 ? t.plural(missed, { one: "{count} came without the check since it was turned on.", other: "{count} came without the check since it was turned on." }, { count: count(missed) }) : "",
        t("You can stop refusing whenever you like."),
      ].filter(Boolean).join(" "),
      confirmLabel: t("Start refusing"),
    });
    if (ok) refuses.mutate(true);
  };

  return (
    <Fold summary={t("Keep bots out")} note={state}>
      <p className={kit.note}>
        {careers
          ? <T text="Every form already has a hidden field that only bots fill in (the {gotcha} line in the form to paste), and a limit on how many applications one visitor, or everyone together, can send in an hour." gotcha={code("_gotcha")} />
          : <T text="Every form already has a hidden field that only bots fill in (the {gotcha} line in the form to paste), and a limit on how many messages one visitor, or everyone together, can send in an hour." gotcha={code("_gotcha")} />}
        {blocked > 0 && <> <strong>{form.last_blocked_at ? t("{count} turned away, the last one {when}.", { count: count(blocked), when: timeAgo(form.last_blocked_at) }) : t("{count} turned away.", { count: count(blocked) })}</strong></>}
      </p>
      <div className={styles.choice}>
        <div className="segmented" role="group" aria-label={t("What else keeps bots out")}>
          {(["off", "script", "turnstile"] as const).map((choice) => (
            <button key={choice} type="button" aria-pressed={check === choice} onClick={() => onCheck(choice)}>{t(CHECK_NAMES[choice])}</button>
          ))}
        </div>
        <p className={kit.note}>{t(CHECK_NOTES[check])}</p>
      </div>

      {check === "turnstile" && <TurnstileKeys siteKey={siteKey} unreadable={keysUnreadable} formId={form.id} choosing={saved !== "turnstile"} />}

      {lines.length > 0 && (
        <div className={styles.group}>
          <p className={kit.label}>{lines.length === 1 ? t("Add this line to your website") : t("Add these lines to your website")}</p>
          {lines.map(({ where, line, place }) => (
            <div key={line} className={styles.line}>
              <span className={kit.hint}>{place === "inside" && careers ? t("Inside the form, above its Apply button") : where}:</span>
              <CodeRow value={line} name={where} />
            </div>
          ))}
          <p className={cx(kit.note, kit.small)}>{t.plural(lines.length, { one: "The form to paste, above, has it already.", other: "The form to paste, above, has them already." })}</p>
        </div>
      )}

      {check !== "off" && (check !== "turnstile" || keysReady) && (
        check !== saved ? (
          <p className={kit.note} role="status">{t("Save changes to turn it on. It only watches at first: nothing is refused until a test has come through with it and you say so here.")}</p>
        ) : armedAt ? (
          <div className={styles.group}>
            <div className="callout callout-good" role="status">
              <Icon name="check" size={16} />
              <div className="grow">
                <div>{careers ? t("Refusing applications without the check since {date}.", { date: formatDate(armedAt) }) : t("Refusing messages without the check since {date}.", { date: formatDate(armedAt) })}</div>
                {t("Whoever sends one is told it wasn't sent, how to send it again, and to call you instead.")}
                {passedAt && <> {t("The last one with the check came through {when}.", { when: timeAgo(passedAt) })}</>}
              </div>
            </div>
            <div className={kit.actions}><Button size="sm" loading={refuses.isPending} onClick={() => refuses.mutate(false)}>{t("Stop refusing")}</Button></div>
          </div>
        ) : passedAt ? (
          <div className={styles.group}>
            <div className="callout callout-info" role="status">
              <Icon name="check" size={16} />
              <div className="grow">
                <div>{careers ? t("The check is on your website: an application last came through with it {when}. Nothing is refused yet.", { when: timeAgo(passedAt) }) : t("The check is on your website: a message last came through with it {when}. Nothing is refused yet.", { when: timeAgo(passedAt) })}</div>
                {missed > 0
                  ? <>
                    {form.bot_check_missed_at
                      ? t.plural(missed, { one: "{count} came without it since it was turned on, the last one {when}.", other: "{count} came without it since it was turned on, the last one {when}." }, { count: count(missed), when: timeAgo(form.bot_check_missed_at) })
                      : t.plural(missed, { one: "{count} came without it since it was turned on.", other: "{count} came without it since it was turned on." }, { count: count(missed) })}
                    {" "}
                    {t("A page that has this form may be missing {line}, or {bots}: Crewtavo can't tell which.", { line: theLine, bots: missed === 1 ? t("that was a bot") : t("those were bots") })}
                  </>
                  : <>{t("None has come without it since it was turned on.")}</>}
              </div>
            </div>
            <div className={kit.actions}><Button size="sm" loading={refuses.isPending} onClick={startRefusing}>{careers ? t("Start refusing applications without it") : t("Start refusing messages without it")}</Button></div>
          </div>
        ) : (
          <div className="callout" role="status">
            <Icon name="clock" size={16} />
            <div className="grow">
              <div>{t("Waiting for a test.")}</div>
              {careers
                ? missed > 0
                  ? t.plural(missed, { one: "Send an application from your website with {line} added. Nothing is refused: applications come in as before, and {count} has come without the check so far.", other: "Send an application from your website with {line} added. Nothing is refused: applications come in as before, and {count} have come without the check so far." }, { line: theLine, count: count(missed) })
                  : t("Send an application from your website with {line} added. Nothing is refused: applications come in as before.", { line: theLine })
                : missed > 0
                  ? t.plural(missed, { one: "Send a message from your website with {line} added. Nothing is refused: messages come in as before, and {count} has come without the check so far.", other: "Send a message from your website with {line} added. Nothing is refused: messages come in as before, and {count} have come without the check so far." }, { line: theLine, count: count(missed) })
                  : t("Send a message from your website with {line} added. Nothing is refused: messages come in as before.", { line: theLine })}
            </div>
          </div>
        )
      )}
    </Fold>
  );
}

/**
 * The business's Turnstile keys, for all its forms: saved only once Cloudflare has taken the secret
 * key. With keys saved: which site key, and changing or removing them. `choosing`: this form isn't
 * on Turnstile yet, so saving the keys saves that choice for it too.
 */
function TurnstileKeys({ siteKey, unreadable, formId, choosing }: { siteKey: string | null; unreadable: boolean; formId: string; choosing: boolean }) {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [site, setSite] = useState("");
  const [secret, setSecret] = useState("");
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["website-forms"] });
  const save = useMutation({
    mutationFn: async () => {
      await api.put<{ turnstile_site_key: string }>("/website-forms/turnstile", { site_key: site.trim(), secret_key: secret.trim() });
      // Turnstile was chosen for this form before there were keys: now it can be saved.
      if (choosing) await api.patch<WebsiteForm>(`/website-forms/${formId}`, { bot_check: "turnstile" });
    },
    onSuccess: () => {
      setEditing(false);
      setSite("");
      setSecret("");
    },
    // The keys may have saved even when the form's choice didn't.
    onSettled: refresh,
    // What Cloudflare said about the keys is shown here, beside them.
    meta: { success: choosing ? t("Turnstile keys saved, and this form uses them") : t("Turnstile keys saved"), inline: true },
  });
  const remove = useMutation({
    mutationFn: () => api.delete("/website-forms/turnstile"),
    onSuccess: refresh,
    meta: { success: t("Turnstile keys removed") },
  });
  const ready = Boolean(site.trim() && secret.trim());
  // The card around this is a form of its own: Enter in one of the two boxes saves the keys, not the card.
  const onEnter = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    if (ready && !save.isPending) save.mutate();
  };

  if (siteKey && !unreadable && !editing) {
    return (
      <div className={styles.group}>
        <CodeRow label={t("Turnstile site key")} value={siteKey} />
        <p className={cx(kit.note, kit.small)}>{t("Your Turnstile keys are saved, for all your forms. The secret key is kept encrypted and never shown.")}</p>
        <div className={kit.actions}>
          <Button size="sm" onClick={() => setEditing(true)}>{t("Change keys")}</Button>
          <Button
            size="sm"
            variant="ghost"
            loading={remove.isPending}
            onClick={async () => {
              const ok = await confirm({
                title: t("Remove your Turnstile keys?"),
                body: t("Every form that uses Turnstile goes back to the hidden field only, right away. Take the Turnstile lines off your website too, or visitors keep seeing a check that does nothing."),
                confirmLabel: t("Remove keys"),
                danger: true,
              });
              if (ok) remove.mutate();
            }}
          >
            {t("Remove keys")}
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div className={styles.group}>
      {unreadable && (
        <div className="callout callout-warning" role="status">
          <Icon name="alert" size={16} />
          <div className="grow">
            <div>{t("Nothing is being checked.")}</div>
            {t("Turnstile keys were saved, but this Crewtavo can't read the secret key any more (its encryption key changed, or it was restored somewhere new). Enter both keys again.")}
          </div>
        </div>
      )}
      <p className={kit.label}>{siteKey && !unreadable ? t("New Turnstile keys") : t("Your Turnstile keys")}</p>
      <p className={kit.note}>
        <T text="In <link>Cloudflare</link>, open Turnstile, add a widget for your website's address, and copy its two keys here. They're used for all your forms. The secret key is tested with Cloudflare before anything is saved. The site key can't be tested, so copy it carefully: a wrong one shows an error on your website where the check should be." link={(s) => <a href="https://dash.cloudflare.com/?to=/:account/turnstile" target="_blank" rel="noopener noreferrer">{s}</a>} />
        {siteKey && !unreadable && <> {t("With new keys, your forms on Turnstile stop refusing and wait for a test again, since your website still has the old site key.")}</>}
      </p>
      {choosing && <p className={kit.note} role="status">{t("This form isn't using Turnstile yet. Save your keys and it will.")}</p>}
      <div className={kit.fields}>
        <Field label={t("Site key")}>
          <input className="input" type="text" autoComplete="off" spellCheck={false} placeholder="0x4AAAAAAA..." maxLength={200} value={site} onChange={(e) => { setSite(e.target.value); save.reset(); }} onKeyDown={onEnter} />
        </Field>
        <Field label={t("Secret key")} hint={t("Kept encrypted, and never shown again.")}>
          <input className="input" type="password" autoComplete="off" spellCheck={false} maxLength={200} value={secret} onChange={(e) => { setSecret(e.target.value); save.reset(); }} onKeyDown={onEnter} />
        </Field>
      </div>
      {save.error && <span className="field-error" role="alert">{(save.error as Error).message}</span>}
      <div className={kit.actions}>
        <Button variant="primary" loading={save.isPending} disabled={!ready} onClick={() => save.mutate()}>{t("Test and save keys")}</Button>
        {siteKey && !unreadable && <Button variant="ghost" onClick={() => setEditing(false)}>{t("Cancel")}</Button>}
      </div>
    </div>
  );
}
