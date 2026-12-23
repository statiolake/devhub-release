/**
 * A question that comes up by itself takes nothing the person was doing.
 *
 * It is drawn at once, and the keyboard is its only once `TYPING_QUIET_MS` have
 * passed without a key since it appeared: until then the keys are what they
 * were before (the composer, a terminal, a page), so the words being typed
 * neither answer it nor are lost. A press of the pointer on it in its first
 * `TYPING_QUIET_MS` was meant for what was there, and does nothing
 * (`shell/window/byItself.ts`). One the person opened by their own act has
 * the keyboard at once.
 *
 * `Quiet` is the clock of the first half, told of every key by whoever sees
 * them: main for its sheets and questions (`main/shell/modals.ts`), the
 * document for what it draws in a region of its own (a card, a pane's
 * failure).
 */

import { HELD_MS } from "./hand.js";

/** Longer than the gap between two keys of somebody typing. */
export const TYPING_QUIET_MS = HELD_MS;

export class Quiet {
  #timer: ReturnType<typeof setTimeout> | undefined;
  readonly #passed: () => void;

  /** It appeared: `passed` is called once `TYPING_QUIET_MS` went by without a key. */
  constructor(passed: () => void) {
    this.#passed = passed;
    this.key();
  }

  /** A key: the wait begins again. */
  key(): void {
    this.stop();
    this.#timer = setTimeout(this.#passed, TYPING_QUIET_MS);
  }

  /** The wait stands still until the next `key` (a composition is under way), or is over. */
  stop(): void {
    clearTimeout(this.#timer);
  }
}
