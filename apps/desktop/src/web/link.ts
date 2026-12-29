/**
 * The page's way to DevHub (`docs/web-ui.md`, "When the phone is out of
 * touch"): the one stream of pushes, opened again whenever it is lost, and
 * whether what is on screen is current.
 *
 * What the page draws is what the stream last said, so it is current only
 * while the stream is heard. DevHub says `alive` on it every
 * `STREAM_HEARTBEAT_MS`; a stream silent for longer is lost, whatever the
 * browser says of it, and until another one is open and everything it had to
 * say has come, the page is behind and says so.
 *
 * Silence is waited for only when nothing gives a reason to ask. A phone
 * unlocked, a network that came back, a call that got no answer: each is a
 * doubt, and the page asks at once (`streamAlive`). The answer comes on the
 * stream, which is what is in question, and names the question: what the
 * phone's network had in store from before it slept answers nothing.
 *
 * What the browser asks on after a phone slept may be as dead as the stream,
 * so the page asks on several connections (`reach.ts`), and one that is
 * answered tells of the stream too: DevHub says its word there before it
 * answers here. A stream that has not brought it by then, and a little, is
 * lost, and the next one is opened at once: that DevHub is there is known.
 */

import { sameJson } from "../model/jsonValue";
import { KeyedListeners, Listeners } from "../model/listeners";
import { LINK_CUT } from "./linkWords";
import { HeardState } from "../ipc/heardState";
import { PHONE_STATES } from "../ipc/phone";
import {
  STREAM_ALIVE,
  STREAM_HEARTBEAT_MS,
  STREAM_OPENED,
  type StreamAliveWire,
  wireParse,
} from "../ipc/webWire";
import { listenedFor } from "./listenedFor";
import type { StartStanding, StreamAsked } from "./pageStart";
import type { Reached } from "./reach";

/** How long an open stream may be silent before it is lost. */
export const SILENCE_MS = STREAM_HEARTBEAT_MS + 10_000;
/**
 * How long a stream being opened may take to say its first word, by how often
 * it has failed: DevHub has just answered. The page's first stream has the
 * longest, for what the page is made of is on its way too.
 */
export const OPEN_MS = [2_000, 5_000, 10_000] as const;
/**
 * How long after DevHub says it has said its word on the stream the word may
 * still come: no less than this, and on a slow network as long as that answer
 * took.
 */
export const WORD_MS = 250;
/** How long the page waits before it tries again, by how often it has failed. */
export const TRY_AGAIN_MS = [0, 1_000, 2_000, 4_000, 8_000, 15_000] as const;
/** How long the page may be behind before why is a notice, not only a word in the bar. */
export const SAID_WHY_AFTER_MS = 8_000;

export type LinkState =
  | { readonly kind: "current" }
  | {
      /** What is on screen may have changed since; the page is getting back. */
      readonly kind: "behind";
      /** When it was last known to be current. */
      readonly since: number;
      /** Why the last try failed, once it has lasted long enough to say. */
      readonly reason?: string;
    }
  | {
      /** DevHub was started again: this page is of the run before it. */
      readonly kind: "replaced";
      readonly since: number;
      /** It is of another build as well, and takes nothing from this page. */
      readonly anotherBuild: boolean;
    };

/** The page's one stream of pushes. */
export interface PushStream {
  /** The open stream's id, once there is one: attaching names it. */
  id(): Promise<string>;
  on(channel: string, listener: (payload: unknown) => void): () => void;
  /** Listen to a state (`ipc/calls.ts`): as it stands, once DevHub has said it, and each time it changes. */
  onState(channel: string, listener: (value: unknown) => void): () => void;
  /**
   * The stream is a new one (a drop, a phone waking up): what the old one
   * followed is gone. What it answers is what the page must have again
   * before what it shows is current.
   */
  onReopened(listener: () => void | Promise<unknown>): () => void;
}

/** A stream being opened, or open (`eventStream.ts`). */
export interface LinkStream {
  onmessage: ((message: { readonly data: string }) => void) | null;
  /** It could not be opened, or has ended; not called once it is closed. */
  onerror: (() => void) | null;
  close(): void;
}

export interface LinkOptions {
  /** Opens a stream; `has`: the versions of the states the page has, which are not said again. */
  readonly open: (has: readonly string[]) => LinkStream;
  /** Whether DevHub answers, and whether this phone is signed in: within a few seconds, unless `signal` calls it off. */
  readonly check: (signal: AbortSignal) => Promise<StartStanding>;
  /** Asks DevHub to say `question` back on the stream `id`; likewise. */
  readonly ask: (
    id: string,
    question: string,
    signal: AbortSignal,
  ) => Promise<Reached<StreamAsked>>;
  readonly onSignedOut: (message: string) => void;
  /** Whether the page is on screen: one that is not waits to be. */
  readonly visible: () => boolean;
}

export class Link implements PushStream {
  readonly #options: LinkOptions;
  readonly #listeners = new KeyedListeners<
    string,
    (payload: unknown) => void
  >();
  /** What the page has of each state, and which it is: kept from one stream to the next. */
  readonly #states = new Map(
    PHONE_STATES.map((channel) => [channel, new HeardState<unknown>()]),
  );
  readonly #versions = new Map<string, string>();
  readonly #reopened = new Set<() => void | Promise<unknown>>();
  readonly #watchers = new Listeners<() => void>();
  #idWaiters: ((id: string) => void)[] = [];
  #openWaiters: (() => void)[] = [];

  // The stream: none, waiting to try again; being opened; open, and heard to
  // the end of what it had to say; or none any more, the sign-in having ended.
  #phase: "waiting" | "opening" | "open" | "ended" = "waiting";
  /** Counts the streams tried: what comes of an older one is nobody's. */
  #turn = 0;
  #source: LinkStream | undefined;
  #id: string | undefined;
  #tries = 0;
  /** What an open stream was asked and has not said back. */
  #question: string | undefined;
  #questions = 0;
  /** A stream has named itself before: another takes over what it followed. */
  #greeted = false;
  /** What the page must have again before it is current. */
  #owed: Promise<unknown> | undefined;
  /** The run of DevHub the stream is of, and the one the page began with. */
  #run: string | undefined;
  #first: string | undefined;
  /** DevHub is of another build than the page. */
  #anotherBuild = false;
  #callOff: () => void = () => undefined;
  /** What DevHub is being asked, on every connection it is asked on. */
  #asking: AbortController | undefined;
  #again: ReturnType<typeof setTimeout> | undefined;

  // What the page says of itself.
  #state: LinkState = { kind: "behind", since: Date.now() };
  #heard = Date.now();
  /** When what is on screen was last current; absent while it is. */
  #since: number | undefined = Date.now();
  #why: string | undefined;
  /** The page has been behind, before the person's eyes, for long enough to say why. */
  #long = false;
  #longTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(options: LinkOptions) {
    this.#options = options;
  }

  readonly state = (): LinkState => this.#state;

  readonly subscribe = (listener: () => void): (() => void) => {
    return this.#watchers.add(listener);
  };

  /** Opens the first stream: the page has just heard that it is signed in. */
  begin(): void {
    this.#letGo();
    this.#countLong();
    this.#open(Math.max(...OPEN_MS));
  }

  /** Tries now, because the person says so: what it said of the last try goes with it. */
  readonly connect = (): void => {
    if (this.#phase === "ended") return;
    if (this.#since !== undefined) this.#countLong();
    this.#tries = 0;
    void this.#connect();
  };

  /** The sign-in ended: nothing more is opened or heard. */
  end(): void {
    this.#letGo();
    clearTimeout(this.#longTimer);
    this.#phase = "ended";
  }

  /** The stream is open, and nothing doubts it. */
  #isHeard(): boolean {
    return this.#phase === "open" && this.#question === undefined;
  }

  /**
   * DevHub takes nothing from this page, being of another build: nothing more
   * is opened, and what waits to be asked is, to be told so.
   */
  readonly anotherBuild = (): void => {
    this.end();
    this.#anotherBuild = true;
    for (const resolve of this.#openWaiters.splice(0)) resolve();
    this.#since ??= this.#heard;
    this.#say();
  };

  /** Something gives reason to think the stream is gone: ask it now. One that is known to be is tried again in its time. */
  readonly doubt = (): void => {
    if (this.#isHeard()) void this.#ask();
  };

  /** DevHub answered something the page asked it: it is there again, and nothing is to be waited for. */
  readonly answered = (): void => {
    if (this.#phase === "waiting") void this.#connect();
  };

  /** The page is on screen again, perhaps after hours, or the phone on a network: what was being asked was asked before that. */
  readonly shown = (): void => {
    if (this.#phase === "open") void this.#ask();
    else this.connect();
  };

  /**
   * Once a stream is open and known to be: at once, when one is. At once as
   * well when none will be, DevHub being of another build: it answers so.
   */
  open(): Promise<void> {
    return this.#anotherBuild || this.#isHeard()
      ? Promise.resolve()
      : new Promise((resolve) => this.#openWaiters.push(resolve));
  }

  /** The run of DevHub last heard from. */
  get run(): string | undefined {
    return this.#run;
  }

  id(): Promise<string> {
    return this.#id !== undefined
      ? Promise.resolve(this.#id)
      : new Promise((resolve) => this.#idWaiters.push(resolve));
  }

  on(channel: string, listener: (payload: unknown) => void): () => void {
    return this.#listeners.add(channel, listener);
  }

  onState(channel: string, listener: (value: unknown) => void): () => void {
    const state = this.#states.get(channel);
    if (state === undefined)
      throw new Error(`${channel} is no state a phone hears`);
    return state.listen(listener);
  }

  onReopened(listener: () => void | Promise<unknown>): () => void {
    this.#reopened.add(listener);
    return () => {
      this.#reopened.delete(listener);
    };
  }

  async #ask(): Promise<void> {
    const id = this.#id as string;
    const question = String(++this.#questions);
    this.#question = question;
    this.#behind();
    // Until DevHub is heard of, silence says nothing of the stream.
    this.#callOff();
    const { answer, tookMs } = await this.#options.ask(
      id,
      question,
      this.#askAnew(),
    );
    // The stream answered first, or it is not in question any more.
    if (this.#question !== question) return;
    if (answer.kind === "said")
      this.#callOff = listenedFor(Math.max(WORD_MS, tookMs), () => {
        this.#next();
      });
    else if (answer.kind === "gone") this.#next();
    else this.#outOfReach(answer);
  }

  async #connect(): Promise<void> {
    this.#letGo();
    this.#phase = "opening";
    this.#behind();
    const turn = this.#turn;
    const standing = await this.#options.check(this.#askAnew());
    if (turn !== this.#turn) return;
    if (standing.kind === "signed-in") this.#open();
    else this.#outOfReach(standing);
  }

  /** What calls off what DevHub is asked now: what it was asked before is. */
  #askAnew(): AbortSignal {
    this.#asking?.abort();
    this.#asking = new AbortController();
    return this.#asking.signal;
  }

  #outOfReach(
    standing: Exclude<StartStanding, { readonly kind: "signed-in" }>,
  ): void {
    if (standing.kind === "unreachable") {
      this.#lost(standing.message);
      return;
    }
    if (standing.kind === "another-build") {
      this.anotherBuild();
      return;
    }
    this.end();
    this.#options.onSignedOut(standing.message);
  }

  /** The stream is lost, and DevHub is there: another one. */
  #next(): void {
    this.#letGo();
    this.#open();
  }

  #open(
    withinMs = OPEN_MS[Math.min(this.#tries, OPEN_MS.length - 1)] as number,
  ): void {
    this.#phase = "opening";
    const turn = this.#turn;
    const source = this.#options.open([...this.#versions.values()]);
    this.#source = source;
    this.#within(withinMs, "DevHub が接続に応答しませんでした。");
    source.onmessage = (event) => {
      if (turn === this.#turn) this.#hear(event.data);
    };
    source.onerror = () => {
      if (turn === this.#turn) this.#lost(LINK_CUT);
    };
  }

  #hear(data: string): void {
    const { channel, payload, version } = wireParse(data) as {
      channel: string;
      payload: unknown;
      /** Of a state: which it is. */
      version?: string;
    };
    if (this.#question === undefined) this.#wasHeard();
    if (channel === STREAM_OPENED) {
      this.#id = payload as string;
      for (const resolve of this.#idWaiters.splice(0)) resolve(this.#id);
      if (this.#greeted)
        this.#owed = Promise.allSettled(
          [...this.#reopened].map((listener) => listener()),
        );
      this.#greeted = true;
    } else if (channel === STREAM_ALIVE)
      this.#alive(payload as StreamAliveWire);
    else if (version !== undefined) {
      this.#versions.set(channel, version);
      this.#states.get(channel)?.told(payload);
    } else this.#listeners.tell(channel, payload);
  }

  #wasHeard(): void {
    this.#heard = Date.now();
    this.#within(SILENCE_MS, "DevHub からの更新が途絶えました。");
  }

  #alive({ run, answers }: StreamAliveWire): void {
    if (this.#question !== undefined) {
      if (answers !== this.#question) return;
      this.#question = undefined;
      this.#asking?.abort();
      this.#wasHeard();
    }
    this.#phase = "open";
    this.#tries = 0;
    this.#why = undefined;
    this.#run = run;
    this.#first ??= run;
    for (const resolve of this.#openWaiters.splice(0)) resolve();
    if (this.#since === undefined) return;
    const turn = this.#turn;
    void Promise.resolve(this.#owed).then(() => {
      if (turn !== this.#turn || this.#question !== undefined) return;
      // Of another run nothing it says makes the page current (`#say`).
      if (this.#run === this.#first) this.#since = undefined;
      this.#say();
    });
  }

  /** The stream, or the try at one, came to nothing: another, in a while. */
  #lost(why: string): void {
    this.#letGo();
    this.#phase = "waiting";
    this.#why = why;
    this.#behind();
    const wait =
      TRY_AGAIN_MS[Math.min(this.#tries, TRY_AGAIN_MS.length - 1)] ?? 0;
    this.#tries += 1;
    this.#again = setTimeout(() => {
      // Off screen nobody looks, and the phone's network sleeps: `shown`.
      if (this.#options.visible()) void this.#connect();
    }, wait);
  }

  #letGo(): void {
    this.#turn += 1;
    this.#callOff();
    this.#asking?.abort();
    clearTimeout(this.#again);
    this.#source?.close();
    this.#source = undefined;
    this.#id = undefined;
    this.#question = undefined;
    this.#owed = undefined;
  }

  /** Hear something within `ms`, or the stream is lost. */
  #within(ms: number, why: string): void {
    this.#callOff();
    this.#callOff = listenedFor(ms, () => this.#lost(why));
  }

  #behind(): void {
    if (this.#since === undefined) {
      this.#since = this.#heard;
      this.#countLong();
    }
    this.#say();
  }

  #countLong(): void {
    clearTimeout(this.#longTimer);
    this.#long = false;
    this.#longTimer = setTimeout(() => {
      this.#long = true;
      this.#say();
    }, SAID_WHY_AFTER_MS);
  }

  /** Draws what is known now, if it is not what is drawn. */
  #say(): void {
    const since = this.#since;
    const next: LinkState =
      since === undefined
        ? { kind: "current" }
        : this.#anotherBuild || this.#run !== this.#first
          ? { kind: "replaced", since, anotherBuild: this.#anotherBuild }
          : {
              kind: "behind",
              since,
              ...(this.#long && this.#why !== undefined
                ? { reason: this.#why }
                : {}),
            };
    if (sameJson(next, this.#state)) return;
    this.#state = next;
    this.#watchers.tell();
  }
}
