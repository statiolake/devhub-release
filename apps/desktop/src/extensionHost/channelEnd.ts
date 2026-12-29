/**
 * This side of a channel (`RpcChannel`): who listens there, and what came
 * before anyone did. A message that comes first is held until `listen`, as a
 * real port's queue holds it.
 */
export class ChannelEnd {
  #onMessage: ((message: unknown) => void) | undefined;
  #onClose: (() => void) | undefined;
  readonly #early: unknown[] = [];
  #open = true;

  get open(): boolean {
    return this.#open;
  }

  /** An end closed already closes whoever listens. */
  listen(onMessage: (message: unknown) => void, onClose: () => void): void {
    this.#onMessage = onMessage;
    this.#onClose = onClose;
    if (!this.#open) {
      onClose();
      return;
    }
    for (const message of this.#early.splice(0)) onMessage(message);
  }

  /** A message that came; dropped once this is closed. */
  received(message: unknown): void {
    if (!this.#open) return;
    if (this.#onMessage === undefined) this.#early.push(message);
    else this.#onMessage(message);
  }

  closed(): void {
    if (!this.#open) return;
    this.#open = false;
    this.#early.length = 0;
    this.#onClose?.();
  }
}
