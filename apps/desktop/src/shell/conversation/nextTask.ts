/** Runs `run` in a task of its own, soon; the returned function cancels it. */
export type Schedule = (run: () => void) => () => void;

/** A task of its own through a message: unlike `setTimeout`, never held back to 4 ms. */
export function nextTask(run: () => void): () => void {
  const channel = new MessageChannel();
  channel.port1.onmessage = () => {
    channel.port1.close();
    run();
  };
  channel.port2.postMessage(null);
  return () => channel.port1.close();
}

/** Runs `run` once the next frame is painted. */
export function afterPaint(run: () => void): void {
  requestAnimationFrame(() => {
    nextTask(run);
  });
}
