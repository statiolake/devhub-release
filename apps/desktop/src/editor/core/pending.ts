/**
 * An answer that comes later (`docs/editor-extensions.md` "Async results"):
 * what a command waits for with `ChangeContext.awaitResult`, and what a
 * deferred motion (`MotionResult.defer`) jumps to. X2's: the engine is what
 * waits on it. `languageFeatures.ts` (X3) answers its requests with it, and
 * the harness has a fake one it settles (`testing/pending.ts`).
 */

import type { BufferId, Pos } from "./types";

/**
 * One request, answered later. `settled` resolves with the answer or
 * rejects with the server's error (its `message` is shown in the server's
 * words); `cancel` asks the server to stop (`$/cancelRequest`), after which
 * `settled` may still settle and is ignored.
 */
export interface Pending<T> {
  /** Who answers it, for the messages: `rust-analyzer`. */
  readonly server: string;
  /** What is asked, for the messages and the status bar: `textDocument/definition`. */
  readonly what: string;
  readonly settled: Promise<T>;
  cancel(): void;
}

/** How long a wait may last (`awaitResult`'s `deadlineMs`), by the design's rule. */
export const DEADLINE_MS = {
  /** A jump, `K`, a rename's prepare. */
  short: 10_000,
  /** Formatting, a rename, code actions. */
  long: 30_000,
} as const;

/** After this long the status bar shows the wait (`Engine.waitingFor`'s `busy`). */
export const BUSY_AFTER_MS = 300;

/**
 * Several requests as one (formatting once per target, `N cursors`): the
 * answers in order, the first error the wait's, `cancel` cancelling every
 * one. Named after the first.
 */
export function allPending<T>(pendings: readonly Pending<T>[]): Pending<T[]> {
  if (pendings.length === 0) throw new Error("allPending: no requests");
  const cancel = () => {
    for (const p of pendings) p.cancel();
  };
  return {
    server: pendings[0].server,
    what: pendings[0].what,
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

/** A file as a language server names it: `FileRef` of the Editor bridge's wire types (CW1), structurally. */
export interface FileName {
  readonly on: "machine" | "toolchain";
  readonly path: string;
}

/**
 * Where a deferred motion goes (`MotionResult.defer`): `pos` in `file`, in
 * the buffer `buffer`, or, with neither, in the buffer the motion ran in.
 * X3's `Location` is mapped to it by the motion (its range's start).
 */
export interface JumpLocation {
  readonly pos: Pos;
  readonly file?: FileName;
  readonly buffer?: BufferId;
}

/**
 * The engine's clock (`CreateEngine.clock`): the core has no timers of its
 * own. `after` calls `f` once, `ms` from now, unless the function it
 * returns is called first.
 */
export interface Clock {
  after(ms: number, f: () => void): () => void;
}

/** A clock that never fires: no deadline, no busy status (an engine without one). */
export const NO_CLOCK: Clock = { after: () => () => undefined };
