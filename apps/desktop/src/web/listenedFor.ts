/**
 * A limit on silence, counted in the time the page was listening
 * (`docs/web-ui.md`, "When the phone is out of touch"): in short turns, one for
 * each time the page comes round to it, and what is in the browser's queue is
 * heard in between.
 */

const TURN_MS = 250;

/** What it returns calls `then` off. */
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
