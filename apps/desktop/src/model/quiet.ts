/**
 * The clock of a question that comes up by itself (`docs/window-and-pages.md`,
 * "The keyboard"), told of every key by whoever sees them: main for its sheets
 * and questions (`main/shell/modals.ts`), the document for what it draws in a
 * region of its own (a card, a pane's failure).
 */

import { HELD_MS } from "./hand.js";

export const TYPING_QUIET_MS = HELD_MS;

export class Quiet {
  #timer: ReturnType<typeof setTimeout> | undefined;
  readonly #passed: () => void;

  /** It appeared: `passed` is called once `TYPING_QUIET_MS` went by without a key. */
  constructor(passed: () => void) {
    this.#passed = passed;
    this.key();
  }

  key(): void {
    this.stop();
    this.#timer = setTimeout(this.#passed, TYPING_QUIET_MS);
  }

  /** Until the next `key` (a composition is under way), or for good. */
  stop(): void {
    clearTimeout(this.#timer);
  }
}
