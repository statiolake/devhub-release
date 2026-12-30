/**
 * The page's way to DevHub (`docs/web-ui.md`, "When the phone is out of
 * touch"): the one stream of pushes, opened again whenever it is lost, and
 * whether what is on screen is current.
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

export const SILENCE_MS = STREAM_HEARTBEAT_MS + 10_000;
/**
 * How long a stream being opened may take to say its first word, by how often
 * it has failed: DevHub has just answered. The page's first stream has the
 * longest, for what the page is made of is on its way too.
 */
export const OPEN_MS = [2_000, 5_000, 10_000] as const;
/** The least a word may come after DevHub says it has said it. */
export const WORD_MS = 250;
export const TRY_AGAIN_MS = [0, 1_000, 2_000, 4_000, 8_000, 15_000] as const;
export const SAID_WHY_AFTER_MS = 8_000;

export type LinkState =
  | { readonly kind: "current" }
  | {
      /** What is on screen may have changed since. */
      readonly kind: "behind";
      readonly since: number;
      /** Absent until it has lasted long enough to say. */
      readonly reason?: string;
    }
  | {
      /** DevHub was started again: this page is of the run before it. */
      readonly kind: "replaced";
      readonly since: number;
      /** It is of another build as well, and takes nothing from this page. */
      readonly anotherBuild: boolean;
    };

export interface PushStream {
  /** The open stream's id, once there is one: attaching names it. */
  id(): Promise<string>;
  on(channel: string, listener: (payload: unknown) => void): () => void;
  onState(channel: string, listener: (value: unknown) => void): () => void;
  /**
   * The stream is a new one (a drop, a phone waking up): what the old one
   * followed is gone. What it answers is what the page must have again
   * before what it shows is current.
   */
  onReopened(listener: () => void | Promise<unknown>): () => void;
}

export interface LinkStream {
  onmessage: ((message: { readonly data: string }) => void) | null;
  /** It could not be opened, or has ended; not called once it is closed. */
  onerror: (() => void) | null;
  close(): void;
}

export interface LinkOptions {
  /** `has`: the versions of the states the page has, which are not said again. */
  readonly open: (has: readonly string[]) => LinkStream;
  /**
   * Whether DevHub answers, and whether this phone is signed in. `signal` calls
   * it off.
   */
  readonly check: (signal: AbortSignal) => Promise<StartStanding>;
  /** Asks DevHub to say `question` back on the stream `id`. */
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
  #anotherBuild = false;
  #callOff: () => void = () => undefined;
  #asking: AbortController | undefined;
  #again: ReturnType<typeof setTimeout> | undefined;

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

  /** The page has just heard that it is signed in. */
  begin(): void {
    this.#letGo();
    this.#countLong();
    this.#open(Math.max(...OPEN_MS));
  }

  /** The person says so: what was said of the last try goes with it. */
  readonly connect = (): void => {
    if (this.#phase === "ended") return;
    if (this.#since !== undefined) this.#countLong();
    this.#tries = 0;
    void this.#connect();
  };

  end(): void {
    this.#letGo();
    clearTimeout(this.#longTimer);
    this.#phase = "ended";
  }

  #isHeard(): boolean {
    return this.#phase === "open" && this.#question === undefined;
  }

  #wakeWaiters(): void {
    for (const resolve of this.#openWaiters.splice(0)) resolve();
  }

  /**
   * DevHub takes nothing from this page, being of another build: nothing more
   * is opened, and what waits to be asked is, to be told so.
   */
  readonly anotherBuild = (): void => {
    this.end();
    this.#anotherBuild = true;
    this.#wakeWaiters();
    this.#since ??= this.#heard;
    this.#say();
  };

  /** One known to be gone is tried again in its time. */
  readonly doubt = (): void => {
    if (this.#isHeard()) void this.#ask();
  };

  /** DevHub answered something the page asked it: nothing is to be waited for. */
  readonly answered = (): void => {
    if (this.#phase === "waiting") void this.#connect();
  };

  /**
   * What was being asked was asked before the phone slept, or was on another
   * network.
   */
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

  /** Calls off what DevHub was asked before. */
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
    this.#wakeWaiters();
    if (this.#since === undefined) return;
    const turn = this.#turn;
    void Promise.resolve(this.#owed).then(() => {
      if (turn !== this.#turn || this.#question !== undefined) return;
      // Of another run nothing it says makes the page current (`#say`).
      if (this.#run === this.#first) this.#since = undefined;
      this.#say();
    });
  }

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
