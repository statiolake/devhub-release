/**
 * A limit on silence, counted in the time the page was listening.
 *
 * A page whose phone sleeps hears nothing meanwhile, nor does one that is
 * held up by its own drawing: what came waits in the browser's queue, beside
 * a timer that ran out long ago. Were that timer to go first, an answer that
 * is there would be taken for one that never came, and the page would throw
 * away a way to DevHub that is whole. So the time is counted in short turns,
 * one for each time the page comes round to it, and what is in the queue is
 * heard in between.
 */

const TURN_MS = 250;

/** Runs `then` once the page has listened for `ms`; what it returns calls that off. */
export function listenedFor(ms: number, then: () => void): () => void {
  const turn = Math.min(ms, TURN_MS);
  let left = ms;
  const timer = setInterval(() => {
    left -= turn;
    if (left > 0) return;
    clearInterval(timer);
    then();
  }, turn);
  return () => {
    clearInterval(timer);
  };
}
