/**
 * First run of a Crewtavo instance (one business per Railway project or docker compose stack).
 * GET /api/setup (apps/api/src/routes/setup.ts) says where it stands:
 *   - still starting, or something kept it from starting → "Finish setting up Crewtavo" with steps;
 *   - ready but nobody has an account yet → the owner chooses a language (while people may choose one),
 *     creates their account, then saves the key file (OwnerSetupPage).
 * Starting and the owner's steps are drawn as the Onboard-* boards on the design canvas (SetupFrame).
 */
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { ShellSkeleton } from "@/components/ui/Skeleton";
import { BrandLockup } from "@/components/shell/BrandMark";
import { initials } from "@/components/ui/Avatar";
import { authMessage, PasswordInput } from "@/features/auth/LoginPage";
import { downloadKeyFile, printKeys, shareKeyFile, sharesFiles } from "@/features/auth/SpareKeys";
import styles from "@/features/auth/auth.module.css";
import { api, ApiError, supabase } from "@/lib/api";
import { ownerSigningIn, startedSetup } from "@/lib/session";
import { formatDate } from "@/lib/format";
import { KEY_FILE_NAME } from "@/lib/keyFile";
import o from "./Onboard.module.css";
import { RailwayMark } from "./RailwayMark";
import { LanguageStep } from "./LanguageStep";
import { SetupFrame, SetupTitle } from "./SetupFrame";
import { groupMinutes, loadSetup, setupGroups, useSetupSteps, type SetupStatus } from "./SetupProgress";
import { languageChoice, msg, pickAtSignIn, pickedAtSignIn, t, T } from "@/lib/i18n";
import { errorMessage } from "@/lib/errors";

export function useSetupStatus(enabled = true) {
  return useQuery({
    queryKey: ["setup"],
    queryFn: loadSetup,
    enabled,
    retry: 1,
    staleTime: 5_000,
    // While it's starting or unfinished, keep checking so the page moves on by itself.
    refetchInterval: (query) => (!query.state.data || query.state.data.ready ? false : query.state.data.database === "starting" ? 3_000 : 15_000),
    meta: { silent: true },
  });
}

/** Reload once setup finishes, so config and the session start from scratch. */
function useReloadWhenReady(ready: boolean | undefined) {
  const [waiting, setWaiting] = useState(false);
  useEffect(() => {
    if (ready === false) setWaiting(true);
    else if (ready && waiting) window.location.reload();
  }, [ready, waiting]);
  return Boolean(ready && waiting);
}

/**
 * Wrap an error screen: if the cause is unfinished setup, show the setup steps instead. Otherwise
 * (or if the check itself fails) the error shows as before.
 */
export function SetupGate({ children }: { children: ReactNode }) {
  const status = useSetupStatus();
  const reloading = useReloadWhenReady(status.data?.ready);
  if (status.isPending || reloading) return <ShellSkeleton />;
  if (status.data && !status.data.ready) return <SetupPage status={status.data} onCheck={() => status.refetch()} checking={status.isFetching} />;
  return <>{children}</>;
}

/** Before anyone signs in to a one-business instance: setup steps, or the owner's first account. */
export function FirstRun({ children }: { children: ReactNode }) {
  const status = useSetupStatus();
  const reloading = useReloadWhenReady(status.data?.ready);
  // Once owner setup starts it stays until the owner is signed in: the account exists as soon as
  // it's made, so the next check says no owner is needed, and the key file screen mustn't vanish.
  const [ownerSetup, setOwnerSetup] = useState(false);
  useEffect(() => {
    if (status.data?.needsOwner) setOwnerSetup(true);
  }, [status.data?.needsOwner]);
  // The screens after the owner's download meanwhile, so the next step shows as soon as it's due.
  const platform = status.data?.platform;
  useEffect(() => {
    if (ownerSetup) startedSetup(platform);
  }, [ownerSetup, platform]);
  if (ownerSetup || status.data?.needsOwner) {
    return <OwnerSetupPage platform={status.data?.platform} onTaken={() => { setOwnerSetup(false); void status.refetch(); }} />;
  }
  if (status.isPending || reloading) return <ShellSkeleton />;
  if (status.data && !status.data.ready) return <SetupPage status={status.data} onCheck={() => status.refetch()} checking={status.isFetching} />;
  return <>{children}</>;
}

const Code = ({ children }: { children: ReactNode }) => <code className={styles.code}>{children}</code>;
/** For <T>: <b>…</b> bold and <c>…</c> as code, around words that stay as they are (a button in Railway, a command). */
const bold = (inner: ReactNode) => <strong>{inner}</strong>;
const code = (inner: ReactNode) => <Code>{inner}</Code>;

/**
 * What went wrong, for the owner rather than whoever installed it: a title in plain words, one
 * sentence on what it means, and whether their data is safe where that's sure. The steps that fix it
 * (steps()) fold away under it, for whoever looks after the server.
 */
function plain(s: SetupStatus): { title: string; text: string; safe?: boolean } {
  const redeploy = s.platform === "railway" ? t("Redeploying it in Railway often fixes this.") : t("Restarting it often fixes this.");
  if (s.database === "migration_failed") {
    switch (s.migration?.problem) {
      case "services_not_ready": return { title: t("Part of Crewtavo didn't start in time"), text: `${t("One of the services Crewtavo needs was still starting.")} ${redeploy}` };
      case "wrong_password": return { title: t("Crewtavo can't open its database"), text: t("Its database password was changed after the first start. Putting the original back fixes it."), safe: true };
      case "unreachable": return { title: t("Crewtavo can't reach its database"), text: `${t("The database isn't answering.")} ${redeploy}` };
      case "bad_url": return { title: t("Crewtavo has the wrong database address"), text: t("A setting that tells Crewtavo where its database is was changed. Putting the original back fixes it.") };
      case "busy": return { title: t("Crewtavo is waiting for its database"), text: t("The database was busy, so Crewtavo is trying again by itself. You don't need to do anything.") };
      case "newer_database": return { title: t("This Crewtavo is older than its data"), text: t("The data was last updated by a newer Crewtavo. Moving to the newest version fixes it."), safe: true };
      default: return { title: t("Crewtavo couldn't update its database"), text: t("This is a problem in Crewtavo itself, not in anything you did. Send the details to whoever supports your Crewtavo."), safe: true };
    }
  }
  if (s.database === "not_connected") return { title: t("Crewtavo has no database"), text: t("It's running on its own, without the database and services it comes with.") };
  if (s.database === "empty") return { title: t("Crewtavo's database isn't set up yet"), text: redeploy };
  if (s.database === "wrong_keys") return { title: t("Crewtavo's parts don't match"), text: t("Its services were given different keys, so they can't talk to each other.") };
  return { title: t("Crewtavo can't reach its sign-in and data"), text: `${t("The services behind sign-in and your data aren't answering.")} ${redeploy}` };
}

/** What support needs, as text to paste: what went wrong, where, and when. No secrets: /api/setup has none. */
function supportDetails(s: SetupStatus): string {
  return [
    t("Crewtavo setup problem"),
    t("Address: {address}", { address: window.location.origin }),
    t("Runs on: {platform}", { platform: t(PLATFORM[s.platform] ?? PLATFORM.server) }),
    t("Database: {state}", { state: s.database }),
    ...(s.migration?.problem ? [t("Problem: {problem}", { problem: s.migration.problem })] : []),
    ...(s.migration?.detail ? [t("Update: {detail}", { detail: s.migration.detail })] : []),
    t("Seen: {time}", { time: new Date().toISOString() }),
  ].join("\n");
}

const PLATFORM = { railway: "Railway", compose: msg("Docker Compose"), server: msg("Your server") } as const;

function steps(s: SetupStatus): { title: string; summary: string; steps: ReactNode[] } {
  const railway = s.platform === "railway";
  // Docker Compose (npm run instance reads its secrets from .env.instance), or a server set up another way.
  const compose = s.platform === "compose";
  const restart = railway
    ? <T text="In your Railway project, open the <b>crewtavo</b> service and choose <b>Redeploy</b>." b={bold} />
    : compose
      ? <T text="Restart Crewtavo: in the Crewtavo folder, run <c>docker compose --env-file .env.instance restart crewtavo</c>." c={code} />
      : <>{t("Restart Crewtavo the way you started it.")}</>;
  const services = railway
    ? <T text="Open your Railway project and check that every service (Postgres, auth, rest, storage) says <b>Active</b>. If one has crashed, open it and choose <b>Redeploy</b>." b={bold} />
    : compose
      ? <T text="In the Crewtavo folder, run <c>docker compose --env-file .env.instance ps</c> and check every service is running. <c>npm run instance</c> starts any that stopped." c={code} />
      : <>{t("Check that the database and its helper services (auth, rest and storage) are running.")}</>;
  const fail = (summary: string, list: ReactNode[]) => ({ title: t("Finish setting up Crewtavo"), summary, steps: list });

  if (s.database === "starting")
    return { title: t("Crewtavo is starting up"), summary: t("It's setting up its database. The first start takes a minute or two; this page moves on by itself."), steps: [] };

  if (s.database === "migration_failed")
    switch (s.migration?.problem) {
      case "services_not_ready":
        return fail(t("The database or one of its helper services didn't start in time."), [services, restart]);
      case "wrong_password":
        return fail(t("Crewtavo couldn't sign in to its database. This happens when the database password was changed after the first start."), railway
          ? [<T text="In Railway, open the <b>Postgres</b> service's <b>Variables</b> and put back the original <c>POSTGRES_PASSWORD</c>. The other services read it from there." b={bold} c={code} />, restart]
          : compose
            // A restart keeps the password the services were started with: only starting them again reads .env.instance.
            ? [<T text="Put the original <c>POSTGRES_PASSWORD</c> back in the <c>.env.instance</c> file next to <c>docker-compose.yml</c>, then run <c>npm run instance</c> in the Crewtavo folder. It starts every service again with it." c={code} />]
            : [<T text="Give Crewtavo and its services the original <c>POSTGRES_PASSWORD</c> again." c={code} />, restart]);
      case "unreachable":
        return fail(t("Crewtavo can't reach its database."), [services, restart]);
      case "bad_url":
        return fail(t("The database address Crewtavo was given isn't valid."), [
          railway ? <T text="On the <b>crewtavo</b> service, check <c>SUPABASE_DB_URL</c> under <b>Variables</b>. The template sets it; if it was edited, put the template's value back." b={bold} c={code} /> : <T text="Check <c>SUPABASE_DB_URL</c> in <c>docker-compose.yml</c>." c={code} />,
          restart,
        ]);
      case "busy":
        return fail(t("The database was too busy to update: something else was using the tables the update changes. Crewtavo keeps trying by itself."), []);
      case "newer_database":
        return fail(t("This is an older version of Crewtavo than the one that last updated its database."), [
          railway
            ? <T text="In your Railway project, open the <b>crewtavo</b> service's <b>Settings</b>, and under <b>Source</b> set the image to <c>ghcr.io/jviars/crewtavo:latest</c>, the newest version. Railway then redeploys it." b={bold} c={code} />
            : <T text="Get the newest Crewtavo (<c>git pull</c> in the Crewtavo folder) and run <c>npm run instance</c> again." c={code} />,
        ]);
      default:
        return fail(t("Setting up the database failed. This is a problem in Crewtavo itself, not in anything you did."), [
          <T text="Send this to whoever supports your Crewtavo, with Crewtavo's log, which has the database's full error: {error}" error={<Code>{s.migration?.detail ?? t("unknown error")}</Code>} />,
          <>{t("Once it's fixed, redeploy. Your data is safe: each step either finishes completely or not at all.")}</>,
        ]);
    }

  if (s.database === "not_connected")
    return fail(t("Crewtavo is running on its own, without its database and the services that come with it."), [
      <T text="Deploy Crewtavo with its Railway template, which includes everything, or run <c>docker compose up</c> in the Crewtavo folder." c={code} />,
    ]);
  if (s.database === "empty") return fail(t("The database hasn't been set up yet."), [restart]);
  if (s.database === "wrong_keys") return fail(t("Crewtavo's keys don't match its services. This happens when JWT_SECRET differs between services."), [<T text="Make sure every service uses the same <c>JWT_SECRET</c>, then redeploy them." c={code} />]);
  return fail(t("Crewtavo can't reach its sign-in and data services."), [services, restart]);
}

/**
 * Something kept Crewtavo from starting (Onboard-0b-Problem on the design canvas): the starting
 * screen's card, saying what happened in plain words, with one way to fix it (Railway's dashboard,
 * or the guide) and the steps for whoever looks after the server folded under it. It checks again
 * by itself and goes away once everything runs.
 */
export function SetupPage({ status, onCheck, checking }: { status: SetupStatus; onCheck: () => void; checking: boolean }) {
  const [copied, setCopied] = useState(false);
  if (status.database === "starting") return <StartingUp platform={status.platform} />;
  const { steps: list } = steps(status);
  const what = plain(status);
  const railway = status.platform === "railway";
  const waiting = status.database === "migration_failed" && status.migration?.problem === "busy";
  return (
    <div className={o.solo}>
      <span className={o.soloBrand}><BrandLockup size={22} /></span>
      <main className={o.card}>
        <span className={o.failMark} data-wait={waiting || undefined} aria-hidden="true"><Icon name={waiting ? "clock" : "alert"} size={22} /></span>
        <h1 className={o.title}>{what.title}</h1>
        <p className={o.lead}>{what.text}</p>
        {what.safe && <p className={o.safe}><Icon name="shieldCheck" size={15} />{t("Your data is safe.")}</p>}
        <div className={o.failActs}>
          {!waiting && railway && (
            <a className="btn btn-primary" href="https://railway.com/dashboard" target="_blank" rel="noopener noreferrer"><RailwayMark className={o.rw} />{t("Open Railway")}</a>
          )}
          {!waiting && !railway && (
            <a className="btn btn-primary" href={STARTING_HELP.other} target="_blank" rel="noopener noreferrer">{t("What to check")}<Icon name="external" size={14} /></a>
          )}
          <Button icon="refresh" loading={checking} onClick={onCheck}>{t("Check again")}</Button>
        </div>
        {list.length > 0 && (
          <details className={o.fix}>
            <summary>{t("Show the steps to fix it")}</summary>
            <p>{railway ? t("For whoever looks after your Crewtavo on Railway. It takes a few minutes.") : t("For whoever looks after your Crewtavo. It takes a few minutes.")}</p>
            <ol className={styles.steps}>{list.map((step, i) => <li key={i}><span>{step}</span></li>)}</ol>
          </details>
        )}
        <div className={o.cardFoot}>
          <span className={o.checking}><i className={o.pulse} />{t("Checking every 15 seconds")}</span>
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard?.writeText(supportDetails(status)).then(() => setCopied(true), () => undefined);
            }}
          >
            <Icon name={copied ? "check" : "copy"} size={13} />{copied ? t("Copied") : t("Copy details for support")}
          </button>
        </div>
      </main>
    </div>
  );
}

/** Crewtavo's own guide, for when starting takes longer than it should. */
const STARTING_HELP = {
  railway: "https://crewtavo.com/docs/getting-started/set-up-on-railway/#if-something-goes-wrong",
  other: "https://crewtavo.com/docs/hosting/keep-crewtavo-running/#if-crewtavo-wont-open",
};

/** The Crewtavo mark, its middle bar sliding while the server starts. */
function WorkingMark() {
  return (
    <svg className={o.mk} viewBox="0 0 211 251" aria-hidden="true" focusable="false">
      <path fill="var(--brand-ink, #182430)" d="M115 0 156.2 23.8 41.5 90 41.5 157.1 115 199.5 115 247.4 0 181 0 66.4Z" />
      <path className={o.mkA} fill="#F4B143" d="M156.2 56 211 87.64 211 125.64 156.2 94 70 143.77 70 105.77Z" />
      <path className={o.mkB} fill="var(--brand-ink, #182430)" d="M156.2 124 211 155.64 211 193.14 156.2 161.5Z" />
      <path className={o.mkC} fill="var(--brand-ink, #182430)" d="M156.2 181.5 211 213.14 211 250.64 156.2 219Z" />
    </svg>
  );
}

/**
 * The first start (Onboard-0-Starting): what the server is doing while its database comes up and
 * its tables are made. GET /api/setup only says "starting" until it's ready, so the database is
 * running and its tables are under way; the page moves on by itself.
 */
function StartingUp({ platform }: { platform: SetupStatus["platform"] }) {
  const railway = platform === "railway";
  const tasks = [
    { label: t("Starting the database"), state: "done" },
    { label: t("Setting up its tables"), state: "now" },
    { label: t("Opening Crewtavo"), state: "wait" },
  ] as const;
  return (
    <div className={o.solo}>
      <span className={o.soloBrand}><BrandLockup size={22} /></span>
      <main className={o.card}>
        <WorkingMark />
        <h1 className={o.title}>{t("Crewtavo is starting up")}</h1>
        <p className={o.lead}>{t("The first start takes a minute or two. This page moves on by itself, so you can leave it open.")}</p>
        <ol className={o.tasks} role="status">
          {tasks.map((task) => (
            <li key={task.label} className={o.task} data-state={task.state}>
              <span className={o.st} aria-hidden="true">
                {task.state === "done" ? <span className={o.ok}><Icon name="check" size={14} bold /></span> : <span className={task.state === "now" ? o.spin : o.wait} />}
              </span>
              <span>{task.label}<span className="sr-only">{task.state === "done" ? t(", done") : task.state === "now" ? t(", under way") : t(", next")}</span></span>
              {task.state === "done" && <small>{t("Done")}</small>}
              {task.state === "now" && <span className={o.indet} aria-hidden="true"><i /></span>}
            </li>
          ))}
        </ol>
        <div className={o.cardFoot}>
          {railway ? <><span aria-hidden="true"><RailwayMark className={o.rw} /></span>{t("Running on Railway")}</> : <span>{platform === "compose" ? t("Running on Docker Compose") : t("Running on your server")}</span>}
          <a href={railway ? STARTING_HELP.railway : STARTING_HELP.other} target="_blank" rel="noopener noreferrer">{t("Taking longer? What to check")}<Icon name="external" size={12} /></a>
        </div>
      </main>
    </div>
  );
}

/** How long a password is, honestly: length is what makes it hard to guess. */
function passwordLength(password: string): { bars: number; label: string; ok: boolean } {
  const n = [...password].length;
  if (n < 8) return { bars: n ? 1 : 0, label: n ? t.plural(8 - n, { one: "{count} more character", other: "{count} more characters" }) : t("At least 8 characters"), ok: false };
  if (n < 12) return { bars: 2, label: t("Long enough"), ok: true };
  if (n < 16) return { bars: 3, label: t("Strong enough"), ok: true };
  return { bars: 4, label: t("Strong"), ok: true };
}

/** The owner's first screen, beside the form: who they'll be, and the road ahead with its times. */
function Road({ name }: { name: string }) {
  const groups = setupGroups(useSetupSteps());
  return (
    <div className={o.road}>
      <div className={o.me}>
        <span className={o.av} data-empty={name ? undefined : ""}>{name ? initials(name) : <Icon name="user" size={22} />}</span>
        <div style={{ minWidth: 0 }}>
          <b data-empty={name ? undefined : ""}>{name || t("You")}</b>
          <small>{t("Can do everything, and invites the team")}</small>
        </div>
        <span className={o.own}>{t("Owner")}</span>
      </div>
      <ol className={o.path}>
        {groups.map((g, i) => (
          <li key={g.label} className={o.pi} data-on={i === 0 || undefined}>
            <span className={o.dot}>{i + 1}</span>
            <b>{t(g.label)}</b>
            <span className={o.t}><Icon name="clock" size={12} />{t("{n} min", { n: groupMinutes(g.steps) })}</span>
            <p>{t(g.text)}</p>
          </li>
        ))}
        <li className={o.pi} data-end="">
          <span className={o.dot}><Icon name="home" size={12} /></span>
          <b>{t("Then Home")}</b>
          <span />
          <p>{t("A short list to finish when you like: your prices, payments, logo and team.")}</p>
        </li>
      </ol>
    </div>
  );
}

/** Beside the key file step: the file as it'll look, its keys hidden, and what it's for. */
function KeyPaper({ keys, name, email }: { keys: string[]; name: string; email: string }) {
  return (
    <div className={o.stack} style={{ gap: 30 }}>
      <div className={o.paper}>
        <header><Icon name="fileText" size={14} />{KEY_FILE_NAME}</header>
        <h3>{t("Crewtavo spare keys")}</h3>
        <p>{[name, email, t("made {date}", { date: formatDate(new Date()) })].filter(Boolean).join(" · ")}</p>
        <ol>
          {keys.map((key, i) => (
            <li key={key} className={o.key} style={{ ["--d" as string]: `${0.4 + i * 0.08}s` }}>
              <span>{i + 1}</span><span>{key.replace(/[A-Za-z0-9]/g, "•")}</span><em>{t("unused")}</em>
            </li>
          ))}
        </ol>
      </div>
      <ul className={o.flowRow}>
        <li style={{ ["--d" as string]: "1s" }}><Icon name="lock" size={14} />{t("Lost your password")}</li>
        <Icon name="arrowRight" size={14} />
        <li style={{ ["--d" as string]: "1.2s" }}><Icon name="upload" size={14} />{t("Upload this file")}</li>
        <Icon name="arrowRight" size={14} />
        <li data-ok="" style={{ ["--d" as string]: "1.4s" }}><Icon name="check" size={14} />{t("You're back in")}</li>
      </ul>
    </div>
  );
}

/** The key file, made once with the owner's account: download it (or print the keys), say it's kept, go on. */
function KeyFileStep({ keys, name, email, busy, error, onDone }: { keys: string[]; name: string; email: string; busy: boolean; error: string | null; onDone: () => void }) {
  const [kept, setKept] = useState<"file" | "paper" | null>(null);
  const [saved, setSaved] = useState(false);
  const [paper, setPaper] = useState(false);
  // A phone puts it in the share sheet (Files, Drive, Notes, a password manager); a computer downloads it.
  const [share] = useState(sharesFiles);
  const save = async () => {
    if (share) {
      if (await shareKeyFile(keys, email)) setKept("file");
      return;
    }
    downloadKeyFile(keys, email);
    setKept("file");
  };
  return (
    <SetupFrame at="keys" live={t("your key file")} stage={<KeyPaper keys={keys} name={name} email={email} />} caption={t("Keep it somewhere other than this computer.")}>
      <SetupTitle>{t("Save your spare key")}</SetupTitle>
      <p className={o.lead}>{t("If you ever forget your password, this file gets you back in. You'll only see it now.")}</p>
      {error && <div className="callout callout-warning" role="alert" style={{ marginBottom: 16 }}><Icon name="alert" size={16} /><span className="grow" style={{ fontWeight: 600 }}>{error}</span></div>}
      <div className={o.file}>
        <span className={o.fileIc} aria-hidden="true"><Icon name="fileText" size={20} /></span>
        <div>
          <b>{KEY_FILE_NAME}</b>
          <small>{t("Your spare key, a small text file")}</small>
        </div>
        <Button variant={kept ? "secondary" : "primary"} className={o.dl} data-done={kept === "file" || undefined} icon={kept === "file" ? "check" : share ? "share" : "download"} onClick={() => void save()}>
          {kept === "file" ? t("Saved") : share ? t("Save to…") : t("Download")}
        </Button>
      </div>
      <label className={o.check} data-off={!kept || undefined}>
        <input type="checkbox" checked={saved} disabled={!kept} onChange={(e) => setSaved(e.target.checked)} />
        <span>{kept ? t("I saved it somewhere I'll find it") : share ? t("Save the file (or print the keys) first") : t("Download the file (or print the keys) first")}</span>
      </label>
      <ul className={o.where} aria-label={t("Good places for it")}>
        <li><Icon name="lock" size={12} />{t("A password manager")}</li>
        <li><Icon name="folder" size={12} />{t("Files or Google Drive")}</li>
        <li><Icon name="printer" size={12} />{t("Printed, in the office")}</li>
      </ul>
      {paper && (
        <>
          {/* Each key on one line (a key split across lines is easy to copy wrong); two columns when they fit. */}
          <ol className={o.keys} aria-label={t("Spare keys")}>{keys.map((key) => <li key={key}>{key}</li>)}</ol>
          <Button size="sm" icon="printer" className={o.print} onClick={() => { printKeys(keys, email); setKept((k) => k ?? "paper"); }}>{t("Print the keys")}</Button>
        </>
      )}
      <div className={o.acts}>
        <Button variant={saved ? "primary" : "secondary"} disabled={!saved} loading={busy} onClick={onDone}>{t("Continue")}<Icon name="arrowRight" size={18} /></Button>
      </div>
      <p className={o.help}>
        <Icon name="lock" size={15} />
        <span>
          {t("Anyone with this file can get into your account, so keep it private.")}
          {!paper && <> <T text="Rather have it on paper? <show>Show the keys</show>" show={(s) => <button type="button" className={o.linkish} onClick={() => setPaper(true)}>{s}</button>} /></>}
        </span>
      </p>
      <details className={o.how}>
        <summary>{t("How does it work?")}</summary>
        <p>
          {t.plural(keys.length, { one: "On the sign-in page, choose Forgot password, then \"I'm the owner: use my key file\", and upload it. It holds {count} code, and it works once. Once Crewtavo can send email, Forgot password emails you a link instead.", other: "On the sign-in page, choose Forgot password, then \"I'm the owner: use my key file\", and upload it. It holds {count} codes, and each works once. Once Crewtavo can send email, Forgot password emails you a link instead." })}
        </p>
      </details>
    </SetupFrame>
  );
}

/** A new instance's first visitor: create the owner account, save the key file, then set up the business (OnboardingPage). */
export function OwnerSetupPage({ platform, onTaken }: { platform?: SetupStatus["platform"]; onTaken: () => void }) {
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Shown once, right after the account is made, before signing in.
  const [spareKeys, setSpareKeys] = useState<string[] | null>(null);
  // Their language first, kept as a pick at sign-in (they have no account yet): it's saved with them
  // as they sign in. Answered already when the page reloaded into it.
  const [asked, setAsked] = useState(() => !languageChoice() || pickedAtSignIn() !== null);
  const meter = passwordLength(password);

  async function signIn() {
    setBusy(true);
    ownerSigningIn();
    const { error: signInError } = await supabase().auth.signInWithPassword({ email: email.trim(), password });
    // Signed in: SessionProvider keeps this screen, busy, until the account is in, then moves on to
    // setting up the business.
    if (signInError) {
      ownerSigningIn(false);
      setError(authMessage(signInError));
      setBusy(false);
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (fullName.trim().length < 2) return setError(t("Enter your name."));
    if (password.length < 8) return setError(t("Use at least 8 characters for your password."));
    setBusy(true);
    try {
      const result = await api.post<{ spare_keys: string[] | null }>("/setup/owner", { full_name: fullName.trim(), email: email.trim(), password });
      if (result.spare_keys?.length) {
        setSpareKeys(result.spare_keys);
        setBusy(false);
      } else await signIn();
    } catch (err) {
      const message = err instanceof ApiError ? err.message : authMessage(err as { message: string });
      setError(err instanceof ApiError ? errorMessage(err) : message);
      if (/already set up|someone else/i.test(message)) onTaken();
      setBusy(false);
    }
  }

  if (spareKeys) return <KeyFileStep keys={spareKeys} name={fullName.trim()} email={email.trim()} busy={busy} error={error} onDone={signIn} />;
  if (!asked) {
    return <LanguageStep onChoose={(locale) => { void pickAtSignIn(locale); setAsked(true); }} />;
  }

  return (
    <SetupFrame at="owner" back={languageChoice() ? () => setAsked(false) : undefined} live={t("your setup")} stage={<Road name={fullName.trim()} />}>
      <form onSubmit={submit}>
        <SetupTitle>{t("Create your owner account")}</SetupTitle>
        <p className={o.lead}>{t("You can do everything here, and invite your team once you're in.")}</p>
        <div className={o.form}>
          <Field label={t("Your name")}><input className="input" value={fullName} onChange={(e) => setFullName(e.target.value)} autoComplete="name" required minLength={2} maxLength={120} autoFocus /></Field>
          <Field label={t("Email")}><input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" inputMode="email" required /></Field>
          <Field label={t("Password")}>
            <PasswordInput value={password} onChange={setPassword} autoComplete="new-password" minLength={8} />
            <span className={o.meter} data-ok={meter.ok || undefined} aria-live="polite">
              {[1, 2, 3, 4].map((n) => <i key={n} data-on={n <= meter.bars || undefined} aria-hidden="true" />)}
              <span>{meter.label}</span>
            </span>
          </Field>
          {error && <div className="callout callout-warning" role="alert"><Icon name="alert" size={16} /><span className="grow" style={{ fontWeight: 600 }}>{error}</span></div>}
        </div>
        <div className={o.acts}>
          <Button type="submit" variant="primary" loading={busy}>{t("Create account")}<Icon name="arrowRight" size={18} /></Button>
        </div>
        <p className={o.help}>
          <Icon name="info" size={15} />
          {platform === "railway"
            ? t("This is your Crewtavo sign-in, separate from your Railway account. You and your team sign in to Crewtavo here.")
            : t("You'll sign in with this email and password.")}
        </p>
      </form>
    </SetupFrame>
  );
}
