/**
 * A question to DevHub, asked on several connections at once (`docs/web-ui.md`,
 * "When the phone is out of touch"). There is a new one among them unless every
 * one the browser may open is from before the phone slept.
 */

import type { StartStanding, StartOptions, StreamAsked } from "./pageStart";

/** What a browser opens to one address at most, over HTTP/1.1. */
export const CONNECTIONS = 6;
export const ROUNDS_MS = [1_000, 2_000, 5_000] as const;

type Answer = StartStanding | StreamAsked;

export interface Reached<T extends Answer> {
  readonly answer: T;
  readonly tookMs: number;
}

/** Whether nobody answered in time, as on a connection from before; not that nobody could. */
const isSilence = (answer: Answer): boolean =>
  answer.kind === "unreachable" && answer.silent === true;

/**
 * The first answer; why there is none, when every round failed. `signal` calls
 * it off.
 */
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
