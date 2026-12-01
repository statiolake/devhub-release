/**
 * The size of the grid a control client was told, in cells, and when to tell
 * it again.
 *
 * A size counts as told only once it was sent. The window strip appears with
 * the first layout, which can arrive before the attach's answer: the host
 * shrinks while there is no client to send to, and a size recorded then
 * would never be sent, leaving tmux's bottom rows under the strip
 * (project-items#51).
 */

export interface GridSize {
  readonly cols: number;
  readonly rows: number;
}

export class GridFit<Size extends GridSize> {
  #told: GridSize = { cols: 0, rows: 0 };

  constructor(
    readonly measure: () => Size,
    /** Whether a resize can be taken: a client is attached and shown. */
    readonly ready: () => boolean,
    readonly resize: (size: GridSize) => void,
  ) {}

  /** The size an attach is made at, which tells the client it. */
  attaching(): Size {
    const size = this.measure();
    this.#told = size;
    return size;
  }

  /** Tell the client the size now, if it is another than the one it has. */
  fit(): void {
    if (!this.ready()) return;
    const { cols, rows } = this.measure();
    if (cols === this.#told.cols && rows === this.#told.rows) return;
    this.#told = { cols, rows };
    this.resize({ cols, rows });
  }
}
