/**
 * Back-pressure for the host's way out: `full` when a write was not taken whole
 * (Node's `write` answered false), `drained` on the stream's `drain`.
 */

import type { Outbound } from "./server.js";

export class WriteGate implements Outbound {
  #congested = false;
  #waiting: (() => void)[] = [];

  get congested(): boolean {
    return this.#congested;
  }

  onDrain(listener: () => void): void {
    if (!this.#congested) listener();
    else this.#waiting.push(listener);
  }

  full(): void {
    this.#congested = true;
  }

  drained(): void {
    this.#congested = false;
    for (const listener of this.#waiting.splice(0)) listener();
  }
}
