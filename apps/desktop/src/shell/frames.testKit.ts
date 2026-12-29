/**
 * The page's animation frames, run when the test says: nothing is drawn by
 * itself. On the page until `vi.unstubAllGlobals()`, or until `restore`.
 */

import { vi } from "vitest";

export class HandFrames {
  readonly #asked = new Map<number, FrameRequestCallback>();
  #last = 0;
  readonly #own = {
    request: globalThis.requestAnimationFrame,
    cancel: globalThis.cancelAnimationFrame,
  };

  constructor() {
    vi.stubGlobal("requestAnimationFrame", (draw: FrameRequestCallback) => {
      this.#last += 1;
      this.#asked.set(this.#last, draw);
      return this.#last;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      this.#asked.delete(id);
    });
  }

  /** How many are asked for and neither run nor cancelled. */
  get asked(): number {
    return this.#asked.size;
  }

  /** One frame at `now`: what it asks for itself is the next one's. */
  run(now = performance.now()): void {
    for (const [id, draw] of [...this.#asked])
      if (this.#asked.delete(id)) draw(now);
  }

  /** The page's own frames again. */
  restore(): void {
    globalThis.requestAnimationFrame = this.#own.request;
    globalThis.cancelAnimationFrame = this.#own.cancel;
  }
}
