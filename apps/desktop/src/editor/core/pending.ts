/**
 * An answer that comes later (`docs/language-servers.md` "Async results"):
 * what a command waits for with `ChangeContext.awaitResult`, and what a
 * deferred motion (`MotionResult.defer`) jumps to. The engine is what
 * waits on it. `languageFeatures.ts` answers its requests with it, and
 * the harness has a fake one it settles (`pending.testKit.ts`).
 */

import type { Clock } from "../../model/clock";
import type { FileRef } from "../../model/workspaceFile";
import type { BufferId, Pos } from "./types";

/**
 * One request, answered later. `settled` resolves with the answer or
 * rejects with the server's error (its `message` is shown in the server's
 * words); `cancel` asks the server to stop (`$/cancelRequest`), after which
 * `settled` may still settle and is ignored.
 */
export interface PendingAnswer<T> extends WaitedFor {
  readonly settled: Promise<T>;
  cancel(): void;
}

/** What a command waits for. */
export interface WaitedFor {
  /** Who answers it, for the messages: `rust-analyzer`. */
  readonly server: string;
  /** What is asked, for the messages and the status bar: a feature's words (`定義`). */
  readonly what: string;
  /** It is a pane command sent to the tree. */
  readonly pane?: true;
}

/** What `one` is, without its answer. */
export function waitedFor({ server, what, pane }: WaitedFor): WaitedFor {
  return { server, what, ...(pane === true ? { pane } : {}) };
}

/** DevHub's own answer to `what`, asked for once somebody waits for it. */
export function askLater<T>(
  what: string,
  ask: () => Promise<T>,
): PendingAnswer<T> {
  let asked: Promise<T> | undefined;
  return {
    server: "DevHub",
    what,
    get settled() {
      asked ??= ask();
      return asked;
    },
    cancel: () => undefined,
  };
}

/** How long a wait may last (`awaitResult`'s `deadlineMs`), by the design's rule. */
export const DEADLINE_MS = {
  /** A jump, `K`, a rename's prepare. */
  short: 10_000,
  /** Formatting, a rename, code actions. */
  long: 30_000,
} as const;

/**
 * Several requests as one (formatting once per target, `N cursors`): the
 * answers in order, the first error the wait's, `cancel` cancelling every
 * one. Named after the first.
 */
export function allPending<T>(
  pendings: readonly PendingAnswer<T>[],
): PendingAnswer<T[]> {
  if (pendings.length === 0) throw new Error("allPending: no requests");
  const cancel = () => {
    for (const p of pendings) p.cancel();
  };
  return {
    ...waitedFor(pendings[0]),
    settled: Promise.all(pendings.map((p) => p.settled)).catch(
      (error: unknown) => {
        // The first error is the wait's: the others are not waited for.
        cancel();
        throw error;
      },
    ),
    cancel,
  };
}

/**
 * Where a deferred motion goes (`MotionResult.defer`): `pos` in `file`, in
 * the buffer `buffer`, or, with neither, in the buffer the motion ran in.
 * A language server's `Location` is mapped to it by the motion (its range's start).
 */
export interface JumpLocation {
  readonly pos: Pos;
  readonly file?: FileRef;
  readonly buffer?: BufferId;
}

/**
 * The engine's clock (`CreateEngine.clock`): the core has no timers of its
 * own.
 */
export interface EngineClock extends Pick<Clock, "after"> {
  /**
   * How long a command waits before the status bar shows it
   * (`Engine.waitingFor`'s `busy`): the page's one threshold for a wait
   * (`docs/design-language.md`, "The wait").
   */
  readonly waitAfterMs: number;
}

/** A clock that never fires: no deadline, no busy status (an engine without one). */
export const NO_CLOCK: EngineClock = {
  after: () => () => undefined,
  waitAfterMs: 0,
};
