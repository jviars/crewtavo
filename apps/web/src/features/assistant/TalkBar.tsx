/**
 * What the message box shows while someone talks to Tavo (talk.ts): voice typing takes the place of
 * the row of controls until its words are in the box, and a site walk sits above the words, which
 * can still be typed, with photos added, while it records.
 */
import { clockText } from "@crewtavo/core/chatField";
import { useEffect, useRef } from "react";
import { Link, useLocation } from "react-router-dom";
import { Button } from "@/components/ui/Button";
import { confirm } from "@/components/ui/Confirm";
import { Icon } from "@/components/ui/Icon";
import { formatDateTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import { useSession } from "@/lib/session";
import { LEVELS_SHOWN, showsWalk, siteWalk, useTalk, useWalkShown, type LeftWalk, type Talk } from "./talk";
import s from "./talk.module.css";

/** How loud it's been, as bars moving left: that it hears you, at a glance. */
function Levels({ levels }: { levels: readonly number[] }) {
  const quiet = LEVELS_SHOWN - levels.length;
  return (
    <span className={s.levels} aria-hidden="true">
      {Array.from({ length: LEVELS_SHOWN }, (_, i) => <i key={i} style={{ height: `${Math.round(12 + (i < quiet ? 0 : levels[i - quiet]!) * 88)}%` }} />)}
    </span>
  );
}

/** Voice typing: Done puts the words in the box, to read over before they're sent. */
export function TypingBar({ talk }: { talk: Talk }) {
  const state = useTalk(talk);
  const { phase, problem } = state;
  const done = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (phase === "recording") done.current?.focus();
  }, [phase]);
  const stopped = (phase === "paused" || phase === "stuck") && problem;
  return (
    <div className={s.typing} onKeyDown={(e) => e.key === "Escape" && talk.end()}>
      <button type="button" className={s.round} onClick={() => talk.end()} aria-label={t("Cancel voice typing")} title={t("Cancel")}>
        <Icon name="x" size={18} />
      </button>
      {stopped ? (
        <span className={s.problem} role="alert">{problem}</span>
      ) : phase === "writing" || phase === "ready" ? (
        <span className={s.status} role="status"><span className="spinner" aria-hidden="true" /> {problem ?? t("Writing it out…")}</span>
      ) : state.hearing ? (
        <span className={s.hearing}><span>{state.hearing}</span></span>
      ) : (
        <Levels levels={state.levels} />
      )}
      {stopped ? (
        <Button size="sm" onClick={() => (phase === "stuck" ? talk.retry() : talk.resume())}>{t("Try again")}</Button>
      ) : (
        phase !== "writing" && phase !== "ready" && (
          <>
            <span className={s.time} role="timer" aria-live="off">{phase === "starting" ? t("Starting…") : clockText(state.seconds)}</span>
            <span className="sr-only" aria-live="polite">{phase === "recording" ? t("Listening") : ""}</span>
            <button ref={done} type="button" className={`${s.round} ${s.done}`} onClick={() => void talk.finish()} disabled={phase !== "recording"} aria-label={t("Done talking")} title={t("Done")}>
              <Icon name="check" size={18} bold />
            </button>
          </>
        )
      )}
    </div>
  );
}

/** Before a walk is recorded: what comes of it, and that everyone there should know. */
export function WalkIntro({ onStart, onClose }: { onStart: () => void; onClose: () => void }) {
  const start = useRef<HTMLButtonElement>(null);
  useEffect(() => start.current?.focus(), []);
  return (
    <section className={s.walk} aria-label={t("Record a site walk")} onKeyDown={(e) => e.key === "Escape" && onClose()}>
      <strong className={s.title}>{t("Record a site walk")}</strong>
      <p>{t("Walk the job and talk it through: what you see, what you measure, what they want. Tavo turns it into notes, a to-do list and a draft quote.")}</p>
      <p className={s.fine}>{t("Tell everyone you're recording and get their OK first; some places require it by law. OpenAI writes it out on your company's key, and the recording isn't kept.")}</p>
      <div className={s.actions}>
        <Button size="sm" variant="ghost" onClick={onClose}>{t("Cancel")}</Button>
        <Button ref={start} size="sm" variant="primary" icon="microphone" onClick={onStart}>{t("Start recording")}</Button>
      </div>
    </section>
  );
}

const throwAway = async (seconds: number) =>
  seconds < 10 ||
  (await confirm({ title: t("Delete this site walk?"), body: t("{time} of recording is deleted, and nothing is written out from it.", { time: clockText(seconds) }), confirmLabel: t("Delete"), danger: true, permanent: true }));

/** A walk being recorded, paused or written out. It goes on when the person looks at another screen (WalkPill). */
export function WalkPanel() {
  const state = useTalk(siteWalk);
  const { phase, problem, pieces, written } = state;
  const { pathname } = useLocation();
  useEffect(() => {
    // The chat it's in now is the one to come back to: sending something may have opened one.
    if (/^\/assistant(\/|$)/.test(pathname)) siteWalk.from = pathname;
  }, [pathname]);
  useEffect(showsWalk, []);
  const over = phase === "writing" || phase === "ready" || phase === "stuck";
  const discard = async () => {
    if (await throwAway(state.seconds)) siteWalk.end();
  };
  return (
    <section className={s.walk} aria-label={t("Site walk")}>
      <div className={s.head}>
        <span className={s.dot} data-on={phase === "recording" || undefined} aria-hidden="true" />
        <strong className={s.title}>{over ? t("Site walk") : phase === "paused" ? t("Site walk paused") : t("Recording a site walk")}</strong>
        <span className={s.time} role="timer" aria-live="off">{clockText(state.seconds)}</span>
        {!over && <Levels levels={state.levels} />}
      </div>
      <span className="sr-only" aria-live="polite">{phase === "recording" ? t("Recording") : phase === "paused" ? t("Paused") : ""}</span>
      <p className={problem && (phase === "stuck" || phase === "paused") ? s.problem : s.fine} role={problem ? "alert" : over ? "status" : undefined}>
        {problem ??
          (over
            ? pieces > 1
              ? t("Writing it out… {done} of {count} parts", { done: written, count: pieces })
              : t("Writing it out…")
            : t("Keep this screen on. You can type here and add photos while it records."))}
      </p>
      <div className={s.actions}>
        <Button size="sm" variant="ghost" icon="trash" onClick={() => void discard()}>{t("Delete")}</Button>
        {phase === "recording" && <Button size="sm" icon="pause" onClick={() => siteWalk.pause()}>{t("Pause")}</Button>}
        {phase === "paused" && <Button size="sm" icon="microphone" onClick={() => siteWalk.resume()}>{pieces || state.seconds >= 1 ? t("Resume") : t("Try again")}</Button>}
        {phase === "stuck" && <Button size="sm" variant="primary" onClick={() => siteWalk.retry()}>{t("Try again")}</Button>}
        {(phase === "recording" || (phase === "paused" && state.seconds >= 1)) && <Button size="sm" variant="primary" icon="check" onClick={() => void siteWalk.finish()}>{t("Done")}</Button>}
      </div>
    </section>
  );
}

/** A walk recorded on this device that never got to a message: the app was closed, or the phone died. */
export function LeftWalkPanel({ left, onFinish, onDelete }: { left: LeftWalk; onFinish: () => void; onDelete: () => void }) {
  return (
    <section className={s.walk} aria-label={t("Site walk")}>
      <strong className={s.title}>{t("A site walk is waiting on this device")}</strong>
      <p>{t("Recorded {when}, {time} long, and not finished.", { when: formatDateTime(new Date(left.startedAt)), time: clockText(left.seconds) })}</p>
      <div className={s.actions}>
        <Button size="sm" variant="ghost" icon="trash" onClick={() => void throwAway(left.seconds).then((ok) => ok && onDelete())}>{t("Delete")}</Button>
        <Button size="sm" variant="primary" onClick={onFinish}>{t("Finish it")}</Button>
      </div>
    </section>
  );
}

/** In the top bar while a walk is recorded and its panel isn't on screen: nobody's recorded without seeing it, and it's a tap back. */
export function WalkPill() {
  const { company } = useSession();
  const state = useTalk(siteWalk);
  const shown = useWalkShown();
  const theirs = siteWalk.who?.companyId === company.id;
  const recording = state.phase === "starting" || state.phase === "recording" || state.phase === "paused";
  // Another business on screen: the walk was for the one they left, so it's ended there and waits for them to come back.
  useEffect(() => {
    if (recording && !theirs) void siteWalk.finish();
  }, [recording, theirs]);
  if (state.phase === "idle" || shown || !theirs) return null;
  return (
    <Link
      to={siteWalk.from}
      className={s.pill}
      aria-label={
        state.phase === "paused"
          ? t("Your site walk is paused. Go back to it")
          : recording
            ? t("Recording a site walk, {time}. Go back to it", { time: clockText(state.seconds) })
            : t("Your site walk is being written out. Go back to it")
      }
    >
      <span className={s.dot} data-on={state.phase === "recording" || undefined} aria-hidden="true" />
      <span>{state.phase === "paused" ? t("Paused") : recording ? clockText(state.seconds) : t("Site walk")}</span>
    </Link>
  );
}
