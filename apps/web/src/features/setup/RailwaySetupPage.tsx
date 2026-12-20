/**
 * What the owner of a Crewtavo on Railway sees at sign-in until it's done (lib/session.tsx), drawn
 * as Onboard-6-Railway, Onboard-7-Address, Onboard-7b-Link and Onboard-8-Done on the design canvas:
 *
 *   1. Connect Railway (`needed`, from GET /me): required, since the warnings before Railway's trial
 *      runs out need it (Settings → Hosting). Owners have just deployed from Railway and are still
 *      signed in there, so it's one press of Authorize, without their Crewtavo password again (they
 *      signed in moments ago). A small "Can't connect Railway? Skip for now" at the foot lets them in
 *      for a day, for when Railway is down or someone else looks after it; it asks again tomorrow.
 *      A Crewtavo that crewtavo.com's guided setup deployed never shows this: Railway was connected
 *      while it deployed (useRailwayHanded), and the address step says so in a line.
 *   2. Right after setting up the business (companies.settings.railway_setup is "pending"): keep the
 *      address Railway gave for now, or say they'd like their own domain, which Home then lists
 *      (own_domain_later) with Settings → Web address to set it up. Then saving the link (copy,
 *      email it to themselves, install or bookmark), and setup's last screen (SetupDone).
 *
 * Beside each, what's next: Railway's screen with what to press, and the client page at the
 * address picked. The pieces come from features/settings. `onSignOut` is the session's, which
 * leaves nothing of theirs on the phone.
 */
import type { AddressOverview } from "@crewtavo/core/address";
import { RAILWAY_PLANS, RAILWAY_TRIAL } from "@crewtavo/core/hosting";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { initials } from "@/components/ui/Avatar";
import { Button } from "@/components/ui/Button";
import { FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { SectionSkeleton } from "@/components/ui/Skeleton";
import { ErrorState } from "@/components/ui/States";
import { TOKEN_INTRO } from "@/features/settings/RailwayConnect";
import { AddressScreen, ConnectRailway, RailwayTokenForm, useRailwayReturn, WEB_ADDRESS_KEY } from "@/features/settings/WebAddressSettings";
import { InstallAppButton } from "@/features/field/InstallAppCard";
import { api } from "@/lib/api";
import { useInstallHint } from "@/lib/install";
import o from "./Onboard.module.css";
import { BrowserWindow } from "./QuotePreview";
import { RailwayMark } from "./RailwayMark";
import { SetupDone } from "./SetupDone";
import { SETUP_HELP, SetupFrame, SetupTitle } from "./SetupFrame";
import { useRailwayHanded } from "./SetupProgress";
import { T, t } from "@/lib/i18n";

/** What Railway charges, in Crewtavo's guide. */
const COSTS_HELP = "https://crewtavo.com/docs/hosting/railway-costs/";
/** Connecting Railway, and what to do when it won't. */
const CONNECT_HELP = `${SETUP_HELP}#3-connect-railway`;
type Railway = NonNullable<AddressOverview["railway"]>;

/** "crewtavo-production.up.railway.app", from an address with or without its https://. */
const host = (url: string | null | undefined) => (url ?? "").replace(/^https?:\/\//, "").replace(/\/.*$/, "");

/** Railway's screen, drawn small with what to press on it, and what Crewtavo shows once it's connected. */
function RailwayStage({ projectName }: { projectName: string | null }) {
  return (
    <div className={o.stack} style={{ gap: 12 }}>
      <span className={o.lbl}><Icon name="external" size={12} />{t("On Railway's screen")}</span>
      {/* Railway's own screen is in English, so its drawing is too; what to press is said in the person's language. */}
      <div className={o.mock} lang="en">
        <header><RailwayMark className={o.rw} />Railway<span>railway.com</span></header>
        {/* i18n-ignore: Railway's words */}
        <h4>Authorize Crewtavo</h4>
        {/* i18n-ignore */}
        <p>Choose what Crewtavo can use, then authorize it.</p>
        {/* i18n-ignore */}
        <label>Projects</label>
        <div className={o.mSel}>{projectName ?? t("Your Crewtavo project")}<Icon name="chevronDown" size={14} /><span className={o.call} lang={t.locale}><i>1</i>{t("Only this project")}</span></div>
        {/* i18n-ignore: Railway's button */}
        <div className={o.mBtn}>Authorize<span className={o.call} lang={t.locale}><i>2</i>{t("Press Authorize")}</span></div>
        <svg className={o.ptr} viewBox="0 0 24 24" aria-hidden="true"><path d="M5 3l14 8-6.5 1.5L10 19z" fill="#fff" stroke="#13111c" strokeWidth="1.5" strokeLinejoin="round" /></svg>
      </div>
      <span className={o.lbl} style={{ marginTop: 18 }}><Icon name="home" size={12} />{t("Then, in Settings → Hosting")}<span className={o.tag} style={{ marginLeft: "auto" }}>{t("Example")}</span></span>
      <div className={o.host}>
        <header><span><RailwayMark className={o.rw} /></span>{t("Hosting")}<small>{t("Railway, connected")}</small></header>
        <div className={o.hrow}><span>{t("This month so far")}</span><b>$1.08</b></div>
        <div className={o.hrow}><span>{t("About, by the month's end")}</span><b>$3.90</b></div>
        <div className={o.hbar}><i /></div>
        <p><Icon name="bell" size={12} />{t("$3.92 of the $5 trial credit left. Crewtavo warns you before it runs out.")}</p>
      </div>
    </div>
  );
}

/** Log in with Railway (or a project token when Railway won't), and where Crewtavo's access ends. */
function ConnectPanel({ railway }: { railway: Railway }) {
  return (
    <>
      {railway.error && !railway.connected && (
        <div className={`callout callout-danger ${o.problem}`} role="alert">
          <Icon name="alert" size={16} />
          <div className="grow">
            <div>{t("Railway isn't connected")}</div>
            <div>{railway.error}</div>
          </div>
        </div>
      )}
      <div className={o.rwBtn}>{railway.oauth ? <ConnectRailway railway returnTo="setup" projectName={railway.projectName} /> : <RailwayTokenForm tokensUrl={railway.tokensUrl} intro={TOKEN_INTRO} setup />}</div>
    </>
  );
}

/** The client page at the address picked; a new one slides into the address bar, down to the email a client gets. */
function AddressStage({ business, trade, current, next }: { business: string; trade: string | null; current: string; next: string | null }) {
  const shown = next ?? current;
  return (
    <div className={o.addr}>
      <BrowserWindow address={current} to={next}>
        <div className={o.hub}>
          <div className={o.qh}>
            <span className={o.tile}>{initials(business)}</span>
            <div style={{ minWidth: 0 }}>
              <div className={o.qn}>{business}</div>
              <div className={o.qs}>{trade ?? t("Client page")}</div>
            </div>
          </div>
          <h5>{t("Hi Jordan, what can we do for you?")}</h5>
          <div className={o.hubActs}>
            <span><Icon name="fileText" size={18} />{t("Review a quote")}</span>
            <span><Icon name="card" size={18} />{t("Pay a balance")}</span>
            <span><Icon name="calendar" size={18} />{t("Your next visit")}</span>
          </div>
        </div>
      </BrowserWindow>
      <div className={o.mail} key={shown}>
        <header><Icon name="mail" size={13} />{t("To Jordan Lee")} <span className={o.tag}>{t("Sample")}</span></header>
        <b>{t("Your quote from {business}", { business })}</b>
        <p>{t("Hi Jordan, here's your quote. Review it and approve it online.")}</p>
        <span><span>{shown}/hub/…</span><Icon name="external" size={12} /></span>
      </div>
    </div>
  );
}

/** Copy the link, email it to themselves, and install Crewtavo or bookmark it: whichever this device does. */
function SaveLink({ url, email, business }: { url: string; email: string | null; business: string }) {
  const hint = useInstallHint();
  const [copied, setCopied] = useState(false);
  const mac = /Mac/.test(navigator.platform);
  // A phone or tablet has no keyboard shortcut for bookmarks.
  const touch = window.matchMedia?.("(hover: none) and (pointer: coarse)").matches ?? false;
  // Their own mail app, to themselves: Crewtavo sends nothing, so it works before email is set up.
  const mail = `mailto:${email ?? ""}?subject=${encodeURIComponent(`Your Crewtavo link for ${business}`)}&body=${encodeURIComponent(`Sign in to ${business}'s Crewtavo here:\n${url}\n`)}`;
  return (
    <>
      <div className={o.link}>
        <Icon name="globe" size={18} />
        <span>{host(url)}</span>
        <Button
          size="sm"
          icon={copied ? "check" : "copy"}
          onClick={() => {
            void navigator.clipboard?.writeText(url).then(() => setCopied(true), () => undefined);
          }}
        >
          {copied ? t("Copied") : t("Copy")}
        </Button>
      </div>
      <ul className={o.saves}>
        <li>
          <span className={o.getIc}><Icon name="mail" size={16} /></span>
          <span><b>{t("Email it to yourself")}</b><small>{t("Opens your email with the link in it, ready to send.")}</small></span>
          <a className="btn btn-sm" href={mail}>{t("Email it")}</a>
        </li>
        {hint === "prompt" ? (
          <li>
            <span className={o.getIc}><Icon name="smartphone" size={16} /></span>
            <span><b>{t("Install Crewtavo")}</b><small>{t("It opens like an app, from your home screen or dock.")}</small></span>
            <InstallAppButton size="sm" variant="secondary" />
          </li>
        ) : hint === "ios" ? (
          <li>
            <span className={o.getIc}><Icon name="smartphone" size={16} /></span>
            <span><b>{t("Add it to your home screen")}</b><small><T text="Tap {icon} Share, then Add to Home Screen." icon={<Icon name="share" size={12} />} /></small></span>
          </li>
        ) : (
          <li>
            <span className={o.getIc}><Icon name="bookmark" size={16} /></span>
            <span><b>{t("Bookmark it")}</b><small>{touch ? t("From your browser's menu, or add it to your home screen.") : <T text="Press {keys} in this browser." keys={<><kbd>{mac ? "⌘" : t("Ctrl")}</kbd> <kbd>D</kbd></>} />}</small></span>
          </li>
        )}
      </ul>
    </>
  );
}

/** `inSetup`: right after the business was made (railway_setup "pending"), so these are setup's last steps. */
export function RailwaySetupPage({ companyName, tradePreset, currency = "USD", ownerName = "", ownerEmail = null, needed, inSetup, onDone, onSignOut }: {
  companyName: string;
  tradePreset?: string;
  currency?: string;
  ownerName?: string;
  ownerEmail?: string | null;
  needed: boolean;
  inSetup?: boolean;
  onDone: () => void;
  onSignOut: () => void;
}) {
  const [choosing, setChoosing] = useState(false);
  // The trade's name, under the business's on the client page beside the address step.
  const presets = useQuery({ queryKey: ["presets"], queryFn: () => api.get<{ id: string; name: string }[]>("/presets"), enabled: !needed && Boolean(tradePreset), meta: { silent: true } });
  const trade = presets.data?.find((p) => p.id === tradePreset)?.name ?? null;
  const [own, setOwn] = useState<boolean | null>(null);
  // The address step, then saving the link, then setup's last screen.
  const [phase, setPhase] = useState<"pick" | "link" | "done">("pick");
  const overview = useQuery({
    queryKey: WEB_ADDRESS_KEY,
    queryFn: () => api.get<AddressOverview>("/address"),
    // While an address is set up, look again every few seconds so the steps tick off by themselves.
    refetchInterval: (query) => (["waiting", "switching"].includes(query.state.data?.change?.status ?? "") ? 10_000 : false),
    meta: { silent: true },
  });
  const finish = useMutation({
    meta: { inline: true },
    mutationFn: (body: { status: "done" | "skipped"; own_domain?: boolean }) => api.post("/railway/setup", body),
    onSuccess: onDone,
  });
  const later = useMutation({ meta: { inline: true }, mutationFn: () => api.post("/railway/later"), onSuccess: onDone });
  useRailwayReturn();
  // Connected while it deployed: the owner never saw Connect Railway, so the address step says it is.
  const handed = useRailwayHanded();
  // Connected with a pasted token (no trip to Railway): GET /me no longer asks, so move on, once.
  const linked = Boolean(overview.data?.railway?.connected);
  const movedOn = useRef(false);
  useEffect(() => {
    if (!needed || !linked || movedOn.current) return;
    movedOn.current = true;
    onDone();
  }, [needed, linked, onDone]);

  if (needed) {
    const railway = overview.data?.railway;
    const trial = RAILWAY_TRIAL;
    const hobby = RAILWAY_PLANS.hobby;
    return (
      <SetupFrame at="railway" alone={!inSetup} onSignOut={onSignOut} stage={<RailwayStage projectName={railway?.projectName ?? null} />}>
        <span className={o.rwTile}><RailwayMark className={o.rw} label="Railway" /></span>
        <SetupTitle>{railway?.error ? t("Connect Railway again") : t("Connect Railway")}</SetupTitle>
        <p className={o.lead}>{t("Railway is the company that runs {company}'s Crewtavo. Log in to it once, and Crewtavo can:", { company: companyName })}</p>
        <ul className={o.gets}>
          <li className={o.get}><span className={o.getIc}><Icon name="metrics" size={16} /></span><span>{t("Show what hosting costs")}<small>{t("Each month, in Settings → Hosting")}</small></span></li>
          <li className={o.get}><span className={o.getIc}><Icon name="bell" size={16} /></span><span>{t("Warn you before Railway stops it")}<small>{t("When the trial runs out or the bill goes over your plan")}</small></span></li>
          <li className={o.get}><span className={o.getIc}><Icon name="globe" size={16} /></span><span>{t("Set up your own web address")}<small>{inSetup ? t("Now or later, from Home") : t("In Settings → Web address, when you'd like one")}</small></span></li>
        </ul>
        {overview.isPending ? <SectionSkeleton /> : railway ? <ConnectPanel railway={railway} /> : <ErrorState error={overview.error} onRetry={() => overview.refetch()} />}
        <p className={o.cost}>
          <Icon name="card" size={15} />
          <span>
            {t("Crewtavo is free. Railway's {days}-day trial comes with {credit} of credit; after that its Hobby plan is {price} a month, which covers what a Crewtavo uses.", { days: trial.days, credit: `$${trial.credit}`, price: `$${hobby.price}` })}{" "}
            <a href={COSTS_HELP} target="_blank" rel="noopener noreferrer">{t("What Railway costs")}<Icon name="external" size={11} /></a>
          </span>
        </p>
        <p className={o.help}>
          <Icon name="lock" size={15} />
          <span><T text="Crewtavo only uses {project} and never sees your card or billing. You can take the access back in Settings → Hosting any time." project={railway?.projectName ? <strong>{railway.projectName}</strong> : t("its own project")} /></span>
        </p>
        {railway?.oauth && (
          <details className={o.byToken}>
            <summary>{t("Can't log in with Railway?")}</summary>
            <div>
              <RailwayTokenForm tokensUrl={railway.tokensUrl} intro={TOKEN_INTRO} setup />
              <a className={o.linkOut} href={CONNECT_HELP} target="_blank" rel="noopener noreferrer">{t("Get help connecting Railway")}<Icon name="external" size={11} /></a>
            </div>
          </details>
        )}
        {/* Always there, and kept small: connecting is what to do, but nobody gets stuck here. */}
        <div className={o.skip}>
          <p>
            {t("Can't connect Railway?")}{" "}
            <button type="button" className={o.linkish} disabled={later.isPending} onClick={() => later.mutate()}>{t("Skip for now")}</button>
          </p>
          <small>{t("Crewtavo asks again tomorrow. Until you connect, it can't warn you before Railway stops it.")}</small>
          <FormError error={later.error} />
        </div>
      </SetupFrame>
    );
  }

  const data = overview.data;
  const connected = Boolean(data?.railway?.connected);
  const change = data?.change ?? null;
  const started = Boolean(change);
  // An address already under way is "your own domain"; otherwise they pick, keeping this one unless they say.
  const ownDomain = own ?? started;
  const current = host(data?.current) || window.location.host;
  const next = change && change.status !== "failed" ? change.domain : null;
  const url = `https://${current}`;
  const status = connected ? "done" : "skipped";
  const stage = <AddressStage business={companyName} trade={trade} current={current} next={next} />;

  if (phase === "done") {
    return (
      <SetupDone
        at="address"
        business={companyName}
        owner={ownerName}
        currency={currency}
        presetId={tradePreset}
        tradeName={trade}
        busy={finish.isPending}
        error={finish.error}
        onHome={() => finish.mutate({ status, own_domain: ownDomain && !started ? true : undefined })}
        onSignOut={onSignOut}
      />
    );
  }

  if (phase === "link") {
    return (
      <SetupFrame at="address" step="link" back={() => setPhase("pick")} onSignOut={onSignOut} live={t("your client page")} stage={stage} caption={t("The same address your clients' links use.")}>
        <SetupTitle>{t("Save your link")}</SetupTitle>
        <p className={o.lead}>{t("It's where you and your team sign in to {company}'s Crewtavo. Save it now, so it's easy to find tomorrow.", { company: companyName })}</p>
        <SaveLink url={url} email={ownerEmail} business={companyName} />
        <div className={o.acts}>
          <Button variant="primary" onClick={() => setPhase("done")}>{t("Continue")}<Icon name="arrowRight" size={18} /></Button>
        </div>
        <p className={o.help}><Icon name="info" size={15} />{t("Lost it later? It's in your Railway project, on the crewtavo service.")}</p>
      </SetupFrame>
    );
  }

  // A change to their own domain that's already under way: its steps, as in Settings → Web address.
  let body: ReactNode = null;
  if (started) {
    if (overview.isPending) body = <SectionSkeleton />;
    else if (!data) body = <ErrorState error={overview.error} onRetry={() => overview.refetch()} />;
    else body = <div className={o.ownSteps}><AddressScreen overview={data} returnTo="setup" choosing={choosing} onChoosing={setChoosing} checking={overview.isFetching} onCheck={() => overview.refetch()} /></div>;
  }

  return (
    <SetupFrame at="address" onSignOut={onSignOut} live={t("your client page")} stage={stage}>
      <SetupTitle>{t("Your web address")}</SetupTitle>
      <p className={o.lead}>{t("Every link you send uses it: quotes, invoices and your client page.")}</p>
      {!started && (
        <fieldset className={o.opts}>
          <legend className="sr-only">{t("Web address")}</legend>
          <label className={o.opt} data-on={!ownDomain || undefined}>
            <input type="radio" name="address" checked={!ownDomain} onChange={() => setOwn(false)} />
            <b>{t("Keep this address for now")}</b>
            <span className={o.addrText}>{current}</span>
            <span>{t("Works now. Nothing to set up.")}</span>
          </label>
          <label className={o.opt} data-on={ownDomain || undefined}>
            <input type="radio" name="address" checked={ownDomain} onChange={() => setOwn(true)} />
            <b>{t("Use your own domain")}</b>
            <span>{t("Like yourbusiness.com. Home lists it, and it takes about 10 minutes whenever you're ready.")}</span>
          </label>
        </fieldset>
      )}
      {body}
      <div style={{ marginTop: 12 }}><FormError error={finish.error} /></div>
      <div className={o.acts}>
        <Button variant="primary" onClick={() => setPhase("link")}>{t("Continue")}<Icon name="arrowRight" size={18} /></Button>
      </div>
      <p className={o.help}>
        <Icon name="info" size={15} />
        {connected && started && change?.status !== "done" ? t("Crewtavo finishes setting up the address by itself and lets you know when it's done.") : t("Change it any time in Settings → Web address.")}
      </p>
      {handed && connected && (
        <p className={`${o.help} ${o.linked}`}>
          <RailwayMark className={o.rw} />
          <span><strong>{t("Railway is connected.")}</strong> {t("That was set up while Crewtavo deployed, so it can warn you before Railway stops it. It only reaches its own project, and you can take the access back in Settings → Hosting.")}</span>
        </p>
      )}
    </SetupFrame>
  );
}
