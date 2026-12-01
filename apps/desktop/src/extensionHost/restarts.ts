/**
 * The restart rule of the extension hosts (`docs/editor-extensions.md`,
 * "Lifecycle"): one that dies is started again up to 5 times in 3 minutes,
 * VS Code's rule, and then stays down.
 *
 * Only a death counts: a host DevHub stopped (its page closed or reloaded),
 * one whose link dropped (an `ssh` that went away) and one restarted because
 * a peer was made again (the UI host) were not the host's doing.
 */

export const MAX_RESTARTS = 5;
export const RESTART_WINDOW_MS = 3 * 60_000;

export class RestartBudget {
  readonly #max: number;
  readonly #windowMs: number;
  #restarts: number[] = [];

  constructor(max = MAX_RESTARTS, windowMs = RESTART_WINDOW_MS) {
    this.#max = max;
    this.#windowMs = windowMs;
  }

  /**
   * Whether a death at `now` may be met with a restart, and if so, that
   * restart counted.
   */
  take(now: number): boolean {
    this.#restarts = this.#restarts.filter((at) => now - at < this.#windowMs);
    if (this.#restarts.length >= this.#max) return false;
    this.#restarts.push(now);
    return true;
  }
}
