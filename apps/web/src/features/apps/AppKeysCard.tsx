/**
 * QuickBooks, Zoho Books, Google Business Profile and Facebook & Instagram with the business's own app
 * at Intuit, Zoho, Google or Meta: step by step to make one (every address it asks for, ready to
 * copy), then its Client ID and secret (Meta's App ID and secret) pasted here. Nobody has to set up
 * the server, and the keys stay on this business's own server, encrypted.
 */
import { GOOGLE_ACCESS_FORM } from "@crewtavo/core/reviews";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Button, cx } from "@/components/ui/Button";
import { confirm } from "@/components/ui/Confirm";
import { Field, FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { Menu, type MenuEntry } from "@/components/ui/Menu";
import { Fact, Facts, Section } from "@/components/ui/Section";
import { api, supabase, unwrap } from "@/lib/api";
import { useSession } from "@/lib/session";
import type { AppRow } from "./catalog";
import { CodeRow, Fold, kit, Step, Steps } from "./PanelKit";
import { Select } from "@/components/ui/Select";
import { msg, T, t } from "@/lib/i18n";

const INTUIT_DEVELOPER = "https://developer.intuit.com/";
const GOOGLE_CLOUD = "https://console.cloud.google.com/";
/** The three APIs Google Business Profile's reviews need turned on in the project. */
const GOOGLE_APIS = [
  { name: msg("My Business Account Management API"), href: "https://console.cloud.google.com/apis/library/mybusinessaccountmanagement.googleapis.com" },
  { name: msg("My Business Business Information API"), href: "https://console.cloud.google.com/apis/library/mybusinessbusinessinformation.googleapis.com" },
  { name: msg("Google My Business API"), href: "https://console.cloud.google.com/apis/library/mybusiness.googleapis.com" },
];
export const BUSINESS_SCOPE = "https://www.googleapis.com/auth/business.manage";
const META_DEVELOPERS = "https://developers.facebook.com/apps/";
/** The permissions to add for Facebook & Instagram, by the names Meta's dashboard gives them. */
export const META_PERMISSIONS = ["pages_show_list", "pages_read_engagement", "pages_manage_posts", "business_management", "instagram_basic", "instagram_content_publish"];

/** Zoho's data centers: an app made in one only signs in accounts there (registry.ts keeps the same list). */
const ZOHO_REGIONS = [
  { label: msg("United States"), tld: "zoho.com" },
  { label: msg("Europe"), tld: "zoho.eu" },
  { label: msg("United Kingdom"), tld: "zoho.uk" },
  { label: msg("India"), tld: "zoho.in" },
  { label: msg("Australia"), tld: "zoho.com.au" },
  { label: msg("Japan"), tld: "zoho.jp" },
  { label: msg("Canada"), tld: "zohocloud.ca" },
  { label: msg("Saudi Arabia"), tld: "zoho.sa" },
  { label: msg("China"), tld: "zoho.com.cn" },
];
const accountsOf = (tld: string) => `https://accounts.${tld}`;
const regionOf = (accountsServer: string | null | undefined) => ZOHO_REGIONS.find((r) => accountsOf(r.tld) === accountsServer) ?? ZOHO_REGIONS[0]!;

/** One value to copy into the provider's form, with the name that form gives it: a quiet code row. */
export function CopyRow({ label, value }: { label: string; value: string }) {
  return <CodeRow label={label} value={value} />;
}

/**
 * `anchor` makes it the page's #app-setup; off when another card on the page already is (Google
 * Business Profile's Before you sign in, or its panel once installed).
 */
export function AppKeysCard({ app, onChanged, onConnect, connecting, anchor = true }: { app: AppRow; onChanged: () => void; onConnect: () => void; connecting: boolean; anchor?: boolean }) {
  const keys = app.app_keys ?? null;
  const setupId = anchor ? "app-setup" : undefined;
  const [editing, setEditing] = useState(false);
  const qbo = app.id === "quickbooks";
  const google = app.id === "google_business";
  const meta = app.id === "meta";
  const provider = qbo ? t("Intuit") : google ? "Google" : meta ? t("Meta") : t("Zoho");
  const remove = useMutation({
    meta: { success: t("{provider} app keys removed", { provider }) },
    mutationFn: () => api.delete(`/apps/${app.id}/app-keys`),
    onSettled: onChanged,
  });
  const askRemove = async () => {
    const body = google
      ? t("{name} is uninstalled, and installing it again uses this server's Google app, if it has one. The reviews already here stay.", { name: app.name })
      : meta
        ? t("{name} is uninstalled and signed out of your Page, and installing it again needs your Meta app's keys. Posts already made stay.", { name: app.name })
        : t("{name} is uninstalled, and installing it again needs your {provider} app's keys. Nothing already synced is deleted.", { name: app.name, provider });
    if (await confirm({ title: t("Remove your {provider} app keys?", { provider }), body, confirmLabel: t("Remove keys"), danger: true })) remove.mutate();
  };

  if (keys && !editing) {
    const end = keys.client_id.slice(-4);
    const more: MenuEntry[] = [
      { label: t("Change keys"), icon: "edit", kbd: "E", onSelect: () => setEditing(true) },
      { separator: true },
      { label: t("Remove keys"), icon: "trash", danger: true, disabled: remove.isPending, onSelect: askRemove },
    ];
    return (
      <Section id={setupId} title={t("Your {provider} app", { provider })} className={kit.panel} action={<Menu items={more} label={t("Your {provider} app keys", { provider })} title={t("Your {provider} app", { provider })} />}>
        {app.status === "disconnected" && (
          <div className="callout callout-info">
            <Icon name="info" size={16} />
            <div className={cx("grow", kit.calloutBody)}>
              <div>{t("Last step: {step}", { step: google ? t("sign in with Google and pick your location.") : meta ? t("sign in with Facebook as your Page's admin and pick your Page.") : t("sign in to {name} and pick your company.", { name: app.name }) })}</div>
              <div className={kit.actions}><Button size="sm" variant="primary" loading={connecting} onClick={onConnect}>{google ? t("Sign in with Google") : meta ? t("Sign in with Facebook") : t("Sign in to {name}", { name: app.name })}</Button></div>
            </div>
          </div>
        )}
        <Facts label={t("Your {provider} app", { provider })}>
          <Fact label={meta ? t("App ID") : t("Client ID")}><T text="Ending in <strong>{end}</strong>" strong={(s) => <strong>{s}</strong>} end={end} /></Fact>
          {qbo && <Fact label={t("Keys")}>{keys.sandbox ? t("Development keys, for a sandbox company") : t("Production keys")}</Fact>}
          {!qbo && !google && !meta && <Fact label={t("Zoho account")}>{regionOf(keys.accounts_server).label}</Fact>}
          {meta && keys.config_id && <Fact label={t("Sign-in")}>{t("With a Facebook Login for Business configuration")}</Fact>}
          <Fact label={t("Secret")}>{t("Stored encrypted on your server and never shown again")}</Fact>
        </Facts>
        {remove.isPending && <p className={kit.note} role="status">{t("Removing your keys…")}</p>}
      </Section>
    );
  }

  return (
    <Section id={setupId} title={keys ? t("Change your {provider} app keys", { provider }) : t("Set up {name}", { name: app.name })} className={kit.panel}>
      <p className={kit.text}>
        {qbo
          ? t("QuickBooks connects through an app you make at Intuit, for your business only. It's free, and these steps give you everything Intuit asks for.")
          : google
            ? googleIntro(app)
            : meta
              ? t("Facebook & Instagram connects through a Meta app you make for your business only. It's free, takes about ten minutes, and Meta doesn't need to review an app that only posts to your own Page.")
              : t("Zoho Books connects through an app you make in Zoho's API Console, for your business only. It's free and takes about five minutes.")}
      </p>
      {qbo ? <IntuitSteps app={app} /> : google ? <GoogleSteps app={app} /> : meta ? <MetaSteps app={app} /> : null}
      <KeysForm app={app} initial={keys} onSaved={() => { setEditing(false); onChanged(); }} onCancel={keys ? () => setEditing(false) : undefined} />
    </Section>
  );
}

/**
 * Google Business Profile's own app: beside this server's when it has one (signed in with no keys of
 * the company's), otherwise the only way in, so it doesn't speak of a server's project there isn't.
 */
function googleIntro(app: AppRow): string {
  if (app.available && !app.app_keys) {
    return t("Use your own Google Cloud project instead of this server's. It's free, but Google approves each project's access to reviews on its own, which takes about 2 weeks, even if this server's project is approved already.");
  }
  return t("Google Business Profile connects through a Google Cloud project you make for your business. It's free, but Google approves each project's access to reviews first, which takes about 2 weeks.");
}

function IntuitSteps({ app }: { app: AppRow }) {
  const origin = app.redirect_uri ? new URL(app.redirect_uri).origin : window.location.origin;
  const page = `${origin}/apps/quickbooks`;
  return (
    <Steps>
      <Step>
        <span><T text="Sign in to Intuit Developer with your Intuit account, then create an app for <strong>QuickBooks Online</strong>. Name it Crewtavo and give it the <strong>Accounting</strong> permission." strong={(s) => <strong>{s}</strong>} /></span>
        <a className="btn btn-sm" href={INTUIT_DEVELOPER} target="_blank" rel="noreferrer">{t("Open Intuit Developer")} <Icon name="external" size={12} /></a>
      </Step>
      <Step>
        <span><T text="In the app's <strong>production</strong> settings, fill in its details with these:" strong={(s) => <strong>{s}</strong>} /></span>
        <CopyRow label={t("Host domain")} value={new URL(origin).host} />
        <CopyRow label={t("Launch URL")} value={page} />
        <CopyRow label={t("Disconnect URL")} value={page} />
        <CopyRow label={t("Connect/Reconnect URL")} value={page} />
        <CopyRow label={t("End-user license agreement URL")} value={`${origin}/license`} />
        <span className={kit.note}><T text="For <strong>Privacy policy URL</strong>, use your website's privacy page, or your website's address if it doesn't have one." strong={(s) => <strong>{s}</strong>} /></span>
      </Step>
      <Step>
        <span><T text="Add this under <strong>Redirect URIs</strong> in the production settings:" strong={(s) => <strong>{s}</strong>} /></span>
        {app.redirect_uri && <CopyRow label={t("Redirect URI")} value={app.redirect_uri} />}
      </Step>
      <Step><T text="Answer Intuit's <strong>app assessment questionnaire</strong>. Intuit asks it even of an app only your business uses, and your production keys unlock once it's reviewed, which can take a few days." strong={(s) => <strong>{s}</strong>} /></Step>
      <Step><T text="Copy the production <strong>Client ID</strong> and <strong>Client Secret</strong> from <strong>Keys and credentials</strong>, and paste them below." strong={(s) => <strong>{s}</strong>} /></Step>
    </Steps>
  );
}

/** A Google Cloud project for the business's own Google app: Google's access request comes early, since it's the step that takes weeks. */
export function GoogleSteps({ app }: { app: AppRow }) {
  return (
    <Steps>
      <Step>
        <span>{t("In Google Cloud, create a project for Crewtavo, signed in with a Google account that manages your Business Profile.")}</span>
        <a className="btn btn-sm" href={GOOGLE_CLOUD} target="_blank" rel="noreferrer">{t("Open Google Cloud")} <Icon name="external" size={12} /></a>
      </Step>
      <Step>
        <span>
          {t("Ask Google for access to the Business Profile APIs now: it takes about 2 weeks. Google's form asks for the project number (on the project's dashboard) and an email that manages your profile, which must have been verified for 60 days or more.")}
        </span>
        <a className="btn btn-sm" href={GOOGLE_ACCESS_FORM} target="_blank" rel="noreferrer">{t("Google's access request form")} <Icon name="external" size={12} /></a>
      </Step>
      <Step>
        <span>{t("Turn on these three APIs in the project:")}</span>
        <ul className={kit.bullets}>{GOOGLE_APIS.map((a) => <li key={a.name}><a href={a.href} target="_blank" rel="noreferrer">{t(a.name)} <Icon name="external" size={12} /></a></li>)}</ul>
      </Step>
      <Step>
        <span><T text="Under <strong>Google Auth Platform</strong>, set up the consent screen as <strong>External</strong>, add this scope under <strong>Data access</strong>, and publish the app so it says <strong>In production</strong>. An app left in Testing signs out after 7 days." strong={(s) => <strong>{s}</strong>} /></span>
        <CopyRow label={t("Scope")} value={BUSINESS_SCOPE} />
        <span className={kit.note}><T text={'Google shows an "unverified app" screen at sign-in until it reviews the app. That\'s fine for your own business: click <strong>Advanced</strong>, then continue.'} strong={(s) => <strong>{s}</strong>} /></span>
      </Step>
      <Step>
        <span><T text="Under <strong>Clients</strong>, create an OAuth client of type <strong>Web application</strong> with this redirect URI:" strong={(s) => <strong>{s}</strong>} /></span>
        {app.redirect_uri && <CopyRow label={t("Authorized redirect URI")} value={app.redirect_uri} />}
      </Step>
      <Step><T text="Copy the <strong>Client ID</strong> and <strong>Client secret</strong> Google shows, and paste them below." strong={(s) => <strong>{s}</strong>} /></Step>
    </Steps>
  );
}

/** The privacy page Meta asks for before an app goes Live: the business's own, on its website. */
export function usePrivacyUrl(): string | null {
  const session = useSession();
  const company = useQuery({
    queryKey: ["company-website", session.company.id],
    staleTime: 5 * 60_000,
    queryFn: async () => unwrap(await supabase().from("companies").select("website").eq("id", session.company.id).maybeSingle()),
  });
  const site = company.data?.website?.trim();
  if (!site) return null;
  const base = /^https?:\/\//i.test(site) ? site : `https://${site}`;
  return `${base.replace(/\/+$/, "")}/privacy`;
}

/** The privacy page line: the website's /privacy with Copy, or what to do with no website on file. */
export function PrivacyLine() {
  const url = usePrivacyUrl();
  return url ? (
    <div className={kit.step}>
      <CopyRow label={t("Privacy policy URL")} value={url} />
      <span className={kit.note}>{t("Use your own privacy page if it's somewhere else. It has to load, and say how to ask for data to be deleted.")}</span>
    </div>
  ) : (
    <span className={kit.note}>{t("Add a privacy page to your website first, saying how to ask for data to be deleted. Meta checks that it loads.")}</span>
  );
}

/**
 * A Meta app for the business's own Page, in about ten minutes: made with the use case for managing
 * a Page, Facebook Login for Business added, this server's redirect address pasted, the permissions
 * added, its keys pasted below, then signed in and switched to Live (until it's Live, only people
 * with a role on the app see its posts). Meta's dashboard changes its wording now and then: the steps
 * name its fields as it shows them in October 2026.
 */
export function MetaSteps({ app }: { app: AppRow }) {
  return (
    <Steps>
      <Step>
        <span><T text="<strong>Before you start:</strong> Meta asks for a privacy page before your app can go Live." strong={(s) => <strong>{s}</strong>} /></span>
        <PrivacyLine />
      </Step>
      <Step>
        <span><T text="At Meta for Developers, signed in as your Page's admin, click <strong>Create app</strong>. Name it after your business, pick the use case for managing everything on your Page, and choose your business portfolio, or none." strong={(s) => <strong>{s}</strong>} /></span>
        <a className="btn btn-sm" href={META_DEVELOPERS} target="_blank" rel="noreferrer">{t("Open Meta for Developers")} <Icon name="external" size={12} /></a>
      </Step>
      <Step><T text="Add the <strong>Facebook Login for Business</strong> product, if the app doesn't have it." strong={(s) => <strong>{s}</strong>} /></Step>
      <Step>
        <span><T text="Under <strong>Facebook Login for Business → Settings</strong>, paste this under <strong>Valid OAuth Redirect URIs</strong> and save. Leave <strong>Strict mode</strong> on." strong={(s) => <strong>{s}</strong>} /></span>
        {app.redirect_uri && <CopyRow label={t("Valid OAuth Redirect URI")} value={app.redirect_uri} />}
      </Step>
      <Step>
        <span><T text="In the use case's <strong>Permissions</strong>, click <strong>Add</strong> for each of these. If Instagram's two aren't offered there, add the Instagram use case too, and add them from it." strong={(s) => <strong>{s}</strong>} /></span>
        <ul className={kit.bullets}>{META_PERMISSIONS.map((p) => <li key={p}><strong>{p}</strong></li>)}</ul>
      </Step>
      <Step><T text="Under <strong>App settings → Basic</strong>, copy the <strong>App ID</strong> and the <strong>App secret</strong> (click <strong>Show</strong>), and paste them below. Fill in the <strong>Privacy policy URL</strong> and the <strong>User data deletion</strong> instructions URL there too, with the same privacy page." strong={(s) => <strong>{s}</strong>} /></Step>
      <Step>{t("Save the keys, then sign in with Facebook and pick your Page and its Instagram account.")}</Step>
      <Step><T text="Switch the app to <strong>Live</strong> with the <strong>App mode</strong> switch at the top of the dashboard. Until it's Live, only you can see the posts. Meta's API can't tell Crewtavo when it's Live, so tick the box once you've switched it." strong={(s) => <strong>{s}</strong>} /></Step>
    </Steps>
  );
}

function KeysForm({ app, initial, onSaved, onCancel }: { app: AppRow; initial: NonNullable<AppRow["app_keys"]> | null; onSaved: () => void; onCancel?: () => void }) {
  const qbo = app.id === "quickbooks";
  const zohoBooks = app.id === "zoho_books";
  const meta = app.id === "meta";
  const [clientId, setClientId] = useState(initial?.client_id ?? "");
  const [configId, setConfigId] = useState(initial?.config_id ?? "");
  const [secret, setSecret] = useState("");
  const [show, setShow] = useState(false);
  const [sandbox, setSandbox] = useState(initial?.sandbox ?? false);
  const [region, setRegion] = useState(regionOf(initial?.accounts_server).tld);
  const zoho = ZOHO_REGIONS.find((r) => r.tld === region)!;
  const origin = app.redirect_uri ? new URL(app.redirect_uri).origin : window.location.origin;
  const save = useMutation({
    meta: { inline: true, success: t("{provider} app keys saved", { provider: qbo ? t("Intuit") : zohoBooks ? t("Zoho") : meta ? t("Meta") : "Google" }) },
    mutationFn: () => api.put(`/apps/${app.id}/app-keys`, { client_id: clientId.trim(), client_secret: secret.trim(), ...(qbo ? { sandbox } : zohoBooks ? { accounts_server: accountsOf(region) } : meta ? { config_id: configId.trim() } : {}) }),
    onSuccess: () => {
      setSecret("");
      onSaved();
    },
  });
  const ready = clientId.trim().length >= 8 && secret.trim().length >= 8;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    // Tokens belong to the app that issued them, so new keys sign out of the old app.
    if (app.status !== "disconnected" && !(await confirm({ title: t("Use these keys instead?"), body: meta ? t("{name} signs out, and you sign in again with the new app, pick your Page and switch the new app to Live. Posts already made stay.", { name: app.name }) : t("{name} signs out, and you sign in again with the new app. Nothing already synced is deleted.", { name: app.name }), confirmLabel: t("Use new keys") }))) return;
    save.mutate();
  };

  return (
    <form className={kit.form} onSubmit={submit}>
      {zohoBooks && (
        <Steps>
          <Step>
            <span><T text="Pick where your Zoho account is. When you're in Zoho Books, the address shows it: <strong>books.zoho.eu</strong> is Europe." strong={(s) => <strong>{s}</strong>} /></span>
            <Select className="select" style={{ maxWidth: 280 }} value={region} onChange={(e) => setRegion(e.target.value)} aria-label={t("Where your Zoho account is")}>
              {ZOHO_REGIONS.map((r) => <option key={r.tld} value={r.tld}>{t(r.label)} (books.{r.tld})</option>)}
            </Select>
          </Step>
          <Step>
            <span><T text="Open Zoho's API Console, click <strong>Add Client</strong> (or <strong>Get Started</strong>) and choose <strong>Server-based Applications</strong>." strong={(s) => <strong>{s}</strong>} /></span>
            <a className="btn btn-sm" href={`https://api-console.${zoho.tld}/`} target="_blank" rel="noreferrer">{t("Open Zoho API Console")} <Icon name="external" size={12} /></a>
          </Step>
          <Step>
            <span><T text="Fill it in with these, then click <strong>Create</strong>:" strong={(s) => <strong>{s}</strong>} /></span>
            <CopyRow label={t("Client Name")} value="Crewtavo" />
            <CopyRow label={t("Homepage URL")} value={origin} />
            {app.redirect_uri && <CopyRow label={t("Authorized Redirect URIs")} value={app.redirect_uri} />}
          </Step>
          <Step><T text="Copy the <strong>Client ID</strong> and <strong>Client Secret</strong> Zoho shows, and paste them below." strong={(s) => <strong>{s}</strong>} /></Step>
        </Steps>
      )}
      <div className={kit.fields}>
        <Field label={meta ? t("App ID") : t("Client ID")}>
          <input className="input" autoComplete="off" spellCheck={false} inputMode={meta ? "numeric" : undefined} value={clientId} onChange={(e) => { setClientId(e.target.value); save.reset(); }} />
        </Field>
        <Field label={meta ? t("App secret") : t("Client Secret")} hint={initial ? t("Paste the secret again, even if only the {field} changed.", { field: meta ? t("App ID") : t("Client ID") }) : undefined}>
          <div className="input-group">
            <input className="input" type={show ? "text" : "password"} autoComplete="off" spellCheck={false} value={secret} onChange={(e) => { setSecret(e.target.value); save.reset(); }} style={{ paddingLeft: 12, paddingRight: 36 }} />
            <button type="button" className="icon-btn addon-right" style={{ position: "absolute", right: 2, pointerEvents: "auto" }} aria-label={show ? t("Hide secret") : t("Show secret")} onClick={() => setShow(!show)}><Icon name={show ? "eye" : "lock"} size={14} /></button>
          </div>
        </Field>
      </div>
      {qbo && (
        <label className="checkbox">
          <input type="checkbox" checked={sandbox} onChange={(e) => setSandbox(e.target.checked)} />
          <span>
            {t("These are development keys")}
            <span className={kit.hint} style={{ display: "block" }}>{t("They work right away, but only with a QuickBooks sandbox company, so they're for trying it out. Add the Redirect URI to the development settings too.")}</span>
          </span>
        </label>
      )}
      {meta && (
        <Fold summary={t("More options")} open={Boolean(initial?.config_id)}>
          <Field label={t("Configuration ID")} optional hint={t("Only if you made a Facebook Login for Business configuration. Leave it empty and Crewtavo asks for the permissions itself.")}>
            <input className="input" autoComplete="off" spellCheck={false} inputMode="numeric" value={configId} onChange={(e) => { setConfigId(e.target.value); save.reset(); }} />
          </Field>
        </Fold>
      )}
      <FormError error={save.error} />
      <div className={kit.actions}>
        <Button type="submit" variant="primary" loading={save.isPending} disabled={!ready}>{t("Save keys")}</Button>
        {onCancel && <Button variant="ghost" onClick={onCancel}>{t("Cancel")}</Button>}
      </div>
    </form>
  );
}
