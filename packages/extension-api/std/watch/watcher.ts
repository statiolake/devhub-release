/**
 * `std/watch`'s rule, over the few things it needs of the place (`WatchPorts`),
 * so that it can be held to it without a file system that misbehaves on
 * cue. Not exported by the package: `index.ts` is `@devhub/api/std/watch`.
 *
 * - **`fs.watch` where it works.** The targets are watched; a change is an
 *   event under one of them that `relevant` keeps.
 * - **Else a poll.** When arming throws (no recursive watch, the inotify
 *   limit, a file system with none), or an armed watch fails, the targets
 *   are polled every `pollMs`, by comparing a snapshot of them.
 * - **"Works" is checked, not assumed.** Every `checkMs` a snapshot is taken
 *   while the watch is armed. A snapshot that changed with no event since
 *   the last one (and none within the settle time after) is a watch that
 *   gives nothing, as on a network or FUSE mount whose writes come from
 *   elsewhere: the watch is closed and the targets are polled.
 * - **Settled.** `onSettled` runs `settleMs` after the last change of a
 *   burst (the Review tab's 500 ms), never twice at once: a change while it
 *   runs runs it again once it is done.
 */

/** The Review tab's rule: read 500 ms after the last change. */
export const SETTLE_MS = 500;
/** The poll's interval, the place's cadence: a remote Runtime's `HEAD` poll. */
export const POLL_MS = 2000;
/** How often an armed watch is checked against a snapshot. */
export const CHECK_MS = 60_000;

/** One armed watch of one target. */
export interface Armed {
  close(): void;
}

/** What the rule needs of the place. */
export interface WatchPorts {
  /**
   * Watches `target` (recursively when asked). `onEvent` is given the name
   * the event names, relative to the target, or `null`; `onError` a failure
   * after arming. Throws when it cannot be armed.
   */
  watch(
    target: string,
    recursive: boolean,
    onEvent: (name: string | null) => void,
    onError: (error: unknown) => void,
  ): Armed;
  /** What the targets hold now, as a value two snapshots compare by. */
  snapshot(): Promise<string>;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface WatchTarget {
  readonly path: string;
  readonly recursive: boolean;
  /** Whether an event naming `name` (relative to `path`, or `null`) is a change. */
  readonly relevant: (name: string | null) => boolean;
}

/** A watch in progress. */
export interface Watch {
  /** `events` while `fs.watch` is used, `poll` once the targets are polled. */
  readonly mode: "events" | "poll";
  /** Why it polls, in a sentence; `undefined` while it uses events. */
  readonly reason: string | undefined;
  /** Stops it; a settle that is waiting does not run. */
  close(): void;
}

export interface WatchTiming {
  readonly settleMs: number;
  readonly pollMs: number;
  readonly checkMs: number;
}

/**
 * Starts watching `targets`: they are armed, then the first snapshot is
 * taken, so a change while it is taken comes as an event and is not later
 * found with none. Resolves once it is taken.
 */
export async function startWatch(
  ports: WatchPorts,
  targets: readonly WatchTarget[],
  onSettled: () => void | Promise<void>,
  timing: WatchTiming,
): Promise<Watch> {
  let mode: Watch["mode"] = "events";
  let reason: string | undefined;
  let closed = false;
  let armed: Armed[] = [];
  let settleTimer: unknown;
  let loopTimer: unknown;
  let running = false;
  let again = false;
  /** Events seen since the last snapshot. */
  let events = 0;
  /** `undefined` until the first is taken: nothing is checked or polled before it. */
  let last: string | undefined;

  const settled = () => {
    settleTimer = undefined;
    if (closed) return;
    if (running) {
      again = true;
      return;
    }
    running = true;
    // A throw or a rejection from `onSettled` is the caller's, and is not
    // caught here: it reaches the part's host as any other would.
    void Promise.resolve()
      .then(onSettled)
      .finally(() => {
        running = false;
        if (again && !closed) {
          again = false;
          changed();
        }
      });
  };
  const changed = () => {
    if (closed) return;
    if (settleTimer !== undefined) ports.clearTimeout(settleTimer);
    settleTimer = ports.setTimeout(settled, timing.settleMs);
  };

  const disarm = () => {
    for (const one of armed) one.close();
    armed = [];
  };

  const poll = async () => {
    loopTimer = undefined;
    if (closed) return;
    const now = await ports.snapshot();
    if (closed) return;
    if (now !== last) {
      last = now;
      changed();
    }
    loop();
  };

  const fallBack = (why: string) => {
    if (closed || mode === "poll") return;
    disarm();
    mode = "poll";
    reason = why;
    if (last !== undefined) loop();
  };

  const check = async () => {
    loopTimer = undefined;
    if (closed || mode !== "events") return;
    const seen = events;
    const now = await ports.snapshot();
    if (closed || mode !== "events") return;
    if (now !== last && seen === 0) {
      // An event may still be on its way: give it the settle time.
      await new Promise<void>((resolve) => {
        ports.setTimeout(resolve, timing.settleMs);
      });
      if (closed || mode !== "events") return;
      if (events === 0) {
        last = now;
        fallBack(
          `a change was found with no event from fs.watch; polling every ${String(timing.pollMs)} ms`,
        );
        changed();
        return;
      }
    }
    last = now;
    // One that came since the snapshot was begun may tell of what it lacks.
    events -= seen;
    loop();
  };

  /** The next check of the watch, or the next poll. */
  const loop = () => {
    if (loopTimer !== undefined) ports.clearTimeout(loopTimer);
    loopTimer =
      mode === "events"
        ? ports.setTimeout(() => void check(), timing.checkMs)
        : ports.setTimeout(() => void poll(), timing.pollMs);
  };

  try {
    for (const target of targets) {
      armed.push(
        ports.watch(
          target.path,
          target.recursive,
          (name) => {
            if (closed || mode !== "events" || !target.relevant(name)) return;
            events++;
            changed();
          },
          (error) =>
            fallBack(
              `fs.watch of ${target.path} failed (${describe(error)}); polling every ${String(timing.pollMs)} ms`,
            ),
        ),
      );
    }
  } catch (error: unknown) {
    fallBack(
      `fs.watch could not watch ${targets.map((t) => t.path).join(", ")} (${describe(error)}); polling every ${String(timing.pollMs)} ms`,
    );
  }
  try {
    last = await ports.snapshot();
  } catch (error: unknown) {
    disarm();
    if (settleTimer !== undefined) ports.clearTimeout(settleTimer);
    throw error;
  }
  loop();

  return {
    get mode() {
      return mode;
    },
    get reason() {
      return reason;
    },
    close: () => {
      closed = true;
      disarm();
      if (settleTimer !== undefined) ports.clearTimeout(settleTimer);
      if (loopTimer !== undefined) ports.clearTimeout(loopTimer);
      settleTimer = undefined;
      loopTimer = undefined;
    },
  };
}

function describe(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as { readonly code?: unknown }).code;
    return typeof code === "string"
      ? `${code}: ${error.message}`
      : error.message;
  }
  return String(error);
}
