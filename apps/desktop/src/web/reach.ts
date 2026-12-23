/**
 * A question to DevHub, asked on several connections at once.
 *
 * A browser keeps the connections it has used, and asks the next thing on one
 * of them. After a phone has slept or changed networks they still look open
 * and carry nothing: what is asked on one is never answered, and nothing says
 * so until a limit has run out, once for every such connection the browser
 * picks. So the page asks on as many as a browser opens to one address: those
 * from before are all taken by it, and there is a new one among them unless
 * every one it may open is from before. The first answer is the answer. The
 * others are given up, which closes what they were asked on: what the page
 * asks next goes on none from before.
 *
 * What nobody answers within a round's limit is given up as well, and asked
 * again on new connections with longer to answer: the limit that finds a dead
 * connection soon would never let a slow network answer.
 */

import type { StartStanding, StartOptions, StreamAsked } from "./pageStart";

/** What a browser opens to one address at most, over HTTP/1.1. Over HTTP/2 they all go on the one it has. */
export const CONNECTIONS = 6;
/** How long each round may take to be answered. */
export const ROUNDS_MS = [1_000, 2_000, 5_000] as const;

type Answer = StartStanding | StreamAsked;

export interface Reached<T extends Answer> {
  readonly answer: T;
  /** How long after it was asked it came. */
  readonly tookMs: number;
}

/** Whether nobody answered in time, as on a connection from before; not that nobody could. */
const isSilence = (answer: Answer): boolean =>
  answer.kind === "unreachable" && answer.silent === true;

/** What `ask` is answered with first; why it was not, when every round failed. `signal` calls it off. */
export async function reach<T extends Answer>(
  ask: (options: StartOptions) => Promise<T>,
  signal: AbortSignal,
): Promise<Reached<T>> {
  const [first, ...later] = ROUNDS_MS;
  let reached = await onSeveral(ask, first, signal);
  for (const timeoutMs of later)
    if (isSilence(reached.answer) && !signal.aborted)
      reached = await onSeveral(ask, timeoutMs, signal);
  return reached;
}

/** One round: the first answer; when there is none, silence if any of them met it. */
function onSeveral<T extends Answer>(
  ask: (options: StartOptions) => Promise<T>,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<Reached<T>> {
  const asked = Array.from(
    { length: CONNECTIONS },
    () => new AbortController(),
  );
  const giveUp = (but?: AbortController) => {
    for (const one of asked) if (one !== but) one.abort();
  };
  const calledOff = () => giveUp();
  signal.addEventListener("abort", calledOff);
  const at = Date.now();
  return new Promise<Reached<T>>((resolve, reject) => {
    let failed = 0;
    let silence: Reached<T> | undefined;
    for (const one of asked)
      ask({ timeoutMs, signal: one.signal }).then((answer) => {
        const reached = { answer, tookMs: Date.now() - at };
        if (answer.kind !== "unreachable") {
          resolve(reached);
          giveUp(one);
          return;
        }
        if (isSilence(answer)) silence = reached;
        failed += 1;
        if (failed === asked.length) resolve(silence ?? reached);
      }, reject);
  }).finally(() => signal.removeEventListener("abort", calledOff));
}
