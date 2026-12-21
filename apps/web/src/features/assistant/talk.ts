/**
 * Talking to Tavo. Two things use it: voice typing, whose words go in the message box, and a site
 * walk, which can run two hours and comes back as a text file for Tavo to read.
 *
 * The sound is recorded a couple of minutes at a time (core siteWalk.ts), each piece written out by
 * the server on the company's OpenAI key (api routes/assistantVoice.ts) while the next is being
 * recorded. A walk's pieces are kept in this device's own storage from the moment they're cut until
 * the message their words are in has been sent, since a job site often has no signal and a phone closes an
 * app it has put away: whatever was cut is written out later, even after the app was closed.
 *
 * With no OpenAI key, a computer's browser that hears speech by itself can still type by voice; a
 * phone's keyboard has a microphone of its own for that. A site walk always needs the key.
 */
import { recordedFile, recordingType, type RecordingType } from "@crewtavo/core/chatField";
import { TYPING_MOST_SECONDS, WALK_MOST_SECONDS, WALK_PIECE_SECONDS, walkText } from "@crewtavo/core/siteWalk";
import { useSyncExternalStore } from "react";
import { isIPhone, microphoneProblem, speechListener, SPEECH_STOPS, type Listener } from "@/features/chat/voice";
import { api, supabase } from "@/lib/api";
import { ApiError, errorMessage, isNetworkError } from "@/lib/errors";
import { browserOrSpanish, t } from "@/lib/i18n";

/** Who's talking, and for which business: a walk's pieces are kept, sent and found again as theirs. */
export interface Talker {
  userId: string;
  companyId: string;
}
export type TalkWay = "server" | "browser";

/** One piece of a recording. `words` is null until it's written out; its sound goes once it is. */
export interface TalkPiece extends Talker {
  id: string;
  walk: string;
  /** When the whole recording began. */
  startedAt: number;
  /** Seconds into the recording this piece starts, and how long it runs. */
  at: number;
  seconds: number;
  body: Blob | null;
  ext: string;
  words: string | null;
  /** The file its walk's words went in, once they're with a message that hasn't been sent yet. */
  file?: string;
}

export interface TalkState {
  /**
   * `paused` also when the microphone went to another app (`problem` says so); `writing` once it's
   * over and the last pieces are on their way; `stuck` when they can't be written out until the
   * person does something; `ready` when every word is in.
   */
  phase: "idle" | "starting" | "recording" | "paused" | "writing" | "stuck" | "ready";
  kind: "typing" | "walk";
  seconds: number;
  /** How loud it was, 0 to 1, a tenth of a second apart, newest last. */
  levels: readonly number[];
  pieces: number;
  written: number;
  /** What the browser hears, where it's the one writing it out. */
  hearing: string;
  problem: string | null;
}

const IDLE: TalkState = { phase: "idle", kind: "typing", seconds: 0, levels: [], pieces: 0, written: 0, hearing: "", problem: null };
export const LEVELS_SHOWN = 48;
const TICK_MS = 100;
/** A piece that couldn't go for want of signal, or because the server was busy, is tried again this often. */
const AGAIN_MS = 15_000;
/** How many times a piece the server failed at is tried before the person is asked (no signal doesn't count). */
const TRIES = 4;

/** Whether waiting may mend it: no signal, or the server or OpenAI having a moment. A key turned down or a spent budget won't mend by itself. */
const passing = (error: unknown) => isNetworkError(error) || (error instanceof ApiError && [0, 408, 429, 500, 502, 503, 504].includes(error.status));

export interface TalkIo {
  write: (piece: TalkPiece) => Promise<string>;
  /** Keeps a walk's piece on this device, or its words once they're in. Never throws: held in memory at worst. */
  keep: (piece: TalkPiece) => Promise<void>;
  drop: (walk: string) => Promise<void>;
}

interface Cutting {
  recorder: MediaRecorder;
  kind: RecordingType;
  chunks: Blob[];
  at: number;
  /** Set when it's cut: how long it ran. */
  seconds: number | null;
  done: Promise<void>;
}

export class Talk {
  state: TalkState = IDLE;
  who: Talker | null = null;
  startedAt = 0;
  walk = "";
  /** The screen it was started on, to go back to. */
  from = "/assistant";
  private listeners = new Set<() => void>();
  /** Which recording is the current one: a cancel moves it on, so whatever was still under way stops there. */
  private run = 0;
  private pieces: TalkPiece[] = [];
  private stream: MediaStream | null = null;
  private audio: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private listener: Listener | null = null;
  private current: Cutting | null = null;
  private timer: ReturnType<typeof setInterval> | undefined;
  private again: ReturnType<typeof setTimeout> | undefined;
  /** Milliseconds recorded before the last pause, and when it last went on. */
  private ran = 0;
  private since: number | null = null;
  private way: TalkWay = "server";
  private heard: string[] = [];
  private writingRun = 0;
  private tries = new Map<string, number>();
  /** The last piece is still being cut: it isn't over until that's in too. */
  private closing = false;
  private claimed = false;
  private wake: { release(): Promise<void> } | null = null;
  private unlock: (() => void) | null = null;

  constructor(private io: TalkIo) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  private set(patch: Partial<TalkState>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((listener) => listener());
  }

  private elapsed() {
    return (this.ran + (this.since === null ? 0 : Date.now() - this.since)) / 1000;
  }

  get active() {
    return this.state.phase !== "idle";
  }

  async start(kind: TalkState["kind"], way: TalkWay, who: Talker) {
    if (this.active) return;
    this.run += 1;
    this.pieces = [];
    this.heard = [];
    this.tries.clear();
    this.ran = 0;
    this.since = null;
    this.way = way;
    this.who = who;
    this.walk = crypto.randomUUID();
    this.startedAt = Date.now();
    this.set({ ...IDLE, phase: "starting", kind });
    if (kind === "walk") this.unlock = holdWalk(this.walk);
    await this.open();
  }

  /** Opens the microphone and carries on: at the start, and again after a pause the phone made. */
  private async open() {
    const run = this.run;
    if (this.way === "browser") return this.listen();
    if (typeof MediaRecorder === "undefined" || !navigator.mediaDevices?.getUserMedia) return this.pauseWith(t("This browser can't record. Try Chrome, Safari or Firefox."));
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (error) {
      if (run === this.run) this.pauseWith(microphoneProblem(error));
      return;
    }
    // Cancelled while the phone asked for the microphone: let it go at once.
    if (run !== this.run) return stream.getTracks().forEach((track) => track.stop());
    this.stream = stream;
    try {
      this.audio = new AudioContext();
      this.analyser = this.audio.createAnalyser();
      this.analyser.fftSize = 512;
      this.audio.createMediaStreamSource(stream).connect(this.analyser);
    } catch {
      this.analyser = null; // No level, still recording.
    }
    try {
      this.current = this.begin(stream);
    } catch {
      this.release();
      return this.pauseWith(t("This browser can't record. Try Chrome, Safari or Firefox."));
    }
    this.go();
  }

  private go() {
    this.since = Date.now();
    this.set({ phase: "recording", problem: null });
    clearInterval(this.timer);
    this.timer = setInterval(this.tick, TICK_MS);
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", this.onVisible);
    void this.stayAwake();
  }

  private begin(stream: MediaStream): Cutting {
    const kind = recordingType((type) => MediaRecorder.isTypeSupported(type));
    const recorder = new MediaRecorder(stream, kind.mimeType ? { mimeType: kind.mimeType, audioBitsPerSecond: 32_000 } : undefined);
    const run = this.run;
    const chunks: Blob[] = [];
    const cutting = { recorder, kind, chunks, at: this.elapsed(), seconds: null } as unknown as Cutting;
    recorder.ondataavailable = (e) => void (e.data.size && chunks.push(e.data));
    cutting.done = new Promise((resolve) => {
      recorder.onstop = () => {
        if (run === this.run) this.cutDone(cutting);
        resolve();
      };
    });
    recorder.start(1000);
    return cutting;
  }

  private cutDone(cutting: Cutting) {
    // Not cut by us: a call or another app took the microphone. What there is of it is kept, and the person carries on when they can.
    const taken = this.current === cutting;
    const seconds = cutting.seconds ?? Math.max(0, this.elapsed() - cutting.at);
    if (taken) this.current = null;
    if (cutting.chunks.length && seconds >= 0.3) {
      const file = recordedFile(cutting.recorder.mimeType, cutting.kind);
      const piece: TalkPiece = { ...this.who!, id: crypto.randomUUID(), walk: this.walk, startedAt: this.startedAt, at: cutting.at, seconds, body: new Blob(cutting.chunks, { type: file.type }), ext: file.ext, words: null };
      this.pieces.push(piece);
      if (this.state.kind === "walk") void this.io.keep(piece);
      this.count();
      void this.writeOut();
    }
    if (taken) {
      this.release();
      this.pauseWith(t("The microphone stopped: a call or another app may have taken it. What was recorded is safe."));
    }
  }

  /** Ends the piece being recorded, the next one already going so no word falls between them. */
  private cut(next: boolean) {
    const old = this.current;
    if (!old) return;
    let started: Cutting | null = null;
    if (next && this.stream) {
      try {
        started = this.begin(this.stream);
      } catch {
        return; // It won't start another beside this one: this one goes on, longer than it should be.
      }
    }
    old.seconds = Math.max(0, this.elapsed() - old.at);
    this.current = started;
    if (old.recorder.state !== "inactive") old.recorder.stop();
  }

  private tick = () => {
    const seconds = this.elapsed();
    let levels = this.state.levels;
    if (this.analyser) {
      const samples = new Uint8Array(this.analyser.fftSize);
      this.analyser.getByteTimeDomainData(samples);
      let sum = 0;
      for (const v of samples) sum += ((v - 128) / 128) ** 2;
      levels = [...levels, Math.min(1, Math.sqrt(sum / samples.length) * 4)].slice(-LEVELS_SHOWN);
    }
    this.set({ seconds, levels });
    if (this.current && seconds - this.current.at >= WALK_PIECE_SECONDS) this.cut(true);
    if (seconds >= (this.state.kind === "walk" ? WALK_MOST_SECONDS : TYPING_MOST_SECONDS)) void this.finish();
  };

  /** The browser's own hearing. It stops by itself after a quiet spell, and is started again until the person is done. */
  private listen() {
    const run = this.run;
    const Speech = speechListener();
    if (!Speech) return this.pauseWith(t("This browser can't hear speech by itself."));
    const listener = new Speech();
    let stopped: string | null = null;
    let quick = 0;
    let began = Date.now();
    listener.lang = browserOrSpanish() ?? navigator.language ?? "en-US";
    listener.continuous = true;
    listener.interimResults = true;
    listener.onresult = (event) => {
      let hearing = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i]!;
        if (result.isFinal) this.heard.push(result[0].transcript.trim());
        else hearing += result[0].transcript;
      }
      this.set({ hearing: [...this.heard, hearing.trim()].filter(Boolean).join(" ") });
    };
    listener.onerror = (event) => {
      if (SPEECH_STOPS.has(event.error ?? "")) stopped = event.error === "network" ? t("The browser couldn't reach its speech service. Try again.") : microphoneProblem({ name: event.error === "audio-capture" ? "NotFoundError" : "NotAllowedError" });
    };
    listener.onend = () => {
      if (run !== this.run || this.state.phase !== "recording") return;
      quick = Date.now() - began < 1000 ? quick + 1 : 0;
      if (stopped || quick > 5) return this.pauseWith(stopped ?? t("The microphone couldn't start. Try again."));
      setTimeout(() => {
        if (run !== this.run || this.state.phase !== "recording") return;
        began = Date.now();
        try {
          listener.start();
        } catch {
          this.pauseWith(t("The microphone couldn't start. Try again."));
        }
      }, 250);
    };
    this.listener = listener;
    try {
      listener.start();
    } catch {
      return this.pauseWith(t("The microphone couldn't start. Try again."));
    }
    this.go();
  }

  private pauseWith(problem: string | null) {
    if (this.since !== null) this.ran += Date.now() - this.since;
    this.since = null;
    clearInterval(this.timer);
    this.set({ phase: "paused", problem, levels: [] });
  }

  pause() {
    if (this.state.phase !== "recording") return;
    this.cut(false);
    this.release();
    this.pauseWith(null);
  }

  resume() {
    if (this.state.phase !== "paused") return;
    this.set({ phase: "starting", problem: null });
    void this.open();
  }

  /** Done talking: the last piece is cut, and once every piece is written out it's `ready`. */
  async finish() {
    if (this.state.phase !== "recording" && this.state.phase !== "paused") return;
    const run = this.run;
    const last = this.current;
    this.closing = true;
    this.cut(false);
    if (this.since !== null) this.ran += Date.now() - this.since;
    this.since = null;
    clearInterval(this.timer);
    this.set({ phase: "writing", problem: null, levels: [], seconds: this.elapsed() });
    await last?.done;
    if (run !== this.run) return;
    this.closing = false;
    this.release();
    // Not when the last piece has already been tried: it's waiting its turn, or for the person.
    if ((this.state.phase as TalkState["phase"]) === "writing" && !this.again) await this.writeOut();
  }

  /** Has another go at what couldn't be written out. */
  retry() {
    if (this.state.phase !== "stuck") return;
    this.tries.clear();
    this.set({ phase: "writing", problem: null });
    void this.writeOut();
  }

  /** Takes up a walk left on this device: the app was closed, or the phone died, before it was written out. */
  pickUp(left: LeftWalk) {
    if (this.active) return;
    this.run += 1;
    this.way = "server";
    this.tries.clear();
    this.heard = [];
    this.who = { userId: left.pieces[0]!.userId, companyId: left.pieces[0]!.companyId };
    this.walk = left.walk;
    this.startedAt = left.startedAt;
    this.pieces = left.pieces;
    this.unlock = holdWalk(left.walk);
    this.set({ ...IDLE, phase: "writing", kind: "walk", seconds: left.seconds });
    this.count();
    void this.writeOut();
  }

  private count() {
    this.set({ pieces: this.pieces.length, written: this.pieces.filter((p) => p.words !== null).length });
  }

  /** Writes out what's waiting, one piece at a time, in order. */
  private async writeOut() {
    const run = this.run;
    if (this.writingRun === run) return;
    this.writingRun = run;
    clearTimeout(this.again);
    this.again = undefined;
    try {
      for (let next = this.waiting(); next; next = this.waiting()) {
        try {
          const words = await this.io.write(next);
          if (run !== this.run) return;
          next.words = words;
          next.body = null;
          if (this.state.kind === "walk") void this.io.keep(next);
          if (this.state.problem && this.state.phase !== "paused") this.set({ problem: null });
          this.count();
        } catch (error) {
          if (run !== this.run) return;
          const tried = (this.tries.get(next.id) ?? 0) + (isNetworkError(error) ? 0 : 1);
          this.tries.set(next.id, tried);
          const later = passing(error) && tried < TRIES;
          if (later) this.again = setTimeout(() => void this.writeOut(), AGAIN_MS);
          const problem = isNetworkError(error) ? t("No signal. What's recorded is safe, and it's written out when there is.") : errorMessage(error);
          if (this.state.phase !== "paused") this.set({ problem });
          if (!later && this.state.phase === "writing") this.set({ phase: "stuck" });
          return;
        }
      }
    } finally {
      if (this.writingRun === run) this.writingRun = 0;
    }
    if (run === this.run && this.state.phase === "writing" && !this.closing) this.set({ phase: "ready", problem: null });
  }

  private waiting = () => this.pieces.find((p) => p.words === null);

  /** Signal's back: no need to wait out the quarter minute. */
  signal = () => {
    if (this.active && this.waiting() && this.state.phase !== "stuck") void this.writeOut();
  };

  /** What was said: a walk's words under the time of each piece, or voice typing's in a row. */
  words(): string {
    if (this.state.kind === "walk") return walkText(this.pieces.map((p) => ({ at: p.at, words: p.words ?? "" })));
    return this.way === "browser" ? this.state.hearing : this.pieces.map((p) => p.words ?? "").join(" ");
  }

  /** The words are taken once, by whichever message box is on screen: true for the first to ask. */
  claim(): boolean {
    if (this.state.phase !== "ready" || this.claimed) return false;
    this.claimed = true;
    return true;
  }
  /** They couldn't be put in a message after all: why, for the person to try again, or nothing and the next box on screen takes them. */
  unclaim(problem?: string) {
    this.claimed = false;
    if (this.state.phase === "ready") this.set(problem ? { phase: "stuck", problem } : {});
  }

  /** Its words are with a message now, as `file`. They stay on this device until that's sent (walkSent), in case the app is closed first. */
  handOver(file: string) {
    for (const piece of this.pieces) void this.io.keep({ ...piece, file });
    this.close();
  }

  /** Over: its words are where they were going, or thrown away. Nothing of it is left on this device. */
  end() {
    if (this.state.kind === "walk") void this.io.drop(this.walk);
    this.close();
  }

  private close() {
    this.run += 1;
    if (this.current && this.current.recorder.state !== "inactive") this.current.recorder.stop();
    this.current = null;
    this.release();
    clearInterval(this.timer);
    clearTimeout(this.again);
    this.again = undefined;
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", this.onVisible);
    this.unlock?.();
    this.unlock = null;
    this.closing = false;
    this.claimed = false;
    this.pieces = [];
    this.heard = [];
    this.set(IDLE);
  }

  private release() {
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = null;
    void this.audio?.close().catch(() => undefined);
    this.audio = null;
    this.analyser = null;
    if (this.listener) {
      this.listener.onend = null;
      this.listener.onerror = null;
      try {
        this.listener.stop();
      } catch {
        // Already stopped.
      }
      this.listener = null;
    }
    void this.wake?.release().catch(() => undefined);
    this.wake = null;
  }

  /** A phone that locks its screen stops the recording, so the screen stays on while there is one. */
  private async stayAwake() {
    try {
      const lock = await (navigator as { wakeLock?: { request(kind: "screen"): Promise<{ release(): Promise<void> }> } }).wakeLock?.request("screen");
      if (!lock) return;
      if (this.state.phase === "recording") this.wake = lock;
      else await lock.release();
    } catch {
      // Not allowed (a low battery, say): the panel says to keep the screen open.
    }
  }

  private onVisible = () => {
    if (this.state.phase !== "recording") return;
    if (document.visibilityState === "visible") return void this.stayAwake();
    // Put away: what there is so far is cut and kept now, in case the phone closes the app.
    if (this.state.kind === "walk" && this.current && this.elapsed() - this.current.at > 5) this.cut(true);
  };
}

// ---------------------------------------------------------------------------------------------
// A walk's pieces, on this device
// ---------------------------------------------------------------------------------------------

const DB = "crewtavo-walks";
const STORE = "pieces";
const STORAGE_WAIT = 5_000;

/** A piece as the phone's storage holds it: its bytes rather than a Blob, which some iPhones can't read back. */
type Stored = Omit<TalkPiece, "body"> & { bytes: ArrayBuffer | null; type: string };

function inStore<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const late = setTimeout(() => reject(new Error(t("The phone's storage didn't answer."))), STORAGE_WAIT);
    const fail = (error: unknown) => {
      clearTimeout(late);
      reject(error ?? new Error(t("The phone's storage refused.")));
    };
    const opening = indexedDB.open(DB, 1);
    opening.onupgradeneeded = () => void opening.result.createObjectStore(STORE, { keyPath: "id" });
    opening.onerror = () => fail(opening.error);
    opening.onsuccess = () => {
      const db = opening.result;
      try {
        const tx = db.transaction(STORE, mode);
        const request = work(tx.objectStore(STORE));
        tx.oncomplete = () => {
          db.close();
          clearTimeout(late);
          resolve(request?.result);
        };
        tx.onerror = tx.onabort = () => {
          db.close();
          fail(tx.error);
        };
      } catch (error) {
        db.close();
        fail(error);
      }
    };
  });
}

/** One at a time, in the order asked: a piece still being kept can't land after its walk was dropped. A failure is held in memory instead. */
let storing: Promise<unknown> = Promise.resolve();
const inTurn = (work: () => Promise<unknown>): Promise<void> => {
  const done = storing.then(work).then(() => undefined, () => undefined);
  storing = done;
  return done;
};

/** Deletes the pieces that match, in one go. */
const dropWhere = (match: (piece: Stored) => boolean) =>
  inTurn(() =>
    inStore("readwrite", (store) => {
      const all = store.getAll() as IDBRequest<Stored[]>;
      all.onsuccess = () => all.result.filter(match).forEach((p) => store.delete(p.id));
    }),
  );

const deviceIo: TalkIo = {
  write: async (piece) => {
    const form = new FormData();
    form.append("audio", piece.body!, `recording.${piece.ext}`);
    const { words } = await api.upload<{ words: string }>(`/assistant/voice?seconds=${Math.round(piece.seconds)}`, form, { companyId: piece.companyId });
    return words;
  },
  keep: ({ body, ...piece }) =>
    inTurn(async () => {
      const bytes = body ? await body.arrayBuffer() : null;
      await inStore("readwrite", (store) => store.put({ ...piece, bytes, type: body?.type ?? "" } satisfies Stored));
    }),
  drop: (walk) => dropWhere((p) => p.walk === walk),
};

const lockName = (walk: string) => `crewtavo-walk:${walk}`;

/** Held for as long as this tab has the walk, so another tab doesn't take it for one that was left behind. */
function holdWalk(walk: string): (() => void) | null {
  if (typeof navigator === "undefined" || !navigator.locks) return null;
  let letGo: () => void = () => undefined;
  const held = new Promise<void>((resolve) => (letGo = resolve));
  void navigator.locks.request(lockName(walk), () => held).catch(() => undefined);
  return letGo;
}

export interface LeftWalk {
  walk: string;
  startedAt: number;
  seconds: number;
  pieces: TalkPiece[];
}

/** The newest walk of theirs that was recorded on this device and never got to a message, or null. `files` are with the message being written: a walk in one of them isn't left behind. */
export async function leftWalk(who: Talker, files: readonly string[]): Promise<LeftWalk | null> {
  let stored: Stored[];
  try {
    stored = (await inStore("readonly", (store) => store.getAll() as IDBRequest<Stored[]>)) ?? [];
  } catch {
    return null;
  }
  const held = new Set(((await navigator.locks?.query().catch(() => null))?.held ?? []).map((lock) => lock.name));
  const theirs = stored.filter((p) => p.userId === who.userId && p.companyId === who.companyId && !held.has(lockName(p.walk)) && !(p.file && (files.includes(p.file) || going.has(p.file))) && (p.words !== null || p.bytes)).sort((a, b) => b.startedAt - a.startedAt);
  const newest = theirs[0];
  if (!newest) return null;
  if (newest.file && (await alreadySent(newest.file))) {
    await deviceIo.drop(newest.walk);
    return leftWalk(who, [...files, newest.file]);
  }
  const pieces = theirs
    .filter((p) => p.walk === newest.walk)
    .sort((a, b) => a.at - b.at)
    .map(({ bytes, type, file: _, ...p }) => ({ ...p, body: bytes ? new Blob([bytes], { type }) : null }));
  return { walk: newest.walk, startedAt: newest.startedAt, seconds: pieces.reduce((most, p) => Math.max(most, p.at + p.seconds), 0), pieces };
}

export const dropWalk = (walk: string) => deviceIo.drop(walk);
/** The files of messages on their way: a walk in one of them isn't offered again while it goes. */
const going = new Set<string>();
/** A message is being sent: once it has gone, a walk whose words were in one of its files needn't stay on this device. */
export async function walkGoes(files: readonly string[], sent: Promise<boolean>) {
  files.forEach((file) => going.add(file));
  const ok = await sent.catch(() => false);
  if (ok) await dropWhere((p) => Boolean(p.file && files.includes(p.file)));
  files.forEach((file) => going.delete(file));
}
/** Whether a message already has the file: the app was closed after Send, before this device was told it went. */
async function alreadySent(file: string): Promise<boolean> {
  const { data } = await supabase().from("assistant_messages").select("id").contains("files", JSON.stringify([{ path: file }])).limit(1);
  return Boolean(data?.length);
}

/** Signed out on purpose: none of their recordings stay on this device (lib/offline.ts forgetOfflineCache). */
export function forgetWalks(userId: string) {
  if (siteWalk.who?.userId === userId && siteWalk.active) siteWalk.end();
  void dropWhere((p) => p.userId === userId);
}

// ---------------------------------------------------------------------------------------------
// For screens
// ---------------------------------------------------------------------------------------------

export const newTalk = () => new Talk(deviceIo);
/** The one site walk there can be at a time. It goes on while the person looks at another screen (WalkPill says so). */
export const siteWalk = newTalk();
if (typeof window !== "undefined") window.addEventListener("online", siteWalk.signal);

export const useTalk = (talk: Talk): TalkState => useSyncExternalStore(talk.subscribe, () => talk.state, () => IDLE);
/** Where the site walk's panel is on screen now, if anywhere: when it isn't, WalkPill says it's still going. */
const panels = new Set<symbol>();
const panelListeners = new Set<() => void>();
export function showsWalk(): () => void {
  const panel = Symbol("panel");
  const change = () => panelListeners.forEach((listener) => listener());
  panels.add(panel);
  change();
  return () => {
    panels.delete(panel);
    change();
  };
}
export const useWalkShown = () => useSyncExternalStore((listener) => (panelListeners.add(listener), () => void panelListeners.delete(listener)), () => panels.size > 0, () => false);

/** Only whether it's under way and how far along: for screens that needn't redraw ten times a second. */
export const useTalkPhase = (talk: Talk): TalkState["phase"] => useSyncExternalStore(talk.subscribe, () => talk.state.phase, () => IDLE.phase);

/** How voice typing works here: on the server with the company's key, by a computer's own browser, or (null) not at all. */
export function typingWay(voice: boolean | undefined): TalkWay | null {
  if (typeof window === "undefined") return null;
  if (voice) return typeof MediaRecorder !== "undefined" && navigator.mediaDevices ? "server" : null;
  // A phone's keyboard has its own microphone, which is better at this than its browser is.
  return !isIPhone() && !window.matchMedia("(pointer: coarse)").matches && speechListener() ? "browser" : null;
}
