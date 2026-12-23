/**
 * What is typed while a terminal has no view and one is coming.
 *
 * A surface attaches a view at its first show, at a Retry, and again by
 * itself (an attach refused as stale is made again, `retriesAttach`; a pty
 * host that ended is followed by a new one). From the moment one is coming
 * until it is attached, what the person types is theirs and goes to it, in
 * order: one wait, however many attempts it takes. An attempt that begins
 * while the wait stands keeps what the wait has (a retry that began a wait
 * of its own dropped the first character of a word typed across it).
 *
 * When no view is coming (the attach failed and says so, the terminal
 * ended) nothing is kept: keys typed at a terminal that says it is not
 * connected are not saved up for whatever is attached later.
 */
export class AttachHold<T> {
  #held: T[] | undefined;

  /** A view is coming. */
  get waiting(): boolean {
    return this.#held !== undefined;
  }

  /** A view is coming now. A wait that stands goes on, with what it has. */
  begin(): void {
    this.#held ??= [];
  }

  /** Keep `message` for the view that is coming; false: none is. */
  hold(message: T): boolean {
    if (this.#held === undefined) return false;
    this.#held.push(message);
    return true;
  }

  /**
   * What was typed is let go of, and the wait stands: the view comes so much
   * later that its keys would land in another moment (a machine that stopped
   * answering, whose pane then says that it takes none).
   */
  forget(): void {
    if (this.#held !== undefined) this.#held = [];
  }

  /** The view is attached: what was typed for it, in order. */
  take(): readonly T[] {
    const held = this.#held ?? [];
    this.#held = undefined;
    return held;
  }

  /** No view is coming: what was typed is not kept. */
  end(): void {
    this.#held = undefined;
  }
}
