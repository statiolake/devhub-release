/**
 * The page's count of the pane frames its control client sent and it drew,
 * and the acks that say so (`PageToControl` `ack`). The client keeps at most
 * a few frames unacknowledged in flight (`MAX_UNACKED`, `controlClient.ts`)
 * and sends no rows past them, so an ack that never goes is a terminal that
 * shows nothing new while its keys still reach tmux.
 *
 * Two ways that happened: the count outlived its client — each client numbers
 * its frames from 1, and one attached anew (its session ended by its last
 * window's `exit` and made again, the pty host restarted, an SSH host reconnected) sent
 * frames all below the old count, none acknowledged — and an ack made while
 * no client was attached (frames drawn before an attach's answer) was counted
 * as sent and dropped.
 */
export class FrameAcks {
  #received = 0;
  #acked = 0;

  /** A new client: its frames are counted from nothing. */
  reset(): void {
    this.#received = 0;
    this.#acked = 0;
  }

  /** A pane frame came, numbered `seq` by its client. */
  received(seq: number): void {
    this.#received = Math.max(this.#received, seq);
  }

  /**
   * What was received is drawn: the ack to send, if one is owed and there
   * is a client to send it to (`attached`); otherwise it stays owed.
   */
  drawn(attached: boolean): number | undefined {
    if (!attached || this.#received <= this.#acked) return undefined;
    this.#acked = this.#received;
    return this.#acked;
  }
}
