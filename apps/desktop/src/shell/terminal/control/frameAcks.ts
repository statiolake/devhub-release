/**
 * The page's count of the frames its view sent and it drew, and the acks that
 * say so (`PageToControl` `ack`; `docs/terminal-mode.md`, "When typing reaches
 * the program but nothing new is drawn").
 */
export class FrameAcks {
  #received = 0;
  #acked = 0;

  /** A new view: its frames are counted from nothing. */
  reset(): void {
    this.#received = 0;
    this.#acked = 0;
  }

  /** A frame came, numbered `seq` by its view. */
  received(seq: number): void {
    this.#received = Math.max(this.#received, seq);
  }

  /**
   * What was received is drawn: the ack to send, if one is owed and there is a
   * view to send it to (`attached`); otherwise it stays owed.
   */
  drawn(attached: boolean): number | undefined {
    if (!attached || this.#received <= this.#acked) return undefined;
    this.#acked = this.#received;
    return this.#acked;
  }
}
