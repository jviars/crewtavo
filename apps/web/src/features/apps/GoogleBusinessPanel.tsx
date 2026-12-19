/**
 * Google Business Profile on its Apps page. Before signing in: what to set up first, Google's access
 * request (the step that takes weeks) before anything else (GoogleBeforeSignIn). Once signed in: what
 * Google is waiting on, with Google's form and the project number it asks for; the location reviews
 * come from, picked from the accounts the sign-in manages; Google's review link for it, offered and
 * never used without asking; Sync now; and that Marketing has to be installed for any of it.
 * Marketing → Reviews shows the reviews (features/marketing/GoogleReviews.tsx).
 */
import { APPROVAL_MESSAGE, GOOGLE_ACCESS_FORM, OWN_APP_APPROVAL_MESSAGE } from "@crewtavo/core/reviews";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { Button, cx } from "@/components/ui/Button";
import { confirm } from "@/components/ui/Confirm";
import { FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { Section } from "@/components/ui/Section";
import { ErrorState } from "@/components/ui/States";
import { api } from "@/lib/api";
import { formatTime, timeAgo } from "@/lib/format";
import { useSession } from "@/lib/session";
import { toast } from "@/lib/toast";
import { changeLocationWords, locationSavedWords, progressWords, reviewCountWords, tooSoon } from "../marketing/googleReviewData";
import { BUSINESS_SCOPE, CopyRow } from "./AppKeysCard";
import { NAME_BASIS } from "./MetaPanel";
import { usesMarketing, type AppRow } from "./catalog";
import { CodeRow, CopyButton, kit, Row, RowsSkeleton, Step, Steps } from "./PanelKit";
import { msg, t, T } from "@/lib/i18n";

interface PickedLocation { name: string; title: string; address: string | null; verified: boolean }
interface Accounts { accounts: Array<{ name: string; title: string; locations: PickedLocation[] }>; problem: string | null }

/** The three APIs the reviews need, by the names Google Cloud's library gives them. */
const APIS = msg("My Business Account Management API, My Business Business Information API and Google My Business API");

/**
 * Check again: Google is asked now whether it lets Crewtavo in (and a location is picked when there's
 * only one), and the answer is said either way, so pressing it is never met with nothing.
 */
export function useCheckAgain(onDone: () => void) {
  return useMutation({
    meta: { inline: true },
    mutationFn: () => api.get<Accounts>("/apps/google_business/locations"),
    onSuccess: (res) => {
      if (!res.problem) toast.success(t("Google lets Crewtavo in now. Your reviews are on their way."));
      else if (res.problem === "approval" || res.problem === "not_enabled") toast.info(t("Google still isn't letting Crewtavo in. Crewtavo checks again every 6 hours."));
      onDone();
    },
  });
}

/** Sync now: asks Google for new reviews. Pressed again too soon, it says so as news, not as an error. */
export function useSyncNow(onDone: () => void) {
  return useMutation({
    meta: { inline: true, success: t("Checking Google for new reviews") },
    mutationFn: () => api.post("/reviews/google/sync"),
    onError: (error) => {
      if (tooSoon(error)) toast.info((error as Error).message);
    },
    onSettled: onDone,
  });
}

/**
 * Google hasn't approved the project's access yet (or its APIs aren't on): what that means, who asks
 * Google and with what, and Check again. Office staff without Apps get the message and who can act.
 */
export function ApprovalCallout({ own, projectNumber, admin, notEnabled = false, onCheck, checking = false }: {
  own: boolean;
  projectNumber: string | null;
  admin: boolean;
  notEnabled?: boolean;
  onCheck?: () => void;
  checking?: boolean;
}) {
  const project = own ? t("your Google app's") : t("this server's");
  const apis = t(APIS);
  return (
    <div className="callout callout-warning" role="status">
      <Icon name="clock" size={16} />
      <div className={cx("grow", kit.calloutBody)}>
        <div>{notEnabled ? t("The Business Profile APIs aren't turned on in {project} Google Cloud project yet.", { project }) : t(own ? OWN_APP_APPROVAL_MESSAGE : APPROVAL_MESSAGE)}</div>
        {!admin ? (
          <span>{notEnabled ? t("Review asks keep working meanwhile. An owner or admin can fix this in Apps.") : t("Review asks keep working meanwhile. An owner or admin can request access in Apps.")}</span>
        ) : notEnabled ? (
          <span>{t("Whoever owns {project} Google Cloud project turns on the {apis}, then Check again.", { project, apis })}</span>
        ) : (
          <>
            <span>
              {t("Whoever owns {project} Google Cloud project fills in Google's access request form, using an email that manages your Business Profile. The profile needs to have been verified for 60 days or more, and Google takes about 2 weeks. Review asks keep working meanwhile, and Crewtavo checks again every 6 hours.", { project })}
            </span>
            {projectNumber && (
              <span className={kit.inlineCopy}>
                <T text="Project number: <code>{number}</code>" code={(x) => <code className={kit.code}>{x}</code>} number={projectNumber} />
                <CopyButton value={projectNumber} what={t("Project number")} done={t("Project number copied")} />
              </span>
            )}
          </>
        )}
        {admin && (
          <div className={kit.actions}>
            {!notEnabled && <a className="btn btn-sm" href={GOOGLE_ACCESS_FORM} target="_blank" rel="noreferrer">{t("Google's access request form")} <Icon name="external" size={12} /></a>}
            {onCheck && <Button size="sm" variant="ghost" icon="refresh" loading={checking} onClick={onCheck}>{t("Check again")}</Button>}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Google's review link for the location, when it would change the company's: Use this link fills
 * in Your review link, Keep mine stops offering it for this location. `onUse` lets a page save it
 * its own way.
 */
export function ReviewLinkOffer({ link, title, onUse, onDone }: { link: string; title: string | null; onUse?: () => Promise<unknown>; onDone?: () => void }) {
  const session = useSession();
  const queryClient = useQueryClient();
  const decide = useMutation({
    meta: { inline: true },
    mutationFn: async (use: boolean) => (use && onUse ? onUse() : api.post("/apps/google_business/review-link", { use })),
    onSuccess: async (_, use) => {
      if (use) toast.success(t("Review link saved"));
      await session.refresh();
      queryClient.invalidateQueries({ queryKey: ["apps"] });
      queryClient.invalidateQueries({ queryKey: ["google-reviews", session.company.id] });
      onDone?.();
    },
  });
  return (
    <div className="callout callout-info">
      <Icon name="link" size={16} />
      <div className={cx("grow", kit.calloutBody)} style={{ minWidth: 0 }}>
        <div>{t("Google's review link for {title}", { title: title ?? t("your business") })}</div>
        <code className={cx(kit.code, kit.ellipsis)} title={link}>{link}</code>
        <div className={kit.actions}>
          <Button size="sm" variant="primary" loading={decide.isPending && decide.variables === true} onClick={() => decide.mutate(true)}>{t("Use this link")}</Button>
          <Button size="sm" variant="ghost" loading={decide.isPending && decide.variables === false} onClick={() => decide.mutate(false)}>{t("Keep mine")}</Button>
        </div>
        <FormError error={decide.error} />
      </div>
    </div>
  );
}

/**
 * Before signing in: Google's access request first (about 2 weeks), what the server's Google Cloud
 * project needs (this app's redirect address, the scope and the APIs), then signing in, which works
 * before Google approves and starts bringing reviews in once it does.
 */
export function GoogleBeforeSignIn({ app, onConnect, connecting }: { app: AppRow; onConnect: () => void; connecting: boolean }) {
  const project = app.google_business?.project_number ?? null;
  return (
    <Section id="app-setup" title={t("Before you sign in")} className={kit.panel}>
      <p className={kit.text}>{t("Your reviews come in through this server's Google Cloud project, the one Google Calendar sign-in uses. Google approves each project's access to reviews first.")}</p>
      <Steps>
        <Step>
          <span>
            {t("Ask Google for access first: it takes about 2 weeks. Whoever owns the Google Cloud project fills in Google's form with an email that manages your Business Profile, which must have been verified for 60 days or more.")}
          </span>
          {project && <CodeRow label={t("Project number")} value={project} done={t("Project number copied")} />}
          <a className="btn btn-sm" href={GOOGLE_ACCESS_FORM} target="_blank" rel="noreferrer">{t("Google's access request form")} <Icon name="external" size={12} /></a>
        </Step>
        <Step>
          <span>{t("In that Google Cloud project, add this redirect address to its OAuth client, add the scope to its consent screen, and turn on the {apis}.", { apis: t(APIS) })}</span>
          {app.redirect_uri && <CopyRow label={t("Authorized redirect URI")} value={app.redirect_uri} />}
          <CopyRow label={t("Scope")} value={BUSINESS_SCOPE} />
        </Step>
        <Step>
          <span>{t("Sign in with a Google account that manages your Business Profile. You can sign in before Google approves: Crewtavo checks every 6 hours and starts once it does.")}</span>
          <Button variant="primary" loading={connecting} onClick={onConnect}>{t("Sign in with Google")}</Button>
        </Step>
      </Steps>
    </Section>
  );
}

/**
 * Installed: what's in the way, the location, Google's review link and syncing. Signed in with no
 * location in use (none picked yet, the one picked lost, or one kept from before disconnecting that
 * this sign-in can't reach), the locations to pick from show, unless Google isn't letting Crewtavo
 * list them yet.
 */
export function GoogleBusinessPanel({ app, onChanged, onReconnect, reconnecting }: { app: AppRow; onChanged: () => void; onReconnect: () => void; reconnecting: boolean }) {
  const session = useSession();
  const g = app.google_business;
  const [picking, setPicking] = useState(false);
  const check = useCheckAgain(onChanged);
  const sync = useSyncNow(onChanged);
  if (!g || app.status === "disconnected") return null;
  const problem = g.problem;
  const waiting = problem === "approval" || problem === "not_enabled";
  // Locations are listed through the sign-in, so not while it needs reconnecting or Google isn't letting Crewtavo in.
  const listable = app.status === "connected" && !waiting;
  const pick = listable && (picking || problem === "pick" || !g.location);

  return (
    <Section id="app-setup" title={t("Your reviews")} className={kit.panel}>
      {!g.marketing_on && (
        <div className="callout callout-warning">
          <Icon name="pause" size={16} />
          <div className="grow">
            {t("Marketing is off, so reviews aren't brought in and replies can't be posted. Reviews already here are kept.")}{" "}
            <Link to="/apps/marketing">{t("Install Marketing")}</Link>
          </div>
        </div>
      )}
      {app.status === "error" && (
        <div className="callout callout-danger" role="alert">
          <Icon name="alert" size={16} />
          <div className={cx("grow", kit.calloutBody)}>
            <div>{t("Google sign-in expired, so reviews aren't coming in.")}</div>
            <span>{t("Reconnect with an owner or manager of the Business Profile.")}</span>
            <div className={kit.actions}><Button size="sm" variant="primary" icon="refresh" loading={reconnecting} onClick={onReconnect}>{t("Reconnect")}</Button></div>
          </div>
        </div>
      )}
      {waiting && (
        <ApprovalCallout own={g.own_app} projectNumber={g.project_number} admin notEnabled={problem === "not_enabled"} onCheck={() => check.mutate()} checking={check.isPending} />
      )}
      {problem === "location" && (
        <div className="callout callout-warning" role="status">
          <Icon name="alert" size={16} />
          <div className={cx("grow", kit.calloutBody)}>
            <div>{g.problem_message}</div>
            <div className={kit.actions}>
              <Button size="sm" variant="ghost" icon="refresh" loading={check.isPending} onClick={() => check.mutate()}>{t("Check again")}</Button>
              {g.problem_detail === "no_access" && <Button size="sm" variant="ghost" loading={reconnecting} onClick={onReconnect}>{t("Reconnect")}</Button>}
            </div>
          </div>
        </div>
      )}
      {problem === "error" && (
        <div className="callout callout-warning" role="status">
          <Icon name="alert" size={16} />
          <div className={cx("grow", kit.calloutBody)}>
            <div>{g.problem_message}</div>
            {g.next_sync_at && <span>{t("Crewtavo tries again at {time}.", { time: formatTime(g.next_sync_at, session.company.timezone) })}</span>}
          </div>
        </div>
      )}
      <FormError error={check.error} />

      {pick ? (
        <LocationPicker
          current={g.location}
          kept={g.kept_location ?? null}
          reviewCount={g.review_count}
          marketingOn={g.marketing_on}
          onDone={() => { setPicking(false); onChanged(); }}
          onCancel={g.location ? () => setPicking(false) : undefined}
          onReconnect={onReconnect}
          reconnecting={reconnecting}
        />
      ) : g.location ? (
        <div className={kit.rows}>
          {/* A basis for the name, so on a phone the button wraps under it rather than squeezing it to a word a line. */}
          <Row
            basis={NAME_BASIS}
            lead={<span className={kit.roundIcon}><Icon name="pin" size={16} /></span>}
            title={g.location.title}
            sub={<>{g.location.address ?? t("Service area business")}{g.location.maps_uri && <> · <a href={g.location.maps_uri} target="_blank" rel="noreferrer">{t("On Google Maps")}</a></>}</>}
            end={listable && <Button size="sm" onClick={() => setPicking(true)}>{t("Change location")}</Button>}
          />
        </div>
      ) : null}

      {/* Signed out at Google, the page is about reconnecting first. */}
      {g.review_url?.suggested && g.location && app.status === "connected" && <ReviewLinkOffer link={g.review_url.suggested} title={g.location.title} onDone={onChanged} />}

      {g.location && app.status === "connected" && (
        <div className={kit.statusLine}>
          <span className={kit.note}>
            {progressWords(g.progress ?? null) ?? (g.last_synced_at ? t("Last synced {when}", { when: timeAgo(g.last_synced_at) }) : t("Not synced yet"))}
            {/* Marketing → Reviews isn't there while Marketing is off, nor for someone without the marketing area. */}
            {g.marketing_on ? reviewCountWords(g.review_count, usesMarketing(session)) : ""}
          </span>
          {!waiting && <Button size="sm" variant="ghost" icon="refresh" disabled={!g.marketing_on} loading={sync.isPending} onClick={() => sync.mutate()}>{t("Sync now")}</Button>}
        </div>
      )}
      <FormError error={tooSoon(sync.error) ? null : sync.error} />
    </Section>
  );
}

/**
 * The accounts the sign-in manages and their locations, to pick the one whose reviews come in.
 * Picking another than the one the reviews here came from (`kept`, which may be from before
 * disconnecting) removes them, so that's asked first. A Google account that manages no Business
 * Profile signs in with another.
 */
function LocationPicker({ current, kept, reviewCount, marketingOn, onDone, onCancel, onReconnect, reconnecting }: {
  current: { id: string; title: string | null } | null;
  kept: string | null;
  reviewCount: number;
  marketingOn: boolean;
  onDone: () => void;
  onCancel?: () => void;
  onReconnect: () => void;
  reconnecting: boolean;
}) {
  const session = useSession();
  const [chosen, setChosen] = useState<{ account: string; location: string; title: string } | null>(null);
  const list = useQuery({ queryKey: ["google-locations", session.company.id], queryFn: () => api.get<Accounts>("/apps/google_business/locations") });
  const save = useMutation({
    meta: { inline: true, success: locationSavedWords },
    mutationFn: (pick: { account: string; location: string }) => api.put<{ removed: number; syncing: boolean }>("/apps/google_business/location", pick),
    onSuccess: onDone,
  });
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!chosen) return;
    if (kept && kept !== chosen.location && reviewCount > 0) {
      const ok = await confirm({
        title: t("Bring in {title}'s reviews instead?", { title: chosen.title }),
        body: changeLocationWords(reviewCount, current?.title),
        confirmLabel: t("Change location"),
        danger: true,
      });
      if (!ok) return;
    }
    save.mutate({ account: chosen.account, location: chosen.location });
  };
  if (list.isPending) return <RowsSkeleton rows={2} />;
  if (list.error) return <ErrorState compact error={list.error} onRetry={() => list.refetch()} />;
  const accounts = list.data.accounts.filter((a) => a.locations.length);
  if (!accounts.length && list.data.problem && list.data.problem !== "pick") return <p className={kit.note}>{t("Google isn't letting Crewtavo see your locations yet.")}</p>;
  if (!accounts.length) {
    return (
      <div className={kit.form}>
        <p className={kit.note}>{t("The Google account you signed in with doesn't manage a Business Profile. Sign in with the one that does.")}</p>
        <div className={kit.actions}><Button variant="primary" loading={reconnecting} onClick={onReconnect}>{t("Sign in with another Google account")}</Button></div>
      </div>
    );
  }
  return (
    <form className={kit.form} onSubmit={submit}>
      <div>
        <p className={kit.label}>{t("Pick your business's location")}</p>
        <p className={kit.note}>{t("Crewtavo brings in one location's reviews.")}</p>
      </div>
      {accounts.map((account) => (
        <fieldset key={account.name} className={kit.choices}>
          {accounts.length > 1 ? <legend>{account.title}</legend> : <legend className="sr-only">{t("Locations")}</legend>}
          {account.locations.map((l) => {
            const on = chosen?.location === l.name || (!chosen && current?.id === l.name);
            return (
              <label key={l.name} className={kit.choice}>
                <input type="radio" name="google-location" checked={on} onChange={() => setChosen({ account: account.name, location: l.name, title: l.title })} />
                <span className={kit.rowText}>
                  <span className={kit.rowTitle}><span>{l.title}</span></span>
                  <span className={kit.rowSub}>{l.address ?? t("Service area business")}{l.verified ? "" : t(" · Not verified on Google yet")}</span>
                </span>
              </label>
            );
          })}
        </fieldset>
      ))}
      {!marketingOn && <p className={kit.note}>{t("Reviews start coming in once Marketing is installed again.")}</p>}
      <FormError error={save.error} />
      <div className={kit.actions}>
        <Button type="submit" variant="primary" loading={save.isPending} disabled={!chosen || chosen.location === current?.id}>{t("Use this location")}</Button>
        {onCancel && <Button variant="ghost" onClick={onCancel}>{t("Cancel")}</Button>}
        <Button variant="ghost" loading={reconnecting} onClick={onReconnect}>{t("Sign in with another Google account")}</Button>
      </div>
    </form>
  );
}
