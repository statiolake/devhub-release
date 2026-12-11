/**
 * The pty host's stand-in for the latency guard's terminal: a key comes back
 * as the row it would change.
 */

let line = "$ ";
self.addEventListener(
  "message",
  (event: MessageEvent<{ key: string; t0: number }>) => {
    line = line.length > 70 ? "$ " : line + event.data.key;
    self.postMessage({ row: line, t0: event.data.t0 });
  },
);
