/**
 * Settings → Web address: move Crewtavo from its Railway address (something.up.railway.app) to the
 * business's own, like crm.greenlawn.com. The owner types their domain after crm. and adds the
 * records it needs where their domain is managed; Crewtavo checks them as they go in. With Railway
 * access (Log in with Railway, or a project token) Crewtavo adds the address on Railway and switches
 * over by itself, so the screen leads with that; otherwise the last step is setting APP_URL by hand.
 * GET /api/address says where it stands. Choosing an address and connecting Railway ask for the
 * person's password: the address is where every reset, invite and client link points.
 */
import { ADDRESS_PREFIX, addressUrl, normalizeDomain, prefixedAddress, type AddressChange, type AddressCheck, type AddressOverview, type DnsProvider, type DnsRecordCheck } from "@crewtavo/core/address";
import { cloudflareTokenUrl, fillStep, GENERIC_DNS_PROVIDER, providerById, providerNote } from "@crewtavo/core/dns";
import { translateError } from "@crewtavo/core/i18n/patterns";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type ChangeEvent, type FormEvent, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Button, Spinner } from "@/components/ui/Button";
import { confirm } from "@/components/ui/Confirm";
import { Dialog } from "@/components/ui/Dialog";
import { Field, FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { Section } from "@/components/ui/Section";
import { Loading, SectionSkeleton } from "@/components/ui/Skeleton";
import { ErrorState } from "@/components/ui/States";
import { StatusPill } from "@/components/ui/StatusPill";
import { api, ApiError } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import { useSessionIfAny } from "@/lib/session";
import { toast } from "@/lib/toast";
import { PASSWORD_HINT } from "../apps/catalog";
import { RailwayMark } from "@/features/setup/RailwayMark";
import styles from "./WebAddressSettings.module.css";
import { msg, t, T } from "@/lib/i18n";

export const WEB_ADDRESS_KEY = ["web-address"];

const strong = (inner: ReactNode) => <strong>{inner}</strong>;
const codeInline = (inner: ReactNode) => <code className={styles.inline}>{inner}</code>;

const bare = (url: string) => url.replace(/^https?:\/\//, "").replace(/\/$/, "");
const recordsIn = (change: AddressChange) => change.records.length > 0 && change.records.every((r) => r.status === "ok");
/** On Cloudflare, once Railway has said exactly what the records are, Crewtavo can add them itself. */
const cloudflareCanAdd = (change: AddressChange) =>
  change.provider === "cloudflare" && change.automatic && change.records.length > 0 && change.records.every((r) => r.value !== null) && !recordsIn(change);
/** The DNS host, when Crewtavo could tell who it is. */
const knownProvider = (id: string | null): DnsProvider | null => {
  const provider = providerById(id);
  return provider.id !== GENERIC_DNS_PROVIDER.id ? provider : null;
};

export function WebAddressSettings() {
  const overview = useQuery({
    queryKey: WEB_ADDRESS_KEY,
    queryFn: () => api.get<AddressOverview>("/address"),
    staleTime: 5_000,
    // While records go in and Crewtavo switches over, keep checking so the page moves on by itself.
    refetchInterval: (query) => (["waiting", "switching"].includes(query.state.data?.change?.status ?? "") ? 15_000 : false),
    // Crewtavo restarts while it switches over; a missed check isn't worth a toast.
    meta: { silent: true },
  });
  const [choosing, setChoosing] = useState(false);
  useRailwayReturn();

  if (overview.isPending) return <Loading label={t("Loading your web address")}><SectionSkeleton rows={3} /></Loading>;
  if (!overview.data) return <ErrorState error={overview.error} onRetry={() => overview.refetch()} />;
  return <AddressScreen overview={overview.data} returnTo="settings" choosing={choosing} onChoosing={setChoosing} checking={overview.isFetching} onCheck={() => overview.refetch()} />;
}

/** Where Railway's sign-in comes back to: the setup step, this screen, or Settings → Hosting. */
export type RailwayReturn = "setup" | "settings" | "hosting";

interface ScreenProps {
  overview: AddressOverview;
  /** Where Railway's sign-in comes back to. */
  returnTo: RailwayReturn;
  /** The owner asked to pick an address (again). */
  choosing: boolean;
  onChoosing: (choosing: boolean) => void;
  checking: boolean;
  onCheck: () => void;
}

/** Settings → Web address and the setup step: the screen for where the address stands. */
export function AddressScreen(props: ScreenProps) {
  const { overview, choosing, onChoosing, checking, onCheck } = props;
  const { change } = overview;
  const settled = !change || change.status === "done";
  if (change?.status === "done" && !choosing && normalizeDomain(overview.current ?? "") === change.domain) return <Done overview={overview} change={change} onChange={() => onChoosing(true)} />;
  if (guided(overview, choosing)) return <AddressSteps {...props} />;
  if (choosing && settled) return <ChooseAddress overview={overview} onDone={() => onChoosing(false)} />;
  if (settled) return <CurrentAddress overview={overview} onChange={() => onChoosing(true)} />;
  if (change.status === "switching") return <Switching change={change} />;
  if (change.status === "failed") return <Failed overview={overview} change={change} />;
  return <Waiting overview={overview} change={change} checking={checking} onCheck={onCheck} />;
}

const onRailwayAddress = (url: string | null) => /(^|\.)railway\.app$/.test(normalizeDomain(url ?? "") ?? "railway.app");

/**
 * On Railway the steps lead the way, until Crewtavo is on the business's own domain. An address
 * being set up without Railway access gets the full instructions instead (Waiting): the owner does
 * the Railway part by hand there.
 */
function guided(overview: AddressOverview, choosing: boolean): boolean {
  if (overview.platform !== "railway" || !overview.railway) return false;
  const { change } = overview;
  if (change && change.status !== "done") return overview.railway.connected;
  return choosing || onRailwayAddress(overview.current);
}

const RETURNS: Record<string, string> = {
  expired: msg("The Railway sign-in expired. Try again."),
  cancelled: msg("Railway sign-in was cancelled."),
  error: msg("Railway couldn't be connected. The reason is below."),
};

/** Back from Railway's consent screen (?railway=connected, expired, cancelled or error): say how it went, then tidy the address bar. */
export function useRailwayReturn() {
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  const result = params.get("railway");
  useEffect(() => {
    if (!result) return;
    if (result === "connected") toast.success(t("Connected to Railway"), { description: t("Crewtavo can now warn you before Railway stops it, and set things up there for you.") });
    else toast.error(t(RETURNS[result] ?? RETURNS.error!));
    queryClient.invalidateQueries({ queryKey: WEB_ADDRESS_KEY });
    // Settings → Hosting (HostingSettings.tsx) reads Railway through the same connection.
    queryClient.invalidateQueries({ queryKey: ["hosting"] });
    queryClient.invalidateQueries({ predicate: (query) => query.queryKey[0] === "assistant-website" });
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete("railway");
        return next;
      },
      { replace: true },
    );
  }, [result, setParams, queryClient]);
}

/** An action that answers with the overview: the screen moves on to it. */
function useAddressAction<V = void>(action: (variables: V) => Promise<AddressOverview>, meta: { inline?: boolean; success?: string } = {}) {
  const queryClient = useQueryClient();
  return useMutation({
    meta,
    mutationFn: action,
    onSuccess: (next) => {
      queryClient.setQueryData(WEB_ADDRESS_KEY, next);
      queryClient.invalidateQueries({ predicate: (query) => query.queryKey[0] === "assistant-website" });
    },
  });
}

/** Crewtavo's address as it is, with a way to change it: on the business's own domain, or off Railway. */
function CurrentAddress({ overview, onChange }: { overview: AddressOverview; onChange: () => void }) {
  const own = Boolean(overview.current) && !onRailwayAddress(overview.current);
  return (
    <>
      <Section level={3} title={t("Crewtavo's web address")}>
        <div className={styles.body}>
          {overview.current ? <a className={styles.address} href={overview.current} target="_blank" rel="noreferrer"><BrowserBar address={bare(overview.current)} tone={own ? "new" : "old"} /></a> : <span className={styles.muted}>{t("Not set yet")}</span>}
          <p className="set-note">{own
            ? t("It's the address in every link Crewtavo sends: invites, quotes, invoices and the client hub.")
            : t("It's the address in every link Crewtavo sends: invites, quotes, invoices and the client hub. On your own domain, like {prefix}.yourbusiness.com, those links look like your business.", { prefix: ADDRESS_PREFIX })}</p>
          <div className={styles.actions}>
            <Button variant="primary" icon="globe" onClick={onChange}>{own ? t("Use a different address") : t("Use your own address")}</Button>
          </div>
        </div>
      </Section>
      <RailwayAccess overview={overview} />
      <RailwayDomains overview={overview} />
    </>
  );
}

type Railway = NonNullable<AddressOverview["railway"]>;

const STEPS = [
  { title: msg("Log in with Railway"), ahead: msg("So Crewtavo can set things up on Railway for you.") },
  { title: msg("Choose your domain"), ahead: msg("Use the one your website already has, or get a new one.") },
  { title: msg("Connect your domain"), ahead: msg("Add two records where you bought it. Crewtavo shows you how, or emails the steps to whoever looks after it. A domain bought on Railway skips this.") },
  { title: msg("Crewtavo switches over"), ahead: msg("By itself, once the new address works. Usually within an hour.") },
];

/**
 * On Railway: the way to the business's own address as four steps, ticked off as they're done,
 * with what to do now opened up under the current one. Settings → Web address and the setup step
 * both show it.
 */
export function AddressSteps({ overview, returnTo, choosing, onChoosing, checking, onCheck }: ScreenProps) {
  const queryClient = useQueryClient();
  const railway = overview.railway!;
  const change = overview.change && overview.change.status !== "done" ? overview.change : null;
  const picking = choosing && !change;
  const [buying, setBuying] = useState(false);
  // The address being typed, shown at the top as it'll look.
  const [draft, setDraft] = useState<string | null>(null);
  // A domain bought on Railway turns up on the crewtavo service a minute or so later: keep looking.
  useEffect(() => {
    if (!buying) return;
    if (change) {
      setBuying(false);
      return;
    }
    const timer = setInterval(() => queryClient.invalidateQueries({ queryKey: WEB_ADDRESS_KEY }), 10_000);
    return () => clearInterval(timer);
  }, [buying, change, queryClient]);

  const done = [railway.connected, Boolean(change), Boolean(change && recordsIn(change)), false];
  const current = picking ? 1 : done.indexOf(false);
  const summaries = [
    railway.projectName ? t("Crewtavo can make changes in {project}.", { project: railway.projectName }) : t("Crewtavo can make changes in your Railway project."),
    change?.domain,
    t("Your records are in."),
    null,
  ];
  const now = (step: number): ReactNode => {
    if (step === 0) return <LoginStep railway={railway} returnTo={returnTo} onByHand={() => onChoosing(true)} />;
    if (step === 1) return picking ? <ChooseAddress overview={overview} onDone={() => onChoosing(false)} onDraft={setDraft} bare /> : <DomainChoice railway={railway} buying={buying} onBuying={setBuying} onUseMine={() => onChoosing(true)} />;
    if (step === 2) return <ConnectStep overview={overview} change={change!} checking={checking} onCheck={onCheck} />;
    return <SwitchStep overview={overview} change={change!} checking={checking} onCheck={onCheck} />;
  };

  return (
    <Section level={3} title={change ? t("Setting up {domain}", { domain: change.domain }) : t("Use your own web address")}>
      <div className={styles.body}>
        <p className="set-note">
          {change
            ? overview.current
              ? t("Crewtavo stays at {address} until the new one works, so nothing changes for your team in the meantime.", { address: bare(overview.current) })
              : t("Crewtavo stays at its current address until the new one works, so nothing changes for your team in the meantime.")
            : t("It's the address in every link Crewtavo sends: invites, quotes, invoices and the client hub. On your own domain, those links look like your business, and your website stays just as it is.")}
        </p>
      <AddressMove from={overview.current} to={change?.domain ?? (picking ? draft : null)} />
      <ol className={styles.timeline}>
        {STEPS.map((step, i) => {
          const state = i === current ? "current" : done[i] ? "done" : "todo";
          return (
            <li key={step.title} data-state={state} aria-current={state === "current" ? "step" : undefined}>
              <span className={styles.dot} aria-hidden="true">{state === "done" ? <Icon name="check" size={14} bold /> : i + 1}</span>
              <div className="stack-sm" style={{ gap: 2, minWidth: 0 }}>
                <strong className={styles.stepTitle}>{t(step.title)}{state === "done" && <span className="sr-only">{t(": done")}</span>}</strong>
                {state === "current" ? <div className={styles.stepNow}>{now(i)}</div> : <span className={styles.stepAhead}>{state === "done" ? summaries[i] : t(step.ahead)}</span>}
              </div>
            </li>
          );
        })}
      </ol>
      {change ? (
        <div className={`row wrap ${styles.divided}`} style={{ justifyContent: "space-between" }}>
          <StopButton overview={overview} domain={change.domain} />
          <RailwayAccess overview={overview} />
        </div>
      ) : railway.connected ? (
        <div className={styles.divided}><RailwayAccess overview={overview} /></div>
      ) : null}
      </div>
    </Section>
  );
}

/** Step 1: Railway's sign-in, with a sketch of the screen it opens. */
function LoginStep({ railway, returnTo, onByHand }: { railway: Railway; returnTo: RailwayReturn; onByHand: () => void }) {
  return (
    <div className="stack">
      {railway.error && <Problem title={t("Railway isn't connected")}>{translateError(t.locale, railway.error)}</Problem>}
      {railway.oauth ? (
        <div className={styles.split}>
          <div className="stack-sm">
            <span className={styles.lead}>{t("Railway runs your Crewtavo. Once you log in, Crewtavo adds your address there and switches over by itself, so you never have to open Railway's settings.")}</span>
            <ConnectRailway returnTo={returnTo} projectName={railway.projectName} />
          </div>
          <RailwaySketch projectName={railway.projectName} />
        </div>
      ) : (
        <RailwayTokenForm tokensUrl={railway.tokensUrl} />
      )}
      <span className={styles.lockNote}>
        <Icon name="lock" size={13} />
        <span>{t("Crewtavo only uses its own project, and you can take the access back any time in Settings.")}</span>
      </span>
      <details className={styles.details}>
        <summary>{t("Can't log in with Railway?")}</summary>
        <div className="stack-sm">
          {railway.oauth && <RailwayTokenForm tokensUrl={railway.tokensUrl} />}
          <button type="button" className="link-btn small" style={{ justifySelf: "start" }} onClick={onByHand}>{t("Or set it all up by hand")}</button>
        </div>
      </details>
    </div>
  );
}

/** What Railway's sign-in asks, drawn small, so the real screen looks familiar. */
export function RailwaySketch({ projectName }: { projectName: string | null }) {
  return (
    <div className={styles.sketch} aria-hidden="true" lang="en">
      <div className={styles.sketchTop}><i /><i /><i /><span>{t("On Railway")}</span></div>
      <div className={styles.sketchBody}>
        {/* i18n-ignore: Railway's own screen is in English, so its drawing is too. */}
        <span className={styles.sketchRow}><b>1</b>Projects<span className={styles.sketchSelect}><span className={styles.barText}>{projectName ?? t("your project")}</span><Icon name="chevronDown" size={14} /></span></span>
        <span className={styles.sketchRow}><b>2</b><T text="Press <a>Authorize</a>" a={(inner) => <span className={styles.sketchAllow}>{inner}</span>} /></span>
      </div>
    </div>
  );
}

/** Step 2: the domain they already have, or a new one bought on Railway (which needs no records). */
function DomainChoice({ railway, buying, onBuying, onUseMine }: { railway: Railway; buying: boolean; onBuying: (buying: boolean) => void; onUseMine: () => void }) {
  const { domains, settingsUrl } = railway;
  if (buying) {
    return (
      <div className="stack">
        {domains.length > 0 ? <RailwayDomainList domains={domains} /> : <span className={styles.okLine}><Spinner size={14} />{t("Waiting for your new domain. It shows up here a minute or so after you buy it.")}</span>}
        <ol className={styles.steps}>
          <li><T text="On Railway, open the <b>crewtavo</b> service's <b>Settings</b> and find <b>Networking</b>." b={(inner) => <strong>{inner}</strong>} /></li>
          <li><T text="Press <b>Buy a Domain</b> and buy the one you want. Railway bills it to your Railway account." b={(inner) => <strong>{inner}</strong>} /></li>
          <li><T text="Back here, press <b>Use this domain</b> next to it." b={(inner) => <strong>{inner}</strong>} /></li>
        </ol>
        <div className="row wrap" style={{ gap: 12 }}>
          {settingsUrl && <ExternalButton href={settingsUrl}>{t("Open Railway again")}</ExternalButton>}
          <button type="button" className="link-btn small" onClick={() => onBuying(false)}>{t("Back")}</button>
        </div>
      </div>
    );
  }
  return (
    <div className="stack">
      {domains.length > 0 && (
        <div className="stack-sm">
          <strong className={styles.minor}>{t("Already on Railway")}</strong>
          <RailwayDomainList domains={domains} />
        </div>
      )}
      <span className={styles.lead}>{t("Do you already have a domain for your business?")}</span>
      <div className={styles.choices}>
        <button type="button" className={styles.choice} onClick={onUseMine}>
          <span className={styles.choiceIcon}><Icon name="globe" size={18} /></span>
          <strong>{t("Yes, use mine")}</strong>
          <span className={styles.choiceText}>{t("The one your website or work email uses. Crewtavo goes on {prefix}. in front of it, and you add two records where you bought it.", { prefix: ADDRESS_PREFIX })}</span>
        </button>
        {settingsUrl && (
          <button
            type="button"
            className={styles.choice}
            onClick={() => {
              window.open(settingsUrl, "_blank", "noopener");
              onBuying(true);
            }}
          >
            <span className={styles.choiceIcon}><Icon name="card" size={18} /></span>
            <strong>{t("No, get me one")}</strong>
            <span className={styles.choiceText}>{t("Buy one on Railway, billed to your Railway account. Railway connects it for you.")}</span>
            <StatusPill label={t("Nothing to set up")} tone="good" />
          </button>
        )}
      </div>
    </div>
  );
}

interface StepProps { overview: AddressOverview; change: AddressChange; checking: boolean; onCheck: () => void }

/** Step 3: the records to add where the domain is managed, or to send to whoever looks after it. */
function ConnectStep({ overview, change, checking, onCheck }: StepProps) {
  // When Crewtavo can add the records itself, that comes first; sending them on is the fallback.
  const quick = cloudflareCanAdd(change);
  return (
    <div className="stack">
      {change.error && <Problem>{translateError(t.locale, change.error)}</Problem>}
      {!quick && <SendSteps change={change} />}
      <RecordsCard overview={overview} change={change} bare />
      {quick && <SendSteps change={change} below={false} />}
      <span className="set-note">
        {t("Once the records are in, you can close this page. Crewtavo finishes by itself and lets you know when it's done.")}{" "}
        <button type="button" className="link-btn small" disabled={checking} onClick={onCheck}>{checking ? t("Checking…") : t("Check now")}</button>
      </span>
    </div>
  );
}

/** Step 4: waiting for the address to work, then the switch. */
function SwitchStep({ overview, change, checking, onCheck }: StepProps) {
  const finish = useAddressAction(() => api.post<AddressOverview>("/address/finish"), { inline: true });
  if (change.status === "switching") {
    return (
      <div className="stack-sm" aria-live="polite">
        <span className={styles.okLine}><Spinner size={16} />{t("Crewtavo is restarting at {url}. This takes a couple of minutes.", { url: addressUrl(change.domain) })}</span>
        <span className="set-note"><T text="This page keeps checking. If it stops updating, open <link>{domain}</link> and sign in there." link={(inner) => <a href={addressUrl(change.domain)}>{inner}</a>} domain={change.domain} /></span>
      </div>
    );
  }
  const lastStep = !change.automatic && change.reachable && !change.live;
  return (
    <div className="stack">
      {change.status === "failed" ? <Problem title={t("Switching didn't finish")}>{change.error ? translateError(t.locale, change.error) : t("Something went wrong. Try again.")}</Problem> : change.error && <Problem>{translateError(t.locale, change.error)}</Problem>}
      <span className={styles.lead}>{change.reachable ? t("The new address works. Crewtavo is switching over to it.") : t("Your records are in. The new address usually starts working within a few minutes, sometimes up to an hour.")}</span>
      <Progress overview={overview} change={change} />
      {lastStep ? (
        <LastStep overview={overview} domain={change.domain} />
      ) : change.status === "failed" ? (
        <div className="stack-sm">
          <FormError error={finish.error} />
          <div className={styles.actions}><Button variant="primary" icon="refresh" loading={finish.isPending} onClick={() => finish.mutate()}>{t("Try again")}</Button></div>
        </div>
      ) : (
        <span className="set-note">
          {t("You can close this page. Crewtavo finishes by itself and lets you know when it's done.")}{" "}
          <button type="button" className="link-btn small" disabled={checking} onClick={onCheck}>{checking ? t("Checking…") : t("Check now")}</button>
        </span>
      )}
    </div>
  );
}

/** Where Crewtavo is now, and the address it's moving to. */
function AddressMove({ from, to }: { from: string | null; to: string | null }) {
  return (
    <div className={styles.move} aria-hidden="true">
      <span className={styles.moveSide}>
        <span className={styles.moveLabel}>{t("Now")}</span>
        <BrowserBar address={from ? bare(from) : t("Not set yet")} tone="old" />
      </span>
      <span className={styles.moveArrow}><Icon name="arrowRight" size={20} /></span>
      <span className={styles.moveSide}>
        <span className={styles.moveLabel}>{t("Your own")}</span>
        <BrowserBar address={to ?? t("{prefix}.yourbusiness.com", { prefix: ADDRESS_PREFIX })} tone={to ? "new" : "example"} />
      </span>
    </div>
  );
}

/** An address as a browser's address bar shows it. */
function BrowserBar({ address, tone = "new" }: { address: string; tone?: "old" | "new" | "example" }) {
  return (
    <span className={styles.bar} data-tone={tone}>
      <Icon name="lock" size={12} />
      <span className={styles.barText}>{address}</span>
    </span>
  );
}

/** Log in with Railway: the person's password, Railway's consent screen, then back to Settings or the setup step. */
/** `railway`: Railway's own dark button with its mark, the whole width (the setup step). */
export function ConnectRailway({ returnTo, returnPath, projectName, label = t("Log in with Railway"), railway = false }: { returnTo: RailwayReturn; returnPath?: string; projectName: string | null; label?: string; railway?: boolean }) {
  const queryClient = useQueryClient();
  const [asking, setAsking] = useState(false);
  const connect = useMutation({
    meta: { inline: true },
    mutationFn: (password?: string) => api.post<{ authorization_url: string }>("/railway/connect", { return_to: returnTo, ...(returnPath ? { return_path: returnPath } : {}), ...(password ? { password } : {}) }),
    onSuccess: (r) => window.location.assign(r.authorization_url),
    // Railway may have refused to register this instance; the overview then offers the token instead.
    onError: () => queryClient.invalidateQueries({ queryKey: WEB_ADDRESS_KEY }),
  });
  // In setup the owner signed in moments ago, which the API takes for the password: try without it,
  // and ask only if it wants it after all.
  const start = async () => {
    connect.reset();
    if (returnTo !== "setup") return setAsking(true);
    try {
      await connect.mutateAsync(undefined);
    } catch (error) {
      if (error instanceof ApiError && error.message === RAILWAY_PASSWORD) {
        connect.reset();
        setAsking(true);
      }
    }
  };
  return (
    <div className="stack-sm">
      <div className={styles.actions}>
        {railway ? (
          <Button variant="dark" block className={styles.railwayButton} loading={connect.isPending || connect.isSuccess} onClick={() => void start()}>
            {!(connect.isPending || connect.isSuccess) && <RailwayMark className={styles.railwayMark} />}{label}
          </Button>
        ) : (
          <Button variant="primary" icon="arrowRight" loading={connect.isPending || connect.isSuccess} onClick={() => void start()}>{label}</Button>
        )}
      </div>
      <span className="set-note">
        {projectName
          ? <T text="On Railway's screen, press Authorize. To give Crewtavo only <project>{name}</project>, choose Change, then Selected projects, first." project={(inner) => <strong>{inner}</strong>} name={projectName} />
          : t("On Railway's screen, press Authorize. To give Crewtavo only this project, choose Change, then Selected projects, first.")}
      </span>
      {!asking && <FormError error={connect.error} />}
      {asking && (
        <PasswordDialog
          title={t("Log in with Railway")}
          body={t("With access, Crewtavo can set up your own web address and switch over to it by itself. Railway's screen opens next.")}
          action="Continue to Railway"
          requiredMessage={t(RAILWAY_PASSWORD)}
          busy={connect.isPending || connect.isSuccess}
          error={connect.error}
          onConfirm={(password) => connect.mutate(password)}
          onClose={() => setAsking(false)}
        />
      )}
    </div>
  );
}

const ADDRESS_PASSWORD = msg("Enter your password to change Crewtavo's web address.");
const RAILWAY_PASSWORD = msg("Enter your password to connect Railway.");

/** The person's own password, for choosing an address or connecting Railway, which both move where Crewtavo's links point (the API checks it). */
function YourPassword({ value, onChange, requiredMessage, autoFocus }: { value: string; onChange: (password: string) => void; requiredMessage: string; autoFocus?: boolean }) {
  return (
    <Field label={t("Your Crewtavo password")} hint={t(PASSWORD_HINT)} requiredMessage={requiredMessage}>
      <input className="input" type="password" value={value} onChange={(e) => onChange(e.target.value)} autoComplete="current-password" maxLength={200} required autoFocus={autoFocus} style={{ maxWidth: 320 }} />
    </Field>
  );
}

/** One step that asks for the person's password first; it's cleared once sent, and a wrong one says so here. */
function PasswordDialog({ title, body, action, requiredMessage, busy, error, onConfirm, onClose }: { title: string; body: string; action: string; requiredMessage: string; busy: boolean; error: unknown; onConfirm: (password: string) => void; onClose: () => void }) {
  const [password, setPassword] = useState("");
  return (
    <Dialog open onClose={onClose} title={title} size="sm">
      <form
        className="stack-sm"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          onConfirm(password);
          setPassword("");
        }}
      >
        <div className="muted" style={{ marginTop: -6 }}>{body}</div>
        <YourPassword value={password} onChange={setPassword} requiredMessage={requiredMessage} autoFocus />
        <FormError error={error} />
        <div className="form-actions">
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" variant="primary" loading={busy}>{action}</Button>
        </div>
      </form>
    </Dialog>
  );
}

/**
 * Domains already on the crewtavo service in Railway, such as one just bought there. Railway runs
 * their DNS, so switching to one needs no records at all.
 */
export function RailwayDomains({ overview }: { overview: AddressOverview }) {
  const railway = overview.railway;
  if (!railway?.connected) return null;
  return (
    <Section level={3} title={t("Domains on Railway")} action={railway.settingsUrl ? <a href={railway.settingsUrl} target="_blank" rel="noreferrer"><Icon name="external" size={14} />{t("Buy a domain on Railway")}</a> : undefined}>
      <div className={styles.body}>
        {railway.domains.length > 0 ? (
          <RailwayDomainList domains={railway.domains} />
        ) : (
          <p className="set-note">{t("Need a domain? Buy one on Railway and it shows here. Railway sets it up, so there's nothing to add.")}</p>
        )}
        {railway.settingsUrl && <p className="set-note">{t("On the crewtavo service's Settings, under Networking, press Buy a Domain.")}</p>}
      </div>
    </Section>
  );
}

function RailwayDomainList({ domains }: { domains: Railway["domains"] }) {
  const owner = useChoosesAddress();
  const queryClient = useQueryClient();
  // The domain picked, while its password is asked for.
  const [picked, setPicked] = useState<string | null>(null);
  const use = useMutation({
    meta: { inline: true },
    mutationFn: ({ domain, password }: { domain: string; password: string }) => api.post<AddressOverview>("/address/start", { domain, password }),
    onSuccess: (next) => {
      setPicked(null);
      queryClient.setQueryData(WEB_ADDRESS_KEY, next);
    },
  });
  return (
    <>
      <ul className={styles.domains}>
        {domains.map((d) => (
          <li key={d.domain} className={styles.domain}>
            <span className={styles.domainText}>
              <strong>{d.domain}</strong>
              <span>{d.verified && d.certificate === "issued" ? t("Ready to use") : t("Railway is still setting it up. You can choose it now.")}</span>
            </span>
            {owner && <Button size="sm" loading={use.isPending && use.variables?.domain === d.domain} onClick={() => { use.reset(); setPicked(d.domain); }}>{t("Use this domain")}</Button>}
          </li>
        ))}
      </ul>
      {!owner && <p className="set-note">{t(OWNER_CHOOSES)}</p>}
      {picked && (
        <PasswordDialog
          title={t("Use {domain}?", { domain: picked })}
          body={t("Crewtavo switches over to it once it works, and every link it sends uses it from then on.")}
          action={t("Use this domain")}
          requiredMessage={t(ADDRESS_PASSWORD)}
          busy={use.isPending}
          error={use.error}
          onConfirm={(password) => use.mutate({ domain: picked, password })}
          onClose={() => setPicked(null)}
        />
      )}
    </>
  );
}

/** Said to an admin where an owner would choose the address (POST /api/address/start is owners only). */
const OWNER_CHOOSES = msg("Only the owner can choose Crewtavo's web address, since every link it sends points there, the owner's own password resets included.");

type ChooseProps = { overview: AddressOverview; onDone: () => void; onDraft?: (domain: string | null) => void; bare?: boolean };

/** Whether the person here may choose the address. No session yet is the setup step, which only the owner sees (lib/session.tsx). */
const useChoosesAddress = () => (useSessionIfAny()?.role ?? "owner") === "owner";

/** The owner chooses the address; anyone else is told so. */
export function ChooseAddress(props: ChooseProps) {
  if (useChoosesAddress()) return <AddressForm {...props} />;
  return (
    <div className={styles.body}>
      <p className="set-note">{t(OWNER_CHOOSES)}</p>
      <div className={styles.actions}><Button variant="ghost" onClick={props.onDone}>{props.bare ? t("Back") : t("Cancel")}</Button></div>
    </div>
  );
}

/** `bare`: inside the steps, which already say what this is. `onDraft` hears the address as it's typed. */
function AddressForm({ overview, onDone, onDraft, bare = false }: ChooseProps) {
  const queryClient = useQueryClient();
  const currentDomain = normalizeDomain(overview.current ?? "");
  // crm. is filled in and they type the rest, so nobody puts in the bare domain (their website) by
  // mistake. `whole` is for anyone who wants a different name: they type the whole address.
  const [whole, setWhole] = useState(false);
  const suggested = overview.suggestion && overview.suggestion !== currentDomain ? overview.suggestion : "";
  const [text, setText] = useState(afterPrefix(suggested));
  // Check as they type, once they pause.
  const [settledText, setSettledText] = useState(text);
  useEffect(() => {
    const timer = setTimeout(() => setSettledText(text), 500);
    return () => clearTimeout(timer);
  }, [text]);
  const addressOf = (value: string) => (whole ? normalizeDomain(value) : prefixedAddress(value));
  const domain = addressOf(text);
  const settled = addressOf(settledText);
  const typing = settledText !== text;
  const check = useQuery({
    queryKey: ["web-address-check", settled],
    queryFn: () => api.post<AddressCheck>("/address/check", { domain: settled }),
    enabled: Boolean(settled) && settled !== currentDomain,
    staleTime: 60_000,
    retry: false,
    meta: { silent: true },
  });
  const result = settled === domain ? check.data : undefined;
  const problem =
    domain && domain === currentDomain ? t("That's already Crewtavo's address.")
    : !typing && text.trim() && !domain ? (whole ? t("That doesn't look like a web address. Type it like {prefix}.yourbusiness.com.", { prefix: ADDRESS_PREFIX }) : text.includes(".") ? t("That doesn't look like a domain. Type it like yourbusiness.com.") : t("Type the whole domain, with its ending, like yourbusiness.com."))
    : result?.problem ? translateError(t.locale, result.problem) : null;
  const provider = knownProvider(result?.provider ?? null);
  // More than the domain after crm. (crm.www2.greenlawn.com): offer crm. right in front of the domain.
  const closer = !whole && result?.zone ? `${ADDRESS_PREFIX}.${result.zone}` : null;
  const better = closer && closer !== domain && closer !== currentDomain ? closer : null;
  useEffect(() => onDraft?.(domain && !problem ? domain : null), [domain, problem, onDraft]);
  // Every link Crewtavo sends will use the address, so choosing it asks for the person's password.
  const [password, setPassword] = useState("");
  const start = useMutation({
    meta: { inline: true },
    mutationFn: () => api.post<AddressOverview>("/address/start", { domain, password }),
    onSuccess: (next) => {
      queryClient.setQueryData(WEB_ADDRESS_KEY, next);
      onDone();
    },
    onSettled: () => setPassword(""),
  });
  const fill = (value: string) => {
    setText(value);
    setSettledText(value);
    start.reset();
  };
  const switchTo = (next: boolean) => {
    setWhole(next);
    fill(next ? domain ?? "" : afterPrefix(domain ?? ""));
  };
  const input = {
    value: text,
    onChange: (e: ChangeEvent<HTMLInputElement>) => { setText(e.target.value); start.reset(); },
    inputMode: "url" as const,
    autoCapitalize: "none",
    autoCorrect: "off",
    spellCheck: false,
    autoFocus: true,
    maxLength: 300,
  };

  return (
    <form className={styles.body} onSubmit={(e: FormEvent) => { e.preventDefault(); if (domain && !problem) start.mutate(); }}>
      {!bare && (
        <div className={styles.formHead}>
          <h3 className={styles.title}>{t("Choose your address")}</h3>
          <p className="set-note">{t("Crewtavo goes on {prefix}. in front of your business's domain, so your website and email stay just as they are. To finish, you'll sign in where the domain is managed, usually where you bought it.", { prefix: ADDRESS_PREFIX })}</p>
        </div>
      )}
      <div className="stack-sm">
        {whole ? (
          <Field label={t("Address")} hint={t("The whole address, like {prefix}.yourbusiness.com. Your domain on its own (yourbusiness.com) would replace your website.", { prefix: ADDRESS_PREFIX })} error={problem}>
            <input {...input} className="input" placeholder={t("{prefix}.yourbusiness.com", { prefix: ADDRESS_PREFIX })} />
          </Field>
        ) : (
          <Field label={t("Your address")} hint={t("{prefix}. is filled in for you. Type the rest: your business's domain, the one your website or work email uses.", { prefix: ADDRESS_PREFIX })} error={problem}>
            <div className={`input ${styles.prefixed}`} onClick={(e) => e.currentTarget.querySelector("input")?.focus()}>
              <span className={styles.prefix} aria-hidden="true">{ADDRESS_PREFIX}.</span>
              {/* Tidy a pasted website or email down to the domain once they move on. */}
              <input {...input} placeholder={t("yourbusiness.com")} onBlur={() => { if (domain && afterPrefix(domain) !== text) fill(afterPrefix(domain)); }} />
            </div>
          </Field>
        )}
        <button type="button" className="link-btn small" style={{ justifySelf: "start" }} onClick={() => switchTo(!whole)}>
          {whole ? t("Put {prefix}. in front for me", { prefix: ADDRESS_PREFIX }) : t("Use a different name than {prefix}", { prefix: ADDRESS_PREFIX })}
        </button>
      </div>
      {domain && !problem && (
        <div className="stack-sm">
          {whole ? (
            domain !== text.trim().toLowerCase() && <span className="set-note">{t("Crewtavo will use {domain}.", { domain })}</span>
          ) : (
            <div className={styles.preview}>
              <span className={styles.minor}>{t("Crewtavo will be at")}</span>
              <BrowserBar address={domain} />
              <span className="set-note">{t("Your website stays at {zone}.", { zone: result?.zone ?? afterPrefix(domain) })}</span>
            </div>
          )}
          {!result && !typing && check.isFetching && <span className={styles.okLine}><Spinner size={14} />{t("Checking {domain}…", { domain })}</span>}
          {provider && <span className={styles.okLine}><Icon name="check" size={14} />{t("Your domain's DNS is at {provider}.", { provider: provider.label })}</span>}
          {better && (
            <div className="callout">
              <Icon name="info" size={16} />
              <div className="grow stack-sm">
                <span>{t("Your domain is {zone}. Most businesses use {better}.", { zone: result!.zone!, better })}</span>
                <Button size="sm" style={{ justifySelf: "start" }} onClick={() => fill(afterPrefix(better))}>{t("Use {better}", { better })}</Button>
              </div>
            </div>
          )}
          {result && result.warnings.length > 0 && (
            <div className="callout">
              <Icon name="info" size={16} />
              <ul className={styles.list} style={{ flex: 1, minWidth: 0 }}>{result.warnings.map((w) => <li key={w}>{translateError(t.locale, w)}</li>)}</ul>
            </div>
          )}
        </div>
      )}
      <YourPassword value={password} onChange={(value) => { setPassword(value); start.reset(); }} requiredMessage={t(ADDRESS_PASSWORD)} />
      <FormError error={start.error} />
      <div className={styles.actions}>
        <Button type="submit" variant="primary" icon="arrowRight" loading={start.isPending} disabled={!domain || Boolean(problem)}>{t("Continue")}</Button>
        <Button variant="ghost" onClick={onDone}>{bare ? t("Back") : t("Cancel")}</Button>
      </div>
    </form>
  );
}

/** greenlawn.com for crm.greenlawn.com: what goes in the box after crm. */
const afterPrefix = (address: string) => address.replace(/^crm\./, "");

export function Waiting({ overview, change, checking, onCheck }: { overview: AddressOverview; change: AddressChange; checking: boolean; onCheck: () => void }) {
  const lastStep = !change.automatic && change.reachable && !change.live;
  return (
    <>
      <Section level={3} title={t("Setting up {domain}", { domain: change.domain })}>
        <div className={styles.body}>
        <p className="set-note">{summary(overview, change)}</p>
        {change.error && <Problem>{translateError(t.locale, change.error)}</Problem>}
        <Progress overview={overview} change={change} />
        {change.automatic && (
          <div className="callout callout-info">
            <Icon name="info" size={16} />
            <span className="grow">{recordsIn(change) ? t("You can close this page. Crewtavo finishes by itself and lets you know when it's done.") : t("Once the records are in, you can close this page. Crewtavo finishes by itself and lets you know when it's done.")}</span>
          </div>
        )}
        {lastStep ? (
          <LastStep overview={overview} domain={change.domain} />
        ) : (
          <span className="set-note">
            {t("This page checks again every 15 seconds.")}{" "}
            <button type="button" className="link-btn small" disabled={checking} onClick={onCheck}>{checking ? t("Checking…") : t("Check now")}</button>
          </span>
        )}
        </div>
      </Section>
      {overview.platform === "railway" && !change.automatic && <RailwayStep overview={overview} domain={change.domain} />}
      <RecordsCard overview={overview} change={change} />
      {overview.platform !== "railway" && <ServerSteps domain={change.domain} />}
      <div className={styles.footer}>
        <StopButton overview={overview} domain={change.domain} />
        <RailwayAccess overview={overview} />
      </div>
    </>
  );
}

function summary(overview: AddressOverview, change: AddressChange): string {
  if (change.reachable) return change.automatic || change.live ? t("The new address works. Crewtavo is switching over to it.") : t("The new address works. One last step and Crewtavo switches over.");
  if (overview.platform !== "railway") {
    return recordsIn(change) ? t("Your domain points at your server. Next, put HTTPS in front of Crewtavo (below).") : t("Point your domain at your server, then put HTTPS in front of Crewtavo. This page checks each step as you go.");
  }
  if (recordsIn(change)) return t("Your records are in. The new address usually starts working within a few minutes, sometimes up to an hour.");
  if (!change.automatic) return t("Railway needs to know the new address, and your domain needs two records that point it here. This page checks each step as you go.");
  return t("Add the records below where your domain is managed. This page checks them as you go.");
}

function Progress({ overview, change }: { overview: AddressOverview; change: AddressChange }) {
  const items: Array<{ label: string; done: boolean; failed?: boolean }> = [
    { label: t("Records in place"), done: recordsIn(change) },
    ...(change.certificate === null && overview.platform !== "railway" ? [] : [{ label: t("Secure connection (HTTPS) ready"), done: change.certificate === "issued" || change.reachable, failed: change.certificate === "failed" }]),
    { label: t("The new address opens Crewtavo"), done: change.reachable },
    { label: t("Crewtavo switched over"), done: change.live },
  ];
  const current = items.findIndex((i) => !i.done);
  return (
    <ol className={styles.progress} aria-label={t("Progress")}>
      {items.map((item, i) => {
        const state = item.done ? "done" : item.failed ? "failed" : i === current ? "current" : "todo";
        return (
          <li key={item.label} data-state={state}>
            <span className={styles.mark} aria-hidden="true">{item.done ? <Icon name="check" size={14} bold /> : item.failed ? <Icon name="x" size={14} bold /> : null}</span>
            {item.label}
            <span className="sr-only">{item.done ? t(": done") : item.failed ? t(": failed") : t(": not yet")}</span>
          </li>
        );
      })}
    </ol>
  );
}

/** The address works but Crewtavo can't switch by itself: set APP_URL, then check. */
function LastStep({ overview, domain }: { overview: AddressOverview; domain: string }) {
  const finish = useAddressAction(() => api.post<AddressOverview>("/address/finish"), { inline: true });
  return (
    <div className={styles.panel}>
      <strong className={styles.minor}>{t("One last step: tell Crewtavo its new address")}</strong>
      <ol className={styles.steps}>
        {overview.platform === "railway" ? <RailwayAppUrl overview={overview} domain={domain} /> : <ServerAppUrl domain={domain} />}
      </ol>
      <span className="set-note">{t("Once it has restarted, check again.")}</span>
      <FormError error={finish.error} />
      <div className={styles.actions}>
        <Button variant="primary" icon="refresh" loading={finish.isPending} onClick={() => finish.mutate()}>{t("Check again")}</Button>
      </div>
    </div>
  );
}

function RailwayAppUrl({ overview, domain }: { overview: AddressOverview; domain: string }) {
  return (
    <>
      <li>
        <div className="stack-sm">
          <span><T text="Open the <b>crewtavo</b> service's <b>Variables</b>, set <c>APP_URL</c> to this, and press <b>Deploy</b>:" b={strong} c={codeInline} /></span>
          <Copyable value={addressUrl(domain)} what="APP_URL" />
          {overview.railway?.variablesUrl && <ExternalButton href={overview.railway.variablesUrl}>{t("Open Variables")}</ExternalButton>}
        </div>
      </li>
      <li><T text="Open the <b>auth</b> service and choose <b>Redeploy</b>, so sign-in emails use the new address too." b={strong} /></li>
    </>
  );
}

function ServerAppUrl({ domain }: { domain: string }) {
  return (
    <>
      <li>
        <div className="stack-sm">
          <span><T text="In <c>.env.instance</c>, set:" c={codeInline} /></span>
          <Copyable value={`APP_URL=${addressUrl(domain)}`} what="APP_URL" />
        </div>
      </li>
      <li><T text="Run <c>npm run instance</c> again." c={codeInline} /></li>
    </>
  );
}

/** Railway has to know the address: Crewtavo adds it with Railway access, or the owner does it by hand. */
function RailwayStep({ overview, domain }: { overview: AddressOverview; domain: string }) {
  const railway = overview.railway;
  const oauth = Boolean(railway?.oauth);
  const [pasting, setPasting] = useState(false);

  return (
    <Section level={3} title={t("Add the address on Railway")}>
      <div className={styles.body}>
      <p className="set-note">{t("Railway runs Crewtavo, so it needs to know the new address too.")}</p>
      {railway?.error && !railway.connected && <Problem title={t("Railway couldn't be connected")}>{translateError(t.locale, railway.error)}</Problem>}
      {railway?.connected ? (
        <span className={styles.okLine}><Icon name="check" size={16} />{t("Crewtavo is connected to Railway and is adding the address there. This page updates by itself.")}</span>
      ) : pasting || !oauth ? (
        <RailwayTokenForm tokensUrl={railway?.tokensUrl ?? null} onLogin={oauth ? () => setPasting(false) : undefined} />
      ) : (
        <div className="stack-sm">
          <ConnectRailway returnTo="settings" projectName={railway?.projectName ?? null} />
          <span className="set-note">{t("Recommended. Crewtavo adds the address in Railway for you, then switches over by itself once it works.")}</span>
          <button type="button" className="link-btn small" style={{ justifySelf: "start" }} onClick={() => setPasting(true)}>{t("Or paste a Railway token instead")}</button>
        </div>
      )}
      <details className={styles.details}>
        <summary>{t("Do it by hand instead")}</summary>
        <ol className={styles.steps}>
          <li>
            <div className="stack-sm">
              <span><T text="Open the <b>crewtavo</b> service's <b>Settings</b>. Under <b>Networking</b>, choose <b>+ Custom Domain</b>." b={strong} /></span>
              {railway?.settingsUrl && <ExternalButton href={railway.settingsUrl}>{t("Open Settings")}</ExternalButton>}
            </div>
          </li>
          <li>
            <div className="stack-sm">
              <span><T text="Type this address, and choose port <b>8080</b>:" b={strong} /></span>
              <Copyable value={domain} what="Address" />
            </div>
          </li>
          <li>{t("Railway then shows two records to add. Add them where your domain is managed (the next step on this page).")}</li>
          <li>{t("Wait for Railway to show a green check next to the address. Then:")}</li>
          <RailwayAppUrl overview={overview} domain={domain} />
        </ol>
      </details>
      </div>
    </Section>
  );
}

/** `intro`: what a token does where the form is shown (the address switch, unless it says otherwise). */
/** `setup`: right after signing in, the server needs no password, so the field shows only if it asks. */
export function RailwayTokenForm({ tokensUrl, onLogin, intro, setup = false }: { tokensUrl: string | null; onLogin?: () => void; intro?: ReactNode; setup?: boolean }) {
  const [token, setToken] = useState("");
  const [password, setPassword] = useState("");
  const [asked, setAsked] = useState(!setup);
  const save = useAddressAction((value: { token: string; password: string }) => api.post<AddressOverview>("/railway/token", value), { inline: true, success: t("Connected to Railway") });
  return (
    <form className="stack-sm" onSubmit={(e: FormEvent) => { e.preventDefault(); if (token.trim()) save.mutate({ token: token.trim(), password }, {
      onError: (error) => { if (error instanceof ApiError && error.message === RAILWAY_PASSWORD) setAsked(true); },
      onSettled: () => setPassword(""),
    }); }}>
      <span className="set-note">{intro ?? t("With a project token, Crewtavo adds the address in Railway for you, then switches over by itself once it works.")}</span>
      <ol className={styles.steps}>
        <li>
          <div className="stack-sm">
            <span><T text="In your Railway project, open <b>Settings</b>, then <b>Tokens</b>." b={strong} /></span>
            {tokensUrl && <ExternalButton href={tokensUrl}>{t("Open Tokens")}</ExternalButton>}
          </div>
        </li>
        <li>{t("Make a new token. Any name works, like Crewtavo. Pick the environment Crewtavo runs in (usually production).")}</li>
        <li>{t("Copy the token and paste it here.")}</li>
      </ol>
      <Field label={t("Project token")}>
        <input className="input" type="password" value={token} onChange={(e) => { setToken(e.target.value); save.reset(); }} autoComplete="off" spellCheck={false} maxLength={500} required />
      </Field>
      {asked && <YourPassword value={password} onChange={(value) => { setPassword(value); save.reset(); }} requiredMessage={t(RAILWAY_PASSWORD)} />}
      <FormError error={save.error} />
      <div className={styles.actions}>
        <Button type="submit" variant="primary" loading={save.isPending}>{t("Connect")}</Button>
        {onLogin && <button type="button" className="link-btn small" onClick={onLogin}>{t("Log in with Railway instead")}</button>}
      </div>
    </form>
  );
}

/** The records to add at the DNS host, each with its live status. */
/** `bare`: inside the steps, under their own title. */
function RecordsCard({ overview, change, bare = false }: { overview: AddressOverview; change: AddressChange; bare?: boolean }) {
  const [added, setAdded] = useState<number | null>(null);
  const provider = providerById(change.provider);
  // Worded for where this Crewtavo runs: Railway isn't named on a business's own server.
  const note = providerNote(provider, overview.platform);
  const known = knownProvider(change.provider);
  const { records } = change;
  // Without Railway access Crewtavo can't see Railway's exact records, only that one should point there.
  const byHand = overview.platform === "railway" && !change.automatic;
  // Crewtavo adding them comes first; doing it in Cloudflare yourself folds away underneath.
  const quick = cloudflareCanAdd(change) && added === null;

  const list = (steps: boolean) => (
    <ol className={styles.records}>
      {records.map((record, i) => <RecordItem key={`${record.type} ${record.name}`} record={record} provider={provider} number={records.length > 1 ? i + 1 : null} unknown={overview.platform === "railway" ? t("the value Railway shows") : t("your server's IP address")} steps={steps} />)}
    </ol>
  );
  const manual = (
    <>
      {(provider.dnsUrl || provider.hostNote) && (
        <div className="stack-sm">
          {provider.dnsUrl && <ExternalButton href={provider.dnsUrl}>{known ? t("Open {label}", { label: known.label }) : t("Open help")}</ExternalButton>}
          {provider.hostNote && <span className="set-note">{t(provider.hostNote)}</span>}
        </div>
      )}
      {note && (
        <div className="callout">
          <Icon name="info" size={16} />
          <span className="grow">{note}</span>
        </div>
      )}
      {list(true)}
    </>
  );

  return (
    <section className={bare ? styles.body : `sec ${styles.records}`} aria-labelledby={bare ? undefined : "records-title"}>
      {!bare && <div className="sec-head">
        <h3 id="records-title" className="sec-title">{byHand ? t("Add Railway's two records to your domain") : records.length === 1 ? t("Add this record to your domain") : records.length ? t("Add these {count} records to your domain", { count: records.length }) : t("Records for your domain")}</h3>
      </div>}
      <div className={bare ? styles.body : `sec-body ${styles.body}`}>
        {records.length > 0 && added === null && (
          <span className="set-note">
            {quick
              ? records.length === 1
                ? t("Your domain's DNS is at Cloudflare. Crewtavo can add the record there for you.")
                : t("Your domain's DNS is at Cloudflare. Crewtavo can add both records there for you.")
              : known
                ? byHand
                  ? t("Your domain's DNS is at {label}. Sign in there and add both.", { label: known.label })
                  : records.length === 1
                    ? t("Your domain's DNS is at {label}. Sign in there and add it.", { label: known.label })
                    : t("Your domain's DNS is at {label}. Sign in there and add them.", { label: known.label })
                : byHand
                  ? t("Sign in where your domain is managed (usually where you bought it) and add both.")
                  : records.length === 1
                    ? t("Sign in where your domain is managed (usually where you bought it) and add it.")
                    : t("Sign in where your domain is managed (usually where you bought it) and add them.")}
          </span>
        )}
        {byHand && <span className="set-note">{t("Railway shows them once it has the address: the CNAME below, which points the address here, and a TXT record that proves the domain is yours. Crewtavo checks the CNAME; Railway shows a green check once both are in.")}</span>}
      {added !== null && (
        <div className="callout callout-good" role="status">
          <Icon name="check" size={16} />
          <div className="grow">
            <div>{t.plural(added, { one: "Added {count} record in Cloudflare", other: "Added {count} records in Cloudflare" }, { count: added })}</div>
            <div>{t("They usually show up as Done below within a few minutes. You can delete the token in Cloudflare now: Crewtavo used it once and didn't keep it.")}</div>
          </div>
        </div>
      )}
      {!records.length ? (
        <span className="set-note">
          {overview.platform !== "railway" ? t("The record to add shows up here in a moment.") : change.automatic ? t("Crewtavo is adding the address on Railway. The records to add show up here in a moment.") : t("The records to add show up here once Railway has the address.")}
        </span>
      ) : added !== null ? (
        list(false)
      ) : quick ? (
        <>
          <CloudflareAdd onAdded={setAdded} />
          <details className={styles.details}>
            <summary>{t("Or add them yourself in Cloudflare")}</summary>
            <div className="stack">{manual}</div>
          </details>
        </>
      ) : (
        manual
      )}
      </div>
    </section>
  );
}

const STATUS = {
  ok: { label: msg("Done"), tone: "good" },
  missing: { label: msg("Not there yet"), tone: "muted" },
  wrong: { label: msg("Needs a fix"), tone: "warning" },
} as const;

/** `unknown` names a value Crewtavo can't know: Railway's, or the server's address when self-hosted. */
/** `steps`: how to add it at the provider, while it isn't in yet. */
function RecordItem({ record, provider, number, unknown, steps = true }: { record: DnsRecordCheck; provider: DnsProvider; number: number | null; unknown: string; steps?: boolean }) {
  const status = STATUS[record.status];
  return (
    <li className={styles.record} data-status={record.status}>
      <div className={styles.recordHead}>
        <strong>{number ? `${number}. ` : ""}{record.purpose === "route" ? t("Points the address at Crewtavo") : t("Shows Railway the domain is yours")}</strong>
        <StatusPill label={t(status.label)} tone={status.tone} />
      </div>
      <dl className={styles.fields}>
        <div><dt>{t("Type")}</dt><dd><code className={styles.inline}>{record.type}</code></dd></div>
        <div><dt>{t("Name")}</dt><dd><Copyable value={record.host} what="Name" /></dd></div>
        <div><dt>{t("Value")}</dt><dd>{record.value ? <Copyable value={record.value} what="Value" /> : <span className={styles.muted}>{unknown[0]!.toUpperCase() + unknown.slice(1)}</span>}</dd></div>
      </dl>
      {record.status === "wrong" ? (
        <div className="callout callout-warning">
          <Icon name="alert" size={16} />
          <div className="grow">
            <div>{record.hint ? translateError(t.locale, record.hint) : t("Something else is there. Change it to the value above.")}</div>
            {record.found.length > 0 && <div style={{ overflowWrap: "anywhere" }}>{t("Right now it says: {found}", { found: record.found.join(", ") })}</div>}
          </div>
        </div>
      ) : record.status === "missing" && record.hint ? (
        <span className="set-note">{translateError(t.locale, record.hint)}</span>
      ) : null}
      {steps && record.status !== "ok" && provider.steps.length > 0 && (
        <ol className={styles.steps}>{provider.steps.map((step) => <li key={step}>{fillStep(step, { type: record.type, host: record.host, value: record.value }, unknown)}</li>)}</ol>
      )}
    </li>
  );
}

/**
 * Many owners have someone who set up their website and looks after the domain: send them the
 * records from the owner's own mail app, or copy them into a text.
 */
/** `below`: the records follow, so the owner can add them there instead. */
function SendSteps({ change, below = true }: { change: AddressChange; below?: boolean }) {
  const todo = change.records.filter((r) => r.status !== "ok");
  if (!todo.length) return null;
  const message = recordsMessage(change, todo);
  const mailto = `mailto:?subject=${encodeURIComponent(`DNS records for ${change.domain}`)}&body=${encodeURIComponent(message)}`;
  return (
    <div className={styles.send}>
      <span className={styles.sendHead}>
        <span className={styles.choiceIcon}><Icon name="users" size={18} /></span>
        <span className={styles.sendText}>
          <strong>{t("Someone else looks after your domain?")}</strong>
          <span>{below
            ? t("Send the steps to whoever set up your website. It takes them a couple of minutes, and Crewtavo notices when they're done. Or add the records yourself, below.")
            : t("Send the steps to whoever set up your website. It takes them a couple of minutes, and Crewtavo notices when they're done.")}</span>
        </span>
      </span>
      <div className={styles.actions}>
        <a className="btn btn-sm" href={mailto}><Icon name="mail" size={14} />{t("Email the steps")}</a>
        <Button size="sm" icon="copy" onClick={() => copyText(message, t("Steps copied"))}>{t("Copy the steps")}</Button>
      </div>
    </div>
  );
}

function recordsMessage(change: AddressChange, records: DnsRecordCheck[]): string {
  const provider = providerById(change.provider);
  const known = knownProvider(change.provider);
  const zone = change.zone ?? change.domain;
  const ask = records.length === 1
    ? known
      ? t("Could you add this DNS record to {zone} (its DNS is at {label})? It points {domain} at our Crewtavo.", { zone, label: known.label, domain: change.domain })
      : t("Could you add this DNS record to {zone}? It points {domain} at our Crewtavo.", { zone, domain: change.domain })
    : known
      ? t("Could you add these {count} DNS records to {zone} (its DNS is at {label})? They point {domain} at our Crewtavo.", { count: records.length, zone, label: known.label, domain: change.domain })
      : t("Could you add these {count} DNS records to {zone}? They point {domain} at our Crewtavo.", { count: records.length, zone, domain: change.domain });
  return [
    t("Hi,"),
    "",
    ask,
    "",
    ...records.flatMap((r, i) => [
      t("{n}. Type: {type}", { n: i + 1, type: r.type }),
      `   ${t("Name: {host}", { host: r.host })}`,
      `   ${r.value ? t("Value: {value}", { value: r.value }) : t("Value: the value Railway shows for it")}`,
      "",
    ]),
    ...(provider.hostNote ? [t(provider.hostNote), ""] : []),
    t("Crewtavo checks them by itself and switches over once they're in. Thanks."),
  ].join("\n");
}

/** Cloudflare can take the records straight from Crewtavo, with a token used once. */
function CloudflareAdd({ onAdded }: { onAdded: (count: number) => void }) {
  const queryClient = useQueryClient();
  const [token, setToken] = useState("");
  const add = useMutation({
    meta: { inline: true },
    mutationFn: () => api.post<{ added: number; overview: AddressOverview }>("/address/cloudflare", { token: token.trim() }),
    onSuccess: (r) => {
      setToken("");
      queryClient.setQueryData(WEB_ADDRESS_KEY, r.overview);
      onAdded(r.added);
    },
  });
  return (
    <form className="stack-sm" onSubmit={(e: FormEvent) => { e.preventDefault(); if (token.trim()) add.mutate(); }}>
      <ol className={styles.steps}>
        <li>
          <div className="stack-sm">
            <span><T text="Make a token in Cloudflare. The link opens Cloudflare's token page with everything filled in: press <b>Continue to summary</b>, then <b>Create Token</b>, and copy it." b={strong} /></span>
            <ExternalButton href={cloudflareTokenUrl()}>{t("Make a Cloudflare token")}</ExternalButton>
          </div>
        </li>
        <li>{t("Paste it here. Crewtavo uses it once to add the records, set to DNS only, and doesn't keep it.")}</li>
      </ol>
      <Field label={t("Cloudflare token")}>
        <input className="input" type="password" value={token} onChange={(e) => { setToken(e.target.value); add.reset(); }} autoComplete="off" spellCheck={false} maxLength={500} required />
      </Field>
      <FormError error={add.error} />
      <div className={styles.actions}>
        <Button type="submit" variant="primary" icon="check" loading={add.isPending}>{t("Add them for me")}</Button>
      </div>
    </form>
  );
}

/** Self-hosted: HTTPS in front, then APP_URL. */
function ServerSteps({ domain }: { domain: string }) {
  const caddyfile = `${domain} {\n  reverse_proxy localhost:8080\n}`;
  return (
    <Section level={3} title={t("Then, on your server")}>
      <ol className={styles.steps}>
        <li>
          <div className="stack-sm">
            <span>{t("Put HTTPS in front of Crewtavo. With Caddy, this Caddyfile does it, and Caddy gets the certificate by itself:")}</span>
            <pre className={styles.code}>{caddyfile}</pre>
            <Button size="sm" icon="copy" style={{ justifySelf: "start" }} onClick={() => copyText(caddyfile, t("Caddyfile copied"))}>{t("Copy Caddyfile")}</Button>
          </div>
        </li>
        <li>{t("Once the new address opens Crewtavo, tell Crewtavo about it:")}</li>
        <ServerAppUrl domain={domain} />
      </ol>
    </Section>
  );
}

export function Switching({ change }: { change: AddressChange }) {
  const url = addressUrl(change.domain);
  return (
    <section className={styles.state} aria-live="polite">
      <span className={styles.stateIcon}><Spinner size={18} /></span>
      <div className={styles.body}>
        <h3 className={styles.title}>{t("Switching to {url}", { url })}</h3>
        <p className="set-note">{t("Crewtavo is restarting with the new address. This takes a couple of minutes.")}</p>
        {change.error && <Problem>{change.error}</Problem>}
        <p className="set-note"><T text="This page keeps checking. If it stops updating, open <link>{domain}</link> and sign in there." link={(inner) => <a href={url}>{inner}</a>} domain={change.domain} /></p>
      </div>
    </section>
  );
}

export function Done({ overview, change, onChange }: { overview: AddressOverview; change: AddressChange; onChange: () => void }) {
  const url = addressUrl(change.domain);
  return (
    <>
      <section className={styles.state}>
        <span className={styles.stateIcon} data-tone="good"><Icon name="check" size={16} bold /></span>
        <div className={styles.body}>
          <h3 className={styles.title}><T text="Crewtavo is now at <link>{url}</link>" link={(inner) => <a href={url}>{inner}</a>} url={url} /></h3>
          <div className={styles.actions}>
            {window.location.origin !== url && <a className="btn btn-primary" href={url}>{t("Open the new address")}</a>}
            <Button variant="ghost" icon="globe" onClick={onChange}>{t("Use a different address")}</Button>
          </div>
        </div>
      </section>
      <Section level={3} title={t("Worth knowing")}>
        <ul className={styles.list}>
          <li>{t("Everyone signs in once on the new address.")}</li>
          <li>{t("On phones: open the new address, add it to the Home Screen again, and turn notifications back on there.")}</li>
          <li>{t("Links you already sent keep working. Pages on the old address forward to the new one.")}</li>
          <li><T text="If you reconnect QuickBooks, Zoho or Google Calendar, the <apps>Apps</apps> page shows the new redirect address to use." apps={(inner) => <Link to="/apps">{inner}</Link>} /></li>
        </ul>
      </Section>
      <RailwayAccess overview={overview} />
      {overview.railway?.domains.length ? <RailwayDomains overview={overview} /> : null}
    </>
  );
}

export function Failed({ overview, change }: { overview: AddressOverview; change: AddressChange }) {
  const finish = useAddressAction(() => api.post<AddressOverview>("/address/finish"), { inline: true });
  return (
    <>
      <Section level={3} title={t("{domain} isn't working yet", { domain: change.domain })}>
        <div className={styles.body}>
          <p className="set-note">{overview.current ? t("Crewtavo is still at {address}, so nothing has changed for your team.", { address: bare(overview.current) }) : t("Nothing has changed for your team.")}</p>
          <Problem title={t("Switching didn't finish")}>{change.error ? translateError(t.locale, change.error) : t("Something went wrong. Try again.")}</Problem>
          <FormError error={finish.error} />
          <div className={styles.actions}>
            <Button variant="primary" icon="refresh" loading={finish.isPending} onClick={() => finish.mutate()}>{t("Try again")}</Button>
            <StopButton overview={overview} domain={change.domain} />
          </div>
        </div>
      </Section>
      <RailwayAccess overview={overview} />
    </>
  );
}

function StopButton({ overview, domain }: { overview: AddressOverview; domain: string }) {
  const stop = useAddressAction(() => api.delete<AddressOverview>("/address"), { success: t("Stopped setting up the address") });
  const ask = async () => {
    const body = overview.current
      ? t("Crewtavo stays at {address} and nothing changes for your team. You can start again any time.", { address: bare(overview.current) })
      : t("Crewtavo keeps its address and nothing changes for your team. You can start again any time.");
    if (await confirm({ title: t("Stop setting up {domain}?", { domain }), body, confirmLabel: t("Stop setting it up"), danger: true })) stop.mutate();
  };
  return <Button variant="ghost" loading={stop.isPending} onClick={ask}>{t("Stop setting this up")}</Button>;
}

/** Crewtavo holds Railway access: say so, and let the owner take it back. */
export function RailwayAccess({ overview }: { overview: AddressOverview }) {
  const forget = useAddressAction(() => api.delete<AddressOverview>("/railway"), { success: t("Railway access removed") });
  if (!overview.railway?.connected) return null;
  const busy = overview.change?.status === "waiting" || overview.change?.status === "switching";
  const ask = async () => {
    const body = busy
      ? t("Crewtavo won't be able to finish the new address by itself; you'd do the last steps on Railway by hand. Crewtavo also stops warning you before Railway's trial runs out or the bill goes over your plan, and the owner is asked to connect again when they next open Crewtavo.")
      : t("Crewtavo also stops warning you before Railway's trial runs out or the bill goes over your plan, and the owner is asked to connect again when they next open Crewtavo.");
    if (await confirm({ title: t("Remove Crewtavo's Railway access?"), body, confirmLabel: t("Remove access"), danger: true })) forget.mutate();
  };
  return (
    <span className={styles.lockNote}>
      <Icon name="lock" size={13} />
      <span>{overview.railway.projectName ? t("Crewtavo has access to your Railway project {project}.", { project: overview.railway.projectName }) : t("Crewtavo has access to your Railway project.")}</span>
      <button type="button" className="link-btn small" disabled={forget.isPending} onClick={ask}>{t("Remove access")}</button>
    </span>
  );
}

function Problem({ title = t("Something needs attention"), children }: { title?: string; children: ReactNode }) {
  return (
    <div className="callout callout-danger" role="alert">
      <Icon name="alert" size={16} />
      <div className="grow">
        <div>{title}</div>
        <div>{children}</div>
      </div>
    </div>
  );
}

function Copyable({ value, what }: { value: string; what: string }) {
  return (
    <span className={styles.copy}>
      <code className="code-pill grow">{value}</code>
      <Button size="sm" icon="copy" aria-label={t("Copy {what}", { what })} onClick={() => copyText(value, t("{what} copied", { what }))}>{t("Copy")}</Button>
    </span>
  );
}

export const ExternalButton = ({ href, children, primary = false }: { href: string; children: ReactNode; primary?: boolean }) => (
  <a className={`btn btn-sm${primary ? " btn-primary" : ""}`} style={{ justifySelf: "start" }} href={href} target="_blank" rel="noreferrer">
    <Icon name="external" size={14} />
    {children}
  </a>
);
