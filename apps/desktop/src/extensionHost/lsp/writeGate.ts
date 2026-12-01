/**
 * Back-pressure for the host's way out (`Outbound`): `full` when a write
 * was not taken whole (Node's `write` answered false), `drained` on the
 * stream's `drain`. The servers' readers pause while it is congested and
 * resume when it drains, so their volume waits in their pipes.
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
