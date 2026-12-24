/**
 * The page's calls to DevHub (`docs/web-ui.md`, "When the phone is out of
 * touch"): each is asked until it is answered, and never waited for in
 * silence.
 *
 * DevHub answers a call within `CALL_HELD_MS`, if only to say it is still at
 * work on it, so a longer silence is the network's. What was asked may have
 * arrived all the same; so each call has an id, and what the page asks next
 * is what became of that id (`main/web/askedCalls.ts`). That does nothing
 * and may be asked at any time, by itself.
 *
 * Only when DevHub never had the call is it sent whole again. By itself,
 * when it is a read, or when the person still waits for what they pressed.
 * An act they asked for longer ago than `WANTED_MS` is theirs to ask for
 * again: an Agent stopped, or a permission given, minutes later is not what
 * they meant. That, and an act DevHub cannot be asked about at all, waits
 * for them in a notice (`waiting`), with why.
 */

import { Listeners } from "../model/listeners";
import {
  noAnswerBut,
  noAnswerIn,
  LINK_CUT,
  NOT_REACHED,
  RESTARTED,
} from "./linkWords";
import {
  NOT_SIGNED_IN,
  NO_STREAM,
  ANOTHER_BUILD,
  CALL_AT,
  CALL_KEPT_MS,
  callLimitMs,
  type CallAnswerWire,
  type CallAskWire,
  wireParse,
  wireStringify,
} from "../ipc/webWire";
import type { SignatureOf } from "../ipc/calls";
import type { PhoneAsk } from "../ipc/modals";
import type { PhoneCall } from "../ipc/phone";
import type { AppErrorWire } from "../ipc/failure";
import {
  failureStack,
  errorWire,
  NamedFailure,
  isAppError,
} from "../model/failure";
import { Refusal } from "../model/refusal";
import { failureWords } from "../shell/failure";
import { askDevHub, type Fetch } from "./build";
import type { Link } from "./link";
import { listenedFor } from "./listenedFor";
import type { Wording } from "../model/notice";

/** A refusal or failure of a call, as DevHub worded it, with its status. */
export class WebCallError extends NamedFailure {
  constructor(
    readonly status: number,
    wire: AppErrorWire,
  ) {
    super(wire);
  }
}

/** One DevHub never answered, in the page's words. */
function unanswered(status: number, words: string): WebCallError {
  return new WebCallError(status, errorWire(new Refusal(words)));
}

export interface CallTo {
  /** The page's stream, for a call that is the stream's own: one that is gone takes the call with it. */
  readonly stream?: string;
  /** What it asks is the same thing however often it is done, and whenever: a message DevHub knows by an id of its own, a draft said whole. */
  readonly repeatable?: boolean;
}

/** What a call is answered with. */
type Answered<D> = Promise<Awaited<ReturnType<SignatureOf<D>>>>;

export interface Transport {
  /** Ask `asked`, a phone's call by its declaration (`ipc/phone.ts`). */
  call<D extends PhoneCall>(
    asked: D,
    args: Parameters<SignatureOf<D>>,
    to?: CallTo,
  ): Answered<D>;
}

/**
 * How many of the page's calls are on their way at once. A browser opens six
 * connections to one address over plain HTTP: one is the stream's, and one is
 * left for the link, whose question is answered at once or means the stream
 * is lost (`link.ts`), and so may not wait behind calls that take long.
 */
const AT_ONCE = 4;
/** For how long after they asked for an act the person still waits for it. */
export const WANTED_MS = 30_000;
/** How often a read may go unanswered, DevHub being there, before it is said. */
const SAID_AFTER_MISSES = 3;
/** Between one try and the next while DevHub is there and does not answer. */
const BETWEEN_TRIES_MS = 2_000;
/** What the link is given to find out whether DevHub is there, before an act says it waits for it. */
const TIME_TO_FIND_OUT_MS = 6_000;

/** The calls that wait for the person: how many, and where the last stands. */
export interface CallsWaiting extends Wording {
  readonly count: number;
}

interface Waiting extends Wording {
  readonly retry: () => void;
  readonly giveUp: () => void;
}

/** What one try came to. */
type Tried =
  | { readonly kind: "answered"; readonly answer: CallAnswerWire }
  | { readonly kind: "refused"; readonly error: WebCallError }
  /** `cut`: the page let go of it itself, its stream having been lost. */
  | { readonly kind: "silent"; readonly reason: string; readonly cut: boolean };

export interface CallsOptions {
  readonly link: Pick<
    Link,
    | "id"
    | "open"
    | "doubt"
    | "answered"
    | "anotherBuild"
    | "connect"
    | "run"
    | "onReopened"
  >;
  readonly onSignedOut: (message: string) => void;
  /** What DevHub has to ask the person before it goes on with a call. */
  readonly onAsked: (request: PhoneAsk) => void;
  readonly fetch?: Fetch;
}

/** Not `randomUUID`: the page may be no secure context. */
function newId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

const later = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

export class Calls implements Transport {
  readonly #options: CallsOptions;
  readonly #waiting = new Set<Waiting>();
  readonly #watchers = new Listeners<() => void>();
  #said: CallsWaiting | undefined;
  /** The tries under way that another stream says are lost. */
  readonly #short = new Set<() => void>();
  readonly #onReopened: (() => void)[] = [];
  /** How often the way to DevHub was lost and found. */
  #reopened = 0;
  #asked = 0;
  /** The requests on their way, and those that wait for one of them to be over. */
  #going = 0;
  readonly #queue: (() => void)[] = [];

  constructor(options: CallsOptions) {
    this.#options = options;
    // The way to DevHub was lost and found: what was asked on the old one is
    // asked about now, not when its time is up. (A large body is left to its
    // own time: it may be what kept the stream from being heard.)
    options.link.onReopened(() => {
      this.#reopened += 1;
      for (const cut of [...this.#short]) cut();
      for (const resolve of this.#onReopened.splice(0)) resolve();
    });
  }

  /** Whether something the person asked has not been answered: told of through `subscribe`. */
  get pending(): boolean {
    return this.#asked > 0;
  }

  readonly waiting = (): CallsWaiting | undefined => this.#said;

  readonly subscribe = (listener: () => void): (() => void) => {
    return this.#watchers.add(listener);
  };

  readonly retry = (): void => {
    this.#options.link.connect();
    for (const one of [...this.#waiting]) one.retry();
  };

  readonly giveUp = (): void => {
    for (const one of [...this.#waiting]) one.giveUp();
  };

  async call<D extends PhoneCall>(
    asked: D,
    args: Parameters<SignatureOf<D>>,
    to: CallTo = {},
  ): Answered<D> {
    // What the stream was asked goes with it, answered or not.
    if (to.stream !== undefined || asked.phone === "reads")
      return (await this.#ask(asked, args, to)) as Awaited<Answered<D>>;
    this.#asked += 1;
    try {
      return (await this.#ask(asked, args, to)) as Awaited<Answered<D>>;
    } finally {
      this.#asked -= 1;
      this.#say();
    }
  }

  async #ask(
    { channel, phone }: PhoneCall,
    args: readonly unknown[],
    { stream, repeatable = phone === "reads" || stream !== undefined }: CallTo,
  ): Promise<unknown> {
    const reads = phone === "reads";
    const { link } = this.#options;
    let id = newId();
    const whole = () =>
      wireStringify({
        id,
        call: channel,
        args,
        ...(stream === undefined ? {} : { stream }),
      } satisfies CallAskWire);
    const byId = () => wireStringify({ id } satisfies CallAskWire);
    const firstAt = Date.now();
    const firstRun = link.run;
    /** When the person last asked for it. */
    let wantedAt = firstAt;
    let misses = 0;
    /** `#reopened` when it was last missed. */
    let missedOn = this.#reopened;
    const gaveUp = () =>
      reads
        ? unanswered(504, "DevHub の応答を待つのをやめました。")
        : unknownOutcome("応答を待つのをやめました。");
    let body = whole();
    for (;;) {
      const tried = await this.#try(channel, body);
      if (tried.kind !== "silent") link.answered();
      if (tried.kind === "refused") {
        if (tried.error.status === ANOTHER_BUILD) {
          link.anotherBuild();
          // Nothing more is drawn from what it reads: the page begins again,
          // or says what keeps it from that. An act fails, in DevHub's words.
          if (stream !== undefined || reads) return never();
        }
        if (stream === undefined || tried.error.status !== NO_STREAM)
          throw tried.error;
        // Its stream is gone, and what it was asked with it: whoever asked
        // asks the next one, being told of it (`PushStream.onReopened`).
        link.doubt();
        return never();
      }
      if (tried.kind === "answered") {
        const { answer } = tried;
        for (const request of answer.asks ?? []) this.#options.onAsked(request);
        if ("value" in answer) return answer.value;
        if (answer.state === "nothing") return undefined;
        // That DevHub answers this says nothing of an answer that is lost
        // each time on its way: only a call still at work was not missed.
        if (answer.state === "working") {
          misses = 0;
          body = byId();
          continue;
        }
        if (answer.state === "forgotten") {
          if (!repeatable)
            throw unanswered(
              410,
              "DevHub はこの操作を受け取りましたが、その答えはもう残っていません。画面で結果を確かめてください。",
            );
          id = newId();
        } else if (!repeatable) {
          const now = Date.now();
          // Past this DevHub no longer knows one it did have.
          if (now - firstAt > CALL_KEPT_MS)
            throw unknownOutcome("時間が経ちすぎました。");
          if (now - wantedAt >= WANTED_MS) {
            await this.#person(
              {
                summary: "DevHub に届かなかった操作があります。",
                detail:
                  "操作したときに接続が切れていて、まだ何も行われていません。",
              },
              gaveUp,
            );
            wantedAt = Date.now();
          }
        }
        body = whole();
        continue;
      }
      if (!tried.cut) {
        // What a line that keeps breaking loses is not DevHub's silence: the
        // page says of the line itself that it breaks.
        if (reads && missedOn !== this.#reopened) misses = 0;
        missedOn = this.#reopened;
        misses += 1;
        link.doubt();
        if (misses > 1) await later(BETWEEN_TRIES_MS);
      }
      const stuck: Wording = {
        summary: "DevHub から応答がありません。",
        detail: tried.reason,
      };
      if (
        misses >= SAID_AFTER_MISSES &&
        // One that is asked again by itself is, on a way found just now.
        !(repeatable && missedOn !== this.#reopened)
      ) {
        // A read goes on by itself, too, once the way to DevHub is a new one.
        await this.#person(
          stuck,
          gaveUp,
          repeatable
            ? new Promise<void>((resolve) => this.#onReopened.push(resolve))
            : undefined,
        );
        wantedAt = Date.now();
        misses = 0;
      }
      // While DevHub is out of reach the bar and its notice say so; an act
      // says it is among what that holds up.
      const late = Math.max(
        TIME_TO_FIND_OUT_MS,
        wantedAt + WANTED_MS - Date.now(),
      );
      if (repeatable) await link.open();
      else if (await this.#untilOpen(stuck, late, gaveUp))
        wantedAt = Date.now();
      if (stream !== undefined && (await link.id()) !== stream) return never();
      if (!repeatable && firstRun !== undefined && link.run !== firstRun)
        throw unknownOutcome(RESTARTED);
      body = byId();
    }
  }

  /** Until DevHub is reached; past `ms` the person is told, and true if they asked for it again. */
  async #untilOpen(
    stuck: Wording,
    ms: number,
    gaveUp: () => WebCallError,
  ): Promise<boolean> {
    const { link } = this.#options;
    const open = link.open().then(() => true);
    if (await Promise.race([open, later(ms).then(() => false)])) return false;
    const again = await this.#person(stuck, gaveUp, open);
    await link.open();
    return again;
  }

  /** One request, once it is its turn. */
  async #try(channel: string, body: string): Promise<Tried> {
    if (this.#going >= AT_ONCE)
      await new Promise<void>((resolve) => this.#queue.push(resolve));
    else this.#going += 1;
    try {
      return await this.#request(channel, body);
    } finally {
      const next = this.#queue.shift();
      if (next === undefined) this.#going -= 1;
      else next();
    }
  }

  /** One request, answered or silent for longer than it may be. */
  async #request(channel: string, body: string): Promise<Tried> {
    const abort = new AbortController();
    const limit = callLimitMs(body.length);
    let why: string | undefined;
    let cut = false;
    let callOff = () => undefined as void;
    const within = (ms: number) => {
      callOff();
      callOff = listenedFor(ms, () => {
        why = noAnswerIn(ms);
        abort.abort();
      });
    };
    const letGo = () => {
      cut = true;
      abort.abort();
    };
    const short = body.length < SHORT_BODY;
    if (short) this.#short.add(letGo);
    try {
      within(limit);
      const send = this.#options.fetch ?? askDevHub;
      const response = await send(CALL_AT, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
        signal: abort.signal,
      });
      // A long answer over a slow network is not silence: each part of it is
      // waited for anew.
      const text = await read(response, () => within(callLimitMs(0)));
      return this.#heard(response.status, text);
    } catch (error: unknown) {
      if (why === undefined && !cut)
        console.warn(`${channel}:`, failureStack(error));
      return {
        kind: "silent",
        reason: why ?? (cut ? LINK_CUT : NOT_REACHED),
        cut,
      };
    } finally {
      callOff();
      this.#short.delete(letGo);
    }
  }

  #heard(status: number, text: string): Tried {
    let said: unknown;
    try {
      said = wireParse(text);
    } catch {
      said = undefined;
    }
    const record =
      typeof said === "object" && said !== null
        ? (said as Record<string, unknown>)
        : {};
    if (status === 200 && ("value" in record || "state" in record))
      return { kind: "answered", answer: record as unknown as CallAnswerWire };
    if (status !== 200 && isAppError(record["error"])) {
      const error = new WebCallError(status, record["error"]);
      if (status === NOT_SIGNED_IN)
        this.#options.onSignedOut(failureWords(error));
      return { kind: "refused", error };
    }
    // Not DevHub's own words: what stands in front of it (`tailscale serve`
    // while DevHub restarts), or an answer cut short.
    return {
      kind: "silent",
      reason: noAnswerBut(status),
      cut: false,
    };
  }

  /** Until the person says to go on asking (true), or `or` comes first. */
  #person(
    stuck: Wording,
    gaveUp: () => WebCallError,
    or?: Promise<unknown>,
  ): Promise<boolean> {
    return new Promise((resolve, reject) => {
      const settle = (how: () => void) => {
        if (!this.#waiting.delete(one)) return;
        this.#say();
        how();
      };
      const one: Waiting = {
        ...stuck,
        retry: () => settle(() => resolve(true)),
        giveUp: () => settle(() => reject(gaveUp())),
      };
      this.#waiting.add(one);
      this.#say();
      void or?.then(() => settle(() => resolve(false)));
    });
  }

  #say(): void {
    const last = [...this.#waiting].at(-1);
    this.#said =
      last === undefined
        ? undefined
        : {
            count: this.#waiting.size,
            summary: last.summary,
            detail: last.detail,
          };
    this.#watchers.tell();
  }
}

/** The answer of a call whose asker has gone on to ask anew. */
function never(): Promise<never> {
  return new Promise(() => undefined);
}

/** A body that is on its way at once, on any network the page is of use on. */
const SHORT_BODY = 256 * 1024;

function unknownOutcome(why: string): WebCallError {
  return unanswered(
    504,
    `${why}この操作が DevHub に届いたかどうかは分かりません。画面が最新になってから結果を確かめ、必要ならもう一度操作してください。`,
  );
}

/** The whole of a response's body, `heard` with each part of it. */
async function read(response: Response, heard: () => void): Promise<string> {
  const reader = response.body?.getReader();
  if (reader === undefined) return "";
  const decoder = new TextDecoder();
  let text = "";
  for (;;) {
    heard();
    const { value, done } = await reader.read();
    if (done) return text + decoder.decode();
    text += decoder.decode(value, { stream: true });
  }
}
